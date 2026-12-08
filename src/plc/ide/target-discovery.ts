/** composition layer: target card and fieldbus discovery entry points. */
import { html, nothing, TemplateResult } from 'lit';
import { rtSummary } from './utils';
import type { TetherPlcIde } from '../plc-ide';

export class TargetCtl {
  constructor(private host: TetherPlcIde) {}
  /* forward composition contracts — later layers implement these
     members; the abstract declarations keep cross-layer calls typed. */

  targetSection(): TemplateResult {
    const ctl = this.host.ctl;
    const hubState = this.host.hub?.client.state ?? 'disconnected';
    return html`
      <div class="tile-scroll">
        <h3>Target <span class="plc-dim">compile/deploy backend + machine connection</span></h3>
        <h4>plc backend</h4>
        <div class="plc-ctlbar">
          <input
            class="fbd-in wide"
            title="URL of the tplc serve backend on the PLC host"
            .value=${ctl.url}
            @change=${(e: Event) => this.host.deployCtl.setCtlUrl((e.target as HTMLInputElement).value)}
          />
          <button
            class="chip-btn"
            title="re-probe the backend and refresh connection status"
            @click=${this.host.deployCtl.refreshCtl}
          >
            refresh
          </button>
          ${
            this.host.ctlOk === undefined
              ? nothing
              : html`<span class="${this.host.ctlOk ? 'plc-ok' : 'fbd-warn'}"
                  >${this.host.ctlOk ? 'connected' : 'unreachable'}</span
                >`
          }
        </div>
        ${this.host.ctlErr ? html`<p class="fbd-warn">${this.host.ctlErr}</p>` : nothing}
        <p class="plc-dim">
          Deploy works through the <code>tplc serve</code> backend on the PLC host — the same
          service this page was loaded from.
        </p>
        <h4>machine connection</h4>
        <p class="plc-dim">${this.host.hub?.prefs.url ?? '—'} · ${hubState}</p>
        ${
          this.host.rt
            ? html`<p
                class="plc-dim"
                title="runtime process status — master: the I/O image owner, plc: the program executor"
              >
                ${rtSummary(this.host.rt)}
              </p>`
            : nothing
        }
      </div>
    `;
  }

  /** Discovery — what the project talks to + bus-scan status. */
  discoverySection(): TemplateResult {
    this.ensureBusData();
    if (!this.host.busIfacesFetched) void this.host.busMgmtCtl.refreshIfaces();
    const devices = this.host.project.fbd.pous.flatMap((p) =>
      p.networks.flatMap((n) =>
        n.blocks.filter((b) => b.kind === 'device').map((b) => ({ pou: p.name, b })),
      ),
    );
    return html`
      <div class="tile-scroll">
        <h3>
          Discovery
          <span class="plc-dim">fieldbus terminals · endpoints</span>
        </h3>
        <p class="plc-dim">
          Home Assistant instances and signal onboarding now live in the <b>Home Assistant</b>
          configure tab.
        </p>
        <h4>
          project endpoints
          <span class="plc-dim">${devices.length ? ` · ${devices.length}` : ''}</span>
        </h4>
        ${
          devices.length
            ? html`<table class="plc-table">
                <thead>
                  <tr>
                    <th>pou</th>
                    <th>instance</th>
                    <th>device</th>
                    <th>endpoint</th>
                    <th>channels</th>
                  </tr>
                </thead>
                <tbody>
                  ${devices.map(
                    ({ pou, b }) =>
                      html`<tr>
                        <td>${pou}</td>
                        <td>${b.instance ?? b.name ?? ''}</td>
                        <td>${b.type_ref}</td>
                        <td class="plc-dim">${b.endpoint || '(file channel)'}</td>
                        <td>${b.pins?.length ?? 0}</td>
                      </tr>`,
                  )}
                </tbody>
              </table>`
            : html`<p class="plc-dim">
                no device blocks yet — drop a terminal from the FBD palette's device group, or add
                channels on the I/O Map section.
              </p>`
        }
        <h4>
          live buses
          <span class="plc-dim">
            ecpump artifacts in ${this.host.busData?.simdir ?? '…'} — named buses qualify endpoints as
            <code>pdo=&lt;bus&gt;/&lt;endpoint&gt;</code>
          </span>
        </h4>
        ${this.host.busMgmtCtl.busDefaultCard()}
        ${(this.host.busData?.buses ?? [])
          .filter((b) => b.name !== 'default')
          .map((b) => this.host.busMgmtCtl.busCard(b))}
        ${this.host.busMgmtCtl.busAddRow()} ${this.host.busMgmtCtl.staleEndpointBlock()}
        ${
          this.host.busData?.fleet ||
          this.host.busData?.bus ||
          (this.host.busData?.buses ?? []).some((b) => b.fleet || b.bus)
            ? html`<details class="plc-busraw">
                <summary class="plc-dim">
                  raw artifacts — .fleet (pump --fleet input) · .bus (pdo= endpoint catalog,
                  bus-qualified)
                </summary>
                ${
                  this.host.busData?.fleet
                    ? html`<pre class="plc-dim plc-simlog">${this.host.busData.fleet}</pre>`
                    : nothing
                }
                ${this.host.busData?.bus ? this.host.haCtl.busCatalogTable(this.host.busData.bus) : nothing}
              </details>`
            : nothing
        }
        ${
          !this.host.busData?.topology &&
          !this.host.busData?.fleet &&
          !this.host.busData?.bus &&
          !(this.host.busData?.buses ?? []).length
            ? html`<p class="plc-dim">
                nothing discovered yet — press <strong>scan bus</strong> above to probe the
                fieldbus, or add a bus and the pump starts itself. Once slaves answer, their
                terminals appear here for wiring into your program.
              </p>`
            : nothing
        }
      </div>
    `;
  }

  ensureBusData(): void {
    if (this.host.busData || this.host.busDataLoading) return;
    this.host.busDataLoading = true;
    void this.host.busMgmtCtl.refreshBus().finally(() => {
      this.host.busDataLoading = false;
    });
  }

  /** GET /bus — ecpump's published artifacts (.topology/.fleet/.bus). */
}
