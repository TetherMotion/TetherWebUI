/**
 * Block documentation cards — the shared description/interface model and
 * the styled HTML tooltip used by the block library and the FBD canvas.
 *
 * Native `title` tooltips cannot show a structured interface and are
 * unreliable in SVG, so documentation is rendered as a fixed-position
 * card in the document body. The card contains the source description,
 * the POU kind, and every input/output pin with its direction, type, and
 * source comment where available.
 */
import { Block, IfaceVar, Pou } from './model';
import type { PaletteItem } from './palette';
import { blockSig, type PinSig } from './sigs';
import { TIME_LITERAL_FORMAT_DOC } from './duration';

export interface BlockDocPin {
  name: string;
  dir: 'in' | 'out' | 'inout';
  ty?: string;
  init?: string;
  description?: string;
}

export interface BlockDoc {
  name: string;
  kind: string;
  description?: string;
  pins: BlockDocPin[];
  source?: string;
}

const KIND_LABEL: Record<string, string> = {
  operator: 'OPERATOR',
  fb: 'FUNCTION_BLOCK',
  function: 'FUNCTION',
  device: 'DEVICE',
  variable: 'VARIABLE',
  st: 'INLINE ST',
};

const BUILTIN_PIN_TY: Record<string, Record<string, string>> = {
  TON: { IN: 'BOOL', PT: 'TIME', Q: 'BOOL', ET: 'TIME' },
  TOF: { IN: 'BOOL', PT: 'TIME', Q: 'BOOL', ET: 'TIME' },
  TP: { IN: 'BOOL', PT: 'TIME', Q: 'BOOL', ET: 'TIME' },
  T_RETRIG: { IN: 'BOOL', PT: 'TIME', Q: 'BOOL', ET: 'TIME' },
  T_BLINK: { IN: 'BOOL', PT: 'TIME', Q: 'BOOL', ET: 'TIME' },
  T_WATCHDOG: { IN: 'BOOL', PT: 'TIME', Q: 'BOOL', ET: 'TIME' },
  T_ACCUM: { IN: 'BOOL', R: 'BOOL', PT: 'TIME', Q: 'BOOL', ET: 'TIME' },
  R_TRIG: { CLK: 'BOOL', Q: 'BOOL' },
  F_TRIG: { CLK: 'BOOL', Q: 'BOOL' },
  SR: { S1: 'BOOL', R: 'BOOL', Q1: 'BOOL' },
  RS: { S: 'BOOL', R1: 'BOOL', Q1: 'BOOL' },
  CTU: { CU: 'BOOL', R: 'BOOL', PV: 'INT', QU: 'BOOL', CV: 'INT' },
  CTD: { CD: 'BOOL', LD: 'BOOL', PV: 'INT', QD: 'BOOL', CV: 'INT' },
  CTUD: {
    CU: 'BOOL',
    CD: 'BOOL',
    R: 'BOOL',
    LD: 'BOOL',
    PV: 'INT',
    QU: 'BOOL',
    QD: 'BOOL',
    CV: 'INT',
  },
};

