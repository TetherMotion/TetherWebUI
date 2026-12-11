/**
 * Palette catalog + live-value pin keys for the FBD canvas.
 *
 * The operator/FB sets mirror exactly what `fbd-lower` accepts
 * (`op_kind` + `builtin_sig`), so every palette entry compiles. Library
 * FBs are discovered from attached ST sources (`FUNCTION_BLOCK <name>`)
 * and from project POUs.
 */
import { Block, Pou } from './model';
import { blockSig } from './sigs';
import type { DiscoveredDeviceSpec } from './deploymap';
import { extractStDoc } from './stiface';

export interface PaletteItem {
  /** block kind the canvas creates ('function' for FUNCTION POUs). */
  kind: 'operator' | 'fb' | 'function' | 'device';
  /** type_ref for the block. */
  type: string;
  /** short label shown on the button. */
  label: string;
  /** short hover/fallback help. */
  hint: string;
  /** full block documentation (source comments or built-in prose). */
  description?: string;
  /** device templates: preconfigured channel set for the wizard. */
  template?: DeviceTemplate;
  /** TERMINALS part number — one-click device-block placement. */
  terminal?: string;
  discovered?: DiscoveredDeviceSpec;
  disabled?: boolean;
  /** catalog blocks: library dir name + source file for auto-attach. */
  lib?: string;
  srcFile?: string;
}

/** Libraries that model external entities/devices rather than pure
    control logic — their catalog groups are hoisted to the top of the
    block library and listed in the Devices document. */
export const ENTITY_LIB_RE =
  /^(homeassistant|mqtt|iolink|canopen|profinet|modbus|knx|opcua|bacnet|s7|ethercat|io-link)/i;

/** Channel template used by the "add device" wizard. */
export interface DeviceTemplate {
  /** suggested terminal/device name (EK1108, EK1122, EL1014, …). */
  name: string;
  /** channel kind: digital in (device→logic), digital out, analog. */
  channel: 'DI' | 'DO' | 'AI' | 'AO';
  /** default channel count. */
  count: number;
  /** IEC type for the channels. */
  ty: string;
  /** bytes per analog channel in the image (EL int16 PDOs = 2, the
      virtual REAL terminals = 4). Digital packs bits — ignored. */
  pitch?: number;
  /** EtherCAT PDO endpoint prefix (e.g. 'el1014') — the wizard
      suggests `<prefix>.c<occ>` and the deploy map binds `pdo=`. */
  endpointPrefix?: string;
  /** optional second channel group for mixed terminals
      (EK1110 = DI+DO, EK1122 = AI+AO). Lands in the other %I/%Q
      region or a different pin prefix, so it shares base 0. */
  channel2?: 'DI' | 'DO' | 'AI' | 'AO';
  count2?: number;
  ty2?: string;
}

export interface PaletteGroup {
  name: string;
  items: PaletteItem[];
}

const op = (type: string, hint: string, description: string, label = type): PaletteItem => ({
  kind: 'operator',
  type,
  label,
  hint,
  description,
});
const fb = (type: string, hint: string, description: string): PaletteItem => ({
  kind: 'fb',
  type,
  label: type,
  hint,
  description,
});

