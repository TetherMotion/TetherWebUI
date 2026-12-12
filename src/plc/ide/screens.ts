/** Configure → Screens: embeds the first-class HMI workspace in the IDE. */
import { html, TemplateResult } from 'lit';
import '../../hmi/workspace';
import type { TetherPlcIde } from '../plc-ide';

export class ScreensCtl {
  constructor(private host: TetherPlcIde) {}

  screensPane(): TemplateResult {
    return html`<tether-hmi-workspace
      .hub=${this.host.hub}
      .project=${this.host.project}
      .ctl=${this.host.ctl}
      .prompt=${this.host.promptInput.bind(this.host)}
      .confirm=${this.host.confirmModal.bind(this.host)}
      .visible=${true}
      embedded
    ></tether-hmi-workspace>`;
  }
}
