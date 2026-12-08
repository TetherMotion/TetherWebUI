/**
 * <servo-tests> — Servo Magician Tests section (plan §3.5).
 *
 * Catalog browser grouped by domain with search; parameter forms are
 * generated entirely from TestParamSpec (no per-test UI); axis picker
 * respects minAxes..maxAxes; dry-run validation via machine.servo.validate;
 * "Run this test" arms and deep-links to the Run section. Preset sequences
 * (machine.servo.sequences.list) run client-side one test at a time with
 * per-step results and an abort-all control.
 */
import { html, LitElement, nothing, TemplateResult } from 'lit';
import { DataHub } from '../../data/hub';
import { icon } from '../../icons';
import {
  ServoSequence,
  ServoState,
  ServoTestConfig,
  ServoTestParam,
  ServoTestSpec,
  ServoValidationReport,
} from '../servo-state';
import '../lease-bar';

type SpecGroup = 'single' | 'multi' | 'identification';

const IDENTIFICATION_KINDS = new Set(['chirp', 'friction-sweep', 'reversal']);

function specGroup(spec: ServoTestSpec): SpecGroup {
  if (IDENTIFICATION_KINDS.has(spec.name)) return 'identification';
  return spec.coordinated || spec.minAxes > 1 ? 'multi' : 'single';
}

const GROUP_LABELS: Record<SpecGroup, string> = {
  single: 'Single-axis',
  multi: 'Coordinated multi-axis',
  identification: 'Identification',
};
const GROUP_ORDER: SpecGroup[] = ['single', 'multi', 'identification'];

/** Build the default TestConfig for a spec + axis selection. */
export function defaultConfigFor(
  spec: ServoTestSpec,
  axes: number[],
  axisNames: string[],
): ServoTestConfig {
  const params = spec.params.map((p) => ({ key: p.key, value: p.defaultValue }));
  return {
    kind: spec.name,
    axes,
    params,
    durationSec: 10,
    sampleRateHz: 1000,
    centerMm: [0, 0, 0],
  };
}

/** Clamp/repair a param value into its spec range. */
export function clampParam(p: ServoTestParam, v: number): number {
  let out = Number.isFinite(v) ? v : p.defaultValue;
  if (p.minValue !== 0 || p.maxValue !== 0) {
    if (out < p.minValue) out = p.minValue;
    if (out > p.maxValue) out = p.maxValue;
  }
  return p.integerOnly ? Math.round(out) : out;
}

interface SequenceRunState {
  sequence: ServoSequence;
  index: number; // step currently in flight / next to run
  inFlight: boolean;
  startRequested: boolean;
  results: { label: string; ok: boolean; detail: string }[];
  running: boolean;
  abortRequested: boolean;
}

export class ServoTests extends LitElement {
  declare hub?: DataHub;
  declare servo?: ServoState;

  static properties = {
    hub: { attribute: false },
    servo: { attribute: false },
  };

  private specs: ServoTestSpec[] = [];
  private sequences: ServoSequence[] = [];
  private loaded = false;
  private loadError = '';

  private search = '';
  private selectedName = '';
  private axesSel: number[] = [];
  private paramValues = new Map<string, number>();
  private center: [number, number, number] = [0, 0, 0];
  private durationSec = 10;
  private sampleRateHz = 1000;

  private report?: ServoValidationReport;
  private busy = false;
  private message = '';
  private seqRun?: SequenceRunState;

  private unsubs: (() => void)[] = [];

  createRenderRoot(): this {
    return this;
  }

  connectedCallback(): void {
    super.connectedCallback();
    if (this.servo) {
      this.servo.addEventListener('update', this.onServoUpdate);
      void this.load();
    }
  }

  disconnectedCallback(): void {
    this.servo?.removeEventListener('update', this.onServoUpdate);
    super.disconnectedCallback();
  }

  willUpdate(changed: Map<string, unknown>): void {
    if (changed.has('servo') && this.servo && !this.loaded) void this.load();
  }

  private onServoUpdate = (): void => {
    // A sequence step finishing frees the executor for the next step.
    if (this.seqRun?.running) void this.sequenceTick();
    this.requestUpdate();
  };

