import { describe, expect, it } from 'vitest';
import './fbd-canvas';
import type { FbdCanvas } from './fbd-canvas';
import { Pou } from './model';
import { deviceChannelPins, type DiscoveredDeviceSpec } from './deploymap';
import { hideContextMenu } from '../ctxmenu';

function makePou(): Pou {
  return {
    id: 'P1',
    name: 'P1',
    kind: 'program',
    en_eno: 'inherit',
    interface: [],
    networks: [
      {
        id: 'net1',
        kind: 'fbd',
        label: '',
        comments: [],
        assocs: [],
        labels: [],
        jumps: [],
        returns: [],
        blocks: [
          {
            id: 1,
            kind: 'variable',
            type_ref: '',
            pos: { x: 1, y: 2 },
            params: {},
            exec_order: 0,
            negated: [],
            comment: '',
            role: 'in',
            name: 'start',
            at: '%IX0.0',
          },
          {
            id: 2,
            kind: 'operator',
            type_ref: 'AND',
            pos: { x: 8, y: 2 },
            params: {},
            exec_order: 0,
            negated: [],
            comment: '',
          },
        ],
        wires: [],
      },
    ],
  };
}

function mount(): { cv: FbdCanvas; pou: Pou } {
  const pou = makePou();
  const cv = document.createElement('fbd-canvas') as FbdCanvas;
  cv.pou = pou;
  cv.pous = [pou];
  document.body.appendChild(cv);
  return { cv, pou };
}

function scannedSpec(): DiscoveredDeviceSpec {
  return {
    type_ref: 'EL1110',
    endpoint: 'el1110.c1',
    comment: 'EL1110 — 4 DI · 4 DO',
    pins: [
      ...deviceChannelPins({ channel: 'DI', count: 4, ty: 'BOOL', base: 1 }),
      ...deviceChannelPins({ channel: 'DO', count: 4, ty: 'BOOL', base: 0 }),
    ],
  };
}

