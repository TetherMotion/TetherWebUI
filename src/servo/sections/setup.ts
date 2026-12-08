/**
 * <servo-setup> — Servo Magician "Machine setup" section (plan §3.3, M4).
 *
 * Per-axis cards with live feedback, a gear-ratio (scaling) editor with
 * derived counts/mm + round-trip sanity, and a hard-limit editor with a
 * collapsed stall-tuning group. All writes go through
 * `machine.servo.axes.configure` and require the machine control lease —
 * the lease bar sits at the top and every Apply is disabled without it.
 *
 * Limits are machine-safety-critical: the first limits apply per axis
 * requires an explicit acknowledgment checkbox. The ack is persisted in
 * localStorage (the servo surface has no server-side ack store yet —
 * tracked for M8).
 */
import { html, LitElement, nothing, TemplateResult } from 'lit';
import { DataHub } from '../../data/hub';
import { icon } from '../../icons';
import '../lease-bar';
import '../plots/volcano-plot';
import type { VolcanoPlotCanvas } from '../../vendor/volcanoplot';
import {
  ServoAxesResult,
  ServoAxisInfo,
  ServoAxisLimits,
  ServoCapabilities,
  ServoState,
  ServoScaling,
} from '../servo-state';

interface AxisDraft {
  scaling: Omit<ServoScaling, 'countsPerMm'>;
  limits: ServoAxisLimits;
  scalingDirty: boolean;
  limitsDirty: boolean;
  busy: boolean;
  message?: string;
  messageOk?: boolean;
}

const ACK_KEY = 'tether.servo.limitsAck';

function draftFromAxis(axis: ServoAxisInfo): AxisDraft {
  const { countsPerMm: _derived, ...scaling } = axis.scaling;
  return {
    scaling: { ...scaling },
    limits: { ...axis.limits },
    scalingDirty: false,
    limitsDirty: false,
    busy: false,
  };
}

/** Derived counts/mm — mirrors AxisScalingConfig::countsPerMm()
    ((countsPerRevolution * gearRatio) / mmPerRevolution; direction is a
    sign applied at conversion time, not part of the magnitude). */
export function countsPerMm(s: Omit<ServoScaling, 'countsPerMm'>): number {
  if (!s.mmPerRevolution || !s.countsPerRevolution || !s.gearRatio) return NaN;
  return (s.countsPerRevolution * s.gearRatio) / s.mmPerRevolution;
}

/** mm → drive counts (signed — direction flips the sign). */
export function mmToCounts(s: Omit<ServoScaling, 'countsPerMm'>, mm: number): number {
  const cpm = countsPerMm(s);
  return Number.isFinite(cpm) ? mm * cpm * s.direction : NaN;
}

/** counts → machine mm (signed). */
export function countsToMm(s: Omit<ServoScaling, 'countsPerMm'>, counts: number): number {
  const cpm = countsPerMm(s);
  return Number.isFinite(cpm) && cpm !== 0 ? (counts / cpm) * s.direction : NaN;
}

export class ServoSetup extends LitElement {
  declare hub?: DataHub;
  declare servo?: ServoState;

  static properties = {
    hub: { attribute: false },
    servo: { attribute: false },
  };

  private axes?: ServoAxesResult;
  private capabilities?: ServoCapabilities;
  private drafts = new Map<number, AxisDraft>();
  private limitsAck = false;
  private limitsAckFor = '';
  private loadError = '';
  private pollTimer?: number;
  private unsubs: (() => void)[] = [];

  createRenderRoot(): this {
    return this;
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.limitsAck = localStorage.getItem(ACK_KEY) === '1';
    const hub = this.hub;
    if (hub) {
      this.unsubs.push(hub.on('servo', () => this.requestUpdate()));
      this.unsubs.push(hub.on('lease', () => this.requestUpdate()));
    }
    void this.refresh();
    // Feedback is live — refresh axes.get at 1 Hz while the section is up.
    this.pollTimer = window.setInterval(() => void this.refresh({ silent: true }), 1000);
  }

  disconnectedCallback(): void {
    if (this.pollTimer !== undefined) window.clearInterval(this.pollTimer);
    this.unsubs.forEach((u) => u());
    super.disconnectedCallback();
  }

