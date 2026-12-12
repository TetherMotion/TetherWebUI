/** Home Assistant feature — controller for TetherPlcIde: instance
    management, broker/probe state, entity scan + onboarding, signal
    create/expose/insert, and the HA section/card renders. State lives
    on the host element. */

import { html, nothing, TemplateResult } from 'lit';
import {
  HA_BIDIR_KINDS,
  HA_BROKER_DEFAULT,
  HA_CONNECTION_KEYS,
  HA_KINDS,
  discoverHa,
  effectiveDirection,
  formatMqttUrl,
  haConnectionParams,
  haEntityParams,
  haTransportGroup,
  identFrom,
  importBinding,
  exportBinding,
  inFieldForKind,
  inputDirection,
  kindLabel,
  mqttEndpointLabel,
  objIdFromVar,
  outFieldForKind,
  parseMqttUrl,
  probeHaApi,
  probeMqttBroker,
  signalBinding,
  tyForKind,
  validHvacModes,
  type HaBinding,
  type HaBroker,
  type HaEntity,
  type HaInstanceConfig,
  type MqttProbeResult,
} from '../ha';
import { Block, IfaceVar, Network, Pou, Wire, nextNodeId } from '../model';
import { haTokenKey, saveHaInstances } from './ha-state';
import { ctlErrText } from '../ctl';
import type { HaSubtab } from './types';
import { parseBusCatalog, type BusSlave } from '../deploymap';
import { fetchLibSrc, libStem } from '../catalog';
import { type PaletteItem } from '../palette';
import type { TetherPlcIde } from '../plc-ide';

export class HaCtl {
  constructor(private host: TetherPlcIde) {}

  /* forward composition contracts — later layers implement these
     members; the abstract declarations keep cross-layer calls typed. */

  activeHaInstance(): HaInstanceConfig | undefined {
    return (
      this.host.haInstances.find((i) => i.id === this.host.haActiveId) ?? this.host.haInstances[0]
    );
  }

  /** Write the active working copy back into its named instance. */
  syncHaInstance(): void {
    const cur = this.host.haInstances.find((i) => i.id === this.host.haActiveId);
    if (!cur) return;
    const idx = this.host.haInstances.findIndex((i) => i.id === cur.id);
    const next = [...this.host.haInstances];
    next[idx] = {
      ...cur,
      url: this.host.haUrl,
      broker: { ...this.host.haBroker, haUrl: this.host.haUrl, haToken: '' },
    };
    this.host.haInstances = next;
    saveHaInstances(next);
    /* legacy scalar keys stay as a compatibility mirror for older
       devices-doc code and tests. */
    localStorage.setItem('plc.ha.url', this.host.haUrl);
    localStorage.setItem('plc.ha.broker', JSON.stringify({ ...this.host.haBroker, haToken: '' }));
    this.propagateHaInstance(cur.id);
  }

  /** Central connection profile: rewrite the connection params of
      every FB_HaEntity owned by this instance across all POUs, so a
      broker/credential change is edited once in the instance settings
      instead of per block.  Signal-specific pins (Kind/ObjId/Name/…)
      are never touched.  Blocks inserted before the hainst stamp
      existed are adopted when their host/port match exactly one
      instance — the common single-instance legacy project upgrades
      silently. */
  propagateHaInstance(id: string): void {
    const broker = this.haBrokerForInstance(id);
    const conn = haConnectionParams(broker);
    let touched = 0;
    let mutated = false;
    for (const pou of this.host.project.fbd.pous) {
      let pouMut = false;
      for (let ni = 0; ni < pou.networks.length; ni++) {
        const net = pou.networks[ni]!;
        let netMut = false;
        const blocks = net.blocks.map((b) => {
          if (b.type_ref !== 'FB_HaEntity') return b;
          let inst = b.hainst;
          if (!inst) {
            /* adoption of pre-stamp legacy blocks.  A single-instance
               project is unambiguous — every unstamped FB_HaEntity
               belongs to it, whatever the params say (the config may
               have been edited since insertion, so host/port matching
               is inherently unreliable).  Multi-instance projects fall
               back to an exact host+port match and stay unowned when
               ambiguous rather than guessed wrong. */
            if (this.host.haInstances.length === 1) {
              inst = this.host.haInstances[0]!.id;
            } else {
              const matches = this.host.haInstances.filter((i) => {
                const c = haConnectionParams(this.haBrokerForInstance(i.id));
                return c.Host === b.params.Host && c.Port === b.params.Port;
              });
              if (matches.length === 1) inst = matches[0]!.id;
              else return b;
            }
          }
          if (inst !== id) return b;
          const params = { ...b.params };
          /* delete TLS keys the new config no longer sets, then overlay */
          for (const k of HA_CONNECTION_KEYS) if (!(k in conn)) delete params[k];
          Object.assign(params, conn);
          if (JSON.stringify(params) === JSON.stringify(b.params) && b.hainst === inst) return b;
          touched++;
          netMut = true;
          return { ...b, params, hainst: inst };
        });
        if (netMut) {
          pou.networks[ni] = { ...net, blocks };
          pouMut = true;
        }
      }
      if (pouMut) {
        const pi = this.host.project.fbd.pous.indexOf(pou);
        this.host.project.fbd.pous[pi] = { ...pou, networks: [...pou.networks] };
        mutated = true;
      }
    }
    if (mutated) {
      this.host.save();
      this.host.flash(
        touched
          ? `Home Assistant: updated connection params on ${touched} block(s)`
          : 'Home Assistant: instance saved',
      );
    }
  }

  captureHaSnapshot(id = this.host.haActiveId): void {
    if (!id) return;
    this.host.haSnapshots.set(id, {
      token: this.host.haToken,
      entities: this.host.haEntities,
      scanning: this.host.haScanning,
      err: this.host.haErr,
      filter: this.host.haFilter,
      domain: this.host.haDomain,
      sel: new Set(this.host.haSel),
      sigSel: new Set(this.host.haSigSel),
    });
  }

  patchHaSnapshot(
    id: string,
    patch: Partial<{
      token: string;
      entities?: HaEntity[];
      scanning: boolean;
      err: string;
      filter: string;
      domain: string;
      sel: Set<string>;
      sigSel: Set<string>;
    }>,
  ): void {
    const old = this.host.haSnapshots.get(id) ?? {
      token: '',
      entities: undefined,
      scanning: false,
      err: '',
      filter: '',
      domain: '',
      sel: new Set<string>(),
      sigSel: new Set<string>(),
    };
    this.host.haSnapshots.set(id, { ...old, ...patch });
  }

  restoreHaSnapshot(id: string): void {
    const snap = this.host.haSnapshots.get(id);
    this.host.haToken = snap?.token ?? sessionStorage.getItem(haTokenKey(id)) ?? '';
    this.host.haEntities = snap?.entities;
    this.host.haScanning = snap?.scanning ?? false;
    this.host.haErr = snap?.err ?? '';
    this.host.haFilter = snap?.filter ?? '';
    this.host.haDomain = snap?.domain ?? '';
    this.host.haSel = new Set(snap?.sel ?? []);
    this.host.haSigSel = new Set(snap?.sigSel ?? []);
    if (this.host.haErr) this.host.haSubtab = 'connection';
  }

