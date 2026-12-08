/**
 * <servo-compare> — Servo Magician Compare section (plan §3.8):
 * overlay/sealed-run comparison.
 *
 * Left: run picker (checkboxes, max 4, first selected = baseline).
 * Right: tracking-lag overlay (or small-multiples), XY path overlay for
 * coordinated tests, per-metric bar charts, and the run.compare metrics
 * delta table vs baseline.
 */
import { html, LitElement, nothing, TemplateResult } from 'lit';
import { DataHub } from '../../data/hub';
import { icon } from '../../icons';
import {
  ServoCompareResult,
  ServoRunInfo,
  ServoRunListEntry,
  ServoRunSample,
  ServoState,
  decodeRunSamples,
} from '../servo-state';
import {
  RUN_COLORS,
  axisSeries,
  decimate,
  formatMetric,
  metricDelta,
  metricLabel,
  pathXY,
} from '../plots/run-plots';
import '../plots/volcano-plot';
import { ServoVPlot } from '../plots/volcano-plot';
import { VolcanoPlotCanvas } from '../../vendor/volcanoplot';

const MAX_COMPARE = 4;

interface LoadedRun {
  entry: ServoRunListEntry;
  info?: ServoRunInfo;
  samples: ServoRunSample[];
  color: string;
}

interface PlotSpec {
  el: ServoVPlot;
  kind: 'lag-overlay' | 'xy-overlay' | 'lag-multiples' | 'metric-bars';
}

export class ServoCompare extends LitElement {
  declare hub?: DataHub;
  declare servo?: ServoState;

  static properties = {
    hub: { attribute: false },
    servo: { attribute: false },
  };

  private runs: ServoRunListEntry[] = [];
  private selected: number[] = [];
  private loaded = new Map<number, LoadedRun>();
  private cmp?: ServoCompareResult;
  private smallMultiples = false;
  private loading = false;
  private loadSeq = 0;
  private listTimer?: number;
  private messages: string[] = [];

  private plotHost?: HTMLElement;
  private plots: PlotSpec[] = [];

  createRenderRoot(): this {
    return this;
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.servo?.addEventListener('update', this.onServoUpdate);
    void this.refreshList();
    this.listTimer = window.setInterval(() => void this.refreshList(), 8000);
  }

  disconnectedCallback(): void {
    this.servo?.removeEventListener('update', this.onServoUpdate);
    if (this.listTimer) window.clearInterval(this.listTimer);
    this.clearPlots();
    super.disconnectedCallback();
  }

  willUpdate(changed: Map<string, unknown>): void {
    if (changed.has('servo')) {
      const prev = changed.get('servo') as ServoState | undefined;
      prev?.removeEventListener('update', this.onServoUpdate);
      this.servo?.addEventListener('update', this.onServoUpdate);
      void this.refreshList();
    }
  }

  private onServoUpdate = (): void => {
    // A run sealing mid-compare changes nothing until the user re-picks;
    // the 8 s list poll keeps the picker fresh.
  };

  private async refreshList(): Promise<void> {
    const servo = this.servo;
    if (!servo) return;
    try {
      this.runs = await servo.runsList();
      // Drop selections that vanished.
      const ids = new Set(this.runs.map((r) => r.runId));
      const kept = this.selected.filter((id) => ids.has(id));
      if (kept.length !== this.selected.length) {
        this.selected = kept;
        if (kept.length) void this.loadCompare();
        else {
          this.cmp = undefined;
          this.loaded.clear();
        }
      }
      this.requestUpdate();
    } catch {
      /* transient */
    }
  }

  // ---- selection + data loading -----------------------------------------------------

  private toggleSelect(runId: number): void {
    const i = this.selected.indexOf(runId);
    if (i >= 0) {
      this.selected.splice(i, 1);
    } else {
      if (this.selected.length >= MAX_COMPARE) {
        this.logLine(`compare is limited to ${MAX_COMPARE} runs`);
        return;
      }
      this.selected.push(runId);
    }
    this.requestUpdate();
    if (this.selected.length >= 2) void this.loadCompare();
    else {
      this.loadSeq++;
      this.cmp = undefined;
      this.loaded.clear();
      this.clearPlots();
      this.requestUpdate();
    }
  }

