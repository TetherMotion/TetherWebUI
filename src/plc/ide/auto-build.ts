/** composition layer: debounced automatic project builds.
 *
 * Editing already autosaves the document. This controller turns those
 * save points into deployment-ready `.tplc` artifacts on the serve
 * backend. It deliberately does NOT deploy: replacing a running program
 * resets cyclic state and remains an explicit user decision.
 */
import { buildArtifactKey, compileProject, hasCompileContent, injectDeployMap } from '../build';
import type { TetherPlcIde } from '../plc-ide';

export class AutoBuildCtl {
  private timer?: number;
  private running = false;
  private retry = false;
  private lastTransportFlash = 0;
  /** artifact key of the latest completed server compile — success or
      compile failure. The server-side compile cache decides whether an
      unchanged key is cheap; the client still sends unchanged inputs so
      library/compiler changes on the backend cannot be hidden by a
      purely client-side key. */
  private lastKey = '';
  /** latest deployable package for `lastKey` (deploy-map injected when
      the project has one). Undefined after compile/link/map errors. */
  package?: Uint8Array;

  constructor(private host: TetherPlcIde) {}

  schedule(delayMs = 700): void {
    if (this.timer !== undefined) window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => {
      this.timer = undefined;
      void this.run();
    }, delayMs);
  }

  cancel(): void {
    if (this.timer !== undefined) window.clearTimeout(this.timer);
    this.timer = undefined;
    this.retry = false;
  }

  /** Forget artifacts tied to a previous backend/session. */
  reset(): void {
    this.cancel();
    this.lastKey = '';
    this.package = undefined;
  }

  /** Cached package when it exactly matches the current compile inputs
      plus deploy map. */
  currentPackage(): Uint8Array | undefined {
    return this.lastKey && this.lastKey === buildArtifactKey(this.host.project)
      ? this.package
      : undefined;
  }

  /** Force an immediate build for an explicit deploy/start. Waits out
      any in-flight or scheduled build, kicks one off when the cached
      package is stale, and resolves with the deploy-ready package —
      or undefined when the project has no compilable content or the
      build failed (diagnostics carry the reason). */
  async buildNow(): Promise<Uint8Array | undefined> {
    if (this.timer !== undefined) {
      window.clearTimeout(this.timer);
      this.timer = undefined;
    }
    const deadline = Date.now() + 30_000;
    if (this.currentPackage() === undefined && !this.running) void this.run();
    while (Date.now() < deadline) {
      const pkg = this.currentPackage();
      if (pkg !== undefined) return pkg;
      /* settled with no artifact: compile failure, empty project, or a
         deferred run that already rescheduled itself keeps the timer
         set — only a fully quiet controller means "no package". */
      if (!this.running && !this.host.compiling && this.timer === undefined) break;
      await new Promise((r) => setTimeout(r, 150));
    }
    return this.currentPackage();
  }

  private async run(): Promise<void> {
    if (this.running) {
      this.retry = true;
      return;
    }
    /* A manual check/build owns the compile slot. Try again shortly
       instead of dropping the edit that triggered this run. */
    if (this.host.compiling) {
      this.schedule(350);
      return;
    }
    this.running = true;
    this.host.compiling = true;
    this.host.compileActivity = 'build';
    let key = '';
    try {
      this.host.flushStEditors();
      await this.host.ensureLibSources();
      /* A blank project has nothing a compiler could turn into a
         program — building it only produces `no PROGRAM found` noise
         on a fresh canvas. Clear stale results from deleted content
         instead. */
      if (!hasCompileContent(this.host.project)) {
        this.host.diags = [];
        this.host.compileStatus = undefined;
        this.package = undefined;
        this.lastKey = '';
        return;
      }
      key = buildArtifactKey(this.host.project);
      const r = await compileProject(this.host.ctl, this.host.project, true);
      this.host.diagsAuto = true;
      this.host.diags = r.diags;
      this.host.compileStatus = { ok: r.ok, errors: r.errors, at: Date.now(), kind: 'build' };
      this.package = undefined;
      if (r.ok && r.package) {
        let pkg = r.package;
        if (this.host.project.deployMap?.trim()) {
          try {
            pkg = await injectDeployMap(this.host.ctl, pkg, this.host.project.deployMap);
          } catch {
            /* the compile itself is valid; only the deployment-ready
               artifact is unavailable, so do not cache the key */
            this.host.requestUpdate();
            return;
          }
        }
        this.package = pkg;
      }
      this.lastKey = key;
    } catch {
      /* Transport failures are transient and already represented by the
         target/ctl status. Keep the previous compile diagnostics rather
         than manufacturing a fake compile error on every keystroke, but
         do not let a stale green build chip imply the current source
         compiled. Throttle the toast so offline editing remains usable. */
      if (key && key !== this.lastKey) this.host.compileStatus = undefined;
      const now = Date.now();
      if (now - this.lastTransportFlash > 10_000) {
        this.lastTransportFlash = now;
        this.host.flash('auto-build backend unreachable — diagnostics/package are stale');
      }
    } finally {
      this.host.compiling = false;
      this.host.compileActivity = undefined;
      this.running = false;
      const dirty = key !== '' && buildArtifactKey(this.host.project) !== key;
      if (this.retry || dirty) {
        this.retry = false;
        this.schedule(80);
      } else {
        this.retry = false;
      }
    }
  }
}
