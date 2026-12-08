/**
 * <servo-run> — Servo Magician Run section (plan §3.6): live control +
 * live viewing.
 *
 * Control strip (state badge, τ progress, Start/Pause/Resume/Abort),
 * logarithmic speed-override slider (debounced override.set + 5% geometry
 * preset), per-axis torque-limit controls, per-axis stall lamps with an
 * event line, and a frozen-clock banner. Live plots render the polled
 * machine.servo.trace ring through <servo-vplot> at display rate; the
 * visible plot set follows the armed spec's recommendedPlots.
 */
import { html, LitElement, nothing, TemplateResult } from 'lit';
import { DataHub } from '../../data/hub';
import { icon } from '../../icons';
import {
  ServoAxesResult,
  ServoControlResult,
  ServoExecStatus,
  ServoRunInfo,
  ServoRunSample,
  ServoState,
  ServoTestConfig,
  ServoTestSpec,
} from '../servo-state';
import { makeTrajectory } from '../trajectory';
import '../plots/volcano-plot';
import { ServoVPlot } from '../plots/volcano-plot';
import '../lease-bar';
import { VolcanoPlotCanvas } from '../../vendor/volcanoplot';

const OVERRIDE_MIN = 0.01;
const OVERRIDE_MAX = 2.0;
const OVERRIDE_MID = 1.0;

/** Log-scale slider position 0..1 ↔ override factor. */
export function overrideToSlider(factor: number): number {
  const f = Math.min(OVERRIDE_MAX, Math.max(OVERRIDE_MIN, factor));
  return Math.log(f / OVERRIDE_MIN) / Math.log(OVERRIDE_MAX / OVERRIDE_MIN);
}
export function sliderToOverride(t: number): number {
  return OVERRIDE_MIN * Math.pow(OVERRIDE_MAX / OVERRIDE_MIN, Math.min(1, Math.max(0, t)));
}

const ACTIVE_STATES = new Set(['armed', 'running', 'paused_user', 'stall_frozen', 'completing']);
const TERMINAL_STATES = new Set(['idle', 'completed', 'aborted', 'faulted']);

interface PlotHandle {
  el: ServoVPlot;
  handles: Map<string, number>;
  kind: string;
  lastCount: number;
}

export class ServoRun extends LitElement {
  declare hub?: DataHub;
  declare servo?: ServoState;

  static properties = {
    hub: { attribute: false },
    servo: { attribute: false },
  };

  private specs: ServoTestSpec[] = [];
  private specsLoaded = false;
  private axes?: ServoAxesResult;
  private axesAt = 0;
  private runInfo?: ServoRunInfo;
  private runInfoId = 0;
  private lastConfig?: ServoTestConfig;

  private overrideUi = 1.0; // displayed factor (may lead the applied value)
  private overrideTimer?: number;
  private torqueEdits = new Map<number, number>();
  private torqueTimer?: number;

  private eventLog: string[] = [];
  private lastState = '';
  private lastRunId = 0;

  private plots: PlotHandle[] = [];
  private rafId = 0;
  private specsRequested = false;

  createRenderRoot(): this {
    return this;
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.servo?.addEventListener('update', this.onServoUpdate);
    this.servo?.startLive(50);
    void this.loadSpecs();
    this.rafId = requestAnimationFrame(this.renderLoop);
    // Consume a pending arm from the Tests section ("Run this test").
    void this.consumePending();
  }

  disconnectedCallback(): void {
    this.servo?.removeEventListener('update', this.onServoUpdate);
    cancelAnimationFrame(this.rafId);
    if (this.overrideTimer) window.clearTimeout(this.overrideTimer);
    if (this.torqueTimer) window.clearTimeout(this.torqueTimer);
    super.disconnectedCallback();
  }

  willUpdate(changed: Map<string, unknown>): void {
    if (changed.has('servo')) {
      this.servo?.addEventListener('update', this.onServoUpdate);
      this.servo?.startLive(50);
      void this.consumePending();
    }
  }