  private async loadCompare(): Promise<void> {
    const servo = this.servo;
    if (!servo || this.selected.length < 2) return;
    const seq = ++this.loadSeq;
    this.loading = true;
    this.logLine('loading runs…');
    this.requestUpdate();
    const next = new Map<number, LoadedRun>();
    try {
      // Phase 1: info + metrics matrix (cheap).
      const infos = await Promise.all(
        this.selected.map((id) => servo.runInfo(id).catch(() => undefined)),
      );
      const cmp = await servo.runCompare(this.selected).catch(() => undefined);
      // Phase 2: samples (the heavy part) — sequential to keep memory bounded.
      for (let i = 0; i < this.selected.length; i++) {
        const id = this.selected[i]!;
        const info = infos[i];
        const entry = this.runs.find((r) => r.runId === id);
        const run: LoadedRun = {
          entry: entry ?? {
            runId: id,
            testName: info?.config.kind ?? `run ${id}`,
            startedUs: info?.startedUs ?? 0,
            endedUs: info?.endedUs ?? 0,
            endState: info?.endState ?? 'none',
            axisCount: info?.config.axes.length ?? 0,
            sampleCount: info?.sampleCount ?? 0,
            totalBytes: 0,
            pinned: info?.pinned ?? false,
            partial: info?.partial ?? false,
          },
          info,
          samples: [],
          color: RUN_COLORS[i % RUN_COLORS.length]!,
        };
        next.set(id, run);
        const bytes = await servo.exportRun(id, (rows, total) => {
          if (seq === this.loadSeq) this.logLine(`run ${id}: ${rows}/${total} samples`);
        });
        if (seq !== this.loadSeq) return;
        run.samples = decodeRunSamples(bytes);
      }
      if (seq !== this.loadSeq) return;
      this.loaded = next;
      this.cmp = cmp;
      this.loading = false;
      this.logLine('compare loaded');
      this.rebuildPlots();
    } catch (e) {
      if (seq === this.loadSeq) {
        this.loading = false;
        this.logLine(`compare failed: ${e instanceof Error ? e.message : e}`);
      }
    }
    this.requestUpdate();
  }

  private orderedRuns(): LoadedRun[] {
    return this.selected.map((id) => this.loaded.get(id)).filter((r): r is LoadedRun => !!r);
  }

  private mixedKinds(): boolean {
    const kinds = new Set(
      this.orderedRuns()
        .map((r) => r.info?.config.kind)
        .filter((k): k is string => !!k),
    );
    return kinds.size > 1;
  }

  // ---- plots ---------------------------------------------------------------------------

  protected updated(): void {
    const host = this.querySelector<HTMLElement>('.servo-compare-plots');
    if (host !== this.plotHost) {
      this.plotHost = host ?? undefined;
      if (this.loaded.size >= 2 && this.plotHost) this.rebuildPlots();
    }
  }

  private clearPlots(): void {
    for (const p of this.plots) p.el.remove();
    this.plots = [];
  }

  private rebuildPlots(): void {
    const host = this.plotHost;
    if (!host || this.loaded.size < 2) return;
    this.clearPlots();
    const specs: PlotSpec[] = [
      {
        kind: this.smallMultiples ? 'lag-multiples' : 'lag-overlay',
        el: this.makePlot('Tracking lag', 'lag-overlay'),
      },
    ];
    const anyCoordinated = this.orderedRuns().some((r) => (r.info?.config.axes.length ?? 0) >= 2);
    if (anyCoordinated)
      specs.push({ kind: 'xy-overlay', el: this.makePlot('Path overlay', 'xy-overlay') });
    const barKeys = this.barMetricKeys();
    if (barKeys.length)
      specs.push({ kind: 'metric-bars', el: this.makePlot('Key metrics', 'metric-bars') });
    for (const s of specs) {
      s.el.addEventListener('ready', () => {
        try {
          this.setupPlot(s);
        } catch {
          /* leave blank */
        }
      });
      host.appendChild(s.el);
      this.plots.push(s);
    }
  }

  private makePlot(title: string, kind: PlotSpec['kind']): ServoVPlot {
    const el = document.createElement('servo-vplot') as ServoVPlot;
    el.title = title;
    el.setAttribute('data-kind', kind);
    return el;
  }

  /** Up to 3 metric keys present (finite) in every loaded run. */
  private barMetricKeys(): string[] {
    if (!this.cmp) return [];
    const perRun = this.selected.map(
      (id) => this.cmp!.rows.find((r) => r.runId === id)?.values ?? [],
    );
    const keys = this.cmp.metricKeys;
    const preferred = [
      'lag.rmsMm',
      'contour.rmsMm',
      'circle.radialRmsMm',
      'axis0.lagRmsMm',
      'run.durationSec',
    ];
    const picked: string[] = [];
    for (const k of preferred) {
      const i = keys.indexOf(k);
      if (i < 0 || picked.length >= 3) continue;
      if (perRun.every((vals) => Number.isFinite(vals[i]))) picked.push(k);
    }
    for (let i = 0; i < keys.length && picked.length < 3; i++) {
      const k = keys[i]!;
      if (picked.includes(k)) continue;
      if (/rms|p95|max/i.test(k) && perRun.every((v) => Number.isFinite(v[i]))) picked.push(k);
    }
    return picked;
  }

