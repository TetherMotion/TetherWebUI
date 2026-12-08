/**
 * <tether-servo-magician> — the Servo Magician surface (ServoMagigianPlan.md
 * §3.1/§3.2). A peer of the PLC IDE: left section nav + content region,
 * `navigate()`/`section` deep-link API, all machine data through DataHub.
 *
 * Sections: setup, geometry, tests, run, analysis, compare, tune. M4 lands
 * Setup + Geometry; the rest render labeled placeholders until M5/M6.
 */
import { html, LitElement, nothing, TemplateResult } from 'lit';
import { DataHub } from '../data/hub';
import { icon } from '../icons';
import { ServoState } from './servo-state';
import './sections/setup';
import './sections/geometry';
import './sections/tests';
import './sections/run';
import './sections/analysis';
import './sections/compare';
import './sections/tune';
import './sections/placeholder';

export type ServoSection = 'setup' | 'geometry' | 'tests' | 'run' | 'analysis' | 'compare' | 'tune';

export const SERVO_SECTIONS: {
  id: ServoSection;
  label: string;
  icon: string;
  milestone: string;
}[] = [
  { id: 'setup', label: 'Machine setup', icon: 'sliders-horizontal', milestone: 'M4' },
  { id: 'geometry', label: 'Geometry & position', icon: 'crosshair', milestone: 'M4' },
  { id: 'tests', label: 'Test library', icon: 'flask-conical', milestone: '' },
  { id: 'run', label: 'Run & live view', icon: 'play', milestone: '' },
  { id: 'analysis', label: 'Analysis', icon: 'chart-line', milestone: '' },
  { id: 'compare', label: 'Compare runs', icon: 'git-compare', milestone: '' },
  { id: 'tune', label: 'Tuning', icon: 'wrench', milestone: '' },
];

const SECTION_IDS = new Set<string>(SERVO_SECTIONS.map((s) => s.id));

/** Deep-link target carried by the `servo` query param. */
export function servoSectionFromLocation(): ServoSection | undefined {
  const v = new URLSearchParams(window.location.search).get('servo');
  return v && SECTION_IDS.has(v) ? (v as ServoSection) : undefined;
}

export class TetherServoMagician extends LitElement {
  declare hub?: DataHub;

  static properties = {
    hub: { attribute: false },
    section: { type: String, reflect: true },
  };

  declare section: ServoSection;

  private unsubs: (() => void)[] = [];
  private servoState?: ServoState;
  private capsRequested = false;

  createRenderRoot(): this {
    return this; // light DOM — global stylesheet applies (boards.css)
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.section ??= servoSectionFromLocation() ?? 'setup';
    this.syncHub();
    window.addEventListener('keydown', this.onKey);
    window.addEventListener('servo-navigate', this.onNavigateEvent);
  }

  disconnectedCallback(): void {
    window.removeEventListener('keydown', this.onKey);
    window.removeEventListener('servo-navigate', this.onNavigateEvent);
    this.unsubs.forEach((u) => u());
    this.unsubs = [];
    super.disconnectedCallback();
  }

  private onNavigateEvent = (e: Event): void => {
    const target = (e as CustomEvent<string>).detail;
    if (target && SECTION_IDS.has(target)) this.navigate(target as ServoSection);
  };

  willUpdate(changed: Map<string, unknown>): void {
    if (changed.has('hub')) this.syncHub();
  }

  private syncHub(): void {
    this.unsubs.forEach((u) => u());
    this.unsubs = [];
    const hub = this.hub;
    if (!hub) return;
    const onServo = () => {
      this.servoState = hub.servo;
      this.capsRequested = false;
      this.ensureCaps();
      this.requestUpdate();
    };
    this.unsubs.push(hub.on('servo', onServo));
    this.unsubs.push(hub.on('catalog', onServo));
    this.unsubs.push(hub.on('lease', () => this.requestUpdate()));
    this.servoState = hub.servo;
    this.capsRequested = false;
    this.ensureCaps();
  }

  /** Kick the one-shot capabilities fetch — sections only mount once the
      service identity is known. */
  private ensureCaps(): void {
    const servo = this.servo();
    if (!servo || servo.capabilities || this.capsRequested) return;
    this.capsRequested = true;
    void servo
      .fetchCapabilities()
      .catch(() => {
        this.capsRequested = false;
      })
      .finally(() => this.requestUpdate());
  }

  /** Public deep-link API — mirrors TetherPlcIde.navigate(). */
  navigate(section: ServoSection): void {
    this.section = section;
    this.requestUpdate();
  }

  private onKey = (e: KeyboardEvent): void => {
    // Section switching stays mouse/touch-first; ⌘K handles deep links.
    void e;
  };

  private servo(): ServoState | undefined {
    return this.servoState ?? this.hub?.servo;
  }

  private renderNav(): TemplateResult {
    return html`<nav class="servo-nav" aria-label="Servo Magician sections">
      ${SERVO_SECTIONS.map(
        (s) => html`
          <button
            class="servo-nav-btn${this.section === s.id ? ' active' : ''}"
            title=${`open ${s.label} (${s.milestone})`}
            @click=${() => this.navigate(s.id)}
          >
            ${icon(s.icon)} ${s.label}
            ${s.milestone && s.milestone !== 'M4' ? html`<span class="servo-soon">${s.milestone}</span>` : nothing}
          </button>
        `,
      )}
    </nav>`;
  }

  private renderBody(): TemplateResult {
    const servo = this.servo();
    if (!servo) {
      return html`<servo-placeholder
        icon="wand"
        title="Servo testing not available"
        detail="This server does not advertise machine.servo.* — start the example server with servo testing enabled (--axes N --servo-data-dir PATH) or check that the IO service is running."
      ></servo-placeholder>`;
    }
    if (!servo.capabilities) {
      return html`<servo-placeholder
        icon="wand"
        title="Loading servo capabilities…"
        detail="Querying machine.servo.capabilities."
      ></servo-placeholder>`;
    }
    switch (this.section) {
      case 'setup':
        return html`<servo-setup .hub=${this.hub} .servo=${servo}></servo-setup>`;
      case 'geometry':
        return html`<servo-geometry .hub=${this.hub} .servo=${servo}></servo-geometry>`;
      case 'tests':
        return html`<servo-tests .hub=${this.hub} .servo=${servo}></servo-tests>`;
      case 'run':
        return html`<servo-run .hub=${this.hub} .servo=${servo}></servo-run>`;
      case 'analysis':
        return html`<servo-analysis .hub=${this.hub} .servo=${servo}></servo-analysis>`;
      case 'compare':
        return html`<servo-compare .hub=${this.hub} .servo=${servo}></servo-compare>`;
      case 'tune':
        return html`<servo-tune .hub=${this.hub} .servo=${servo}></servo-tune>`;
      default: {
        const meta = SERVO_SECTIONS.find((s) => s.id === this.section);
        return html`<servo-placeholder
          icon=${meta?.icon ?? 'wand'}
          title=${meta?.label ?? 'Section'}
          detail=${`This section lands in ${meta?.milestone ?? 'a later milestone'} — the ${meta?.label.toLowerCase() ?? ''} workflow is being built out.`}
        ></servo-placeholder>`;
      }
    }
  }

  protected render(): TemplateResult {
    return html`<div class="servo-magician">
      ${this.renderNav()}
      <div class="servo-main">${this.renderBody()}</div>
    </div>`;
  }
}

customElements.define('tether-servo-magician', TetherServoMagician);
