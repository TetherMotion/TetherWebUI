import { describe, expect, it } from 'vitest';
import { emptyProject } from './model';
import { normalizeFbdNodeIds } from './normalize';

function brokenProject() {
  const fbd = emptyProject('broken');
  fbd.pous.push({
    id: 'POU1',
    name: 'POU1',
    kind: 'program',
    en_eno: 'off',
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
            kind: 'device',
            type_ref: 'EL2004',
            pos: { x: 21, y: 6 },
            params: {},
            exec_order: 0,
            negated: [],
            comment: '',
            endpoint: 'EtherCAT/el2004.c1',
            pins: ['DO0', 'DO1', 'DO2', 'DO3'].map((name) => ({
              name,
              kind: 'var_input' as const,
              type: 'BOOL',
            })),
          },
          ...['DO0', 'DO1', 'DO2', 'DO3'].map((name, i) => ({
            id: 1,
            kind: 'variable' as const,
            type_ref: '',
            role: 'in' as const,
            name: `EtherCATel2004c1_${name}`,
            pos: { x: 2, y: 2 + i },
            params: {},
            exec_order: 0,
            negated: [],
            comment: '',
          })),
        ],
        wires: ['DO0', 'DO1', 'DO2', 'DO3'].map((port) => ({
          id: 1,
          src: { block: 1, port: '' },
          dsts: [{ block: 1, port }],
        })),
      },
    ],
  });
  return fbd;
}

describe('normalizeFbdNodeIds', () => {
  it('repairs duplicate ids, wire endpoints and overlapping autoconnect vars', () => {
    const fbd = brokenProject();
    expect(normalizeFbdNodeIds(fbd)).toBe(true);
    const net = fbd.pous[0]!.networks[0]!;
    const blocks = net.blocks;
    const ids = blocks.map((b) => b.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(net.wires.map((w) => w.id)).size).toBe(net.wires.length);
    expect(net.wires).toHaveLength(4);

    const byId = new Map(blocks.map((b) => [b.id, b]));
    for (const w of net.wires) {
      const src = byId.get(w.src.block)!;
      const dst = byId.get(w.dsts[0]!.block)!;
      expect(src.kind).toBe('variable');
      expect(dst.kind).toBe('device');
      expect(src.name?.endsWith(String(w.dsts[0]!.port))).toBe(true);
    }

    const vars = blocks.filter((b) => b.kind === 'variable').sort((a, b) => a.pos.y - b.pos.y);
    for (let i = 1; i < vars.length; i++) {
      expect(vars[i]!.pos.y - vars[i - 1]!.pos.y).toBeGreaterThanOrEqual(4);
    }
  });

  it('leaves a healthy project untouched', () => {
    const fbd = emptyProject('ok');
    fbd.pous.push({
      id: 'P',
      name: 'P',
      kind: 'program',
      en_eno: 'off',
      interface: [],
      networks: [
        {
          id: 'n',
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
              role: 'in',
              name: 'x',
              pos: { x: 2, y: 2 },
              params: {},
              exec_order: 0,
              negated: [],
              comment: '',
            },
            {
              id: 2,
              kind: 'operator',
              type_ref: 'NOT',
              pos: { x: 10, y: 2 },
              params: {},
              exec_order: 0,
              negated: [],
              comment: '',
            },
          ],
          wires: [{ id: 3, src: { block: 1, port: '' }, dsts: [{ block: 2, port: 0 }] }],
        },
      ],
    });
    expect(normalizeFbdNodeIds(fbd)).toBe(false);
    expect(fbd.pous[0]!.networks[0]!.blocks.map((b) => b.id)).toEqual([1, 2]);
    expect(fbd.pous[0]!.networks[0]!.wires[0]!.id).toBe(3);
  });
});