  private metricValue(runId: number, key: string): number {
    if (!this.cmp) return NaN;
    const i = this.cmp.metricKeys.indexOf(key);
    if (i < 0) return NaN;
    const row = this.cmp.rows.find((r) => r.runId === runId);
    return row?.values[i] ?? NaN;
  }

  private participantAxesOf(run: LoadedRun): number[] {
    const cfg = run.info?.config;
    return cfg?.axes.length ? cfg.axes : (cfg?.observeAxes ?? [0, 1, 2]);
  }

  private setupPlot(spec: PlotSpec): void {
    const plot = spec.el.plot;
    if (!plot) return;
    const runs = this.orderedRuns();
    if (spec.kind === 'lag-overlay' || spec.kind === 'lag-multiples') {
      this.setupLagPlot(plot, spec.kind === 'lag-multiples', runs);
    } else if (spec.kind === 'xy-overlay') {
      this.setupXYPlot(plot, runs);
    } else if (spec.kind === 'metric-bars') {
      this.setupBarsPlot(plot, runs);
    }
    plot.render();
  }

  private setupLagPlot(plot: VolcanoPlotCanvas, multiples: boolean, runs: LoadedRun[]): void {
    // Union of participant axes across runs (cap 3).
    const axes: number[] = [];
    for (const r of runs)
      for (const a of this.participantAxesOf(r))
        if (a >= 0 && a < 3 && !axes.includes(a)) axes.push(a);
    const use = axes.slice(0, 3);
    const names = this.servo?.capabilities?.axisNames ?? ['X', 'Y', 'Z'];
    if (multiples) {
      const rows = runs.length;
      const cols = Math.max(1, Math.min(2, use.length));
      let idx = 0;
      for (let ri = 0; ri < rows; ri++) {
        for (let ci = 0; ci < cols; ci++) {
          plot.subplot(rows, cols, idx++);
          const ax = use[ci] ?? ci;
          const run = runs[ri]!;
          const s = axisSeries(run.samples, ax, 'lagMm');
          const d = decimate(s.t, s.v);
          plot.line(d.xs, d.ys, run.color);
          plot.ylabel(`${names[ax] ?? `A${ax}`} lag`);
          if (ri === rows - 1) plot.xlabel('τ (s)');
        }
      }
    } else {
      const n = Math.max(1, use.length);
      for (let i = 0; i < n; i++) {
        plot.subplot(n, 1, i);
        const ax = use[i]!;
        for (const run of runs) {
          const s = axisSeries(run.samples, ax, 'lagMm');
          const d = decimate(s.t, s.v);
          plot.line(d.xs, d.ys, run.color);
        }
        plot.ylabel(`${names[ax] ?? `A${ax}`} lag (mm)`);
        plot.xlabel('τ (s)');
      }
    }
    plot.legend('best');
  }

  private setupXYPlot(plot: VolcanoPlotCanvas, runs: LoadedRun[]): void {
    for (const run of runs) {
      const ideal = pathXY(run.samples, run.info?.config, 'idealPosMm');
      const actual = pathXY(run.samples, run.info?.config, 'actualPosMm');
      const di = decimate(ideal.xs, ideal.ys);
      const da = decimate(actual.xs, actual.ys);
      if (di.xs.length > 1) plot.line(di.xs, di.ys, '#5a5f7a');
      if (da.xs.length > 1) plot.line(da.xs, da.ys, run.color);
    }
    plot.xlabel('X (mm)');
    plot.ylabel('Y (mm)');
    plot.legend('best');
  }

  private setupBarsPlot(plot: VolcanoPlotCanvas, runs: LoadedRun[]): void {
    const keys = this.barMetricKeys();
    const n = Math.max(1, keys.length);
    const labels = runs.map((r) => `run ${r.entry.runId}`);
    for (let i = 0; i < n; i++) {
      plot.subplot(n, 1, i);
      const key = keys[i]!;
      const heights = runs.map((r) => this.metricValue(r.entry.runId, key));
      plot.bar(heights, labels, RUN_COLORS[i % RUN_COLORS.length]);
      plot.ylabel(metricLabel(key));
      if (i === n - 1) plot.xlabel('run');
    }
    plot.legend('best');
  }

  // ---- render ---------------------------------------------------------------------------

  private logLine(text: string): void {
    this.messages.push(text);
    if (this.messages.length > 4) this.messages.shift();
    this.requestUpdate();
  }

