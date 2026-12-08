/**
 * <servo-analysis> — Servo Magician Analysis section (plan §3.7):
 * historical run viewing + metrics.
 *
 * Left: persistent run list (machine.servo.runs.list) with pin toggle,
 * interrupted badges, delete, key metrics via one run.compare call, and a
 * storage-usage footer (machine.servo.storage.get). Right: selected run
 * detail — info header, grouped metrics dashboard, events timeline,
 * per-test plot set fed progressively by paged run.export, and
 * CSV/JSON/BIN export.
 */
import { html, LitElement, nothing, TemplateResult } from 'lit';
import { DataHub } from '../../data/hub';
import { icon } from '../../icons';
import {
  ServoExecStatus,
  ServoHeatmapGrid,
  ServoRunInfo,
  ServoRunListEntry,
  ServoRunSample,
  ServoState,
  ServoStorageStatus,
  ServoTestSpec,
  decodeRunSamples,
} from '../servo-state';
import {
  RunPlotData,
  axisSeries,
  buildErrorSpectrum,
  decimate,
  formatMetric,
  groupMetrics,
  metricLabel,
  pathXY,
  trackingDeviation,
} from '../plots/run-plots';
import '../plots/volcano-plot';
import { ServoVPlot } from '../plots/volcano-plot';
import { VolcanoPlotCanvas } from '../../vendor/volcanoplot';

const ACTIVE_STATES = new Set(['armed', 'running', 'paused_user', 'stall_frozen', 'completing']);

const END_LABEL: Record<string, string> = {
  completed: 'completed',
  aborted_user: 'aborted',
  aborted_stall: 'stall',
  aborted_lag: 'lag abort',
  faulted: 'fault',
  interrupted: 'interrupted',
  none: '—',
};

interface DetailPlot {
  el: ServoVPlot;
  kind: string;
  title: string;
  handles: Map<string, number>;
  /** spectrum/friction render once at export completion. */
  deferred: boolean;
}

interface DesiredPlot {
  kind: string;
  title: string;
  deferred?: boolean;
}

function fmtBytes(n: number): string {
  if (n >= 1 << 30) return `${(n / (1 << 30)).toFixed(1)} GiB`;
  if (n >= 1 << 20) return `${(n / (1 << 20)).toFixed(1)} MiB`;
  if (n >= 1 << 10) return `${(n / (1 << 10)).toFixed(1)} KiB`;
  return `${n} B`;
}