describe('fbd-canvas', () => {
  it('renders blocks with pins and reports unconnected inputs', async () => {
    const { cv } = mount();
    await cv.updateComplete;
    expect(cv.querySelectorAll('.fbd-block').length).toBe(2);
    expect(cv.querySelectorAll('.fbd-pin.in').length).toBe(3); // 2 required + 1 spare
    expect(cv.validate().some((d) => d.includes('unconnected'))).toBe(true);
    cv.remove();
  });

  it('shows the block comment and custom background color', async () => {
    const { cv, pou } = mount();
    await cv.updateComplete;
    const b = pou.networks[0]!.blocks[1]!;
    const g = [...cv.querySelectorAll<SVGGElement>('.fbd-block')].find(
      (el) => el.dataset.block === String(b.id),
    )!;
    const rect = g.querySelector<SVGRectElement>('.fbd-rect')!;
    const h0 = Number(rect.getAttribute('height'));

    b.comment = 'gate the heater\nonly at night';
    b.bg_color = '#dbeafe';
    cv.requestUpdate();
    await cv.updateComplete;

    const g2 = [...cv.querySelectorAll<SVGGElement>('.fbd-block')].find(
      (el) => el.dataset.block === String(b.id),
    )!;
    const rect2 = g2.querySelector<SVGRectElement>('.fbd-rect')!;
    const comment = g2.querySelector('.fbd-comment')!;
    expect(comment.textContent).toContain('gate the heater only at night');
    expect(comment.querySelector('title')?.textContent).toBe('gate the heater only at night');
    expect(rect2.getAttribute('style')).toContain('fill:#dbeafe');
    expect(Number(rect2.getAttribute('height'))).toBe(h0 + 14);
    cv.remove();
  });

  it('edits block comment and color from the settings panel', async () => {
    const { cv, pou } = mount();
    await cv.updateComplete;
    const b = pou.networks[0]!.blocks[0]!;
    cv.selIds = new Set([b.id]);
    cv.requestUpdate();
    await cv.updateComplete;

    const commentIn = [...cv.querySelectorAll<HTMLInputElement>('.fbd-props input')].find(
      (i) => i.placeholder === 'block note',
    )!;
    commentIn.value = 'start button';
    commentIn.dispatchEvent(new Event('change'));
    await cv.updateComplete;
    expect(b.comment).toBe('start button');

    const colorIn = cv.querySelector<HTMLInputElement>('.fbd-colorin')!;
    colorIn.value = '#ff0000';
    colorIn.dispatchEvent(new Event('change'));
    await cv.updateComplete;
    expect(b.bg_color).toBe('#ff0000');
    const g = cv.querySelector<SVGGElement>(`.fbd-block[data-block="${b.id}"]`)!;
    expect(g.querySelector('.fbd-rect')!.getAttribute('style')).toContain('fill:#ff0000');

    const reset = [...cv.querySelectorAll<HTMLButtonElement>('.fbd-colorctl .chip-btn')].find(
      (x) => x.textContent?.trim() === 'default',
    )!;
    reset.click();
    await cv.updateComplete;
    expect(b.bg_color).toBeUndefined();
    cv.remove();
  });

  it('offers the full operator + builtin set in a searchable block library', async () => {
    const { cv } = mount();
    await cv.updateComplete;
    cv.querySelector<HTMLButtonElement>('.fbd-libbtn')!.click();
    await cv.updateComplete;
    const labels = [...cv.querySelectorAll('.fbd-lib .fbd-lib-label')].map((b) => b.textContent);
    for (const t of ['AND', 'OR', 'XOR', 'NOT', 'ADD', 'SUB', 'MUL', 'DIV', 'MOD', 'ABS',
      'MIN', 'MAX', 'GT', 'GE', 'LT', 'LE', 'EQ', 'NE', 'SEL', 'LIMIT', 'MUX', 'MOVE',
      'SHL', 'SHR', 'ROL', 'ROR', 'TON', 'TOF', 'TP', 'R_TRIG', 'F_TRIG', 'CTU', 'CTD',
      'CTUD', 'SR', 'RS'])
      expect(labels).toContain(t);
    // conversions collapse to a picker tile until searched
    expect(labels).toContain('Convert value…');
    expect(cv.querySelectorAll('.fbd-lib-group').length).toBeGreaterThanOrEqual(8);
    // search narrows the library
    const q = cv.querySelector<HTMLInputElement>('.fbd-lib-q')!;
    q.value = 'tON';
    q.dispatchEvent(new Event('input'));
    await cv.updateComplete;
    const filtered = [...cv.querySelectorAll('.fbd-lib .fbd-lib-label')].map((b) => b.textContent);
    expect(filtered).toEqual(['TON']);
    // …and casts surface as real items under search
    q.value = 'real→dint';
    q.dispatchEvent(new Event('input'));
    await cv.updateComplete;
    const casts = [...cv.querySelectorAll('.fbd-lib .fbd-lib-label')].map((b) => b.textContent);
    expect(casts).toContain('REAL→DINT');
    cv.remove();
  });

  it('searches descriptions and shows a visual documentation card', async () => {
    const { cv } = mount();
    await cv.updateComplete;
    cv.querySelector<HTMLButtonElement>('.fbd-libbtn')!.click();
    await cv.updateComplete;
    const q = cv.querySelector<HTMLInputElement>('.fbd-lib-q')!;
    q.value = 'on-delay timer';
    q.dispatchEvent(new Event('input'));
    await cv.updateComplete;
    const labels = [...cv.querySelectorAll('.fbd-lib .fbd-lib-label')].map((b) => b.textContent);
    expect(labels).toEqual(['TON']);

    const btn = cv.querySelector<HTMLButtonElement>('.fbd-lib-item')!;
    btn.dispatchEvent(new Event('pointerenter'));
    const tip = document.body.querySelector('.block-doc-tip');
    expect(tip).not.toBeNull();
    expect(tip!.textContent).toContain('On-delay timer');
    expect(tip!.textContent).toContain('PT');
    expect(tip!.textContent).toContain('TIME');
    expect(tip!.querySelectorAll('.block-doc-pins tbody tr').length).toBe(4);
    btn.dispatchEvent(new Event('pointerleave'));
    expect(document.body.querySelector('.block-doc-tip')).toBeNull();
    cv.remove();
  });

  it('typechecks wires and pins, with severities', async () => {
    const { cv, pou } = mount();
    pou.interface = [
      { name: 'B', kind: 'var_input', type: 'BOOL' },
      { name: 'R', kind: 'var_output', type: 'REAL' },
    ];
    const net = pou.networks[0]!;
    net.blocks = [
      { id: 1, kind: 'variable', type_ref: '', pos: { x: 1, y: 2 }, params: {}, exec_order: 0, negated: [], comment: '', role: 'in', name: 'B' },
      { id: 2, kind: 'operator', type_ref: 'MOVE', pos: { x: 8, y: 2 }, params: {}, exec_order: 0, negated: [], comment: '' },
      { id: 3, kind: 'variable', type_ref: '', pos: { x: 20, y: 2 }, params: {}, exec_order: 0, negated: [], comment: '', role: 'out', name: 'R' },
    ];
    net.wires = [
      { id: 10, src: { block: 1, port: 0 }, dsts: [{ block: 2, port: 0 }] },
      { id: 11, src: { block: 2, port: 0 }, dsts: [{ block: 3, port: 0 }] },
    ];
    cv.requestUpdate();
    await cv.updateComplete;
    const issues = cv.validateIssues();
    const errs = issues.filter((i) => i.severity === 'error').map((i) => i.message);
    expect(errs.join('\n')).toMatch(/type mismatch: BOOL → REAL/);
    // the offending wire and pin are marked
    expect(cv.querySelectorAll('.fbd-wire.err').length).toBe(1);
    expect(cv.querySelectorAll('.fbd-pin.err').length).toBeGreaterThan(0);
    // status strip reports the count
    expect(cv.querySelector('.fbd-status')!.textContent).toMatch(/1 error/);
    // pin types are exposed as tooltips
    const titles = [...cv.querySelectorAll('.fbd-pin title')].map((t) => t.textContent);
    expect(titles.join('|')).toMatch(/BOOL/);
    cv.remove();
  });

  it('shows live values on FB pins from the catalog', async () => {
    const { cv, pou } = mount();
    pou.name = 'Main';
    // library FB decl (the IDE passes these parsed from attached sources)
    cv.pous = [
      pou,
      {
        id: 'lib:FB_AtcPid',
        name: 'FB_AtcPid',
        kind: 'function_block',
        en_eno: 'off',
        networks: [],
        interface: [
          { name: 'Setpoint', kind: 'var_input', type: 'LREAL' },
          { name: 'Actual', kind: 'var_input', type: 'LREAL' },
          { name: 'Out', kind: 'var_output', type: 'LREAL' },
        ],
      },
    ];
    const net = pou.networks[0]!;
    net.blocks.push({
      id: 40, kind: 'fb', type_ref: 'FB_AtcPid', instance: 'ctl', pos: { x: 24, y: 2 },
      params: {}, exec_order: 0, negated: [], comment: '',
    });
    cv.values = new Map<string, unknown>([
      ['plc.Main.ctl.Out', 42.5],
      ['plc.Main.ctl.Setpoint', 150],
    ]);
    cv.requestUpdate();
    await cv.updateComplete;
    const live = [...cv.querySelectorAll('.fbd-pin-live')].map((t) => t.textContent);
    expect(live).toContain('42.500');
    expect(live).toContain('150');
    cv.remove();
  });

  it('treats user/library FB inputs as optional but builtin pins as required', async () => {
    const { cv, pou } = mount();
    await cv.updateComplete;
    const net = pou.networks[0]!;
    const mk = (id: number, kind: 'fb' | 'st', type: string): void => {
      net.blocks.push({
        id,
        kind,
        type_ref: type,
        instance: `i${id}`,
        pos: { x: 20 + id, y: 8 },
        params: {},
        exec_order: 0,
        negated: [],
        comment: '',
        ...(kind === 'st'
          ? { pins: [{ name: 'A', kind: 'var_input' as const, type: 'REAL' }] }
          : {}),
      });
    };
    mk(40, 'fb', 'FB_AtcProfile'); // library FB: HOLD/RESET/... optional
    mk(41, 'fb', 'TON'); // builtin: IN/PT required
    mk(42, 'st', 'ST'); // inline ST pin: required
    cv.requestUpdate();
    await cv.updateComplete;
    const diags = cv.validate().join('\n');
    expect(diags).not.toMatch(/b40 .*unconnected/);
    expect(diags).toMatch(/b41 TON: input IN unconnected/);
    expect(diags).toMatch(/b42 ST: input A unconnected/);
    cv.remove();
  });

  it('adds a block from the palette', async () => {
    const { cv, pou } = mount();
    await cv.updateComplete;
    cv.querySelector<HTMLButtonElement>('.fbd-libbtn')!.click();
    await cv.updateComplete;
    const btn = [...cv.querySelectorAll<HTMLButtonElement>('.fbd-lib-item')].find(
      (b) => b.querySelector('.fbd-lib-label')?.textContent === 'TON',
    )!;
    btn.click();
    await cv.updateComplete;
    expect(pou.networks[0]!.blocks.length).toBe(3);
    expect(pou.networks[0]!.blocks[2]!.type_ref).toBe('TON');
    cv.remove();
  });

  it('wires an out pin to an in pin via pointer events', async () => {
    const { cv, pou } = mount();
    await cv.updateComplete;
    const blocks = cv.querySelectorAll('.fbd-block');
    const outPin = blocks[0]!.querySelector('.fbd-pin.out')!;
    const inPin = blocks[1]!.querySelectorAll('.fbd-pin.in')[0]!;
    outPin.dispatchEvent(
      new MouseEvent('pointerdown', { bubbles: true, clientX: 10, clientY: 10 }),
    );
    inPin.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 20, clientY: 20 }));
    await cv.updateComplete;
    const wires = pou.networks[0]!.wires;
    expect(wires.length).toBe(1);
    expect(wires[0]!.src.block).toBe(1);
    expect(wires[0]!.dsts[0]).toEqual({ block: 2, port: 0 });
    cv.remove();
  });

  it('color-codes pins and wires by inferred data type', async () => {
    const { cv, pou } = mount();
    await cv.updateComplete;
    const net = pou.networks[0]!;
    net.wires.push({ id: 9, src: { block: 1, port: 0 }, dsts: [{ block: 2, port: 0 }] });
    cv.requestUpdate();
    await cv.updateComplete;
    // %IX0.0 seeds the variable out-pin as BOOL; the wire + both pins
    // it touches pick up the ty-bool accent, and hovering the net
    // shows the type name
    const wire = cv.querySelector('.fbd-wire')!;
    expect(wire.classList.contains('ty-bool')).toBe(true);
    expect(wire.querySelector('title')?.textContent).toBe('BOOL');
    const blocks = cv.querySelectorAll('.fbd-block');
    expect(blocks[0]!.querySelector('.fbd-pin.out')!.classList.contains('ty-bool')).toBe(true);
    expect(
      blocks[1]!.querySelector('.fbd-pin.in[data-pin="0"]')!.classList.contains('ty-bool'),
    ).toBe(true);
    cv.remove();
  });

  it('completes a drag wire when pointerup is retargeted to the svg', async () => {
    /* real browsers: setPointerCapture on the out-pin retargets pointerup
       so it bubbles to the svg, never reaching the in-pin — the canvas
       resolves the drop target via elementsFromPoint instead */
    const { cv, pou } = mount();
    await cv.updateComplete;
    const blocks = cv.querySelectorAll('.fbd-block');
    const outPin = blocks[0]!.querySelector('.fbd-pin.out')!;
    const inPin = blocks[1]!.querySelectorAll('.fbd-pin.in')[0]!;
    const svg = cv.querySelector('svg')!;
    const orig = document.elementsFromPoint;
    document.elementsFromPoint = (() => [inPin]) as typeof document.elementsFromPoint;
    try {
      outPin.dispatchEvent(
        new MouseEvent('pointerdown', { bubbles: true, clientX: 10, clientY: 10 }),
      );
      svg.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 20, clientY: 20 }));
      await cv.updateComplete;
      const wires = pou.networks[0]!.wires;
      expect(wires.length).toBe(1);
      expect(wires[0]!.src.block).toBe(1);
      expect(wires[0]!.dsts[0]).toEqual({ block: 2, port: 0 });
    } finally {
      document.elementsFromPoint = orig;
      cv.remove();
    }
  });

  it('deletes the selected block and its wires', async () => {
    const { cv, pou } = mount();
    await cv.updateComplete;
    const net = pou.networks[0]!;
    net.wires.push({ id: 9, src: { block: 1, port: 0 }, dsts: [{ block: 2, port: 0 }] });
    cv.requestUpdate();
    await cv.updateComplete;
    const blk = cv.querySelectorAll('.fbd-block')[1]!;
    blk.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 5, clientY: 5 }));
    await cv.updateComplete;
    cv.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
    await cv.updateComplete;
    expect(net.blocks.length).toBe(1);
    expect(net.wires.length).toBe(0);
    cv.remove();
  });

  it('P toggles the live probe flag on the selected wire', async () => {
    const { cv, pou } = mount();
    await cv.updateComplete;
    const net = pou.networks[0]!;
    net.wires.push({ id: 9, src: { block: 1, port: 0 }, dsts: [{ block: 2, port: 0 }] });
    cv.requestUpdate();
    await cv.updateComplete;
    cv.selWire = 9;
    cv.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', bubbles: true }));
    await cv.updateComplete;
    expect(net.wires[0]!.probe).toBe(true);
    expect(cv.querySelector('.fbd-wire')!.getAttribute('class')).toContain('probe');
    // second press clears it — the flag round-trips as absent, not false
    cv.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', bubbles: true }));
    await cv.updateComplete;
    expect(net.wires[0]!.probe).toBeUndefined();
    cv.remove();
  });

  it('undo restores the pre-mutation network', async () => {
    const { cv, pou } = mount();
    await cv.updateComplete;
    const before = pou.networks[0]!.blocks.length;
    cv.querySelector<HTMLButtonElement>('.fbd-libbtn')!.click();
    await cv.updateComplete;
    const btn = [...cv.querySelectorAll<HTMLButtonElement>('.fbd-lib-item')].find(
      (b) => b.querySelector('.fbd-lib-label')?.textContent === 'TON',
    )!;
    btn.click();
    await cv.updateComplete;
    expect(pou.networks[0]!.blocks.length).toBe(before + 1);
    cv.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }));
    await cv.updateComplete;
    expect(pou.networks[0]!.blocks.length).toBe(before);
    cv.remove();
  });

  it('marquee box-selects blocks; shift-click toggles membership', async () => {
    const { cv } = mount();
    await cv.updateComplete;
    const svg = cv.querySelector('svg')!;
    // drag a band over both blocks (vb offset -20,-20, scale 1)
    svg.dispatchEvent(
      new MouseEvent('pointerdown', { bubbles: true, clientX: 0, clientY: 0, button: 0 }),
    );
    svg.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 300, clientY: 200 }));
    svg.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 300, clientY: 200 }));
    await cv.updateComplete;
    expect(cv.selIds.size).toBe(2);
    // shift-click block 1 removes it from the selection
    cv.querySelectorAll('.fbd-block')[0]!.dispatchEvent(
      new MouseEvent('pointerdown', { bubbles: true, clientX: 5, clientY: 5, shiftKey: true }),
    );
    await cv.updateComplete;
    expect(cv.selIds.size).toBe(1);
    expect(cv.selIds.has(2)).toBe(true);
    cv.remove();
  });

  it('group drag moves every selected block by the same delta', async () => {
    const { cv, pou } = mount();
    await cv.updateComplete;
    cv.selIds = new Set([1, 2]);
    const blk2 = cv.querySelectorAll('.fbd-block')[1]!;
    blk2.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 0, clientY: 0 }));
    cv.querySelector('svg')!.dispatchEvent(
      new MouseEvent('pointermove', { bubbles: true, clientX: 50, clientY: 50 }),
    );
    cv.querySelector('svg')!.dispatchEvent(
      new MouseEvent('pointerup', { bubbles: true, clientX: 50, clientY: 50 }),
    );
    await cv.updateComplete;
    const [b1, b2] = pou.networks[0]!.blocks;
    expect(b1!.pos).toEqual({ x: 5, y: 6 });
    expect(b2!.pos).toEqual({ x: 12, y: 6 });
    cv.remove();
  });

  it('resizes the selected block with the corner handle', async () => {
    const { cv, pou } = mount();
    await cv.updateComplete;
    cv.selIds = new Set([1]);
    cv.requestUpdate();
    await cv.updateComplete;
    const handle = cv.querySelector<SVGRectElement>('.fbd-resize')!;
    expect(handle).toBeTruthy();
    handle.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 0, clientY: 0 }));
    const svg = cv.querySelector('svg')!;
    svg.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 112, clientY: 70 }));
    svg.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 112, clientY: 70 }));
    await cv.updateComplete;
    const b = pou.networks[0]!.blocks[0]!;
    expect(b.w).toBeGreaterThan(7 * 14);
    expect(b.h).toBeGreaterThan(2 * 24);
    expect(cv.querySelector<SVGRectElement>('.fbd-block .fbd-rect')!.getAttribute('width')).toBe(
      String(b.w),
    );
    cv.remove();
  });

  it('ctrl-c/ctrl-v pastes a remapped copy incl. internal wires', async () => {
    const { cv, pou } = mount();
    await cv.updateComplete;
    const net = pou.networks[0]!;
    net.wires.push({ id: 9, src: { block: 1, port: 0 }, dsts: [{ block: 2, port: 0 }] });
    cv.selIds = new Set([1, 2]);
    cv.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', ctrlKey: true, bubbles: true }));
    cv.dispatchEvent(new KeyboardEvent('keydown', { key: 'v', ctrlKey: true, bubbles: true }));
    await cv.updateComplete;
    expect(net.blocks.length).toBe(4);
    const [nb1, nb2] = net.blocks.slice(2);
    expect(nb1!.id).toBeGreaterThan(2);
    expect(nb1!.pos).toEqual({ x: 2, y: 3 });
    // internal wire remapped to the copies, not the originals
    const pasted = net.wires.find((w) => w.id !== 9)!;
    expect(pasted.src.block).toBe(nb1!.id);
    expect(pasted.dsts[0]!.block).toBe(nb2!.id);
    // undo restores the whole paste as one step (restore swaps the
    // network object — re-read it from the pou)
    cv.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }));
    await cv.updateComplete;
    const restored = pou.networks[0]!;
    expect(restored.blocks.length).toBe(2);
    expect(restored.wires.length).toBe(1);
    cv.remove();
  });

  it('align-left snaps the selection to the minimum x', async () => {
    const { cv, pou } = mount();
    await cv.updateComplete;
    cv.selIds = new Set([1, 2]);
    await cv.updateComplete;
    const btn = [...cv.querySelectorAll<HTMLButtonElement>('.fbd-props .chip-btn')].find((b) =>
      b.textContent?.includes('⇤'),
    )!;
    btn.click();
    await cv.updateComplete;
    const [b1, b2] = pou.networks[0]!.blocks;
    expect(b1!.pos.x).toBe(1);
    expect(b2!.pos.x).toBe(1);
    cv.remove();
  });

  it('delete removes every selected block and incident wires', async () => {
    const { cv, pou } = mount();
    await cv.updateComplete;
    const net = pou.networks[0]!;
    net.wires.push({ id: 9, src: { block: 1, port: 0 }, dsts: [{ block: 2, port: 0 }] });
    cv.selIds = new Set([1, 2]);
    cv.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
    await cv.updateComplete;
    expect(net.blocks.length).toBe(0);
    expect(net.wires.length).toBe(0);
    cv.remove();
  });

  it('adds an inline ST block with pins and code from the palette', async () => {
    const { cv, pou } = mount();
    await cv.updateComplete;
    const btn = [...cv.querySelectorAll<HTMLButtonElement>('.fbd-palette .chip-btn')].find(
      (b) => b.textContent === 'ST',
    )!;
    btn.click();
    await cv.updateComplete;
    const st = pou.networks[0]!.blocks.find((b) => b.kind === 'st')!;
    expect(st.pins).toEqual([
      { name: 'IN', kind: 'var_input', type: 'REAL' },
      { name: 'OUT', kind: 'var_output', type: 'REAL' },
    ]);
    expect(st.params.CODE).toContain('OUT := IN;');
    // the canvas derives the pins from the declared interface
    const block = [...cv.querySelectorAll('.fbd-block')].find((g) =>
      g.textContent?.includes('ST'),
    )!;
    expect(block.querySelectorAll('.fbd-pin.in').length).toBe(1);
    expect(block.querySelectorAll('.fbd-pin.out').length).toBe(1);
    cv.remove();
  });

  it('edits inline ST pins and body in the properties panel', async () => {
    const { cv, pou } = mount();
    await cv.updateComplete;
    const net = pou.networks[0]!;
    net.blocks.push({
      id: 30,
      kind: 'st',
      type_ref: 'ST',
      pos: { x: 20, y: 8 },
      params: { CFG: 'TRUE', CODE: 'Q := A;' },
      exec_order: 0,
      negated: [],
      comment: '',
      pins: [
        { name: 'A', kind: 'var_input', type: 'REAL' },
        { name: 'BUF', kind: 'var_in_out', type: 'DINT' },
        { name: 'Q', kind: 'var_output', type: 'REAL' },
      ],
    });
    cv.selIds = new Set([30]);
    cv.requestUpdate();
    await cv.updateComplete;
    const code = cv.querySelector<HTMLTextAreaElement>('.fbd-stcode')!;
    expect(code.value).toBe('Q := A;');
    code.value = 'Q := A * 2.0;';
    code.dispatchEvent(new Event('change'));
    await cv.updateComplete;
    expect(net.blocks[2]!.params.CODE).toBe('Q := A * 2.0;');
    // in_out pins show on both sides
    const blk = [...cv.querySelectorAll('.fbd-block')][2]!;
    expect(blk.querySelectorAll('.fbd-pin.in').length).toBe(2);
    expect(blk.querySelectorAll('.fbd-pin.out').length).toBe(2);
    cv.remove();
  });

  it('double-click opens full settings for every block kind', async () => {
    const { cv, pou } = mount();
    await cv.updateComplete;
    const net = pou.networks[0]!;
    net.blocks.push(
      {
        id: 30,
        kind: 'st',
        type_ref: 'ST',
        pos: { x: 20, y: 8 },
        params: { CODE: 'Q := A;' },
        exec_order: 0,
        negated: [],
        comment: '',
        pins: [
          { name: 'A', kind: 'var_input', type: 'REAL' },
          { name: 'Q', kind: 'var_output', type: 'REAL' },
        ],
      },
      {
        id: 31,
        kind: 'device',
        type_ref: 'EL2004',
        pos: { x: 40, y: 2 },
        params: {},
        exec_order: 0,
        negated: [],
        comment: '',
        endpoint: 'el2004.c1',
        pins: [{ name: 'DO0', kind: 'var_input', type: 'BOOL' }],
      },
      {
        id: 32,
        kind: 'fb',
        type_ref: 'TON',
        instance: 'i1',
        pos: { x: 20, y: 14 },
        params: {},
        exec_order: 0,
        negated: [],
        comment: '',
      },
      {
        id: 33,
        kind: 'function',
        type_ref: 'F_HaRealStr',
        pos: { x: 20, y: 20 },
        params: {},
        exec_order: 0,
        negated: [],
        comment: '',
      },
      {
        id: 34,
        kind: 'jump_target',
        type_ref: '',
        pos: { x: 20, y: 26 },
        params: {},
        exec_order: 0,
        negated: [],
        comment: '',
      },
    );
    cv.requestUpdate();
    await cv.updateComplete;

    const groups = [...cv.querySelectorAll<SVGGElement>('.fbd-block')];
    expect(groups).toHaveLength(7);
    for (const g of groups) {
      g.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      await cv.updateComplete;
      const dlg = cv.querySelector<HTMLElement>('.fbd-settingsbox');
      expect(dlg).toBeTruthy();
      expect(dlg!.textContent).toContain('comment');
      if (g.textContent?.includes('EL2004')) expect(dlg!.querySelector('.fbd-devedit')).toBeTruthy();
      if (g.textContent?.includes('ST')) expect(dlg!.querySelector('.fbd-stcode')).toBeTruthy();
      if (g.textContent?.includes('TON')) expect(dlg!.textContent).toContain('inst');
      dlg!.querySelector<HTMLButtonElement>('.fbd-settings-h .chip-btn')!.click();
      await cv.updateComplete;
      expect(cv.querySelector('.fbd-settingsbox')).toBeNull();
    }
    cv.remove();
  });

  it('block context menu exposes Edit settings', async () => {
    const { cv } = mount();
    await cv.updateComplete;
    const g = cv.querySelector<SVGGElement>('.fbd-block')!;
    g.dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20 }),
    );
    const item = [...document.querySelectorAll<HTMLButtonElement>('.ctx-item')].find((b) =>
      b.textContent?.includes('Edit settings'),
    )!;
    expect(item).toBeTruthy();
    item.click();
    await cv.updateComplete;
    expect(cv.querySelector('.fbd-settingsbox')).toBeTruthy();
    hideContextMenu();
    cv.remove();
  });

  it('one-click terminal item places a device block with channel pins', async () => {
    const { cv, pou } = mount();
    await cv.updateComplete;
    cv.querySelector<HTMLButtonElement>('.fbd-libbtn')!.click();
    await cv.updateComplete;
    const btn = [...cv.querySelectorAll<HTMLButtonElement>('.fbd-lib-item')].find(
      (b) => b.querySelector('.fbd-lib-label')?.textContent === 'EK1123',
    )!;
    expect(btn).toBeTruthy();
    btn.click();
    await cv.updateComplete;
    // no wizard — the device block lands directly, selected
    expect(cv.querySelector('.fbd-devdlg-box')).toBeNull();
    const dev = pou.networks[0]!.blocks.find((b) => b.kind === 'device')!;
    expect(dev.type_ref).toBe('EK1123');
    expect(dev.pins).toHaveLength(8);
    expect(dev.pins![0]).toMatchObject({
      name: 'DO0',
      kind: 'var_input',
      type: 'BOOL',
      at: '%QX0.0',
    });
    expect(dev.pins![7]).toMatchObject({ name: 'DO7', at: '%QX0.7' });
    const blk = [...cv.querySelectorAll('.fbd-block')].find((g) =>
      g.textContent?.includes('EK1123'),
    )!;
    expect(blk.querySelectorAll('.fbd-pin.in').length).toBe(8);
    expect(blk.querySelectorAll('.fbd-pin.out').length).toBe(0);
    cv.remove();
  });

  it('puts auto-discovered devices ahead of the terminal catalog and inserts their exact layout', async () => {
    const { cv, pou } = mount();
    const spec = scannedSpec();
    cv.discoveredDevices = [spec];
    await cv.updateComplete;
    cv.querySelector<HTMLButtonElement>('.fbd-libbtn')!.click();
    await cv.updateComplete;

    const groups = [...cv.querySelectorAll('.fbd-lib-group')];
    expect(groups[0]?.querySelector('.fbd-lib-gname')?.textContent).toContain('Discovered devices');
    expect(groups[1]?.querySelector('.fbd-lib-gname')?.textContent).toContain('Devices & I/O');

    const btn = [...groups[0]!.querySelectorAll<HTMLButtonElement>('.fbd-lib-item')].find(
      (b) => b.querySelector('.fbd-lib-label')?.textContent === 'EL1110 · el1110.c1',
    )!;
    expect(btn.disabled).toBe(false);
    btn.click();
    await cv.updateComplete;

    const dev = pou.networks[0]!.blocks.find((b) => b.kind === 'device')!;
    expect(dev.type_ref).toBe('EL1110');
    expect(dev.endpoint).toBe('el1110.c1');
    expect(dev.pins).toEqual(spec.pins);
    expect(dev.pins).not.toBe(spec.pins);

    cv.querySelector<HTMLButtonElement>('.fbd-libbtn')!.click();
    await cv.updateComplete;
    const again = [...cv.querySelectorAll<HTMLButtonElement>('.fbd-lib-item')].find(
      (b) => b.querySelector('.fbd-lib-label')?.textContent === 'EL1110 · el1110.c1',
    )!;
    expect(again.disabled).toBe(true);
    cv.remove();
  });

  it('wizard lists discovered devices first and Add keeps the scanned multi-group layout', async () => {
    const { cv, pou } = mount();
    const spec = scannedSpec();
    cv.discoveredDevices = [spec];
    await cv.updateComplete;
    cv.querySelector<HTMLButtonElement>('.fbd-libbtn')!.click();
    await cv.updateComplete;
    const custom = [...cv.querySelectorAll<HTMLButtonElement>('.fbd-lib-item')].find(
      (b) => b.querySelector('.fbd-lib-label')?.textContent === 'custom terminal…',
    )!;
    custom.click();
    await cv.updateComplete;

    const dlg = cv.querySelector('.fbd-devdlg-box')!.parentElement!;
    const sel = dlg.querySelector<HTMLSelectElement>('select.fbd-in')!;
    const optionTexts = [...sel.querySelectorAll('option')].map((o) => o.textContent?.trim());
    expect(optionTexts[0]).toBe('EL1110 · el1110.c1');
    expect(optionTexts[1]).toBe('custom…');
    expect(optionTexts).toContain('EK1108 — 8-ch digital input');

    sel.value = '~el1110.c1';
    sel.dispatchEvent(new Event('change'));
    await cv.updateComplete;
    expect(sel.value).toBe('~el1110.c1');
    const add = [...dlg.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent === 'Add',
    )!;
    add.click();
    await cv.updateComplete;

    const dev = pou.networks[0]!.blocks.find((b) => b.kind === 'device')!;
    expect(dev.type_ref).toBe('EL1110');
    expect(dev.endpoint).toBe('el1110.c1');
    expect(dev.pins).toEqual(spec.pins);
    cv.remove();
  });

  it('custom terminal… opens the wizard; EK1123 creates a device block', async () => {
    const { cv, pou } = mount();
    await cv.updateComplete;
    cv.querySelector<HTMLButtonElement>('.fbd-libbtn')!.click();
    await cv.updateComplete;
    const btn = [...cv.querySelectorAll<HTMLButtonElement>('.fbd-lib-item')].find(
      (b) => b.querySelector('.fbd-lib-label')?.textContent === 'custom terminal…',
    )!;
    expect(btn).toBeTruthy();
    btn.click();
    await cv.updateComplete;
    // wizard dialog is open — pick EK1123 from the terminal catalog
    const dlg = cv.querySelector('.fbd-devdlg-box')!.parentElement!;
    expect(dlg).toBeTruthy();
    const sel = dlg.querySelector<HTMLSelectElement>('select.fbd-in')!;
    sel.value = 'EK1123';
    sel.dispatchEvent(new Event('change'));
    await cv.updateComplete;
    const nameIn = dlg.querySelector<HTMLInputElement>('input.fbd-in')!;
    expect(nameIn.value).toBe('EK1123');
    // accept defaults → device block with 8 DO channels on %QX
    const add = [...dlg.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent === 'Add',
    )!;
    add.click();
    await cv.updateComplete;
    const dev = pou.networks[0]!.blocks.find((b) => b.kind === 'device')!;
    expect(dev.type_ref).toBe('EK1123');
    expect(dev.pins).toHaveLength(8);
    expect(dev.pins![0]).toMatchObject({
      name: 'DO0',
      kind: 'var_input',
      type: 'BOOL',
      at: '%QX0.0',
    });
    expect(dev.pins![7]).toMatchObject({ name: 'DO7', at: '%QX0.7' });
    cv.remove();
  });

  it('mixed terminal (EK1110) creates DI+DO channel groups in one block', async () => {
    const { cv, pou } = mount();
    await cv.updateComplete;
    cv.querySelector<HTMLButtonElement>('.fbd-libbtn')!.click();
    await cv.updateComplete;
    const btn = [...cv.querySelectorAll<HTMLButtonElement>('.fbd-lib-item')].find(
      (b) => b.querySelector('.fbd-lib-label')?.textContent === 'EK1110',
    )!;
    expect(btn).toBeTruthy();
    btn.click();
    await cv.updateComplete;
    const dev = pou.networks[0]!.blocks.find((b) => b.kind === 'device')!;
    expect(dev.type_ref).toBe('EK1110');
    // 4 DI outputs (%I) + 4 DO inputs (%Q), distinct pin names
    expect(dev.pins).toHaveLength(8);
    expect(dev.pins!.map((p) => p.name)).toEqual([
      'DI0', 'DI1', 'DI2', 'DI3', 'DO0', 'DO1', 'DO2', 'DO3',
    ]);
    expect(dev.pins![0]).toMatchObject({ kind: 'var_output', at: '%IX0.0' });
    expect(dev.pins![3]).toMatchObject({ kind: 'var_output', at: '%IX0.3' });
    expect(dev.pins![4]).toMatchObject({
      kind: 'var_input',
      at: '%QX0.0',
    });
    expect(dev.pins![7]).toMatchObject({ kind: 'var_input', at: '%QX0.3' });
    cv.remove();
  });

  it('device block wires DI→logic→DO and tolerates self-channel wiring', async () => {
    const { cv, pou } = mount();
    await cv.updateComplete;
    const net = pou.networks[0]!;
    // DI terminal: 2 inputs; DO terminal: 2 outputs; analog: AI0→AO0 self-wire
    net.blocks.push(
      {
        id: 10, kind: 'device', type_ref: 'EK1108',
        pos: { x: 20, y: 2 }, params: {}, exec_order: 0, negated: [], comment: '',
        pins: [
          { name: 'DI0', kind: 'var_output', type: 'BOOL', at: '%IX0.0' },
          { name: 'DI1', kind: 'var_output', type: 'BOOL', at: '%IX0.1' },
        ],
      },
      {
        id: 11, kind: 'device', type_ref: 'EK1123',
        pos: { x: 40, y: 2 }, params: {}, exec_order: 0, negated: [], comment: '',
        pins: [
          { name: 'DO0', kind: 'var_input', type: 'BOOL', at: '%QX0.0' },
        ],
      },
      {
        id: 12, kind: 'device', type_ref: 'EK1122',
        pos: { x: 20, y: 12 }, params: {}, exec_order: 0, negated: [], comment: '',
        pins: [
          { name: 'AI0', kind: 'var_output', type: 'REAL', at: '%ID4.0' },
          { name: 'AO0', kind: 'var_input', type: 'REAL', at: '%QD4.0' },
        ],
      },
      { id: 13, kind: 'operator', type_ref: 'AND', pos: { x: 30, y: 4 }, params: {}, exec_order: 0, negated: [], comment: '' },
    );
    net.wires.push(
      { id: 20, src: { block: 10, port: 'DI0' }, dsts: [{ block: 13, port: 'IN0' }] },
      { id: 21, src: { block: 10, port: 'DI1' }, dsts: [{ block: 13, port: 'IN1' }] },
      { id: 22, src: { block: 13, port: 0 }, dsts: [{ block: 11, port: 'DO0' }] },
      // same-block AI→AO must not be an algebraic cycle
      { id: 23, src: { block: 12, port: 'AI0' }, dsts: [{ block: 12, port: 'AO0' }] },
    );
    cv.requestUpdate();
    await cv.updateComplete;
    // no unconnected-input errors for device pins (channels are optional);
    // the pre-existing AND block (id 2) is still dangling — ignore it
    const issues = cv.validate().filter((m) => !m.startsWith('b2 '));
    expect(issues.some((m) => m.includes('algebraic cycle'))).toBe(false);
    expect(issues.filter((m) => m.includes('unconnected'))).toHaveLength(0);
    // named device pins resolve for wires
    const dev = net.blocks[3]!;
    expect(dev.kind).toBe('device');
    cv.remove();
  });

  it('shows live image-channel values on device pins', async () => {
    const { cv, pou } = mount();
    await cv.updateComplete;
    const net = pou.networks[0]!;
    net.blocks.push({
      id: 10, kind: 'device', type_ref: 'EK1108',
      pos: { x: 20, y: 2 }, params: {}, exec_order: 0, negated: [], comment: '',
      pins: [{ name: 'DI0', kind: 'var_output', type: 'BOOL', at: '%IX0.0' }],
    });
    cv.values = new Map([['plc.image.I.ch.P1.__dev10_DI0', true]]);
    cv.requestUpdate();
    await cv.updateComplete;
    const blk = [...cv.querySelectorAll('.fbd-block')].find((g) =>
      g.textContent?.includes('EK1108'),
    )!;
    expect(blk.querySelector('.fbd-pin-live')?.textContent).toBe('T');
    cv.remove();
  });

  it('edits device channels in the properties panel', async () => {
    const { cv, pou } = mount();
    await cv.updateComplete;
    const net = pou.networks[0]!;
    net.blocks.push({
      id: 10, kind: 'device', type_ref: 'EK1108',
      pos: { x: 20, y: 2 }, params: {}, exec_order: 0, negated: [], comment: '',
      pins: [{ name: 'DI0', kind: 'var_output', type: 'BOOL', at: '%IX0.0' }],
    });
    cv.selIds = new Set([10]);
    cv.requestUpdate();
    await cv.updateComplete;
    const tbl = cv.querySelector('.fbd-devtbl')!;
    expect(tbl).toBeTruthy();
    // row inputs: name, type, at (dir is a <select>)
    const atIn = tbl.querySelectorAll<HTMLInputElement>('input.fbd-in')[2]!;
    expect(atIn.value).toBe('%IX0.0');
    atIn.value = '%IX0.1';
    atIn.dispatchEvent(new Event('change'));
    await cv.updateComplete;
    expect(net.blocks[2]!.pins![0]!.at).toBe('%IX0.1');
    // + channel appends a row
    const addBtn = [...cv.querySelectorAll<HTMLButtonElement>('.chip-btn')].find(
      (b) => b.textContent === '+ channel',
    )!;
    addBtn.click();
    await cv.updateComplete;
    expect(net.blocks[2]!.pins).toHaveLength(2);
    cv.remove();
  });

  it('renders typed pin-param editors for unconnected inputs', async () => {
    const { cv, pou } = mount();
    await cv.updateComplete;
    const net = pou.networks[0]!;
    net.blocks.push({
      id: 31, kind: 'fb', type_ref: 'TON',
      pos: { x: 20, y: 8 }, params: { PT: 'T#200ms' },
      exec_order: 0, negated: [], comment: '',
    });
    cv.selIds = new Set([31]);
    cv.requestUpdate();
    await cv.updateComplete;
    const pp = cv.querySelector('.fbd-pinparams')!;
    expect(pp).toBeTruthy();
    // four pin rows: IN/PT inputs + Q/ET outputs; no visibility column —
    // a TON is too small to compact
    const rows = pp.querySelectorAll('tr');
    expect(rows).toHaveLength(4);
    expect(pp.querySelector('.fbd-pinvis-cb')).toBeNull();
    const inRow = [...rows].find((r) => r.querySelector('.fbd-pname')?.textContent === 'IN')!;
    const cb = inRow.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(cb).toBeTruthy();
    const ptRow = [...rows].find((r) => r.querySelector('.fbd-pname')?.textContent === 'PT')!;
    expect(ptRow.querySelector('.fbd-pdesc')?.textContent).toContain('3s');
    expect(ptRow.querySelector('.fbd-pdesc')?.textContent).toContain('T#3s');
    const pt = pp.querySelector<HTMLInputElement>('input.fbd-in')!;
    expect(pt.value).toBe('T#200ms');
    // pin rows carry the builtin description
    expect(inRow.querySelector('.fbd-pdesc')?.textContent).toContain('rising edge');
    expect(pt.placeholder).toContain('3s');
    expect(pt.title).toContain('1h30m');
    expect(pt.title).toContain('T#200ms');
    const help = pp.querySelector('details.time-literal-help')!;
    expect(help).toBeTruthy();
    expect(help.textContent).toContain('500ms');
    expect(help.textContent).toContain('nanoseconds');
    // editing writes params[PT]; shorthand is accepted verbatim
    pt.value = '3s';
    pt.dispatchEvent(new Event('change'));
    await cv.updateComplete;
    expect(net.blocks[2]!.params.PT).toBe('3s');
    expect(cv.querySelector<HTMLInputElement>('.fbd-pval input.fbd-in')!.classList.contains('invalid')).toBe(false);
    // malformed durations are marked inline, with the syntax hint in the tooltip
    const pt2 = cv.querySelector<HTMLInputElement>('.fbd-pval input.fbd-in')!;
    pt2.value = '3ss';
    pt2.dispatchEvent(new Event('change'));
    await cv.updateComplete;
    const pt3 = cv.querySelector<HTMLInputElement>('.fbd-pval input.fbd-in')!;
    expect(net.blocks[2]!.params.PT).toBe('3ss');
    expect(pt3.classList.contains('invalid')).toBe(true);
    expect(pt3.title).toContain('invalid TIME literal');
    cv.remove();
  });

  it('shows param literals on pins and refuses wires onto them', async () => {
    const { cv, pou } = mount();
    await cv.updateComplete;
    const net = pou.networks[0]!;
    net.blocks.push({
      id: 3,
      kind: 'fb',
      type_ref: 'TON',
      instance: 't1',
      pos: { x: 15, y: 2 },
      params: { PT: '3s' },
      exec_order: 0,
      negated: [],
      comment: '',
    });
    cv.requestUpdate();
    await cv.updateComplete;
    const ton = [...cv.querySelectorAll<SVGGElement>('.fbd-block')].find(
      (el) => el.dataset.block === '3',
    )!;
    const ptPin = ton.querySelector('.fbd-pin.in[data-pin="1"]')!;
    expect(ptPin.classList.contains('hasparam')).toBe(true);
    expect(ptPin.closest('g')!.textContent).toContain('=3s');
    // a wire dragged onto the literal-occupied PT pin is refused …
    const outPin = cv.querySelectorAll('.fbd-block')[0]!.querySelector('.fbd-pin.out')!;
    outPin.dispatchEvent(
      new MouseEvent('pointerdown', { bubbles: true, clientX: 10, clientY: 10 }),
    );
    ptPin.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 20, clientY: 20 }));
    await cv.updateComplete;
    expect(net.wires.length).toBe(0);
    // … but the pending wire stays armed and lands on the free IN pin
    const inPin = ton.querySelector('.fbd-pin.in[data-pin="0"]')!;
    inPin.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 20, clientY: 20 }));
    await cv.updateComplete;
    expect(net.wires.length).toBe(1);
    expect(net.wires[0]!.dsts[0]).toEqual({ block: 3, port: 0 });
    cv.remove();
  });
});