  selectHaInstance(id: string): void {
    if (!id || id === this.host.haActiveId) return;
    this.captureHaSnapshot();
    this.syncHaInstance();
    if (this.host.haProbeTimer !== undefined) {
      window.clearTimeout(this.host.haProbeTimer);
      this.host.haProbeTimer = undefined;
    }
    if (this.host.haApiProbeTimer !== undefined) {
      window.clearTimeout(this.host.haApiProbeTimer);
      this.host.haApiProbeTimer = undefined;
    }
    this.host.haProbeSeq++;
    this.host.haApiProbeSeq++;
    const inst = this.host.haInstances.find((i) => i.id === id);
    if (!inst) return;
    this.host.haActiveId = id;
    localStorage.setItem('plc.ha.active', id);
    this.host.haUrl = inst.url;
    this.host.haBroker = { ...inst.broker };
    this.restoreHaSnapshot(id);
    this.host.haProbe = { state: 'idle' };
    this.host.haApiProbe = { state: 'idle' };
    this.scheduleHaProbe();
    this.scheduleHaApiProbe();
    this.host.requestUpdate();
  }

  uniqueHaInstanceId(name: string): string {
    const base = (objIdFromVar(name) || 'home').replace(/_/g, '-');
    let id = base;
    let k = 2;
    while (this.host.haInstances.some((i) => i.id === id)) id = `${base}-${k++}`;
    return id;
  }

  addHaInstance(): void {
    const name =
      this.host.haInstName.trim() || `Home Assistant ${this.host.haInstances.length + 1}`;
    const inst: HaInstanceConfig = {
      id: this.uniqueHaInstanceId(name),
      name,
      url: HA_BROKER_DEFAULT.haUrl,
      broker: { ...HA_BROKER_DEFAULT },
    };
    this.captureHaSnapshot();
    this.syncHaInstance();
    this.host.haInstances = [...this.host.haInstances, inst];
    saveHaInstances(this.host.haInstances);
    this.host.haBusAdded = true;
    localStorage.setItem('plc.ha.bus', '1');
    this.host.haInstName = '';
    const prior = this.host.haActiveId;
    this.host.haActiveId = '';
    this.selectHaInstance(inst.id);
    if (!prior) this.restoreHaSnapshot(inst.id);
    this.host.flash(`added Home Assistant instance ${name}`);
  }

  async removeActiveHaInstance(): Promise<void> {
    const inst = this.activeHaInstance();
    if (!inst) return;
    if (
      !(await this.host.confirmModal(
        `Remove Home Assistant instance "${inst.name}"?`,
        'Already-generated FBD blocks keep their copied connection parameters. The instance configuration, scan state, and session token are removed.',
        'remove instance',
      ))
    )
      return;
    if (this.host.haProbeTimer !== undefined) {
      window.clearTimeout(this.host.haProbeTimer);
      this.host.haProbeTimer = undefined;
    }
    if (this.host.haApiProbeTimer !== undefined) {
      window.clearTimeout(this.host.haApiProbeTimer);
      this.host.haApiProbeTimer = undefined;
    }
    this.host.haProbeSeq++;
    this.host.haApiProbeSeq++;
    this.host.haInstances = this.host.haInstances.filter((i) => i.id !== inst.id);
    saveHaInstances(this.host.haInstances);
    this.host.haSnapshots.delete(inst.id);
    sessionStorage.removeItem(haTokenKey(inst.id));
    this.host.haActiveId = this.host.haInstances[0]?.id ?? '';
    localStorage.setItem('plc.ha.active', this.host.haActiveId);
    const next = this.activeHaInstance();
    if (next) {
      this.host.haUrl = next.url;
      this.host.haBroker = { ...next.broker };
      this.restoreHaSnapshot(next.id);
      this.host.haProbe = { state: 'idle' };
      this.host.haApiProbe = { state: 'idle' };
      this.scheduleHaProbe();
      this.scheduleHaApiProbe();
    } else {
      this.host.haUrl = HA_BROKER_DEFAULT.haUrl;
      this.host.haBroker = { ...HA_BROKER_DEFAULT };
      this.host.haToken = '';
      this.host.haEntities = undefined;
      this.host.haErr = '';
      this.host.haSel = new Set();
      this.host.haSigSel = new Set();
      this.host.haProbe = { state: 'idle' };
      this.host.haApiProbe = { state: 'idle' };
    }
    this.host.haBusAdded = this.host.haInstances.length > 0;
    localStorage.setItem('plc.ha.bus', this.host.haBusAdded ? '1' : '0');
    this.host.requestUpdate();
  }

  renameActiveHaInstance(name: string): void {
    const inst = this.activeHaInstance();
    const n = name.trim();
    if (!inst || !n) return;
    const idx = this.host.haInstances.findIndex((i) => i.id === inst.id);
    const next = [...this.host.haInstances];
    next[idx] = { ...inst, name: n };
    this.host.haInstances = next;
    saveHaInstances(next);
  }

  setHaUrl(v: string): void {
    this.host.haUrl = v.trim();
    this.syncHaInstance();
    this.scheduleHaApiProbe();
  }

  setHaToken(v: string): void {
    this.host.haToken = v.trim();
    if (this.host.haActiveId)
      sessionStorage.setItem(haTokenKey(this.host.haActiveId), this.host.haToken);
    this.scheduleHaApiProbe();
  }

  setHaBroker(patch: Partial<HaBroker>): void {
    const next = { ...this.host.haBroker, ...patch };
    if (
      !Object.prototype.hasOwnProperty.call(patch, 'url') &&
      ('host' in patch || 'port' in patch || 'transport' in patch || 'useTls' in patch)
    ) {
      next.url = formatMqttUrl(next);
    }
    this.host.haBroker = next;
    this.syncHaInstance();
    this.scheduleHaProbe();
  }

  setHaBrokerUrl(raw: string): void {
    const url = raw.trim();
    const parts = parseMqttUrl(url);
    const patch: Partial<HaBroker> = { url };
    if (parts) {
      patch.host = parts.host;
      patch.port = parts.port;
      patch.transport = parts.transport;
      patch.useTls = parts.useTls;
      if (parts.hasAuth) {
        patch.user = parts.user;
        patch.pass = parts.pass;
      }
    }
    this.setHaBroker(patch);
  }

  /* ---- live MQTT broker probe (mqtt_probe meta-op) ----------------- */

  /** Debounced auto-probe: any committed broker edit re-checks the
      connection shortly after, so the status line is live feedback
      rather than a manual step. */
  scheduleHaProbe(): void {
    if (this.host.haProbeTimer !== undefined) window.clearTimeout(this.host.haProbeTimer);
    const url = this.host.haBroker.url.trim();
    if (!url || !parseMqttUrl(url)) {
      this.host.haProbe = { state: 'idle' };
      return;
    }
    this.host.haProbeTimer = window.setTimeout(() => void this.runHaProbe(), 700);
  }

  async runHaProbe(): Promise<void> {
    const seq = ++this.host.haProbeSeq;
    const broker = { ...this.host.haBroker };
    if (!broker.url.trim() || !parseMqttUrl(broker.url)) {
      this.host.haProbe = { state: 'idle' };
      return;
    }
    this.host.haProbe = { state: 'testing' };
    try {
      const r: MqttProbeResult = await probeMqttBroker(this.host.ctl, broker);
      if (seq !== this.host.haProbeSeq) return; // a newer probe superseded this one
      if (r.connected) {
        this.host.haProbe = {
          state: 'ok',
          detail: r.detail,
          transport: `${r.transport}${r.tls ? ' + TLS' : ''} · mqtt v${r.mqttVersion}`,
          ms: r.elapsedMs,
        };
      } else {
        this.host.haProbe = { state: 'fail', detail: r.detail, transport: r.transport };
        this.host.haSubtab = 'connection';
      }
    } catch (e) {
      if (seq !== this.host.haProbeSeq) return;
      this.host.haProbe = {
        state: 'fail',
        detail: ctlErrText(e),
      };
      this.host.haSubtab = 'connection';
    }
  }