/** Pin descriptions for the builtin IEC FBs — they have no ST source. */
const BUILTIN_PIN_DESC: Record<string, Record<string, string>> = {
  TON: {
    IN: 'input — a rising edge starts timing, a falling edge resets Q and ET',
    PT: `preset time — how long IN must be TRUE before Q turns on. ${TIME_LITERAL_FORMAT_DOC}`,
    Q: 'TRUE once IN has been continuously TRUE for PT',
    ET: 'elapsed time — runs while IN is TRUE, capped at PT',
  },
  TOF: {
    IN: 'input — TRUE sets Q immediately; the falling edge starts the off-delay',
    PT: `preset time — how long Q stays on after IN falls. ${TIME_LITERAL_FORMAT_DOC}`,
    Q: 'TRUE while IN is TRUE and for PT after it fell',
    ET: 'elapsed time since IN fell — reset while IN is TRUE',
  },
  TP: {
    IN: 'trigger — a rising edge starts the pulse',
    PT: `pulse duration. ${TIME_LITERAL_FORMAT_DOC}`,
    Q: 'TRUE for exactly PT after the trigger, however IN behaves',
    ET: 'elapsed time inside the current pulse',
  },
  T_RETRIG: {
    IN: 'trigger — every rising edge restarts the pulse',
    PT: `pulse duration, restarted by each trigger. ${TIME_LITERAL_FORMAT_DOC}`,
    Q: 'TRUE for PT after the most recent trigger',
    ET: 'elapsed time inside the current pulse',
  },
  T_BLINK: {
    IN: 'enable — Q toggles only while IN is TRUE',
    PT: `half-period — Q stays on/off for PT each. ${TIME_LITERAL_FORMAT_DOC}`,
    Q: 'oscillating output — toggles every PT while IN is TRUE',
    ET: 'elapsed time since the last Q edge — resets to 0 at each toggle',
  },
  T_WATCHDOG: {
    IN: 'kick — every rising edge proves the watched process is alive',
    PT: `kick timeout — Q turns on when no edge arrives within PT. ${TIME_LITERAL_FORMAT_DOC}`,
    Q: 'TRUE while the time since the last IN edge is ≥ PT',
    ET: 'time since the last kick, capped at PT',
  },
  T_ACCUM: {
    IN: 'accumulate — ET grows only while IN is TRUE',
    R: 'reset — TRUE forces ET and Q back to zero',
    PT: `accumulation target. ${TIME_LITERAL_FORMAT_DOC}`,
    Q: 'TRUE once accumulated ET has reached PT — stays until R resets',
    ET: 'total time IN has been TRUE since the last reset',
  },
  R_TRIG: {
    CLK: 'input sampled every scan',
    Q: 'TRUE for exactly one scan when CLK changed FALSE→TRUE',
  },
  F_TRIG: {
    CLK: 'input sampled every scan',
    Q: 'TRUE for exactly one scan when CLK changed TRUE→FALSE',
  },
  SR: {
    S1: 'set — dominant: Q1 stays TRUE while both S1 and R are TRUE',
    R: 'reset — clears Q1 unless S1 is also TRUE',
    Q1: 'latched output',
  },
  RS: {
    S: 'set — sets Q1 unless R1 is also TRUE',
    R1: 'reset — dominant: Q1 stays FALSE while both S and R1 are TRUE',
    Q1: 'latched output',
  },
  CTU: {
    CU: 'count up — every rising edge increments CV',
    R: 'reset — TRUE forces CV back to 0',
    PV: 'preset value — the count at which QU turns on',
    QU: 'TRUE while CV ≥ PV',
    CV: 'current count value',
  },
  CTD: {
    CD: 'count down — every rising edge decrements CV',
    LD: 'load — TRUE copies PV into CV',
    PV: 'preset value — the start count loaded by LD',
    QD: 'TRUE while CV ≤ 0',
    CV: 'current count value',
  },
  CTUD: {
    CU: 'count up — every rising edge increments CV',
    CD: 'count down — every rising edge decrements CV',
    R: 'reset — TRUE forces CV back to 0 (dominant over LD)',
    LD: 'load — TRUE copies PV into CV',
    PV: 'preset value — upper threshold for QU / load value',
    QU: 'TRUE while CV ≥ PV',
    QD: 'TRUE while CV ≤ 0',
    CV: 'current count value',
  },
};

/** Block-level descriptions for the builtin IEC FBs. */
const BUILTIN_FB_DESC: Record<string, string> = {
  TON: 'On-delay timer — Q turns on after IN has been TRUE for PT.',
  TOF: 'Off-delay timer — Q follows IN immediately and stays on for PT after IN turns off.',
  TP: 'Pulse timer — a rising edge on IN produces a fixed-length TRUE pulse on Q.',
  T_RETRIG: 'Retriggerable pulse timer — each rising edge on IN restarts the PT-long pulse.',
  T_BLINK: 'Blinking timer — Q toggles every PT while IN is TRUE.',
  T_WATCHDOG: 'Watchdog timer — Q turns TRUE when IN has not produced a rising edge within PT.',
  T_ACCUM: 'Accumulating timer — ET sums IN-on time until it reaches PT; R resets.',
  R_TRIG: 'Rising-edge detector — Q pulses for one scan when CLK goes FALSE→TRUE.',
  F_TRIG: 'Falling-edge detector — Q pulses for one scan when CLK goes TRUE→FALSE.',
  SR: 'Set-dominant bistable latch — set wins over reset.',
  RS: 'Reset-dominant bistable latch — reset wins over set.',
  CTU: 'Up counter — counts rising edges on CU up to PV.',
  CTD: 'Down counter — counts rising edges on CD down from PV to zero.',
  CTUD: 'Up/down counter — combines CU/CD counting with independent QU/QD thresholds.',
};

