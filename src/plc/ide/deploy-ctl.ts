/** composition layer: build/deploy workflow, ctl event subscription and ctl operation helpers. */
import { CtlError, EV, PlcCtl } from '../ctl';
import { compileProject, injectDeployMap } from '../build';
import { generateDeployMap } from '../deploymap';
import { loadRemoteProject, remoteProjectInfo, saveProject } from '../store';
import { IdeIomapCard } from './iomap-card';

export abstract class IdeDeployCtl extends IdeIomapCard {
  protected async onBuildDeploy(): Promise<void> {
    if (this.compiling) return;
    this.compiling = true;
    this.ctlErr = '';
    this.flushStEditors();
    try {
      await this.ensureLibSources();
      const r = await compileProject(this.ctl, this.project, true);
      this.diags = r.diags;
      this.compileStatus = { ok: r.ok, errors: r.errors, at: Date.now() };
      if (!r.ok || !r.package) {
        this.flash(r.ok ? 'build ok (no package)' : `build failed: ${r.errors} error(s)`);
        return;
      }
      /* device blocks with no saved deploy map = silently unbound I/O
         — auto-generate it rather than deploy a program that can never
         reach its endpoints. The user can review/edit in I/O Map. */
      if (!this.project.deployMap?.trim()) {
        const hasIo = this.project.fbd.pous.some((p) =>
          p.networks.some((n) =>
            n.blocks.some(
              (b) => b.kind === 'device' && (b.endpoint || (b.pins ?? []).some((pin) => pin.at)),
            ),
          ),
        );
        if (hasIo) {
          try {
            const g = await generateDeployMap(this.project);
            if (g.text.trim()) {
              this.project.deployMap = g.text.endsWith('\n') ? g.text : `${g.text}\n`;
              this.save();
              this.flash(
                'auto-generated deploy map from device blocks — review in Configure → I/O Map',
              );
            }
          } catch {
            /* map generation is best-effort — the compile already succeeded */
          }
        }
      }
      /* saved deploy map → DEPLOY_MAP section (0x31) via the pkgmap meta-op */
      let pkg = r.package;
      if (this.project.deployMap?.trim()) {
        this.flash('injecting deploy map…');
        pkg = await injectDeployMap(this.ctl, pkg, this.project.deployMap);
      }
      if (!(await this.confirmDeployRestart())) {
        this.flash('deploy cancelled — shadow run is the state-preserving path');
        return;
      }
      this.inputSimSyms.clear();
      this.flash('deploying…');
      this.deployFrac = 0;
      const uuid = await this.ctl.deploy(pkg, 0, (f) => {
        this.deployFrac = f;
      });
      this.deployFrac = undefined;
      await this.activateDeployed(uuid);
      this.flash(
        `deployed ${uuid.slice(0, 8)} — watch values in Debug → Watch, ` +
          `toggle inputs in Debug → I/O Image → simulate inputs`,
      );
      await this.refreshCtl();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      /* the transport-level "ctl backend down" is meaningless to users —
         the chain (compile → package → deploy request) worked; only the
         runtime boundary is missing. Say what to do about it. */
      this.ctlErr = /ctl backend down/.test(msg)
        ? 'no runtime connected — the project compiled fine, but there is no PLC ' +
          'runtime to deploy to. Start tether-plc / tplc run (or connect a ' +
          'target), then deploy again.'
        : msg;
    } finally {
      this.compiling = false;
      this.deployFrac = undefined;
    }
  }

  /**
   * DEPLOY_COMMIT only stores the package under packages_dir — make it
   * the running program: stop the current one (PROG_PREPARE rejects
   * while RUNNING), prepare the stored uuid, start.
   */
  protected async activateDeployed(uuid: string): Promise<void> {
    const st = await this.ctl.progStatus().catch(() => undefined);
    if (st && st.state === 1) await this.ctl.progStop();
    await this.ctl.progPrepare(uuid);
    await this.ctl.progStart();
  }

  /** Deploy replaces the RUNNING program and restarts it from initial
      state — confirm first, and point at the state-preserving shadow
      path (a package built with --change-against, uploaded via the
      shadow card). Returns false to abort. */
  protected async confirmDeployRestart(): Promise<boolean> {
    const st = await this.ctl.progStatus().catch(() => undefined);
    if (!st || st.state !== 1) return true;
    return this.confirmModal(
      `Deploy replaces the running program`,
      `"${st.name}" is stopped and restarted from initial state — all cyclic ` +
        `state is lost (retain bytes persist). For a state-preserving online ` +
        `change, build the package with --change-against and upload it ` +
        `via shadow run (Debug → Run) instead.`,
      'deploy anyway — reset state',
      'deploy-restart',
    );
  }