  private onServoUpdate = (): void => {
    const st = this.servo?.status;
    if (st) {
      if (st.state !== this.lastState || st.runId !== this.lastRunId) {
        this.lastState = st.state;
        this.lastRunId = st.runId;
        this.logEvent(st);
        if (st.runId && st.runId !== this.runInfoId) void this.loadRunInfo(st.runId);
        this.syncControls(st);
        this.rebuildPlotsIfNeeded();
      }
      // Refresh axis feedback ~1 Hz for lamps.
      const now = performance.now();
      if (now - this.axesAt > 1000) {
        this.axesAt = now;
        void this.servo
          ?.axesGet()
          .then((a) => {
            this.axes = a;
            this.requestUpdate();
          })
          .catch(() => undefined);
      }
    }
    this.requestUpdate();
  };

  private async consumePending(): Promise<void> {
    const servo = this.servo;
    const cfg = servo?.pendingRun;
    if (!servo || !cfg) return;
    servo.pendingRun = undefined;
    this.lastConfig = cfg;
    this.logEventLine(`armed ${cfg.kind} on axes [${cfg.axes.join(',')}]`);
    // "Run this test" means run — start immediately.
    try {
      const res = await servo.start();
      if (!res.ok) this.logEventLine(`start rejected: ${res.message || res.state}`);
    } catch (e) {
      this.logEventLine(`start failed: ${e instanceof Error ? e.message : e}`);
    }
  }

  private logEvent(st: ServoExecStatus): void {
    const bits = [`state → ${st.state}`];
    if (st.endReason) bits.push(st.endReason);
    if (st.runId) bits.push(`run ${st.runId}`);
    this.logEventLine(bits.join(' · '));
  }

  private logEventLine(text: string): void {
    this.eventLog.push(`${new Date().toLocaleTimeString()}  ${text}`);
    if (this.eventLog.length > 40) this.eventLog.splice(0, this.eventLog.length - 40);
  }

  private syncControls(st: ServoExecStatus): void {
    if (st.speedOverride > 0) this.overrideUi = st.speedOverride;
  }

  private async loadSpecs(): Promise<void> {
    const servo = this.servo;
    if (!servo || this.specsLoaded) return;
    this.specsLoaded = true;
    try {
      this.specs = await servo.testsList();
      this.rebuildPlotsIfNeeded();
    } catch {
      this.specs = [];
    }
    this.requestUpdate();
  }

  private async loadRunInfo(runId: number): Promise<void> {
    const servo = this.servo;
    if (!servo) return;
    try {
      this.runInfo = await servo.runInfo(runId);
      this.runInfoId = runId;
      this.rebuildPlotsIfNeeded();
    } catch {
      /* run may not be sealed yet */
    }
  }

  /** The TestSpec matching the active/last run's config, for plot layout. */
  private activeSpec(): ServoTestSpec | undefined {
    const kind = this.runInfo?.config.kind ?? this.servo?.pendingRun?.kind ?? this.lastConfig?.kind;
    if (!kind) return undefined;
    return this.specs.find((s) => s.name === kind);
  }

  private activeConfig(): ServoTestConfig | undefined {
    return this.runInfo?.config ?? this.servo?.pendingRun ?? this.lastConfig;
  }

  // ---- plot layout ------------------------------------------------------------

  private desiredPlots(): { kind: string; title: string }[] {
    const spec = this.activeSpec();
    const rec = spec?.recommendedPlots ?? [];
    const out: { kind: string; title: string }[] = [];
    const has = (k: string) => rec.includes(k);
    const axes = this.servo?.capabilities?.axisCount ?? 3;
    if (has('xy-overlay') || has('xyz-trace')) {
      out.push({
        kind: axes >= 3 ? 'xyz-trace' : 'xy-overlay',
        title: axes >= 3 ? 'X/Y/Z trace — ideal vs actual' : 'X/Y trace — ideal vs actual',
      });
    }
    if (has('ideal-vs-actual'))
      out.push({ kind: 'ideal-vs-actual', title: 'Ideal vs actual (per axis)' });
    if (has('error-timeseries'))
      out.push({ kind: 'error-timeseries', title: 'Tracking error / lag (per axis)' });
    if (has('contour-error'))
      out.push({ kind: 'contour-error', title: 'Contour error (available post-run)' });
    // Always show the raw XY overlay for coordinated tests even when the
    // catalog doesn't list it (e.g. lissajous recommends only xy-overlay).
    if (!out.length && spec?.coordinated)
      out.push({ kind: 'xy-overlay', title: 'X/Y trace — ideal vs actual' });
    if (!out.length) out.push({ kind: 'ideal-vs-actual', title: 'Ideal vs actual (per axis)' });
    return out.slice(0, 4);
  }