/**
 * Operator pin description. Operators are generic — the description
 * explains the pin's role in the operation rather than the operation.
 */
export function opPinDesc(
  typeRef: string,
  pin: string,
  dir: 'in' | 'out',
  index: number,
): string | undefined {
  const t = typeRef.toUpperCase();
  const p = pin.toUpperCase();
  if (t === 'SEL') {
    if (dir === 'out') return 'IN0 when G is FALSE, IN1 when G is TRUE';
    if (p === 'G') return 'selector — FALSE picks IN0, TRUE picks IN1';
    if (p === 'IN0') return 'value passed through while G is FALSE';
    if (p === 'IN1') return 'value passed through while G is TRUE';
  }
  if (t === 'MUX') {
    if (dir === 'out') return 'copy of the input selected by K';
    if (p === 'K') return 'selector — index (0-based) of the input passed through';
    if (p.startsWith('IN')) return `candidate input — passed through when K = ${index - 1}`;
  }
  if (t === 'LIMIT') {
    if (dir === 'out') return 'IN clamped into the range MN…MX';
    if (p === 'MN') return 'lower bound of the output range';
    if (p === 'IN') return 'input value to clamp';
    if (p === 'MX') return 'upper bound of the output range';
  }
  const OPERAND: Record<string, string> = {
    AND: 'logical AND of all inputs',
    OR: 'logical OR of all inputs',
    XOR: 'logical XOR of all inputs',
    ADD: 'sum of all inputs',
    MUL: 'product of all inputs',
    MIN: 'smallest of the inputs',
    MAX: 'largest of the inputs',
  };
  if (OPERAND[t]) {
    if (dir === 'out') return OPERAND[t];
    return `operand ${index + 1} — the operation extends to every wired input`;
  }
  const BIN: Record<string, [string, string, string]> = {
    SUB: ['minuend — the value subtracted from', 'subtrahend — the value subtracted', 'IN0 − IN1'],
    DIV: ['dividend — the value being divided', 'divisor — the value divided by', 'IN0 / IN1'],
    MOD: [
      'dividend — the value being divided',
      'divisor — the modulus base',
      'remainder of IN0 / IN1',
    ],
    SHL: ['value to shift', 'number of bit positions', 'IN0 shifted left by IN1 bits'],
    SHR: ['value to shift', 'number of bit positions', 'IN0 shifted right by IN1 bits'],
    ROL: ['value to rotate', 'number of bit positions', 'IN0 rotated left by IN1 bits'],
    ROR: ['value to rotate', 'number of bit positions', 'IN0 rotated right by IN1 bits'],
    GT: ['left operand', 'right operand', 'TRUE while IN0 > IN1'],
    GE: ['left operand', 'right operand', 'TRUE while IN0 ≥ IN1'],
    LT: ['left operand', 'right operand', 'TRUE while IN0 < IN1'],
    LE: ['left operand', 'right operand', 'TRUE while IN0 ≤ IN1'],
    EQ: ['left operand', 'right operand', 'TRUE while IN0 = IN1'],
    NE: ['left operand', 'right operand', 'TRUE while IN0 ≠ IN1'],
  };
  const bin = BIN[t];
  if (bin) {
    if (dir === 'out') return bin[2];
    return bin[Math.min(index, 1)];
  }
  if (t === 'NOT') return dir === 'out' ? 'logical negation of IN' : 'input to negate';
  if (t === 'MOVE') return dir === 'out' ? 'unmodified copy of IN' : 'value to copy';
  if (t === 'ABS') return dir === 'out' ? 'absolute value of IN' : 'input value';
  if (t.includes('_TO_')) {
    const [, to] = t.split('_TO_');
    return dir === 'out' ? `IN converted to ${to}` : 'value to convert';
  }
  return undefined;
}

/**
 * Resolved description for one named pin of a block type — library/project
 * ST comment first, then the builtin FB table, then operator generics.
 */
export function pinDescription(
  typeRef: string,
  pin: string,
  pous: Pou[],
  dir?: 'in' | 'out',
  index = 0,
): string | undefined {
  const up = pin.toUpperCase();
  const pou = pous.find((p) => p.name.toUpperCase() === typeRef.toUpperCase());
  const v = pou?.interface.find((x) => x.name.toUpperCase() === up);
  if (v?.description) return v.description;
  const builtin = BUILTIN_PIN_DESC[typeRef.toUpperCase()]?.[up];
  if (builtin) return builtin;
  if (dir) return opPinDesc(typeRef, pin, dir, index);
  return undefined;
}