  private async refresh(opts: { silent?: boolean } = {}): Promise<void> {
    const servo = this.servo;
    if (!servo) return;
    try {
      const [axes, caps] = await Promise.all([
        servo.axesGet(),
        servo.capabilities ?? servo.fetchCapabilities(),
      ]);
      this.axes = axes;
      this.capabilities = caps;
      this.loadError = '';
      // Adopt server state into drafts for axes the user hasn't touched —
      // carry the last apply result forward so refresh() doesn't erase it.
      for (const [i, axis] of axes.axes.entries()) {
        const d = this.drafts.get(i);
        if (!d || (!d.scalingDirty && !d.limitsDirty)) {
          const fresh = draftFromAxis(axis);
          fresh.message = d?.message;
          fresh.messageOk = d?.messageOk;
          this.drafts.set(i, fresh);
        }
      }
    } catch (e) {
      if (!opts.silent) this.loadError = e instanceof Error ? e.message : String(e);
    }
    this.requestUpdate();
  }

  private canWrite(): boolean {
    return !!this.hub?.canCommand;
  }

  private ackedFor(axisName: string): boolean {
    return this.limitsAck && this.limitsAckFor === axisName;
  }

  private async applyScaling(i: number): Promise<void> {
    const servo = this.servo;
    const d = this.drafts.get(i);
    if (!servo || !d) return;
    d.busy = true;
    d.message = undefined;
    try {
      const res = await servo.axesConfigure(i, { scaling: d.scaling });
      d.scalingDirty = false;
      d.message = res.applied ? 'scaling applied' : `rejected: ${res.errors.join('; ')}`;
      d.messageOk = res.applied;
      await this.refresh({ silent: true });
    } catch (e) {
      d.message = e instanceof Error ? e.message : String(e);
      d.messageOk = false;
    } finally {
      d.busy = false;
      this.requestUpdate();
    }
  }

  private async applyLimits(i: number, axisName: string): Promise<void> {
    const servo = this.servo;
    const d = this.drafts.get(i);
    if (!servo || !d) return;
    if (!this.ackedFor(axisName)) {
      d.message = 'acknowledge the limits warning before applying';
      d.messageOk = false;
      this.requestUpdate();
      return;
    }
    d.busy = true;
    d.message = undefined;
    try {
      const res = await servo.axesConfigure(i, { limits: d.limits });
      d.limitsDirty = false;
      d.message = res.applied ? 'limits applied' : `rejected: ${res.errors.join('; ')}`;
      d.messageOk = res.applied;
      await this.refresh({ silent: true });
    } catch (e) {
      d.message = e instanceof Error ? e.message : String(e);
      d.messageOk = false;
    } finally {
      d.busy = false;
      this.requestUpdate();
    }
  }

  // ---- render ------------------------------------------------------------------

  private numField(
    label: string,
    unit: string,
    value: number,
    onInput: (v: number) => void,
    opts: { step?: string; title?: string } = {},
  ): TemplateResult {
    return html`<label class="servo-field" title=${opts.title ?? label}>
      <span>${label}${unit ? html` <em>${unit}</em>` : nothing}</span>
      <input
        class="fbd-in num"
        type="number"
        step=${opts.step ?? 'any'}
        .value=${String(value)}
        @change=${(e: Event) => {
          const v = Number((e.target as HTMLInputElement).value);
          if (Number.isFinite(v)) onInput(v);
        }}
      />
    </label>`;
  }