export const PALETTE: PaletteGroup[] = [
  {
    name: 'Bit logic',
    items: [
      op(
        'AND',
        'AND — all inputs true',
        'Logical AND. Q is TRUE only when every connected input is TRUE. Extend the input list by wiring another pin; unconnected inputs count as TRUE.',
      ),
      op(
        'OR',
        'OR — any input true',
        'Logical OR. Q is TRUE when at least one connected input is TRUE. Extend the input list by wiring another pin; unconnected inputs count as FALSE.',
      ),
      op(
        'XOR',
        'XOR — odd number of true inputs',
        'Exclusive OR. Q is TRUE when an odd number of connected inputs are TRUE.',
      ),
      op('NOT', 'NOT — invert', 'Logical negation. Q is the inverse of IN.'),
    ],
  },
  {
    name: 'Arithmetic',
    items: [
      op(
        'ADD',
        'ADD — sum of inputs',
        'Add all numeric inputs. The result follows the widest input type.',
      ),
      op(
        'SUB',
        'SUB — IN0 − IN1',
        'Subtract IN1 from IN0. The result follows the widest input type.',
      ),
      op(
        'MUL',
        'MUL — product of inputs',
        'Multiply all numeric inputs. The result follows the widest input type.',
      ),
      op(
        'DIV',
        'DIV — IN0 ÷ IN1',
        'Divide IN0 by IN1. Integer division truncates toward zero; division by zero is a runtime fault.',
      ),
      op(
        'MOD',
        'MOD — remainder',
        'Integer remainder of IN0 divided by IN1. The sign follows the dividend.',
      ),
      op('ABS', 'ABS — absolute value', 'Absolute value of IN. The result keeps the input type.'),
      op('MIN', 'MIN — smallest input', 'Return the smallest of the connected inputs.'),
      op('MAX', 'MAX — largest input', 'Return the largest of the connected inputs.'),
    ],
  },
  {
    name: 'Comparison',
    items: [
      op(
        'GT',
        'GT — IN0 > IN1',
        'Compare IN0 > IN1. Q is BOOL and is TRUE when the comparison holds.',
      ),
      op(
        'GE',
        'GE — IN0 ≥ IN1',
        'Compare IN0 >= IN1. Q is BOOL and is TRUE when the comparison holds.',
      ),
      op(
        'LT',
        'LT — IN0 < IN1',
        'Compare IN0 < IN1. Q is BOOL and is TRUE when the comparison holds.',
      ),
      op(
        'LE',
        'LE — IN0 ≤ IN1',
        'Compare IN0 <= IN1. Q is BOOL and is TRUE when the comparison holds.',
      ),
      op('EQ', 'EQ — equal', 'Compare IN0 = IN1. Q is BOOL and is TRUE when the values are equal.'),
      op(
        'NE',
        'NE — not equal',
        'Compare IN0 <> IN1. Q is BOOL and is TRUE when the values differ.',
      ),
    ],
  },
  {
    name: 'Selection',
    items: [
      op('SEL', 'SEL — G ? IN1 : IN0', 'Select IN1 when G is TRUE, otherwise IN0.'),
      op('LIMIT', 'LIMIT — clamp IN to MN..MX', 'Clamp IN to the inclusive range MN..MX.'),
      op(
        'MUX',
        'MUX — select IN by K (0-based)',
        'Select one of the IN inputs using the zero-based index K.',
      ),
      op(
        'MOVE',
        'MOVE — copy (typing / annotation)',
        'Copy IN to OUT. Useful for typing, annotation, and breaking a wire into named points.',
      ),
    ],
  },
  {
    name: 'Shifts',
    items: [
      op('SHL', 'SHL — shift left', 'Shift the integer IN left by N bits, filling with zero.'),
      op('SHR', 'SHR — shift right', 'Shift the integer IN right by N bits, filling with zero.'),
      op('ROL', 'ROL — rotate left', 'Rotate the integer IN left by N bits.'),
      op('ROR', 'ROR — rotate right', 'Rotate the integer IN right by N bits.'),
    ],
  },
  {
    name: 'Timers',
    items: [
      fb(
        'TON',
        'TON — on-delay (IN, PT → Q, ET)',
        'On-delay timer. Q becomes TRUE after IN has been TRUE continuously for PT. ET is the elapsed time. The timer restarts when IN goes FALSE.',
      ),
      fb(
        'TOF',
        'TOF — off-delay (IN, PT → Q, ET)',
        'Off-delay timer. Q stays TRUE for PT after IN goes FALSE. ET is the elapsed time since IN dropped.',
      ),
      fb(
        'TP',
        'TP — pulse (IN, PT → Q, ET)',
        'Pulse timer. A rising edge on IN starts a PT-long pulse on Q; further edges during the pulse are ignored.',
      ),
      fb(
        'T_RETRIG',
        'T_RETRIG — retriggerable pulse (IN, PT → Q, ET)',
        'Retriggerable pulse timer. Each rising edge on IN restarts the PT-long pulse on Q, even while one is already running.',
      ),
      fb(
        'T_BLINK',
        'T_BLINK — oscillator (IN, PT → Q, ET)',
        'Blinking timer. While IN is TRUE, Q toggles every PT (full cycle is 2×PT). ET counts time since the last Q edge.',
      ),
      fb(
        'T_WATCHDOG',
        'T_WATCHDOG — watchdog (IN, PT → Q, ET)',
        'Watchdog timer. Q stays FALSE while IN produces rising edges at least every PT; Q turns TRUE when no edge has arrived for PT.',
      ),
      fb(
        'T_ACCUM',
        'T_ACCUM — accumulated on-time (IN, R, PT → Q, ET)',
        'Accumulating timer. ET sums the time IN has been TRUE; R resets ET and Q. Q latches TRUE once ET reaches PT.',
      ),
    ],
  },
  {
    name: 'Edge / bistable',
    items: [
      fb(
        'R_TRIG',
        'R_TRIG — rising edge (CLK → Q)',
        'Rising-edge detector. Q is TRUE for one scan when CLK changes from FALSE to TRUE.',
      ),
      fb(
        'F_TRIG',
        'F_TRIG — falling edge (CLK → Q)',
        'Falling-edge detector. Q is TRUE for one scan when CLK changes from TRUE to FALSE.',
      ),
      fb(
        'SR',
        'SR — set-dominant bistable (S1, R → Q1)',
        'Set-dominant bistable latch. S1 sets Q1; R resets it. When both are TRUE, set wins.',
      ),
      fb(
        'RS',
        'RS — reset-dominant bistable (S, R1 → Q1)',
        'Reset-dominant bistable latch. S sets Q1; R1 resets it. When both are TRUE, reset wins.',
      ),
    ],
  },
  {
    name: 'Counters',
    items: [
      fb(
        'CTU',
        'CTU — count up (CU, R, PV → QU, CV)',
        'Count-up counter. Each rising edge on CU increments CV; R resets CV to zero; QU is TRUE when CV >= PV.',
      ),
      fb(
        'CTD',
        'CTD — count down (CD, LD, PV → QD, CV)',
        'Count-down counter. Each rising edge on CD decrements CV; LD loads PV; QD is TRUE when CV <= 0.',
      ),
      fb(
        'CTUD',
        'CTUD — up/down counter',
        'Up/down counter. CU increments and CD decrements CV; R resets to zero and LD loads PV. QU/QD report the limit states.',
      ),
    ],
  },
  {
    name: 'Devices',
    items: [
      {
        kind: 'device',
        type: '',
        label: 'EK terminal…',
        hint: 'fieldbus terminal (EK1108 DI / EK1123 DO / EK1122 analog / custom) — channels become pins',
        description:
          'Open the device wizard for a fieldbus terminal. Choose the terminal part, channel direction, count, IEC type, process-image base, and optional PDO endpoint; each channel becomes a pin.',
        template: { name: 'EK1108', channel: 'DI', count: 8, ty: 'BOOL' },
      },
      {
        kind: 'device',
        type: 'EK1123',
        label: 'EK1123 DO',
        hint: '8-ch digital output terminal — logic → %Q',
        description:
          '8-channel digital output terminal. Each channel pin writes one %Q bit in the process image (logic → device).',
        template: { name: 'EK1123', channel: 'DO', count: 8, ty: 'BOOL' },
      },
      {
        kind: 'device',
        type: 'EK1122',
        label: 'EK1122 AI/AO',
        hint: '2-ch analog terminal — 2× AI + 2× AO, ±10 V / 0..20 mA',
        description:
          'Mixed analog terminal with two AI and two AO channels, ±10 V or 0..20 mA. Channels are REAL process-image values.',
        template: {
          name: 'EK1122',
          channel: 'AI',
          count: 2,
          ty: 'REAL',
          channel2: 'AO',
          count2: 2,
          ty2: 'REAL',
        },
      },
      {
        kind: 'device',
        type: 'EK1110',
        label: 'EK1110 DI/DO',
        hint: 'mixed terminal — 4× DI + 4× DO',
        description:
          'Mixed digital terminal with four DI and four DO channels. Inputs read %I bits and outputs write %Q bits in one block.',
        template: {
          name: 'EK1110',
          channel: 'DI',
          count: 4,
          ty: 'BOOL',
          channel2: 'DO',
          count2: 4,
          ty2: 'BOOL',
        },
      },
      /* EtherCAT EL bus terminals — PDO endpoints, int16 analog PDOs
         (pitch 2, raw counts — scale in logic). */
      {
        kind: 'device',
        type: 'EL1014',
        label: 'EL1014 DI',
        hint: 'EtherCAT 4-ch digital input — PDO endpoint, device → logic',
        description:
          'EtherCAT 4-channel digital input terminal. The block exposes four BOOL channel pins bound to the el1014 PDO endpoint (device → logic).',
        template: { name: 'EL1014', channel: 'DI', count: 4, ty: 'BOOL', endpointPrefix: 'el1014' },
      },
      {
        kind: 'device',
        type: 'EL2004',
        label: 'EL2004 DO',
        hint: 'EtherCAT 4-ch digital output — PDO endpoint, logic → device (PWM-capable)',
        description:
          'EtherCAT 4-channel digital output terminal. The block exposes four BOOL channel pins bound to the el2004 PDO endpoint (logic → device).',
        template: { name: 'EL2004', channel: 'DO', count: 4, ty: 'BOOL', endpointPrefix: 'el2004' },
      },
      {
        kind: 'device',
        type: 'EL3104',
        label: 'EL3104 AI',
        hint: 'EtherCAT 4-ch analog in ±10 V — int16 raw counts, scale in logic',
        description:
          'EtherCAT 4-channel analog input terminal, ±10 V. Each channel is a 16-bit raw count from the el3104 PDO endpoint; scale it in logic.',
        template: {
          name: 'EL3104',
          channel: 'AI',
          count: 4,
          ty: 'INT',
          pitch: 2,
          endpointPrefix: 'el3104',
        },
      },
      {
        kind: 'device',
        type: 'EL4104',
        label: 'EL4104 AO',
        hint: 'EtherCAT 4-ch analog out ±10 V — int16 raw counts',
        description:
          'EtherCAT 4-channel analog output terminal, ±10 V. Each channel accepts a 16-bit raw count and writes it to the el4104 PDO endpoint.',
        template: {
          name: 'EL4104',
          channel: 'AO',
          count: 4,
          ty: 'INT',
          pitch: 2,
          endpointPrefix: 'el4104',
        },
      },
    ],
  },
];

