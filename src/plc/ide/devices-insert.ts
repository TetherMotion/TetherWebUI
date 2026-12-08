/** composition layer: Devices document and insertion of fieldbus/entity blocks. */
import { html, nothing, TemplateResult } from 'lit';
import {
  busSegments,
  channelSummary,
  mkDiscoveredDevice,
  mkTerminalDevice,
  parseBusTopology,
  TERMINALS,
  type BusSlave,
  type DiscoveredDeviceSpec,
  type TerminalSpec,
} from '../deploymap';
import { ENTITY_LIB_RE } from '../palette';
import { Block, Network, Pou, nextNodeId } from '../model';
import { hex } from '../typedval';
import type { TetherPlcIde } from '../plc-ide';

export class DevicesInsertCtl {
  constructor(private host: TetherPlcIde) {}
  /* forward composition contracts — later layers implement these
     members; the abstract declarations keep cross-layer calls typed. */

  static ENTITY_LIBS = ENTITY_LIB_RE;

  /** The Devices document (workbench tab + rail entry): everything that
      can become a block — the live EtherCAT bus, service entities
      (HomeAssistant, MQTT, IO-Link, …) and the offline terminal
      catalog. Inserts land in the chosen target POU's FBD network. */
  devicesDoc(): TemplateResult {
    this.host.targetCtl.ensureBusData();
    const pou =
      this.host.project.fbd.pous.find((p) => p.id === this.host.devTargetPou) ?? this.busDeviceTarget();
    const entities = this.host.catGroups.filter((g) =>
      g.items.some((i) => i.lib && DevicesInsertCtl.ENTITY_LIBS.test(i.lib)),
    );
    if (!pou) {
      return html`<div class="plc-dev-doc tile-scroll">
        <h3>Devices</h3>
        <p class="plc-dim">
          no POU yet — add a program with <b>+PRG</b> in the Explorer first; device blocks live
          inside a program's FBD network.
        </p>
      </div>`;
    }
    return html`
      <div class="plc-dev-doc tile-scroll">
        <div class="plc-dev-head">
          <h3>Devices</h3>
          <span class="plc-dim">live bus · entities · terminals →</span>
          <select
            title="target POU — added blocks land in this program's FBD network"
            @change=${(e: Event) => {
              this.host.devTargetPou = (e.target as HTMLSelectElement).value;
              sessionStorage.setItem('plc.devTarget', this.host.devTargetPou);
            }}
          >
            ${this.host.project.fbd.pous.map(
              (p) => html`<option value=${p.id} ?selected=${p.id === pou.id}>${p.name}</option>`,
            )}
          </select>
          <button
            class="chip-btn"
            title="reload bus artifacts"
            @click=${() => void this.host.busMgmtCtl.refreshBus()}
          >
            refresh
          </button>
        </div>
        ${this.host.busMgmtCtl.busTopologyEntries().map((be) => {
          const slaves = be.topology ? parseBusTopology(be.topology) : [];
          if (!slaves.length) return nothing;
          const segs = busSegments(slaves);
          const qual = (k: string) => (be.prefix && k ? `${be.prefix}/${k}` : k);
          const unmapped = segs
            .flatMap((g) => g.terminals)
            .filter((t) => t.key && !this.host.busMgmtCtl.endpointClaim(qual(t.key)) && t.supported !== false);
          return html`<div class="plc-dev-sec">
            <h5 class="plc-busseg-h">
              EtherCAT bus ${be.name}
              <span class="plc-dim">${slaves.length} slave(s) · ${segs.length} segment(s)</span>
              ${
                unmapped.length > 1
                  ? html`<button
                      class="chip-btn"
                      title="wired blocks for every unmapped terminal"
                      @click=${() => this.host.haCtl.addAllBusDevices(unmapped, pou, be.prefix)}
                    >
                      + add ${unmapped.length}
                    </button>`
                  : nothing
              }
            </h5>
            ${segs.map(
              (seg) => html`
                ${
                  seg.coupler
                    ? html`<div class="plc-dim plc-dev-seg">
                        ◆ ${seg.coupler.part || 'EK1100'} — segment ${seg.idx}
                      </div>`
                    : nothing
                }
                ${seg.terminals.map((t) => this.busTermRow(t, pou, be.prefix))}
              `,
            )}
          </div>`;
        })}
        ${this.host.haBusAdded ? this.host.haCtl.haSection(pou) : this.host.haCtl.haBusAddRow()}
        ${
          entities.length
            ? html`<div class="plc-dev-sec">
                <h5 class="plc-busseg-h">
                  entities <span class="plc-dim">homeassistant · mqtt · fieldbus services</span>
                </h5>
                ${entities.map(
                  (g) => html`
                    <div class="plc-dim plc-dev-seg">${g.name}</div>
                    <div class="plc-dev-items">
                      ${g.items.map(
                        (i) =>
                          html`<button
                            class="chip-btn"
                            title=${i.hint}
                            @click=${() => this.host.haCtl.addEntityBlock(i, pou)}
                          >
                            + ${i.label}
                          </button>`,
                      )}
                    </div>
                  `,
                )}
              </div>`
            : nothing
        }
        <div class="plc-dev-sec">
          <h5 class="plc-busseg-h">
            terminal catalog <span class="plc-dim">offline design — no scan needed</span>
          </h5>
          <div class="plc-dev-items">
            ${TERMINALS.map(
              (t) =>
                html`<span class="plc-dev-term">
                  <button
                    class="chip-btn"
                    title="${t.label}${t.pdoKey ? ` — pdo ${t.pdoKey}.cN` : ' — file-transport channel'}"
                    @click=${() => {
                      if (this.addTerminalDevice(t, false, pou)) {
                        this.host.save();
                        this.host.flash(`added ${t.part} — ${pou.name}`);
                      }
                    }}
                  >
                    + ${t.part}
                  </button>
                  <button
                    class="chip-btn plc-dev-zap"
                    title="add ${t.part} wired — declared vars + wires per channel"
                    @click=${() => {
                      if (this.addTerminalDevice(t, true, pou)) {
                        this.host.save();
                        this.host.flash(`added ${t.part} wired`);
                      }
                    }}
                  >
                    ⚡
                  </button>
                </span>`,
            )}
          </div>
        </div>
      </div>
    `;
  }