describe('fbd-canvas annotations + wire reconnect', () => {
  it('places, edits and deletes a comment note', async () => {
    const { cv, pou } = mount();
    await cv.updateComplete;
    const net = pou.networks[0]!;
    const c = cv as unknown as {
      armPlacing(k: string): void;
      placeNote(p: { x: number; y: number }): void;
      commitNoteEdit(v: string): void;
      cancelNoteEdit(): void;
      selNote?: { kind: string; id: number };
    };
    c.armPlacing('comment');
    expect(cv.placing).toBe('comment');
    c.placeNote({ x: 140, y: 48 });
    await cv.updateComplete;
    /* placement is immediate + empty; the inline editor commits the text */
    expect(net.comments).toHaveLength(1);
    expect(net.comments[0]!.text).toBe('');
    expect(net.comments[0]!.pos).toEqual({ x: 10, y: 3 });
    expect(cv.editingNote?.isNew).toBe(true);
    expect(cv.renderRoot.querySelector('.fbd-noteedit-in')).toBeTruthy();
    c.commitNoteEdit('hello note');
    await cv.updateComplete;
    expect(net.comments[0]!.text).toBe('hello note');
    expect(cv.editingNote).toBeUndefined();
    // edit via dblclick path
    const id = net.comments[0]!.id;
    (cv as unknown as { editNote(k: string, id: number): void }).editNote('comment', id);
    await cv.updateComplete;
    expect(cv.editingNote).toEqual({ kind: 'comment', id, isNew: false });
    c.commitNoteEdit('edited');
    await cv.updateComplete;
    expect(net.comments[0]!.text).toBe('edited');
    // delete via selNote + deleteSel
    cv.selNote = { kind: 'comment', id };
    (cv as unknown as { deleteSel(): void }).deleteSel();
    await cv.updateComplete;
    expect(net.comments).toHaveLength(0);
    cv.remove();
  });

  it('escape cancels a freshly-placed note away again', async () => {
    const { cv, pou } = mount();
    await cv.updateComplete;
    const net = pou.networks[0]!;
    const c = cv as unknown as {
      armPlacing(k: string): void;
      placeNote(p: { x: number; y: number }): void;
      cancelNoteEdit(): void;
    };
    c.armPlacing('comment');
    c.placeNote({ x: 0, y: 0 });
    await cv.updateComplete;
    expect(net.comments).toHaveLength(1);
    c.cancelNoteEdit();
    await cv.updateComplete;
    expect(net.comments).toHaveLength(0);
    expect(cv.editingNote).toBeUndefined();
    cv.remove();
  });

  it('places labels and return markers', async () => {
    const { cv, pou } = mount();
    await cv.updateComplete;
    const net = pou.networks[0]!;
    const c = cv as unknown as {
      armPlacing(k: string): void;
      placeNote(p: { x: number; y: number }): void;
      commitNoteEdit(v: string): void;
    };
    c.armPlacing('label');
    c.placeNote({ x: 0, y: 0 });
    c.commitNoteEdit('LBL1');
    c.armPlacing('return');
    c.placeNote({ x: 200, y: 0 });
    await cv.updateComplete;
    expect(net.labels[0]!.name).toBe('LBL1');
    expect(net.returns).toHaveLength(1);
    /* return has no text — no inline editor opens for it */
    expect(cv.editingNote).toBeUndefined();
    cv.remove();
  });

  it('reconnects a wire dst onto another in-pin', async () => {
    const { cv, pou } = mount();
    await cv.updateComplete;
    const net = pou.networks[0]!;
    // wire var-out → AND in0; reconnect dst to a second AND input
    net.blocks.push({
      id: 40, kind: 'operator', type_ref: 'AND',
      pos: { x: 16, y: 2 }, params: {}, exec_order: 0, negated: [], comment: '',
    });
    net.wires.push({
      id: 77, src: { block: 1, port: 0 },
      dsts: [{ block: 2, port: 0 }],
    });
    const c = cv as unknown as {
      pendingRec?: { wire: number; end: string; di: number; x: number; y: number };
      completeRec(e: PointerEvent): void;
    };
    // simulate: pendingRec armed on dst end 0, drop resolves via a fake pin element
    c.pendingRec = { wire: 77, end: 'dst', di: 0, x: 0, y: 0 };
    const and = net.blocks[1]!;
    const pinEl = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    pinEl.setAttribute('class', 'fbd-pin in');
    pinEl.setAttribute('data-node', '40');
    pinEl.setAttribute('data-pin', '1');
    const origElements = document.elementsFromPoint;
    (document as any).elementsFromPoint = () => [pinEl];
    try {
      c.completeRec(new MouseEvent('pointerup', { clientX: 0, clientY: 0 }) as PointerEvent);
    } finally {
      (document as any).elementsFromPoint = origElements;
    }
    await cv.updateComplete;
    void and;
    const w = net.wires.find((x) => x.src.block === 1);
    // dst moved from AND#0 (block2 pin0) to block40 pin1
    expect(w?.dsts).toEqual([{ block: 40, port: 1 }]);
    cv.remove();
  });

  it('undo stacks reset on network switch; clipboard survives', async () => {
    const { cv, pou } = mount();
    await cv.updateComplete;
    const net2 = {
      id: 'net2', kind: 'fbd' as const, label: '', comments: [], assocs: [],
      labels: [], jumps: [], returns: [], blocks: [], wires: [],
    };
    pou.networks.push(net2);
    const c = cv as unknown as {
      mutate(fn: (n: any) => void): void;
      undo(): void; copySel(): void; paste(): void;
      selIds: Set<number>; netIndex: number; undoStack: string[];
    };
    c.mutate((n) => { n.blocks.push({
      id: 50, kind: 'variable', type_ref: '', pos: { x: 1, y: 1 },
      params: {}, exec_order: 0, negated: [], comment: '', role: 'in', name: 'v',
    }); });
    // copy a block, switch network, paste — clipboard must survive
    c.selIds = new Set([1]);
    c.copySel();
    c.netIndex = 1;
    c.paste();
    await cv.updateComplete;
    expect(pou.networks[1]!.blocks).toHaveLength(1);
    // undo on the new net reverts only the paste (per-net stacks) and
    // never touches net1's blocks
    c.undo();
    await cv.updateComplete;
    expect(pou.networks[1]!.blocks).toHaveLength(0);
    expect(pou.networks[0]!.blocks.length).toBeGreaterThanOrEqual(2);
    cv.remove();
  });
});

