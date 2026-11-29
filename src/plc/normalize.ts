import { Block, FbdProject, Network, PortSel, Pou } from './model';
import { blockSig, inIndex, outIndex } from './sigs';

const VAR_STEP = 4;
const VAR_W = 8;
const VAR_H = 4;

function nodeIds(net: Network): number[] {
  return [
    ...net.blocks.map((b) => b.id),
    ...net.wires.map((w) => w.id),
    ...net.comments.map((c) => c.id),
    ...net.labels.map((l) => l.id),
    ...net.jumps.map((j) => j.id),
    ...net.returns.map((r) => r.id),
  ];
}

function pickByName(cands: Block[], dstPort?: PortSel): Block | undefined {
  if (dstPort === undefined) return undefined;
  const want = String(dstPort).toUpperCase();
  return cands.find((b) => {
    const name = (b.name ?? b.instance ?? '').toUpperCase();
    return name === want || name.endsWith(`_${want}`) || name.endsWith(want);
  });
}

function pickOut(cands: Block[], port: PortSel, dstPort: PortSel | undefined, pous: Pou[]): Block | undefined {
  const matches = cands.filter((b) => {
    const i = outIndex(b, port, pous);
    return i >= 0 && i < blockSig(b, pous).outs.length;
  });
  return pickByName(matches, dstPort) ?? matches[0] ?? cands[0];
}

function pickIn(cands: Block[], port: PortSel, pous: Pou[]): Block | undefined {
  return (
    cands.find((b) => {
      const i = inIndex(b, port, pous);
      return i >= 0 && i < blockSig(b, pous).ins.length;
    }) ?? cands[0]
  );
}

function overlaps(x: number, y: number, ox: number, oy: number): boolean {
  return x < ox + VAR_W && ox < x + VAR_W && y < oy + VAR_H && oy < y + VAR_H;
}

function spreadDuplicateVars(net: Network, duplicates: Set<Block>): boolean {
  const groups = new Map<number, Block[]>();
  for (const b of net.blocks) {
    if (b.kind !== 'variable' || !duplicates.has(b)) continue;
    const g = groups.get(b.pos.x) ?? [];
    g.push(b);
    groups.set(b.pos.x, g);
  }
  let changed = false;
  for (const [x, group] of groups) {
    if (group.length < 2) continue;
    group.sort((a, b) => a.pos.y - b.pos.y || a.id - b.id);
    const moving = new Set(group);
    const occupied = net.blocks.filter((b) => !moving.has(b)).map((b) => ({ x: b.pos.x, y: b.pos.y }));
    let y = group[0]!.pos.y;
    for (const b of group) {
      y = Math.max(y, b.pos.y);
      while (occupied.some((o) => overlaps(x, y, o.x, o.y))) y++;
      if (b.pos.y !== y) {
        b.pos.y = y;
        changed = true;
      }
      occupied.push({ x, y });
      y += VAR_STEP;
    }
  }
  return changed;
}

export function normalizeFbdNodeIds(fbd: FbdProject): boolean {
  let changed = false;
  const pous = fbd.pous;
  for (const pou of pous) {
    let next = 1;
    for (const net of pou.networks) for (const id of nodeIds(net)) next = Math.max(next, id + 1);
    const used = new Set<number>();
    const alloc = (id: number): number => {
      if (Number.isInteger(id) && id > 0 && !used.has(id)) {
        used.add(id);
        return id;
      }
      while (used.has(next)) next++;
      const out = next++;
      used.add(out);
      changed = true;
      return out;
    };

    for (const net of pou.networks) {
      const oldBlocks = new Map<number, Block[]>();
      for (const b of net.blocks) {
        const g = oldBlocks.get(b.id) ?? [];
        g.push(b);
        oldBlocks.set(b.id, g);
      }
      const duplicates = new Set<Block>();
      for (const g of oldBlocks.values()) if (g.length > 1) g.forEach((b) => duplicates.add(b));

      const idMap = new Map<Block, number>();
      for (const b of net.blocks) {
        const id = alloc(b.id);
        idMap.set(b, id);
        b.id = id;
      }

      for (const w of net.wires) {
        const src = pickOut(oldBlocks.get(w.src.block) ?? [], w.src.port, w.dsts[0]?.port, pous);
        if (src) w.src.block = idMap.get(src)!;
        for (const d of w.dsts) {
          const dst = pickIn(oldBlocks.get(d.block) ?? [], d.port, pous);
          if (dst) d.block = idMap.get(dst)!;
        }
        w.id = alloc(w.id);
      }

      for (const a of net.assocs) {
        const dst = pickIn(oldBlocks.get(a.dst.block) ?? [], a.dst.port, pous);
        if (dst) a.dst.block = idMap.get(dst)!;
      }
      for (const c of net.comments) c.id = alloc(c.id);
      for (const l of net.labels) l.id = alloc(l.id);
      for (const j of net.jumps) j.id = alloc(j.id);
      for (const r of net.returns) r.id = alloc(r.id);
      if (spreadDuplicateVars(net, duplicates)) changed = true;
    }
  }
  return changed;
}
