/**
 * Home Assistant discovery + high-level binding model.
 *
 * The heavy lifting (REST `/api/states`, domain → channel-kind
 * normalization) lives in `tplc serve`'s `ha_discover` meta-op — see
 * `compiler/tplc/src/ha.rs`. This module is the browser-side mirror:
 * it turns a normalized entity (or a project signal) into an
 * `FB_HaEntity` parameter set or a single `FB_HaBridge` group, so the
 * Devices pane can add signals without asking for 50 pins.
 */
import type { IfaceVar } from './model';
import type { MetaChannel } from './build';

export interface HaEntity {
  entity_id: string;
  domain: string;
  object_id: string;
  name: string;
  state: string;
  unit?: string;
  device_class?: string;
  min?: number;
  max?: number;
  step?: number;
  state_class?: string;
  icon?: string;
  entity_category?: string;
  precision?: number;
  /** select/input_select options or climate hvac_modes, comma-joined. */
  options?: string;
  kind: number;
  direction: 'plc_to_ha' | 'ha_to_plc' | 'both';
  supported: boolean;
  writable: boolean;
  import_topic: string;
  suggested_var: string;
}

export interface HaBinding {
  kind: number;
  objId: string;
  name: string;
  unit: string;
  deviceClass: string;
  min: number;
  max: number;
  step: number;
  autoWr: boolean;
  /** kind 7: state topic to mirror. */
  topic: string;
  /** PLC variable this binding is wired to. */
  var: string;
  /** IEC type of `var`. */
  ty: string;
  direction: 'plc_to_ha' | 'ha_to_plc' | 'both';
  /** explicit user opt-in to two-way wiring for a controllable input.
      Only set when the bidirectional checkbox was deliberately checked —
      legacy entries carry stale direction 'both' without ever having
      been opted in, so direction alone cannot be trusted. */
  bidirectional?: boolean;
  /** REST entity path (domain.object) — defaults to `<domain>.<objId>`. */
  entityId: string;
  /** HA state_class (measurement/total/total_increasing) — readout metadata. */
  stateClass: string;
  /** mdi icon override. */
  icon: string;
  /** HA entity category (config/diagnostic). */
  entityCategory: string;
  /** suggested display precision; -1 omits. */
  precision: number;
  /** kind 8 select options / kind 11 hvac modes, comma-separated. */
  opts?: string;
  /** kind 11 climate: HA temperature_unit — 'C' or 'F'; empty/undefined
      = HA system default.  MQTT discovery only. */
  tempUnit?: string;
  /** kind 11 climate: secondary PLC variable for the current
      temperature (always plc_to_ha; the target temperature is the
      primary `var`).  Empty/undefined = unwired — the entity then
      works as a setpoint+mode controller. */
  var2?: string;
  /** IEC type of `var2` (default LREAL). */
  ty2?: string;
}

/** A project-level Home Assistant signal definition.  Catalog entries
    are instance-scoped; they become real HA entities when inserted into
    logic and deployed. */
export interface HaProjectSignal {
  instance: string;
  /** input = HA-controlled value read by the PLC; output = PLC state
      published into HA.  Both-direction kinds still get one primary
      workflow role in the catalog. */
  role: 'input' | 'output';
  binding: HaBinding;
}

export interface HaBroker {
  dev: string;
  url: string;
  host: string;
  port: number;
  user: string;
  pass: string;
  mqttVer: number;
  transport: number;
  useTls: boolean;
  insecure: boolean;
  ca: string;
  cert: string;
  key: string;
  cycle: number;
  /** runtime transport: mqtt (default), api (REST), auto (MQTT first). */
  link: 'mqtt' | 'api' | 'auto';
  /** HA base URL for the REST path (http://host:8123). */
  haUrl: string;
  /** long-lived access token (REST path). */
  haToken: string;
}

export const HA_BROKER_DEFAULT: HaBroker = {
  dev: 'tplc',
  url: 'mqtt://homeassistant.local:1883',
  host: 'homeassistant.local',
  port: 1883,
  user: '',
  pass: '',
  mqttVer: 5,
  transport: 0,
  useTls: false,
  insecure: false,
  ca: '',
  cert: '',
  key: '',
  cycle: 0.1,
  link: 'mqtt',
  haUrl: 'http://homeassistant.local:8123',
  haToken: '',
};

/** Persistent connection configuration for one named Home Assistant
    instance. Tokens stay session-scoped in the IDE; they are not part
    of this persisted shape. */
export interface HaInstanceConfig {
  id: string;
  name: string;
  url: string;
  broker: HaBroker;
}

export interface MqttUrlParts {
  host: string;
  port: number;
  user: string;
  pass: string;
  hasAuth: boolean;
  transport: number;
  useTls: boolean;
  endpoint: string;
}

