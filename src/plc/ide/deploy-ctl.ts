/** composition layer: build/deploy workflow, ctl event subscription and ctl operation helpers. */
import { ctlErrText, EV, PlcCtl } from '../ctl';
import { buildArtifactKey, hasCompileContent, noteDeployedPackage } from '../build';
import { loadRemoteProject, remoteProjectInfo, saveProject } from '../store';
import type { TetherPlcIde } from '../plc-ide';

export class DeployCtl {
  constructor(private host: TetherPlcIde) {}
  /** artifact key of the package last handed to a runtime — lets
      start skip a redundant redeploy when nothing changed. */
  private deployedKey?: string;
  private busy = false;

  /**
   * Deploy the latest auto-built package and ensure the program runs.
   * force=true always redeploys (restart); otherwise an unchanged
   * artifact only resumes a stopped program. Works against a live ctl
   * backend (hot in-process swap) and with none (the serve auto-rt
   * supervisor boots the frozen package running).
   */
  async deployAndStart(force = false): Promise<void> {
    if (this.busy) {
      this.host.flash('deploy already in progress…');
      return;
    }
    this.busy = true;
    this.host.ctlErr = '';
    this.host.deployErr = '';
    this.host.deployPhase = 'building…';
    this.host.requestUpdate();
    try {
      /* pending editor text must reach project.stSources BEFORE the
         artifact key is computed — a cached-package hit skips the
         auto-build's own flush */
      this.host.flushStEditors();
      /* SSH targets are established before building so the ctl endpoint all
         later operations reach is unambiguous. An already-active manually
         connected target counts even when this project stores no settings. */
      const useRemote = await this.host.targetCtl.ensureRemoteConnected();
      const pkg = await this.host.autoBuildCtl.buildNow();
      if (!pkg) {
        if (!hasCompileContent(this.host.project)) {
          /* nothing to deploy — start still resumes whatever program
             the target already runs (e.g. a package deployed outside
             this project); restart has nothing to rebuild either */
          const st = await this.host.ctl.progStatus().catch(() => undefined);
          if (st !== undefined && st.name && st.state !== 1) await this.host.ctl.progStart();
          await this.refreshCtl();
          return;
        }
        /* the build failed — this must stick in the runbar, not vanish
           as a 3 s toast: name the first error so the user knows what
           to fix without opening the Problems dock */
        const errs = (this.host.diags ?? []).filter((d) => d.severity === 'error');
        const n = this.host.compileStatus?.errors ?? errs.length;
        const first = errs[0]?.message ?? 'see the Problems dock';
        this.host.deployErr =
          `build failed — ${n || '?'} error(s): ${first}` +
          (errs.length > 1 ? ` (+${errs.length - 1} more)` : '');
        this.host.requestUpdate();
        return;
      }
      const key = buildArtifactKey(this.host.project);
      if (!force && this.deployedKey === key) {
        /* same artifact already deployed — just resume. When the ctl
           backend is gone (runtime restart in flight) fall through to
           deployPackage, which waits for the supervisor to respawn. */
        const st = await this.host.ctl.progStatus().catch(() => undefined);
        if (st !== undefined && st.name) {
          if (st.state !== 1) await this.host.ctl.progStart();
          await this.refreshCtl();
          return;
        }
      }
      if (!(await this.confirmDeployRestart())) {
        this.host.flash('deploy cancelled — shadow run is the state-preserving path');
        return;
      }
      /* The machine/runtime layer is content-fingerprinted: this is a no-op
         when the remote runtime-core already matches, and a freeze/resume
         executable replacement with rollback when tplc/runtime changed. */
      if (useRemote) await this.host.targetCtl.deployRuntime();
      this.host.inputSimCtl.inputSimSyms.clear();
      await this.deployPackage(pkg, key);
      this.host.deployErr = '';
      this.host.ctlErr = '';
      this.host.flash(
        `deployed — watch values in Debug → Watch, ` +
          `toggle inputs in Debug → I/O Image → simulate inputs`,
      );
      await this.refreshCtl();
    } catch (e) {
      this.host.deployErr = ctlErrText(e);
      this.host.ctlErr = this.host.deployErr;
      this.host.requestUpdate();
    } finally {
      this.busy = false;
      this.host.deployFrac = undefined;
      this.host.deployPhase = undefined;
      this.host.requestUpdate();
    }
  }