/** Scalar cast targets offered in the palette (X_TO_Y). */
export const CAST_TYPES = [
  'BOOL',
  'SINT',
  'INT',
  'DINT',
  'LINT',
  'USINT',
  'UINT',
  'UDINT',
  'ULINT',
  'REAL',
  'LREAL',
  'TIME',
  'STRING',
  'WSTRING',
];

/** Palette group for explicit conversion blocks. */
export function castGroup(): PaletteGroup {
  const items: PaletteItem[] = [];
  for (const from of ['INT', 'DINT', 'UINT', 'UDINT', 'REAL', 'LREAL', 'BOOL', 'TIME']) {
    for (const to of CAST_TYPES) {
      if (from === to) continue;
      items.push(
        op(
          `${from}_TO_${to}`,
          `${from} → ${to}`,
          `Convert a value from ${from} to ${to}. Numeric conversions follow IEC 61131-3 range and rounding rules; check the target range before narrowing.`,
          `${from}→${to}`,
        ),
      );
    }
  }
  return { name: 'Conversions', items };
}

/** Project POUs usable as blocks (FB / FUNCTION, not the edited POU). */
export function projectFbItems(pous: Pou[], self?: Pou): PaletteItem[] {
  return pous
    .filter((p) => p.kind !== 'program' && p.id !== self?.id)
    .map((p) => ({
      kind: (p.kind === 'function' ? 'function' : 'fb') as 'fb' | 'function',
      type: p.name,
      label: p.name,
      hint: `${p.kind === 'function' ? 'FUNCTION' : 'FUNCTION_BLOCK'} ${p.name}${
        p.interface.length ? ` — ${p.interface.map((v) => v.name).join(', ')}` : ''
      }`,
      description: p.description,
    }));
}