  busTermRow(s: BusSlave, pou?: Pou, prefix = ''): TemplateResult {
    const qual = (k: string) => (prefix && k ? `${prefix}/${k}` : k);
    const ep = s.key ? qual(s.key) : '';
    const ref = ep ? this.host.busMgmtCtl.endpointClaim(ep) : undefined;
    const uns = s.supported === false;
    const hex = (v?: number) =>
      v !== undefined ? `0x${v.toString(16).toUpperCase().padStart(8, '0')}` : '?';
    return html`
      <div class="plc-busterm ${uns ? 'plc-busterm-uns' : ''}">
        <span class="plc-dim">${s.i}</span>
        <b>${s.part || 'unknown'}</b>
        <span>${channelSummary(s)}</span>
        ${s.name ? html`<span class="plc-dim" title=${s.name}>${s.name}</span>` : nothing}
        <span class="plc-dim">${ep}</span>
        ${s.tx ? html`<span class="plc-dim" title="tx PDO bytes → %I">tx${s.tx}</span>` : nothing}
        ${s.rx ? html`<span class="plc-dim" title="rx PDO bytes → %Q">rx${s.rx}</span>` : nothing}
        ${
          uns
            ? html`<span
                class="plc-warn"
                title="on the bus but not in Tether's fleet catalog — add the part to BeckhoffFleet.hpp fleetModuleCatalog"
                >unsupported ${hex(s.vendor)}/${hex(s.product)}</span
              >`
            : ref
              ? html`<button
                  class="chip-btn plc-busterm-ok"
                  title="endpoint claimed by a device block in ${ref.pouName} — click to open"
                  @click=${() => this.host.haCtl.jumpToDevice(ref)}
                >
                  mapped ✓
                </button>`
              : s.key
                ? html`<button
                      class="chip-btn"
                      title="create a device block: ${channelSummary(s)} pins, auto %I/%Q base, endpoint ${ep}"
                      @click=${() => {
                        if (this.addBusDevice(s, false, pou, prefix)) {
                          this.host.save();
                          this.host.flash(`added ${s.part} as device — ${ep}`);
                        }
                      }}
                    >
                      + device
                    </button>
                    <button
                      class="chip-btn"
                      title="autoconnect: device block + a declared POU var per channel, wired to the pin — usable from ST/FBD by name"
                      @click=${() => {
                        if (this.addBusDevice(s, true, pou, prefix)) {
                          this.host.save();
                          this.host.flash(
                            `added ${s.part} wired — ${(s.di ?? 0) + (s.do ?? 0) + (s.ai ?? 0) + (s.ao ?? 0)} channel(s) linked`,
                          );
                        }
                      }}
                    >
                      ⚡ wire
                    </button>`
                : nothing
        }
      </div>
    `;
  }