/** Resolved block-level description for a builtin FB, if any. */
export function builtinFbDesc(typeRef: string): string | undefined {
  return BUILTIN_FB_DESC[typeRef.toUpperCase()];
}

function pinMap(pou: Pou | undefined): Map<string, IfaceVar> {
  return new Map((pou?.interface ?? []).map((p) => [p.name.toUpperCase(), p]));
}

function pinsFromSig(
  sig: PinSig,
  pou: Pou | undefined,
  typeRef: string,
  types?: Map<string, string>,
): BlockDocPin[] {
  const iface = pinMap(pou);
  const builtinTy = BUILTIN_PIN_TY[typeRef.toUpperCase()] ?? {};
  const out: BlockDocPin[] = [];
  const seen = new Set<string>();
  const add = (name: string, dir: 'in' | 'out', index: number) => {
    if (!name || seen.has(`${dir}:${name}`)) return;
    seen.add(`${dir}:${name}`);
    const v = iface.get(name.toUpperCase());
    const ty =
      types?.get(`${dir}:${name}`) ??
      v?.type ??
      builtinTy[name] ??
      (pou?.kind === 'function' && dir === 'out' ? pou.ret_ty : undefined);
    const description =
      v?.description ??
      BUILTIN_PIN_DESC[typeRef.toUpperCase()]?.[name.toUpperCase()] ??
      opPinDesc(typeRef, name, dir, index);
    out.push({
      name,
      dir,
      ...(ty ? { ty } : {}),
      ...(v?.init ? { init: v.init } : {}),
      ...(description ? { description } : {}),
    });
  };
  sig.ins.forEach((p, i) => add(p, 'in', i));
  sig.outs.forEach((p, i) => add(p, 'out', i));
  return out;
}

function findPou(pous: Pou[], name: string): Pou | undefined {
  const up = name.toUpperCase();
  return pous.find((p) => p.name.toUpperCase() === up);
}

function minimalBlock(kind: Block['kind'], typeRef: string): Block {
  return {
    id: 0,
    kind,
    type_ref: typeRef,
    pos: { x: 0, y: 0 },
    params: {},
    exec_order: 0,
    negated: [],
    comment: '',
  };
}

/** Documentation for a palette/library item. */
export function blockDocForItem(item: PaletteItem, pous: Pou[] = []): BlockDoc {
  if (item.kind === 'device') {
    return {
      name: item.type || item.label,
      kind: KIND_LABEL.device!,
      description:
        item.description ??
        item.hint ??
        'Fieldbus terminal block. Each configured channel becomes a process-image pin.',
      pins: [],
    };
  }
  const b = minimalBlock(
    item.kind === 'function' ? 'function' : item.kind === 'fb' ? 'fb' : 'operator',
    item.type,
  );
  const pou = findPou(pous, item.type);
  const sig = blockSig(b, pous);
  return {
    name: item.type || item.label,
    kind: KIND_LABEL[item.kind] ?? item.kind.toUpperCase(),
    description: item.description ?? item.hint ?? builtinFbDesc(item.type),
    pins: pinsFromSig(sig, pou, item.type),
    ...(item.lib && item.srcFile ? { source: `${item.lib}/${item.srcFile}` } : {}),
  };
}

