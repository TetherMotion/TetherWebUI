/** composition layer: EtherCAT bus artifacts, scans, topology and endpoint tree. */
import { html, nothing, TemplateResult } from 'lit';
import {
  busSegments,
  endpointKey,
  mkDiscoveredDeviceEx,
  parseBusTopology,
  projectIoBindingsEx,
  type DiscoveredDeviceSpec,
} from '../deploymap';
import type { BusArtifact, BusDraft } from './types';
import { ctlErrText } from '../ctl';
import type { TetherPlcIde } from '../plc-ide';

export class BusMgmtCtl {
  constructor(private host: TetherPlcIde) {}
  /* forward composition contracts — later layers implement these
     members; the abstract declarations keep cross-layer calls typed. */

  async refreshBus(): Promise<void> {
    try {
      const r = await fetch(`${this.host.ctl.url}/bus`);
      if (!r.ok) return;
      this.host.busData = (await r.json()) as typeof this.host.busData;
      this.host.requestUpdate();
    } catch {
      /* backend down — leave stale/empty state */
    }
  }

  /** `iface_list` meta-op — host NICs for the raw-NIC select. Applies the
      sole-physical-NIC auto-pick (same rule the Tether examples use) as
      the transport default only while the user hasn't picked one. */
  async refreshIfaces(): Promise<void> {
    this.host.busIfacesFetched = true;
    try {
      const r = await this.host.ctl.meta<{
        ifaces: { name: string; kind: string; state: string; mac: string; mtu: string }[];
        auto: string;
        raw_capable?: boolean;
      }>('iface_list');
      this.host.busIfaces = r.ifaces ?? [];
      this.host.busIfaceAuto = r.auto ?? '';
      this.host.busRawCapable = r.raw_capable ?? null;
      this.host.busIfaceErr = '';
    } catch (e) {
      /* no backend or op missing — UDP stays the default, NIC input
         falls back to free text */
      this.host.busIfaceErr = `NIC list unavailable (${ctlErrText(e)}) — enter the interface name`;
    }
    this.host.requestUpdate();
  }

  /* ---------------- multi-bus manager ---------------- */

  /** Draft for one bus's link editor — created lazily. Key '' is the
      default (root) bus, '*' the "add bus" form, otherwise the bus
      name. */
  busDraft(name: string): BusDraft {
    let d = this.host.busDrafts.get(name);
    if (!d) {
      d = {
        name,
        link: '',
        peer: '127.0.0.1',
        port: 34980,
        iface: '',
        hz: 500,
        ifaceCustom: false,
        scanBusy: false,
        log: '',
        primed: false,
      };
      this.host.busDrafts.set(name, d);
    }
    return d;
  }

  /** Draft prefilled once from a GET /bus entry's saved link config. */
  busDraftFor(b: BusArtifact): BusDraft {
    const d = this.busDraft(b.name === 'default' ? '' : b.name);
    if (!d.primed) {
      d.primed = true;
      if (b.kind === 'raw' || b.kind === 'udp') d.link = b.kind;
      if (b.peer) d.peer = b.peer;
      if (b.port) d.port = b.port;
      if (b.iface) d.iface = b.iface;
      if (b.hz) d.hz = b.hz;
    }
    return d;
  }

  /** Effective transport for a draft — '' resolves like the old
      single-bus default: raw when the sole-physical-NIC auto-pick
      exists, else UDP. */
  busLinkOf(d: BusDraft): 'udp' | 'raw' {
    return d.link || (this.host.busIfaceAuto ? 'raw' : 'udp');
  }

