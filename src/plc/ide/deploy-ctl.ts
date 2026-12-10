/** composition layer: build/deploy workflow, ctl event subscription and ctl operation helpers. */
import { CtlError, ctlErrText, EV, PlcCtl } from '../ctl';
import { compileProject, injectDeployMap, noteDeployedPackage } from '../build';
import { generateDeployMap } from '../deploymap';
import { loadRemoteProject, remoteProjectInfo, saveProject } from '../store';
import type { TetherPlcIde } from '../plc-ide';

export class DeployCtl {
  constructor(private host: TetherPlcIde) {}
  async onBuildDeploy(): Promise<void> {
    if (this.host.compiling) return;
    this.host.compiling = true;
    this.host.compileActivity = 'build';
    this.host.ctlErr = '';
    this.host.flushStEditors();
    try {
      await this.host.ensureLibSources();
      /* Automatic builds keep a deploy-ready package for the exact
         current source+map identity. Reuse it: Build+Deploy becomes a
         deploy action rather than a redundant second compile. */
      const cachedPkg = this.host.autoBuildCtl.currentPackage();
      const r = cachedPkg
        ? { ok: true, errors: 0, diags: [], package: cachedPkg }
        : await compileProject(this.host.ctl, this.host.project, true);
      this.host.diagsAuto = false;
      if (!cachedPkg) this.host.diags = r.diags;
      this.host.compileStatus = { ok: r.ok, errors: r.errors, at: Date.now(), kind: 'build' };
      if (!r.ok || !r.package) {
        this.host.flash(r.ok ? 'build ok (no package)' : `build failed: ${r.errors} error(s)`);
        return;
      }
      /* device blocks with no saved deploy map = silently unbound I/O
         — auto-generate it rather than deploy a program that can never
         reach its endpoints. The user can review/edit in I/O Map. */
      if (!this.host.project.deployMap?.trim()) {
        const hasIo = this.host.project.fbd.pous.some((p) =>
          p.networks.some((n) =>
            n.blocks.some(
              (b) => b.kind === 'device' && (b.endpoint || (b.pins ?? []).some((pin) => pin.at)),
            ),
          ),
        );
        if (hasIo) {
          try {
            const g = await generateDeployMap(this.host.project);
            if (g.text.trim()) {
              this.host.project.deployMap = g.text.endsWith('\n') ? g.text : `${g.text}\n`;
              this.host.save();
              this.host.flash(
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
      if (
        this.host.project.deployMap?.trim() &&
        (!cachedPkg || this.host.autoBuildCtl.currentPackage() !== pkg)
      ) {
        this.host.flash('injecting deploy map…');
        pkg = await injectDeployMap(this.host.ctl, pkg, this.host.project.deployMap);
      }
      if (!(await this.confirmDeployRestart())) {
        this.host.flash('deploy cancelled — shadow run is the state-preserving path');
        return;
      }
      this.host.inputSimCtl.inputSimSyms.clear();
      this.host.flash('deploying…');
      this.host.deployFrac = 0;
      const uuid = await this.host.ctl.deploy(pkg, 0, (f) => {
        this.host.deployFrac = f;
      });
      this.host.deployFrac = undefined;
      await this.activateDeployed(uuid);
      void noteDeployedPackage(this.host.ctl, pkg).catch(() => {});
      this.host.flash(
        `deployed ${uuid.slice(0, 8)} — watch values in Debug → Watch, ` +
          `toggle inputs in Debug → I/O Image → simulate inputs`,
      );
      await this.refreshCtl();
    } catch (e) {
      const raw = e instanceof Error ? e.message : String(e);
      /* the transport-level "ctl backend down" is meaningless to users —
         the chain (compile → package → deploy request) worked; only the
         runtime boundary is missing. Say what to do about it. */
      this.host.ctlErr = /ctl backend down/.test(raw)
        ? 'no runtime connected — the project compiled fine, but there is no PLC ' +
          'runtime to deploy to. Start tether-plc / tplc run (or connect a ' +
          'target), then deploy again.'
        : ctlErrText(e);
    } finally {
      this.host.compiling = false;
      this.host.compileActivity = undefined;
      this.host.deployFrac = undefined;
    }
  }

  /**
   * DEPLOY_COMMIT only stores the package under packages_dir — make it
   * the running program: stop the current one (PROG_PREPARE rejects
   * while RUNNING), prepare the stored uuid, start.
   */
  async activateDeployed(uuid: string): Promise<void> {
    const st = await this.host.ctl.progStatus().catch(() => undefined);
    if (st && st.state === 1) await this.host.ctl.progStop();
    await this.host.ctl.progPrepare(uuid);
    await this.host.ctl.progStart();
  }

  /** Deploy replaces the RUNNING program and restarts it from initial
      state — confirm first, and point at the state-preserving shadow
      path (a package built with --change-against, uploaded via the
      shadow card). Returns false to abort. */
  async confirmDeployRestart(): Promise<boolean> {
    const st = await this.host.ctl.progStatus().catch(() => undefined);
    if (!st || st.state !== 1) return true;
    return this.host.confirmModal(
      `Deploy replaces the running program`,
      `"${st.name}" is stopped and restarted from initial state — all cyclic ` +
        `state is lost (retain bytes persist). For a state-preserving online ` +
        `change, build the package with --change-against and upload it ` +
        `via shadow run (Debug → Run) instead.`,
      'deploy anyway — reset state',
      'deploy-restart',
    );
  }

  setCtlUrl(url: string): void {
    this.host.evOff?.();
    this.host.evOff = undefined;
    this.host.wsOff?.();
    this.host.wsOff = undefined;
    this.host.ctl = new PlcCtl(url);
    localStorage.setItem('tether.plc.ctlUrl', url);
    this.host.autoBuildCtl.reset();
    this.refreshCtl();
    this.host.autoBuildCtl.schedule(250);
  }

  /** /ws event subscription; coalesces refresh storms. */
  openEvents(): void {
    if (this.host.evOff) return;
    this.host.evOff = this.host.ctl.events((e) => {
      if (e.type === EV.FAULT && e.payload.length >= 4) {
        const rc = new DataView(e.payload.buffer, e.payload.byteOffset).getInt32(0, true);
        this.host.flash(`PLC fault (rc=${rc}) — see Debug → Run for details`);
      }
      if (e.type === EV.DBG_BREAK && e.payload.length >= 8) {
        const d = new DataView(e.payload.buffer, e.payload.byteOffset);
        const handle = d.getUint32(0, true);
        const task = d.getUint32(4, true);
        /* correlate with a source breakpoint when the handle is one of
           ours — the flash then names the line instead of the handle */
        const src = [...this.host.bpHandles.entries()].find(([, h]) => h === handle);
        if (src) {
          const [key] = src;
          const bp = (this.host.project.srcBreaks ?? []).find((b) => `${b.pou}:${b.line}` === key);
          this.host.flash(
            bp
              ? `breakpoint hit: ${bp.pou} line ${bp.line} — ${bp.expr}; task ${task} suspended`
              : `breakpoint hit: ${key} — task ${task} suspended`,
          );
        } else {
          this.host.flash(`trigger ${handle} hit on task ${task}`);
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
        this.host.watchVals.set(h, vals);
        this.host.requestUpdate();
      }
      if (e.type === EV.USER && e.payload.length >= 20) {
        const d = new DataView(e.payload.buffer, e.payload.byteOffset);
        this.host.flash(
          `event #${d.getUint32(0, true)}: ${this.host.eventsCtl.evStateName(d.getUint32(4, true))} ` +
            `(${this.host.eventsCtl.sevName(d.getUint32(16, true))} severity)`,
        );
      }
      if (
        e.type === EV.PROG_TRANSITION ||
        e.type === EV.FAULT ||
        e.type === EV.DBG_BREAK ||
        e.type === EV.USER
      ) {
        if (this.host.evTimer === undefined)
          this.host.evTimer = window.setTimeout(() => {
            this.host.evTimer = undefined;
            void this.refreshCtl();
          }, 150);
      }
    });
  }

  refreshCtl = async (): Promise<void> => {
    this.host.ctlOk = await this.host.ctl.health();
    this.host.ctlErr = '';
    if (!this.host.ctlOk) {
      this.host.evOff?.();
      this.host.evOff = undefined;
      this.host.wsOff?.();
      this.host.wsOff = undefined;
    }
    if (this.host.ctlOk) {
      this.openEvents();
      /* a dropped /ws must flip the banner immediately — without this
         ctlOk stays stale-true until the next manual refresh */
      this.host.wsOff?.();
      this.host.wsOff = this.host.ctl.ws.onClose(() => {
        this.host.ctlOk = false;
        this.host.evOff?.();
        this.host.evOff = undefined;
        this.host.requestUpdate();
      });
      /* one-shot remote hydrate: the project dir's manifest.ui is the
         persisted document — adopt it unless the user already edited
         locally this session */
      if (!this.host.remoteLoaded) {
        this.host.remoteLoaded = true;
        if (!this.host.localDirty) {
          void loadRemoteProject(this.host.ctl).then((rp) => {
            if (rp && !this.host.localDirty) {
              this.host.project = rp;
              this.host.selPou = rp.fbd.pous[0]?.id ?? '';
              this.host.selNet = 0;
              saveProject(rp);
              this.host.autoBuildCtl.schedule(250);
              this.host.requestUpdate();
            }
          });
        }
      }
      /* workspace label truth: projInfo used to load only when the
         Project pane opened, so the explorer kept claiming
         "browser-local — no workspace" on a bound backend. Probe it
         once per session alongside the doc hydrate. */
      if (!this.host.projectCtl.projInfoProbed) {
        this.host.projectCtl.projInfoProbed = true;
        void remoteProjectInfo(this.host.ctl).then((i) => {
          this.host.projInfo = i;
          this.host.requestUpdate();
        });
      }
      try {
        [
          this.host.prog,
          this.host.rt,
          this.host.retain,
          this.host.dbg,
          this.host.forces,
          this.host.breaks,
          this.host.trace,
          this.host.watches,
          this.host.shadow,
          this.host.alarms,
          this.host.alarmStats,
          this.host.alarmHist,
          this.host.histChans,
          this.host.mqttConns,
        ] = await Promise.all([
          this.host.ctl.progStatus().catch(() => undefined),
          this.host.ctl.rtStatus().catch(() => undefined),
          this.host.ctl.retainStatus().catch(() => undefined),
          this.host.ctl.dbgState().catch(() => undefined),
          this.host.ctl.dbgForceList().catch(() => undefined),
          this.host.ctl.dbgBreakList().catch(() => undefined),
          this.host.ctl.dbgTraceStatus().catch(() => undefined),
          this.host.ctl.dbgWatchList().catch(() => undefined),
          this.host.ctl.shadowStatus().catch(() => undefined),
          this.host.ctl.evlogList().catch(() => undefined),
          this.host.ctl.evlogStats().catch(() => undefined),
          this.host.ctl.evlogHistory(24).catch(() => undefined),
          this.host.ctl.histList().catch(() => undefined),
          this.host.ctl.mqttStatus().catch(() => undefined),
        ]);
        this.host.shadowDiffs = this.host.shadow?.loaded
          ? await this.host.ctl.shadowCompare().catch(() => undefined)
          : undefined;
        /* client-side force expiry (the ctl ABI has no TTL): clear
           forces this page armed once their deadline passes, and
           forget handles the runtime no longer lists */
        if (this.host.forces && this.host.forceExpiry.size) {
          const live = new Set(this.host.forces.map((f) => f.handle));
          const now = Date.now();
          const expired = [...this.host.forceExpiry.entries()].filter(
            ([h, exp]) => live.has(h) && exp <= now,
          );
          for (const h of [...this.host.forceExpiry.keys()])
            if (!live.has(h)) this.host.forceExpiry.delete(h);
          for (const [h] of expired) {
            this.host.forceExpiry.delete(h);
            await this.host.ctl.dbgForceClear(h).catch(() => undefined);
          }
          if (expired.length) this.host.forces = await this.host.ctl.dbgForceList().catch(() => this.host.forces);
        }
        this.host.stnavCtl.reconcileSrcBreaks();
        /* journal fetch only pays off while the Events pane is
           open — keep the map warm otherwise cheaply            */
        if (this.host.pane === 'events' && this.host.mqttConns?.length) {
          const conns = this.host.mqttConns.slice(0, 8);
          const jr = await Promise.all(
            conns.map((c) => this.host.ctl.mqttJournal(c.handle, 0, 64).catch(() => undefined)),
          );
          jr.forEach((j, i) => {
            const c = conns[i];
            if (j && c) this.host.mqttJournals.set(c.handle, j);
          });
        }
      } catch (e) {
        this.host.ctlErr = ctlErrText(e);
      }
    }
    this.host.requestUpdate();
  };

  ctlOp = async (name: string, op: () => Promise<unknown>): Promise<void> => {
    try {
      await op();
      this.host.ctlErr = '';
      await this.refreshCtl();
    } catch (e) {
      this.host.ctlErr = `${name}: ${ctlErrText(e)}`;
      this.host.requestUpdate();
    }
  };

  onPkgFile = async (e: Event): Promise<void> => {
    const file = (e.target as HTMLInputElement).files?.[0];
    if (!file) return;
    const bytes = new Uint8Array(await file.arrayBuffer());
    this.host.deployFrac = 0;
    this.host.requestUpdate();
    try {
      if (!(await this.confirmDeployRestart())) {
        this.host.flash('deploy cancelled — shadow run is the state-preserving path');
        return;
      }
      const uuid = await this.host.ctl.deploy(bytes, 0, (f) => {
        this.host.deployFrac = f;
        this.host.requestUpdate();
      });
      await this.activateDeployed(uuid);
      void noteDeployedPackage(this.host.ctl, bytes).catch(() => {});
      this.host.ctlErr = '';
      this.host.flash(`deployed ${file.name} → ${uuid.slice(0, 8)}`);
      await this.refreshCtl();
    } catch (e2) {
      this.host.ctlErr = `deploy: ${ctlErrText(e2)}`;
    } finally {
      this.host.deployFrac = undefined;
      this.host.requestUpdate();
    }
  };
}
