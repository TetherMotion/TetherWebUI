/** composition layer: target card and fieldbus discovery entry points. */
import { html, nothing, TemplateResult } from 'lit';
import { IdeAlarmsEvents } from './alarms-events';
import { rtSummary } from './configure-run';

export abstract class IdeTargetDiscovery extends IdeAlarmsEvents {
  /* forward composition contracts — later layers implement these
     members; the abstract declarations keep cross-layer calls typed. */
  protected abstract busAddRow(...args: any[]): any;
  protected abstract busCard(...args: any[]): any;
  protected abstract busCatalogTable(...args: any[]): any;
  protected abstract busDefaultCard(...args: any[]): any;
  protected abstract refreshBus(...args: any[]): any;
  protected abstract refreshCtl(...args: any[]): any;
  protected abstract refreshIfaces(...args: any[]): any;
  protected abstract setCtlUrl(...args: any[]): any;
  protected abstract staleEndpointBlock(...args: any[]): any;

  protected targetSection(): TemplateResult {
    const ctl = this.ctl;
    const hubState = this.hub?.client.state ?? 'disconnected';
    return html`
      <div class="tile-scroll">
        <h3>Target <span class="plc-dim">compile/deploy backend + machine connection</span></h3>
        <h4>plc backend</h4>
        <div class="plc-ctlbar">
          <input
            class="fbd-in wide"
            title="URL of the tplc serve backend on the PLC host"
            .value=${ctl.url}
            @change=${(e: Event) => this.setCtlUrl((e.target as HTMLInputElement).value)}
          />
          <button
            class="chip-btn"
            title="re-probe the backend and refresh connection status"
            @click=${this.refreshCtl}
          >
            refresh
          </button>
          ${
            this.ctlOk === undefined
              ? nothing
              : html`<span class="${this.ctlOk ? 'plc-ok' : 'fbd-warn'}"
                  >${this.ctlOk ? 'connected' : 'unreachable'}</span
                >`
          }
        </div>
        ${this.ctlErr ? html`<p class="fbd-warn">${this.ctlErr}</p>` : nothing}
        <p class="plc-dim">
          Deploy works through the <code>tplc serve</code> backend on the PLC host — the same
          service this page was loaded from.
        </p>
        <h4>machine connection</h4>
        <p class="plc-dim">${this.hub?.prefs.url ?? '—'} · ${hubState}</p>
        ${
          this.rt
            ? html`<p class="plc-dim" title="runtime process status — master: the I/O image owner, plc: the program executor">
                ${rtSummary(this.rt)}
              </p>`
            : nothing
        }
      </div>
    `;
  }

  /** Discovery — what the project talks to + bus-scan status. */
  protected discoverySection(): TemplateResult {
    this.ensureBusData();
    if (!this.busIfacesFetched) void this.refreshIfaces();
    const devices = this.project.fbd.pous.flatMap((p) =>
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
            ecpump artifacts in ${this.busData?.simdir ?? '…'} — named buses qualify endpoints as
            <code>pdo=&lt;bus&gt;/&lt;endpoint&gt;</code>
          </span>
        </h4>
        ${this.busDefaultCard()}
        ${(this.busData?.buses ?? [])
          .filter((b) => b.name !== 'default')
          .map((b) => this.busCard(b))}
        ${this.busAddRow()} ${this.staleEndpointBlock()}
        ${
          this.busData?.fleet ||
          this.busData?.bus ||
          (this.busData?.buses ?? []).some((b) => b.fleet || b.bus)
            ? html`<details class="plc-busraw">
                <summary class="plc-dim">
                  raw artifacts — .fleet (pump --fleet input) · .bus (pdo= endpoint catalog,
                  bus-qualified)
                </summary>
                ${
                  this.busData?.fleet
                    ? html`<pre class="plc-dim plc-simlog">${this.busData.fleet}</pre>`
                    : nothing
                }
                ${this.busData?.bus ? this.busCatalogTable(this.busData.bus) : nothing}
              </details>`
            : nothing
        }
        ${
          !this.busData?.topology &&
          !this.busData?.fleet &&
          !this.busData?.bus &&
          !(this.busData?.buses ?? []).length
            ? html`<p class="plc-dim">
                nothing discovered yet — press <strong>scan bus</strong> above to probe the
                fieldbus, or add a bus and the pump starts itself. Once slaves answer,
                their terminals appear here for wiring into your program.
              </p>`
            : nothing
        }
      </div>
    `;
  }

  protected ensureBusData(): void {
    if (this.busData || this.busDataLoading) return;
    this.busDataLoading = true;
    void this.refreshBus().finally(() => {
      this.busDataLoading = false;
    });
  }

  /** GET /bus — ecpump's published artifacts (.topology/.fleet/.bus). */
}