  /** The default (root) bus card — unqualified endpoints, artifacts
      in simdir directly. Can be configured + pump-managed like any
      named bus ('default' in buses.json). */
  busDefaultCard(): TemplateResult | typeof nothing {
    const def = (this.host.busData?.buses ?? []).find((b) => b.name === 'default');
    const d = def ? this.busDraftFor(def) : this.busDraft('');
    const managed = def?.configured !== false && !!def;
    const hasArtifacts = !!(this.host.busData?.topology || this.host.busData?.fleet || this.host.busData?.bus);
    if (!def && !hasArtifacts) return nothing;
    return html` <div class="plc-buscard">
      <div class="plc-buscard-h">
        <b>default</b>
        <span class="plc-dim">
          root bus — endpoints unqualified ·
          ${hasArtifacts ? 'artifacts present' : 'no artifacts yet'}
        </span>
        ${def ? this.busStatusChip(def) : nothing}
        <span class="plc-ops" style="margin-left:auto">
          <button
            class="chip-btn"
            title="persist the link fields as the default bus config (buses.json)"
            @click=${() => void this.onBusSave('default', d)}
          >
            save
          </button>
          ${
            managed
              ? html` <button
                    class="chip-btn"
                    ?disabled=${!!def?.running}
                    title="start the managed tplc-ec-pump for the default bus"
                    @click=${() => void this.onBusStartStop('default', true)}
                  >
                    ▶ start
                  </button>
                  <button
                    class="chip-btn"
                    ?disabled=${!def?.running}
                    title="stop the managed pump"
                    @click=${() => void this.onBusStartStop('default', false)}
                  >
                    ■ stop
                  </button>`
              : nothing
          }
          ${
            def || hasArtifacts
              ? html`<button
                  class="chip-btn"
                  title="remove the default bus — stops its pump and deletes root bus artifacts"
                  @click=${() => void this.onBusDelete('default')}
                >
                  remove
                </button>`
              : nothing
          }
        </span>
      </div>
      ${this.busLinkFields(d)}
      <div class="plc-ops">
        <button
          class="chip-btn"
          title="run tplc-ec-pump --scan against the selected link into the root simdir"
          ?disabled=${d.scanBusy}
          @click=${() => void this.onBusScanFor(d)}
        >
          ${d.scanBusy ? 'scanning…' : 'scan bus'}
        </button>
        <button
          class="chip-btn"
          title="reload bus artifacts and the host NIC list"
          @click=${() => {
            void this.refreshBus();
            void this.refreshIfaces();
          }}
        >
          refresh
        </button>
      </div>
      ${d.log ? html`<pre class="plc-dim plc-simlog">${d.log}</pre>` : nothing}
      ${this.busTree('', this.host.busData?.topology)}
    </div>`;
  }

  /** Running/stopped/exited chip for a managed bus — plus the wire
      health from the pump's heartbeat. "running" alone means nothing:
      the process can be alive while outputs rot in files. What the
      user needs is "is the wire exchanging", so a live pump with a
      dead wire reads as the warning it is. */
  busStatusChip(b: BusArtifact): TemplateResult {
    const wire = this.wireChip(b);
    if (b.running)
      return html`<span class="plc-busstat plc-busstat-run" title="pump pid ${b.pid ?? '?'}">
        ● running${b.pid ? html` <span class="plc-dim">pid ${b.pid}</span>` : nothing}${wire}
      </span>`;
    if (b.exit !== undefined)
      return html`<span
        class="plc-busstat plc-busstat-exit"
        title=${b.logtail ? `pump exited:\n${b.logtail}` : `pump exited — see <simdir>/${b.name}/pump.log`}
        >exited ${b.exit}${wire}</span
      >`;
    return html`<span class="plc-busstat">stopped${wire}</span>`;
  }

  /** Wire-health chip driven by the pump's .state heartbeat — the
      only signal that actually proves frames reach hardware. Absent
      on stopped sim buses is normal; absent/stale on a running raw
      bus is the failure mode that used to be invisible. */
  wireChip(b: BusArtifact): TemplateResult | typeof nothing {
    if (!b.wire || b.wire === 'absent') return nothing;
    if (b.wire === 'live') {
      const st = b.state;
      const detail = st
        ? `${st.cycles ?? 0} cycles · ${st.errors ?? 0} errors · ${st.hz ?? '?'} Hz` +
          (st.stall_events
            ? ` · ${st.stall_events} host stall(s), worst gap ${((st.stall_gap_ns_max ?? 0) / 1e6).toFixed(1)} ms`
            : '')
        : 'heartbeat live';
      return html`<span
        class="plc-busstat plc-busstat-wire"
        title="pump heartbeat is fresh — cyclic frames are flowing on the wire. ${detail}"
        >⚡ ${st?.errors ? html`<b>${st.errors} err</b>` : 'live'}</span
      >`;
    }
    const why =
      b.wire === 'stale'
        ? 'heartbeat is seconds old — exchange may have stopped'
        : 'heartbeat is dead — outputs are NOT reaching hardware, no matter what the I/O image shows';
    return html`<span
      class="plc-busstat plc-busstat-wirebad"
      title=${why}
      >⚠ wire ${b.wire}</span
    >`;
  }

