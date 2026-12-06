/** composition layer: named Home Assistant instances, scan state, probe and entity operations. */
import { html, TemplateResult } from 'lit';
import {
  HA_BROKER_DEFAULT,
  discoverHa,
  formatMqttUrl,
  HA_CONNECTION_KEYS,
  haConnectionParams,
  haEntityParams,
  haTransportGroup,
  identFrom,
  importBinding,
  kindLabel,
  objIdFromVar,
  parseMqttUrl,
  probeHaApi,
  probeMqttBroker,
  effectiveDirection,
  inputDirection,
  signalBinding,
  tyForKind,
  type HaBinding,
  type HaBroker,
  type HaEntity,
  type HaInstanceConfig,
  type MqttProbeResult,
} from '../ha';
import { Block, IfaceVar, Network, Pou, Wire, nextNodeId } from '../model';
import { haTokenKey, saveHaInstances } from './ha-state';
import { IdeDevicesInsert } from './devices-insert';

export abstract class IdeHaStateLayer extends IdeDevicesInsert {
  /* forward composition contracts — later layers implement these
     members; the abstract declarations keep cross-layer calls typed. */
  protected abstract attachLibSrc(...args: any[]): any;

  protected activeHaInstance(): HaInstanceConfig | undefined {
    return this.haInstances.find((i) => i.id === this.haActiveId) ?? this.haInstances[0];
  }

