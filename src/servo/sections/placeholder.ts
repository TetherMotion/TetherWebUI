/**
 * <servo-placeholder> — empty-state section body for Servo Magician
 * sections that land in later milestones (M5/M6/M7). Renders the section
 * icon, title, and a short "what's coming" note so the nav skeleton is
 * fully walkable before the feature exists.
 */
import { html, LitElement, TemplateResult } from 'lit';
import { icon } from '../../icons';

export class ServoPlaceholder extends LitElement {
  static properties = {
    iconName: { type: String, attribute: 'icon' },
    title: { type: String },
    detail: { type: String },
  };

  declare iconName: string;
  declare title: string;
  declare detail: string;

  createRenderRoot(): this {
    return this;
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.iconName ??= 'wand';
    this.title ??= '';
    this.detail ??= '';
  }

  protected render(): TemplateResult {
    return html`<div class="servo-placeholder">
      <div class="servo-placeholder-icon">${icon(this.iconName)}</div>
      <h3>${this.title}</h3>
      <p class="plc-dim">${this.detail}</p>
    </div>`;
  }
}

customElements.define('servo-placeholder', ServoPlaceholder);
