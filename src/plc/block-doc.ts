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
  const add = (name: string, dir: 'in' | 'out') => {
    if (!name || seen.has(`${dir}:${name}`)) return;
    seen.add(`${dir}:${name}`);
    const v = iface.get(name.toUpperCase());
    const ty =
      types?.get(`${dir}:${name}`) ??
      v?.type ??
      builtinTy[name] ??
      (pou?.kind === 'function' && dir === 'out' ? pou.ret_ty : undefined);
    out.push({
      name,
      dir,
      ...(ty ? { ty } : {}),
      ...(v?.init ? { init: v.init } : {}),
      ...(v?.description ? { description: v.description } : {}),
    });
  };
  for (const p of sig.ins) add(p, 'in');
  for (const p of sig.outs) add(p, 'out');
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
    description: item.description ?? item.hint,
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
