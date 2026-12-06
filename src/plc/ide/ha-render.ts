/** composition layer: Home Assistant catalog and instance input/output/connection panes. */
import { html, nothing, TemplateResult } from 'lit';
import { HA_KINDS, kindLabel, mqttEndpointLabel, signalBinding } from '../ha';
import { Pou } from '../model';
import type { HaSubtab } from './types';
import { IdeHaStateLayer } from './ha-state-layer';

export abstract class IdeHaRender extends IdeHaStateLayer {
  /* forward composition contracts — later layers implement these
     members; the abstract declarations keep cross-layer calls typed. */
  protected abstract haBrokerCard(...args: any[]): any;
  protected abstract haEntityTable(...args: any[]): any;

  protected haCatalogTable(role: 'input' | 'output', pou: Pou): TemplateResult {
    const rows = (this.project.haSignals ?? [])
      .map((entry, ix) => ({ entry, ix }))
      .filter(({ entry }) => entry.instance === this.haActiveId && entry.role === role);
    if (!rows.length) {
      return html`<p class="plc-dim">
        no cataloged ${role}s for this instance yet — create one above, then insert it here or leave
        it as a project definition.
      </p>`;
    }
    return html`
      <table class="plc-table plc-ha-table">
        <thead>
          <tr>
            <th>name</th>
            <th>entity</th>
            <th>kind</th>
            <th>type</th>
            <th></th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          ${rows.map(
            ({ entry, ix }) =>
              html`<tr>
                <td>${entry.binding.name}</td>
                <td class="plc-dim">${entry.binding.objId}</td>
                <td>${kindLabel(entry.binding.kind)}</td>
                <td class="plc-dim">${entry.binding.ty}</td>
                <td>
                  <button
                    class="chip-btn"
                    title="insert this cataloged signal into ${pou.name}'s FBD network"
                    @click=${() => this.insertHaCatalogSignal(entry, pou)}
                  >
                    + FBD
                  </button>
                </td>
                <td>
                  <button
                    class="chip-btn"
                    title="remove this catalog entry (already-inserted FBD blocks are not touched)"
                    @click=${() => this.removeHaCatalogSignal(ix)}
                  >
                    remove
                  </button>
                </td>
              </tr>`,
          )}
        </tbody>
      </table>
    `;
  }

  protected haScanStrip(): TemplateResult {
    return html`
      <div class="plc-ha-scanline">
        <span class="plc-dim">${this.haUrl}</span>
        <button
          class="chip-btn"
          ?disabled=${this.haScanning}
          title="fetch /api/states from this Home Assistant instance"
          @click=${() => void this.haScan()}
        >
          ${this.haScanning ? 'scanning…' : this.haEntities ? 'rescan' : 'scan'}
        </button>
        ${
          this.haEntities
            ? html`<span class="plc-ok">${this.haEntities.length} entities</span>`
            : html`<span class="plc-dim">not scanned</span>`
        }
        <button
          class="chip-btn"
          title="edit this instance's REST URL, token, and MQTT broker"
          @click=${() => {
            this.haSubtab = 'connection';
          }}
        >
          connection
        </button>
      </div>
      ${this.haErr ? html`<p class="fbd-warn">${this.haErr}</p>` : nothing}
    `;
  }