  protected setCtlUrl(url: string): void {
    this.evOff?.();
    this.evOff = undefined;
    this.wsOff?.();
    this.wsOff = undefined;
    this.ctl = new PlcCtl(url);
    localStorage.setItem('tether.plc.ctlUrl', url);
    this.refreshCtl();
  }

  /** /ws event subscription; coalesces refresh storms. */
  protected openEvents(): void {
    if (this.evOff) return;
    this.evOff = this.ctl.events((e) => {
      if (e.type === EV.FAULT && e.payload.length >= 4) {
        const rc = new DataView(e.payload.buffer, e.payload.byteOffset).getInt32(0, true);
        this.flash(`PLC fault (rc=${rc}) — see Debug → Run for details`);
      }
      if (e.type === EV.DBG_BREAK && e.payload.length >= 8) {
        const d = new DataView(e.payload.buffer, e.payload.byteOffset);
        const handle = d.getUint32(0, true);
        const task = d.getUint32(4, true);
        /* correlate with a source breakpoint when the handle is one of
           ours — the flash then names the line instead of the handle */
        const src = [...this.bpHandles.entries()].find(([, h]) => h === handle);
        if (src) {
          const [key] = src;
          const bp = (this.project.srcBreaks ?? []).find((b) => `${b.pou}:${b.line}` === key);
          this.flash(
            bp
              ? `breakpoint hit: ${bp.pou} line ${bp.line} — ${bp.expr}; task ${task} suspended`
              : `breakpoint hit: ${key} — task ${task} suspended`,
          );
        } else {
          this.flash(`trigger ${handle} hit on task ${task}`);
        }
      }
      if (e.type === EV.DBG_WATCH && e.payload.length >= 16) {
        /* {u32 handle, u64 seq, u32 n, {u32 len, u8 data[]}*} */
        const d = new DataView(e.payload.buffer, e.payload.byteOffset);
        const h = d.getUint32(0, true);
        const n = d.getUint32(12, true);
        const vals: string[] = [];
        let o = 16;
        for (let i = 0; i < n && o + 4 <= e.payload.length; i++) {
          const l = d.getUint32(o, true);
          vals.push(
            [...e.payload.slice(o + 4, o + 4 + l)]
              .map((b) => b.toString(16).padStart(2, '0'))
              .join(''),
          );
          o += 4 + l;
        }
        this.watchVals.set(h, vals);
        this.requestUpdate();
      }
      if (e.type === EV.USER && e.payload.length >= 20) {
        const d = new DataView(e.payload.buffer, e.payload.byteOffset);
        this.flash(
          `event #${d.getUint32(0, true)}: ${this.evStateName(d.getUint32(4, true))} ` +
            `(${this.sevName(d.getUint32(16, true))} severity)`,
        );
      }
      if (
        e.type === EV.PROG_TRANSITION ||
        e.type === EV.FAULT ||
        e.type === EV.DBG_BREAK ||
        e.type === EV.USER
      ) {
        if (this.evTimer === undefined)
          this.evTimer = window.setTimeout(() => {
            this.evTimer = undefined;
            void this.refreshCtl();
          }, 150);
      }
    });
  }