/** `FUNCTION_BLOCK <name>` declarations found in attached ST sources. */
export function libraryFbItems(sources: string[], pous: Pou[]): PaletteItem[] {
  const known = new Set(pous.map((p) => p.name.toUpperCase()));
  const seen = new Set<string>();
  const out: PaletteItem[] = [];
  for (const src of sources) {
    // \b keeps END_FUNCTION_BLOCK / END_FUNCTION from matching
    const re = /\b(FUNCTION_BLOCK|FUNCTION)\s+([A-Za-z_]\w*)/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(src))) {
      const name = m[2]!;
      const up = name.toUpperCase();
      if (known.has(up) || seen.has(up)) continue;
      seen.add(up);
      const doc = extractStDoc(src, name);
      out.push({
        kind: m[1]!.toUpperCase() === 'FUNCTION' ? 'function' : 'fb',
        type: name,
        label: name,
        hint: `library ${m[1]!.toUpperCase() === 'FUNCTION' ? 'FUNCTION' : 'FB'} ${name}`,
        description: doc.description,
      });
    }
  }
  return out.sort((a, b) => a.type.localeCompare(b.type));
}

/** Filter a palette group by a free-text query (label, type, hint, or description). */
export function filterGroup(g: PaletteGroup, q: string): PaletteGroup | undefined {
  const needle = q.trim().toUpperCase();
  if (!needle) return g;
  const items = g.items.filter((i) =>
    [i.type, i.label, i.hint, i.description ?? ''].some((t) => t.toUpperCase().includes(needle)),
  );
  return items.length ? { name: g.name, items } : undefined;
}