  /** HA tab → Inputs: create HA-controlled inputs, catalog them or put
      them straight into FBD, and import already-existing HA entities. */
  protected haInputsPane(pou: Pou): TemplateResult {
    return html`
      <section class="plc-ha-pane">
        <h4>new input from Home Assistant</h4>
        <p class="plc-dim">
          Creates a new HA-controlled entity definition. The default <b>switch</b> appears in Home
          Assistant as a dashboard switch once the generated logic is deployed; button/event are
          momentary HA→PLC inputs. Inputs are read-only — nothing in the PLC writes back unless
          you opt into bidirectional control or wire the control pin yourself.
        </p>
        <div class="plc-ha-filter">
          <input
            class="fbd-in plc-ha-name"
            placeholder="input name — e.g. Kitchen switch"
            .value=${this.haInputName}
            @input=${(e: Event) => {
              this.haInputName = (e.target as HTMLInputElement).value;
            }}
          />
          <select
            title="HA-controlled input kind"
            @change=${(e: Event) => {
              this.haInputKind = Number((e.target as HTMLSelectElement).value);
            }}
          >
            ${HA_KINDS.filter((k) => [2, 3, 5, 4, 6].includes(k.kind)).map(
              (k) =>
                html`<option value=${k.kind} ?selected=${k.kind === this.haInputKind}>
                  ${k.label} — ${k.hint}
                </option>`,
            )}
          </select>
          <label class="plc-ha-check">
            <input
              type="checkbox"
              .checked=${this.haInputAddFbd}
              @change=${(e: Event) => {
                this.haInputAddFbd = (e.target as HTMLInputElement).checked;
              }}
            />
            add to FBD now
          </label>
          ${[2, 3, 5].includes(this.haInputKind)
            ? html`<label
                class="plc-ha-check"
                title="two-way mirror on one variable: the PLC reads the HA state AND may write the variable to command the entity — off means read-only"
              >
                <input
                  type="checkbox"
                  .checked=${this.haInputBidir}
                  @change=${(e: Event) => {
                    this.haInputBidir = (e.target as HTMLInputElement).checked;
                  }}
                />
                bidirectional
              </label>`
            : nothing}
          <button
            class="chip-btn"
            ?disabled=${!this.haInputName.trim()}
            title="create the input definition for this HA instance"
            @click=${() => this.createHaInput(pou)}
          >
            + create input
          </button>
        </div>
        <h5 class="plc-busseg-h">
          input catalog
          <span class="plc-dim">instance-scoped definitions available for FBD insertion</span>
        </h5>
        ${this.haCatalogTable('input', pou)}
        <h4>existing inputs from Home Assistant</h4>
        <p class="plc-dim">
          Scan this instance, tick entities, and import them as read-only PLC inputs through HA's
          <code>mqtt_statestream</code>. Existing entity ids are never re-published over MQTT.
        </p>
        ${this.haScanStrip()}
        ${
          this.haEntities
            ? this.haEntityTable(this.haFiltered(), pou)
            : html`<p class="plc-dim">scan to list entities from this Home Assistant instance.</p>`
        }
      </section>
    `;
  }

  /** HA tab → Outputs: the two PLC→HA output kinds plus exposure of
      existing POU variables. */
  protected haOutputsPane(pou: Pou): TemplateResult {
    const rows = this.haSignalRows(pou);
    return html`
      <section class="plc-ha-pane">
        <h4>new output to Home Assistant</h4>
        <p class="plc-dim">
          PLC outputs are published into HA as one of two read-only entity kinds:
          <b>sensor</b> for numeric values and <b>binary_sensor</b> for ON/OFF state.
        </p>
        <div class="plc-ha-filter">
          <input
            class="fbd-in plc-ha-name"
            placeholder="output name — e.g. Oven temperature"
            .value=${this.haOutputName}
            @input=${(e: Event) => {
              this.haOutputName = (e.target as HTMLInputElement).value;
            }}
          />
          <select
            title="PLC→HA output kind"
            @change=${(e: Event) => {
              this.haOutputKind = Number((e.target as HTMLSelectElement).value);
            }}
          >
            <option value="0" ?selected=${this.haOutputKind === 0}>sensor — numeric output</option>
            <option value="1" ?selected=${this.haOutputKind === 1}>
              binary_sensor — boolean output
            </option>
          </select>
          <input
            class="fbd-in plc-ha-small"
            placeholder="unit"
            title="optional HA unit, for example °C — validated by HA against device class"
            .value=${this.haSignalUnit}
            @input=${(e: Event) => {
              this.haSignalUnit = (e.target as HTMLInputElement).value;
            }}
          />
          <input
            class="fbd-in plc-ha-small"
            placeholder="device class"
            title="optional HA device class, for example temperature"
            .value=${this.haSignalDevCls}
            @input=${(e: Event) => {
              this.haSignalDevCls = (e.target as HTMLInputElement).value;
            }}
          />
          <label class="plc-ha-check">
            <input
              type="checkbox"
              .checked=${this.haOutputAddFbd}
              @change=${(e: Event) => {
                this.haOutputAddFbd = (e.target as HTMLInputElement).checked;
              }}
            />
            add to FBD now
          </label>
          <button
            class="chip-btn"
            ?disabled=${!this.haOutputName.trim()}
            title="create the output definition for this HA instance"
            @click=${() => this.createHaOutput(pou)}
          >
            + create output
          </button>
        </div>
        <h5 class="plc-busseg-h">
          output catalog
          <span class="plc-dim">instance-scoped definitions available for FBD insertion</span>
        </h5>
        ${this.haCatalogTable('output', pou)}
        <h4>existing PLC variables</h4>
        <p class="plc-dim">
          Expose variables already present in ${pou.name}. BOOL variables become binary_sensor;
          numeric variables become sensor.
        </p>
        ${
          rows.length
            ? html`<table class="plc-table plc-ha-table">
                <thead>
                  <tr>
                    <th>variable</th>
                    <th>type</th>
                    <th>HA output</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  ${rows.map((v) => {
                    const kind = v.type.toUpperCase() === 'BOOL' ? 1 : 0;
                    return html`<tr>
                      <td>${v.name}</td>
                      <td class="plc-dim">${v.type}</td>
                      <td>${kindLabel(kind)}</td>
                      <td>
                        <button
                          class="chip-btn"
                          title="expose ${v.name} as a new HA ${kindLabel(kind)}"
                          @click=${() => {
                            const b = signalBinding(v.name, v.type, kind);
                            this.addHaCatalogSignal('output', b, true, pou);
                          }}
                        >
                          + expose
                        </button>
                      </td>
                    </tr>`;
                  })}
                </tbody>
              </table>`
            : html`<p class="plc-dim">
                ${pou.name} has no variables yet — add an interface variable first.
              </p>`
        }
      </section>
    `;
  }