  /* ---- live REST API probe (ha_probe meta-op) ---------------------- */

  /** Same debounced auto-probe as the broker check, for the REST
      scan connection — fires on URL/token edits. */
  scheduleHaApiProbe(): void {
    if (this.host.haApiProbeTimer !== undefined) window.clearTimeout(this.host.haApiProbeTimer);
    const url = this.host.haUrl.trim();
    if (!/^https?:\/\//i.test(url)) {
      this.host.haApiProbe = { state: 'idle' };
      return;
    }
    this.host.haApiProbeTimer = window.setTimeout(() => void this.runHaApiProbe(), 700);
  }

  async runHaApiProbe(): Promise<void> {
    const seq = ++this.host.haApiProbeSeq;
    const url = this.host.haUrl.trim();
    const token = this.host.haToken;
    if (!/^https?:\/\//i.test(url)) {
      this.host.haApiProbe = { state: 'idle' };
      return;
    }
    this.host.haApiProbe = { state: 'testing' };
    try {
      const r = await probeHaApi(this.host.ctl, url, token);
      if (seq !== this.host.haApiProbeSeq) return; // a newer probe superseded this one
      this.host.haApiProbe = r.connected
        ? { state: 'ok', detail: r.detail, ms: r.elapsedMs }
        : { state: 'fail', detail: r.detail };
    } catch (e) {
      if (seq !== this.host.haApiProbeSeq) return;
      this.host.haApiProbe = {
        state: 'fail',
        detail: ctlErrText(e),
      };
    }
  }

  /** Devices-document entry point: instances are configured in the HA
      tab, but this keeps the old one-click onboarding path. */
  addHaBus(): void {
    if (!this.host.haInstances.length) {
      this.host.haInstName = 'Home Assistant';
      this.addHaInstance();
    }
    this.host.alarmsEventsCtl.gotoActivity('configure', 'homeassistant');
  }

  removeHaBus(): void {
    void this.removeActiveHaInstance();
  }

  /** "+ Home Assistant bus" card — the add row for the discovery bus. */
  haBusAddRow(): TemplateResult {
    return html`
      <div class="plc-ha-card plc-ha-add">
        <div class="plc-buscard-h">
          <b>+ Home Assistant instance</b>
          <span class="plc-dim">
            open the Home Assistant tab — discover entities and add them as PLC signals
          </span>
        </div>
        <div class="plc-ops">
          <button
            class="chip-btn"
            title="add/configure a Home Assistant instance"
            @click=${() => this.addHaBus()}
          >
            + add HA instance
          </button>
          <span class="plc-dim">
            needs an HA URL + long-lived access token; import uses HA
            <code>mqtt_statestream</code>
          </span>
        </div>
      </div>
    `;
  }

  async haScan(): Promise<void> {
    const id = this.host.haActiveId;
    this.host.haScanning = true;
    this.host.haErr = '';
    if (id) this.patchHaSnapshot(id, { scanning: true, err: '' });
    try {
      const ents = await discoverHa(this.host.ctl, this.host.haUrl, this.host.haToken);
      if (id && id !== this.host.haActiveId) {
        this.patchHaSnapshot(id, { entities: ents, scanning: false, err: '', sel: new Set() });
      } else {
        this.host.haEntities = ents;
        this.host.haSel = new Set();
      }
      this.host.flash(`Home Assistant: ${ents.length} entities`);
    } catch (e) {
      const err = ctlErrText(e);
      if (id && id !== this.host.haActiveId) {
        this.patchHaSnapshot(id, { entities: undefined, scanning: false, err });
      } else {
        this.host.haEntities = undefined;
        this.host.haErr = err;
        this.host.haSubtab = 'connection';
      }
    } finally {
      if (!id || id === this.host.haActiveId) this.host.haScanning = false;
    }
  }

  haFiltered(): HaEntity[] {
    const q = this.host.haFilter.trim().toLowerCase();
    return (this.host.haEntities ?? []).filter(
      (e) =>
        (!this.host.haDomain || e.domain === this.host.haDomain) &&
        (!q || e.entity_id.toLowerCase().includes(q) || e.name.toLowerCase().includes(q)),
    );
  }

  toggleHaSel(id: string, on: boolean): void {
    const s = new Set(this.host.haSel);
    if (on) s.add(id);
    else s.delete(id);
    this.host.haSel = s;
  }

  toggleHaSigSel(key: string, on: boolean): void {
    const s = new Set(this.host.haSigSel);
    if (on) s.add(key);
    else s.delete(key);
    this.host.haSigSel = s;
  }

  /** PLC variables that can be exposed as new HA entities — the target
      POU's own interface (so the generated variable block resolves). */
  haSignalRows(pou: Pou): IfaceVar[] {
    return pou.interface.filter(
      (v) => v.kind === 'var' || v.kind === 'var_output' || v.kind === 'var_in_out',
    );
  }

  /** Auto-choose: one signal → FB_HaEntity; several → one FB_HaBridge
      group (single MQTT connection). */
  addHaBindings(
    bindings: HaBinding[],
    pou?: Pou,
    broker?: HaBroker,
    pos?: { x: number; y: number },
    haInst?: string,
    wireVars = false,
  ): void {
    if (!bindings.length) return;
    if (bindings.length === 1)
      this.addHaEntityBlock(bindings[0]!, pou, broker, pos, haInst, wireVars);
    else this.addHaGroupBlock(bindings, pou, broker, wireVars);
  }

  /** Ensure a POU variable exists (case-insensitive) and return its name. */
  ensurePouVar(pou: Pou, name: string, ty: string): string {
    const want = name || 'HaSignal';
    const have = pou.interface.find((v) => v.name.toUpperCase() === want.toUpperCase());
    if (have && have.type.toUpperCase() === ty.toUpperCase()) return have.name;
    let n = want;
    let k = 2;
    while (pou.interface.some((v) => v.name.toUpperCase() === n.toUpperCase()))
      n = `${want}_${k++}`;
    pou.interface.push({ name: n, kind: 'var', type: ty });
    return n;
  }

  uniqueHaInstance(net: Network, base: string): string {
    const used = new Set(net.blocks.map((b) => (b.instance ?? '').toUpperCase()));
    let k = 1;
    while (used.has(`${base}${k}`.toUpperCase())) k++;
    return `${base}${k}`;
  }