  private rebuildPlotsIfNeeded(): void {
    const desired = this.desiredPlots()
      .map((p) => p.kind)
      .join(',');
    const current = this.plots.map((p) => p.kind).join(',');
    if (desired === current && this.plots.every((p) => p.el.isConnected)) return;
    // Rebuild: the VolcanoPlot op stream has no clear; recreate elements.
    for (const p of this.plots) p.el.remove();
    this.plots = [];
    const host = this.querySelector('.servo-run-plots');
    if (!host) return;
    for (const d of this.desiredPlots()) {
      const el = document.createElement('servo-vplot') as ServoVPlot;
      el.title = d.title;
      el.setAttribute('data-kind', d.kind);
      el.addEventListener('ready', () => this.onPlotReady(el, d.kind));
      host.appendChild(el);
      this.plots.push({ el, handles: new Map(), kind: d.kind, lastCount: 0 });
    }
  }

  protected updated(): void {
    // Plot hosts mount on first render; (re)build once the DOM exists.
    this.rebuildPlotsIfNeeded();
  }

  private onPlotReady(el: ServoVPlot, kind: string): void {
    const plot = el.plot;
    if (!plot) return;
    const handle = this.plots.find((p) => p.el === el);
    if (!handle) return;
    handle.handles.clear();
    const nAxes = this.servo?.capabilities?.axisCount ?? 3;
    const names = this.servo?.capabilities?.axisNames ?? ['X', 'Y', 'Z'];
    try {
      if (kind === 'xy-overlay' || kind === 'xyz-trace') this.buildPathScene(plot, kind);
      else if (kind === 'ideal-vs-actual') this.buildIdealActualScene(plot, nAxes, names);
      else if (kind === 'error-timeseries') this.buildErrorScene(plot, nAxes, names);
      else this.buildPlaceholderScene(plot, kind);
    } catch {
      /* bundle quirks — leave the canvas blank rather than crash the page */
    }
    plot.render();
  }

  // ---- scene builders ---------------------------------------------------------

  /** Ideal path from the armed config via the trajectory mirror. */
  private idealPathSamples(cfg: ServoTestConfig | undefined, n = 400) {
    const traj = cfg
      ? makeTrajectory({
          kind: cfg.kind,
          axes: cfg.axes,
          centerMm: cfg.centerMm ?? [0, 0, 0],
          params: Object.fromEntries((cfg.params ?? []).map((p) => [p.key, p.value])),
          durationSec: cfg.durationSec ?? 10,
        })
      : null;
    const xs: number[] = [],
      ys: number[] = [],
      zs: number[] = [];
    if (!traj) return { xs, ys, zs };
    const pos = new Array(9).fill(0);
    const vel = new Array(9).fill(0);
    for (let i = 0; i <= n; i++) {
      traj.evaluate(i / n, pos, vel);
      xs.push(pos[cfg!.axes[0] ?? 0]!);
      ys.push(pos[cfg!.axes[1] ?? 1]!);
      zs.push(pos[cfg!.axes[2] ?? 2]!);
    }
    return { xs, ys, zs };
  }