describe('fbd-canvas wire-drop block picker', () => {
  function mount2(): { cv: FbdCanvas; pou: Pou } {
    const pou = makePou();
    const cv = document.createElement('fbd-canvas') as FbdCanvas;
    cv.pou = pou;
    cv.pous = [pou];
    document.body.appendChild(cv);
    return { cv, pou };
  }

  it('releasing a wire on empty canvas arms the picker; palette pick places + wires', async () => {
    const { cv, pou } = mount2();
    await cv.updateComplete;
    const outPin = cv.querySelectorAll('.fbd-block')[0]!.querySelector('.fbd-pin.out')!;
    const svg = cv.querySelector('svg')!;
    outPin.dispatchEvent(
      new MouseEvent('pointerdown', { bubbles: true, clientX: 10, clientY: 10 }),
    );
    svg.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 300, clientY: 200 }));
    await cv.updateComplete;
    expect(cv.wirePick).toBeDefined();
    expect(cv.querySelector('.fbd-wirepick')).toBeTruthy();
    // the wire-drop auto-opens the library — pick AND, block lands at
    // the drop point and the wire lands on input 0
    expect(cv.libOpen).toBe(true);
    const btn = [...cv.querySelectorAll<HTMLElement>('.fbd-lib-item')]
      .find((b) => b.querySelector('.fbd-lib-label')?.textContent === 'AND')!;
    btn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await cv.updateComplete;
    expect(cv.wirePick).toBeUndefined();
    const net = pou.networks[0]!;
    expect(net.blocks).toHaveLength(3);
    const added = net.blocks[2]!;
    expect(added.kind).toBe('operator');
    expect(added.type_ref).toBe('AND');
    const w = net.wires.find((x) => x.src.block === 1)!;
    expect(w).toBeDefined();
    expect(w.dsts).toContainEqual({ block: added.id, port: 0 });
    cv.remove();
  });

  it('Escape cancels the picker without placing anything', async () => {
    const { cv, pou } = mount2();
    await cv.updateComplete;
    const outPin = cv.querySelectorAll('.fbd-block')[0]!.querySelector('.fbd-pin.out')!;
    const svg = cv.querySelector('svg')!;
    outPin.dispatchEvent(
      new MouseEvent('pointerdown', { bubbles: true, clientX: 10, clientY: 10 }),
    );
    svg.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 300, clientY: 200 }));
    await cv.updateComplete;
    expect(cv.wirePick).toBeDefined();
    cv.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await cv.updateComplete;
    expect(cv.wirePick).toBeUndefined();
    expect(pou.networks[0]!.blocks).toHaveLength(2);
    cv.remove();
  });
});

