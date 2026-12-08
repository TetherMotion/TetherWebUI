/**
 * <servo-geometry> — Servo Magician "Geometry & position" section (plan §3.4,
 * M4). Defines *where* tests happen:
 *
 * - Workspace preview (VolcanoPlot): machine envelope, live actual-position
 *   trace, test-center marker, and a client-side trajectory preview built
 *   with the trajectory.ts mirror (validated to 1e-9 against C++ vectors).
 * - Center entry three ways: numeric X/Y(/Z) inputs, "capture current
 *   position" (reads axes.get feedback), and — when the plot bundle
 *   supports it — click-to-place (the vendored bundle exposes no data-
 *   coordinate click callback yet, so click-to-place is deferred; numeric +
 *   capture are the supported paths per plan fallback).
 * - The preview reacts to a `servo-preview` CustomEvent carrying
 *   {kind, params, centerMm} so the Tests section (M5) can drive it.
 */
import { html, LitElement, nothing, TemplateResult } from 'lit';
import { ref } from 'lit/directives/ref.js';
import { DataHub } from '../../data/hub';
import { icon } from '../../icons';
import { ServoState, ServoTestSpec } from '../servo-state';
import { makeTrajectory, ServoTrajectory } from '../trajectory';
import '../plots/volcano-plot';
import { ServoVPlot } from '../plots/volcano-plot';
import type { VolcanoPlotCanvas } from '../../vendor/volcanoplot';

/** Payload other sections dispatch to steer the preview (bubbles). */
export interface ServoPreviewRequest {
  kind?: string;
  params?: Record<string, number>;
  centerMm?: [number, number, number];
  durationSec?: number;
}

const PATH_SAMPLES = 240;
const LIVE_WINDOW = 30; // seconds of trace kept for the preview

export class ServoGeometry extends LitElement {
  declare hub?: DataHub;
  declare servo?: ServoState;

  static properties = {
    hub: { attribute: false },
    servo: { attribute: false },
  };

  private specs: ServoTestSpec[] = [];
  private specKind = 'circle';
  private center: [number, number, number] = [0, 0, 0];
  private centerTouched = false;
  private preview: ServoPreviewRequest = {};
  private loadError = '';
  private pollTimer?: number;
  private unsubs: (() => void)[] = [];
  private vplot?: ServoVPlot;
  private liveHandles: { pos?: number; path?: number } = {};

  createRenderRoot(): this {
    return this;
  }

  connectedCallback(): void {
    super.connectedCallback();
    const servo = this.servo;
    if (servo) {
      servo.addEventListener('update', this.onServoUpdate);
      this.unsubs.push(() => servo.removeEventListener('update', this.onServoUpdate));
    }
    this.addEventListener('servo-preview', this.onPreviewEvent);
    void this.refresh();
    this.pollTimer = window.setInterval(() => void this.refresh({ silent: true }), 1000);
  }

  disconnectedCallback(): void {
    if (this.pollTimer !== undefined) window.clearInterval(this.pollTimer);
    this.unsubs.forEach((u) => u());
    this.removeEventListener('servo-preview', this.onPreviewEvent);
    super.disconnectedCallback();
  }

  private onServoUpdate = (): void => {
    // Live trace tail changed — repaint the live channel if the plot exists.
    this.pushLiveTrace();
  };

  private onPreviewEvent = (e: Event): void => {
    const d = (e as CustomEvent<ServoPreviewRequest>).detail;
    this.preview = { ...this.preview, ...d };
    if (d.kind) this.specKind = d.kind;
    if (d.centerMm) {
      this.center = [...d.centerMm];
      this.centerTouched = true;
    }
    this.requestUpdate();
    this.rebuildPlot();
  };

  /** Public API — the Tests section steers the preview through this. */
  setPreview(req: ServoPreviewRequest): void {
    this.onPreviewEvent(new CustomEvent('servo-preview', { detail: req }));
  }

  private async refresh(opts: { silent?: boolean } = {}): Promise<void> {
    const servo = this.servo;
    if (!servo) return;
    try {
      const [specs, caps] = await Promise.all([
        this.specs.length ? Promise.resolve(this.specs) : servo.testsList(),
        servo.capabilities ?? servo.fetchCapabilities(),
      ]);
      this.specs = specs;
      void caps;
      this.loadError = '';
      if (!this.centerTouched && specs.length) {
        // Seed the center at the workspace midpoint once axes are known.
        const axes = await servo.axesGet().catch(() => undefined);
        if (axes && !this.centerTouched) {
          this.center = axes.axes
            .slice(0, 3)
            .map((a) => (a.limits.minPositionMm + a.limits.maxPositionMm) / 2) as [
            number,
            number,
            number,
          ];
          while (this.center.length < 3) this.center.push(0);
        }
      }
    } catch (e) {
      if (!opts.silent) this.loadError = e instanceof Error ? e.message : String(e);
    }
    this.requestUpdate();
    this.rebuildPlot();
  }

  private currentSpec(): ServoTestSpec | undefined {
    return this.specs.find((s) => s.name === this.specKind) ?? this.specs[0];
  }