  private buildPathScene(plot: VolcanoPlotCanvas, kind: string): void {
    const cfg = this.activeConfig();
    const ideal = this.idealPathSamples(cfg);
    if (ideal.xs.length > 1) {
      const h = plot.line(ideal.xs, ideal.ys, '#8888ff');
      const handle = this.plots.find((p) => p.el.plot === plot);
      if (handle) handle.handles.set('ideal', h);
      if (kind === 'xyz-trace' && ideal.zs.length) {
        // 3D overlay: re-plot on the current axes is not supported by the
        // 2D scene model — fall back to X/Y plus a Z-vs-τ strip handled by
        // ideal-vs-actual. Keep the 2D path.
      }
    }
    // Live actual path handle — fed from the trace ring each frame.
    const ax = cfg?.axes ?? [0, 1];
    const xs: number[] = [],
      ys: number[] = [];
    const h = plot.line(xs, ys, '#44dd88');
    const handle = this.plots.find((p) => p.el.plot === plot);
    if (handle) {
      handle.handles.set('actual', h);
      handle.handles.set('ax0', ax[0] ?? 0);
      handle.handles.set('ax1', ax[1] ?? 1);
    }
    plot.xlabel('X (mm)');
    plot.ylabel('Y (mm)');
    plot.title('');
  }

  private buildIdealActualScene(plot: VolcanoPlotCanvas, nAxes: number, names: string[]): void {
    const n = Math.min(3, Math.max(1, nAxes));
    const rows = Math.min(n, 3);
    const handle = this.plots.find((p) => p.el.plot === plot);
    if (!handle) return;
    const cfgAxes = this.activeConfig()?.axes ?? [0, 1, 2];
    for (let i = 0; i < rows; i++) {
      const axIdx = plot.subplot(rows, 1, i);
      const idealH = plot.line([], [], '#8888ff');
      const actualH = plot.line([], [], '#ff8844');
      handle.handles.set(`ideal-${i}`, idealH);
      handle.handles.set(`actual-${i}`, actualH);
      handle.handles.set(`axis-${i}`, cfgAxes[i] ?? i);
      plot.xlabel('τ (s)');
      plot.ylabel(`${names[cfgAxes[i] ?? i] ?? `A${i}`} (mm)`);
      void axIdx;
    }
  }

  private buildErrorScene(plot: VolcanoPlotCanvas, nAxes: number, names: string[]): void {
    const cfg = this.activeConfig();
    const n = Math.min(cfg?.axes.length ?? 1, 3);
    const rows = Math.max(1, Math.min(3, n));
    const handle = this.plots.find((p) => p.el.plot === plot);
    if (!handle) return;
    const cfgAxes = cfg?.axes ?? [0, 1, 2];
    for (let i = 0; i < rows; i++) {
      plot.subplot(rows, 1, i);
      const lagH = plot.line([], [], '#ff5566');
      const tqH = plot.line([], [], '#44bbff');
      handle.handles.set(`lag-${i}`, lagH);
      handle.handles.set(`torque-${i}`, tqH);
      handle.handles.set(`axis-${i}`, cfgAxes[i] ?? i);
      plot.xlabel('τ (s)');
      plot.ylabel(`${names[cfgAxes[i] ?? i] ?? `A${i}`} (mm / %)`);
    }
  }

  private buildPlaceholderScene(plot: VolcanoPlotCanvas, kind: string): void {
    plot.text(0.5, 0.5, `${kind} — computed after the run seals`, 'figure');
  }

  // ---- render loop ---------------------------------------------------------------

  /** rAF pump: push new trace samples into the live plot handles. */
  private renderLoop = (): void => {
    this.rafId = requestAnimationFrame(this.renderLoop);
    const servo = this.servo;
    if (!servo || !this.plots.length) return;
    const trace = servo.trace;
    for (const ph of this.plots) {
      if (!ph.el.plot || !ph.handles.size) continue;
      const count = trace.length;
      if (count === ph.lastCount) continue;
      ph.lastCount = count;
      this.feedPlot(ph, trace);
      ph.el.plot.renderIfStale();
    }
  };

