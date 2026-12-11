import { LitElement, html } from 'lit';
import { TIME_LITERAL_HELP_LINES, TIME_LITERAL_TITLE } from './duration';

/** Expandable inline help for TIME pin parameters. */
export class TimeLiteralHelp extends LitElement {
  createRenderRoot(): this {
    return this;
  }

  override render() {
    return html`<details class="time-literal-help">
      <summary title=${TIME_LITERAL_TITLE}>TIME format</summary>
      <div class="time-literal-help-body">
        ${TIME_LITERAL_HELP_LINES.map((line) => html`<div>${line}</div>`)}
      </div>
    </details>`;
  }
}

customElements.define('time-literal-help', TimeLiteralHelp);
