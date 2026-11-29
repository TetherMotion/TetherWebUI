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
}

export interface HaBroker {
  dev: string;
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
}

export const HA_BROKER_DEFAULT: HaBroker = {
  dev: 'tplc',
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
};

export const HA_KINDS: { kind: number; label: string; hint: string }[] = [
  { kind: 0, label: 'sensor', hint: 'PLC → HA numeric value' },
  { kind: 1, label: 'binary_sensor', hint: 'PLC → HA ON/OFF' },
  { kind: 2, label: 'switch', hint: 'both — HA can command it' },
  { kind: 3, label: 'number', hint: 'both — HA setpoint, min/max/step' },
  { kind: 4, label: 'button', hint: 'HA → PLC momentary pulse' },
  { kind: 5, label: 'text', hint: 'both — string state/command' },
  { kind: 6, label: 'event', hint: 'HA → PLC raw topic event' },
];

export function kindLabel(kind: number): string {
  return kind === 7 ? 'ha_state (import)' : (HA_KINDS.find((k) => k.kind === kind)?.label ?? `kind ${kind}`);
}

export function kindForDomain(domain: string): number | undefined {
  switch (domain) {
    case 'sensor':
      return 0;
    case 'binary_sensor':
      return 1;
    case 'switch':
    case 'light':
    case 'input_boolean':
    case 'fan':
    case 'cover':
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
    case 'select':
    case 'input_select':
      return 5;
    case 'event':
      return 6;
    default:
      return undefined;
  }
}

export function directionForKind(kind: number): HaBinding['direction'] {
  if (kind === 0 || kind === 1) return 'plc_to_ha';
  if (kind === 4 || kind === 6 || kind === 7) return 'ha_to_plc';
  return 'both';
}

export function tyForKind(kind: number, domain = ''): string {
  switch (kind) {
    case 1:
    case 2:
    case 4:
      return 'BOOL';
    case 5:
      return 'STRING[63]';
    case 7:
      if (
        ['binary_sensor', 'switch', 'light', 'input_boolean', 'fan', 'cover', 'event', 'button', 'input_button'].includes(
          domain,
        )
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
    autoWr: [2, 3, 5].includes(e.kind),
    topic: '',
    var: pin,
    ty: tyForKind(e.kind, e.domain),
    direction: directionForKind(e.kind),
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
    autoWr: [2, 3, 5].includes(kind),
    topic: '',
    var: stem,
    ty,
    direction: directionForKind(kind),
  };
}

/** `FB_HaEntity` params for one binding. */
export function haEntityParams(b: HaBinding, broker: HaBroker): Record<string, string> {
  const p: Record<string, string> = {
    Execute: 'TRUE',
    CycleTime: fmtNum(broker.cycle),
    Dev: stLit(broker.dev),
    Host: stLit(broker.host),
    Port: String(broker.port),
    User: stLit(broker.user),
    Pass: stLit(broker.pass),
    MqttVer: String(broker.mqttVer),
    Transport: String(broker.transport),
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
  if (b.autoWr) p.AutoWr = 'TRUE';
  if (broker.useTls) p.UseTls = 'TRUE';
  if (broker.insecure) p.TlsInsecure = 'TRUE';
  if (broker.ca) p.TlsCaFile = stLit(broker.ca);
  if (broker.cert) p.TlsCertFile = stLit(broker.cert);
  if (broker.key) p.TlsKeyFile = stLit(broker.key);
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
    if (b.min !== 0 || b.max !== 0) {
      lines.push(`    ${p}.MinV := ${fmtNum(b.min)};`);
      lines.push(`    ${p}.MaxV := ${fmtNum(b.max)};`);
    }
    if (b.step) lines.push(`    ${p}.StepV := ${fmtNum(b.step)};`);
    if (b.autoWr) lines.push(`    ${p}.AutoWr := TRUE;`);
  });
  lines.push('    init := TRUE;');
  lines.push('END_IF;');

  bindings.forEach((b, i) => {
    const n = i + 1;
    const p = chan(i);
    const field = b.kind === 1 || b.kind === 2 ? 'BVal' : b.kind === 5 ? 'Txt' : 'Value';
    if (b.direction === 'plc_to_ha' || b.direction === 'both') {
      if (b.direction === 'both') {
        lines.push(`IF S${n} <> last${n} THEN ${p}.${field} := S${n}; last${n} := S${n}; END_IF;`);
      } else {
        lines.push(`${p}.${field} := S${n};`);
      }
    }
    if (b.direction === 'ha_to_plc' || b.direction === 'both') {
      const out = b.direction === 'both' ? `S${n}_STATE` : `S${n}`;
      // kind 7 has no fixed payload type — pick the member that
      // matches the PLC variable's declared type.
      const src =
        b.kind === 4
          ? `${p}.Event`
          : b.kind === 6
            ? `${p}.RxTxt`
            : b.kind === 7
              ? b.ty === 'BOOL'
                ? `${p}.BVal`
                : b.ty.toUpperCase().startsWith('STRING')
                  ? `${p}.Txt`
                  : `${p}.Value`
              : b.kind === 1 || b.kind === 2
                ? `${p}.BVal`
                : b.kind === 5
                  ? `${p}.Txt`
                  : `${p}.Value`;
      lines.push(`${out} := ${src};`);
    }
  });
  for (let k = 1; k <= nbridges; k++) lines.push(`br${k}();`);
  return { pins, signals, code: lines.join('\n') };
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