  /** Strict ctl-backend probe — /health body 'ok' means the runtime's
      ctl socket accepts connections; 'down' means serve is alive but
      no runtime is (PlcCtl.health() accepts both for UI reachability,
      so it cannot pick the deploy transport). */
  private async ctlUp(): Promise<boolean> {
    try {
      const r = await fetch(`${this.host.ctl.url}/health`);
      return r.ok && (await r.text()).trim() === 'ok';
    } catch {
      return false;
    }
  }

  /**
   * Hand a package to the runtime and make it the running program.
   * Two topologies: a live ctl backend gets the hot in-process swap
   * (DEPLOY_* → prepare → start, then the `deployed` freeze for crash
   * recovery); no backend means the serve auto-rt supervisor must boot
   * it — the `deployed` meta-op is the ONLY channel that tells serve
   * what to boot when the package came from the cached auto-build
   * (which never touches the compile meta-op), so it goes first and
   * the supervisor boots the program running.
   */
  private async deployPackage(pkg: Uint8Array, key?: string): Promise<void> {
    if (await this.ctlUp()) {
      this.host.deployPhase = 'deploying…';
      this.host.flash('deploying…');
      const uuid = await this.host.ctl.deploy(pkg, 0, (f) => {
        this.host.deployFrac = f;
        this.host.requestUpdate();
      });
      this.host.deployFrac = undefined;
      this.host.deployPhase = 'activating…';
      this.host.requestUpdate();
      await this.activateDeployed(uuid);
      void noteDeployedPackage(this.host.ctl, pkg).catch(() => {});
    } else {
      await noteDeployedPackage(this.host.ctl, pkg);
      this.host.deployPhase = 'starting runtime…';
      this.host.requestUpdate();
      this.host.flash('starting runtime…');
      const deadline = Date.now() + 25_000;
      let up = false;
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 400));
        if (await this.ctlUp()) {
          up = true;
          break;
        }
      }
      if (!up)
        throw new Error(
          'no runtime connected — the project is packaged and frozen for ' +
            'the auto-rt supervisor, but no runtime came up. Start ' +
            'tether-plc / tplc run (or connect a target), then try again.',
        );
      this.host.flash('runtime started — program running');
    }
    this.deployedKey = key;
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

  /** Forget deploy deduplication when the effective PLC target changes.
      The same artifact key on another machine is not evidence that machine
      runs the artifact. */
  resetTargetDeployment(): void {
    this.deployedKey = undefined;
  }

  setCtlUrl(url: string): void {
    this.host.evOff?.();
    this.host.evOff = undefined;
    this.host.wsOff?.();
    this.host.wsOff = undefined;
    this.host.ctl = new PlcCtl(url);
    localStorage.setItem('tether.plc.ctlUrl', url);
    this.host.autoBuildCtl.reset();
    this.resetTargetDeployment();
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
      void this.host.targetCtl.refreshRemoteStatus();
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
          if (expired.length)
            this.host.forces = await this.host.ctl.dbgForceList().catch(() => this.host.forces);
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
    this.host.requestUpdate();
    try {
      if (!(await this.confirmDeployRestart())) {
        this.host.flash('deploy cancelled — shadow run is the state-preserving path');
        return;
      }
      await this.deployPackage(bytes);
      this.host.deployErr = '';
      this.host.ctlErr = '';
      this.host.flash(`deployed ${file.name}`);
      await this.refreshCtl();
    } catch (e2) {
      this.host.deployErr = `deploy: ${ctlErrText(e2)}`;
      this.host.ctlErr = this.host.deployErr;
    } finally {
      this.host.deployFrac = undefined;
      this.host.deployPhase = undefined;
      this.host.requestUpdate();
    }
  };
}