function fmtTime(us: number): string {
  const d = new Date(us / 1000);
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function fmtClock(us: number): string {
  const d = new Date(us / 1000);
  return d.toLocaleTimeString(undefined, { hour12: false });
}

export class ServoAnalysis extends LitElement {
  declare hub?: DataHub;
  declare servo?: ServoState;

  static properties = {
    hub: { attribute: false },
    servo: { attribute: false },
  };

  private runs: ServoRunListEntry[] = [];
  private storage?: ServoStorageStatus;
  private metricMatrix = new Map<number, Map<string, number>>();
  private listTimer?: number;
  private lastListRefresh = 0;

  private selectedId = 0;
  private info?: ServoRunInfo;
  private samples: ServoRunSample[] = [];
  private rawParts: Uint8Array[] = [];
  private exportRows = 0;
  private exportTotal = 0;
  private exporting = false;
  private exportSeq = 0;

  private specs: ServoTestSpec[] = [];
  private specsLoaded = false;
  private detailPlots: DetailPlot[] = [];
  private detailHost?: HTMLElement;

  // Workspace heatmap card (machine.servo.heatmap.build)
  private heatPlane = 0;
  private heatMetric = 0;
  private heatScope: 'all' | 'selected' = 'all';
  private heatRes = 0;
  private heatView: 'heatmap' | 'contour' | 'surface' = 'heatmap';
  private heatGrid?: ServoHeatmapGrid;
  private heatBusy = false;
  private heatMessage = '';
  private heatHost?: HTMLElement;
  private heatPlotEl?: ServoVPlot;

  createRenderRoot(): this {
    return this;
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.servo?.addEventListener('update', this.onServoUpdate);
    this.servo?.startLive(50);
    void this.refreshList();
    void this.loadSpecs();
    this.listTimer = window.setInterval(() => void this.refreshList(), 4000);
  }

  disconnectedCallback(): void {
    this.servo?.removeEventListener('update', this.onServoUpdate);
    if (this.listTimer) window.clearInterval(this.listTimer);
    for (const p of this.detailPlots) p.el.remove();
    this.detailPlots = [];
    super.disconnectedCallback();
  }

  willUpdate(changed: Map<string, unknown>): void {
    if (changed.has('servo')) {
      const prev = changed.get('servo') as ServoState | undefined;
      prev?.removeEventListener('update', this.onServoUpdate);
      this.servo?.addEventListener('update', this.onServoUpdate);
      this.servo?.startLive(50);
      void this.refreshList();
    }
  }

  private onServoUpdate = (): void => {
    const st: ServoExecStatus | undefined = this.servo?.status;
    // Refresh promptly while a run is live (new rows appear on seal),
    // lazily otherwise — the interval covers the idle case. No blanket
    // requestUpdate: the 50 ms live poll would re-render the table 20×/s.
    if (st && ACTIVE_STATES.has(st.state) && performance.now() - this.lastListRefresh > 1500) {
      void this.refreshList();
    }
  };

  private async refreshList(): Promise<void> {
    const servo = this.servo;
    if (!servo) return;
    this.lastListRefresh = performance.now();
    try {
      const [runs, storage] = await Promise.all([servo.runsList(), servo.storageGet()]);
      this.runs = runs;
      this.storage = storage;
      await this.refreshMetricMatrix();
      // Keep selection valid.
      if (this.selectedId && !runs.some((r) => r.runId === this.selectedId)) {
        this.selectedId = 0;
        this.info = undefined;
        this.samples = [];
        this.clearDetailPlots();
      }
      this.requestUpdate();
    } catch {
      /* transient invoke failure — keep stale list */
    }
  }

  /** One run.compare over the visible ids → headline metrics per row. */
  private async refreshMetricMatrix(): Promise<void> {
    const servo = this.servo;
    if (!servo || this.runs.length < 2) {
      this.metricMatrix.clear();
      return;
    }
    const ids = this.runs.slice(0, 100).map((r) => r.runId);
    try {
      const cmp = await servo.runCompare(ids);
      const map = new Map<number, Map<string, number>>();
      for (const row of cmp.rows) {
        const m = new Map<string, number>();
        cmp.metricKeys.forEach((k, i) => m.set(k, row.values[i] ?? NaN));
        map.set(row.runId, m);
      }
      this.metricMatrix = map;
    } catch {
      this.metricMatrix.clear();
    }
  }

  private headlineMetrics(runId: number): string {
    const m = this.metricMatrix.get(runId);
    if (!m) return '';
    const picks = ['lag.rmsMm', 'contour.rmsMm', 'axis0.lagRmsMm', 'circle.radialRmsMm'];
    const parts: string[] = [];
    for (const k of picks) {
      const v = m.get(k);
      if (v !== undefined && Number.isFinite(v)) {
        parts.push(formatMetric(k, v));
        if (parts.length >= 2) break;
      }
    }
    return parts.join(' · ');
  }

  private async loadSpecs(): Promise<void> {
    const servo = this.servo;
    if (!servo || this.specsLoaded) return;
    this.specsLoaded = true;
    try {
      this.specs = await servo.testsList();
    } catch {
      this.specs = [];
    }
  }

  private specFor(kind: string): ServoTestSpec | undefined {
    return this.specs.find((s) => s.name === kind);
  }

  // ---- run selection + progressive export ---------------------------------------

  private async selectRun(runId: number): Promise<void> {
    const servo = this.servo;
    if (!servo || runId === this.selectedId) return;
    this.selectedId = runId;
    this.exportSeq++;
    const seq = this.exportSeq;
    this.info = undefined;
    this.samples = [];
    this.rawParts = [];
    this.exportRows = 0;
    this.exportTotal = 0;
    this.exporting = true;
    this.clearDetailPlots();
    this.requestUpdate();
    try {
      this.info = await servo.runInfo(runId);
      if (seq !== this.exportSeq) return;
      await this.loadSpecs();
      this.buildDetailPlots();
      this.requestUpdate();
      // Page through run.export, feeding plot handles as rows arrive.
      let cursor = 0;
      for (;;) {
        const page = await servo.runExport(runId, cursor);
        if (seq !== this.exportSeq) return;
        if (page.chunk.length) {
          this.rawParts.push(page.chunk);
          this.samples.push(...decodeRunSamples(page.chunk));
          this.exportRows = page.nextCursor;
          this.exportTotal = page.totalRows;
          this.feedDetailPlots();
          this.requestUpdate();
        }
        cursor = page.nextCursor;
        if (page.done || !page.chunk.length) break;
      }
      this.finishDeferredPlots();
    } catch (e) {
      this.logLine(`export failed: ${e instanceof Error ? e.message : e}`);
    } finally {
      if (seq === this.exportSeq) {
        this.exporting = false;
        this.requestUpdate();
      }
    }
  }

  private clearDetailPlots(): void {
    for (const p of this.detailPlots) p.el.remove();
    this.detailPlots = [];
  }

  // ---- detail plot lifecycle ------------------------------------------------------

  private desiredPlots(): DesiredPlot[] {
    const kind = this.info?.config.kind;
    const spec = kind ? this.specFor(kind) : undefined;
    const rec = spec?.recommendedPlots ?? [];
    const out: DesiredPlot[] = [];
    const has = (k: string) => rec.includes(k);
    const coordinated = spec?.coordinated ?? (this.info?.config.axes.length ?? 0) >= 2;
    if (has('xy-overlay') || has('xyz-trace') || coordinated)
      out.push({ kind: 'xy-overlay', title: 'Path — ideal vs actual' });
    if (has('ideal-vs-actual'))
      out.push({ kind: 'track-position', title: 'Position — ideal vs actual' });
    if (has('error-timeseries')) out.push({ kind: 'track-lag', title: 'Tracking lag per axis' });
    if (has('contour-error')) out.push({ kind: 'track-contour', title: 'Contour error' });
    if (has('fft-error') || has('bode') || has('psd'))
      out.push({ kind: 'spectrum', title: 'Error spectrum', deferred: true });
    if (has('friction-curve'))
      out.push({ kind: 'friction', title: 'Torque vs velocity', deferred: true });
    if (!out.length) out.push({ kind: 'track-position', title: 'Position — ideal vs actual' });
    return out.slice(0, 4);
  }

  private buildDetailPlots(): void {
    const host = this.detailHost;
    if (!host) return;
    this.clearDetailPlots();
    for (const d of this.desiredPlots()) {
      const el = document.createElement('servo-vplot') as ServoVPlot;
      el.title = d.title;
      el.setAttribute('data-kind', d.kind);
      el.addEventListener('ready', () => this.onDetailPlotReady(el, d));
      host.appendChild(el);
      this.detailPlots.push({
        el,
        kind: d.kind,
        title: d.title,
        handles: new Map(),
        deferred: !!d.deferred,
      });
    }
  }

  protected updated(): void {
    // The detail host mounts with the info panel; (re)build plots once.
    const host = this.querySelector<HTMLElement>('.servo-detail-plots');
    if (host !== this.detailHost) this.detailHost = host ?? undefined;
    if (this.info && this.detailHost && !this.detailPlots.length) this.buildDetailPlots();
    // Heatmap plot host — mount a fresh canvas whenever a grid arrives.
    const hhost = this.querySelector<HTMLElement>('.servo-heat-plot');
    if (hhost !== this.heatHost) {
      this.heatHost = hhost ?? undefined;
      this.heatPlotEl = undefined;
    }
    if (this.heatHost && this.heatGrid && !this.heatPlotEl) this.mountHeatPlot();
  }

  // ---- workspace heatmap ---------------------------------------------------------

  private planeNames(plane: number): [string, string] {
    return plane === 1 ? ['X', 'Z'] : plane === 2 ? ['Y', 'Z'] : ['X', 'Y'];
  }

  private metricUnit(metric: number): string {
    return metric === 2 ? 'mm/s' : 'mm';
  }

  private metricName(metric: number): string {
    return metric === 2
      ? 'achieved speed'
      : metric === 1
        ? 'max tracking error'
        : 'mean tracking error';
  }

  private async buildHeatmap(): Promise<void> {
    const servo = this.servo;
    if (!servo || this.heatBusy) return;
    const runIds = this.heatScope === 'selected' && this.selectedId ? [this.selectedId] : [];
    this.heatBusy = true;
    this.heatMessage = '';
    try {
      const grid = await servo.heatmapBuild({
        runIds,
        plane: this.heatPlane,
        metric: this.heatMetric,
        resolutionMm: this.heatRes > 0 ? this.heatRes : 0,
      });
      // Fresh canvas per build — heatmap layers accumulate otherwise.
      this.heatPlotEl?.remove();
      this.heatPlotEl = undefined;
      this.heatGrid = grid;
      this.requestUpdate();
    } catch (e) {
      this.heatMessage = e instanceof Error ? e.message : String(e);
    } finally {
      this.heatBusy = false;
      this.requestUpdate();
    }
  }

  private mountHeatPlot(): void {
    const host = this.heatHost;
    if (!host) return;
    const el = document.createElement('servo-vplot') as ServoVPlot;
    el.title = `Workspace ${this.metricName(this.heatMetric)}`;
    el.addEventListener('ready', () => this.drawHeatmap(el));
    host.appendChild(el);
    this.heatPlotEl = el;
  }

  private drawHeatmap(el: ServoVPlot): void {
    const plot = el.plot;
    const g = this.heatGrid;
    if (!plot || !g) return;
    const w = g.cols;
    const h = g.rows;
    if (!w || !h || g.values.length !== w * h) return;
    const [un, vn] = this.planeNames(g.plane);
    try {
      if (this.heatView === 'surface') {
        plot.surface(g.values, w, h, 30, -60);
      } else if (this.heatView === 'contour') {
        plot.contour(g.values, w, h, 12, 'viridis');
      } else {
        plot.heatmap(g.values, w, h, 'viridis');
        plot.contour(g.values, w, h, 12, 'inferno');
      }
      plot.xlabel(`${un} (mm)`);
      plot.ylabel(`${vn} (mm)`);
      plot.grid(false);
    } catch {
      /* leave blank rather than crash */
    }
    plot.render();
  }

  private renderHeatmap(): TemplateResult {
    const g = this.heatGrid;
    return html`<div class="servo-heatcard">
      <div class="servo-heat-controls">
        <h4 class="servo-subhead">Workspace heatmap</h4>
        <label class="servo-field">
          <span>plane</span>
          <select
            .value=${String(this.heatPlane)}
            @change=${(e: Event) => {
              this.heatPlane = Number((e.target as HTMLSelectElement).value);
            }}
          >
            <option value="0">XY</option>
            <option value="1">XZ</option>
            <option value="2">YZ</option>
          </select>
        </label>
        <label class="servo-field">
          <span>metric</span>
          <select
            .value=${String(this.heatMetric)}
            @change=${(e: Event) => {
              this.heatMetric = Number((e.target as HTMLSelectElement).value);
            }}
          >
            <option value="0">mean tracking error</option>
            <option value="1">max tracking error</option>
            <option value="2">achieved speed</option>
          </select>
        </label>
        <label class="servo-field">
          <span>runs</span>
          <select
            .value=${this.heatScope}
            @change=${(e: Event) => {
              this.heatScope = (e.target as HTMLSelectElement).value as 'all' | 'selected';
            }}
          >
            <option value="all">all retained</option>
            <option value="selected" ?disabled=${!this.selectedId}>selected run</option>
          </select>
        </label>
        <label class="servo-field">
          <span>cell mm</span>
          <input
            type="number"
            min="0"
            step="any"
            .value=${String(this.heatRes)}
            @change=${(e: Event) => {
              this.heatRes = Math.max(0, Number((e.target as HTMLInputElement).value) || 0);
            }}
          />
        </label>
        <label class="servo-field">
          <span>view</span>
          <select
            .value=${this.heatView}
            @change=${(e: Event) => {
              const v = (e.target as HTMLSelectElement).value;
              this.heatView = v === 'contour' || v === 'surface' ? v : 'heatmap';
              // View change only affects rendering — redraw on the same grid.
              this.heatPlotEl?.remove();
              this.heatPlotEl = undefined;
              this.requestUpdate();
            }}
          >
            <option value="heatmap">heatmap + contours</option>
            <option value="contour">contours</option>
            <option value="surface">3-D surface</option>
          </select>
        </label>
        <button
          class="chip-btn"
          ?disabled=${this.heatBusy}
          @click=${() => void this.buildHeatmap()}
        >
          ${this.heatBusy ? 'building…' : 'build heatmap'}
        </button>
      </div>
      ${
        g
          ? html`<p class="servo-heat-meta">
              ${g.rows}×${g.cols} cells · ${g.samplesUsed.toLocaleString()} samples · ${g.runCount}
              run${g.runCount === 1 ? '' : 's'} · ${g.cellsValid.toLocaleString()} valid cells · u
              [${g.minU.toFixed(1)}, ${g.maxU.toFixed(1)}] mm · v [${g.minV.toFixed(1)},
              ${g.maxV.toFixed(1)}] mm · ${this.metricUnit(g.metric)}
            </p>`
          : nothing
      }
      ${this.heatMessage ? html`<p class="servo-error">${this.heatMessage}</p>` : nothing}
      <div class="servo-heat-plot"></div>
    </div>`;
  }

  private runPlotData(): RunPlotData {
    return {
      runId: this.info?.runId ?? this.selectedId,
      label: `run ${this.selectedId}`,
      color: '#44dd88',
      samples: this.samples,
      cfg: this.info?.config,
    };
  }

  private axesNames(): string[] {
    return this.servo?.capabilities?.axisNames ?? ['X', 'Y', 'Z'];
  }

  private participantAxes(): number[] {
    return this.info?.config.axes ?? this.info?.config.observeAxes ?? [0, 1, 2];
  }

  private onDetailPlotReady(el: ServoVPlot, d: DesiredPlot): void {
    const plot = el.plot;
    const handle = this.detailPlots.find((p) => p.el === el);
    if (!plot || !handle) return;
    const names = this.axesNames();
    const axes = this.participantAxes();
    try {
      if (d.kind === 'xy-overlay') {
        handle.handles.set('ideal', plot.line([], [], '#8888ff'));
        handle.handles.set('actual', plot.line([], [], '#44dd88'));
        plot.xlabel('X (mm)');
        plot.ylabel('Y (mm)');
        plot.legend('best');
      } else if (d.kind === 'track-position') {
        this.setupTrackScene(plot, handle, 'position', axes, names);
      } else if (d.kind === 'track-lag') {
        this.setupTrackScene(plot, handle, 'lag', axes, names);
      } else if (d.kind === 'track-contour') {
        this.setupTrackScene(plot, handle, 'contour', axes.slice(0, 2), names);
      } else if (d.kind === 'friction') {
        this.setupFrictionScene(plot, handle, axes, names);
      }
      // 'spectrum' is deferred — built once at export completion.
    } catch {
      /* leave blank rather than crash */
    }
    plot.render();
  }

  private setupTrackScene(
    plot: VolcanoPlotCanvas,
    handle: DetailPlot,
    mode: 'position' | 'lag' | 'contour',
    axes: number[],
    names: string[],
  ): void {
    const use = axes.filter((a) => a >= 0 && a < 3);
    // contour is a single plane-level series — one subplot regardless.
    const n = mode === 'contour' ? 1 : Math.max(1, Math.min(3, use.length || 1));
    for (let i = 0; i < n; i++) {
      plot.subplot(n, 1, i);
      const ax = use[i] ?? i;
      if (mode === 'position') {
        handle.handles.set(`ideal-${i}`, plot.line([], [], '#8888ff'));
        handle.handles.set(`actual-${i}`, plot.line([], [], '#ff8844'));
        handle.handles.set(`axis-${i}`, ax);
        plot.ylabel(`${names[ax] ?? `A${ax}`} (mm)`);
      } else if (mode === 'lag') {
        handle.handles.set(`lag-${i}`, plot.line([], [], '#ff5566'));
        handle.handles.set(`axis-${i}`, ax);
        plot.ylabel(`${names[ax] ?? `A${ax}`} lag (mm)`);
      } else {
        handle.handles.set('contour', plot.line([], [], '#ffcc44'));
        handle.handles.set('axes', ax);
        plot.ylabel('contour err (mm)');
        break; // single plane-level series
      }
      plot.xlabel('τ (s)');
    }
    plot.legend('best');
  }

  private setupFrictionScene(
    plot: VolcanoPlotCanvas,
    handle: DetailPlot,
    axes: number[],
    names: string[],
  ): void {
    const use = axes.filter((a) => a >= 0 && a < 3).slice(0, 3);
    const n = Math.max(1, use.length);
    for (let i = 0; i < n; i++) {
      plot.subplot(n, 1, i);
      handle.handles.set(`pts-${i}`, plot.scatter([], [], '#66ddff'));
      handle.handles.set(`axis-${i}`, use[i] ?? i);
      plot.xlabel(`${names[use[i] ?? i] ?? `A${i}`} vel (mm/s)`);
      plot.ylabel('torque (%)');
    }
  }

  /** Push current samples into every line/scatter handle (decimated). */
  private feedDetailPlots(): void {
    if (!this.samples.length) return;
    for (const p of this.detailPlots) {
      const plot = p.el.plot;
      if (!plot || p.deferred || !p.handles.size) continue;
      try {
        this.feedOnePlot(plot, p);
        plot.renderIfStale();
      } catch {
        /* skip a bad frame */
      }
    }
  }

  private feedOnePlot(plot: VolcanoPlotCanvas, p: DetailPlot): void {
    const samples = this.samples;
    const axes = this.participantAxes();
    if (p.kind === 'xy-overlay') {
      const cfg = this.info?.config;
      const ideal = pathXY(samples, cfg, 'idealPosMm');
      const actual = pathXY(samples, cfg, 'actualPosMm');
      const di = decimate(ideal.xs, ideal.ys);
      const da = decimate(actual.xs, actual.ys);
      const hi = p.handles.get('ideal');
      const ha = p.handles.get('actual');
      if (hi !== undefined) plot.setData(hi, di.xs, di.ys);
      if (ha !== undefined) plot.setData(ha, da.xs, da.ys);
      return;
    }
    if (p.kind === 'track-contour') {
      const plane = axes.filter((a) => a >= 0 && a < 3).slice(0, 2);
      const dev = trackingDeviation(samples, plane);
      const d = decimate(
        dev.map((x) => x.tauSec),
        dev.map((x) => x.contourMm),
      );
      const h = p.handles.get('contour');
      if (h !== undefined) plot.setData(h, d.xs, d.ys);
      return;
    }
    const mode = p.kind === 'track-lag' ? 'lagMm' : null;
    for (let i = 0; i < 3; i++) {
      const ax = p.handles.get(`axis-${i}`);
      if (ax === undefined) continue;
      if (mode === 'lagMm') {
        const s = axisSeries(samples, ax, 'lagMm');
        const d = decimate(s.t, s.v);
        const h = p.handles.get(`lag-${i}`);
        if (h !== undefined) plot.setData(h, d.xs, d.ys);
      } else {
        const ideal = axisSeries(samples, ax, 'idealPosMm');
        const actual = axisSeries(samples, ax, 'actualPosMm');
        const di = decimate(ideal.t, ideal.v);
        const da = decimate(actual.t, actual.v);
        const hi = p.handles.get(`ideal-${i}`);
        const ha = p.handles.get(`actual-${i}`);
        if (hi !== undefined) plot.setData(hi, di.xs, di.ys);
        if (ha !== undefined) plot.setData(ha, da.xs, da.ys);
      }
    }
  }

  private finishDeferredPlots(): void {
    const data = this.runPlotData();
    for (const p of this.detailPlots) {
      const plot = p.el.plot;
      if (!plot) continue;
      try {
        if (p.kind === 'spectrum') {
          const ax = this.participantAxes()[0] ?? 0;
          buildErrorSpectrum(plot, data, ax, 'lagMm');
          plot.render();
        } else if (p.kind === 'friction') {
          this.feedFriction(plot, p);
          plot.render();
        } else if (p.kind === 'xy-overlay') {
          this.markXYEndpoints(plot);
          plot.render();
        }
      } catch {
        /* ignore */
      }
    }
  }

  /** Start/end markers on the sealed actual path (§3.7.4). */
  private markXYEndpoints(plot: VolcanoPlotCanvas): void {
    const axes = this.participantAxes();
    const a0 = axes[0] ?? 0;
    const a1 = axes[1] ?? 1;
    const pts = this.samples.filter(
      (s) => Number.isFinite(s.actualPosMm[a0] ?? NaN) && Number.isFinite(s.actualPosMm[a1] ?? NaN),
    );
    if (pts.length < 2) return;
    const first = pts[0]!;
    const last = pts[pts.length - 1]!;
    plot.scatter(
      [first.actualPosMm[a0]!, last.actualPosMm[a0]!],
      [first.actualPosMm[a1]!, last.actualPosMm[a1]!],
      '#ff5566',
    );
  }

  private feedFriction(plot: VolcanoPlotCanvas, p: DetailPlot): void {
    const axes = this.participantAxes()
      .filter((a) => a >= 0 && a < 3)
      .slice(0, 3);
    for (let i = 0; i < axes.length; i++) {
      const vel = axisSeries(this.samples, axes[i]!, 'actualVelMmPerSec');
      const tq = axisSeries(this.samples, axes[i]!, 'torquePercent');
      const n = Math.min(vel.v.length, tq.v.length);
      const h = p.handles.get(`pts-${i}`);
      if (h !== undefined && n > 1) plot.setData(h, vel.v.slice(0, n), tq.v.slice(0, n));
    }
  }

  // ---- actions ---------------------------------------------------------------------

  private async togglePin(run: ServoRunListEntry): Promise<void> {
    const servo = this.servo;
    if (!servo) return;
    try {
      await servo.runPin(run.runId, !run.pinned);
      await this.refreshList();
    } catch (e) {
      this.logLine(`pin failed: ${e instanceof Error ? e.message : e}`);
    }
  }

  private async deleteRun(run: ServoRunListEntry): Promise<void> {
    const servo = this.servo;
    if (!servo) return;
    try {
      const r = await servo.runDelete(run.runId);
      if (!r.ok) this.logLine(`delete rejected: ${r.message}`);
      await this.refreshList();
    } catch (e) {
      this.logLine(`delete failed: ${e instanceof Error ? e.message : e}`);
    }
  }

  private messages: string[] = [];
  private logLine(text: string): void {
    this.messages.push(text);
    if (this.messages.length > 5) this.messages.shift();
    this.requestUpdate();
  }

  // ---- render -----------------------------------------------------------------------

  private renderRunList(): TemplateResult {
    const storage = this.storage;
    return html`<div class="servo-runlist">
      <div class="servo-runlist-head">
        <h3>Runs</h3>
        <button class="chip-btn" @click=${() => void this.refreshList()}>
          ${icon('refresh-cw')} refresh
        </button>
      </div>
      <div class="servo-run-table-wrap">
        <table class="servo-run-table">
          <thead>
            <tr>
              <th></th>
              <th>run</th>
              <th>test</th>
              <th>started</th>
              <th>dur</th>
              <th>end</th>
              <th>samples</th>
              <th>key metrics</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            ${
              this.runs.length === 0
                ? html`<tr>
                    <td colspan="9" class="servo-empty">no runs yet — execute a test first</td>
                  </tr>`
                : this.runs.map(
                    (r) =>
                      html`<tr
                        class="servo-run-row${this.selectedId === r.runId ? ' active' : ''}"
                        @click=${() => void this.selectRun(r.runId)}
                      >
                        <td>
                          <button
                            class="chip-btn servo-pin${r.pinned ? ' on' : ''}"
                            title=${r.pinned ? 'unpin (allow retention eviction)' : 'pin (protect from retention)'}
                            aria-label=${r.pinned ? `unpin run #${r.runId}` : `pin run #${r.runId}`}
                            @click=${(e: Event) => {
                              e.stopPropagation();
                              void this.togglePin(r);
                            }}
                          >
                            ${icon('pin')}
                          </button>
                        </td>
                        <td class="servo-mono">#${r.runId}</td>
                        <td>${r.testName}</td>
                        <td>${fmtTime(r.startedUs)}</td>
                        <td>
                          ${r.endedUs > r.startedUs ? `${((r.endedUs - r.startedUs) / 1e6).toFixed(1)}s` : '—'}
                        </td>
                        <td>
                          <span class="servo-endbadge end-${r.endState}">
                            ${r.partial || r.endState === 'interrupted' ? 'interrupted — partial data' : (END_LABEL[r.endState] ?? r.endState)}
                          </span>
                        </td>
                        <td class="servo-mono">${r.sampleCount.toLocaleString()}</td>
                        <td class="servo-keymetrics">${this.headlineMetrics(r.runId)}</td>
                        <td>
                          <button
                            class="chip-btn danger servo-run-del"
                            title="delete run"
                            aria-label=${`delete run #${r.runId}`}
                            @click=${(e: Event) => {
                              e.stopPropagation();
                              void this.deleteRun(r);
                            }}
                          >
                            ${icon('trash-2')}
                          </button>
                        </td>
                      </tr>`,
                  )
            }
          </tbody>
        </table>
      </div>
      ${
        storage
          ? html`<div class="servo-storage-footer">
              ${storage.runCount} runs · ${fmtBytes(storage.usedBytes)} of
              ${fmtBytes(storage.policy.maxTotalBytes)} · keep ${storage.policy.maxRuns} /
              ${storage.policy.maxAgeDays}d
              <span class="servo-storage-dir" title=${storage.dataDir}>${storage.dataDir}</span>
            </div>`
          : nothing
      }
      ${
        this.messages.length
          ? html`<div class="servo-eventlog">
              ${this.messages.map((m) => html`<div class="servo-eventline">${m}</div>`)}
            </div>`
          : nothing
      }
    </div>`;
  }

  private renderDetailHeader(): TemplateResult | typeof nothing {
    const info = this.info;
    if (!info) return nothing;
    const cfg = info.config;
    return html`<div class="servo-detail-head">
      <div>
        <strong>run #${info.runId}</strong>
        <span class="servo-detail-kind">${cfg.kind}</span>
        <span class="servo-endbadge end-${info.endState}">
          ${info.partial || info.endState === 'interrupted' ? 'interrupted — partial data' : (END_LABEL[info.endState] ?? info.endState)}
        </span>
        ${info.pinned ? html`<span class="servo-pinned-tag">${icon('pin')} pinned</span>` : nothing}
      </div>
      <div class="servo-detail-meta">
        axes [${cfg.axes.join(', ')}] ·
        ${
          (info.endedUs - info.startedUs) / 1e6 > 0
            ? `${((info.endedUs - info.startedUs) / 1e6).toFixed(2)} s`
            : '—'
        }
        · override ×${info.speedOverrideFinal.toFixed(2)} · ${info.sampleCount.toLocaleString()}
        samples
        ${
          this.exporting
            ? html`· exporting
              ${this.exportRows.toLocaleString()}/${this.exportTotal.toLocaleString()}`
            : nothing
        }
      </div>
      <div class="servo-detail-actions">
        <button class="chip-btn" @click=${() => void this.downloadCsv()}>
          ${icon('download')} CSV
        </button>
        <button class="chip-btn" @click=${() => void this.downloadJson()}>JSON</button>
        <button class="chip-btn" @click=${() => void this.downloadBin()}>BIN</button>
      </div>
    </div>`;
  }

  private renderMetrics(): TemplateResult | typeof nothing {
    const info = this.info;
    if (!info) return nothing;
    const groups = groupMetrics(info.metricScalars);
    if (!groups.length && !info.metricTexts.length) return nothing;
    return html`<div class="servo-metrics">
      ${groups.map(
        (g) =>
          html`<div class="servo-metric-group">
            <h4>${g.group}</h4>
            <div class="servo-metric-grid">
              ${g.items.map(
                (m) =>
                  html`<div class="servo-metric" title=${m.key}>
                    <span class="servo-metric-label">${metricLabel(m.key)}</span>
                    <span class="servo-metric-value">${formatMetric(m.key, m.value)}</span>
                  </div>`,
              )}
            </div>
          </div>`,
      )}
      ${
        info.metricTexts.length
          ? html`<div class="servo-metric-group">
              <h4>notes</h4>
              <div class="servo-metric-grid">
                ${info.metricTexts.map(
                  (m) =>
                    html`<div class="servo-metric" title=${m.key}>
                      <span class="servo-metric-label">${metricLabel(m.key)}</span>
                      <span class="servo-metric-value">${m.value}</span>
                    </div>`,
                )}
              </div>
            </div>`
          : nothing
      }
    </div>`;
  }

  private renderEvents(): TemplateResult | typeof nothing {
    const info = this.info;
    if (!info?.events.length) return nothing;
    return html`<div class="servo-eventlog servo-run-events">
      ${info.events.map(
        (e) =>
          html`<div class="servo-eventline">
            <span class="servo-event-time">${fmtClock(e.timestampUs)}</span>
            <strong>${e.kind}</strong> ${e.detail}
          </div>`,
      )}
    </div>`;
  }

  private renderDetail(): TemplateResult {
    if (!this.selectedId) {
      return html`<div class="servo-detail-empty">
        <p class="widget-empty">Select a run on the left to inspect samples, metrics and plots.</p>
      </div>`;
    }
    return html`<div class="servo-detail">
      ${this.renderDetailHeader()}
      ${
        this.exporting && !this.info ? html`<p class="widget-empty">loading run info…</p>` : nothing
      }
      ${this.renderMetrics()}
      <div class="servo-detail-plots"></div>
      ${this.renderEvents()}
    </div>`;
  }

  // ---- export ------------------------------------------------------------------------

  private downloadBlob(name: string, blob: Blob): void {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }

  private downloadCsv(): void {
    const info = this.info;
    if (!info || !this.samples.length) return;
    const axes = this.participantAxes();
    const cols = ['tauSec'];
    for (const a of axes) {
      cols.push(`ideal${a}`, `actual${a}`, `vel${a}`, `torque${a}`, `lag${a}`);
    }
    const lines = [cols.join(',')];
    for (const s of this.samples) {
      const row = [s.tauSec.toFixed(6)];
      for (const a of axes) {
        row.push(
          (s.idealPosMm[a] ?? NaN).toFixed(4),
          (s.actualPosMm[a] ?? NaN).toFixed(4),
          (s.actualVelMmPerSec[a] ?? NaN).toFixed(4),
          (s.torquePercent[a] ?? NaN).toFixed(3),
          (s.lagMm[a] ?? NaN).toFixed(4),
        );
      }
      lines.push(row.join(','));
    }
    this.downloadBlob(
      `servo-run-${info.runId}.csv`,
      new Blob([lines.join('\n')], { type: 'text/csv' }),
    );
  }

  private downloadJson(): void {
    const info = this.info;
    if (!info) return;
    const payload = {
      run: { ...info, events: info.events },
      samples: this.samples,
    };
    this.downloadBlob(
      `servo-run-${info.runId}.json`,
      new Blob([JSON.stringify(payload)], { type: 'application/json' }),
    );
  }

  private downloadBin(): void {
    const info = this.info;
    if (!info || !this.rawParts.length) return;
    const total = this.rawParts.reduce((n, p) => n + p.length, 0);
    const out = new Uint8Array(total);
    let o = 0;
    for (const p of this.rawParts) {
      out.set(p, o);
      o += p.length;
    }
    this.downloadBlob(
      `servo-run-${info.runId}.bin`,
      new Blob([out.buffer as ArrayBuffer], { type: 'application/octet-stream' }),
    );
  }

  protected render(): TemplateResult | typeof nothing {
    const servo = this.servo;
    if (!servo) return nothing;
    return html`<div class="servo-analysis-wrap">
      <div class="servo-analysis">${this.renderRunList()} ${this.renderDetail()}</div>
      ${this.renderHeatmap()}
    </div>`;
  }
}

customElements.define('servo-analysis', ServoAnalysis);