  private async load(): Promise<void> {
    const servo = this.servo;
    if (!servo || this.loaded) return;
    this.loaded = true;
    try {
      const [specs, seqs] = await Promise.all([
        servo.testsList(),
        servo.sequencesList().catch(() => [] as ServoSequence[]),
      ]);
      this.specs = specs;
      this.sequences = seqs;
      if (!this.selectedName && specs.length) this.select(specs[0]!.name);
    } catch (e) {
      this.loadError = e instanceof Error ? e.message : String(e);
      this.loaded = false;
    }
    this.requestUpdate();
  }

  // ---- selection / form ----------------------------------------------------

  private get spec(): ServoTestSpec | undefined {
    return this.specs.find((s) => s.name === this.selectedName);
  }

  private select(name: string): void {
    const spec = this.specs.find((s) => s.name === name);
    if (!spec) return;
    this.selectedName = name;
    this.report = undefined;
    this.message = '';
    this.paramValues.clear();
    for (const p of spec.params) this.paramValues.set(p.key, p.defaultValue);
    // Sensible defaults: fill up to maxAxes (capped by machine), min 1.
    const caps = this.servo?.capabilities;
    const axisCount = caps?.axisCount ?? 3;
    const want = Math.max(spec.minAxes, Math.min(spec.maxAxes, axisCount));
    this.axesSel = Array.from({ length: want }, (_, i) => i).slice(0, axisCount);
    if (this.axesSel.length < spec.minAxes) {
      // Not enough axes for this spec — still select what exists.
      this.axesSel = Array.from({ length: Math.min(axisCount, spec.maxAxes) }, (_, i) => i);
    }
  }

  private axisNames(): string[] {
    return this.servo?.capabilities?.axisNames ?? ['X', 'Y', 'Z'];
  }