describe('fbd-canvas Home Assistant signal picker', () => {
  function mountHa(): { cv: FbdCanvas; pou: Pou } {
    const { cv, pou } = mount();
    cv.haInstances = [
      { id: 'default', name: 'Home Assistant' },
      { id: 'cabin', name: 'Cabin' },
    ];
    return { cv, pou };
  }

  function openCanvasMenu(cv: FbdCanvas): void {
    cv.querySelector('svg')!.dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 30, clientY: 30 }),
    );
  }

  function menuItem(label: string): HTMLButtonElement | undefined {
    return [...document.querySelectorAll<HTMLButtonElement>('.ctx-item')].find((b) =>
      b.textContent?.includes(label),
    );
  }

  it('gates the menu entry on preconfigured instances', async () => {
    const { cv } = mount();
    await cv.updateComplete;
    openCanvasMenu(cv);
    expect(menuItem('Home Assistant signal')).toBeUndefined();
    hideContextMenu();

    cv.haInstances = [{ id: 'default', name: 'Home Assistant' }];
    await cv.updateComplete;
    openCanvasMenu(cv);
    expect(menuItem('Home Assistant signal')).toBeTruthy();
    hideContextMenu();
    cv.remove();
  });

  it('creates a new signal and dispatches ha-insert with a binding', async () => {
    const { cv } = mountHa();
    await cv.updateComplete;
    const events: CustomEvent[] = [];
    cv.addEventListener('ha-insert', (e) => events.push(e as CustomEvent));

    openCanvasMenu(cv);
    menuItem('Home Assistant signal')!.click();
    hideContextMenu();
    await cv.updateComplete;

    const dlg = cv.querySelector('.fbd-hadlg-box')!;
    expect(dlg).toBeTruthy();
    // no existing signals → new mode; enter a name and confirm
    const nameIn = dlg.querySelector<HTMLInputElement>('input.fbd-in')!;
    expect(dlg.textContent).toContain('new signal');
    nameIn.value = 'Kitchen switch';
    nameIn.dispatchEvent(new Event('input'));
    await cv.updateComplete;
    [...dlg.querySelectorAll<HTMLButtonElement>('.chip-btn')]
      .find((b) => b.textContent?.trim() === 'Add')!
      .click();
    await cv.updateComplete;

    expect(events).toHaveLength(1);
    const d = events[0]!.detail;
    expect(d.instance).toBe('default');
    expect(d.role).toBe('input');
    expect(d.binding).toMatchObject({ kind: 2, var: 'KitchenSwitch', ty: 'BOOL' });
    // read-only by default — the control side is opt-in, never silent
    expect(d.binding.direction).toBe('ha_to_plc');
    expect(cv.querySelector('.fbd-hadlg-box')).toBeNull();
    cv.remove();
  });

  it('dispatches a bidirectional binding when the opt-in checkbox is ticked', async () => {
    const { cv } = mountHa();
    await cv.updateComplete;
    const events: CustomEvent[] = [];
    cv.addEventListener('ha-insert', (e) => events.push(e as CustomEvent));

    openCanvasMenu(cv);
    menuItem('Home Assistant signal')!.click();
    hideContextMenu();
    await cv.updateComplete;

    const dlg = cv.querySelector('.fbd-hadlg-box')!;
    const nameIn = dlg.querySelector<HTMLInputElement>('input.fbd-in')!;
    nameIn.value = 'Den light';
    nameIn.dispatchEvent(new Event('input'));
    await cv.updateComplete;
    // the bidirectional opt-in is offered for switch inputs (kind 2)
    const bidir = [...dlg.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find((c) =>
      c.closest('label')?.textContent?.includes('bidirectional'),
    );
    expect(bidir).toBeTruthy();
    bidir!.click();
    await cv.updateComplete;
    [...dlg.querySelectorAll<HTMLButtonElement>('.chip-btn')]
      .find((b) => b.textContent?.trim() === 'Add')!
      .click();
    await cv.updateComplete;

    expect(events).toHaveLength(1);
    expect(events[0]!.detail.binding.direction).toBe('both');
    cv.remove();
  });

  it('offers catalog entries and scanned entities in existing mode', async () => {
    const { cv } = mountHa();
    cv.haCatalog = [
      {
        instance: 'default',
        role: 'input',
        binding: {
          kind: 3,
          objId: 'setpoint',
          name: 'Setpoint',
          unit: '',
          deviceClass: '',
          min: 0,
          max: 100,
          step: 1,
          autoWr: true,
          topic: '',
          var: 'Setpoint',
          ty: 'REAL',
          direction: 'both',
          entityId: '',
          stateClass: '',
          icon: '',
          entityCategory: '',
          precision: -1,
        },
      },
      {
        instance: 'cabin',
        role: 'input',
        binding: {
          kind: 2,
          objId: 'cabin_light',
          name: 'Cabin light',
          unit: '',
          deviceClass: '',
          min: 0,
          max: 0,
          step: 0,
          autoWr: true,
          topic: '',
          var: 'CabinLight',
          ty: 'BOOL',
          direction: 'both',
          entityId: '',
          stateClass: '',
          icon: '',
          entityCategory: '',
          precision: -1,
        },
      },
    ];
    cv.haScan = {
      default: {
        scanning: false,
        err: '',
        entities: [
        {
          entity_id: 'light.kitchen',
          domain: 'light',
          object_id: 'kitchen',
          name: 'Kitchen',
          state: 'on',
          kind: 2,
          direction: 'both',
          supported: true,
          writable: true,
          import_topic: 'homeassistant/light/kitchen/state',
          suggested_var: 'Kitchen',
        },
        {
          entity_id: 'sensor.broken',
          domain: 'sensor',
          object_id: 'broken',
          name: 'Broken',
          state: '0',
          kind: 0,
          direction: 'plc_to_ha',
          supported: false,
          writable: false,
          import_topic: '',
          suggested_var: 'Broken',
        },
      ],
      },
    };
    await cv.updateComplete;
    const events: CustomEvent[] = [];
    cv.addEventListener('ha-insert', (e) => events.push(e as CustomEvent));

    openCanvasMenu(cv);
    menuItem('Home Assistant signal')!.click();
    hideContextMenu();
    await cv.updateComplete;

    const dlg = cv.querySelector('.fbd-hadlg-box')!;
    // existing candidates for the default instance: catalog Setpoint +
    // scanned Kitchen — the unsupported entity is filtered, the cabin
    // catalog entry belongs to another instance
    const rows = [...dlg.querySelectorAll<HTMLButtonElement>('.fbd-hadlg-row, div.fbd-hadlg-row')];
    const labels = rows.map((r) => r.textContent);
    expect(labels.some((t) => t?.includes('Setpoint'))).toBe(true);
    expect(labels.some((t) => t?.includes('Kitchen'))).toBe(true);
    expect(labels.some((t) => t?.includes('Broken'))).toBe(false);
    expect(labels.some((t) => t?.includes('Cabin light'))).toBe(false);

    // pick the catalog entry and confirm
    rows.find((r) => r.textContent?.includes('Setpoint'))!.click();
    await cv.updateComplete;
    [...dlg.querySelectorAll<HTMLButtonElement>('.chip-btn')]
      .find((b) => b.textContent?.trim() === 'Add')!
      .click();
    await cv.updateComplete;
    expect(events).toHaveLength(1);
    expect(events[0]!.detail.catalogEntry?.binding?.objId).toBe('setpoint');
    cv.remove();
  });

  it('does not offer scanned entities for the output role', async () => {
    const { cv } = mountHa();
    cv.haScan = {
      default: {
        scanning: false,
        err: '',
        entities: [
        {
          entity_id: 'sensor.temp',
          domain: 'sensor',
          object_id: 'temp',
          name: 'Temp',
          state: '21',
          kind: 0,
          direction: 'plc_to_ha',
          supported: true,
          writable: false,
          import_topic: 'homeassistant/sensor/temp/state',
          suggested_var: 'Temp',
        },
      ],
      },
    };
    await cv.updateComplete;
    openCanvasMenu(cv);
    menuItem('Home Assistant signal')!.click();
    hideContextMenu();
    await cv.updateComplete;

    const dlg = cv.querySelector('.fbd-hadlg-box')!;
    // input role: the scanned sensor is a candidate
    expect(dlg.textContent).toContain('Temp');
    // switch to output role: imports are mirrors into the PLC, so the
    // scanned entity must disappear and the dialog falls back to new
    const roleSel = [...dlg.querySelectorAll<HTMLSelectElement>('select.fbd-in')][1]!;
    roleSel.value = 'output';
    roleSel.dispatchEvent(new Event('change'));
    await cv.updateComplete;
    expect(cv.querySelector('.fbd-hadlg-box')!.textContent).not.toContain('Temp');
    cv.remove();
  });
});