  /** Insert one FB_HaEntity for a binding. Bare by default: just the
      block, its primary pin(s) visible via pins_show — the user wires
      what they actually want. wireVars (the expose-existing-variable
      flow) additionally creates the variable blocks and wires. */
  addHaEntityBlock(
    b: HaBinding,
    pou?: Pou,
    brokerOverride?: HaBroker,
    pos?: { x: number; y: number },
    haInst?: string,
    wireVars = false,
  ): boolean {
    const p = pou ?? this.host.devicesInsertCtl.busDeviceTarget();
    if (!p) {
      this.host.flash('add a POU first — HA signals become blocks in a program');
      return false;
    }
    const ni = this.host.devicesInsertCtl.deviceTargetNet(p);
    const net = p.networks[ni]!;
    let nextId = nextNodeId(p);
    const allocId = () => nextId++;
    const baseY = pos?.y ?? this.host.devicesInsertCtl.deviceInsertBaseY(net);
    const baseX = pos?.x ?? 30;
    const inField = inFieldForKind(b.kind);
    const outField =
      b.kind === 4 ? 'Event' : b.kind === 6 ? 'RxTxt' : outFieldForKind(b.kind, b.ty, true);
    /* the pin(s) a freshly inserted block presents: an input shows its
       state output, an output its desired-value input, a bidirectional
       signal both — exactly the "block with output only" shape for a
       plain input, and the first wire always has a visible target.
       Composite kinds surface their aspect pins as well — a light is
       brightness AND on/off, a thermostat target+current+mode — the
       user wires whichever aspects the logic owns. */
    const shown: string[] = [];
    const inPins =
      b.kind === 9 ? ['Value', 'BVal'] : b.kind === 11 ? ['Value2', 'Value', 'Txt'] : [inField];
    const outPins =
      b.kind === 9 ? ['OutValue', 'OutBVal'] : b.kind === 11 ? ['OutValue2', 'OutTxt'] : [outField];
    if (b.direction === 'plc_to_ha' || b.direction === 'both') shown.push(...inPins);
    if (b.direction === 'ha_to_plc' || b.direction === 'both') shown.push(...outPins);
    const binding: HaBinding = wireVars ? { ...b, var: this.ensurePouVar(p, b.var, b.ty) } : b;
    const blk: Block = {
      id: allocId(),
      kind: 'fb',
      type_ref: 'FB_HaEntity',
      instance: this.uniqueHaInstance(net, 'ha'),
      pos: { x: baseX, y: baseY },
      params: haEntityParams(binding, brokerOverride ?? this.host.haBroker),
      exec_order: 0,
      negated: [],
      comment: `Home Assistant ${kindLabel(binding.kind)} — ${binding.name}`,
      /* instance association: lets propagateHaInstance rewrite the
         connection params of every block owned by an instance when its
         central configuration changes — the user edits the instance
         once, never twenty blocks. */
      hainst: haInst ?? this.host.haActiveId ?? undefined,
      pins_show: shown.length ? shown : undefined,
    };
    const blocks: Block[] = [blk];
    const wires: Wire[] = [];
    const addVar = (role: 'in' | 'out', port: string, x: number) => {
      const vb: Block = {
        id: allocId(),
        kind: 'variable',
        type_ref: '',
        role,
        name: binding.var,
        pos: { x, y: baseY + 4 },
        params: {},
        exec_order: 0,
        negated: [],
        comment: '',
      };
      blocks.push(vb);
      wires.push(
        role === 'out'
          ? {
              id: allocId(),
              src: { block: blk.id, port },
              dsts: [{ block: vb.id, port: '' }],
            }
          : {
              id: allocId(),
              src: { block: vb.id, port: '' },
              dsts: [{ block: blk.id, port }],
            },
      );
    };
    if (wireVars) {
      if (binding.direction === 'plc_to_ha' || binding.direction === 'both')
        addVar('in', inField, Math.max(0, baseX - 28));
      if (binding.direction === 'ha_to_plc' || binding.direction === 'both')
        addVar('out', outField, baseX + 26);
    }
    p.networks[ni] = {
      ...net,
      blocks: [...net.blocks, ...blocks],
      wires: [...net.wires, ...wires],
    };
    this.host.devicesInsertCtl.commitPou(p);
    void this.attachLibSrc('homeassistant', 'ha_entity.st');
    this.host.save();
    this.host.flash(
      wireVars
        ? `added HA ${kindLabel(binding.kind)} — ${binding.name} (${binding.var})`
        : `added HA ${kindLabel(binding.kind)} — ${binding.name} — wire ${shown.join('/')} where the signal belongs`,
    );
    return true;
  }