  /** Write the active working copy back into its named instance. */
  protected syncHaInstance(): void {
    const cur = this.haInstances.find((i) => i.id === this.haActiveId);
    if (!cur) return;
    const idx = this.haInstances.findIndex((i) => i.id === cur.id);
    const next = [...this.haInstances];
    next[idx] = {
      ...cur,
      url: this.haUrl,
      broker: { ...this.haBroker, haUrl: this.haUrl, haToken: '' },
    };
    this.haInstances = next;
    saveHaInstances(next);
    /* legacy scalar keys stay as a compatibility mirror for older
       devices-doc code and tests. */
    localStorage.setItem('plc.ha.url', this.haUrl);
    localStorage.setItem('plc.ha.broker', JSON.stringify({ ...this.haBroker, haToken: '' }));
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
  protected propagateHaInstance(id: string): void {
    const broker = this.haBrokerForInstance(id);
    const conn = haConnectionParams(broker);
    let touched = 0;
    let mutated = false;
    for (const pou of this.project.fbd.pous) {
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
            if (this.haInstances.length === 1) {
              inst = this.haInstances[0]!.id;
            } else {
              const matches = this.haInstances.filter((i) => {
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
        const pi = this.project.fbd.pous.indexOf(pou);
        this.project.fbd.pous[pi] = { ...pou, networks: [...pou.networks] };
        mutated = true;
      }
    }
    if (mutated) {
      this.save();
      this.flash(
        touched
          ? `Home Assistant: updated connection params on ${touched} block(s)`
          : 'Home Assistant: instance saved',
      );
    }
  }

  protected captureHaSnapshot(id = this.haActiveId): void {
    if (!id) return;
    this.haSnapshots.set(id, {
      token: this.haToken,
      entities: this.haEntities,
      scanning: this.haScanning,
      err: this.haErr,
      filter: this.haFilter,
      domain: this.haDomain,
      sel: new Set(this.haSel),
      sigSel: new Set(this.haSigSel),
    });
  }

  protected patchHaSnapshot(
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
    const old = this.haSnapshots.get(id) ?? {
      token: '',
      entities: undefined,
      scanning: false,
      err: '',
      filter: '',
      domain: '',
      sel: new Set<string>(),
      sigSel: new Set<string>(),
    };
    this.haSnapshots.set(id, { ...old, ...patch });
  }

  protected restoreHaSnapshot(id: string): void {
    const snap = this.haSnapshots.get(id);
    this.haToken = snap?.token ?? sessionStorage.getItem(haTokenKey(id)) ?? '';
    this.haEntities = snap?.entities;
    this.haScanning = snap?.scanning ?? false;
    this.haErr = snap?.err ?? '';
    this.haFilter = snap?.filter ?? '';
    this.haDomain = snap?.domain ?? '';
    this.haSel = new Set(snap?.sel ?? []);
    this.haSigSel = new Set(snap?.sigSel ?? []);
    if (this.haErr) this.haSubtab = 'connection';
  }

  protected selectHaInstance(id: string): void {
    if (!id || id === this.haActiveId) return;
    this.captureHaSnapshot();
    this.syncHaInstance();
    if (this.haProbeTimer !== undefined) {
      window.clearTimeout(this.haProbeTimer);
      this.haProbeTimer = undefined;
    }
    if (this.haApiProbeTimer !== undefined) {
      window.clearTimeout(this.haApiProbeTimer);
      this.haApiProbeTimer = undefined;
    }
    this.haProbeSeq++;
    this.haApiProbeSeq++;
    const inst = this.haInstances.find((i) => i.id === id);
    if (!inst) return;
    this.haActiveId = id;
    localStorage.setItem('plc.ha.active', id);
    this.haUrl = inst.url;
    this.haBroker = { ...inst.broker };
    this.restoreHaSnapshot(id);
    this.haProbe = { state: 'idle' };
    this.haApiProbe = { state: 'idle' };
    this.scheduleHaProbe();
    this.scheduleHaApiProbe();
    this.requestUpdate();
  }

  protected uniqueHaInstanceId(name: string): string {
    const base = (objIdFromVar(name) || 'home').replace(/_/g, '-');
    let id = base;
    let k = 2;
    while (this.haInstances.some((i) => i.id === id)) id = `${base}-${k++}`;
    return id;
  }

  protected addHaInstance(): void {
    const name = this.haInstName.trim() || `Home Assistant ${this.haInstances.length + 1}`;
    const inst: HaInstanceConfig = {
      id: this.uniqueHaInstanceId(name),
      name,
      url: HA_BROKER_DEFAULT.haUrl,
      broker: { ...HA_BROKER_DEFAULT },
    };
    this.captureHaSnapshot();
    this.syncHaInstance();
    this.haInstances = [...this.haInstances, inst];
    saveHaInstances(this.haInstances);
    this.haBusAdded = true;
    localStorage.setItem('plc.ha.bus', '1');
    this.haInstName = '';
    const prior = this.haActiveId;
    this.haActiveId = '';
    this.selectHaInstance(inst.id);
    if (!prior) this.restoreHaSnapshot(inst.id);
    this.flash(`added Home Assistant instance ${name}`);
  }

  protected async removeActiveHaInstance(): Promise<void> {
    const inst = this.activeHaInstance();
    if (!inst) return;
    if (
      !(await this.confirmModal(
        `Remove Home Assistant instance "${inst.name}"?`,
        'Already-generated FBD blocks keep their copied connection parameters. The instance configuration, scan state, and session token are removed.',
        'remove instance',
      ))
    )
      return;
    if (this.haProbeTimer !== undefined) {
      window.clearTimeout(this.haProbeTimer);
      this.haProbeTimer = undefined;
    }
    if (this.haApiProbeTimer !== undefined) {
      window.clearTimeout(this.haApiProbeTimer);
      this.haApiProbeTimer = undefined;
    }
    this.haProbeSeq++;
    this.haApiProbeSeq++;
    this.haInstances = this.haInstances.filter((i) => i.id !== inst.id);
    saveHaInstances(this.haInstances);
    this.haSnapshots.delete(inst.id);
    sessionStorage.removeItem(haTokenKey(inst.id));
    this.haActiveId = this.haInstances[0]?.id ?? '';
    localStorage.setItem('plc.ha.active', this.haActiveId);
    const next = this.activeHaInstance();
    if (next) {
      this.haUrl = next.url;
      this.haBroker = { ...next.broker };
      this.restoreHaSnapshot(next.id);
      this.haProbe = { state: 'idle' };
      this.haApiProbe = { state: 'idle' };
      this.scheduleHaProbe();
      this.scheduleHaApiProbe();
    } else {
      this.haUrl = HA_BROKER_DEFAULT.haUrl;
      this.haBroker = { ...HA_BROKER_DEFAULT };
      this.haToken = '';
      this.haEntities = undefined;
      this.haErr = '';
      this.haSel = new Set();
      this.haSigSel = new Set();
      this.haProbe = { state: 'idle' };
      this.haApiProbe = { state: 'idle' };
    }
    this.haBusAdded = this.haInstances.length > 0;
    localStorage.setItem('plc.ha.bus', this.haBusAdded ? '1' : '0');
    this.requestUpdate();
  }

  protected renameActiveHaInstance(name: string): void {
    const inst = this.activeHaInstance();
    const n = name.trim();
    if (!inst || !n) return;
    const idx = this.haInstances.findIndex((i) => i.id === inst.id);
    const next = [...this.haInstances];
    next[idx] = { ...inst, name: n };
    this.haInstances = next;
    saveHaInstances(next);
  }

  protected setHaUrl(v: string): void {
    this.haUrl = v.trim();
    this.syncHaInstance();
    this.scheduleHaApiProbe();
  }

  protected setHaToken(v: string): void {
    this.haToken = v.trim();
    if (this.haActiveId) sessionStorage.setItem(haTokenKey(this.haActiveId), this.haToken);
    this.scheduleHaApiProbe();
  }

  protected setHaBroker(patch: Partial<HaBroker>): void {
    const next = { ...this.haBroker, ...patch };
    if (
      !Object.prototype.hasOwnProperty.call(patch, 'url') &&
      ('host' in patch || 'port' in patch || 'transport' in patch || 'useTls' in patch)
    ) {
      next.url = formatMqttUrl(next);
    }
    this.haBroker = next;
    this.syncHaInstance();
    this.scheduleHaProbe();
  }

  protected setHaBrokerUrl(raw: string): void {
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
  protected scheduleHaProbe(): void {
    if (this.haProbeTimer !== undefined) window.clearTimeout(this.haProbeTimer);
    const url = this.haBroker.url.trim();
    if (!url || !parseMqttUrl(url)) {
      this.haProbe = { state: 'idle' };
      return;
    }
    this.haProbeTimer = window.setTimeout(() => void this.runHaProbe(), 700);
  }

  protected async runHaProbe(): Promise<void> {
    const seq = ++this.haProbeSeq;
    const broker = { ...this.haBroker };
    if (!broker.url.trim() || !parseMqttUrl(broker.url)) {
      this.haProbe = { state: 'idle' };
      return;
    }
    this.haProbe = { state: 'testing' };
    try {
      const r: MqttProbeResult = await probeMqttBroker(this.ctl, broker);
      if (seq !== this.haProbeSeq) return; // a newer probe superseded this one
      if (r.connected) {
        this.haProbe = {
          state: 'ok',
          detail: r.detail,
          transport: `${r.transport}${r.tls ? ' + TLS' : ''} · mqtt v${r.mqttVersion}`,
          ms: r.elapsedMs,
        };
      } else {
        this.haProbe = { state: 'fail', detail: r.detail, transport: r.transport };
        this.haSubtab = 'connection';
      }
    } catch (e) {
      if (seq !== this.haProbeSeq) return;
      this.haProbe = {
        state: 'fail',
        detail: e instanceof Error ? e.message : String(e),
      };
      this.haSubtab = 'connection';
    }
  }

  /* ---- live REST API probe (ha_probe meta-op) ---------------------- */

  /** Same debounced auto-probe as the broker check, for the REST
      scan connection — fires on URL/token edits. */
  protected scheduleHaApiProbe(): void {
    if (this.haApiProbeTimer !== undefined) window.clearTimeout(this.haApiProbeTimer);
    const url = this.haUrl.trim();
    if (!/^https?:\/\//i.test(url)) {
      this.haApiProbe = { state: 'idle' };
      return;
    }
    this.haApiProbeTimer = window.setTimeout(() => void this.runHaApiProbe(), 700);
  }

  protected async runHaApiProbe(): Promise<void> {
    const seq = ++this.haApiProbeSeq;
    const url = this.haUrl.trim();
    const token = this.haToken;
    if (!/^https?:\/\//i.test(url)) {
      this.haApiProbe = { state: 'idle' };
      return;
    }
    this.haApiProbe = { state: 'testing' };
    try {
      const r = await probeHaApi(this.ctl, url, token);
      if (seq !== this.haApiProbeSeq) return; // a newer probe superseded this one
      this.haApiProbe = r.connected
        ? { state: 'ok', detail: r.detail, ms: r.elapsedMs }
        : { state: 'fail', detail: r.detail };
    } catch (e) {
      if (seq !== this.haApiProbeSeq) return;
      this.haApiProbe = {
        state: 'fail',
        detail: e instanceof Error ? e.message : String(e),
      };
    }
  }

  /** Devices-document entry point: instances are configured in the HA
      tab, but this keeps the old one-click onboarding path. */
  protected addHaBus(): void {
    if (!this.haInstances.length) {
      this.haInstName = 'Home Assistant';
      this.addHaInstance();
    }
    this.gotoActivity('configure', 'homeassistant');
  }

  protected removeHaBus(): void {
    void this.removeActiveHaInstance();
  }

  /** "+ Home Assistant bus" card — the add row for the discovery bus. */
  protected haBusAddRow(): TemplateResult {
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

  protected async haScan(): Promise<void> {
    const id = this.haActiveId;
    this.haScanning = true;
    this.haErr = '';
    if (id) this.patchHaSnapshot(id, { scanning: true, err: '' });
    try {
      const ents = await discoverHa(this.ctl, this.haUrl, this.haToken);
      if (id && id !== this.haActiveId) {
        this.patchHaSnapshot(id, { entities: ents, scanning: false, err: '', sel: new Set() });
      } else {
        this.haEntities = ents;
        this.haSel = new Set();
      }
      this.flash(`Home Assistant: ${ents.length} entities`);
    } catch (e) {
      const err = e instanceof Error ? e.message : String(e);
      if (id && id !== this.haActiveId) {
        this.patchHaSnapshot(id, { entities: undefined, scanning: false, err });
      } else {
        this.haEntities = undefined;
        this.haErr = err;
        this.haSubtab = 'connection';
      }
    } finally {
      if (!id || id === this.haActiveId) this.haScanning = false;
    }
  }

  protected haFiltered(): HaEntity[] {
    const q = this.haFilter.trim().toLowerCase();
    return (this.haEntities ?? []).filter(
      (e) =>
        (!this.haDomain || e.domain === this.haDomain) &&
        (!q || e.entity_id.toLowerCase().includes(q) || e.name.toLowerCase().includes(q)),
    );
  }

  protected toggleHaSel(id: string, on: boolean): void {
    const s = new Set(this.haSel);
    if (on) s.add(id);
    else s.delete(id);
    this.haSel = s;
  }

  protected toggleHaSigSel(key: string, on: boolean): void {
    const s = new Set(this.haSigSel);
    if (on) s.add(key);
    else s.delete(key);
    this.haSigSel = s;
  }

  /** PLC variables that can be exposed as new HA entities — the target
      POU's own interface (so the generated variable block resolves). */
  protected haSignalRows(pou: Pou): IfaceVar[] {
    return pou.interface.filter(
      (v) => v.kind === 'var' || v.kind === 'var_output' || v.kind === 'var_in_out',
    );
  }

  /** Auto-choose: one signal → FB_HaEntity; several → one FB_HaBridge
      group (single MQTT connection). */
  protected addHaBindings(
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
  protected ensurePouVar(pou: Pou, name: string, ty: string): string {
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

  protected uniqueHaInstance(net: Network, base: string): string {
    const used = new Set(net.blocks.map((b) => (b.instance ?? '').toUpperCase()));
    let k = 1;
    while (used.has(`${base}${k}`.toUpperCase())) k++;
    return `${base}${k}`;
  }

  /** Insert one FB_HaEntity for a binding. Bare by default: just the
      block, its primary pin(s) visible via pins_show — the user wires
      what they actually want. wireVars (the expose-existing-variable
      flow) additionally creates the variable blocks and wires. */
  protected addHaEntityBlock(
    b: HaBinding,
    pou?: Pou,
    brokerOverride?: HaBroker,
    pos?: { x: number; y: number },
    haInst?: string,
    wireVars = false,
  ): boolean {
    const p = pou ?? this.busDeviceTarget();
    if (!p) {
      this.flash('add a POU first — HA signals become blocks in a program');
      return false;
    }
    const ni = this.deviceTargetNet(p);
    const net = p.networks[ni]!;
    let nextId = nextNodeId(p);
    const allocId = () => nextId++;
    const baseY = pos?.y ?? this.deviceInsertBaseY(net);
    const baseX = pos?.x ?? 30;
    const inField =
      b.kind === 1 || b.kind === 2 ? 'BVal' : b.kind === 5 ? 'Txt' : 'Value';
    const outField =
      b.kind === 4
        ? 'Event'
        : b.kind === 6
          ? 'RxTxt'
          : b.kind === 7
            ? b.ty === 'BOOL'
              ? 'OutBVal'
              : b.ty.toUpperCase().startsWith('STRING')
                ? 'OutTxt'
                : 'OutValue'
            : b.kind === 1 || b.kind === 2
              ? 'OutBVal'
              : b.kind === 5
                ? 'OutTxt'
                : 'OutValue';
    /* the pin(s) a freshly inserted block presents: an input shows its
       state output, an output its desired-value input, a bidirectional
       signal both — exactly the "block with output only" shape for a
       plain input, and the first wire always has a visible target */
    const shown: string[] = [];
    if (b.direction === 'plc_to_ha' || b.direction === 'both') shown.push(inField);
    if (b.direction === 'ha_to_plc' || b.direction === 'both') shown.push(outField);
    const binding: HaBinding = wireVars ? { ...b, var: this.ensurePouVar(p, b.var, b.ty) } : b;
    const blk: Block = {
      id: allocId(),
      kind: 'fb',
      type_ref: 'FB_HaEntity',
      instance: this.uniqueHaInstance(net, 'ha'),
      pos: { x: baseX, y: baseY },
      params: haEntityParams(binding, brokerOverride ?? this.haBroker),
      exec_order: 0,
      negated: [],
      comment: `Home Assistant ${kindLabel(binding.kind)} — ${binding.name}`,
      /* instance association: lets propagateHaInstance rewrite the
         connection params of every block owned by an instance when its
         central configuration changes — the user edits the instance
         once, never twenty blocks. */
      hainst: haInst ?? this.haActiveId ?? undefined,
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
    this.commitPou(p);
    void this.attachLibSrc('homeassistant', 'ha_entity.st');
    this.save();
    this.flash(
      wireVars
        ? `added HA ${kindLabel(binding.kind)} — ${binding.name} (${binding.var})`
        : `added HA ${kindLabel(binding.kind)} — ${binding.name} — wire ${shown.join('/')} where the signal belongs`,
    );
    return true;
  }

  /** Insert several bindings as one inline-ST block driving a single
      FB_HaBridge, with every signal exposed as a pin. */
  protected addHaGroupBlock(
    bindings: HaBinding[],
    pou?: Pou,
    brokerOverride?: HaBroker,
    wireVars = false,
  ): boolean {
    const p = pou ?? this.busDeviceTarget();
    if (!p) {
      this.flash('add a POU first — HA signals become blocks in a program');
      return false;
    }
    const ni = this.deviceTargetNet(p);
    const net = p.networks[ni]!;
    let nextId = nextNodeId(p);
    const allocId = () => nextId++;
    const baseY = this.deviceInsertBaseY(net);
    const bs = wireVars
      ? bindings.map((b) => ({ ...b, var: this.ensurePouVar(p, b.var, b.ty) }))
      : bindings;
    const broker: HaBroker = {
      ...(brokerOverride ?? this.haBroker),
      haUrl: brokerOverride?.haUrl || this.haUrl,
      haToken: brokerOverride?.haToken || this.haToken,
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
        const vb: Block = {
          id: allocId(),
          kind: 'variable',
          type_ref: '',
          role: pin.kind === 'var_output' ? 'out' : 'in',
          name: b.var,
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
    this.commitPou(p);
    void this.attachLibSrc('homeassistant', 'ha_bridge.st');
    this.save();
    this.flash(`added Home Assistant group — ${bs.length} signals`);
    return true;
  }

  protected haAutoKind(ty: string): number {
    return ty.toUpperCase() === 'BOOL' ? 1 : ty.toUpperCase().startsWith('STRING') ? 5 : 0;
  }

  protected exposeHaVar(pou: Pou, v: IfaceVar): void {
    const kind = this.haSignalKind >= 0 ? this.haSignalKind : this.haAutoKind(v.type);
    const b = signalBinding(
      v.name,
      v.type,
      kind,
      this.haSignalName.trim() || undefined,
      this.haSignalUnit.trim() || undefined,
      this.haSignalDevCls.trim() || undefined,
      0,
      kind === 3 ? 100 : 0,
      kind === 3 ? 1 : 0,
    );
    this.addHaBindings([b], pou, undefined, undefined, undefined, true);
  }

  protected exposeHaSelected(pou: Pou): void {
    const rows = this.haSignalRows(pou).filter((v) => this.haSigSel.has(v.name));
    if (!rows.length) return;
    const bindings = rows.map((v) => {
      const kind = this.haSignalKind >= 0 ? this.haSignalKind : this.haAutoKind(v.type);
      return signalBinding(
        v.name,
        v.type,
        kind,
        this.haSignalName.trim() || undefined,
        this.haSignalUnit.trim() || undefined,
        this.haSignalDevCls.trim() || undefined,
        0,
        kind === 3 ? 100 : 0,
        kind === 3 ? 1 : 0,
      );
    });
    this.addHaBindings(bindings, pou, undefined, undefined, undefined, true);
    this.haSigSel = new Set();
  }

  /** Create a new POU variable and expose it as an HA entity. */
  protected createHaSignal(pou: Pou): void {
    const name = this.haNewName.trim();
    if (!name) {
      this.flash('enter a signal name');
      return;
    }
    const vName = this.ensurePouVar(pou, name, this.haNewType);
    const v = pou.interface.find((x) => x.name === vName);
    if (!v) return;
    this.exposeHaVar(pou, v);
    this.haNewName = '';
  }

  /** Target POU for HA insertion in the Configure tab. Unlike the
      Devices document there is no open editor context, so the explicit
      target selector wins. */
  protected haTargetPou(): Pou | undefined {
    return (
      this.project.fbd.pous.find((p) => p.id === this.devTargetPou) ??
      this.project.fbd.pous.find((p) => p.kind === 'program') ??
      this.project.fbd.pous[0]
    );
  }

  protected haTargetPicker(pou?: Pou): TemplateResult {
    return html`
      <div class="plc-ha-target">
        <span class="plc-dim">target POU for FBD insertion</span>
        <select
          title="target POU — newly inserted HA blocks land in this program's FBD network"
          @change=${(e: Event) => {
            this.devTargetPou = (e.target as HTMLSelectElement).value;
            sessionStorage.setItem('plc.devTarget', this.devTargetPou);
          }}
        >
          ${this.project.fbd.pous.map(
            (p) => html`<option value=${p.id} ?selected=${p.id === pou?.id}>${p.name}</option>`,
          )}
        </select>
      </div>
    `;
  }

  /** Broker config for an instance. The active instance uses the live
      working copy; inactive catalog inserts use that instance's saved
      connection plus its session token. */
  protected haBrokerForInstance(id: string): HaBroker {
    const inst = this.haInstances.find((i) => i.id === id);
    if (!inst) return { ...this.haBroker, haUrl: this.haUrl, haToken: this.haToken };
    if (id === this.haActiveId)
      return { ...this.haBroker, haUrl: this.haUrl, haToken: this.haToken };
    return {
      ...inst.broker,
      haUrl: inst.url,
      haToken: this.haSnapshots.get(id)?.token ?? sessionStorage.getItem(haTokenKey(id)) ?? '',
    };
  }

  protected addHaCatalogSignal(
    role: 'input' | 'output',
    binding: HaBinding,
    addToFbd: boolean,
    pou: Pou,
    instanceId?: string,
    pos?: { x: number; y: number },
  ): void {
    const instance = instanceId || this.haActiveId || 'default';
    this.project.haSignals = [...(this.project.haSignals ?? []), { instance, role, binding }];
    if (addToFbd) {
      this.addHaBindings([binding], pou, this.haBrokerForInstance(instance), pos, instance);
    } else {
      this.save();
      this.flash(
        `added ${binding.name} to the ${role} catalog — use + FBD when the logic should own it`,
      );
    }
  }

  protected removeHaCatalogSignal(ix: number): void {
    const rows = [...(this.project.haSignals ?? [])];
    rows.splice(ix, 1);
    this.project.haSignals = rows;
    this.save();
    this.requestUpdate();
  }

  /** Create a new HA-controlled input entity definition. Switch is the
      common case (an HA dashboard switch commanding PLC logic); number,
      text, button, and event cover the other HA→PLC channel kinds. */
  protected createHaInput(pou: Pou): void {
    const label = this.haInputName.trim();
    if (!label) {
      this.flash('enter an input name');
      return;
    }
    const kind = this.haInputKind;
    const varName = identFrom(label);
    const b = signalBinding(varName, tyForKind(kind), kind, label);
    b.direction = inputDirection(kind, this.haInputBidir);
    if (this.haInputBidir) b.bidirectional = true;
    this.addHaCatalogSignal('input', b, this.haInputAddFbd, pou);
    this.haInputName = '';
  }

  /** Create one of the two PLC→HA output entity shapes HA supports in
      this integration: numeric sensor or boolean binary_sensor. */
  protected createHaOutput(pou: Pou): void {
    const label = this.haOutputName.trim();
    if (!label) {
      this.flash('enter an output name');
      return;
    }
    const kind = this.haOutputKind === 1 ? 1 : 0;
    const varName = identFrom(label);
    const b = signalBinding(
      varName,
      tyForKind(kind),
      kind,
      label,
      this.haSignalUnit.trim() || undefined,
      this.haSignalDevCls.trim() || undefined,
    );
    this.addHaCatalogSignal('output', b, this.haOutputAddFbd, pou);
    this.haOutputName = '';
  }

  protected insertHaCatalogSignal(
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
  protected haScanByInstance(): Record<string, { entities?: HaEntity[]; scanning: boolean; err: string }> {
    const out: Record<string, { entities?: HaEntity[]; scanning: boolean; err: string }> = {};
    for (const [id, snap] of this.haSnapshots) {
      if (snap.entities?.length || snap.scanning || snap.err)
        out[id] = { entities: snap.entities, scanning: snap.scanning, err: snap.err };
    }
    return out;
  }

  /** Scan an arbitrary instance (not necessarily the active tab's)
      into its snapshot — the FBD canvas signal picker scans in place
      through this.  Uses the instance's saved URL plus its session
      token; active-instance scans refresh the live working copy too. */
  protected async scanHaInstance(id: string): Promise<void> {
    const inst = this.haInstances.find((i) => i.id === id);
    if (!inst) return;
    const broker = this.haBrokerForInstance(id);
    this.patchHaSnapshot(id, { scanning: true, err: '' });
    this.requestUpdate();
    try {
      const ents = await discoverHa(this.ctl, broker.haUrl, broker.haToken);
      this.patchHaSnapshot(id, { entities: ents, scanning: false, err: '', sel: new Set() });
      if (id === this.haActiveId) {
        this.haEntities = ents;
        this.haSel = new Set();
      }
      this.flash(`Home Assistant: ${ents.length} entities`);
    } catch (e) {
      const err = e instanceof Error ? e.message : String(e);
      this.patchHaSnapshot(id, { entities: undefined, scanning: false, err });
      if (id === this.haActiveId) {
        this.haEntities = undefined;
        this.haErr = err;
      }
    }
    this.requestUpdate();
  }

  /** FBD canvas `ha-scan`: scan the dialog's instance in place. */
  protected onFbdHaScan(e: CustomEvent): void {
    const id = (e.detail as { instance?: string })?.instance;
    if (id) void this.scanHaInstance(id);
  }

  /** FBD canvas `ha-insert`: the dialog resolved the user's pick, the
      IDE owns the actual insertion — broker params per instance, POU
      variable declaration, catalog bookkeeping, library attachment.
      No explicit target POU: busDeviceTarget() prefers the open
      editor's POU, which is exactly the canvas the dialog was opened
      from. */
  protected onFbdHaInsert(e: CustomEvent): void {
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
      const pou = this.busDeviceTarget();
      if (!pou) {
        this.flash('add a POU first — HA signals become blocks in a program');
        return;
      }
      this.addHaCatalogSignal(d.role, d.binding, true, pou, d.instance, pos);
    }
  }
}