  protected refreshCtl = async (): Promise<void> => {
    this.ctlOk = await this.ctl.health();
    this.ctlErr = '';
    if (!this.ctlOk) {
      this.evOff?.();
      this.evOff = undefined;
      this.wsOff?.();
      this.wsOff = undefined;
    }
    if (this.ctlOk) {
      this.openEvents();
      /* a dropped /ws must flip the banner immediately — without this
         ctlOk stays stale-true until the next manual refresh */
      this.wsOff?.();
      this.wsOff = this.ctl.ws.onClose(() => {
        this.ctlOk = false;
        this.evOff?.();
        this.evOff = undefined;
        this.requestUpdate();
      });
      /* one-shot remote hydrate: the project dir's manifest.ui is the
         persisted document — adopt it unless the user already edited
         locally this session */
      if (!this.remoteLoaded) {
        this.remoteLoaded = true;
        if (!this.localDirty) {
          void loadRemoteProject(this.ctl).then((rp) => {
            if (rp && !this.localDirty) {
              this.project = rp;
              this.selPou = rp.fbd.pous[0]?.id ?? '';
              this.selNet = 0;
              saveProject(rp);
              this.requestUpdate();
            }
          });
        }
      }
      /* workspace label truth: projInfo used to load only when the
         Project pane opened, so the explorer kept claiming
         "browser-local — no workspace" on a bound backend. Probe it
         once per session alongside the doc hydrate. */
      if (!this.projInfoProbed) {
        this.projInfoProbed = true;
        void remoteProjectInfo(this.ctl).then((i) => {
          this.projInfo = i;
          this.requestUpdate();
        });
      }
      try {
        [
          this.prog,
          this.rt,
          this.retain,
          this.dbg,
          this.forces,
          this.breaks,
          this.trace,
          this.watches,
          this.shadow,
          this.alarms,
          this.alarmStats,
          this.alarmHist,
          this.histChans,
          this.mqttConns,
        ] = await Promise.all([
          this.ctl.progStatus().catch(() => undefined),
          this.ctl.rtStatus().catch(() => undefined),
          this.ctl.retainStatus().catch(() => undefined),
          this.ctl.dbgState().catch(() => undefined),
          this.ctl.dbgForceList().catch(() => undefined),
          this.ctl.dbgBreakList().catch(() => undefined),
          this.ctl.dbgTraceStatus().catch(() => undefined),
          this.ctl.dbgWatchList().catch(() => undefined),
          this.ctl.shadowStatus().catch(() => undefined),
          this.ctl.evlogList().catch(() => undefined),
          this.ctl.evlogStats().catch(() => undefined),
          this.ctl.evlogHistory(24).catch(() => undefined),
          this.ctl.histList().catch(() => undefined),
          this.ctl.mqttStatus().catch(() => undefined),
        ]);
        this.shadowDiffs = this.shadow?.loaded
          ? await this.ctl.shadowCompare().catch(() => undefined)
          : undefined;
        /* client-side force expiry (the ctl ABI has no TTL): clear
           forces this page armed once their deadline passes, and
           forget handles the runtime no longer lists */
        if (this.forces && this.forceExpiry.size) {
          const live = new Set(this.forces.map((f) => f.handle));
          const now = Date.now();
          const expired = [...this.forceExpiry.entries()].filter(
            ([h, exp]) => live.has(h) && exp <= now,
          );
          for (const h of [...this.forceExpiry.keys()])
            if (!live.has(h)) this.forceExpiry.delete(h);
          for (const [h] of expired) {
            this.forceExpiry.delete(h);
            await this.ctl.dbgForceClear(h).catch(() => undefined);
          }
          if (expired.length) this.forces = await this.ctl.dbgForceList().catch(() => this.forces);
        }
        this.reconcileSrcBreaks();
        /* journal fetch only pays off while the Events pane is
           open — keep the map warm otherwise cheaply            */
        if (this.pane === 'events' && this.mqttConns?.length) {
          const conns = this.mqttConns.slice(0, 8);
          const jr = await Promise.all(
            conns.map((c) => this.ctl.mqttJournal(c.handle, 0, 64).catch(() => undefined)),
          );
          jr.forEach((j, i) => {
            const c = conns[i];
            if (j && c) this.mqttJournals.set(c.handle, j);
          });
        }
      } catch (e) {
        this.ctlErr = e instanceof Error ? e.message : String(e);
      }
    }
    this.requestUpdate();
  };

  protected ctlOp = async (name: string, op: () => Promise<unknown>): Promise<void> => {
    try {
      await op();
      this.ctlErr = '';
      await this.refreshCtl();
    } catch (e) {
      this.ctlErr = `${name}: ${e instanceof CtlError ? e.message : e}`;
      this.requestUpdate();
    }
  };

  protected onPkgFile = async (e: Event): Promise<void> => {
    const file = (e.target as HTMLInputElement).files?.[0];
    if (!file) return;
    const bytes = new Uint8Array(await file.arrayBuffer());
    this.deployFrac = 0;
    this.requestUpdate();
    try {
      if (!(await this.confirmDeployRestart())) {
        this.flash('deploy cancelled — shadow run is the state-preserving path');
        return;
      }
      const uuid = await this.ctl.deploy(bytes, 0, (f) => {
        this.deployFrac = f;
        this.requestUpdate();
      });
      await this.activateDeployed(uuid);
      this.ctlErr = '';
      this.flash(`deployed ${file.name} → ${uuid.slice(0, 8)}`);
      await this.refreshCtl();
    } catch (e2) {
      this.ctlErr = `deploy: ${e2 instanceof Error ? e2.message : e2}`;
    } finally {
      this.deployFrac = undefined;
      this.requestUpdate();
    }
  };
}