describe('fbd-canvas HA picker — usability fixes', () => {
  function mountHa2(insts = [{ id: 'default', name: 'Home Assistant' }]): { cv: FbdCanvas; pou: Pou } {
    const { cv, pou } = mount();
    cv.haInstances = insts;
    return { cv, pou };
  }

  function openDlg(cv: FbdCanvas, x = 40, y = 60): void {
    cv.querySelector('svg')!.dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: x, clientY: y }),
    );
    [...document.querySelectorAll<HTMLButtonElement>('.ctx-item')]
      .find((b) => b.textContent?.includes('Home Assistant signal'))!
      .click();
    hideContextMenu();
  }

  it('auto-scans once on open and offers manual rescan', async () => {
    const { cv } = mountHa2();
    await cv.updateComplete;
    const scans: CustomEvent[] = [];
    cv.addEventListener('ha-scan', (e) => scans.push(e as CustomEvent));
    openDlg(cv);
    await cv.updateComplete;
    // auto-scan fired for the instance without data
    expect(scans).toHaveLength(1);
    expect(scans[0]!.detail.instance).toBe('default');
    // manual scan-now button is present while there is no data
    const dlg = cv.querySelector('.fbd-hadlg-box')!;
    const btn = [...dlg.querySelectorAll<HTMLButtonElement>('.chip-btn')].find((b) =>
      b.textContent?.includes('scan now'),
    );
    expect(btn).toBeTruthy();
    btn!.click();
    expect(scans).toHaveLength(2);
    cv.remove();
  });

  it('shows scan progress and errors inline', async () => {
    const { cv } = mountHa2();
    cv.haScan = { default: { scanning: true, err: '', entities: undefined } };
    await cv.updateComplete;
    openDlg(cv);
    await cv.updateComplete;
    expect(cv.querySelector('.fbd-hadlg-box')!.textContent).toContain('scanning');
    cv.haScan = { default: { scanning: false, err: '401 unauthorized', entities: undefined } };
    await cv.updateComplete;
    expect(cv.querySelector('.fbd-hadlg-box')!.textContent).toContain('scan failed');
    cv.remove();
  });

  it('hides the instance dropdown for a single instance and shows it for several', async () => {
    const { cv } = mountHa2();
    await cv.updateComplete;
    openDlg(cv);
    await cv.updateComplete;
    let dlg = cv.querySelector('.fbd-hadlg-box')!;
    expect([...dlg.querySelectorAll('select')].some((sel) =>
      [...sel.options].some((o) => o.value === 'default'),
    )).toBe(false);
    expect(dlg.textContent).toContain('Home Assistant');
    (cv.querySelector('.fbd-hadlg-box .chip-btn:last-of-type') as HTMLButtonElement)!.click?.();
    cv.haDlg = undefined;
    cv.remove();

    const two = mountHa2([
      { id: 'default', name: 'Home Assistant' },
      { id: 'cabin', name: 'Cabin' },
    ]);
    await two.cv.updateComplete;
    openDlg(two.cv);
    await two.cv.updateComplete;
    dlg = two.cv.querySelector('.fbd-hadlg-box')!;
    expect([...dlg.querySelectorAll<HTMLSelectElement>('select')].some((sel) =>
      [...sel.options].some((o) => o.value === 'cabin'),
    )).toBe(true);
    two.cv.remove();
  });

  it('exposes min/max/step for number inputs and unit/device class for outputs', async () => {
    const { cv } = mountHa2();
    await cv.updateComplete;
    const events: CustomEvent[] = [];
    cv.addEventListener('ha-insert', (e) => events.push(e as CustomEvent));
    openDlg(cv);
    await cv.updateComplete;

    const dlg = () => cv.querySelector('.fbd-hadlg-box')!;
    // switch kind to number — min/max/step appear
    const setInput = (el: HTMLInputElement | HTMLSelectElement, v: string) => {
      el.value = v;
      el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input'));
    };
    const nameIn = dlg().querySelector<HTMLInputElement>('input.fbd-in')!;
    setInput(nameIn, 'Target temperature');
    const kindSel = [...dlg().querySelectorAll<HTMLSelectElement>('select.fbd-in')].find((sel) =>
      [...sel.options].some((o) => o.textContent?.includes('number')),
    )!;
    setInput(kindSel, '3');
    await cv.updateComplete;
    expect(dlg().textContent).toContain('min');
    expect(dlg().textContent).toContain('max');
    const numInputs = [...dlg().querySelectorAll<HTMLInputElement>('input.num')];
    expect(numInputs).toHaveLength(3);
    setInput(numInputs[0]!, '5');
    setInput(numInputs[1]!, '90');
    setInput(numInputs[2]!, '0.5');
    await cv.updateComplete;
    [...dlg().querySelectorAll<HTMLButtonElement>('.chip-btn')]
      .find((b) => b.textContent?.trim() === 'Add')!
      .click();
    await cv.updateComplete;
    expect(events).toHaveLength(1);
    expect(events[0]!.detail.binding).toMatchObject({ kind: 3, min: 5, max: 90, step: 0.5 });
    cv.remove();

    // output role: unit + device class inputs
    const r = mountHa2();
    await r.cv.updateComplete;
    const ev2: CustomEvent[] = [];
    r.cv.addEventListener('ha-insert', (e) => ev2.push(e as CustomEvent));
    openDlg(r.cv);
    await r.cv.updateComplete;
    const roleSel = [...r.cv.querySelectorAll<HTMLSelectElement>('.fbd-hadlg-box select.fbd-in')].find(
      (sel) => [...sel.options].some((o) => o.value === 'output'),
    )!;
    roleSel.value = 'output';
    roleSel.dispatchEvent(new Event('change'));
    await r.cv.updateComplete;
    const d2 = () => r.cv.querySelector('.fbd-hadlg-box')!;
    expect(d2().textContent).toContain('unit');
    expect(d2().textContent).toContain('device class');
    const inputs = [...d2().querySelectorAll<HTMLInputElement>('input.fbd-in')];
    const nm = inputs.find((i) => i.placeholder.includes('Kitchen'))!;
    nm.value = 'Oven temp';
    nm.dispatchEvent(new Event('input'));
    const unit = inputs.find((i) => i.placeholder.includes('°C'))!;
    unit.value = '°C';
    unit.dispatchEvent(new Event('input'));
    const dc = inputs.find((i) => i.placeholder.includes('temperature'))!;
    dc.value = 'temperature';
    dc.dispatchEvent(new Event('input'));
    await r.cv.updateComplete;
    [...d2().querySelectorAll<HTMLButtonElement>('.chip-btn')]
      .find((b) => b.textContent?.trim() === 'Add')!
      .click();
    await r.cv.updateComplete;
    expect(ev2).toHaveLength(1);
    expect(ev2[0]!.detail.binding).toMatchObject({ unit: '°C', deviceClass: 'temperature' });
    r.cv.remove();
  });

  it('blocks duplicates of an already-placed objId', async () => {
    const { cv, pou } = mountHa2();
    // pre-place an FB_HaEntity for kitchen_switch
    pou.networks[0]!.blocks.push({
      id: 99,
      kind: 'fb',
      type_ref: 'FB_HaEntity',
      instance: 'ha1',
      pos: { x: 5, y: 5 },
      params: { ObjId: "'kitchen_switch'" },
      exec_order: 0,
      negated: [],
      comment: '',
    });
    await cv.updateComplete;
    const events: CustomEvent[] = [];
    cv.addEventListener('ha-insert', (e) => events.push(e as CustomEvent));
    openDlg(cv);
    await cv.updateComplete;
    const dlg = () => cv.querySelector('.fbd-hadlg-box')!;
    const nameIn = dlg().querySelector<HTMLInputElement>('input.fbd-in')!;
    nameIn.value = 'Kitchen switch';
    nameIn.dispatchEvent(new Event('input'));
    await cv.updateComplete;
    expect(dlg().textContent).toContain('already exists');
    const add = [...dlg().querySelectorAll<HTMLButtonElement>('.chip-btn')].find(
      (b) => b.textContent?.trim() === 'Add',
    )!;
    expect(add.disabled).toBe(true);
    // a different name is fine
    nameIn.value = 'Bedroom switch';
    nameIn.dispatchEvent(new Event('input'));
    await cv.updateComplete;
    expect(dlg().textContent).not.toContain('already exists');
    expect(add.disabled).toBe(false);
    cv.remove();
  });

  it('passes the context-menu click position in ha-insert', async () => {
    const { cv } = mountHa2();
    await cv.updateComplete;
    const events: CustomEvent[] = [];
    cv.addEventListener('ha-insert', (e) => events.push(e as CustomEvent));
    openDlg(cv, 120, 140);
    await cv.updateComplete;
    const dlg = cv.querySelector('.fbd-hadlg-box')!;
    const nameIn = dlg.querySelector<HTMLInputElement>('input.fbd-in')!;
    nameIn.value = 'Test pos';
    nameIn.dispatchEvent(new Event('input'));
    await cv.updateComplete;
    [...dlg.querySelectorAll<HTMLButtonElement>('.chip-btn')]
      .find((b) => b.textContent?.trim() === 'Add')!
      .click();
    await cv.updateComplete;
    expect(events).toHaveLength(1);
    expect(events[0]!.detail.pos).toBeDefined();
    expect(typeof events[0]!.detail.pos.x).toBe('number');
    cv.remove();
  });

  it('surfaces an HA tile in the block library when instances exist', async () => {
    const { cv } = mountHa2();
    await cv.updateComplete;
    cv.querySelector<HTMLButtonElement>('.fbd-libbtn')!.click();
    await cv.updateComplete;
    const tile = [...cv.querySelectorAll<HTMLButtonElement>('.fbd-lib-item')].find((b) =>
      b.textContent?.includes('HA signal'),
    );
    expect(tile).toBeTruthy();
    tile!.click();
    await cv.updateComplete;
    // library closed, wizard open
    expect(cv.querySelector('.fbd-lib')).toBeNull();
    expect(cv.querySelector('.fbd-hadlg-box')).toBeTruthy();
    cv.remove();

    // no instances → no tile
    const plain = mount();
    await plain.cv.updateComplete;
    plain.cv.querySelector<HTMLButtonElement>('.fbd-libbtn')!.click();
    await plain.cv.updateComplete;
    expect(
      [...plain.cv.querySelectorAll<HTMLButtonElement>('.fbd-lib-item')].some((b) =>
        b.textContent?.includes('HA signal'),
      ),
    ).toBe(false);
    plain.cv.remove();
  });
});