  private feedPlot(ph: PlotHandle, trace: ServoRunSample[]): void {
    const plot = ph.el.plot;
    if (!plot) return;
    // Keep the newest ~30 s of τ for live viewing.
    const last = trace[trace.length - 1];
    if (!last) return;
    const t0 = last.tauSec - 30;
    let start = 0;
    while (start < trace.length - 1 && trace[start]!.tauSec < t0) start++;
    const win = trace.slice(start);
    if (!win.length) return;

    if (ph.kind === 'xy-overlay' || ph.kind === 'xyz-trace') {
      const ax0 = Number(ph.handles.get('ax0') ?? 0);
      const ax1 = Number(ph.handles.get('ax1') ?? 1);
      const xs = win.map((s) => s.actualPosMm[ax0] ?? 0);
      const ys = win.map((s) => s.actualPosMm[ax1] ?? 0);
      const h = ph.handles.get('actual');
      if (h !== undefined) plot.setData(h, xs, ys);
    } else if (ph.kind === 'ideal-vs-actual') {
      const n = Math.min(3, this.servo?.capabilities?.axisCount ?? 3);
      for (let i = 0; i < n; i++) {
        const ax = Number(ph.handles.get(`axis-${i}`) ?? i);
        const ts = win.map((s) => s.tauSec);
        const ideal = win.map((s) => s.idealPosMm[ax] ?? 0);
        const actual = win.map((s) => s.actualPosMm[ax] ?? 0);
        const hi = ph.handles.get(`ideal-${i}`);
        const ha = ph.handles.get(`actual-${i}`);
        if (hi !== undefined) plot.setData(hi, ts, ideal);
        if (ha !== undefined) plot.setData(ha, ts, actual);
      }
    } else if (ph.kind === 'error-timeseries') {
      const n = Math.min(3, this.activeConfig()?.axes.length ?? 1);
      for (let i = 0; i < n; i++) {
        const ax = Number(ph.handles.get(`axis-${i}`) ?? i);
        const ts = win.map((s) => s.tauSec);
        const lag = win.map((s) => s.lagMm[ax] ?? 0);
        const tq = win.map((s) => s.torquePercent[ax] ?? 0);
        const hl = ph.handles.get(`lag-${i}`);
        const ht = ph.handles.get(`torque-${i}`);
        if (hl !== undefined) plot.setData(hl, ts, lag);
        if (ht !== undefined) plot.setData(ht, ts, tq);
      }
    }
  }

  // ---- controls ------------------------------------------------------------------

  private async callServo(fn: () => Promise<ServoControlResult>, okMsg: string): Promise<void> {
    try {
      const r = await fn();
      if (!r.ok) this.logEventLine(`${okMsg} rejected: ${r.message || r.state}`);
    } catch (e) {
      this.logEventLine(`${okMsg} failed: ${e instanceof Error ? e.message : e}`);
    }
  }

  private onOverrideInput(e: Event): void {
    const t = Number((e.target as HTMLInputElement).value);
    this.overrideUi = sliderToOverride(t);
    if (this.overrideTimer) window.clearTimeout(this.overrideTimer);
    this.overrideTimer = window.setTimeout(() => {
      void this.callServo(() => this.servo!.overrideSet(this.overrideUi), 'override.set');
    }, 100);
  }

  private setOverridePreset(f: number): void {
    this.overrideUi = f;
    if (this.overrideTimer) window.clearTimeout(this.overrideTimer);
    void this.callServo(() => this.servo!.overrideSet(f), 'override.set');
    this.requestUpdate();
  }

  private onTorqueInput(axis: number, e: Event): void {
    const v = Number((e.target as HTMLInputElement).value);
    this.torqueEdits.set(axis, v);
    if (this.torqueTimer) window.clearTimeout(this.torqueTimer);
    this.torqueTimer = window.setTimeout(() => {
      for (const [ax, pct] of this.torqueEdits) {
        void this.callServo(() => this.servo!.torqueLimitSet(ax, pct), 'torquelimit.set');
      }
      this.torqueEdits.clear();
    }, 150);
  }