  private axisCard(axis: ServoAxisInfo, i: number): TemplateResult {
    const d = this.drafts.get(i) ?? draftFromAxis(axis);
    const fb = axis.feedback;
    const writable = this.canWrite();
    const cpm = countsPerMm(d.scaling);
    const counts = mmToCounts(d.scaling, 1.0);
    const rt = Number.isFinite(counts) ? countsToMm(d.scaling, counts) : NaN;
    const ackNeeded = d.limitsDirty && !this.ackedFor(axis.name);
    return html`<section class="servo-axis-card" aria-label=${`axis ${axis.name}`}>
      <header class="servo-axis-head">
        <strong>${axis.name}</strong>
        <span class="servo-axis-state ${fb.faulted ? 'fault' : fb.enabled ? 'ok' : ''}">
          ${fb.faulted ? 'fault' : fb.enabled ? 'enabled' : 'disabled'}
        </span>
        <span class="plc-dim">
          ${fb.positionMm.toFixed(3)} mm · ${fb.velocityMmPerSec.toFixed(1)} mm/s ·
          ${fb.torquePercent.toFixed(1)}% T
        </span>
      </header>

      <h4 class="servo-subhead">Gearing</h4>
      <div class="servo-grid">
        ${this.numField('mm / rev', 'mm', d.scaling.mmPerRevolution, (v) => {
          d.scaling.mmPerRevolution = v;
          d.scalingDirty = true;
          this.requestUpdate();
        })}
        ${this.numField('counts / rev', 'ct', d.scaling.countsPerRevolution, (v) => {
          d.scaling.countsPerRevolution = v;
          d.scalingDirty = true;
          this.requestUpdate();
        })}
        ${this.numField('gear ratio', '×', d.scaling.gearRatio, (v) => {
          d.scaling.gearRatio = v;
          d.scalingDirty = true;
          this.requestUpdate();
        })}
        <label class="servo-field">
          <span>direction</span>
          <select
            class="fbd-in"
            .value=${String(d.scaling.direction)}
            @change=${(e: Event) => {
              d.scaling.direction = Number((e.target as HTMLSelectElement).value) as 1 | -1;
              d.scalingDirty = true;
              this.requestUpdate();
            }}
          >
            <option value="1">+1 (forward)</option>
            <option value="-1">−1 (reverse)</option>
          </select>
        </label>
      </div>
      <p class="plc-dim servo-derived">
        derived: ${Number.isFinite(cpm) ? cpm.toFixed(4) : '—'} counts/mm · round-trip 1.000 mm →
        ${Number.isFinite(counts) ? counts.toFixed(1) : '—'} counts →
        ${Number.isFinite(rt) ? rt.toFixed(4) : '—'} mm
        ${axis.scaling.countsPerMm !== cpm ? html`<span class="fbd-warn"> (server: ${axis.scaling.countsPerMm.toFixed(4)})</span>` : nothing}
      </p>
      <div class="servo-actions">
        <button
          class="chip-btn"
          ?disabled=${!writable || !d.scalingDirty || d.busy}
          title=${writable ? 'apply gearing to the drive' : 'acquire the control lease first'}
          @click=${() => void this.applyScaling(i)}
        >
          ${icon('save')} apply gearing
        </button>
        ${d.message ? html`<span class="${d.messageOk ? 'plc-ok' : 'fbd-warn'}">${d.message}</span>` : nothing}
      </div>

      <details class="servo-limits" ?open=${d.limitsDirty}>
        <summary>
          Hard limits ${d.limitsDirty ? html`<span class="fbd-warn">· unsaved</span>` : nothing}
        </summary>
        <div class="servo-grid">
          ${this.numField('min position', 'mm', d.limits.minPositionMm, (v) => {
            d.limits.minPositionMm = v;
            d.limitsDirty = true;
            this.requestUpdate();
          })}
          ${this.numField('max position', 'mm', d.limits.maxPositionMm, (v) => {
            d.limits.maxPositionMm = v;
            d.limitsDirty = true;
            this.requestUpdate();
          })}
          ${this.numField('max velocity', 'mm/s', d.limits.maxVelocityMmPerSec, (v) => {
            d.limits.maxVelocityMmPerSec = v;
            d.limitsDirty = true;
            this.requestUpdate();
          })}
          ${this.numField('max accel', 'mm/s²', d.limits.maxAccelerationMmPerSec2, (v) => {
            d.limits.maxAccelerationMmPerSec2 = v;
            d.limitsDirty = true;
            this.requestUpdate();
          })}
          ${this.numField('torque ceiling', '%', d.limits.maxTorquePercent, (v) => {
            d.limits.maxTorquePercent = v;
            d.limitsDirty = true;
            this.requestUpdate();
          })}
          ${this.numField('following-error abort', 'mm', d.limits.followingErrorAbortMm, (v) => {
            d.limits.followingErrorAbortMm = v;
            d.limitsDirty = true;
            this.requestUpdate();
          })}
        </div>
        <details class="servo-stall">
          <summary>Stall tuning (advanced)</summary>
          <div class="servo-grid">
            ${this.numField(
              'stall torque frac',
              '×Tlim',
              d.limits.stallTorqueFraction,
              (v) => {
                d.limits.stallTorqueFraction = v;
                d.limitsDirty = true;
                this.requestUpdate();
              },
              { step: '0.05' },
            )}
            ${this.numField('stall vel eps', 'mm/s', d.limits.stallVelocityEpsMmPerSec, (v) => {
              d.limits.stallVelocityEpsMmPerSec = v;
              d.limitsDirty = true;
              this.requestUpdate();
            })}
            ${this.numField('stall pause', 'ms', d.limits.stallPauseAfterMs, (v) => {
              d.limits.stallPauseAfterMs = v;
              d.limitsDirty = true;
              this.requestUpdate();
            })}
            ${this.numField('stall abort', 'ms', d.limits.stallAbortAfterMs, (v) => {
              d.limits.stallAbortAfterMs = v;
              d.limitsDirty = true;
              this.requestUpdate();
            })}
          </div>
        </details>
        <label class="servo-ack">
          <input
            type="checkbox"
            .checked=${this.limitsAck}
            @change=${(e: Event) => {
              this.limitsAck = (e.target as HTMLInputElement).checked;
              localStorage.setItem(ACK_KEY, this.limitsAck ? '1' : '0');
              this.limitsAckFor = this.limitsAck ? axis.name : '';
              this.requestUpdate();
            }}
          />
          I understand these limits are enforced in software and are not a substitute for hardware
          limits.
        </label>
        <div class="servo-actions">
          <button
            class="chip-btn servo-apply-limits"
            ?disabled=${!writable || !d.limitsDirty || d.busy || ackNeeded}
            title=${
              !writable
                ? 'acquire the control lease first'
                : ackNeeded
                  ? 'acknowledge the limits warning first'
                  : 'apply hard limits to the drive'
            }
            @click=${() => void this.applyLimits(i, axis.name)}
          >
            ${icon('triangle-alert')} apply limits
          </button>
          ${d.limitsDirty && ackNeeded ? html`<span class="fbd-warn">acknowledgment required</span>` : nothing}
        </div>
      </details>
    </section>`;
  }