  protected haConnectionNotice(): TemplateResult | typeof nothing {
    const apiErr = this.haErr;
    const probe = this.haProbe;
    const apiProbe = this.haApiProbe;
    const probeErr = probe.state === 'fail' ? probe.detail : '';
    const apiProbeErr = apiProbe.state === 'fail' ? apiProbe.detail : '';
    const probeLabel =
      probe.state === 'fail' && probe.transport === 'wss'
        ? 'WSS probe failed'
        : probe.state === 'fail' && probe.transport === 'ws'
          ? 'WS probe failed'
          : 'MQTT probe failed';
    if (!apiErr && !probeErr && !apiProbeErr) return nothing;
    return html`
      <div class="plc-offbanner plc-ha-connwarn" role="alert">
        <span class="fbd-warn">connection needs attention</span>
        ${apiErr ? html`<span>API scan failed — ${apiErr}</span>` : nothing}
        ${apiProbeErr ? html`<span>API probe failed — ${apiProbeErr}</span>` : nothing}
        ${probeErr ? html`<span>${probeLabel} — ${probeErr}</span>` : nothing}
        <button
          class="chip-btn"
          title="open the connection settings and diagnostics"
          @click=${() => {
            this.haSubtab = 'connection';
          }}
        >
          open connection
        </button>
      </div>
    `;
  }