function urlDecoded(v: string): string {
  try {
    return decodeURIComponent(v);
  } catch {
    return v;
  }
}

export function parseMqttUrl(input: string): MqttUrlParts | undefined {
  const raw = input.trim();
  if (!raw || /\s/.test(raw)) return undefined;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `mqtt://${raw}`;
  let u: URL;
  try {
    u = new URL(withScheme);
  } catch {
    return undefined;
  }
  const scheme = u.protocol.slice(0, -1).toLowerCase();
  let transport: number;
  let useTls: boolean;
  let defPort: number;
  switch (scheme) {
    case 'mqtt':
    case 'tcp':
      transport = 1;
      useTls = false;
      defPort = 1883;
      break;
    case 'mqtts':
    case 'ssl':
      transport = 2;
      useTls = true;
      defPort = 8883;
      break;
    case 'ws':
    case 'http':
      transport = 3;
      useTls = false;
      defPort = 80;
      break;
    case 'wss':
    case 'https':
      transport = 4;
      useTls = true;
      defPort = 443;
      break;
    default:
      return undefined;
  }
  if (!u.hostname) return undefined;
  const port = u.port ? Number(u.port) : defPort;
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return undefined;
  let path = '';
  if (transport === 3 || transport === 4) {
    path = u.pathname && u.pathname !== '/' ? u.pathname : '';
    if (u.search) path = `${path || '/'}${u.search}`;
  }
  const host = `${u.hostname}${path}`;
  const endpoint = `${scheme}://${u.hostname}:${port}${path}`;
  return {
    host,
    port,
    user: urlDecoded(u.username),
    pass: urlDecoded(u.password),
    hasAuth: u.username !== '' || u.password !== '',
    transport,
    useTls,
    endpoint,
  };
}

export function formatMqttUrl(
  broker: Pick<HaBroker, 'host' | 'port' | 'transport' | 'useTls'>,
): string {
  const scheme =
    broker.transport === 2
      ? 'mqtts'
      : broker.transport === 3
        ? 'ws'
        : broker.transport === 4
          ? 'wss'
          : broker.useTls
            ? 'mqtts'
            : 'mqtt';
  const slash = broker.host.indexOf('/');
  const host = slash >= 0 ? broker.host.slice(0, slash) : broker.host;
  const path =
    slash >= 0 && (broker.transport === 3 || broker.transport === 4)
      ? broker.host.slice(slash)
      : '';
  return `${scheme}://${host}:${broker.port}${path}`;
}

export function mqttEndpointLabel(broker: HaBroker): string {
  return (broker.url && parseMqttUrl(broker.url)?.endpoint) || `${broker.host}:${broker.port}`;
}

export const HA_KINDS: { kind: number; label: string; hint: string }[] = [
  { kind: 0, label: 'sensor', hint: 'PLC → HA numeric value' },
  { kind: 1, label: 'binary_sensor', hint: 'PLC → HA ON/OFF' },
  { kind: 2, label: 'switch', hint: 'both — HA can command it' },
  { kind: 3, label: 'number', hint: 'both — HA setpoint, min/max/step' },
  { kind: 4, label: 'button', hint: 'HA → PLC momentary pulse' },
  { kind: 5, label: 'text', hint: 'both — string state/command' },
  { kind: 6, label: 'event', hint: 'HA → PLC raw topic event' },
  { kind: 8, label: 'select', hint: 'both — dropdown of options' },
  { kind: 9, label: 'light', hint: 'both — dimmer 0..100, 0 = off' },
  { kind: 10, label: 'cover', hint: 'both — position 0..100' },
  { kind: 11, label: 'climate', hint: 'both — thermostat target temp' },
];

export function kindLabel(kind: number): string {
  return kind === 7
    ? 'ha_state (import)'
    : (HA_KINDS.find((k) => k.kind === kind)?.label ?? `kind ${kind}`);
}

export function kindForDomain(domain: string): number | undefined {
  switch (domain) {
    case 'sensor':
      return 0;
    case 'binary_sensor':
      return 1;
    case 'switch':
    case 'input_boolean':
    case 'fan':
    case 'siren':
    case 'humidifier':
      return 2;
    case 'number':
    case 'input_number':
      return 3;
    case 'button':
    case 'input_button':
      return 4;
    case 'text':
    case 'input_text':
      return 5;
    case 'event':
      return 6;
    case 'select':
    case 'input_select':
      return 8;
    case 'light':
      return 9;
    case 'cover':
      return 10;
    case 'climate':
      return 11;
    default:
      return undefined;
  }
}

export function directionForKind(kind: number): HaBinding['direction'] {
  if (kind === 0 || kind === 1) return 'plc_to_ha';
  if (kind === 4 || kind === 6 || kind === 7) return 'ha_to_plc';
  return 'both';
}

