/**
 * <servo-tune> — Servo Magician Tune section (plan §3.9, display-only).
 *
 * Picks a sealed run + axis and calls machine.servo.tune.analyze, which
 * runs LiveTune SystemIdentifier server-side over the recorded
 * ideal/actual/velocity/torque series. Renders delay, friction-fit,
 * tracking-assessment and dynamics groups plus the diagnosis /
 * recommendation texts. Applying suggested gains is out of scope.
 */
import { html, LitElement, nothing, TemplateResult } from 'lit';
import { DataHub } from '../../data/hub';
import { icon } from '../../icons';
import { ServoRunListEntry, ServoState, ServoTuneReport } from '../servo-state';
import { formatMetric, metricLabel } from '../plots/run-plots';

const GROUP_TITLES: Record<string, string> = {
  delay: 'Transport delay',
  friction: 'Friction fit',
  tracking: 'Tracking assessment',
  dynamics: 'Dynamics / frequency',
};

export class ServoTune extends LitElement {
  declare hub?: DataHub;
  declare servo?: ServoState;

  static properties = {
    hub: { attribute: false },
    servo: { attribute: false },
  };

  private runs: ServoRunListEntry[] = [];
  private selectedRun = 0;
  private selectedAxis = 0;
  private report?: ServoTuneReport;
  private busy = false;
  private message = '';
  private listTimer?: number;

  createRenderRoot(): this {
    return this;
  }

  connectedCallback(): void {
    super.connectedCallback();
    void this.refreshRuns();
    this.listTimer = window.setInterval(() => void this.refreshRuns(), 8000);
  }

  disconnectedCallback(): void {
    if (this.listTimer) window.clearInterval(this.listTimer);
    super.disconnectedCallback();
  }

  private async refreshRuns(): Promise<void> {
    const servo = this.servo;
    if (!servo) return;
    try {
      this.runs = await servo.runsList();
      if (!this.selectedRun || !this.runs.some((r) => r.runId === this.selectedRun)) {
        this.selectedRun = this.runs[0]?.runId ?? 0;
        this.report = undefined;
      }
      this.requestUpdate();
    } catch {
      /* transient */
    }
  }

  private async analyze(): Promise<void> {
    const servo = this.servo;
    if (!servo || !this.selectedRun || this.busy) return;
    this.busy = true;
    this.message = '';
    this.report = undefined;
    try {
      this.report = await servo.tuneAnalyze(this.selectedRun, this.selectedAxis);
    } catch (e) {
      this.message = e instanceof Error ? e.message : String(e);
    } finally {
      this.busy = false;
      this.requestUpdate();
    }
  }

  private axisNames(): string[] {
    return this.servo?.capabilities?.axisNames ?? ['X', 'Y', 'Z'];
  }

  private renderPicker(): TemplateResult {
    const names = this.axisNames();
    return html`<div class="servo-tune-picker">
      <label class="servo-field">
        <span>Run</span>
        <select
          .value=${String(this.selectedRun)}
          @change=${(e: Event) => {
            this.selectedRun = Number((e.target as HTMLSelectElement).value);
            this.report = undefined;
            this.requestUpdate();
          }}
        >
          ${
            this.runs.length === 0
              ? html`<option value="0">— no runs —</option>`
              : this.runs.map(
                  (r) =>
                    html`<option value=${r.runId}>
                      #${r.runId} · ${r.testName} · ${r.endState}
                    </option>`,
                )
          }
        </select>
      </label>
      <label class="servo-field">
        <span>Axis</span>
        <select
          .value=${String(this.selectedAxis)}
          @change=${(e: Event) => {
            this.selectedAxis = Number((e.target as HTMLSelectElement).value);
            this.report = undefined;
            this.requestUpdate();
          }}
        >
          ${names.map((n, i) => html`<option value=${i}>${n} (axis ${i})</option>`)}
        </select>
      </label>
      <button
        class="chip-btn primary"
        ?disabled=${this.busy || !this.selectedRun}
        @click=${() => void this.analyze()}
      >
        ${icon('wand')} ${this.busy ? 'Analyzing…' : 'Analyze'}
      </button>
      ${this.message ? html`<p class="servo-error">${this.message}</p>` : nothing}
    </div>`;
  }

  private renderReport(): TemplateResult | typeof nothing {
    const rep = this.report;
    if (!rep) return nothing;
    const texts = new Map(rep.texts.map((t) => [t.key, t.value]));
    const groupOf = (key: string): string => {
      if (key.startsWith('tune.delay')) return 'delay';
      if (key.startsWith('tune.friction')) return 'friction';
      if (key.startsWith('tune.tracking')) return 'tracking';
      return 'dynamics';
    };
    // Bucket the flat tune.* scalars into the four report groups.
    const buckets = new Map<string, { key: string; value: number }[]>();
    for (const s of rep.scalars) {
      const g = groupOf(s.key);
      const list = buckets.get(g) ?? [];
      list.push(s);
      buckets.set(g, list);
    }
    return html`<div class="servo-tune-report">
      <p class="servo-tune-meta">
        run #${rep.runId} · ${this.axisNames()[rep.axis] ?? `axis ${rep.axis}`} ·
        ${rep.scalars.find((s) => s.key === 'tune.samplesUsed')?.value.toLocaleString() ?? '—'}
        samples used · torque% is the friction force proxy
      </p>
      <div class="servo-metrics">
        ${['delay', 'friction', 'tracking', 'dynamics'].map((g) => {
          const items = buckets.get(g) ?? [];
          if (!items.length) return nothing;
          const textsFor = [...texts.entries()].filter(([k]) => k.startsWith(`tune.${g}`));
          return html`<div class="servo-metric-group servo-tune-group">
            <h4>${GROUP_TITLES[g] ?? g}</h4>
            <div class="servo-metric-grid">
              ${items.map(
                (m) =>
                  html`<div class="servo-metric" title=${m.key}>
                    <span class="servo-metric-label"
                      >${metricLabel(m.key.replace(/^tune\./, ''))}</span
                    >
                    <span class="servo-metric-value">${formatMetric(m.key, m.value)}</span>
                  </div>`,
              )}
            </div>
            ${textsFor.map(
              ([k, v]) =>
                html`<p class="servo-tune-text">
                  <strong>${metricLabel(k.replace(/^tune\./, ''))}:</strong> ${v}
                </p>`,
            )}
          </div>`;
        })}
      </div>
      <p class="servo-footnote">
        Display-only — applying suggested gains to drives is future work. Friction forces are fit
        against torque% (a proxy, not Newtons).
      </p>
    </div>`;
  }

  protected render(): TemplateResult | typeof nothing {
    const servo = this.servo;
    if (!servo) return nothing;
    return html`<div class="servo-tune">
      <div class="servo-section-head">
        <h3>Tuning insights</h3>
        <p class="servo-test-desc">
          System identification over a sealed run — transport delay, friction model fit, tracking
          scores and loop dynamics, computed server-side by LiveTune.
        </p>
      </div>
      ${this.renderPicker()} ${this.renderReport()}
      ${
        this.runs.length === 0
          ? html`<p class="widget-empty">No sealed runs yet — run a test first.</p>`
          : nothing
      }
    </div>`;
  }
}

customElements.define('servo-tune', ServoTune);