  /** Insert several bindings as one inline-ST block driving a single
      FB_HaBridge, with every signal exposed as a pin. */
  addHaGroupBlock(
    bindings: HaBinding[],
    pou?: Pou,
    brokerOverride?: HaBroker,
    wireVars = false,
  ): boolean {
    const p = pou ?? this.host.devicesInsertCtl.busDeviceTarget();
    if (!p) {
      this.host.flash('add a POU first — HA signals become blocks in a program');
      return false;
    }
    const ni = this.host.devicesInsertCtl.deviceTargetNet(p);
    const net = p.networks[ni]!;
    let nextId = nextNodeId(p);
    const allocId = () => nextId++;
    const baseY = this.host.devicesInsertCtl.deviceInsertBaseY(net);
    const bs = wireVars
      ? bindings.map((b) => {
          const out = { ...b, var: this.ensurePouVar(p, b.var, b.ty) };
          if (out.kind === 11 && out.var2)
            out.var2 = this.ensurePouVar(p, out.var2, out.ty2 || 'LREAL');
          return out;
        })
      : bindings;
    const broker: HaBroker = {
      ...(brokerOverride ?? this.host.haBroker),
      haUrl: brokerOverride?.haUrl || this.host.haUrl,
      haToken: brokerOverride?.haToken || this.host.haToken,
    };
    const g = haTransportGroup(bs, broker);
    const blk: Block = {
      id: allocId(),
      kind: 'st',
      type_ref: 'ST',
      pos: { x: 30, y: baseY },
      params: { CODE: g.code },
      exec_order: 0,
      negated: [],
      comment: `Home Assistant — ${bs.length} signals (${broker.link === 'mqtt' ? 'FB_HaBridge' : 'FB_HaSync ' + broker.link})`,
      pins: g.pins,
    };
    const blocks: Block[] = [blk];
    const wires: Wire[] = [];
    if (wireVars)
      g.signals.forEach((pin) => {
        const b = bs[pin.binding]!;
        // the climate current-temperature pin belongs to the secondary
        // variable; everything else wires the primary
        const pinVar = pin.name.endsWith('_CT') ? b.var2 || b.var : b.var;
        const vb: Block = {
          id: allocId(),
          kind: 'variable',
          type_ref: '',
          role: pin.kind === 'var_output' ? 'out' : 'in',
          name: pinVar,
          pos: { x: pin.kind === 'var_output' ? 56 : 2, y: baseY + pin.binding * 4 },
          params: {},
          exec_order: 0,
          negated: [],
          comment: '',
        };
        blocks.push(vb);
        wires.push(
          pin.kind === 'var_output'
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
    p.networks[ni] = {
      ...net,
      blocks: [...net.blocks, ...blocks],
      wires: [...net.wires, ...wires],
    };
    this.host.devicesInsertCtl.commitPou(p);
    void this.attachLibSrc('homeassistant', 'ha_bridge.st');
    this.host.save();
    this.host.flash(`added Home Assistant group — ${bs.length} signals`);
    return true;
  }

  haAutoKind(ty: string): number {
    return ty.toUpperCase() === 'BOOL' ? 1 : ty.toUpperCase().startsWith('STRING') ? 5 : 0;
  }

  exposeHaVar(pou: Pou, v: IfaceVar): void {
    const kind = this.host.haSignalKind >= 0 ? this.host.haSignalKind : this.haAutoKind(v.type);
    const b = signalBinding(
      v.name,
      v.type,
      kind,
      this.host.haSignalName.trim() || undefined,
      this.host.haSignalUnit.trim() || undefined,
      this.host.haSignalDevCls.trim() || undefined,
      0,
      kind === 3 ? 100 : 0,
      kind === 3 ? 1 : 0,
    );
    this.addHaBindings([b], pou, undefined, undefined, undefined, true);
  }

  exposeHaSelected(pou: Pou): void {
    const rows = this.haSignalRows(pou).filter((v) => this.host.haSigSel.has(v.name));
    if (!rows.length) return;
    const bindings = rows.map((v) => {
      const kind = this.host.haSignalKind >= 0 ? this.host.haSignalKind : this.haAutoKind(v.type);
      return signalBinding(
        v.name,
        v.type,
        kind,
        this.host.haSignalName.trim() || undefined,
        this.host.haSignalUnit.trim() || undefined,
        this.host.haSignalDevCls.trim() || undefined,
        0,
        kind === 3 ? 100 : 0,
        kind === 3 ? 1 : 0,
      );
    });
    this.addHaBindings(bindings, pou, undefined, undefined, undefined, true);
    this.host.haSigSel = new Set();
  }

  /** Create a new POU variable and expose it as an HA entity. */
  createHaSignal(pou: Pou): void {
    const name = this.host.haNewName.trim();
    if (!name) {
      this.host.flash('enter a signal name');
      return;
    }
    const vName = this.ensurePouVar(pou, name, this.host.haNewType);
    const v = pou.interface.find((x) => x.name === vName);
    if (!v) return;
    this.exposeHaVar(pou, v);
    this.host.haNewName = '';
  }

  /** Target POU for HA insertion in the Configure tab. Unlike the
      Devices document there is no open editor context, so the explicit
      target selector wins. */
  haTargetPou(): Pou | undefined {
    return (
      this.host.project.fbd.pous.find((p) => p.id === this.host.devTargetPou) ??
      this.host.project.fbd.pous.find((p) => p.kind === 'program') ??
      this.host.project.fbd.pous[0]
    );
  }

  haTargetPicker(pou?: Pou): TemplateResult {
    return html`
      <div class="plc-ha-target">
        <span class="plc-dim">target POU for FBD insertion</span>
        <select
          title="target POU — newly inserted HA blocks land in this program's FBD network"
          @change=${(e: Event) => {
            this.host.devTargetPou = (e.target as HTMLSelectElement).value;
            sessionStorage.setItem('plc.devTarget', this.host.devTargetPou);
          }}
        >
          ${this.host.project.fbd.pous.map(
            (p) => html`<option value=${p.id} ?selected=${p.id === pou?.id}>${p.name}</option>`,
          )}
        </select>
      </div>
    `;
  }

  /** Broker config for an instance. The active instance uses the live
      working copy; inactive catalog inserts use that instance's saved
      connection plus its session token. */
  haBrokerForInstance(id: string): HaBroker {
    const inst = this.host.haInstances.find((i) => i.id === id);
    if (!inst) return { ...this.host.haBroker, haUrl: this.host.haUrl, haToken: this.host.haToken };
    if (id === this.host.haActiveId)
      return { ...this.host.haBroker, haUrl: this.host.haUrl, haToken: this.host.haToken };
    return {
      ...inst.broker,
      haUrl: inst.url,
      haToken: this.host.haSnapshots.get(id)?.token ?? sessionStorage.getItem(haTokenKey(id)) ?? '',
    };
  }

  addHaCatalogSignal(
    role: 'input' | 'output',
    binding: HaBinding,
    addToFbd: boolean,
    pou: Pou,
    instanceId?: string,
    pos?: { x: number; y: number },
  ): void {
    const instance = instanceId || this.host.haActiveId || 'default';
    this.host.project.haSignals = [
      ...(this.host.project.haSignals ?? []),
      { instance, role, binding },
    ];
    if (addToFbd) {
      this.addHaBindings([binding], pou, this.haBrokerForInstance(instance), pos, instance);
    } else {
      this.host.save();
      this.host.flash(
        `added ${binding.name} to the ${role} catalog — use + FBD when the logic should own it`,
      );
    }
  }

  removeHaCatalogSignal(ix: number): void {
    const rows = [...(this.host.project.haSignals ?? [])];
    rows.splice(ix, 1);
    this.host.project.haSignals = rows;
    this.host.save();
    this.host.requestUpdate();
  }

  /** Create a new HA-controlled input entity definition. Switch is the
      common case (an HA dashboard switch commanding PLC logic); number,
      text, button, and event cover the other HA→PLC channel kinds. */
  createHaInput(pou: Pou): void {
    const label = this.host.haInputName.trim();
    if (!label) {
      this.host.flash('enter an input name');
      return;
    }
    const kind = this.host.haInputKind;
    const opts = this.host.haInputOpts.trim();
    if (kind === 8 && !opts) {
      this.host.flash('a select needs its options — e.g. off,auto,manual');
      return;
    }
    if (kind === 11 && opts && !validHvacModes(opts)) {
      this.host.flash(
        'climate modes must be HVAC modes: off, heat, cool, heat_cool, auto, fan_only, dry, emergency_heat',
      );
      return;
    }
    const varName = identFrom(label);
    const b = signalBinding(varName, tyForKind(kind), kind, label);
    if ((kind === 8 || kind === 11) && opts) b.opts = opts;
    if (kind === 11 && this.host.haInputTempUnit) b.tempUnit = this.host.haInputTempUnit;
    b.direction = inputDirection(kind, this.host.haInputBidir);
    if (this.host.haInputBidir) b.bidirectional = true;
    this.addHaCatalogSignal('input', b, this.host.haInputAddFbd, pou);
    this.host.haInputName = '';
  }

  /** Create one of the two PLC→HA output entity shapes HA supports in
      this integration: numeric sensor or boolean binary_sensor. */
  createHaOutput(pou: Pou): void {
    const label = this.host.haOutputName.trim();
    if (!label) {
      this.host.flash('enter an output name');
      return;
    }
    const kind = this.host.haOutputKind === 1 ? 1 : 0;
    const varName = identFrom(label);
    const b = signalBinding(
      varName,
      tyForKind(kind),
      kind,
      label,
      this.host.haSignalUnit.trim() || undefined,
      this.host.haSignalDevCls.trim() || undefined,
    );
    this.addHaCatalogSignal('output', b, this.host.haOutputAddFbd, pou);
    this.host.haOutputName = '';
  }

  insertHaCatalogSignal(
    entry: { instance: string; role?: 'input' | 'output'; binding: HaBinding },
    pou?: Pou,
    pos?: { x: number; y: number },
  ): void {
    /* the user's declared role governs — never the stored direction
       alone: legacy entries carry stale 'both' from before read-only
       inputs existed */
    const binding: HaBinding = {
      ...entry.binding,
      direction: effectiveDirection(entry.role, entry.binding),
    };
    this.addHaBindings(
      [binding],
      pou,
      this.haBrokerForInstance(entry.instance),
      pos,
      entry.instance,
    );
  }

  /** Scan state keyed by instance id — every instance the user has
      scanned (or is scanning) this session contributes its snapshot.
      Fed into the FBD canvas so the HA signal picker can offer live
      entities for import and scan in place without owning scan state. */
  haScanByInstance(): Record<string, { entities?: HaEntity[]; scanning: boolean; err: string }> {
    const out: Record<string, { entities?: HaEntity[]; scanning: boolean; err: string }> = {};
    for (const [id, snap] of this.host.haSnapshots) {
      if (snap.entities?.length || snap.scanning || snap.err)
        out[id] = { entities: snap.entities, scanning: snap.scanning, err: snap.err };
    }
    return out;
  }

  /** Scan an arbitrary instance (not necessarily the active tab's)
      into its snapshot — the FBD canvas signal picker scans in place
      through this.  Uses the instance's saved URL plus its session
      token; active-instance scans refresh the live working copy too. */
  async scanHaInstance(id: string): Promise<void> {
    const inst = this.host.haInstances.find((i) => i.id === id);
    if (!inst) return;
    const broker = this.haBrokerForInstance(id);
    this.patchHaSnapshot(id, { scanning: true, err: '' });
    this.host.requestUpdate();
    try {
      const ents = await discoverHa(this.host.ctl, broker.haUrl, broker.haToken);
      this.patchHaSnapshot(id, { entities: ents, scanning: false, err: '', sel: new Set() });
      if (id === this.host.haActiveId) {
        this.host.haEntities = ents;
        this.host.haSel = new Set();
      }
      this.host.flash(`Home Assistant: ${ents.length} entities`);
    } catch (e) {
      const err = ctlErrText(e);
      this.patchHaSnapshot(id, { entities: undefined, scanning: false, err });
      if (id === this.host.haActiveId) {
        this.host.haEntities = undefined;
        this.host.haErr = err;
      }
    }
    this.host.requestUpdate();
  }

  /** FBD canvas `ha-scan`: scan the dialog's instance in place. */
  onFbdHaScan(e: CustomEvent): void {
    const id = (e.detail as { instance?: string })?.instance;
    if (id) void this.scanHaInstance(id);
  }

  /** FBD canvas `ha-insert`: the dialog resolved the user's pick, the
      IDE owns the actual insertion — broker params per instance, POU
      variable declaration, catalog bookkeeping, library attachment.
      No explicit target POU: busDeviceTarget() prefers the open
      editor's POU, which is exactly the canvas the dialog was opened
      from. */
  onFbdHaInsert(e: CustomEvent): void {
    const d = e.detail as {
      instance?: string;
      role?: 'input' | 'output';
      binding?: HaBinding;
      catalogEntry?: { instance: string; role: 'input' | 'output'; binding: HaBinding };
      entity?: HaEntity;
    };
    if (!d?.instance) return;
    const broker = this.haBrokerForInstance(d.instance);
    const pos = (e.detail as { pos?: { x: number; y: number } }).pos;
    if (d.catalogEntry) {
      /* no explicit target POU: addHaEntityBlock falls back to
         busDeviceTarget(), which prefers the open editor's POU —
         exactly the canvas the dialog was opened from. */
      this.insertHaCatalogSignal(d.catalogEntry, undefined, pos);
      return;
    }
    if (d.entity) {
      this.addHaBindings([importBinding(d.entity)], undefined, broker, pos, d.instance);
      return;
    }
    if (d.binding && d.role) {
      /* create-new catalogs the signal (the project-level definition
         the HA tab lists) and inserts it in one go — same result as
         the HA tab's "add to FBD now" checked path. */
      const pou = this.host.devicesInsertCtl.busDeviceTarget();
      if (!pou) {
        this.host.flash('add a POU first — HA signals become blocks in a program');
        return;
      }
      this.addHaCatalogSignal(d.role, d.binding, true, pou, d.instance, pos);
    }
  }

  /* forward composition contracts — later layers implement these
     members; the abstract declarations keep cross-layer calls typed. */

  haCatalogTable(role: 'input' | 'output', pou: Pou): TemplateResult {
    const rows = (this.host.project.haSignals ?? [])
      .map((entry, ix) => ({ entry, ix }))
      .filter(({ entry }) => entry.instance === this.host.haActiveId && entry.role === role);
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

  haScanStrip(): TemplateResult {
    return html`
      <div class="plc-ha-scanline">
        <span class="plc-dim">${this.host.haUrl}</span>
        <button
          class="chip-btn"
          ?disabled=${this.host.haScanning}
          title="fetch /api/states from this Home Assistant instance"
          @click=${() => void this.haScan()}
        >
          ${this.host.haScanning ? 'scanning…' : this.host.haEntities ? 'rescan' : 'scan'}
        </button>
        ${
          this.host.haEntities
            ? html`<span class="plc-ok">${this.host.haEntities.length} entities</span>`
            : html`<span class="plc-dim">not scanned</span>`
        }
        <button
          class="chip-btn"
          title="edit this instance's REST URL, token, and MQTT broker"
          @click=${() => {
            this.host.haSubtab = 'connection';
          }}
        >
          connection
        </button>
      </div>
      ${this.host.haErr ? html`<p class="fbd-warn">${this.host.haErr}</p>` : nothing}
    `;
  }

  /** HA tab → Inputs: create HA-controlled inputs, catalog them or put
      them straight into FBD, and import already-existing HA entities. */
  haInputsPane(pou: Pou): TemplateResult {
    return html`
      <section class="plc-ha-pane">
        <h4>new input from Home Assistant</h4>
        <p class="plc-dim">
          Creates a new HA-controlled entity definition. The default <b>switch</b> appears in Home
          Assistant as a dashboard switch once the generated logic is deployed; button/event are
          momentary HA→PLC inputs. Inputs are read-only — nothing in the PLC writes back unless you
          opt into bidirectional control or wire the control pin yourself.
        </p>
        <div class="plc-ha-filter">
          <input
            class="fbd-in plc-ha-name"
            placeholder="input name — e.g. Kitchen switch"
            .value=${this.host.haInputName}
            @input=${(e: Event) => {
              this.host.haInputName = (e.target as HTMLInputElement).value;
            }}
          />
          <select
            title="HA-controlled input kind"
            @change=${(e: Event) => {
              this.host.haInputKind = Number((e.target as HTMLSelectElement).value);
            }}
          >
            ${HA_KINDS.filter((k) => [2, 3, 5, 4, 6, 8, 9, 10, 11].includes(k.kind)).map(
              (k) =>
                html`<option value=${k.kind} ?selected=${k.kind === this.host.haInputKind}>
                  ${k.label} — ${k.hint}
                </option>`,
            )}
          </select>
          ${
            [8, 11].includes(this.host.haInputKind)
              ? html`<input
                  class="fbd-in plc-ha-small"
                  placeholder=${this.host.haInputKind === 8 ? 'options — off,auto,manual' : 'modes — off,heat,auto'}
                  title=${
                  this.host.haInputKind === 8
                    ? 'comma-separated dropdown options — required for a select'
                    : 'comma-separated hvac modes — empty uses off,heat,auto'
                }
                  .value=${this.host.haInputOpts}
                  @input=${(e: Event) => {
                  this.host.haInputOpts = (e.target as HTMLInputElement).value;
                }}
                />`
              : nothing
          }
          ${
            this.host.haInputKind === 11
              ? html`<select
                  title="climate temperature unit — the unit your PLC temperatures are expressed in; empty uses the HA system unit"
                  @change=${(e: Event) => {
                    this.host.haInputTempUnit = (e.target as HTMLSelectElement).value;
                  }}
                >
                  <option value="" ?selected=${!this.host.haInputTempUnit}>
                    temp unit — HA default
                  </option>
                  <option value="C" ?selected=${this.host.haInputTempUnit === 'C'}>
                    Celsius (°C)
                  </option>
                  <option value="F" ?selected=${this.host.haInputTempUnit === 'F'}>
                    Fahrenheit (°F)
                  </option>
                </select>`
              : nothing
          }
          <label class="plc-ha-check">
            <input
              type="checkbox"
              .checked=${this.host.haInputAddFbd}
              @change=${(e: Event) => {
                this.host.haInputAddFbd = (e.target as HTMLInputElement).checked;
              }}
            />
            add to FBD now
          </label>
          ${
            HA_BIDIR_KINDS.includes(this.host.haInputKind)
              ? html`<label
                  class="plc-ha-check"
                  title="two-way mirror on one variable: the PLC reads the HA state AND may write the variable to command the entity — off means read-only"
                >
                  <input
                    type="checkbox"
                    .checked=${this.host.haInputBidir}
                    @change=${(e: Event) => {
                    this.host.haInputBidir = (e.target as HTMLInputElement).checked;
                  }}
                  />
                  bidirectional
                </label>`
              : nothing
          }
          <button
            class="chip-btn"
            ?disabled=${!this.host.haInputName.trim()}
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
          this.host.haEntities
            ? this.haEntityTable(this.haFiltered(), pou)
            : html`<p class="plc-dim">scan to list entities from this Home Assistant instance.</p>`
        }
      </section>
    `;
  }

  /** HA tab → Outputs: the two PLC→HA output kinds plus exposure of
      existing POU variables. */
  haOutputsPane(pou: Pou): TemplateResult {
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
            .value=${this.host.haOutputName}
            @input=${(e: Event) => {
              this.host.haOutputName = (e.target as HTMLInputElement).value;
            }}
          />
          <select
            title="PLC→HA output kind"
            @change=${(e: Event) => {
              this.host.haOutputKind = Number((e.target as HTMLSelectElement).value);
            }}
          >
            <option value="0" ?selected=${this.host.haOutputKind === 0}>
              sensor — numeric output
            </option>
            <option value="1" ?selected=${this.host.haOutputKind === 1}>
              binary_sensor — boolean output
            </option>
          </select>
          <input
            class="fbd-in plc-ha-small"
            placeholder="unit"
            title="optional HA unit, for example °C — validated by HA against device class"
            .value=${this.host.haSignalUnit}
            @input=${(e: Event) => {
              this.host.haSignalUnit = (e.target as HTMLInputElement).value;
            }}
          />
          <input
            class="fbd-in plc-ha-small"
            placeholder="device class"
            title="optional HA device class, for example temperature"
            .value=${this.host.haSignalDevCls}
            @input=${(e: Event) => {
              this.host.haSignalDevCls = (e.target as HTMLInputElement).value;
            }}
          />
          <label class="plc-ha-check">
            <input
              type="checkbox"
              .checked=${this.host.haOutputAddFbd}
              @change=${(e: Event) => {
                this.host.haOutputAddFbd = (e.target as HTMLInputElement).checked;
              }}
            />
            add to FBD now
          </label>
          <button
            class="chip-btn"
            ?disabled=${!this.host.haOutputName.trim()}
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

  haConnectionNotice(): TemplateResult | typeof nothing {
    const apiErr = this.host.haErr;
    const probe = this.host.haProbe;
    const apiProbe = this.host.haApiProbe;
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
            this.host.haSubtab = 'connection';
          }}
        >
          open connection
        </button>
      </div>
    `;
  }

  /** HA tab → Connection: per-instance identity, REST credentials, and
      the MQTT/WebSocket endpoint copied into generated blocks. */
  haConnectionPane(): TemplateResult {
    const inst = this.activeHaInstance();
    if (!inst) return html`<p class="plc-dim">no instance selected</p>`;
    const apiProbe = this.host.haApiProbe;
    const apiUrlOk = /^https?:\/\//i.test(this.host.haUrl.trim());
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
            .value=${this.host.haUrl}
            @change=${(e: Event) => this.setHaUrl((e.target as HTMLInputElement).value)}
          />
          <input
            class="fbd-in wide"
            type="password"
            title="Long-lived access token (HA Profile → Security). Kept for this browser session only."
            placeholder="long-lived access token"
            .value=${this.host.haToken}
            @change=${(e: Event) => this.setHaToken((e.target as HTMLInputElement).value)}
          />
          <button
            class="chip-btn"
            ?disabled=${this.host.haScanning}
            title="fetch /api/states and normalize entities"
            @click=${() => void this.haScan()}
          >
            ${this.host.haScanning ? 'scanning…' : 'scan'}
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
        ${this.host.haErr ? html`<p class="fbd-warn">${this.host.haErr}</p>` : nothing}
        <details class="plc-ha-broker" open>
          <summary class="plc-dim">
            MQTT broker / device — ${this.host.haBroker.dev} @
            ${mqttEndpointLabel(this.host.haBroker)}
          </summary>
          ${this.haBrokerCard()}
        </details>
      </section>
    `;
  }

  /** Configure → Home Assistant: named instances as top-level tabs and
      input/output/connection workflows as subtabs beneath the selected
      instance. */
  homeassistantSection(): TemplateResult {
    const pou = this.haTargetPou();
    if (!this.host.haInstances.length) {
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
                .value=${this.host.haInstName}
                @input=${(e: Event) => {
                  this.host.haInstName = (e.target as HTMLInputElement).value;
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
          ${this.host.haInstances.map(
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
            .value=${this.host.haInstName}
            @input=${(e: Event) => {
              this.host.haInstName = (e.target as HTMLInputElement).value;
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
                class="chip-btn plc-ha-subtab ${this.host.haSubtab === id ? 'active' : ''}"
                role="tab"
                aria-selected=${this.host.haSubtab === id ? 'true' : 'false'}
                title="open the ${label} workflow for ${inst.name}"
                @click=${() => {
                  this.host.haSubtab = id;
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
          this.host.haSubtab === 'connection'
            ? this.haConnectionPane()
            : !pou
              ? html`<p class="fbd-warn">
                  add a program with <b>+PRG</b> before inserting HA signals into FBD.
                </p>`
              : this.host.haSubtab === 'inputs'
                ? this.haInputsPane(pou)
                : this.haOutputsPane(pou)
        }
      </div>
    `;
  }

  /** Home Assistant section of the Devices document: REST discovery,
      entity import, and project-signal export. */

  haSection(pou: Pou, asBus = false): TemplateResult {
    const ents = this.host.haEntities;
    const filtered = this.haFiltered();
    const rows = this.haSignalRows(pou);
    const sel = this.host.haSel;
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
            @click=${() => this.host.alarmsEventsCtl.gotoActivity('configure', 'homeassistant')}
          >
            configure
          </button>
          ${
            asBus
              ? html`<span class="plc-busstat"
                    >${this.host.haEntities ? `${this.host.haEntities.length} entities` : 'not scanned'}</span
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
            .value=${this.host.haUrl}
            @change=${(e: Event) => this.setHaUrl((e.target as HTMLInputElement).value)}
          />
          <input
            class="fbd-in wide"
            type="password"
            title="Long-lived access token (HA Profile → Security). Kept for this tab only."
            placeholder="long-lived access token"
            .value=${this.host.haToken}
            @change=${(e: Event) => this.setHaToken((e.target as HTMLInputElement).value)}
          />
          <button
            class="chip-btn"
            ?disabled=${this.host.haScanning}
            title="fetch /api/states and normalize entities"
            @click=${() => void this.haScan()}
          >
            ${this.host.haScanning ? 'scanning…' : 'scan'}
          </button>
        </div>
        ${this.host.haErr ? html`<p class="fbd-warn">${this.host.haErr}</p>` : nothing}
        <details
          class="plc-ha-broker"
          ?open=${this.host.haBroker.host === HA_BROKER_DEFAULT.host && !this.host.haBroker.user}
        >
          <summary class="plc-dim">
            MQTT broker / device — ${this.host.haBroker.dev} @
            ${mqttEndpointLabel(this.host.haBroker)}${
              this.host.haBroker.user ? '' : ' — click to configure URL / credentials / TLS'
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
              this.host.haSignalKind = Number((e.target as HTMLSelectElement).value);
            }}
          >
            <option value="-1" ?selected=${this.host.haSignalKind === -1}>
              auto — infer from the variable type
            </option>
            ${HA_KINDS.map(
              (k) =>
                html`<option value=${k.kind} ?selected=${k.kind === this.host.haSignalKind}>
                  ${k.label} — ${k.hint}
                </option>`,
            )}
          </select>
          <input
            class="fbd-in"
            placeholder="name (optional)"
            .value=${this.host.haSignalName}
            @change=${(e: Event) => {
              this.host.haSignalName = (e.target as HTMLInputElement).value;
            }}
          />
          <input
            class="fbd-in"
            placeholder="unit"
            .value=${this.host.haSignalUnit}
            @change=${(e: Event) => {
              this.host.haSignalUnit = (e.target as HTMLInputElement).value;
            }}
          />
          <input
            class="fbd-in"
            placeholder="device class"
            .value=${this.host.haSignalDevCls}
            @change=${(e: Event) => {
              this.host.haSignalDevCls = (e.target as HTMLInputElement).value;
            }}
          />
          <button
            class="chip-btn"
            ?disabled=${this.host.haSigSel.size === 0}
            title="expose the selected variables (1 → FB_HaEntity, several → one FB_HaBridge)"
            @click=${() => this.exposeHaSelected(pou)}
          >
            expose selected${this.host.haSigSel.size ? ` (${this.host.haSigSel.size})` : ''}
          </button>
        </div>
        <div class="plc-ha-filter">
          <input
            class="fbd-in"
            placeholder="new signal name"
            .value=${this.host.haNewName}
            @change=${(e: Event) => {
              this.host.haNewName = (e.target as HTMLInputElement).value;
            }}
          />
          <select
            title="IEC type of the new POU variable"
            @change=${(e: Event) => {
              this.host.haNewType = (e.target as HTMLSelectElement).value;
            }}
          >
            ${['LREAL', 'REAL', 'BOOL', 'INT', 'DINT', 'STRING[63]'].map(
              (t) => html`<option value=${t} ?selected=${t === this.host.haNewType}>${t}</option>`,
            )}
          </select>
          <button
            class="chip-btn"
            ?disabled=${!this.host.haNewName.trim()}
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
                          .checked=${this.host.haSigSel.has(v.name)}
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
  haField(label: string, title: string, ctl: TemplateResult, cls = ''): TemplateResult {
    return html`<label class="plc-ha-field ${cls}" title=${title}>
      <span class="plc-ha-flabel">${label}</span>${ctl}
    </label>`;
  }

  haBrokerCard(): TemplateResult {
    const b = this.host.haBroker;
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
    const probe = this.host.haProbe;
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
                port: Number((e.target as HTMLInputElement).value) || this.host.haBroker.port,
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

  haEntityTable(ents: HaEntity[], pou: Pou): TemplateResult {
    if (!ents.length) {
      return html`<p class="plc-dim">
        no entities match — ${this.host.haEntities?.length ?? 0} discovered
      </p>`;
    }
    const sel = this.host.haSel;
    return html`
      <div class="plc-ha-filter">
        <input
          class="fbd-in"
          placeholder="filter entities…"
          .value=${this.host.haFilter}
          @input=${(e: Event) => {
            this.host.haFilter = (e.target as HTMLInputElement).value;
          }}
        />
        <select
          @change=${(e: Event) => {
            this.host.haDomain = (e.target as HTMLSelectElement).value;
          }}
        >
          <option value="">all domains</option>
          ${['sensor', 'binary_sensor', 'switch', 'light', 'number', 'text', 'button', 'event'].map(
            (d) => html`<option value=${d} ?selected=${d === this.host.haDomain}>${d}</option>`,
          )}
        </select>
        <button
          class="chip-btn"
          ?disabled=${sel.size === 0}
          title="mirror the selected entities into PLC variables (HA MQTT statestream)"
          @click=${() => {
            const all = this.host.haEntities ?? [];
            const bs = all.filter((e) => sel.has(e.entity_id)).map((e) => importBinding(e));
            this.addHaBindings(bs, pou);
            this.host.haSel = new Set();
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
                  ${
                    e.supported
                      ? html`<button
                          class="chip-btn"
                          title="control ${e.entity_id} from the PLC — REST link writes the existing entity, MQTT creates a discovered twin"
                          @click=${() => {
                            try {
                              this.addHaBindings([exportBinding(e)], pou);
                            } catch {
                              this.host.flash(`${e.domain} cannot be exported`);
                            }
                          }}
                        >
                          + export
                        </button>`
                      : nothing
                  }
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
  addEntityBlock(i: PaletteItem, pou: Pou): void {
    const ni = this.host.devicesInsertCtl.deviceTargetNet(pou);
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
    this.host.devicesInsertCtl.commitPou(pou);
    if (i.lib && i.srcFile) void this.attachLibSrc(i.lib, i.srcFile);
    this.host.save();
    this.host.flash(`added ${i.type}`);
  }

  /** Fetch + attach a library source (need-libsrc flow, callable from
      panels outside the canvas). */
  attachLibSrc(lib: string, file: string): Promise<void> {
    const stem = libStem(file);
    const have = Object.keys(this.host.project.stSources).some(
      (k) => k.toUpperCase() === stem.toUpperCase(),
    );
    if (have) return Promise.resolve();
    return fetchLibSrc(this.host.ctl, lib, file).then((src) => {
      if (!src) {
        this.host.flash(
          `could not fetch ${file} from the backend — attach the .st source manually`,
        );
        return;
      }
      this.host.project.stSources[stem] = src;
      (this.host.project.autoLibs ??= {})[stem] = { lib, file };
      this.host.save();
      this.host.requestUpdate();
      this.host.flash(`attached ${file}`);
    });
  }

  addAllBusDevices(slaves: BusSlave[], pou?: Pou, busPrefix = ''): void {
    let n = 0;
    for (const s of slaves)
      if (this.host.devicesInsertCtl.addBusDevice(s, true, pou, busPrefix)) n++;
    if (n) this.host.save();
    this.host.flash(n ? `added + wired ${n} terminal(s)` : 'nothing to add');
  }

  /** mapped ✓ → open the POU/network containing the claiming block. */
  jumpToDevice(ref: { pouId: string; net: number }): void {
    this.host.alarmsEventsCtl.gotoActivity('program', 'explorer');
    this.host.selNet = ref.net;
    this.host.openTab(ref.pouId, 'fbd');
  }

  busCatalogTable(text: string): TemplateResult {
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