/** Wiring direction for a user-created INPUT: read-only by default —
    the PLC consumes the HA state and nothing writes back. The
    setpoint kinds (switch/number/text) CAN round-trip through one
    variable as a two-way mirror, but that is opt-in: silently wiring
    the control side means any logic writing the variable commands
    the HA entity, a feedback loop nobody expects from an "input". */
export function inputDirection(kind: number, bidir: boolean): HaBinding['direction'] {
  if (!bidir) return 'ha_to_plc';
  return directionForKind(kind);
}

/** The direction a cataloged signal actually inserts with — derived
    from the user's declared workflow role, NOT the stored direction:
    catalog entries written before read-only inputs carry direction
    'both' (or none) without the user ever opting into bidirectional
    control.  Only an explicit bidirectional flag honors 'both'; the
    input role otherwise means read-only HA→PLC and the output role
    PLC→HA.  Role-less legacy fragments keep an unambiguous stored
    direction and otherwise fall back to read-only — never inferring
    control capability is the safe failure mode. */
export function effectiveDirection(
  role: 'input' | 'output' | undefined,
  b: HaBinding,
): HaBinding['direction'] {
  if (b.bidirectional) return 'both';
  if (role === 'input') return 'ha_to_plc';
  if (role === 'output') return 'plc_to_ha';
  if (b.direction === 'plc_to_ha' || b.direction === 'ha_to_plc') return b.direction;
  return 'ha_to_plc';
}

/** kinds whose HA entity is controllable — the only ones the
    bidirectional opt-in applies to (buttons/events/mirrors are
    inherently one-way HA→PLC). */
export const HA_BIDIR_KINDS = [2, 3, 5, 8, 9, 10, 11];

export function tyForKind(kind: number, domain = ''): string {
  switch (kind) {
    case 1:
    case 2:
    case 4:
      return 'BOOL';
    case 5:
    case 8:
      return 'STRING[63]';
    case 7:
      if (
        [
          'binary_sensor',
          'switch',
          'light',
          'input_boolean',
          'fan',
          'cover',
          'event',
          'button',
          'input_button',
        ].includes(domain)
      )
        return 'BOOL';
      if (['text', 'input_text', 'select', 'input_select'].includes(domain)) return 'STRING[63]';
      return 'LREAL';
    default:
      return 'LREAL';
  }
}

/** ST string literal (single quotes doubled, no newlines). */
export function stLit(s: string): string {
  return `'${s.replace(/'/g, "''").replace(/[\r\n]/g, ' ')}'`;
}

export function fmtNum(v: number): string {
  if (!Number.isFinite(v)) return '0.0';
  return Number.isInteger(v) ? `${v}.0` : `${v}`;
}

/** `outdoor_temperature` → `OutdoorTemperature` */
export function identFrom(s: string): string {
  let out = '';
  let up = true;
  for (const c of s) {
    if (/[A-Za-z0-9]/.test(c)) {
      out += up ? c.toUpperCase() : c;
      up = false;
    } else {
      up = true;
    }
  }
  if (!out || /^[0-9]/.test(out)) out = `V${out}`;
  return out.slice(0, 31);
}

/** `OutdoorTemperature` → `outdoor_temperature` */
export function objIdFromVar(s: string): string {
  const stem = s.split('.').pop() ?? s;
  const out = stem
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase();
  return out || 'signal';
}