  private setTorquePreset(axis: number, pct: number): void {
    this.torqueEdits.delete(axis);
    void this.callServo(() => this.servo!.torqueLimitSet(axis, pct), 'torquelimit.set');
    this.requestUpdate();
  }

  // ---- render ---------------------------------------------------------------------

  private renderControlStrip(st?: ServoExecStatus): TemplateResult | typeof nothing {
    const state = st?.state ?? 'idle';
    const active = ACTIVE_STATES.has(state);
    const progress = st && st.durationSec > 0 ? Math.min(1, st.tauSec / st.durationSec) : 0;
    return html`<div class="servo-run-strip">
      <span class="servo-state-badge state-${state}">${state.replace('_', ' ')}</span>
      <div class="servo-progress" title=${`τ = ${st?.tauSec.toFixed(3) ?? '—'} s`}>
        <div class="servo-progress-fill" style="width:${progress * 100}%"></div>
      </div>
      <span class="servo-progress-label"
        >${st ? `${st.tauSec.toFixed(2)} / ${st.durationSec.toFixed(2)} s` : '—'}</span
      >
      <div class="servo-run-buttons">
        ${
          state === 'armed'
            ? html`<button
                class="chip-btn primary"
                @click=${() => void this.callServo(() => this.servo!.start(), 'start')}
              >
                ${icon('play')} Start
              </button>`
            : nothing
        }
        ${
          state === 'running'
            ? html`<button
                class="chip-btn"
                @click=${() => void this.callServo(() => this.servo!.pause(), 'pause')}
              >
                ${icon('pause')} Pause
              </button>`
            : nothing
        }
        ${
          state === 'paused_user' || state === 'stall_frozen'
            ? html`<button
                class="chip-btn"
                @click=${() => void this.callServo(() => this.servo!.resume(), 'resume')}
              >
                ${icon('play')} Resume
              </button>`
            : nothing
        }
        ${
          active
            ? html`<button
                class="chip-btn danger"
                @click=${() => void this.callServo(() => this.servo!.abort('user abort'), 'abort')}
              >
                ${icon('square')} Abort
              </button>`
            : nothing
        }
      </div>
      ${
        st?.endReason && TERMINAL_STATES.has(state)
          ? html`<span class="servo-endreason">${st.endReason}</span>`
          : nothing
      }
    </div>`;
  }

  private renderOverride(st?: ServoExecStatus): TemplateResult | typeof nothing {
    const applied = st?.speedOverride ?? 1;
    const shown = this.overrideUi;
    return html`<div class="servo-override">
      <label>
        Speed override
        <strong>${(shown * 100).toFixed(0)}%</strong>
        ${Math.abs(shown - applied) > 0.001 ? html`<em>(applied ${(applied * 100).toFixed(0)}%)</em>` : nothing}
      </label>
      <input
        type="range"
        aria-label="Speed override"
        min="0"
        max="1"
        step="0.001"
        .value=${String(overrideToSlider(shown))}
        @input=${(e: Event) => this.onOverrideInput(e)}
      />
      <div class="servo-presets">
        <button class="chip-btn" @click=${() => this.setOverridePreset(0.05)}>
          5% geometry check
        </button>
        <button class="chip-btn" @click=${() => this.setOverridePreset(0.25)}>25%</button>
        <button class="chip-btn" @click=${() => this.setOverridePreset(0.5)}>50%</button>
        <button class="chip-btn" @click=${() => this.setOverridePreset(1)}>100%</button>
      </div>
    </div>`;
  }