  /** One named-bus card: link summary + pump status, editable link
      fields (scan tests them, save persists them as the bus config),
      lifecycle buttons, and that bus's terminal tree with
      bus-qualified endpoints. */
  busCard(b: BusArtifact): TemplateResult {
    const d = this.busDraftFor(b);
    const managed = b.configured !== false;
    const linkDesc =
      b.kind === 'raw'
        ? `raw ${b.iface ?? ''}`
        : b.kind === 'udp'
          ? `udp ${b.peer ?? ''}:${b.port ?? ''}`
          : '';
    return html` <div class="plc-buscard">
      <div class="plc-buscard-h">
        <b>${b.name}</b>
        <span class="plc-dim">
          ${linkDesc}${b.hz ? ` · ${b.hz} Hz` : ''} · endpoints
          <code>${b.name}/&lt;endpoint&gt;</code>
        </span>
        ${this.busStatusChip(b)}
        ${
          managed
            ? nothing
            : html`<span
                class="plc-warn"
                title="artifact dir without a buses.json config — save the link fields to adopt it"
                >unmanaged</span
              >`
        }
        <span class="plc-ops" style="margin-left:auto">
          <button
            class="chip-btn"
            title="persist the link fields as this bus's config (buses.json) — restarts the pump when running"
            @click=${() => void this.onBusSave(b.name, d)}
          >
            save
          </button>
          ${
            managed
              ? html` <button
                    class="chip-btn"
                    ?disabled=${!!b.running}
                    title="start the managed tplc-ec-pump for this bus"
                    @click=${() => void this.onBusStartStop(b.name, true)}
                  >
                    ▶ start
                  </button>
                  <button
                    class="chip-btn"
                    ?disabled=${!b.running}
                    title="stop the managed pump"
                    @click=${() => void this.onBusStartStop(b.name, false)}
                  >
                    ■ stop
                  </button>
                  <button
                    class="chip-btn"
                    title="remove the bus config — the pump stops and <simdir>/${b.name}/ artifacts stay"
                    @click=${() => void this.onBusDelete(b.name)}
                  >
                    remove
                  </button>`
              : nothing
          }
        </span>
      </div>
      ${this.busLinkFields(d)}
      <div class="plc-ops">
        <button
          class="chip-btn"
          title="run tplc-ec-pump --scan on this bus's link — artifacts land in <simdir>/${b.name}/"
          ?disabled=${d.scanBusy}
          @click=${() => void this.onBusScanFor(d)}
        >
          ${d.scanBusy ? 'scanning…' : 'scan bus'}
        </button>
        ${
          b.running
            ? html`<span class="plc-dim">pump pid ${b.pid ?? ''} — artifacts refresh live</span>`
            : nothing
        }
      </div>
      ${d.log ? html`<pre class="plc-dim plc-simlog">${d.log}</pre>` : nothing}
      ${
        !b.running && b.logtail
          ? html`<pre class="plc-warn plc-simlog" style="white-space:pre-wrap">${b.logtail}</pre>`
          : nothing
      }
      ${this.busTree(b.name, b.topology ?? '')}
      ${
        b.fleet || b.bus
          ? html`<details class="plc-busraw">
              <summary class="plc-dim">raw artifacts — .fleet · .bus</summary>
              ${b.fleet ? html`<pre class="plc-dim plc-simlog">${b.fleet}</pre>` : nothing}
              ${b.bus ? this.host.haCtl.busCatalogTable(b.bus) : nothing}
            </details>`
          : nothing
      }
    </div>`;
  }