  /** Target POU for discovery-add: the open editor's POU, else the
      first program, else the first POU. */
  busDeviceTarget(): Pou | undefined {
    return (
      this.host.project.fbd.pous.find((p) => p.id === this.host.selPou) ??
      this.host.project.fbd.pous.find((p) => p.kind === 'program') ??
      this.host.project.fbd.pous[0]
    );
  }

  /** Network a device/entity insert lands in: the selected network
      when it's the open FBD one, else the first FBD network (created
      if the POU has none). */
  deviceTargetNet(pou: Pou): number {
    if (pou.id === this.host.selPou && pou.networks[this.host.selNet]?.kind === 'fbd') return this.host.selNet;
    let ni = pou.networks.findIndex((n) => n.kind === 'fbd');
    if (ni < 0) {
      pou.networks.push({
        id: `net${pou.networks.length + 1}`,
        kind: 'fbd',
        label: 'devices',
        comments: [],
        assocs: [],
        labels: [],
        jumps: [],
        returns: [],
        blocks: [],
        wires: [],
      });
      ni = pou.networks.length - 1;
    }
    return ni;
  }

  /** Swap a pou object so canvas's .pou dirty-check re-renders. */
  commitPou(pou: Pou): void {
    const pi = this.host.project.fbd.pous.findIndex((p) => p === pou);
    if (pi >= 0) this.host.project.fbd.pous[pi] = { ...pou, networks: [...pou.networks] };
  }

  deviceInsertBaseY(net: Network): number {
    const rows = (b: Block): number => {
      if (b.kind === 'variable') return 4;
      if (b.kind === 'device' || b.kind === 'st')
        return (Math.max(2, (b.pins?.length ?? 0) + 1) * 12) / 7;
      return 8;
    };
    return net.blocks.reduce((y, b) => Math.max(y, b.pos.y + Math.ceil(rows(b)) + 2), 2);
  }