  private envelopeScene(plot: VolcanoPlotCanvas): void {
    const axes = this.axes?.axes ?? [];
    if (axes.length < 2) return;
    // X/Y projection of the workspace envelope + live position dot.
    const a0 = axes[0]!.limits,
      a1 = axes[1]!.limits;
    const x0 = a0.minPositionMm,
      x1 = a0.maxPositionMm;
    const y0 = a1.minPositionMm,
      y1 = a1.maxPositionMm;
    const pad = Math.max((x1 - x0) * 0.05, 1);
    const pady = Math.max((y1 - y0) * 0.05, 1);
    plot.xlim(x0 - pad, x1 + pad);
    plot.ylim(y0 - pady, y1 + pady);
    plot.xlabel(`${axes[0]!.name} [mm]`);
    plot.ylabel(`${axes[1]!.name} [mm]`);
    plot.title('Workspace envelope (X/Y)');
    // Envelope rectangle via spans.
    plot.axvspan(x0, x1, 'rgba(120,180,255,0.10)');
    plot.axhspan(y0, y1, 'rgba(120,180,255,0.10)');
    plot.axvline(x0, '#7aa2ff', 1);
    plot.axvline(x1, '#7aa2ff', 1);
    plot.axhline(y0, '#7aa2ff', 1);
    plot.axhline(y1, '#7aa2ff', 1);
    // Live position marker.
    const px = axes[0]!.feedback.positionMm;
    const py = axes[1]!.feedback.positionMm;
    plot.scatter([px], [py], '#ffd166');
    plot.text(px, py, ' ●', 'data');
    plot.enableInteraction(true);
  }

  protected render(): TemplateResult {
    const servo = this.servo;
    if (!servo)
      return html`<servo-placeholder
        icon="sliders-horizontal"
        title="Machine setup"
        detail="Servo service unavailable."
      ></servo-placeholder>`;
    if (this.loadError && !this.axes)
      return html`<div class="servo-section">
        <servo-lease-bar .hub=${this.hub}></servo-lease-bar>
        <p class="fbd-warn">${this.loadError}</p>
      </div>`;
    const axes = this.axes?.axes ?? [];
    return html`<div class="servo-section servo-setup">
      <servo-lease-bar .hub=${this.hub}></servo-lease-bar>
      <header class="servo-section-head">
        <h3>Machine setup <span class="plc-dim">axes · gearing · hard limits</span></h3>
        <button class="chip-btn" title="re-read axes.get" @click=${() => void this.refresh()}>
          ${icon('refresh-cw')} refresh
        </button>
      </header>
      ${
        axes.length >= 2
          ? html`<servo-vplot
              class="servo-envelope-plot"
              title="Workspace envelope"
              .scene=${(p: VolcanoPlotCanvas) => this.envelopeScene(p)}
            ></servo-vplot>`
          : nothing
      }
      <div class="servo-axis-grid">
        ${axes.map((a, i) => this.axisCard(a, i))}
        ${
          !axes.length
            ? html`<p class="widget-empty">
                No axis data yet — waiting for machine.servo.axes.get…
              </p>`
            : nothing
        }
      </div>
      <p class="plc-dim servo-footnote">
        Scaling (counts/mm) is enforced drive-side; limits are enforced by the servo testbench in
        software — they are not a substitute for hardware limits.
        ${this.capabilities ? `data dir: ${this.capabilities.dataDir}` : nothing}
      </p>
    </div>`;
  }
}

customElements.define('servo-setup', ServoSetup);