  /** HA tab → Connection: per-instance identity, REST credentials, and
      the MQTT/WebSocket endpoint copied into generated blocks. */
  protected haConnectionPane(): TemplateResult {
    const inst = this.activeHaInstance();
    if (!inst) return html`<p class="plc-dim">no instance selected</p>`;
    const apiProbe = this.haApiProbe;
    const apiUrlOk = /^https?:\/\//i.test(this.haUrl.trim());
    return html`
      <section class="plc-ha-pane">
        <h4>instance</h4>
        <div class="plc-ha-filter">
          <label class="plc-ha-field">
            name
            <input
              class="fbd-in"
              .value=${inst.name}
              @change=${(e: Event) => this.renameActiveHaInstance((e.target as HTMLInputElement).value)}
            />
          </label>
          <button
            class="chip-btn"
            title="remove this named Home Assistant instance"
            @click=${() => void this.removeActiveHaInstance()}
          >
            remove instance
          </button>
        </div>
        <h4>REST scan connection</h4>
        <p class="plc-dim">
          Enter the HA URL and a long-lived access token (HA
          <i>Profile → Security → Long-lived access tokens</i>). Tokens stay session-scoped and are
          not written to the project.
        </p>
        <div class="plc-ha-conn">
          <input
            class="fbd-in wide"
            title="Home Assistant URL (REST API, e.g. http://homeassistant.local:8123)"
            placeholder="http://homeassistant.local:8123"
            .value=${this.haUrl}
            @change=${(e: Event) => this.setHaUrl((e.target as HTMLInputElement).value)}
          />
          <input
            class="fbd-in wide"
            type="password"
            title="Long-lived access token (HA Profile → Security). Kept for this browser session only."
            placeholder="long-lived access token"
            .value=${this.haToken}
            @change=${(e: Event) => this.setHaToken((e.target as HTMLInputElement).value)}
          />
          <button
            class="chip-btn"
            ?disabled=${this.haScanning}
            title="fetch /api/states and normalize entities"
            @click=${() => void this.haScan()}
          >
            ${this.haScanning ? 'scanning…' : 'scan'}
          </button>
        </div>
        <div class="plc-ha-probe" role="status">
          <button
            class="chip-btn"
            ?disabled=${apiProbe.state === 'testing' || !apiUrlOk}
            title="GET /api/config — verifies the URL is reachable and the token is accepted"
            @click=${() => void this.runHaApiProbe()}
          >
            ${apiProbe.state === 'testing' ? 'testing…' : 'test API'}
          </button>
          ${
            apiProbe.state === 'testing'
              ? html`<span class="plc-dim">checking…</span>`
              : apiProbe.state === 'ok'
                ? html`<span class="plc-ok"
                    >API connected · ${apiProbe.detail} (${apiProbe.ms} ms)</span
                  >`
                : apiProbe.state === 'fail'
                  ? html`<span class="plc-ha-probefail" title=${apiProbe.detail}
                      >API failed — ${apiProbe.detail}</span
                    >`
                  : !apiUrlOk
                    ? html`<span class="plc-dim">enter an http(s):// URL to test</span>`
                    : html`<span class="plc-dim">not tested yet</span>`
          }
        </div>
        ${this.haErr ? html`<p class="fbd-warn">${this.haErr}</p>` : nothing}
        <details class="plc-ha-broker" open>
          <summary class="plc-dim">
            MQTT broker / device — ${this.haBroker.dev} @ ${mqttEndpointLabel(this.haBroker)}
          </summary>
          ${this.haBrokerCard()}
        </details>
      </section>
    `;
  }

  /** Configure → Home Assistant: named instances as top-level tabs and
      input/output/connection workflows as subtabs beneath the selected
      instance. */
  protected homeassistantSection(): TemplateResult {
    const pou = this.haTargetPou();
    if (!this.haInstances.length) {
      return html`
        <div class="tile-scroll">
          <h3>Home Assistant <span class="plc-dim">named instances · inputs · outputs</span></h3>
          <div class="plc-ha-card plc-ha-add">
            <div class="plc-buscard-h">
              <b>+ Home Assistant instance</b>
              <span class="plc-dim"
                >REST scan + MQTT/WebSocket link — multiple named HA installations are
                supported</span
              >
            </div>
            <div class="plc-ha-filter">
              <input
                class="fbd-in"
                placeholder="instance name — e.g. Home"
                .value=${this.haInstName}
                @input=${(e: Event) => {
                  this.haInstName = (e.target as HTMLInputElement).value;
                }}
              />
              <button
                class="chip-btn"
                title="add a named Home Assistant instance"
                @click=${() => this.addHaInstance()}
              >
                + add instance
              </button>
            </div>
          </div>
        </div>
      `;
    }
    const inst = this.activeHaInstance()!;
    return html`
      <div class="tile-scroll">
        <h3>
          Home Assistant
          <span class="plc-dim">named instances · inputs · outputs</span>
        </h3>
        <div class="plc-ha-insttabs" role="tablist" aria-label="Home Assistant instances">
          ${this.haInstances.map(
            (i) =>
              html`<button
                class="chip-btn plc-ha-insttab ${i.id === inst.id ? 'active' : ''}"
                role="tab"
                aria-selected=${i.id === inst.id ? 'true' : 'false'}
                title="open instance ${i.name} — ${i.url}"
                @click=${() => this.selectHaInstance(i.id)}
              >
                ${i.name}
              </button>`,
          )}
          <input
            class="fbd-in plc-ha-newinst"
            placeholder="+ instance name"
            .value=${this.haInstName}
            @input=${(e: Event) => {
              this.haInstName = (e.target as HTMLInputElement).value;
            }}
            @keydown=${(e: KeyboardEvent) => {
              if (e.key === 'Enter') this.addHaInstance();
            }}
          />
          <button
            class="chip-btn"
            title="add a named Home Assistant instance"
            @click=${() => this.addHaInstance()}
          >
            + add
          </button>
        </div>
        <div class="plc-ha-subtabs" role="tablist" aria-label="Home Assistant workflows">
          ${(
            [
              ['connection', 'connection'],
              ['inputs', 'inputs'],
              ['outputs', 'outputs'],
            ] as [HaSubtab, string][]
          ).map(
            ([id, label]) =>
              html`<button
                class="chip-btn plc-ha-subtab ${this.haSubtab === id ? 'active' : ''}"
                role="tab"
                aria-selected=${this.haSubtab === id ? 'true' : 'false'}
                title="open the ${label} workflow for ${inst.name}"
                @click=${() => {
                  this.haSubtab = id;
                }}
              >
                ${label}
              </button>`,
          )}
          <span class="spacer"></span>
          ${pou ? this.haTargetPicker(pou) : nothing}
        </div>
        ${this.haConnectionNotice()}
        ${
          this.haSubtab === 'connection'
            ? this.haConnectionPane()
            : !pou
              ? html`<p class="fbd-warn">
                  add a program with <b>+PRG</b> before inserting HA signals into FBD.
                </p>`
              : this.haSubtab === 'inputs'
                ? this.haInputsPane(pou)
                : this.haOutputsPane(pou)
        }
      </div>
    `;
  }

  /** Home Assistant section of the Devices document: REST discovery,
      entity import, and project-signal export. */
}