  /** Effective trajectory config: spec defaults + preview overrides. */
  private trajectoryConfig(): Parameters<typeof makeTrajectory>[0] | null {
    const spec = this.currentSpec();
    if (!spec) return null;
    const caps = this.servo?.capabilities;
    const axisCount = caps?.axisCount ?? 3;
    // Commanded axes: as many leading axes as the spec allows and the
    // machine has (preview degrades gracefully when the spec needs more).
    const n = Math.min(axisCount, spec.maxAxes);
    const axes = Array.from({ length: Math.max(1, n) }, (_, i) => i);
    const params: Record<string, number> = {};
    for (const p of spec.params) params[p.key] = p.defaultValue;
    Object.assign(params, this.preview.params ?? {});
    return {
      kind: spec.name,
      axes,
      centerMm: this.center,
      params,
      durationSec: this.preview.durationSec ?? params['durationSec'] ?? 10,
    };
  }

  /** Sample the client-side trajectory mirror into per-axis polylines. */
  private samplePath(): { xs: number[]; ys: number[]; zs: number[] } {
    const cfg = this.trajectoryConfig();
    const traj: ServoTrajectory | null = cfg ? makeTrajectory(cfg) : null;
    const xs: number[] = [],
      ys: number[] = [],
      zs: number[] = [];
    if (!traj) return { xs, ys, zs };
    const pos = new Array(9).fill(0);
    const vel = new Array(9).fill(0);
    const n = PATH_SAMPLES;
    for (let i = 0; i <= n; i++) {
      traj.evaluate(i / n, pos, vel);
      xs.push(pos[0]!);
      ys.push(pos[1]!);
      zs.push(pos[2]!);
    }
    return { xs, ys, zs };
  }

  // ---- Plot ---------------------------------------------------------------------

  private rebuildPlot(): void {
    const el = this.querySelector<ServoVPlot>('servo-vplot');
    if (el?.plot) {
      // Scene ops accumulate — recreate the canvas on config change.
      el.rebuild();
    }
  }

  private onPlotReady = (e: Event): void => {
    const plot = (e as CustomEvent<{ plot: VolcanoPlotCanvas }>).detail.plot;
    this.drawScene(plot);
  };

  private async drawScene(plot: VolcanoPlotCanvas): Promise<void> {
    const servo = this.servo;
    const caps = servo?.capabilities;
    const axesCount = caps?.axisCount ?? 3;
    const is3d = axesCount >= 3;

    // Envelope bounds from the last axes.get (fetched in refresh).
    const env = await servo?.axesGet().catch(() => undefined);
    const lim = (i: number) => env?.axes[i]?.limits;
    const path = this.samplePath();

    if (is3d) {
      plot.suptitle?.('Workspace preview (X/Y/Z)');
      if (path.xs.length) {
        plot.scatter3d(path.xs, path.ys, path.zs, 30, -60);
        plot.scatter3d([this.center[0]!], [this.center[1]!], [this.center[2]!]);
      }
      // Envelope box corners.
      const ex: number[] = [],
        ey: number[] = [],
        ez: number[] = [];
      for (const sx of [0, 1])
        for (const sy of [0, 1])
          for (const sz of [0, 1]) {
            ex.push(sx ? (lim(0)?.maxPositionMm ?? 100) : (lim(0)?.minPositionMm ?? -100));
            ey.push(sy ? (lim(1)?.maxPositionMm ?? 100) : (lim(1)?.minPositionMm ?? -100));
            ez.push(sz ? (lim(2)?.maxPositionMm ?? 100) : (lim(2)?.minPositionMm ?? -100));
          }
      if (env) plot.scatter3d(ex, ey, ez);
      plot.navcube?.(30, -60, 'ur', 'triad');
      this.liveHandles = {};
      return;
    }

    // 2D X/Y projection.
    const l0 = lim(0),
      l1 = lim(1);
    if (l0 && l1) {
      const pad = 0.05;
      const xr = (l0.maxPositionMm - l0.minPositionMm) * pad + 1e-9;
      const yr = (l1.maxPositionMm - l1.minPositionMm) * pad + 1e-9;
      plot.xlim(l0.minPositionMm - xr, l0.maxPositionMm + xr);
      plot.ylim(l1.minPositionMm - yr, l1.maxPositionMm + yr);
      plot.axvspan(l0.minPositionMm, l0.maxPositionMm, 'rgba(120,180,255,0.08)');
      plot.axhspan(l1.minPositionMm, l1.maxPositionMm, 'rgba(120,180,255,0.08)');
    }
    plot.xlabel(`${caps?.axisNames[0] ?? 'X'} [mm]`);
    plot.ylabel(`${caps?.axisNames[1] ?? 'Y'} [mm]`);
    plot.title('Workspace preview — X/Y');
    if (path.xs.length) {
      this.liveHandles.path = plot.line(path.xs, path.ys, '#6ea8fe');
      plot.scatter([this.center[0]!], [this.center[1]!], '#ffd166');
      plot.text(this.center[0]!, this.center[1]!, ' center', 'data');
    }
    // Live actual-position trace (last LIVE_WINDOW seconds).
    this.pushLiveTrace();
    plot.enableInteraction(true);
  }