  private renderPicker(): TemplateResult {
    return html`<div class="servo-compare-picker">
      <h3>Runs <span class="servo-compare-count">${this.selected.length}/${MAX_COMPARE}</span></h3>
      <div class="servo-run-table-wrap">
        <table class="servo-run-table">
          <thead>
            <tr>
              <th></th>
              <th>run</th>
              <th>test</th>
              <th>end</th>
              <th>samples</th>
            </tr>
          </thead>
          <tbody>
            ${
              this.runs.length === 0
                ? html`<tr>
                    <td colspan="5" class="servo-empty">no runs yet</td>
                  </tr>`
                : this.runs.map(
                    (r) =>
                      html`<tr
                        class="servo-run-row${this.selected.includes(r.runId) ? ' active' : ''}"
                        @click=${() => this.toggleSelect(r.runId)}
                      >
                        <td>
                          <input
                            type="checkbox"
                            aria-label=${`select run #${r.runId}`}
                            .checked=${this.selected.includes(r.runId)}
                            @click=${(e: Event) => e.stopPropagation()}
                            @change=${() => this.toggleSelect(r.runId)}
                          />
                        </td>
                        <td class="servo-mono">#${r.runId}${r.pinned ? ' ·pinned' : ''}</td>
                        <td>${r.testName}</td>
                        <td>
                          ${r.endState === 'interrupted' || r.partial ? 'interrupted' : r.endState}
                        </td>
                        <td class="servo-mono">${r.sampleCount.toLocaleString()}</td>
                      </tr>`,
                  )
            }
          </tbody>
        </table>
      </div>
      <p class="servo-compare-hint">
        Select 2–${MAX_COMPARE} runs. First selected is the baseline for deltas.
      </p>
    </div>`;
  }

  private renderDeltaTable(): TemplateResult | typeof nothing {
    if (!this.cmp || this.selected.length < 2) return nothing;
    const baselineId = this.selected[0]!;
    const runs = this.orderedRuns();
    const keys = [...this.cmp.metricKeys].sort((a, b) => {
      const ga = a.split('.')[0]!;
      const gb = b.split('.')[0]!;
      const order = ['run', 'axis0', 'axis1', 'axis2', 'lag', 'contour', 'circle', 'stall'];
      const ia = order.indexOf(ga);
      const ib = order.indexOf(gb);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
    });
    return html`<div class="servo-delta-wrap">
      <h3>Metrics Δ vs run #${baselineId}</h3>
      <table class="servo-delta-table">
        <thead>
          <tr>
            <th>metric</th>
            ${runs.map((r) => html`<th class="servo-mono">#${r.entry.runId}</th>`)}
          </tr>
        </thead>
        <tbody>
          ${keys.map((key) => {
            const base = this.metricValue(baselineId, key);
            const cells = runs.map((r) => {
              const v = this.metricValue(r.entry.runId, key);
              const d = metricDelta(key, base, v);
              const cls =
                d.better === true ? 'delta-better' : d.better === false ? 'delta-worse' : '';
              const deltaTxt =
                r.entry.runId === baselineId || !Number.isFinite(d.delta)
                  ? '—'
                  : `${d.delta > 0 ? '+' : ''}${formatMetric(key, d.delta)}`;
              return html`<td class="${cls}">
                ${formatMetric(key, v)}
                ${
                  r.entry.runId !== baselineId && Number.isFinite(d.delta)
                    ? html`<span class="servo-delta-sub ${cls}">${deltaTxt}</span>`
                    : nothing
                }
              </td>`;
            });
            return html`<tr>
              <td class="servo-delta-key" title=${key}>${metricLabel(key)}</td>
              ${cells}
            </tr>`;
          })}
        </tbody>
      </table>
    </div>`;
  }

  private renderDetail(): TemplateResult {
    if (this.selected.length < 2) {
      return html`<div class="servo-detail-empty">
        <p class="widget-empty">Select at least two runs to compare.</p>
      </div>`;
    }
    return html`<div class="servo-compare-detail">
      ${
        this.mixedKinds()
          ? html`<div class="servo-warn-banner">
              ⚠ selected runs used different test kinds — overlays may not be comparable
            </div>`
          : nothing
      }
      <div class="servo-compare-toolbar">
        <label class="servo-check">
          <input
            type="checkbox"
            .checked=${this.smallMultiples}
            @change=${(e: Event) => {
              this.smallMultiples = (e.target as HTMLInputElement).checked;
              this.rebuildPlots();
              this.requestUpdate();
            }}
          />
          small multiples
        </label>
        ${this.loading ? html`<span class="servo-loading">loading…</span>` : nothing}
      </div>
      <div class="servo-compare-plots"></div>
      ${this.renderDeltaTable()}
    </div>`;
  }

  protected render(): TemplateResult | typeof nothing {
    const servo = this.servo;
    if (!servo) return nothing;
    return html`<div class="servo-compare">
      ${this.renderPicker()} ${this.renderDetail()}
      ${
        this.messages.length
          ? html`<div class="servo-eventlog">
              ${this.messages.map((m) => html`<div class="servo-eventline">${m}</div>`)}
            </div>`
          : nothing
      }
    </div>`;
  }
}

customElements.define('servo-compare', ServoCompare);
