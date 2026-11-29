/** composition layer: legacy Home Assistant sections, broker card, entity table and shared entity/device helpers. */
import { html, nothing, TemplateResult } from 'lit';
import { parseBusCatalog, type BusSlave } from '../deploymap';
import { type PaletteItem } from '../palette';
import {
  HA_BROKER_DEFAULT,
  HA_KINDS,
  importBinding,
  kindLabel,
  mqttEndpointLabel,
  parseMqttUrl,
  type HaBroker,
  type HaEntity,
} from '../ha';
import { Block, Pou, nextNodeId } from '../model';
import { fetchLibSrc, libStem } from '../catalog';
import { IdeHaRender } from './ha-render';

export abstract class IdeHaLegacy extends IdeHaRender {
  protected haSection(pou: Pou, asBus = false): TemplateResult {
    const ents = this.haEntities;
    const filtered = this.haFiltered();
    const rows = this.haSignalRows(pou);
    const sel = this.haSel;
    return html`
      <div class=${asBus ? 'plc-ha-card plc-ha' : 'plc-dev-sec plc-ha'}>
        <h5 class="plc-busseg-h">
          Home Assistant
          <span class="plc-dim"
            >${this.activeHaInstance()?.name ?? 'instance'} · discovery · signals · target
            ${pou.name}</span
          >
          <button
            class="chip-btn"
            title="open the dedicated Home Assistant configuration tab"
            @click=${() => this.gotoActivity('configure', 'homeassistant')}
          >
            configure
          </button>
          ${
            asBus
              ? html`<span class="plc-busstat"
                    >${this.haEntities ? `${this.haEntities.length} entities` : 'not scanned'}</span
                  >
                  <button
                    class="chip-btn"
                    title="remove this Home Assistant discovery bus"
                    @click=${() => this.removeHaBus()}
                  >
                    remove
                  </button>`
              : nothing
          }
        </h5>
        <p class="plc-dim plc-ha-help">
          <b>1.</b> Enter the HA URL and a long-lived access token (HA
          <i>Profile → Security → Long-lived access tokens</i>), then <b>scan</b>. <b>2.</b> Tick
          entities and press <b>import selected</b> to mirror their state into PLC variables — this
          is read-only and needs HA's <code>mqtt_statestream</code> integration. <b>3.</b> To create
          <i>new</i> HA entities from PLC variables, use the <b>PLC signals</b> table below (pick a
          kind, optionally name/unit/device class, then <b>+ expose</b>). The broker under
          <b>MQTT broker / device</b> is what the generated blocks connect to.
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
            title="Long-lived access token (HA Profile → Security). Kept for this tab only."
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
        ${this.haErr ? html`<p class="fbd-warn">${this.haErr}</p>` : nothing}
        <details
          class="plc-ha-broker"
          ?open=${this.haBroker.host === HA_BROKER_DEFAULT.host && !this.haBroker.user}
        >
          <summary class="plc-dim">
            MQTT broker / device — ${this.haBroker.dev} @
            ${mqttEndpointLabel(this.haBroker)}${
              this.haBroker.user ? '' : ' — click to configure URL / credentials / TLS'
            }
          </summary>
          ${this.haBrokerCard()}
        </details>
        ${
          ents
            ? this.haEntityTable(filtered, pou)
            : html`<p class="plc-dim">
                scan to list Home Assistant entities. Importing mirrors an existing entity's state
                into a PLC variable (HA <code>mqtt_statestream</code>); the PLC-signals table below
                creates new HA entities via MQTT discovery.
              </p>`
        }
        <h5 class="plc-busseg-h">
          PLC signals
          <span class="plc-dim">expose ${pou.name} variables as new HA entities</span>
        </h5>
        <div class="plc-ha-filter">
          <select
            title="HA entity kind — defaults from the variable type"
            @change=${(e: Event) => {
              this.haSignalKind = Number((e.target as HTMLSelectElement).value);
            }}
          >
            <option value="-1" ?selected=${this.haSignalKind === -1}>
              auto — infer from the variable type
            </option>
            ${HA_KINDS.map(
              (k) =>
                html`<option value=${k.kind} ?selected=${k.kind === this.haSignalKind}>
                  ${k.label} — ${k.hint}
                </option>`,
            )}
          </select>
          <input
            class="fbd-in"
            placeholder="name (optional)"
            .value=${this.haSignalName}
            @change=${(e: Event) => {
              this.haSignalName = (e.target as HTMLInputElement).value;
            }}
          />
          <input
            class="fbd-in"
            placeholder="unit"
            .value=${this.haSignalUnit}
            @change=${(e: Event) => {
              this.haSignalUnit = (e.target as HTMLInputElement).value;
            }}
          />
          <input
            class="fbd-in"
            placeholder="device class"
            .value=${this.haSignalDevCls}
            @change=${(e: Event) => {
              this.haSignalDevCls = (e.target as HTMLInputElement).value;
            }}
          />
          <button
            class="chip-btn"
            ?disabled=${this.haSigSel.size === 0}
            title="expose the selected variables (1 → FB_HaEntity, several → one FB_HaBridge)"
            @click=${() => this.exposeHaSelected(pou)}
          >
            expose selected${this.haSigSel.size ? ` (${this.haSigSel.size})` : ''}
          </button>
        </div>
        <div class="plc-ha-filter">
          <input
            class="fbd-in"
            placeholder="new signal name"
            .value=${this.haNewName}
            @change=${(e: Event) => {
              this.haNewName = (e.target as HTMLInputElement).value;
            }}
          />
          <select
            title="IEC type of the new POU variable"
            @change=${(e: Event) => {
              this.haNewType = (e.target as HTMLSelectElement).value;
            }}
          >
            ${['LREAL', 'REAL', 'BOOL', 'INT', 'DINT', 'STRING[63]'].map(
              (t) => html`<option value=${t} ?selected=${t === this.haNewType}>${t}</option>`,
            )}
          </select>
          <button
            class="chip-btn"
            ?disabled=${!this.haNewName.trim()}
            title="declare the variable in ${pou.name} and expose it immediately"
            @click=${() => this.createHaSignal(pou)}
          >
            + create &amp; expose
          </button>
        </div>
        ${
          rows.length
            ? html`<table class="plc-table plc-ha-table">
                <thead>
                  <tr>
                    <th></th>
                    <th>variable</th>
                    <th>type</th>
                    <th>suggested kind</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  ${rows.map((v) => {
                    const suggested = this.haAutoKind(v.type);
                    return html`<tr>
                      <td>
                        <input
                          type="checkbox"
                          .checked=${this.haSigSel.has(v.name)}
                          @change=${(e: Event) =>
                            this.toggleHaSigSel(v.name, (e.target as HTMLInputElement).checked)}
                        />
                      </td>
                      <td>${v.name}</td>
                      <td class="plc-dim">${v.type}</td>
                      <td class="plc-dim">${kindLabel(suggested)}</td>
                      <td>
                        <button
                          class="chip-btn"
                          title="expose ${v.name} as a new HA entity"
                          @click=${() => this.exposeHaVar(pou, v)}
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
      </div>
    `;
  }

  /** One labelled form field — the single field system for the whole
      broker card so labels/inputs align on the shared grid and never
      overlap. `ctl` is the input/select/checkbox itself. */
  protected haField(label: string, title: string, ctl: TemplateResult, cls = ''): TemplateResult {
    return html`<label class="plc-ha-field ${cls}" title=${title}>
      <span class="plc-ha-flabel">${label}</span>${ctl}
    </label>`;
  }

  protected haBrokerCard(): TemplateResult {
    const b = this.haBroker;
    const urlBad = b.url.trim() !== '' && !parseMqttUrl(b.url);
    /* effective TLS mirrors the runtime: transport ssl/wss always;
       auto honours useTls; explicit tcp/ws ignore it. */
    const tlsActive = b.transport === 2 || b.transport === 4 || (b.transport === 0 && b.useTls);
    const textIn = (
      key: keyof HaBroker,
      label: string,
      val: string,
      opts: { title?: string } = {},
    ) =>
      this.haField(
        label,
        opts.title ?? '',
        html`<input
          class="fbd-in"
          .value=${val}
          @change=${(e: Event) => this.setHaBroker({ [key]: (e.target as HTMLInputElement).value })}
        />`,
      );
    const probe = this.haProbe;
    return html`
      <div class="plc-ha-grid">
        ${this.haField(
          'mqtt url',
          'mqtt://, mqtts://, ws://, wss:// (http(s):// = MQTT over WebSocket); user:pass@ may be embedded — port and TLS are derived from the scheme',
          html`<input
            class="fbd-in plc-ha-urlin"
            placeholder="wss://user:pass@broker.example/mqtt"
            .value=${b.url}
            @change=${(e: Event) => this.setHaBrokerUrl((e.target as HTMLInputElement).value)}
          />`,
          'plc-ha-url',
        )}
        ${textIn('dev', 'device', b.dev, {
          title: 'MQTT client/device name published in discovery',
        })}
        ${textIn('host', 'host', b.host, {
          title: 'broker host — ws/wss may carry a /path suffix (e.g. broker.example/mqtt)',
        })}
        ${this.haField(
          'port',
          'broker port — defaults per scheme (1883/8883/80/443)',
          html`<input
            class="fbd-in"
            type="number"
            .value=${String(b.port)}
            @change=${(e: Event) =>
              this.setHaBroker({
                port: Number((e.target as HTMLInputElement).value) || this.haBroker.port,
              })}
          />`,
        )}
        ${textIn('user', 'user', b.user, {
          title: 'MQTT username — overrides user:pass@ embedded in the URL',
        })}
        ${this.haField(
          'password',
          'MQTT password — kept in the instance config, never sent anywhere but the broker probe',
          html`<input
            class="fbd-in"
            type="password"
            .value=${b.pass}
            @change=${(e: Event) =>
              this.setHaBroker({ pass: (e.target as HTMLInputElement).value })}
          />`,
        )}
        ${this.haField(
          'transport',
          'auto picks from useTls/port; ws/wss = MQTT over WebSocket',
          html`<select
            @change=${(e: Event) =>
              this.setHaBroker({ transport: Number((e.target as HTMLSelectElement).value) })}
          >
            <option value="0" ?selected=${b.transport === 0}>auto</option>
            <option value="1" ?selected=${b.transport === 1}>tcp</option>
            <option value="2" ?selected=${b.transport === 2}>ssl (TLS)</option>
            <option value="3" ?selected=${b.transport === 3}>ws</option>
            <option value="4" ?selected=${b.transport === 4}>wss (TLS)</option>
          </select>`,
        )}
        ${this.haField(
          'mqtt version',
          'protocol level used by the generated blocks',
          html`<select
            @change=${(e: Event) =>
              this.setHaBroker({ mqttVer: Number((e.target as HTMLSelectElement).value) })}
          >
            <option value="5" ?selected=${b.mqttVer === 5}>5</option>
            <option value="3" ?selected=${b.mqttVer === 3}>3.1.1</option>
          </select>`,
        )}
        ${this.haField(
          'TLS',
          'use TLS for auto/tcp transports (ssl/wss transports are always TLS)',
          html`<span class="plc-ha-checkrow"
            ><input
              type="checkbox"
              .checked=${b.useTls}
              @change=${(e: Event) =>
                this.setHaBroker({ useTls: (e.target as HTMLInputElement).checked })}
            />
            enabled</span
          >`,
        )}
        ${this.haField(
          'insecure TLS',
          'skip broker certificate verification — test/self-signed brokers only',
          html`<span class="plc-ha-checkrow"
            ><input
              type="checkbox"
              ?disabled=${!tlsActive}
              .checked=${b.insecure}
              @change=${(e: Event) =>
                this.setHaBroker({ insecure: (e.target as HTMLInputElement).checked })}
            />
            skip verify</span
          >`,
        )}
        ${this.haField(
          'ca file',
          'CA certificate path on the PLC runtime host — empty uses the system trust store',
          html`<input
            class="fbd-in"
            ?disabled=${!tlsActive}
            placeholder="(system trust store)"
            .value=${b.ca}
            @change=${(e: Event) => this.setHaBroker({ ca: (e.target as HTMLInputElement).value })}
          />`,
        )}
        ${this.haField(
          'cert file',
          'client certificate path — only for brokers requiring mutual TLS',
          html`<input
            class="fbd-in"
            ?disabled=${!tlsActive}
            placeholder="(mutual TLS)"
            .value=${b.cert}
            @change=${(e: Event) => this.setHaBroker({ cert: (e.target as HTMLInputElement).value })}
          />`,
        )}
        ${this.haField(
          'key file',
          'client key path — pairs with the cert file',
          html`<input
            class="fbd-in"
            ?disabled=${!tlsActive}
            .value=${b.key}
            @change=${(e: Event) => this.setHaBroker({ key: (e.target as HTMLInputElement).value })}
          />`,
        )}
        ${this.haField(
          'cycle s',
          'service scan time in seconds',
          html`<input
            class="fbd-in"
            type="number"
            step="0.01"
            .value=${String(b.cycle)}
            @change=${(e: Event) =>
              this.setHaBroker({ cycle: Number((e.target as HTMLInputElement).value) || 0.1 })}
          />`,
        )}
        ${this.haField(
          'link',
          'runtime transport — mqtt = broker blocks; api/auto add the HA REST path',
          html`<select
            @change=${(e: Event) =>
              this.setHaBroker({ link: (e.target as HTMLSelectElement).value as HaBroker['link'] })}
          >
            <option value="mqtt" ?selected=${b.link === 'mqtt'}>mqtt</option>
            <option value="auto" ?selected=${b.link === 'auto'}>auto (mqtt+api)</option>
            <option value="api" ?selected=${b.link === 'api'}>api (REST)</option>
          </select>`,
        )}
      </div>
      <div class="plc-ha-probe" role="status">
        <button
          class="chip-btn"
          ?disabled=${probe.state === 'testing' || urlBad}
          title="open a real MQTT connection and check the CONNACK — verifies reachability and credentials"
          @click=${() => void this.runHaProbe()}
        >
          ${probe.state === 'testing' ? 'testing…' : 'test connection'}
        </button>
        ${
          probe.state === 'testing'
            ? html`<span class="plc-dim">connecting…</span>`
            : probe.state === 'ok'
              ? html`<span class="plc-ok"
                  >connected · ${probe.transport} · ${probe.detail} (${probe.ms} ms)</span
                >`
              : probe.state === 'fail'
                ? html`<span class="plc-ha-probefail" title=${probe.detail}
                    >failed — ${probe.detail}</span
                  >`
                : urlBad
                  ? html`<span class="plc-ha-probefail">unsupported MQTT URL</span>`
                  : html`<span class="plc-dim">not tested yet</span>`
        }
      </div>
      ${
        urlBad
          ? html`<p class="fbd-warn">
              unsupported MQTT URL — use mqtt://, mqtts://, ws://, wss://, or
              http(s)://host[:port][/path]
            </p>`
          : html`<p class="plc-dim">
              mqtt/mqtts use plain or TLS MQTT; ws/wss and http/https use MQTT over WebSocket. A URL
              path such as <code>/mqtt</code> is preserved for the WebSocket upgrade. The probe
              verifies the full CONNECT → CONNACK exchange, including credentials.
            </p>`
      }
      ${
        b.link !== 'mqtt'
          ? html`<p class="plc-dim">
              ${
                b.link === 'auto'
                  ? 'auto: MQTT first, REST fallback — entity creation stays MQTT discovery.'
                  : 'api: REST only (http://) — needs the URL + long-lived token above; entity creation is unavailable.'
              }
            </p>`
          : ''
      }
    `;
  }

  protected haEntityTable(ents: HaEntity[], pou: Pou): TemplateResult {
    if (!ents.length) {
      return html`<p class="plc-dim">
        no entities match — ${this.haEntities?.length ?? 0} discovered
      </p>`;
    }
    const sel = this.haSel;
    return html`
      <div class="plc-ha-filter">
        <input
          class="fbd-in"
          placeholder="filter entities…"
          .value=${this.haFilter}
          @input=${(e: Event) => {
            this.haFilter = (e.target as HTMLInputElement).value;
          }}
        />
        <select
          @change=${(e: Event) => {
            this.haDomain = (e.target as HTMLSelectElement).value;
          }}
        >
          <option value="">all domains</option>
          ${['sensor', 'binary_sensor', 'switch', 'light', 'number', 'text', 'button', 'event'].map(
            (d) => html`<option value=${d} ?selected=${d === this.haDomain}>${d}</option>`,
          )}
        </select>
        <button
          class="chip-btn"
          ?disabled=${sel.size === 0}
          title="mirror the selected entities into PLC variables (HA MQTT statestream)"
          @click=${() => {
            const all = this.haEntities ?? [];
            const bs = all.filter((e) => sel.has(e.entity_id)).map((e) => importBinding(e));
            this.addHaBindings(bs, pou);
            this.haSel = new Set();
          }}
        >
          import selected${sel.size ? ` (${sel.size})` : ''}
        </button>
      </div>
      <table class="plc-table plc-ha-table">
        <thead>
          <tr>
            <th></th>
            <th>entity</th>
            <th>state</th>
            <th>unit</th>
            <th>kind</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          ${ents.slice(0, 300).map(
            (e) =>
              html`<tr>
                <td>
                  <input
                    type="checkbox"
                    .checked=${sel.has(e.entity_id)}
                    @change=${(ev: Event) =>
                      this.toggleHaSel(e.entity_id, (ev.target as HTMLInputElement).checked)}
                  />
                </td>
                <td>${e.entity_id}<br /><span class="plc-dim">${e.name}</span></td>
                <td>${e.state}</td>
                <td>${e.unit ?? ''}</td>
                <td class="plc-dim">${kindLabel(7)}</td>
                <td>
                  <button
                    class="chip-btn"
                    title="mirror ${e.entity_id} into a PLC variable (requires HA mqtt_statestream)"
                    @click=${() => this.addHaBindings([importBinding(e)], pou)}
                  >
                    + import
                  </button>
                </td>
              </tr>`,
          )}
        </tbody>
      </table>
      ${
        ents.length > 300
          ? html`<p class="plc-dim">showing 300 of ${ents.length} — filter to narrow</p>`
          : nothing
      }
    `;
  }

  /** Place a catalog entity FB (FB_HaEntity, mqtt blocks, IO-Link, …)
      into the open FBD network + auto-attach its library source —
      the same flow the canvas palette uses. */
  protected addEntityBlock(i: PaletteItem, pou: Pou): void {
    const ni = this.deviceTargetNet(pou);
    const net = pou.networks[ni]!;
    const used = new Set(net.blocks.map((b) => b.instance ?? ''));
    let k = 1;
    while (used.has(`i${k}`)) k++;
    const blk: Block = {
      id: nextNodeId(pou),
      kind: i.kind === 'function' ? 'function' : 'fb',
      type_ref: i.type,
      instance: `i${k}`,
      pos: { x: 2 + (net.blocks.length % 5) * 20, y: 2 },
      params: {},
      exec_order: 0,
      negated: [],
      comment: '',
    };
    pou.networks[ni] = { ...net, blocks: [...net.blocks, blk] };
    this.commitPou(pou);
    if (i.lib && i.srcFile) void this.attachLibSrc(i.lib, i.srcFile);
    this.save();
    this.flash(`added ${i.type}`);
  }

  /** Fetch + attach a library source (need-libsrc flow, callable from
      panels outside the canvas). */
  protected attachLibSrc(lib: string, file: string): Promise<void> {
    const stem = libStem(file);
    const have = Object.keys(this.project.stSources).some(
      (k) => k.toUpperCase() === stem.toUpperCase(),
    );
    if (have) return Promise.resolve();
    return fetchLibSrc(this.ctl, lib, file).then((src) => {
      if (!src) {
        this.flash(`could not fetch ${file} from the backend — attach the .st source manually`);
        return;
      }
      this.project.stSources[stem] = src;
      this.save();
      this.requestUpdate();
      this.flash(`attached ${file}`);
    });
  }

  protected addAllBusDevices(slaves: BusSlave[], pou?: Pou, busPrefix = ''): void {
    let n = 0;
    for (const s of slaves) if (this.addBusDevice(s, true, pou, busPrefix)) n++;
    if (n) this.save();
    this.flash(n ? `added + wired ${n} terminal(s)` : 'nothing to add');
  }

  /** mapped ✓ → open the POU/network containing the claiming block. */
  protected jumpToDevice(ref: { pouId: string; net: number }): void {
    this.gotoActivity('program', 'explorer');
    this.selNet = ref.net;
    this.openTab(ref.pouId, 'fbd');
  }

  protected busCatalogTable(text: string): TemplateResult {
    const eps = parseBusCatalog(text);
    return html`
      <table class="plc-table">
        <thead>
          <tr>
            <th>dir</th>
            <th>endpoint</th>
            <th>bytes</th>
          </tr>
        </thead>
        <tbody>
          ${eps.map(
            (e) =>
              html`<tr>
                <td>${e.tx ? 'tx→%I' : 'rx→%Q'}</td>
                <td>${e.key}</td>
                <td>${e.size}</td>
              </tr>`,
          )}
        </tbody>
      </table>
    `;
  }
}