  /** Insert a device block for a discovered terminal or catalog
      template into `pou`'s target FBD network. With `wire`, every
      channel additionally gets a declared POU var + a variable block
      wired to the channel pin — the TwinCAT-style "link all"
      autoconnect. Copy-on-write on pou+network so the canvas
      re-renders. */
  insertDeviceSpec(spec: DiscoveredDeviceSpec, wire: boolean, pou?: Pou): boolean {
    const p = pou ?? this.busDeviceTarget();
    if (!p) {
      this.host.flash('add a POU first — discovered terminals become device blocks');
      return false;
    }
    /* One physical terminal = one device block. Without this guard a
       second ⚡ wire / + add click appends a duplicate block and a
       fresh set of `_2`, `_3`, … autoconnect variables. */
    if (spec.endpoint) {
      const ref = this.host.busMgmtCtl.endpointClaim(spec.endpoint);
      if (ref) {
        this.host.flash(`${spec.endpoint} already mapped in ${ref.pouName} — open it instead`);
        return false;
      }
    }
    const ni = this.deviceTargetNet(p);
    const net = p.networks[ni]!;
    let nextId = nextNodeId(p);
    const allocId = () => nextId++;
    const baseY = this.deviceInsertBaseY(net);
    const blk: Block = {
      id: allocId(),
      kind: 'device',
      type_ref: spec.type_ref,
      pos: { x: 20, y: baseY },
      params: spec.params ?? {},
      exec_order: 0,
      negated: [],
      comment: spec.comment,
      endpoint: spec.endpoint || undefined,
      pins: spec.pins,
    };
    const blocks: Block[] = [blk];
    const wires: typeof net.wires = [];

    /* autoconnect: one declared POU var + variable block per channel,
       wired to the device pin. var_output pins (bus→logic) write to
       'out' vars; var_input pins (logic→bus) read from 'in' vars.  */
    if (wire) {
      const declared = new Set(p.interface.map((v) => v.name.toUpperCase()));
      const stem = spec.endpoint ? spec.endpoint.replace(/[^A-Za-z0-9_]/g, '') : spec.type_ref;
      spec.pins.forEach((pin, pi) => {
        let name = `${stem}_${pin.name}`;
        let k = 2;
        while (declared.has(name.toUpperCase())) name = `${stem}_${pin.name}_${k++}`;
        declared.add(name.toUpperCase());
        p.interface.push({ name, kind: 'var', type: pin.type });
        const sink = pin.kind === 'var_output';
        const vb: Block = {
          id: allocId(),
          kind: 'variable',
          type_ref: '',
          role: sink ? 'out' : 'in',
          name,
          pos: sink ? { x: 42, y: baseY + pi * 4 } : { x: 2, y: baseY + pi * 4 },
          params: {},
          exec_order: 0,
          negated: [],
          comment: '',
        };
        blocks.push(vb);
        wires.push(
          sink
            ? {
                id: allocId(),
                src: { block: blk.id, port: pin.name },
                dsts: [{ block: vb.id, port: '' }],
              }
            : {
                id: allocId(),
                src: { block: vb.id, port: '' },
                dsts: [{ block: blk.id, port: pin.name }],
              },
        );
      });
    }

    p.networks[ni] = {
      ...net,
      blocks: [...net.blocks, ...blocks],
      wires: [...net.wires, ...wires],
    };
    this.commitPou(p);
    return true;
  }

  addBusDevice(s: BusSlave, wire = false, pou?: Pou, busPrefix = ''): boolean {
    const spec = mkDiscoveredDevice(this.host.project, s);
    if (!spec) return false;
    /* named buses qualify the endpoint: pdo=<bus>/<endpoint> resolves
       to <simdir>/<bus>/<endpoint>.tx|.rx on the pump side. */
    if (busPrefix && s.key) spec.endpoint = `${busPrefix}/${s.key}`;
    return this.insertDeviceSpec(spec, wire, pou);
  }

  addTerminalDevice(t: TerminalSpec, wire = false, pou?: Pou): boolean {
    /* Prefer the live bus terminal for this part: its endpoint is
       bus-qualified (`<bus>/<key>`) and its pins are bit-exact, so the
       project↔bus diff recognizes it. Only fall back to the offline
       suggestion when the part is not on any bus. */
    const live = this.host.busMgmtCtl.discoveredDeviceSpecs().filter(
      (s) => s.endpoint && s.type_ref.toUpperCase() === t.part.toUpperCase(),
    );
    const free = live.find((s) => !this.host.busMgmtCtl.endpointClaim(s.endpoint));
    if (free) return this.insertDeviceSpec(free, wire, pou);
    /* every live terminal of this part is claimed (or there is none) —
       fall back to the offline catalog so extra terminals stay
       designable without a second physical claim */
    const spec = mkTerminalDevice(this.host.project, t);
    if (!spec) return false;
    return this.insertDeviceSpec(spec, wire, pou);
  }

  // ---- Home Assistant discovery + signal onboarding ----------------
}
