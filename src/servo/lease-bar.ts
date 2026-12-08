/**
 * <servo-lease-bar> — compact control-authority strip for Servo Magician
 * sections. Mutating servo functions require the "machine" lease held by
 * this session (same scope as machine.* commands); this bar mirrors the
 * motion view's lease panel in miniature.
 */
import { html, LitElement, nothing, TemplateResult } from 'lit';
import { DataHub } from '../data/hub';
import { icon } from '../icons';

const LEASE_SCOPE = 'machine';
const LEASE_MS = 10000;

export class ServoLeaseBar extends LitElement {
  declare hub?: DataHub;

  static properties = { hub: { attribute: false } };

  private unsubs: (() => void)[] = [];

  createRenderRoot(): this {
    return this;
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.syncHub();
  }

  disconnectedCallback(): void {
    this.unsubs.forEach((u) => u());
    this.unsubs = [];
    super.disconnectedCallback();
  }

  willUpdate(changed: Map<string, unknown>): void {
    if (changed.has('hub')) this.syncHub();
  }

  private syncHub(): void {
    this.unsubs.forEach((u) => u());
    this.unsubs = [];
    const hub = this.hub;
    if (!hub) return;
    // Lease/busy state lives on the hub — mirror its change events.
    const bump = () => this.requestUpdate();
    this.unsubs.push(hub.on('lease', bump));
    this.unsubs.push(hub.on('services', bump));
  }

  private async act(action: 'acquire' | 'renew' | 'release' | 'takeover'): Promise<void> {
    await this.hub?.authorityAction(action, LEASE_SCOPE, LEASE_MS);
  }

  protected render(): TemplateResult {
    const hub = this.hub;
    const lease = hub?.lease;
    const held = !!lease && hub?.canCommand;
    const secs = lease ? Math.max(0, Math.round((lease.expiresAtMs - Date.now()) / 1000)) : 0;
    return html`<div class="servo-lease" role="status">
      <span class="servo-lease-state ${held ? 'held' : ''}">
        ${icon(held ? 'lock' : 'unlock')}
        ${held ? `control lease held · ${secs}s` : 'observer — no control lease'}
      </span>
      <span class="servo-lease-actions">
        ${
          held
            ? html`
                <button
                  class="chip-btn"
                  title="extend the lease"
                  ?disabled=${hub?.controlBusy}
                  @click=${() => void this.act('renew')}
                >
                  renew
                </button>
                <button
                  class="chip-btn"
                  title="release the lease"
                  ?disabled=${hub?.controlBusy}
                  @click=${() => void this.act('release')}
                >
                  release
                </button>
              `
            : html`
                <button
                  class="chip-btn"
                  title="acquire the machine control lease"
                  ?disabled=${!hub?.control?.controlsAvailable || !!hub?.controlBusy}
                  @click=${() => void this.act('acquire')}
                >
                  acquire lease
                </button>
              `
        }
      </span>
      ${hub?.control?.controlsAvailable === false ? html`<span class="plc-dim">control engine unavailable</span>` : nothing}
    </div>`;
  }
}

customElements.define('servo-lease-bar', ServoLeaseBar);