/** `outdoor_temperature` → `Outdoor temperature` */
export function humanize(s: string): string {
  return s
    .replace(/[_\-.]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

export function importBinding(e: HaEntity, varName?: string): HaBinding {
  const pin = (varName || e.suggested_var).split('.').pop() || 'HaSignal';
  return {
    kind: 7,
    objId: e.object_id.slice(0, 31),
    name: e.name.slice(0, 31),
    unit: (e.unit ?? '').slice(0, 15),
    deviceClass: (e.device_class ?? '').slice(0, 31),
    min: 0,
    max: 0,
    step: 0,
    autoWr: false,
    topic: e.import_topic.slice(0, 127),
    var: pin,
    ty: tyForKind(7, e.domain),
    direction: 'ha_to_plc',
    entityId: e.entity_id,
    stateClass: e.state_class ?? '',
    icon: e.icon ?? '',
    entityCategory: e.entity_category ?? '',
    precision: e.precision ?? -1,
  };
}

export function exportBinding(e: HaEntity, varName?: string): HaBinding {
  if (!e.supported) throw new Error(`${e.domain} has no export kind`);
  const pin = (varName || e.suggested_var).split('.').pop() || 'HaSignal';
  return {
    kind: e.kind,
    objId: e.object_id.slice(0, 31),
    name: e.name.slice(0, 31),
    unit: (e.unit ?? '').slice(0, 15),
    deviceClass: (e.device_class ?? '').slice(0, 31),
    min: e.min ?? 0,
    max: e.max ?? 0,
    step: e.step ?? 0,
    autoWr: [2, 3, 5, 8, 9, 10, 11].includes(e.kind),
    topic: '',
    var: pin,
    ty: tyForKind(e.kind, e.domain),
    direction: directionForKind(e.kind),
    entityId: e.entity_id,
    stateClass: e.state_class ?? '',
    icon: e.icon ?? '',
    entityCategory: e.entity_category ?? '',
    precision: e.precision ?? -1,
    opts: e.options?.slice(0, 127) ?? '',
  };
}

export function signalBinding(
  varName: string,
  ty: string,
  kind: number,
  name?: string,
  unit?: string,
  deviceClass?: string,
  min = 0,
  max = 0,
  step = 0,
): HaBinding {
  const stem = varName.split('.').pop() ?? varName;
  return {
    kind,
    objId: objIdFromVar(stem).slice(0, 31),
    name: (name?.trim() || humanize(stem)).slice(0, 31),
    unit: (unit ?? '').slice(0, 15),
    deviceClass: (deviceClass ?? '').slice(0, 31),
    min,
    max,
    step,
    autoWr: [2, 3, 5, 8, 9, 10, 11].includes(kind),
    topic: '',
    var: stem,
    ty,
    direction: directionForKind(kind),
    entityId: '',
    stateClass: '',
    icon: '',
    entityCategory: '',
    precision: -1,
  };
}

/** Connection-derived `FB_HaEntity` params — everything the central
    instance configuration owns.  Keys present here only when truthy
    (TLS fields) must be DELETED when propagating a config that no
    longer sets them, hence the explicit key list. */
export const HA_CONNECTION_KEYS = [
  'CycleTime',
  'Dev',
  'Host',
  'Port',
  'User',
  'Pass',
  'MqttVer',
  'Transport',
  'UseTls',
  'TlsInsecure',
  'TlsCaFile',
  'TlsCertFile',
  'TlsKeyFile',
] as const;

/** Connection params for one broker — the share the central instance
    configuration owns, as opposed to the signal-specific pins
    (Kind/ObjId/Name/Unit/…) that stay per block. */
export function haConnectionParams(broker: HaBroker): Record<string, string> {
  const p: Record<string, string> = {
    CycleTime: fmtNum(broker.cycle),
    Dev: stLit(broker.dev),
    Host: stLit(broker.host),
    Port: String(broker.port),
    User: stLit(broker.user),
    Pass: stLit(broker.pass),
    MqttVer: String(broker.mqttVer),
    Transport: String(broker.transport),
  };
  if (broker.useTls) p.UseTls = 'TRUE';
  if (broker.insecure) p.TlsInsecure = 'TRUE';
  if (broker.ca) p.TlsCaFile = stLit(broker.ca);
  if (broker.cert) p.TlsCertFile = stLit(broker.cert);
  if (broker.key) p.TlsKeyFile = stLit(broker.key);
  return p;
}

/** `FB_HaEntity` params for one binding. */
export function haEntityParams(b: HaBinding, broker: HaBroker): Record<string, string> {
  const p: Record<string, string> = {
    Execute: 'TRUE',
    ...haConnectionParams(broker),
    Clean: 'TRUE',
    En: 'TRUE',
    Kind: String(b.kind),
    ObjId: stLit(b.objId),
    Name: stLit(b.name),
  };
  if (b.unit) p.Unit = stLit(b.unit);
  if (b.deviceClass) p.DevCls = stLit(b.deviceClass);
  if (b.topic) p.Topic = stLit(b.topic);
  if (b.min !== 0 || b.max !== 0) {
    p.MinV = fmtNum(b.min);
    p.MaxV = fmtNum(b.max);
  }
  if (b.step) p.StepV = fmtNum(b.step);
  if (b.opts) p.Opts = stLit(b.opts);
  if (b.kind === 11 && b.tempUnit) p.TempUnit = stLit(b.tempUnit);
  if (b.autoWr) p.AutoWr = 'TRUE';
  return p;
}

/** Signal pins a group insertion exposes on the canvas. */
export interface HaGroupPin {
  name: string;
  kind: 'var_input' | 'var_output';
  type: string;
  /** index into the bindings array this pin belongs to. */
  binding: number;
}

export interface HaGroup {
  pins: IfaceVar[];
  /** Canvas-facing signal pins (excludes locals). */
  signals: HaGroupPin[];
  code: string;
}

/** PLC-side struct field carrying a binding's primary signal in the
    PLC→HA direction — select/mode text, light brightness, cover
    position, climate target temperature.  Mirrors ha.rs `in_field`. */
export function inFieldForKind(kind: number): string {
  if (kind === 1 || kind === 2) return 'BVal';
  if (kind === 5 || kind === 8) return 'Txt';
  if (kind === 11) return 'Value2';
  return 'Value';
}

/** Readback field for the primary signal — `Out*` on FB_HaEntity/
    FB_HaSync, plain on the bridge CHAN struct. */
export function outFieldForKind(kind: number, ty: string, entity: boolean): string {
  const e = (out: string, plain: string) => (entity ? out : plain);
  if (kind === 1 || kind === 2 || kind === 4) return e('OutBVal', 'BVal');
  if (kind === 5 || kind === 6 || kind === 8) return e('OutTxt', 'Txt');
  if (kind === 11) return e('OutValue2', 'Value2');
  if (kind === 7) {
    if (ty === 'BOOL') return e('OutBVal', 'BVal');
    if (ty.toUpperCase().startsWith('STRING')) return e('OutTxt', 'Txt');
    return e('OutValue', 'Value');
  }
  return e('OutValue', 'Value');
}

/** First entry of a comma-separated option/mode list — the initial
    climate mode must be one of the advertised modes or HA renders
    the entity unknown until the first command. */
export function firstOpt(opts: string | undefined, fallback = 'off'): string {
  return (opts ?? '').split(',')[0]?.trim() || fallback;
}

/** HA climate HVACMode values — discovery `modes` outside this set
    makes HA reject the whole config silently. */
export const HVAC_MODES = [
  'off',
  'heat',
  'cool',
  'heat_cool',
  'auto',
  'fan_only',
  'dry',
  'emergency_heat',
] as const;

/** Every comma-separated mode in `opts` is a valid HVAC mode. */
export function validHvacModes(opts: string): boolean {
  const list = opts.split(',').map((m) => m.trim().toLowerCase());
  return list.length > 0 && list.every((m) => (HVAC_MODES as readonly string[]).includes(m));
}

/**
 * Build a single `FB_HaBridge` group for several bindings.  One MQTT
 * connection; every signal is a pin.  Both-direction signals expose
 * `<name>` (PLC→HA desired value) and `<name>_STATE` (actual state).
 */
export function haGroup(bindings: HaBinding[], broker: HaBroker): HaGroup {
  // FB_HaBridge hosts 16 channels; larger selections fan out over
  // br1..brN (still one inline-ST block).
  const nbridges = Math.max(1, Math.ceil(bindings.length / 16));
  const eng = (i: number) => `br${Math.floor(i / 16) + 1}`;
  const chan = (i: number) => `${eng(i)}.CHAN[${(i % 16) + 1}]`;
  const pins: IfaceVar[] = [];
  for (let k = 1; k <= nbridges; k++) {
    pins.push({ name: `br${k}`, kind: 'var', type: 'FB_HaBridge' });
  }
  pins.push({ name: 'init', kind: 'var', type: 'BOOL' });
  const signals: HaGroupPin[] = [];
  bindings.forEach((b, i) => {
    const n = i + 1;
    if (b.direction === 'plc_to_ha' || b.direction === 'both') {
      pins.push({ name: `S${n}`, kind: 'var_input', type: b.ty });
      signals.push({ name: `S${n}`, kind: 'var_input', type: b.ty, binding: i });
    }
    if (b.direction === 'ha_to_plc') {
      pins.push({ name: `S${n}`, kind: 'var_output', type: b.ty });
      signals.push({ name: `S${n}`, kind: 'var_output', type: b.ty, binding: i });
    } else if (b.direction === 'both') {
      pins.push({ name: `S${n}_STATE`, kind: 'var_output', type: b.ty });
      signals.push({ name: `S${n}_STATE`, kind: 'var_output', type: b.ty, binding: i });
    }
    if (b.kind === 11 && b.var2) {
      // climate current temperature — a pure PLC→HA input whatever
      // the primary direction is
      pins.push({ name: `S${n}_CT`, kind: 'var_input', type: b.ty2 || 'LREAL' });
      signals.push({ name: `S${n}_CT`, kind: 'var_input', type: b.ty2 || 'LREAL', binding: i });
    }
    if (b.direction === 'both') {
      pins.push({ name: `last${n}`, kind: 'var', type: b.ty });
    }
  });

  const lines: string[] = [];
  lines.push('IF NOT init THEN');
  for (let k = 1; k <= nbridges; k++) {
    const br = `br${k}`;
    lines.push(`    ${br}.Execute := TRUE;`);
    lines.push(`    ${br}.CycleTime := ${fmtNum(broker.cycle)};`);
    lines.push(`    ${br}.Dev := ${stLit(broker.dev)};`);
    lines.push(`    ${br}.Host := ${stLit(broker.host)};`);
    lines.push(`    ${br}.Port := ${broker.port};`);
    lines.push(`    ${br}.User := ${stLit(broker.user)};`);
    lines.push(`    ${br}.Pass := ${stLit(broker.pass)};`);
    lines.push(`    ${br}.MqttVer := ${broker.mqttVer};`);
    lines.push(`    ${br}.Transport := ${broker.transport};`);
    lines.push(`    ${br}.Clean := TRUE;`);
    if (broker.useTls) lines.push(`    ${br}.UseTls := TRUE;`);
    if (broker.insecure) lines.push(`    ${br}.TlsInsecure := TRUE;`);
    if (broker.ca) lines.push(`    ${br}.TlsCaFile := ${stLit(broker.ca)};`);
    if (broker.cert) lines.push(`    ${br}.TlsCertFile := ${stLit(broker.cert)};`);
    if (broker.key) lines.push(`    ${br}.TlsKeyFile := ${stLit(broker.key)};`);
    lines.push(`    ${br}.HbS := 30;`);
  }
  bindings.forEach((b, i) => {
    const p = chan(i);
    lines.push(`    ${p}.En := TRUE;`);
    lines.push(`    ${p}.Kind := ${b.kind};`);
    lines.push(`    ${p}.ObjId := ${stLit(b.objId)};`);
    lines.push(`    ${p}.Name := ${stLit(b.name)};`);
    if (b.unit) lines.push(`    ${p}.Unit := ${stLit(b.unit)};`);
    if (b.deviceClass) lines.push(`    ${p}.DevCls := ${stLit(b.deviceClass)};`);
    if (b.topic) lines.push(`    ${p}.Topic := ${stLit(b.topic)};`);
    if (b.opts) lines.push(`    ${p}.Opts := ${stLit(b.opts)};`);
    if (b.kind === 11 && b.tempUnit)
      lines.push(`    ${p}.TempUnit := ${stLit(b.tempUnit)};`);
    if (b.min !== 0 || b.max !== 0) {
      lines.push(`    ${p}.MinV := ${fmtNum(b.min)};`);
      lines.push(`    ${p}.MaxV := ${fmtNum(b.max)};`);
    }
    if (b.step) lines.push(`    ${p}.StepV := ${fmtNum(b.step)};`);
    if (b.kind === 11) lines.push(`    ${p}.Txt := ${stLit(firstOpt(b.opts))};`);
    if (b.autoWr) lines.push(`    ${p}.AutoWr := TRUE;`);
  });
  lines.push('    init := TRUE;');
  lines.push('END_IF;');

  bindings.forEach((b, i) => {
    const n = i + 1;
    const p = chan(i);
    const field = inFieldForKind(b.kind);
    if (b.direction === 'plc_to_ha' || b.direction === 'both') {
      if (b.direction === 'both') {
        // brightness implies on/off — without the coupling an HA ON
        // would be undone by the stale BVal while the PLC only drives
        // the dimmer; the coupling must live inside the SAME guard or
        // the updated `last` suppresses it
        const couple = b.kind === 9 ? ` ${p}.BVal := S${n} > 0.5;` : '';
        lines.push(
          `IF S${n} <> last${n} THEN ${p}.${field} := S${n};${couple} last${n} := S${n}; END_IF;`,
        );
      } else {
        lines.push(`${p}.${field} := S${n};`);
        if (b.kind === 9) lines.push(`${p}.BVal := S${n} > 0.5;`);
      }
    }
    if (b.kind === 11 && b.var2) lines.push(`${p}.Value := S${n}_CT;`);
    if (b.direction === 'ha_to_plc' || b.direction === 'both') {
      const out = b.direction === 'both' ? `S${n}_STATE` : `S${n}`;
      // kind 7 has no fixed payload type — outFieldForKind picks the
      // member matching the PLC variable's declared type.
      const src =
        b.kind === 4
          ? `${p}.Event`
          : b.kind === 6
            ? `${p}.RxTxt`
            : `${p}.${outFieldForKind(b.kind, b.ty, false)}`;
      lines.push(`${out} := ${src};`);
    }
  });
  for (let k = 1; k <= nbridges; k++) lines.push(`br${k}();`);
  return { pins, signals, code: lines.join('\n') };
}

/** host/port split for the REST link. */
export function haUrlParts(url: string): { host: string; port: number } {
  const m = url.match(/^https?:\/\/([^:/\s]+)(?::(\d+))?/);
  return { host: m?.[1] ?? 'homeassistant.local', port: m?.[2] ? Number(m[2]) : 8123 };
}

/** Link enum the ST blocks use: 0 auto, 1 mqtt, 2 api. */
export function linkCode(link: HaBroker['link']): number {
  return link === 'api' ? 2 : link === 'mqtt' ? 1 : 0;
}

/**
 * Build one `FB_HaSync` group for several bindings (link auto/api).
 * Unlike `haGroup`'s channel fan-out this is one FB per signal: the
 * sync block owns both the MQTT entity and the REST exchange and picks
 * the live transport at runtime.  Entity creation stays MQTT
 * discovery; the API path covers readout/state write/service command
 * plus push events (the wrapper's websocket subscription).
 */
export function haSyncGroup(bindings: HaBinding[], broker: HaBroker): HaGroup {
  const hp = haUrlParts(broker.haUrl);
  const pins: IfaceVar[] = [];
  const signals: HaGroupPin[] = [];
  bindings.forEach((b, i) => {
    pins.push({ name: `sync${i + 1}`, kind: 'var', type: 'FB_HaSync' });
  });
  pins.push({ name: 'init', kind: 'var', type: 'BOOL' });
  bindings.forEach((b, i) => {
    const n = i + 1;
    if (b.direction === 'plc_to_ha' || b.direction === 'both') {
      pins.push({ name: `S${n}`, kind: 'var_input', type: b.ty });
      signals.push({ name: `S${n}`, kind: 'var_input', type: b.ty, binding: i });
    }
    if (b.kind === 11 && b.var2) {
      pins.push({ name: `S${n}_CT`, kind: 'var_input', type: b.ty2 || 'LREAL' });
      signals.push({ name: `S${n}_CT`, kind: 'var_input', type: b.ty2 || 'LREAL', binding: i });
    }
    if (b.direction !== 'ha_to_plc') {
      // change-detected write/command pulse — FB_HaSync's internal
      // auto-write only covers kinds <= 3 and 5, so kinds 8-11 (and
      // api-link service semantics for 2/3/5) need the explicit pulse
      pins.push({ name: `last${n}`, kind: 'var', type: b.ty });
    }
  });

  const lines: string[] = [];
  lines.push('IF NOT init THEN');
  bindings.forEach((b, i) => {
    const p = `sync${i + 1}`;
    lines.push(`    ${p}.Execute := TRUE;`);
    lines.push(`    ${p}.CycleTime := ${fmtNum(broker.cycle)};`);
    lines.push(`    ${p}.Dev := ${stLit(broker.dev)};`);
    lines.push(`    ${p}.Host := ${stLit(broker.host)};`);
    lines.push(`    ${p}.Port := ${broker.port};`);
    lines.push(`    ${p}.User := ${stLit(broker.user)};`);
    lines.push(`    ${p}.Pass := ${stLit(broker.pass)};`);
    lines.push(`    ${p}.MqttVer := ${broker.mqttVer};`);
    lines.push(`    ${p}.Transport := ${broker.transport};`);
    if (broker.useTls) lines.push(`    ${p}.UseTls := TRUE;`);
    if (broker.insecure) lines.push(`    ${p}.TlsInsecure := TRUE;`);
    lines.push(`    ${p}.HaHost := ${stLit(hp.host)};`);
    lines.push(`    ${p}.HaPort := ${hp.port};`);
    lines.push(`    ${p}.HaToken := ${stLit(broker.haToken)};`);
    lines.push(`    ${p}.HaCycle := T#100ms;`);
    lines.push(`    ${p}.En := TRUE;`);
    lines.push(`    ${p}.Kind := ${b.kind};`);
    lines.push(`    ${p}.ObjId := ${stLit(b.objId)};`);
    const eid = b.entityId || `${b.kind === 7 ? 'sensor' : domainForKind(b.kind)}.${b.objId}`;
    lines.push(`    ${p}.EntityId := ${stLit(eid)};`);
    lines.push(`    ${p}.Name := ${stLit(b.name)};`);
    if (b.unit) lines.push(`    ${p}.Unit := ${stLit(b.unit)};`);
    if (b.deviceClass) lines.push(`    ${p}.DevCls := ${stLit(b.deviceClass)};`);
    if (b.stateClass) lines.push(`    ${p}.StatCls := ${stLit(b.stateClass)};`);
    if (b.icon) lines.push(`    ${p}.Icon := ${stLit(b.icon)};`);
    if (b.precision >= 0) lines.push(`    ${p}.Prec := ${b.precision};`);
    if (b.topic) lines.push(`    ${p}.Topic := ${stLit(b.topic)};`);
    if (b.min !== 0 || b.max !== 0) {
      lines.push(`    ${p}.MinV := ${fmtNum(b.min)};`);
      lines.push(`    ${p}.MaxV := ${fmtNum(b.max)};`);
    }
    if (b.step) lines.push(`    ${p}.StepV := ${fmtNum(b.step)};`);
    if (b.opts) lines.push(`    ${p}.Opts := ${stLit(b.opts)};`);
    if (b.kind === 11 && b.tempUnit)
      lines.push(`    ${p}.TempUnit := ${stLit(b.tempUnit)};`);
    if (b.kind === 11) lines.push(`    ${p}.Txt := ${stLit(firstOpt(b.opts))};`);
    if (b.autoWr) lines.push(`    ${p}.AutoWr := TRUE;`);
    lines.push(`    ${p}.Link := ${linkCode(broker.link)};`);
  });
  lines.push('    init := TRUE;');
  lines.push('END_IF;');

  bindings.forEach((b, i) => {
    const n = i + 1;
    const p = `sync${i + 1}`;
    const field = inFieldForKind(b.kind);
    if (b.direction === 'plc_to_ha' || b.direction === 'both') {
      // api link: switch/number/text commands are service calls, not
      // state writes — mirrors render_transport_st's pulse choice
      const pulse =
        broker.link === 'api' && (b.kind === 2 || b.kind === 3 || b.kind === 5)
          ? 'Command'
          : 'Write';
      const couple = b.kind === 9 ? ` ${p}.BVal := S${n} > 0.5;` : '';
      lines.push(`${p}.${field} := S${n};${couple}`);
      lines.push(
        `IF S${n} <> last${n} THEN ${p}.${pulse} := TRUE; last${n} := S${n}; ELSE ${p}.${pulse} := FALSE; END_IF;`,
      );
    }
    if (b.kind === 11 && b.var2) lines.push(`${p}.Value := S${n}_CT;`);
    if (b.direction === 'ha_to_plc' || b.direction === 'both') {
      const out = b.direction === 'both' ? `S${n}_STATE` : `S${n}`;
      lines.push(`${out} := ${p}.${outFieldForKind(b.kind, b.ty, true)};`);
    }
  });
  bindings.forEach((b, i) => lines.push(`sync${i + 1}();`));
  return { pins, signals, code: lines.join('\n') };
}

/** kind → HA domain used for the REST entity path when no id is set. */
export function domainForKind(kind: number): string {
  switch (kind) {
    case 0:
      return 'sensor';
    case 1:
      return 'binary_sensor';
    case 2:
      return 'switch';
    case 3:
      return 'number';
    case 4:
      return 'button';
    case 5:
      return 'text';
    case 6:
      return 'event';
    case 8:
      return 'select';
    case 9:
      return 'light';
    case 10:
      return 'cover';
    case 11:
      return 'climate';
    default:
      return 'sensor';
  }
}

/** Pick the group generator for the broker's configured transport. */
export function haTransportGroup(bindings: HaBinding[], broker: HaBroker): HaGroup {
  return broker.link === 'mqtt' ? haGroup(bindings, broker) : haSyncGroup(bindings, broker);
}

/** Call the shared `ha_discover` meta-op. */
export async function discoverHa(
  meta: MetaChannel,
  url: string,
  token: string,
): Promise<HaEntity[]> {
  const data = await meta.meta<{ entities?: HaEntity[] }>('ha_discover', { url, token });
  return data?.entities ?? [];
}

/** `ha_probe` meta-op result — `GET /api/config` validates both
    reachability and the bearer token without a full entity scan. */
export interface HaApiProbeResult {
  connected: boolean;
  detail: string;
  http?: number;
  elapsedMs: number;
}

/** Live REST API check for the scan connection (URL + token). */
export async function probeHaApi(
  meta: MetaChannel,
  url: string,
  token: string,
): Promise<HaApiProbeResult> {
  const r = await meta.meta<{
    connected: boolean;
    detail: string;
    http?: number;
    elapsed_ms?: number;
  }>('ha_probe', { url, token });
  return {
    connected: !!r?.connected,
    detail: r?.detail ?? '',
    http: r?.http,
    elapsedMs: r?.elapsed_ms ?? 0,
  };
}

/** `mqtt_probe` meta-op result — a real CONNECT → CONNACK exchange,
    so `connected:false` covers both transport failures and broker
    refusals (bad credentials, ACLs); `detail` says which. */
export interface MqttProbeResult {
  connected: boolean;
  detail: string;
  transport: string;
  tls: boolean;
  mqttVersion: number;
  elapsedMs: number;
}

/** Live broker check — tcp/ssl/ws/wss incl. embedded URL credentials. */
export async function probeMqttBroker(
  meta: MetaChannel,
  broker: HaBroker,
): Promise<MqttProbeResult> {
  return meta.meta<MqttProbeResult>('mqtt_probe', {
    url: broker.url,
    host: broker.host,
    port: broker.port,
    user: broker.user,
    pass: broker.pass,
    transport: broker.transport,
    use_tls: broker.useTls,
    insecure: broker.insecure,
    ca: broker.ca,
    cert: broker.cert,
    key: broker.key,
    mqtt_ver: broker.mqttVer,
  });
}