  /** "+ bus" row — name + link fields + hz, saved via bus_save. A
      matching artifact dir is adopted (becomes managed). */
  busAddRow(): TemplateResult {
    const d = this.busDraft('*');
    const name = this.host.busNewName.trim();
    const nameOk = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,31}$/.test(name);
    return html` <div class="plc-buscard plc-buscard-new">
      <div class="plc-buscard-h">
        <b>+ bus</b>
        <span class="plc-dim">
          another NIC or UDP peer — its own pump process and endpoint namespace
        </span>
      </div>
      <div class="plc-ops plc-buslink">
        <input
          class="fbd-in"
          style="width:120px"
          placeholder="bus name"
          title="bus name — endpoints become pdo=<name>/<endpoint>; 'default' is the root bus"
          .value=${this.host.busNewName}
          @input=${(e: Event) => {
            this.host.busNewName = (e.target as HTMLInputElement).value;
            this.host.requestUpdate();
          }}
        />
        ${this.busLinkFields(d)}
        <button
          class="chip-btn"
          ?disabled=${!nameOk}
          title=${
            nameOk
              ? `save the bus config — 'default' is the unqualified root bus`
              : 'bus name: 1-32 chars of [A-Za-z0-9_.-]'
          }
          @click=${() => void this.onBusSaveNew()}
        >
          add bus
        </button>
      </div>
      ${d.log ? html`<pre class="plc-dim plc-simlog">${d.log}</pre>` : nothing}
    </div>`;
  }

  /** Project endpoints claimed by device blocks but present on no
      bus — the cross-bus version of the old per-tree stale list. */
  staleEndpointBlock(): TemplateResult | typeof nothing {
    const claimed = this.deviceEndpointMap();
    if (!claimed.size) return nothing;
    const stale = [...claimed.entries()].filter(([k]) => !this.endpointOnBus(k));
    if (!stale.length) return nothing;
    return html`<h4 class="plc-warn">${stale.length} project endpoint(s) not on any bus</h4>
      ${stale.map(
        ([ep, ref]) =>
          html`<div class="plc-busterm plc-busterm-stale">
            <span class="plc-warn">⚠</span>
            <code>${ep}</code>
            <span class="plc-dim">claimed by ${ref.pouName}</span>
            <button
              class="chip-btn"
              title="open the block claiming this endpoint"
              @click=${() => this.host.haCtl.jumpToDevice(ref)}
            >
              open
            </button>
          </div>`,
      )}`;
  }

  /** Every endpoint key present on any bus — unqualified for the
      default bus, '<bus>/<key>' for named buses. */
  allBusEndpointKeys(): Set<string> {
    const s = new Set<string>();
    const add = (topo: string | null | undefined, prefix: string) => {
      for (const sl of parseBusTopology(topo ?? ''))
        if (sl.key) s.add(prefix ? `${prefix}/${sl.key}` : sl.key);
    };
    add(this.host.busData?.topology, '');
    for (const b of this.host.busData?.buses ?? []) if (b.name !== 'default') add(b.topology, b.name);
    return s;
  }

  /** true when a project endpoint names a key present on some bus.
      Unqualified claims also match a named bus's key — the same
      catalog-add-before-naming case `endpointClaim` recognizes. */
  endpointOnBus(ep: string): boolean {
    const keys = this.allBusEndpointKeys();
    if (keys.has(ep)) return true;
    return !ep.includes('/') && [...keys].some((k) => k.endsWith(`/${ep}`));
  }

  /** Bus topology entries for tree rendering — the default bus first
      (unqualified), then each named bus (prefix = bus name). The
      'default' config's artifacts are the root fields, already
      covered, so it's skipped here. */
  busTopologyEntries(): {
    name: string;
    prefix: string;
    topology?: string | null | undefined;
  }[] {
    const out: { name: string; prefix: string; topology?: string | null | undefined }[] = [
      { name: 'default', prefix: '', topology: this.host.busData?.topology },
    ];
    for (const b of this.host.busData?.buses ?? [])
      if (b.name !== 'default') out.push({ name: b.name, prefix: b.name, topology: b.topology });
    return out;
  }

  discoveredDeviceSpecs(): DiscoveredDeviceSpec[] {
    const out: DiscoveredDeviceSpec[] = [];
    const seen = new Set<string>();
    const bindings = projectIoBindingsEx(this.host.project);
    for (const be of this.busTopologyEntries()) {
      if (!be.topology) continue;
      for (const slave of parseBusTopology(be.topology)) {
        const spec = mkDiscoveredDeviceEx(bindings, slave);
        if (!spec?.endpoint) continue;
        if (be.prefix) spec.endpoint = `${be.prefix}/${spec.endpoint}`;
        if (seen.has(spec.endpoint)) continue;
        seen.add(spec.endpoint);
        out.push(spec);
      }
    }
    return out;
  }

  /** Link picker fields shared by every bus card — transport seg
      (EtherCAT/UDP vs raw NIC), transport fields, cycle rate. */
  busLinkFields(d: BusDraft): TemplateResult {
    const link = this.busLinkOf(d);
    const seg = (v: 'udp' | 'raw', label: string, title: string) =>
      html` <button
        class="chip-btn ${link === v ? 'active' : ''}"
        title=${title}
        @click=${() => {
          d.link = v;
          this.host.requestUpdate();
        }}
      >
        ${label}
      </button>`;
    return html` <div class="plc-ops plc-buslink">
      ${seg('udp', 'EtherCAT/UDP', 'UDP datagrams carrying Ethernet frames — no raw-socket privileges needed (slave-chain emulator, remote labs)')}
      ${seg('raw', 'raw NIC', 'AF_PACKET master on a physical NIC — the real EtherCAT path (needs CAP_NET_RAW / runec)')}
      ${link === 'udp' ? this.busUdpFields(d) : this.busRawFields(d)}
      <input
        class="fbd-in"
        style="width:56px"
        type="number"
        min="1"
        title="pump cycle rate (Hz)"
        .value=${String(d.hz)}
        @input=${(e: Event) => (d.hz = Math.max(1, parseInt((e.target as HTMLInputElement).value, 10) || 500))}
      />
      <span class="plc-dim" style="align-self:center">Hz</span>
    </div>`;
  }

  busUdpFields(d: BusDraft): TemplateResult {
    /* the default bus keeps the historical id — named buses suffix */
    const dlId = d.name ? `plc-bus-peers-${d.name}` : 'plc-bus-peers';
    return html` <input
        class="fbd-in"
        style="width:110px"
        list=${dlId}
        title="UDP peer hosting the slave chain"
        placeholder="peer"
        .value=${d.peer}
        @input=${(e: Event) => (d.peer = (e.target as HTMLInputElement).value)}
      />
      <datalist id=${dlId}>
        <option value="127.0.0.1"></option>
        <option value="::1"></option>
        ${this.host.busPeerRecent.map((p) => html`<option value=${p}></option>`)}
      </datalist>
      <input
        class="fbd-in"
        style="width:70px"
        title="UDP port"
        type="number"
        .value=${String(d.port)}
        @input=${(e: Event) => (d.port = parseInt((e.target as HTMLInputElement).value, 10) || 34980)}
      />`;
  }

  busRawFields(d: BusDraft): TemplateResult {
    const capWarn =
      this.host.busRawCapable === false
        ? html`<span
            class="plc-warn"
            style="align-self:center;cursor:help"
            title=${'raw EtherCAT (AF_PACKET) needs CAP_NET_RAW. Options: (a) install runec (github.com/ulikoehler/runec) — scans auto-elevate once it is on PATH; (b) run tplc serve via sudo; (c) sudo setcap cap_net_raw+ep tplc-ec-pump; or use EtherCAT/UDP'}
          >
            ⚠ no CAP_NET_RAW
          </span>`
        : nothing;
    const ifs = this.host.busIfaces;
    const iface = d.iface || this.host.busIfaceAuto;
    if (!ifs?.length || d.ifaceCustom)
      return html`${capWarn}<input
          class="fbd-in"
          style="width:110px"
          title="raw NIC name (e.g. enp3s0)"
          placeholder="iface"
          .value=${iface}
          @input=${(e: Event) => (d.iface = (e.target as HTMLInputElement).value)}
        />${
          ifs?.length
            ? html`<button
                class="chip-btn"
                title="back to detected NICs"
                @click=${() => {
                  d.ifaceCustom = false;
                  this.host.requestUpdate();
                }}
              >
                list
              </button>`
            : this.host.busIfaceErr
              ? html`<span class="plc-dim plc-busiface-err" title=${this.host.busIfaceErr}
                  >NIC list unavailable — manual entry</span
                >`
              : nothing
        }`;
    const opt = (i: (typeof ifs)[number]) =>
      html`<option value=${i.name} ?selected=${i.name === iface}>
        ${i.name} · ${i.kind} · ${i.state}${i.name === this.host.busIfaceAuto ? ' · auto' : ''} ·
        ${i.mac}
      </option>`;
    const phys = ifs.filter((i) => i.kind === 'ethernet' || i.kind === 'wireless');
    const virt = ifs.filter((i) => i.kind !== 'ethernet' && i.kind !== 'wireless');
    return html`${capWarn}<select
        class="fbd-in"
        title="raw NIC — AF_PACKET EtherCAT master"
        @change=${(e: Event) => {
          const v = (e.target as HTMLSelectElement).value;
          if (v === '__custom') d.ifaceCustom = true;
          else d.iface = v;
          this.host.requestUpdate();
        }}
      >
        <option value="" ?selected=${!iface}>pick NIC…</option>
        ${phys.length ? html`<optgroup label="physical">${phys.map(opt)}</optgroup>` : nothing}
        ${virt.length ? html`<optgroup label="virtual">${virt.map(opt)}</optgroup>` : nothing}
        <option value="__custom">other…</option>
      </select>`;
  }

  /** bus_scan for one bus's draft — named buses write into
      <simdir>/<name>/, the default bus into simdir root. */
  async onBusScanFor(d: BusDraft): Promise<void> {
    const link = this.busLinkOf(d);
    const busName = d.name === '*' ? this.host.busNewName.trim() : d.name;
    if (d.name === '*' && !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,31}$/.test(busName)) {
      d.log = 'scan needs a valid bus name first (or save the bus, then scan from its card)';
      this.host.requestUpdate();
      return;
    }
    const busParam = busName && busName !== 'default' ? busName : undefined;
    if (link === 'raw' && !(d.iface || this.host.busIfaceAuto).trim()) {
      d.log = 'pick an interface first (or switch to EtherCAT/UDP)';
      this.host.requestUpdate();
      return;
    }
    d.scanBusy = true;
    d.log = '';
    this.host.requestUpdate();
    try {
      const r = await this.host.ctl.meta<{
        exit: number;
        stderr: string;
        stdout?: string;
        timed_out?: boolean;
        fleet: string;
      }>('bus_scan', {
        ...(busParam ? { bus: busParam } : {}),
        ...(link === 'raw'
          ? { iface: (d.iface || this.host.busIfaceAuto).trim() }
          : { peer: d.peer, port: d.port }),
      });
      d.log = [r.stdout?.trim(), r.stderr?.trim()].filter(Boolean).join('\n');
      if (r.exit !== 0 && !r.timed_out)
        d.log += `${d.log ? '\n' : ''}(scan exited ${r.exit} — EtherCAT discovery needs a live bus or UDP slave chain)`;
      if (link === 'udp' && d.peer.trim() && !this.host.busPeerRecent.includes(d.peer.trim())) {
        this.host.busPeerRecent = [d.peer.trim(), ...this.host.busPeerRecent].slice(0, 6);
      }
      await this.refreshBus();
    } catch (e) {
      d.log = `bus scan failed: ${ctlErrText(e)}`;
    } finally {
      d.scanBusy = false;
      this.host.requestUpdate();
    }
  }

  /** bus_save — persist a bus config; '' maps to the 'default' root
      bus. Restarts a running pump automatically when the link changed. */
  async onBusSave(name: string, d: BusDraft): Promise<void> {
    const link = this.busLinkOf(d);
    const busName = name === '' ? 'default' : name;
    try {
      await this.host.ctl.meta('bus_save', {
        name: busName,
        kind: link,
        ...(link === 'raw'
          ? { iface: (d.iface || this.host.busIfaceAuto).trim() }
          : { peer: d.peer.trim(), port: d.port }),
        hz: d.hz,
      });
      this.host.flash(`bus '${busName}' saved`);
      await this.refreshBus();
    } catch (e) {
      d.log = `save failed: ${ctlErrText(e)}`;
      this.host.requestUpdate();
    }
  }

  /** Add-bus form submit — validates the name then saves. */
  async onBusSaveNew(): Promise<void> {
    const name = this.host.busNewName.trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,31}$/.test(name)) {
      this.busDraft('*').log = 'bus name: 1-32 chars of [A-Za-z0-9_.-]';
      this.host.requestUpdate();
      return;
    }
    await this.onBusSave(name, this.busDraft('*'));
    this.host.busNewName = '';
  }

  async onBusStartStop(name: string, start: boolean): Promise<void> {
    try {
      await this.host.ctl.meta(start ? 'bus_start' : 'bus_stop', { name });
      this.host.flash(start ? `bus '${name}' starting` : `bus '${name}' stopping`);
    } catch (e) {
      this.host.flash(`${start ? 'start' : 'stop'} failed: ${ctlErrText(e)}`);
    }
    await this.refreshBus();
  }

  async onBusDelete(name: string): Promise<void> {
    try {
      await this.host.ctl.meta('bus_delete', { name });
      this.host.flash(`bus '${name}' removed`);
    } catch (e) {
      this.host.flash(`remove failed: ${ctlErrText(e)}`);
    }
    await this.refreshBus();
  }

  /** Device blocks in the project claiming a bus endpoint — the
      project↔bus diff base for mapped/conflict badges and the
      "add" buttons. */
  deviceEndpointMap(): Map<string, { pouId: string; pouName: string; net: number }> {
    const m = new Map<string, { pouId: string; pouName: string; net: number }>();
    for (const pou of this.host.project.fbd.pous)
      pou.networks.forEach((net, i) => {
        for (const b of net.blocks)
          if (b.kind === 'device' && b.endpoint)
            m.set(b.endpoint, { pouId: pou.id, pouName: pou.name, net: i });
      });
    return m;
  }

  /** The device block claiming `ep`, if any. Exact matches win; a
      bus-qualified endpoint also claims an unqualified block with the
      same key when the root bus does not own that key — that is a
      terminal added from the offline catalog/palette before the bus
      was named, not a second physical terminal. A block qualified with
      a *different* bus is deliberately not a match. */
  endpointClaim(ep: string): { pouId: string; pouName: string; net: number } | undefined {
    const map = this.deviceEndpointMap();
    const exact = map.get(ep);
    if (exact) return exact;
    if (!ep.includes('/')) return undefined;
    const key = endpointKey(ep);
    if (this.allBusEndpointKeys().has(key)) return undefined;
    return map.get(key);
  }

  /** .topology → segmented bus tree for ONE bus: EK1100 groups =
      physical locations, terminals show channels/endpoint/coverage
      and add themselves as device blocks in one click. @p prefix is
      the bus name ('' for the default bus) — device endpoints are
      stored bus-qualified as '<bus>/<endpoint>'. */
  busTree(prefix = '', topology?: string | null): TemplateResult | typeof nothing {
    const text = topology ?? this.host.busData?.topology;
    if (!text) return nothing;
    const slaves = parseBusTopology(text);
    if (!slaves.length) return html`<pre class="plc-dim plc-simlog">${text}</pre>`;

    const qual = (k: string) => (prefix && k ? `${prefix}/${k}` : k);
    const segs = busSegments(slaves);
    const unmapped = segs
      .flatMap((g) => g.terminals)
      .filter((t) => t.key && !this.endpointClaim(qual(t.key)) && t.supported !== false);

    return html`
      <h4>
        bus ${prefix || 'default'}
        <span class="plc-dim">${slaves.length} slave(s) · ${segs.length} segment(s)</span>
        ${
          unmapped.length > 1
            ? html`<button
                class="chip-btn"
                title="create device blocks for every unmapped terminal — auto %I/%Q allocation + PDO endpoint"
                @click=${() => this.host.haCtl.addAllBusDevices(unmapped, undefined, prefix)}
              >
                + add ${unmapped.length} unmapped
              </button>`
            : nothing
        }
      </h4>
      ${segs.map(
        (seg) => html`
          <div class="plc-busseg">
            <h5 class="plc-busseg-h">
              ${
                seg.coupler
                  ? html`◆ ${seg.coupler.part || 'EK1100'} — segment ${seg.idx}
                      <span class="plc-dim"
                        >${seg.coupler.key ?? ''}${seg.coupler.name ? ` · ${seg.coupler.name}` : ''}</span
                      >`
                  : html`◇ no coupler — chain head`
              }
            </h5>
            ${
              seg.terminals.length
                ? seg.terminals.map((t) => this.host.devicesInsertCtl.busTermRow(t, undefined, prefix))
                : html`<div class="plc-dim plc-busterm">no terminals</div>`
            }
          </div>
        `,
      )}
    `;
  }

  /** Libraries that model external entities/devices rather than pure
      control logic — listed in the FBD workbench Devices panel. */
}