  /** Append recent trace samples to the live-position channel. */
  private pushLiveTrace(): void {
    const plot = this.vplot?.plot;
    const servo = this.servo;
    if (!plot || !servo || !this.liveHandles.path) return;
    const cutoff = servo.trace.length
      ? servo.trace[servo.trace.length - 1]!.tauSec - LIVE_WINDOW
      : -Infinity;
    const xs: number[] = [],
      ys: number[] = [];
    for (const s of servo.trace) {
      if (s.tauSec < cutoff) continue;
      xs.push(s.actualPosMm[0]!);
      ys.push(s.actualPosMm[1]!);
    }
    if (!xs.length) return;
    this.liveHandles.pos ??= plot.scatter(xs, ys, '#ff9f6e');
    plot.setData(this.liveHandles.pos, xs, ys);
    plot.renderIfStale();
  }

  // ---- Center entry ----------------------------------------------------------------

  private async capturePosition(): Promise<void> {
    const servo = this.servo;
    if (!servo) return;
    try {
      const axes = await servo.axesGet();
      const next = axes.axes.slice(0, 3).map((a) => a.feedback.positionMm);
      while (next.length < 3) next.push(0);
      this.center = next as [number, number, number];
      this.centerTouched = true;
      this.rebuildPlot();
    } catch (e) {
      this.loadError = e instanceof Error ? e.message : String(e);
    }
    this.requestUpdate();
  }

  private centerField(i: number, label: string): TemplateResult {
    const names = this.servo?.capabilities?.axisNames ?? ['X', 'Y', 'Z'];
    return html`<label class="servo-field">
      <span>${label} (${names[i] ?? `axis ${i + 1}`})</span>
      <input
        class="fbd-in num"
        type="number"
        step="any"
        .value=${String(this.center[i] ?? 0)}
        @change=${(e: Event) => {
          const v = Number((e.target as HTMLInputElement).value);
          if (Number.isFinite(v)) {
            this.center[i] = v;
            this.centerTouched = true;
            this.rebuildPlot();
            this.requestUpdate();
          }
        }}
      />
      <em>mm</em>
    </label>`;
  }

  protected render(): TemplateResult {
    const servo = this.servo;
    if (!servo)
      return html`<servo-placeholder
        icon="crosshair"
        title="Geometry"
        detail="Servo service unavailable."
      ></servo-placeholder>`;
    const spec = this.currentSpec();
    const axisCount = servo.capabilities?.axisCount ?? 3;
    return html`<div class="servo-section servo-geometry">
      <header class="servo-section-head">
        <h3>
          Geometry &amp; position
          <span class="plc-dim">workspace · test center · path preview</span>
        </h3>
      </header>
      ${this.loadError ? html`<p class="fbd-warn">${this.loadError}</p>` : nothing}
      <div class="servo-geo-grid">
        <servo-vplot
          ${ref(this.plotRef)}
          class="servo-geo-plot"
          title="Workspace preview"
          @ready=${this.onPlotReady}
        ></servo-vplot>
        <div class="servo-geo-side">
          <h4 class="servo-subhead">Test path preview</h4>
          <label class="servo-field">
            <span>test</span>
            <select
              class="fbd-in"
              .value=${this.specKind}
              @change=${(e: Event) => {
                this.specKind = (e.target as HTMLSelectElement).value;
                this.requestUpdate();
                this.rebuildPlot();
              }}
            >
              ${this.specs.map(
                (s) =>
                  html`<option value=${s.name}>
                    ${s.title}${s.maxAxes > axisCount ? ' (needs more axes)' : ''}
                  </option>`,
              )}
            </select>
          </label>
          ${spec ? html`<p class="plc-dim">${spec.description}</p>` : nothing}
          <h4 class="servo-subhead">Center position</h4>
          <div class="servo-grid">
            ${this.centerField(0, 'center X')} ${this.centerField(1, 'center Y')}
            ${axisCount >= 3 ? this.centerField(2, 'center Z') : nothing}
          </div>
          <div class="servo-actions">
            <button
              class="chip-btn"
              title="capture the current actual position as the test center"
              @click=${() => void this.capturePosition()}
            >
              ${icon('crosshair')} capture current position
            </button>
            <button
              class="chip-btn"
              title="reset the center to the workspace midpoint"
              @click=${() => {
                this.centerTouched = false;
                void this.refresh();
              }}
            >
              ${icon('rotate-ccw')} reset
            </button>
          </div>
          <p class="plc-dim servo-footnote">
            Click-to-place on the plot is not yet wired — the vendored VolcanoPlot bundle does not
            expose data-coordinate click callbacks. Use numeric entry or capture.
          </p>
        </div>
      </div>
    </div>`;
  }

  private plotRef = (el: Element | undefined): void => {
    if (el instanceof ServoVPlot) this.vplot = el;
  };
}

customElements.define('servo-geometry', ServoGeometry);