  private filteredSpecs(): ServoTestSpec[] {
    const q = this.search.trim().toLowerCase();
    if (!q) return this.specs;
    return this.specs.filter(
      (s) =>
        s.name.includes(q) ||
        s.title.toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q),
    );
  }

  private axesValid(): boolean {
    const spec = this.spec;
    if (!spec) return false;
    const n = this.axesSel.length;
    return n >= spec.minAxes && n <= spec.maxAxes && n >= 1 && n <= 3;
  }

  private currentConfig(): ServoTestConfig {
    const spec = this.spec!;
    const params = spec.params.map((p) => ({
      key: p.key,
      value: clampParam(p, this.paramValues.get(p.key) ?? p.defaultValue),
    }));
    return {
      kind: spec.name,
      axes: [...this.axesSel].sort((a, b) => a - b),
      params,
      durationSec: this.durationSec,
      sampleRateHz: this.sampleRateHz,
      centerMm: [...this.center],
    };
  }

  // ---- actions ---------------------------------------------------------------

  private async doValidate(): Promise<void> {
    const servo = this.servo;
    if (!servo || !this.axesValid() || this.busy) return;
    this.busy = true;
    this.message = '';
    try {
      this.report = await servo.validate(this.currentConfig());
    } catch (e) {
      this.message = e instanceof Error ? e.message : String(e);
      this.report = undefined;
    } finally {
      this.busy = false;
      this.requestUpdate();
    }
  }

  private async doRun(): Promise<void> {
    const servo = this.servo;
    if (!servo || !this.axesValid() || this.busy) return;
    // Failed validation blocks arming in the UI (server enforces too).
    if (this.report && !this.report.ok) {
      this.message = 'Validation failed — fix the violations before running.';
      this.requestUpdate();
      return;
    }
    this.busy = true;
    this.message = '';
    try {
      const cfg = this.currentConfig();
      const res = await servo.arm(cfg);
      if (!res.ok) {
        this.message = res.message || 'arm rejected';
        return;
      }
      servo.pendingRun = cfg;
      window.dispatchEvent(new CustomEvent('servo-navigate', { detail: 'run' }));
    } catch (e) {
      this.message = e instanceof Error ? e.message : String(e);
    } finally {
      this.busy = false;
      this.requestUpdate();
    }
  }

  // ---- sequences ---------------------------------------------------------------

  private async runSequence(seq: ServoSequence): Promise<void> {
    const servo = this.servo;
    if (!servo || this.seqRun) return;
    this.seqRun = {
      sequence: seq,
      index: 0,
      inFlight: false,
      startRequested: false,
      results: [],
      running: true,
      abortRequested: false,
    };
    this.requestUpdate();
    await this.sequenceTick();
  }

  /** Advance the sequence state machine; re-entered on every servo update. */
  private async sequenceTick(): Promise<void> {
    const run = this.seqRun;
    const servo = this.servo;
    if (!run || !servo) return;
    const st = servo.status;
    if (!st) return; // wait for the first live poll

    const ACTIVE = new Set(['armed', 'running', 'paused_user', 'stall_frozen', 'completing']);
    const active = ACTIVE.has(st.state);

    if (run.inFlight && active) {
      if (st.state === 'armed' && !run.startRequested) {
        run.startRequested = true;
        const r = await servo.start().catch(() => undefined);
        if (!r?.ok) {
          run.startRequested = false;
          run.results.push({
            label: `${run.index + 1}. ${run.sequence.steps[run.index]?.kind ?? '?'}`,
            ok: false,
            detail: r?.message ?? 'start failed',
          });
          run.index++;
          run.inFlight = false;
          void this.sequenceTick();
        }
      }
      return; // still mid-step — next 'update' re-enters
    }

    if (run.inFlight) {
      // Step reached a terminal state — record and advance.
      const done = run.sequence.steps[run.index];
      if (done) {
        const ok = st.state === 'completed';
        run.results.push({
          label: `${run.index + 1}. ${done.kind} [${done.axes.join(',')}]`,
          ok,
          detail: st.endReason || st.state,
        });
      }
      run.index++;
      run.inFlight = false;
    }

    if (run.abortRequested || run.index >= run.sequence.steps.length) {
      run.running = false;
      this.requestUpdate();
      return;
    }

    const next = run.sequence.steps[run.index]!;
    try {
      const res = await servo.arm(next);
      if (!res.ok) {
        run.results.push({
          label: `${run.index + 1}. ${next.kind}`,
          ok: false,
          detail: res.message || 'arm rejected',
        });
        run.index++;
        void this.sequenceTick();
        return;
      }
      servo.pendingRun = next;
      run.inFlight = true;
      run.startRequested = true;
      const started = await servo.start();
      if (!started.ok) {
        run.results.push({
          label: `${run.index + 1}. ${next.kind}`,
          ok: false,
          detail: started.message || 'start rejected',
        });
        run.index++;
        run.inFlight = false;
        void this.sequenceTick();
      }
    } catch (e) {
      run.results.push({
        label: `${run.index + 1}. ${next.kind}`,
        ok: false,
        detail: e instanceof Error ? e.message : String(e),
      });
      run.index++;
      void this.sequenceTick();
    }
    this.requestUpdate();
  }

  private abortSequence(): void {
    const run = this.seqRun;
    if (!run) return;
    run.abortRequested = true;
    void this.servo?.abort('sequence abort');
    // The tick loop will observe the terminal state and finish.
  }

  // ---- render -------------------------------------------------------------------

  private renderSpecList(): TemplateResult | typeof nothing {
    const grouped = new Map<SpecGroup, ServoTestSpec[]>();
    for (const g of GROUP_ORDER) grouped.set(g, []);
    for (const s of this.filteredSpecs()) grouped.get(specGroup(s))!.push(s);
    return html`<div class="servo-tests-list">
      ${GROUP_ORDER.map((g) => {
        const items = grouped.get(g)!;
        if (!items.length) return nothing;
        return html`<div class="servo-tests-group">
          <div class="servo-tests-group-label">${GROUP_LABELS[g]}</div>
          ${items.map(
            (s) => html`
              <button
                class="servo-test-item${s.name === this.selectedName ? ' active' : ''}"
                @click=${() => this.select(s.name)}
              >
                <span class="servo-test-title">${s.title}</span>
                <span class="servo-test-meta">
                  ${
                    s.minAxes === s.maxAxes
                      ? `${s.minAxes} ${s.minAxes === 1 ? 'axis' : 'axes'}`
                      : `${s.minAxes}–${s.maxAxes} axes`
                  }
                </span>
              </button>
            `,
          )}
        </div>`;
      })}
    </div>`;
  }

  private renderAxisPicker(): TemplateResult | typeof nothing {
    const spec = this.spec;
    if (!spec) return nothing;
    const names = this.axisNames();
    const count = names.length;
    return html`<fieldset class="servo-fieldset">
      <legend>
        Axes (${this.axesSel.length}/${count} selected — needs ${spec.minAxes}–${spec.maxAxes})
      </legend>
      <div class="servo-axis-picker">
        ${names.map(
          (name, i) => html`
            <label class="servo-check">
              <input
                type="checkbox"
                .checked=${this.axesSel.includes(i)}
                ?disabled=${this.busy}
                @change=${(e: Event) => {
                  const on = (e.target as HTMLInputElement).checked;
                  const next = new Set(this.axesSel);
                  if (on) next.add(i);
                  else next.delete(i);
                  // Enforce maxAxes.
                  const arr = [...next].sort((a, b) => a - b);
                  if (arr.length > spec.maxAxes) arr.length = spec.maxAxes;
                  this.axesSel = arr;
                  this.report = undefined;
                  this.requestUpdate();
                }}
              />
              ${name}
            </label>
          `,
        )}
      </div>
      ${!this.axesValid() ? html`<p class="servo-warn">Select ${spec.minAxes}–${spec.maxAxes} axes.</p>` : nothing}
    </fieldset>`;
  }

  private renderParamForm(): TemplateResult | typeof nothing {
    const spec = this.spec;
    if (!spec) return nothing;
    return html`<div class="servo-param-grid">
      ${spec.params.map(
        (p) => html`
          <label class="servo-field">
            <span>${p.label}${p.unit ? html` <em>(${p.unit})</em>` : nothing}</span>
            <input
              type="number"
              step=${p.integerOnly ? '1' : 'any'}
              min=${p.minValue}
              max=${p.maxValue}
              .value=${String(this.paramValues.get(p.key) ?? p.defaultValue)}
              ?disabled=${this.busy}
              @input=${(e: Event) => {
                const v = Number((e.target as HTMLInputElement).value);
                this.paramValues.set(p.key, clampParam(p, v));
                this.report = undefined;
              }}
            />
          </label>
        `,
      )}
      <label class="servo-field">
        <span>Duration <em>(s)</em></span>
        <input
          type="number"
          step="0.1"
          min="0.1"
          .value=${this.durationSec}
          ?disabled=${this.busy}
          @input=${(e: Event) => {
            this.durationSec = Math.max(0.1, Number((e.target as HTMLInputElement).value) || 10);
            this.report = undefined;
          }}
        />
      </label>
      <label class="servo-field">
        <span>Sample rate <em>(Hz)</em></span>
        <input
          type="number"
          step="100"
          min="10"
          .value=${this.sampleRateHz}
          ?disabled=${this.busy}
          @input=${(e: Event) => {
            this.sampleRateHz = Math.max(10, Number((e.target as HTMLInputElement).value) || 1000);
            this.report = undefined;
          }}
        />
      </label>
      ${([0, 1, 2] as const).map(
        (i) => html`
          <label class="servo-field">
            <span>Center ${'XYZ'[i]} <em>(mm)</em></span>
            <input
              type="number"
              step="any"
              .value=${this.center[i]}
              ?disabled=${this.busy}
              @input=${(e: Event) => {
                const v = Number((e.target as HTMLInputElement).value) || 0;
                this.center = this.center.map((c, j) => (j === i ? v : c)) as [
                  number,
                  number,
                  number,
                ];
                this.report = undefined;
              }}
            />
          </label>
        `,
      )}
    </div>`;
  }

  private renderReport(): TemplateResult | typeof nothing {
    const r = this.report;
    if (!r) return nothing;
    return html`<div class="servo-report ${r.ok ? 'ok' : 'fail'}">
      <div class="servo-report-head">
        ${icon(r.ok ? 'check' : 'triangle-alert')}
        ${r.ok ? 'Validation passed' : 'Validation failed'}
      </div>
      ${
        r.violations.length
          ? html`<ul class="servo-violations">
              ${r.violations.map((v) => html`<li>${v}</li>`)}
            </ul>`
          : nothing
      }
      <div class="servo-report-peaks">
        <span>duration ${r.durationSec.toFixed(2)} s</span>
        <span>~${r.estSamples} samples</span>
        <span>peak vel ${r.peakVelMmPerSec.toFixed(1)} mm/s</span>
        <span>peak accel ${r.peakAccelMmPerSec2.toFixed(1)} mm/s²</span>
      </div>
    </div>`;
  }

  private renderSequences(): TemplateResult | typeof nothing {
    if (!this.sequences.length) return nothing;
    const run = this.seqRun;
    const st = this.servo?.status;
    // Overall progress: completed steps + fractional progress of the live one.
    const total = run?.sequence.steps.length ?? 0;
    const tauFrac =
      st && st.durationSec > 0 ? Math.min(1, Math.max(0, st.tauSec / st.durationSec)) : 0;
    const overallFrac = run
      ? Math.min(1, (run.index + (run.inFlight ? tauFrac : 0)) / Math.max(1, total))
      : 0;
    const curStep = run?.sequence.steps[run.index];
    return html`<section class="servo-sequences">
      <h3>Preset sequences</h3>
      ${this.sequences.map(
        (s) => html`
          <div class="servo-seq">
            <div class="servo-seq-head">
              <strong>${s.name}</strong>
              <span class="servo-test-meta">${s.steps.length} steps</span>
              ${
                run?.sequence === s
                  ? html`<span class="servo-seq-state">${run.running ? 'running…' : 'done'}</span>`
                  : html`<button
                      class="chip-btn"
                      ?disabled=${this.busy || !!run?.running}
                      @click=${() => void this.runSequence(s)}
                    >
                      ${icon('play')} Run sequence
                    </button>`
              }
            </div>
            <p class="servo-seq-desc">${s.description}</p>
            ${
              run?.sequence === s
                ? html` <div
                      class="servo-seq-progress"
                      role="progressbar"
                      aria-valuemin="0"
                      aria-valuemax=${total}
                      aria-valuenow=${Math.round(overallFrac * total * 10) / 10}
                      aria-label="Sequence progress"
                    >
                      <div
                        class="servo-seq-progress-fill"
                        style="width:${overallFrac * 100}%"
                      ></div>
                    </div>
                    <p class="servo-seq-progress-label">
                      ${
                        run.running && curStep
                          ? html`step ${run.index + 1} of ${total} — ${curStep.kind} · τ
                            ${Math.round(tauFrac * 100)}% (${st?.tauSec.toFixed(2) ?? '0'} /
                            ${st?.durationSec.toFixed(2) ?? '0'} s)`
                          : html`${run.index} of ${total} steps recorded`
                      }
                    </p>
                    <ol class="servo-seq-steps">
                      ${run.results.map(
                        (r) =>
                          html`<li class=${r.ok ? 'ok' : 'fail'}>${r.label} — ${r.detail}</li>`,
                      )}
                      ${
                        run.running && curStep
                          ? html`<li class="pending">step ${run.index + 1}: ${curStep.kind}…</li>`
                          : nothing
                      }
                    </ol>
                    ${
                      run.running
                        ? html`<button class="chip-btn danger" @click=${() => this.abortSequence()}>
                            ${icon('square')} Abort all
                          </button>`
                        : nothing
                    }`
                : html`<div class="servo-seq-stepnames">
                    ${s.steps.map((st) => html`<span class="servo-chip">${st.kind}</span>`)}
                  </div>`
            }
          </div>
        `,
      )}
    </section>`;
  }

  protected render(): TemplateResult | typeof nothing {
    const servo = this.servo;
    if (!servo) return nothing;
    return html`<div class="servo-tests">
      <servo-lease-bar .hub=${this.hub} .servo=${servo} scope="machine"></servo-lease-bar>
      ${
        this.loadError
          ? html`<p class="servo-error">${this.loadError}</p>`
          : html`
              <div class="servo-tests-grid">
                <div class="servo-tests-left">
                  <input
                    class="servo-search"
                    type="search"
                    placeholder="Search tests…"
                    .value=${this.search}
                    @input=${(e: Event) => {
                      this.search = (e.target as HTMLInputElement).value;
                      this.requestUpdate();
                    }}
                  />
                  ${this.renderSpecList()}
                </div>
                <div class="servo-tests-right">
                  ${
                    this.spec
                      ? html`
                          <h3>${this.spec.title}</h3>
                          <p class="servo-test-desc">${this.spec.description}</p>
                          ${this.renderAxisPicker()} ${this.renderParamForm()}
                          <div class="servo-actions">
                            <button
                              class="chip-btn"
                              ?disabled=${this.busy || !this.axesValid()}
                              @click=${() => void this.doValidate()}
                            >
                              ${icon('check')} Validate
                            </button>
                            <button
                              class="chip-btn primary"
                              ?disabled=${this.busy || !this.axesValid() || (!!this.report && !this.report.ok)}
                              @click=${() => void this.doRun()}
                            >
                              ${icon('play')} Run this test
                            </button>
                          </div>
                          ${this.message ? html`<p class="servo-error">${this.message}</p>` : nothing}
                          ${this.renderReport()}
                        `
                      : html`<p class="widget-empty">Select a test from the library.</p>`
                  }
                  ${this.renderSequences()}
                </div>
              </div>
            `
      }
    </div>`;
  }
}

customElements.define('servo-tests', ServoTests);