describe('fbd-canvas compact pin rendering', () => {
  /** program pou with one wired FB_BIG instance + the FB_BIG type pou
      (8 inputs / 8 outputs — comfortably past the compact threshold). */
  function mountBig(): { cv: FbdCanvas; pou: Pou } {
    const fbBig: Pou = {
      id: 'FB_BIG',
      name: 'FB_BIG',
      kind: 'function_block',
      en_eno: 'inherit',
      interface: [
        { name: 'En', kind: 'var_input', type: 'BOOL' },
        { name: 'Value', kind: 'var_input', type: 'LREAL' },
        { name: 'Host', kind: 'var_input', type: 'STRING' },
        { name: 'Port', kind: 'var_input', type: 'UDINT' },
        { name: 'Kind', kind: 'var_input', type: 'UDINT' },
        { name: 'ObjId', kind: 'var_input', type: 'STRING' },
        { name: 'Unit', kind: 'var_input', type: 'STRING' },
        { name: 'DevCls', kind: 'var_input', type: 'STRING' },
        { name: 'Connected', kind: 'var_output', type: 'BOOL' },
        { name: 'Err', kind: 'var_output', type: 'BOOL' },
        { name: 'OutValue', kind: 'var_output', type: 'LREAL' },
        { name: 'OutBVal', kind: 'var_output', type: 'BOOL' },
        { name: 'State', kind: 'var_output', type: 'DINT' },
        { name: 'TxCnt', kind: 'var_output', type: 'UDINT' },
        { name: 'RxCnt', kind: 'var_output', type: 'UDINT' },
        { name: 'Event', kind: 'var_output', type: 'BOOL' },
      ],
      networks: [],
    };
    const pou = makePou();
    const net = pou.networks[0]!;
    net.blocks.push(
      {
        id: 10, kind: 'fb', type_ref: 'FB_BIG', instance: 'big1',
        pos: { x: 8, y: 2 }, params: {}, exec_order: 0, negated: [], comment: '',
      },
      {
        id: 3, kind: 'variable', type_ref: '',
        pos: { x: 20, y: 2 }, params: {}, exec_order: 0, negated: [], comment: '',
        role: 'out', name: 'outv',
      },
    );
    /* temp var (block 1) → FB_BIG.Value (full in-index 1);
       FB_BIG.OutValue (full out-index 2) → outv (block 3) */
    net.wires.push(
      { id: 70, src: { block: 1, port: 0 }, dsts: [{ block: 10, port: 1 }] },
      { id: 71, src: { block: 10, port: 'OutValue' }, dsts: [{ block: 3, port: 0 }] },
    );
    const cv = document.createElement('fbd-canvas') as FbdCanvas;
    cv.pou = pou;
    cv.pous = [pou, fbBig];
    document.body.appendChild(cv);
    return { cv, pou };
  }

  const pinsOf = (cv: FbdCanvas, id: number, dir: 'in' | 'out') =>
    [...cv.querySelectorAll(`g[data-block="${id}"] .fbd-pin.${dir}`)];

  it('collapses a large wired FB to its wired pins only', async () => {
    const { cv } = mountBig();
    await cv.updateComplete;
    expect(pinsOf(cv, 10, 'in')).toHaveLength(1);
    expect(pinsOf(cv, 10, 'out')).toHaveLength(1);
    // the visible pins are Value (data-pin = full in-index 1) + OutValue (2)
    expect(pinsOf(cv, 10, 'in')[0]!.getAttribute('data-pin')).toBe('1');
    expect(pinsOf(cv, 10, 'out')[0]!.getAttribute('data-pin')).toBe('2');
    // hidden-pin indicator: 7 inputs + 7 outputs dropped
    const more = cv.querySelector('g[data-block="10"] .fbd-pinmore');
    expect(more?.textContent).toContain('+14 pins');
    cv.remove();
  });

  it('maps wire endpoints to the compacted rows, not signature indexes', async () => {
    const { cv } = mountBig();
    await cv.updateComplete;
    // Value (full in-index 1) is the only visible in-pin → row 0:
    // abs y = pos.y*GX + ROW + 0*ROW + ROW/2 = 28 + 24 + 12 = 64
    const pin = pinsOf(cv, 10, 'in')[0]!;
    expect(pin.getAttribute('cy')).toBe('36');
    const lines = [...cv.querySelectorAll('.fbd-wire .fbd-line')];
    const pts = lines.map((l) => l.getAttribute('points') ?? '');
    // wire temp→Value ends at y=64, wire OutValue→outv starts at y=64
    expect(pts.some((p) => p.trimEnd().endsWith(',64'))).toBe(true);
    expect(pts.some((p) => p.startsWith(`${8 * 14 + 112},64`) || p.includes(' 64'))).toBe(true);
    cv.remove();
  });

  it('draws a fresh (unwired) large FB with all pins so the first wire can land', async () => {
    const { cv, pou } = mountBig();
    pou.networks[0]!.wires.length = 0;
    cv.requestUpdate();
    await cv.updateComplete;
    expect(pinsOf(cv, 10, 'in')).toHaveLength(8);
    expect(pinsOf(cv, 10, 'out')).toHaveLength(8);
    expect(cv.querySelector('g[data-block="10"] .fbd-pinmore')).toBeNull();
    cv.remove();
  });

  it('shows pins_show-enabled unwired pins ahead of their signature position', async () => {
    const { cv, pou } = mountBig();
    const blk = pou.networks[0]!.blocks.find((b) => b.id === 10)!;
    blk.pins_show = ['En'];
    cv.requestUpdate();
    await cv.updateComplete;
    // visible inputs: En (full 0) + Value (full 1) — in signature order
    const ins = pinsOf(cv, 10, 'in');
    expect(ins).toHaveLength(2);
    expect(ins[0]!.getAttribute('data-pin')).toBe('0'); // En
    expect(ins[1]!.getAttribute('data-pin')).toBe('1'); // Value
    // Value drops to visual row 1: cy = 24 + 24 + 12 = 60
    expect(ins[1]!.getAttribute('cy')).toBe('60');
    // …and the wire to Value follows it to the new row: abs y = 28 + 60 = 88
    const pts = [...cv.querySelectorAll('.fbd-wire .fbd-line')].map((l) =>
      l.getAttribute('points') ?? '',
    );
    expect(pts.some((p) => p.trimEnd().endsWith(',88'))).toBe(true);
    cv.remove();
  });

  it('fullpins opts a block out of compacting', async () => {
    const { cv, pou } = mountBig();
    const blk = pou.networks[0]!.blocks.find((b) => b.id === 10)!;
    blk.fullpins = true;
    cv.requestUpdate();
    await cv.updateComplete;
    expect(pinsOf(cv, 10, 'in')).toHaveLength(8);
    expect(pinsOf(cv, 10, 'out')).toHaveLength(8);
    expect(cv.querySelector('g[data-block="10"] .fbd-pinmore')).toBeNull();
    cv.remove();
  });

  it('never compacts small blocks even when wired', async () => {
    const { cv, pou } = mount();
    const net = pou.networks[0]!;
    net.blocks.push({
      id: 20, kind: 'fb', type_ref: 'CTUD',
      pos: { x: 14, y: 6 }, params: {}, exec_order: 0, negated: [], comment: '',
    });
    net.wires.push({ id: 80, src: { block: 1, port: 0 }, dsts: [{ block: 20, port: 0 }] });
    cv.requestUpdate();
    await cv.updateComplete;
    // CTUD: 5 ins / 3 outs — at the exemption threshold, everything stays
    expect(pinsOf(cv, 20, 'in')).toHaveLength(5);
    expect(pinsOf(cv, 20, 'out')).toHaveLength(3);
    cv.remove();
  });

  it('the canvas-wide toggle restores full rendering', async () => {
    const { cv } = mountBig();
    await cv.updateComplete;
    expect(pinsOf(cv, 10, 'in')).toHaveLength(1);
    const btn = [...cv.querySelectorAll<HTMLButtonElement>('.chip-btn')].find(
      (b) => b.textContent?.trim() === 'pins',
    )!;
    btn.click();
    await cv.updateComplete;
    expect(pinsOf(cv, 10, 'in')).toHaveLength(8);
    // …and persists the opt-out
    expect(localStorage.getItem('plc.fbd.compactpins')).toBe('0');
    btn.click();
    await cv.updateComplete;
    expect(pinsOf(cv, 10, 'in')).toHaveLength(1);
    localStorage.removeItem('plc.fbd.compactpins');
    cv.remove();
  });

  it('offers Show all pins / Use compact pins in the block context menu', async () => {
    const { cv, pou } = mountBig();
    await cv.updateComplete;
    const grp = cv.querySelector('g[data-block="10"]')!;
    grp.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    const showAll = [...document.querySelectorAll<HTMLButtonElement>('.ctx-item')].find((b) =>
      b.textContent?.includes('Show all pins'),
    );
    expect(showAll).toBeTruthy();
    showAll!.click();
    hideContextMenu();
    await cv.updateComplete;
    const blk = pou.networks[0]!.blocks.find((b) => b.id === 10)!;
    expect(blk.fullpins).toBe(true);
    expect(pinsOf(cv, 10, 'in')).toHaveLength(8);
    // menu now offers the way back
    grp.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    const compact = [...document.querySelectorAll<HTMLButtonElement>('.ctx-item')].find((b) =>
      b.textContent?.includes('Use compact pins'),
    );
    expect(compact).toBeTruthy();
    compact!.click();
    hideContextMenu();
    await cv.updateComplete;
    expect(blk.fullpins).toBeUndefined();
    expect(pinsOf(cv, 10, 'in')).toHaveLength(1);
    cv.remove();
  });

  it('pin visibility editor checks wired pins and edits pins_show', async () => {
    const { cv, pou } = mountBig();
    await cv.updateComplete;
    cv.selIds = new Set([10]);
    cv.requestUpdate();
    await cv.updateComplete;
    const box = cv.querySelector('.fbd-pinvisbox')!;
    expect(box).toBeTruthy();
    const rows = [...box.querySelectorAll<HTMLTableRowElement>('tr')];
    const rowOf = (pin: string) =>
      rows.find((r) => r.querySelector('.fbd-pname')?.textContent === pin)!;
    // Value is wired → checked + disabled
    const valueCb = rowOf('Value').querySelector<HTMLInputElement>('.fbd-pinvis-cb')!;
    expect(valueCb.checked).toBe(true);
    expect(valueCb.disabled).toBe(true);
    // Host is unwired + not enabled → its checkbox toggles pins_show
    const hostCb = rowOf('Host').querySelector<HTMLInputElement>('.fbd-pinvis-cb')!;
    expect(hostCb.checked).toBe(false);
    expect(hostCb.disabled).toBe(false);
    hostCb.checked = true;
    hostCb.dispatchEvent(new Event('change'));
    await cv.updateComplete;
    const blk = pou.networks[0]!.blocks.find((b) => b.id === 10)!;
    expect(blk.pins_show).toEqual(['Host']);
    // …and Host is now drawn
    expect(pinsOf(cv, 10, 'in')).toHaveLength(2);
    // unchecking removes the entry (and the array when empty)
    const hostCb2 = rowOf('Host').querySelector<HTMLInputElement>('.fbd-pinvis-cb')!;
    hostCb2.checked = false;
    hostCb2.dispatchEvent(new Event('change'));
    await cv.updateComplete;
    expect(blk.pins_show).toBeUndefined();
    // the show-all-pins checkbox sets fullpins
    const allCb = box.querySelector<HTMLInputElement>('.fbd-pinvisall input[type="checkbox"]')!;
    allCb.checked = true;
    allCb.dispatchEvent(new Event('change'));
    await cv.updateComplete;
    expect(blk.fullpins).toBe(true);
    expect(pinsOf(cv, 10, 'in')).toHaveLength(8);
    cv.remove();
  });

  it('keeps compact blocks correct across undo and redo', async () => {
    const { cv, pou } = mountBig();
    await cv.updateComplete;
    const c = cv as unknown as { mutate(fn: (n: never) => void): void; undo(): void; redo(): void };
    c.mutate((n) => {
      const blk = (n as Pou['networks'][0]).blocks.find((x) => x.id === 10)!;
      blk.pins_show = ['Host'];
    });
    await cv.updateComplete;
    expect(pinsOf(cv, 10, 'in')).toHaveLength(2);
    c.undo();
    await cv.updateComplete;
    expect(pinsOf(cv, 10, 'in')).toHaveLength(1);
    c.redo();
    await cv.updateComplete;
    expect(pinsOf(cv, 10, 'in')).toHaveLength(2);
    void pou;
    cv.remove();
  });
});