  private renderTorque(st?: ServoExecStatus): TemplateResult | typeof nothing {
    const names = this.servo?.capabilities?.axisNames ?? [];
    const n = names.length || this.servo?.capabilities?.axisCount || 0;
    if (!n) return nothing;
    return html`<div class="servo-torque">
      <label>Torque limits <em>(% of rated — restored at run end)</em></label>
      <div class="servo-torque-grid">
        ${Array.from({ length: n }, (_, i) => {
          const current = st?.torqueLimitPercent?.[i] ?? 100;
          const edited = this.torqueEdits.get(i);
          const shown = edited ?? current;
          return html`<div class="servo-torque-axis">
            <span class="servo-axis-name">${names[i] ?? `A${i}`}</span>
            <input
              type="range"
              min="1"
              max="100"
              step="1"
              .value=${String(shown)}
              @input=${(e: Event) => this.onTorqueInput(i, e)}
            />
            <input
              type="number"
              class="servo-torque-num"
              min="1"
              max="100"
              .value=${String(shown)}
              @input=${(e: Event) => this.onTorqueInput(i, e)}
            />
            <span class="servo-presets">
              ${[100, 50, 25].map(
                (p) =>
                  html`<button class="chip-btn" @click=${() => this.setTorquePreset(i, p)}>
                    ${p}%
                  </button>`,
              )}
            </span>
          </div>`;
        })}
      </div>
    </div>`;
  }

  private renderLamps(st?: ServoExecStatus): TemplateResult | typeof nothing {
    const names = this.servo?.capabilities?.axisNames ?? [];
    const n = names.length || this.servo?.capabilities?.axisCount || 0;
    if (!n) return nothing;
    const stalled = new Set(st?.stalled ?? []);
    const frozen = new Set(st?.frozen ?? []);
    return html`<div class="servo-lamps">
      ${Array.from({ length: n }, (_, i) => {
        const fb = this.axes?.axes[i]?.feedback;
        const cls = fb?.faulted
          ? 'fault'
          : frozen.has(i)
            ? 'frozen'
            : stalled.has(i)
              ? 'stalled'
              : fb?.enabled
                ? 'enabled'
                : 'off';
        const label = fb?.faulted
          ? 'fault'
          : frozen.has(i)
            ? 'τ frozen'
            : stalled.has(i)
              ? 'stalled'
              : fb?.enabled
                ? 'enabled'
                : 'off';
        return html`<span
          class="servo-lamp ${cls}"
          title=${`${names[i] ?? `axis ${i}`}: ${label}${fb?.faulted ? ' — drive fault' : ''}`}
        ></span>`;
      })}
      <span class="servo-lamp-legend">${names.map((n2, i) => `${n2}`).join(' · ') || ''}</span>
    </div>`;
  }

  private renderPlots(): TemplateResult | typeof nothing {
    return html`<div class="servo-run-plots"></div>`;
  }

  private renderEvents(): TemplateResult | typeof nothing {
    if (!this.eventLog.length) return nothing;
    return html`<div class="servo-eventlog">
      ${this.eventLog.slice(-6).map((l) => html`<div class="servo-eventline">${l}</div>`)}
    </div>`;
  }

  protected render(): TemplateResult | typeof nothing {
    const servo = this.servo;
    if (!servo) return nothing;
    const st = servo.status;
    const frozen = !!st && (st.state === 'stall_frozen' || (st.frozen?.length ?? 0) > 0);
    const cfg = this.activeConfig();
    return html`<div class="servo-run">
      <servo-lease-bar .hub=${this.hub} .servo=${servo} scope="machine"></servo-lease-bar>
      ${
        frozen
          ? html`<div class="servo-frozen-banner">
              ${icon('triangle-alert')} Clock frozen — stalled axis still applying torque. Move the
              axis clear or abort.
            </div>`
          : nothing
      }
      ${
        cfg
          ? html`<div class="servo-run-config">
              Armed: <strong>${cfg.kind}</strong> on axes [${cfg.axes.join(', ')}]
              ${this.runInfo?.runId ? html`· run #${this.runInfo.runId}` : nothing}
            </div>`
          : html`<p class="widget-empty">
              No active test — pick one in the Test library and press “Run this test”, or arm from
              the API.
            </p>`
      }
      ${this.renderControlStrip(st)} ${this.renderOverride(st)} ${this.renderTorque(st)}
      ${this.renderLamps(st)} ${this.renderPlots()} ${this.renderEvents()}
    </div>`;
  }
}

customElements.define('servo-run', ServoRun);