/** Documentation for a block placed on an FBD canvas. */
export function blockDocForBlock(
  b: Block,
  pous: Pou[] = [],
  pinTypes?: Map<string, string>,
  fallback?: PaletteItem,
): BlockDoc {
  if (b.kind === 'variable') {
    return {
      name: b.name || b.at || 'variable',
      kind: KIND_LABEL.variable!,
      description:
        b.comment || 'Interface variable block. Wires read or write the named POU variable.',
      pins: [],
      ...(b.at ? { source: b.at } : {}),
    };
  }
  if (b.kind === 'device') {
    const item = fallback;
    return {
      name: b.type_ref || b.name || 'device',
      kind: KIND_LABEL.device!,
      description:
        item?.description ??
        item?.hint ??
        b.comment ??
        'Fieldbus terminal block. Each channel aliases a process-image location.',
      pins: (b.pins ?? []).map((p) => ({
        name: p.name,
        dir: p.kind === 'var_output' ? 'out' : p.kind === 'var_in_out' ? 'inout' : 'in',
        ...(p.type ? { ty: p.type } : {}),
        ...(p.at ? { init: p.at } : {}),
        ...(p.description ? { description: p.description } : {}),
      })),
      ...(b.endpoint ? { source: b.endpoint } : {}),
    };
  }
  if (b.kind === 'st') {
    const pins = (b.pins ?? []).map((p) => ({
      name: p.name,
      dir: p.kind === 'var_output' ? 'out' : p.kind === 'var_in_out' ? 'inout' : 'in',
      ...(p.type ? { ty: p.type } : {}),
      ...(p.description ? { description: p.description } : {}),
    })) as BlockDocPin[];
    return {
      name: b.type_ref || 'inline ST',
      kind: KIND_LABEL.st!,
      description:
        b.comment ||
        'Inline Structured Text block. The compiler expands it into a generated FUNCTION_BLOCK; CODE holds the body.',
      pins,
    };
  }
  const pou = findPou(pous, b.type_ref);
  const item = fallback;
  const sig = blockSig(b, pous);
  return {
    name: b.type_ref || b.kind,
    kind: KIND_LABEL[b.kind] ?? b.kind.toUpperCase(),
    description:
      pou?.description ??
      item?.description ??
      item?.hint ??
      builtinFbDesc(b.type_ref) ??
      b.comment ??
      `${b.type_ref || b.kind} block.`,
    pins: pinsFromSig(sig, pou, b.type_ref, pinTypes),
    ...(item?.lib && item.srcFile ? { source: `${item.lib}/${item.srcFile}` } : {}),
  };
}

let tipEl: HTMLDivElement | undefined;

function makeEl<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text !== undefined) el.textContent = text;
  return el;
}

function renderTip(doc: BlockDoc): HTMLDivElement {
  const tip = makeEl('div', 'block-doc-tip');
  tip.setAttribute('role', 'tooltip');
  const head = makeEl('div', 'block-doc-head');
  head.append(makeEl('b', 'block-doc-name', doc.name), makeEl('span', 'block-doc-kind', doc.kind));
  tip.appendChild(head);
  if (doc.description) tip.appendChild(makeEl('div', 'block-doc-desc', doc.description));
  if (doc.pins.length) {
    const table = makeEl('table', 'block-doc-pins');
    const thead = makeEl('thead');
    const hr = makeEl('tr');
    for (const h of ['', 'Pin', 'Type', 'Description']) hr.appendChild(makeEl('th', undefined, h));
    thead.appendChild(hr);
    table.appendChild(thead);
    const tbody = makeEl('tbody');
    for (const p of doc.pins) {
      const tr = makeEl('tr');
      tr.appendChild(
        makeEl('td', `block-doc-dir d-${p.dir}`, p.dir === 'inout' ? 'I/O' : p.dir.toUpperCase()),
      );
      tr.appendChild(makeEl('td', 'block-doc-pin', p.name));
      tr.appendChild(makeEl('td', 'block-doc-ty', `${p.ty ?? '—'}${p.init ? ` = ${p.init}` : ''}`));
      tr.appendChild(makeEl('td', 'block-doc-pindesc', p.description ?? ''));
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    tip.appendChild(table);
  }
  if (doc.source) tip.appendChild(makeEl('div', 'block-doc-source', doc.source));
  return tip;
}

function placeTip(tip: HTMLElement, anchor: Element): void {
  const a = anchor.getBoundingClientRect();
  const gap = 10;
  tip.style.left = '-9999px';
  tip.style.top = '-9999px';
  const r = tip.getBoundingClientRect();
  let left = a.right + gap;
  let top = a.top;
  if (left + r.width > window.innerWidth - 8) left = a.left - r.width - gap;
  if (left < 8) left = Math.min(Math.max(8, a.left), window.innerWidth - r.width - 8);
  if (top + r.height > window.innerHeight - 8) top = a.bottom - r.height;
  top = Math.max(8, Math.min(top, window.innerHeight - r.height - 8));
  tip.style.left = `${Math.round(left)}px`;
  tip.style.top = `${Math.round(top)}px`;
}

/** Show the documentation card beside `anchor` (replacing any open card). */
export function showBlockDoc(anchor: Element, doc: BlockDoc): void {
  hideBlockDoc();
  if (typeof document === 'undefined') return;
  tipEl = renderTip(doc);
  document.body.appendChild(tipEl);
  placeTip(tipEl, anchor);
}

/** Close the current documentation card. */
export function hideBlockDoc(): void {
  tipEl?.remove();
  tipEl = undefined;
}