/* ---------------- live values ---------------- */

/**
 * Catalog keys carrying a block pin's live value.
 *
 * The runtime's SMAP export includes FB instance members, so every
 * `fb`/`function` pin is readable as `plc.<pou>.<instance>.<member>`.
 * Variable blocks read their var / io-channel entry. Operator outputs
 * are scan temporaries and are not exported — they return no keys.
 */
export function pinKeys(
  pou: Pou,
  b: Block,
  pinName: string,
  values: Map<string, unknown>,
): string[] {
  const base = `plc.${pou.name}`;
  switch (b.kind) {
    case 'variable': {
      if (!b.name) return [];
      return [b.at ? `${base}.__io_${b.name}` : '', `${base}.${b.name}`].filter(Boolean);
    }
    case 'fb':
    case 'function': {
      if (!b.instance) return [];
      return [`${base}.${b.instance}.${pinName}`, `${base}.${b.instance}.${pinName.toUpperCase()}`];
    }
    case 'device': {
      /* channel pins alias located vars — the runtime exports them as
       * process-image channels plc.image.<I|Q|M>.ch.<pou>.__dev<id>_<PIN> */
      const pin = (b.pins ?? []).find((p) => p.name === pinName);
      const region = (pin?.at ?? b.at ?? '').toUpperCase().startsWith('%Q')
        ? 'Q'
        : (pin?.at ?? b.at ?? '').toUpperCase().startsWith('%M')
          ? 'M'
          : 'I';
      const vn = `__dev${b.id}_${(pin?.name ?? pinName).replace(/[^A-Za-z0-9_]/g, '_')}`;
      return [
        `${base}.${vn}`,
        `plc.image.${region}.ch.${pou.name}.${vn}`,
        `plc.image.${region}.ch.${vn}`,
      ];
    }
    default:
      return [];
  }
}

/** First live value for a pin, or undefined. */
export function livePin(
  pou: Pou,
  b: Block,
  pinName: string,
  values?: Map<string, unknown>,
): unknown {
  if (!values) return undefined;
  for (const k of pinKeys(pou, b, pinName, values)) if (values.has(k)) return values.get(k);
  return undefined;
}

/** Signature helper re-export so panels don't import sigs directly. */
export { blockSig };
