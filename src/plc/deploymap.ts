/**
 * Deploy-map generation + validation for the bridge I/O map.
 *
 * The deploy map (package section 0x31, bridge text format) binds the
 * PLC process image to transport channels — `key=` files for the sim
 * transport, `pdo=` endpoints for the live EtherCAT bus. This module:
 *
 *  - TERMINALS: Beckhoff/virtual terminal catalog — channel layout,
 *    PDO payload sizes, endpoint-key prefix (matches the fleet
 *    catalog in Tether's BeckhoffFleet.hpp).
 *  - projectIoBindingsEx: every `at` binding in the project — FBD
 *    globals/POU vars/variable+device blocks plus ST `AT` decls.
 *  - generateDeployMap: legacy/manual override draft from the project.
 *    Normal deploys do not use this path: tplcc embeds a simplified
 *    DEPLOY_MAP itself, and Tether/runtime topology resolves PDO sizes.
 *  - validateDeployMapText: client-side mirror of the bridge's
 *    validate_map (range/owner/dir/at/bind/pdo-size/safe rules).
 *  - nextFreeBase / atCollisions: address allocation + duplicate-AT
 *    warnings for the device wizard and io-map card.
 */
import type { FbdProject, Pou, IfaceVar } from './model';

/* ------------------------------------------------------------------ */
/* deploy map text (bridge format, DEPLOY_MAP section 0x0031)          */
/* ------------------------------------------------------------------ */

export interface DeployMapChannel {
  dir: 'in' | 'out';
  off: number;
  size: number;
  key: string;
  pdo?: string;
  type?: string;
  safe?: string;
}

export interface DeployMapBinding {
  at: string;
  key: string;
}

export interface DeployMap {
  inSize?: number;
  outSize?: number;
  hasInSize?: boolean;
  hasOutSize?: boolean;
  hash?: string;
  channels: DeployMapChannel[];
  bindings: DeployMapBinding[];
  safety: string[];
}

/** Parse the bridge-format deploy map text (`image`/`in`/`out`/`bind`/
    `safety`/`hash` lines, `#` comments). Unknown lines are skipped —
    the runtime's parser is authoritative; this view is best-effort. */
export function parseDeployMap(text: string): DeployMap {
  const m: DeployMap = { channels: [], bindings: [], safety: [] };
  for (const raw of text.split('\n')) {
    const line = raw.replace(/#.*$/, '').trim();
    if (!line) continue;
    const t = line.split(/\s+/);
    const kv = (p: string) => {
      const tok = t.find((x) => x.startsWith(p));
      return tok ? tok.slice(p.length) : undefined;
    };
    if (t[0] === 'image') {
      const iv = kv('in=');
      const ov = kv('out=');
      /* `image in=64 out=64` — tokens are "in=64" style */
      const num = (x: string) => {
        const n = parseInt(x, 0);
        return Number.isNaN(n) ? 0 : n;
      };
      for (let i = 1; i + 1 < t.length; i += 2) {
        if (t[i] === 'in') { m.inSize = num(t[i + 1]!); m.hasInSize = true; }
        if (t[i] === 'out') { m.outSize = num(t[i + 1]!); m.hasOutSize = true; }
      }
      if (iv !== undefined) { m.inSize = num(iv); m.hasInSize = true; }
      if (ov !== undefined) { m.outSize = num(ov); m.hasOutSize = true; }
      continue;
    }
    if (t[0] === 'hash') {
      m.hash = t[1];
      continue;
    }
    if (t[0] === 'safety') {
      if (t[1]) m.safety.push(t[1]);
      continue;
    }
    if (t[0] === 'bind') {
      if (t.length >= 3) {
        let at = t[1]!;
        if (at.startsWith('"') && at.endsWith('"')) at = at.slice(1, -1);
        m.bindings.push({ at, key: t[2]! });
      }
      continue;
    }
    if (t[0] === 'in' || t[0] === 'out') {
      const dir = t[0] as 'in' | 'out';
      const pdo = kv('pdo=');
      /* runtime derives the channel key for bus endpoints:
         pdo=<ep> → key=<ep>.tx (in) / <ep>.rx (out) */
      const key = kv('key=') ?? (pdo !== undefined ? `${pdo}.${dir === 'in' ? 'tx' : 'rx'}` : '');
      const c: DeployMapChannel = {
        dir,
        off: parseInt(kv('off=') ?? '0', 0) || 0,
        size: parseInt(kv('size=') ?? '0', 0) || 0,
        key,
      };
      if (pdo !== undefined) c.pdo = pdo;
      const ty = kv('type=');
      if (ty !== undefined) c.type = ty;
      const safe = kv('safe=');
      if (safe !== undefined) c.safe = safe;
      if (c.key) m.channels.push(c);
    }
  }
  return m;
}

export interface ProjectBinding {
  /** dotted name: global, POU.var, or POU.block.channel. */
  name: string;
  at: string;
  type?: string;
}

/** Every `at` binding declared in the project — globals, POU
    interface vars, variable blocks and device channels. This is the
    compile-time view (what tplcc writes to the IO_MAP section);
    the deploy map above is the runtime channel view. */
export function projectIoBindings(fbd: FbdProject): ProjectBinding[] {
  const out: ProjectBinding[] = [];
  const push = (name: string, at?: string, type?: string) => {
    if (at) out.push({ name, at, type });
  };
  for (const g of fbd.global_vars) push(`⚙ ${g.name}`, g.at, g.type);
  for (const pou of fbd.pous) {
    for (const v of pou.interface) push(`${pou.name}.${v.name}`, v.at, v.type);
    for (const net of pou.networks) {
      for (const b of net.blocks) {
        if (b.kind === 'variable') push(`${pou.name}.${b.name ?? `#${b.id}`}`, b.at);
        else if (b.kind === 'device')
          for (const p of b.pins ?? []) push(`${pou.name}.${b.type_ref}.${p.name}`, p.at, p.type);
      }
    }
  }
  return out.sort((a, b) => a.at.localeCompare(b.at) || a.name.localeCompare(b.name));
}

export function rangesOverlap(a: DeployMapChannel, b: DeployMapChannel): boolean {
  return a.dir === b.dir && a.off < b.off + b.size && b.off < a.off + a.size;
}

/** Indices of channels whose image range overlaps another channel in
    the same direction — two writers fighting over the same bytes. */
export function deployMapOverlaps(chans: DeployMapChannel[]): number[] {
  const bad = new Set<number>();
  for (let i = 0; i < chans.length; i++)
    for (let j = i + 1; j < chans.length; j++)
      if (rangesOverlap(chans[i]!, chans[j]!)) {
        bad.add(i);
        bad.add(j);
      }
  return [...bad];
}

/* ------------------------------------------------------------------ */
/* terminal catalog                                                     */
/* ------------------------------------------------------------------ */

export interface TerminalGroup {
  channel: 'DI' | 'DO' | 'AI' | 'AO';
  count: number;
  /** IEC type for the generated pins. */
  ty: string;
  /** bytes per channel in the image (analog only; digital packs bits). */
  pitch: number;
}

export interface TerminalSpec {
  /** part number / device type_ref, e.g. 'EL1014'. */
  part: string;
  label: string;
  /** pump PDO endpoint prefix, e.g. 'el1014' → endpoints
      `el1014.c1`, `el1014.c1.2` (fleet occurrence suffix). Empty for
      virtual terminals that only use the file transport. */
  pdoKey?: string;
  groups: TerminalGroup[];
  /** PDO payload bytes: tx = device→master (%I side), rx = %Q side. */
  txSize: number;
  rxSize: number;
}

const G = (channel: TerminalGroup['channel'], count: number, ty: string, pitch = 0): TerminalGroup =>
  ({ channel, count, ty, pitch });

/** PDO sizes follow the emulated fleet: digital channels pack into
    whole bytes, analog channels are int16 pairs. */
function pdoSizes(groups: TerminalGroup[]): { tx: number; rx: number } {
  let diB = 0, doB = 0, ai = 0, ao = 0;
  for (const g of groups) {
    if (g.channel === 'DI') diB += Math.ceil(g.count / 8);
    else if (g.channel === 'DO') doB += Math.ceil(g.count / 8);
    else if (g.channel === 'AI') ai += g.count;
    else ao += g.count;
  }
  return { tx: diB + ai * 2, rx: doB + ao * 2 };
}

function term(part: string, label: string, pdoKey: string | undefined, groups: TerminalGroup[]): TerminalSpec {
  const { tx, rx } = pdoSizes(groups);
  return { part, label, pdoKey, groups, txSize: tx, rxSize: rx };
}

export const TERMINALS: TerminalSpec[] = [
  /* EtherCAT EL bus terminals — PDO payload = int16 analog + packed
     digital, matching BeckhoffFleet.hpp fleetModuleCatalog. */
  term('EL1014', 'EL1014 — 4-ch digital input', 'el1014', [G('DI', 4, 'BOOL')]),
  term('EL1004', 'EL1004 — 4-ch digital input', 'el1004', [G('DI', 4, 'BOOL')]),
  term('EL2004', 'EL2004 — 4-ch digital output', 'el2004', [G('DO', 4, 'BOOL')]),
  term('EL2008', 'EL2008 — 8-ch digital output', 'el2008', [G('DO', 8, 'BOOL')]),
  term('EL3104', 'EL3104 — 4-ch analog in (±10 V, int16 counts)', 'el3104', [G('AI', 4, 'INT', 2)]),
  term('EL3114', 'EL3114 — 4-ch analog in (0..20 mA, int16 counts)', 'el3114', [G('AI', 4, 'INT', 2)]),
  term('EL4104', 'EL4104 — 4-ch analog out (±10 V, int16 counts)', 'el4104', [G('AO', 4, 'INT', 2)]),
  term('EL4114', 'EL4114 — 4-ch analog out (0..20 mA, int16 counts)', 'el4114', [G('AO', 4, 'INT', 2)]),
  /* virtual terminals (file transport / non-EtherCAT I/O) — REAL
     engineering-unit channels, no PDO endpoint. */
  term('EK1108', 'EK1108 — 8-ch digital input', undefined, [G('DI', 8, 'BOOL')]),
  term('EK1123', 'EK1123 — 8-ch digital output', undefined, [G('DO', 8, 'BOOL')]),
  term('EK1110', 'EK1110 — 4 DI + 4 DO', undefined, [G('DI', 4, 'BOOL'), G('DO', 4, 'BOOL')]),
  term('EK1122', 'EK1122 — 2 AI + 2 AO (±10 V / 0..20 mA)', undefined, [
    G('AI', 2, 'REAL', 4), G('AO', 2, 'REAL', 4),
  ]),
];

export function terminalSpec(part: string): TerminalSpec | undefined {
  const up = part.trim().toUpperCase();
  return TERMINALS.find((t) => t.part.toUpperCase() === up);
}

/* ------------------------------------------------------------------ */
/* AT addresses + type sizes                                            */
/* ------------------------------------------------------------------ */

export interface AtAddr {
  region: 'I' | 'Q' | 'M';
  width: string;
  byte: number;
  bit?: number;
}

/** `%IX0.0` / `%QB3` / `%ID16.0` — the AT number is a raw byte offset
    for every width code (compiler + runtime semantics). */
export function parseAt(at: string): AtAddr | undefined {
  const m = /^%([IQM])([XBWDL])([0-9]+)(?:\.([0-9]+))?$/.exec(at.trim());
  if (!m) return undefined;
  return {
    region: m[1] as AtAddr['region'],
    width: m[2]!,
    byte: parseInt(m[3]!, 10),
    bit: m[4] !== undefined ? parseInt(m[4], 10) : undefined,
  };
}

/** IEC scalar byte size — mirrors typedval.ts codec sizes. */
export function typeSize(ty: string | undefined): number {
  switch ((ty ?? '').toUpperCase()) {
    case 'BOOL': case 'SINT': case 'USINT': case 'BYTE': return 1;
    case 'INT': case 'UINT': case 'WORD': return 2;
    case 'DINT': case 'UDINT': case 'REAL': case 'FLOAT': return 4;
    case 'LINT': case 'ULINT': case 'LREAL': case 'TIME': case 'DWORD':
    case 'LWORD': return 8;
    default: return 1;
  }
}

/* ------------------------------------------------------------------ */
/* project bindings (FBD + ST)                                          */
/* ------------------------------------------------------------------ */

const ST_AT_RE = /^\s*([A-Za-z_]\w*)\s+AT\s+(%[IQM][XBWDL][0-9]+(?:\.[0-9]+)?)\s*:\s*([A-Za-z_]\w*)/;

/** `name AT %IX0.0 : BOOL;` declarations inside ST sources — the ST
    counterpart of FBD located vars, invisible to projectIoBindings. */
export function stIoBindings(stSources: Record<string, string>): ProjectBinding[] {
  const out: ProjectBinding[] = [];
  for (const [pou, src] of Object.entries(stSources)) {
    for (const line of src.split('\n')) {
      const m = ST_AT_RE.exec(line);
      if (m) out.push({ name: `${pou}.${m[1]}`, at: m[2]!, type: m[3] });
    }
  }
  return out;
}

/** Every `at` binding in the project: FBD model + ST sources. */
export function projectIoBindingsEx(project: { fbd: FbdProject; stSources?: Record<string, string> }): ProjectBinding[] {
  const out = projectIoBindings(project.fbd);
  if (project.stSources) out.push(...stIoBindings(project.stSources));
  return out.sort((a, b) => a.at.localeCompare(b.at) || a.name.localeCompare(b.name));
}

/* ------------------------------------------------------------------ */
/* generation                                                           */
/* ------------------------------------------------------------------ */

interface GenBinding {
  name: string;
  at: string;
  addr: AtAddr;
  span: number; // image bytes covered
}

interface GenChannel {
  dir: 'in' | 'out';
  off: number;
  size: number;
  key: string;
  pdo?: string;
}

/** canonical hash input — must match MapRunner.cpp map_hash() */
function canonicalMap(m: { inSize: number; outSize: number; channels: GenChannel[]; bindings: { at: string; key: string }[]; safety: string[] }): string {
  let s = 'tplc-map-v1\n';
  s += `image in=${m.inSize} out=${m.outSize}\n`;
  for (const c of m.channels) {
    s += `${c.dir} off=${c.off} size=${c.size} file=${c.key} pdo=${c.pdo ?? ''} type= safe=${c.dir === 'out' ? 0 : 0} sval=0\n`;
  }
  for (const b of m.bindings) s += `bind ${b.at} ${b.key}\n`;
  for (const k of m.safety) s += `safety ${k}\n`;
  return s;
}

async function sha256hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export interface GenResult {
  text: string;
  map: DeployMap;
  warnings: string[];
}

/** Serialize a DeployMap to bridge text (inverse of parseDeployMap). */
export function serializeDeployMap(m: DeployMap): string {
  const lines: string[] = [];
  if (m.inSize !== undefined || m.outSize !== undefined)
    lines.push(`image in ${m.inSize ?? 0} out ${m.outSize ?? 0}`);
  for (const c of m.channels) {
    const kv = [`off=${c.off}`, `size=${c.size}`];
    if (c.pdo) kv.push(`pdo=${c.pdo}`);
    else kv.push(`key=${c.key}`);
    if (c.type) kv.push(`type=${c.type}`);
    if (c.safe) kv.push(`safe=${c.safe}`);
    lines.push(`${c.dir} ${kv.join(' ')}`);
  }
  for (const b of m.bindings) lines.push(`bind ${b.at} ${b.key}`);
  for (const s of m.safety) lines.push(`safety ${s}`);
  if (m.hash) lines.push(`hash ${m.hash}`);
  return lines.join('\n') + '\n';
}

/**
 * Draft a deploy map from the project. Device blocks with `endpoint`
 * become `pdo=` channels (size = covered image span — the bridge
 * validates it against the live .bus PDO payload); everything else
 * becomes `key=` file channels over contiguous byte runs. The map is
 * epoch-stamped with the canonical SHA-256 hash.
 */
export async function generateDeployMap(
  project: { fbd: FbdProject; stSources?: Record<string, string> },
): Promise<GenResult> {
  const warnings: string[] = [];
  const raw = projectIoBindingsEx(project);
  const bindings: GenBinding[] = [];
  for (const b of raw) {
    const addr = b.at ? parseAt(b.at) : undefined;
    if (!addr) { warnings.push(`unparseable AT '${b.at}' on ${b.name}`); continue; }
    bindings.push({ name: b.name, at: b.at, addr, span: Math.max(1, typeSize(b.type)) });
  }

  /* pass 1: device blocks with endpoint → pdo channels per direction */
  const pdoChans: GenChannel[] = [];
  const usedEndpoints = new Map<string, string>();
  const pdoCover: { dir: 'in' | 'out'; off: number; end: number; key: string }[] = [];
  for (const pou of project.fbd.pous) {
    for (const net of pou.networks) {
      for (const blk of net.blocks) {
        if (blk.kind !== 'device' || !blk.endpoint) continue;
        const spec = terminalSpec(blk.type_ref);
        for (const dir of ['in', 'out'] as const) {
          /* var_output pins = device→logic = %I 'in'; var_input = %Q 'out' */
          const wantKind = dir === 'in' ? 'var_output' : 'var_input';
          const pins = (blk.pins ?? []).filter((p) => p.kind === wantKind && p.at);
          if (!pins.length) continue;
          const parsed = pins.map((p) => ({ p, a: parseAt(p.at!) }));
          if (parsed.some((x) => !x.a)) {
            warnings.push(`${blk.type_ref}: pin without valid AT in ${pou.name}`);
            continue;
          }
          const wantRegion = dir === 'in' ? 'I' : 'Q';
          const badRegion = parsed.find((x) => x.a!.region !== wantRegion);
          if (badRegion) {
            warnings.push(`${blk.type_ref}: ${badRegion.p.name} AT ${badRegion.p.at} is %${badRegion.a!.region} but belongs in %${wantRegion}`);
            continue;
          }
          let off = Math.min(...parsed.map((x) => x.a!.byte));
          let end = Math.max(...parsed.map((x) => x.a!.byte + Math.max(1, typeSize(x.p.type))));
          /* SII-described devices carry the exact SM byte span in params:
             padding/status-only head/tail bytes are part of the PDO even
             when no representable pin covers them. */
          const exactOff = Number(blk.params?.[`pdo_${dir}_off`]);
          const exactBytes = Number(blk.params?.[`pdo_${dir}_bytes`]);
          if (Number.isFinite(exactOff) && Number.isFinite(exactBytes) && exactBytes > 0) {
            off = exactOff;
            end = exactOff + exactBytes;
          }
          const size = end - off;
          const key = `${blk.endpoint}.${dir === 'in' ? 'tx' : 'rx'}`;
          /* endpoint uniqueness: two blocks on one PDO endpoint is a
             wiring error — warn and keep the first */
          const epKey = `${blk.endpoint}:${dir}`;
          const prev = usedEndpoints.get(epKey);
          if (prev) {
            warnings.push(`endpoint ${blk.endpoint} (${dir}) claimed by both ${prev} and ${blk.type_ref} in ${pou.name}`);
            continue;
          }
          usedEndpoints.set(epKey, `${blk.type_ref} (${pou.name})`);
          /* catalog cross-check when the part is known */
          if (spec) {
            const want = dir === 'in' ? spec.txSize : spec.rxSize;
            if (want > 0 && size !== want)
              warnings.push(`${blk.type_ref}: ${dir} channel span ${size}B != ${spec.part} PDO ${want}B — pins must match the PDO layout`);
          }
          pdoChans.push({ dir, off, size, key, pdo: blk.endpoint });
          pdoCover.push({ dir, off, end, key });
        }
      }
    }
  }

  /* pass 2: uncovered bindings → contiguous key= runs per region.
     pdo-covered bytes are carved out so %Q channels never overlap. */
  const inBindings = bindings.filter((b) => b.addr.region === 'I');
  const outBindings = bindings.filter((b) => b.addr.region === 'Q');
  const autoChans: GenChannel[] = [];

  const coverFor = (dir: 'in' | 'out', b: GenBinding) =>
    pdoCover.find((c) => c.dir === dir && b.addr.byte >= c.off && b.addr.byte + b.span <= c.end);

  const uncovered = (dir: 'in' | 'out', list: GenBinding[]) =>
    list.filter((b) => !coverFor(dir, b));

  const runsFor = (dir: 'in' | 'out', list: GenBinding[]): GenChannel[] => {
    /* occupied pdo intervals in this direction */
    const occ = pdoCover.filter((c) => c.dir === dir).sort((a, b) => a.off - b.off);
    const res: GenChannel[] = [];
    const sorted = [...list].sort((a, b) => a.addr.byte - b.addr.byte || a.span - b.span);
    let cur: { off: number; end: number; name: string } | undefined;
    const flush = () => {
      if (!cur) return;
      const key = `${dir === 'in' ? 'in' : 'out'}_${cur.name.replace(/[^A-Za-z0-9_.-]/g, '_')}`;
      res.push({ dir, off: cur.off, size: cur.end - cur.off, key });
      cur = undefined;
    };
    for (const b of sorted) {
      let s = b.addr.byte, e = b.addr.byte + b.span;
      /* split the binding's span around occupied pdo intervals */
      for (;;) {
        const hit = occ.find((o) => s < o.end && e > o.off);
        if (!hit) break;
        if (s < hit.off) {
          /* free head [s, hit.off) */
          if (!cur || cur.end !== s) { flush(); cur = { off: s, end: hit.off, name: b.name }; }
          else cur.end = hit.off;
        }
        s = Math.max(s, hit.end);
        if (s >= e) break;
      }
      if (s >= e) continue;
      if (!cur || s > cur.end) { flush(); cur = { off: s, end: e, name: b.name }; }
      else cur.end = Math.max(cur.end, e);
    }
    flush();
    return res;
  };

  autoChans.push(...runsFor('in', uncovered('in', inBindings)));
  autoChans.push(...runsFor('out', uncovered('out', outBindings)));

  const channels: DeployMapChannel[] = [
    ...pdoChans.map((c) => ({ ...c })),
    ...autoChans.map((c) => ({ ...c })),
  ];

  /* pass 3: binds — prefer the pdo channel, then auto coverage */
  const mapBinds: { at: string; key: string }[] = [];
  const allChans = [...pdoChans, ...autoChans];
  const chanFor = (dir: 'in' | 'out', b: GenBinding): GenChannel | undefined => {
    const c = allChans
      .filter((x) => x.dir === dir && b.addr.byte >= x.off && b.addr.byte + b.span <= x.off + x.size)
      .sort((a, b2) => a.size - b2.size);   // most specific wins
    return c[0];
  };
  for (const b of bindings) {
    if (b.addr.region === 'M') { mapBinds.push({ at: b.at, key: '*' }); continue; }
    const dir = b.addr.region === 'I' ? 'in' : 'out';
    const c = chanFor(dir, b);
    if (c) mapBinds.push({ at: b.at, key: c.key });
    else { mapBinds.push({ at: b.at, key: '*' }); warnings.push(`${b.name} AT ${b.at} uncovered — no channel`); }
  }

  /* image sizes = max covered extent per region */
  const extent = (dir: 'in' | 'out') =>
    Math.max(
      0,
      ...channels.filter((c) => c.dir === dir).map((c) => c.off + c.size),
      ...bindings.filter((b) => (dir === 'in' ? b.addr.region === 'I' : b.addr.region === 'Q'))
        .map((b) => b.addr.byte + b.span),
    );
  const inSize = extent('in'), outSize = extent('out');

  /* out channels need an explicit safe policy (MAP_SAFE) */
  for (const c of channels)
    if (c.dir === 'out') (c as DeployMapChannel).safe = 'zero';

  /* same-direction channel overlap corrupts the image (MAP_OWNER) —
     warn so the user fixes the AT assignment, don't silently emit. */
  for (let i = 0; i < channels.length; i++)
    for (let j = i + 1; j < channels.length; j++) {
      const a = channels[i]!, b = channels[j]!;
      if (a.dir === b.dir && a.off < b.off + b.size && b.off < a.off + a.size)
        warnings.push(`%${a.dir === 'in' ? 'I' : 'Q'} channels ${a.key} and ${b.key} overlap — check AT addresses`);
    }

  const hash = await sha256hex(canonicalMap({
    inSize, outSize,
    channels: channels.map((c) => ({ dir: c.dir, off: c.off, size: c.size, key: c.key, pdo: c.pdo ?? '' })),
    bindings: mapBinds,
    safety: [],
  }));

  const text = serializeDeployMap({
    inSize, outSize, channels, bindings: mapBinds, safety: [], hash,
  });
  return { text, map: { inSize, outSize, channels, bindings: mapBinds, safety: [], hash }, warnings };
}

/* ------------------------------------------------------------------ */
/* validation (client mirror of validate_map)                          */
/* ------------------------------------------------------------------ */

export interface BusEndpoint { tx: boolean; key: string; size: number }

export function parseBusCatalog(text: string): BusEndpoint[] {
  const out: BusEndpoint[] = [];
  for (const line of text.split('\n')) {
    const h = line.indexOf('#');
    const l = (h >= 0 ? line.slice(0, h) : line).trim();
    if (!l) continue;
    const t = l.split(/\s+/);
    if ((t[0] === 'tx' || t[0] === 'rx') && t.length === 3)
      out.push({ tx: t[0] === 'tx', key: t[1]!, size: parseInt(t[2]!, 10) || 0 });
  }
  return out;
}

/** one PDO entry inside a slave process image, as reported by the
    slave's SII category data (topology v3). `bitoff` is the bit offset
    within the direction's sync-manager image. */
export interface BusPdoEntry {
  dir: 'tx' | 'rx';
  pdo: number;
  index: number;
  sub: number;
  /** CiA 301 data-type code (1 BOOL, 3 INT16, 6 UINT16, 8 REAL32, …) */
  type: number;
  bits: number;
  bitoff: number;
}

/** one row of the ecpump `.topology` artifact — the discovered
    terminal view. `tx`/`rx` are PDO byte counts per direction.
    v2 adds SII identity (`name`/`rev`/`serial`), Tether-catalog
    channel counts (`di`/`do`/`ai`/`ao`), `coupler_idx` grouping
    and the `supported` flag for non-catalog slaves. */
export interface BusSlave {
  i: number;
  part: string;
  key: string;
  coupler?: boolean;
  coupler_idx?: number;
  name?: string;
  vendor?: number;
  product?: number;
  rev?: number;
  serial?: number;
  /** digital input channels (v2; count, not PDO bytes) */
  di?: number;
  /** digital output channels (v2) */
  do?: number;
  /** analog input channels, int16 each (v2) */
  ai?: number;
  /** analog output channels, int16 each (v2) */
  ao?: number;
  tx?: number;
  rx?: number;
  /** false = on the bus but not in Tether's catalog (v2) */
  supported?: boolean;
  /** true when tx/rx/entries come from the slave's SII rather than the
      legacy fixed-layout catalog (v3) */
  sii?: boolean;
  /** bit-exact PDO entries in wire order (v3) */
  entries?: BusPdoEntry[];
}

/** Parse the `.topology` JSON ({slaves:[…]}); malformed JSON → []. */
export function parseBusTopology(text: string): BusSlave[] {
  try {
    const j = JSON.parse(text) as { slaves?: BusSlave[] };
    return Array.isArray(j.slaves) ? j.slaves : [];
  } catch {
    return [];
  }
}

/** A physical location on the bus: one EK1100 coupler plus the
    terminals behind it, in chain order. */
export interface BusSegment {
  /** coupler slave, or null for terminals found before any coupler */
  coupler: BusSlave | null;
  idx: number;
  terminals: BusSlave[];
}

/** Group a discovered chain into coupler segments, preserving wire
    order — one EK1100 ≈ one physical mounting location. Slaves that
    are themselves couplers start a segment; everything else appends
    to the segment opened by the most recent coupler (or to idx 0,
    "no coupler", when the chain starts mid-segment). */
export function busSegments(slaves: BusSlave[]): BusSegment[] {
  const segs: BusSegment[] = [];
  let cur: BusSegment | null = null;
  for (const s of slaves) {
    if (s.coupler) {
      cur = { coupler: s, idx: s.coupler_idx ?? segs.length + 1, terminals: [] };
      segs.push(cur);
    } else {
      if (!cur) {
        cur = { coupler: null, idx: 0, terminals: [] };
        segs.push(cur);
      }
      cur.terminals.push(s);
    }
  }
  return segs;
}

/** Compact channel summary for a terminal row: "4 DI", "8 DO · 4 AI". */
export function channelSummary(s: BusSlave): string {
  if (s.sii && s.entries?.length) {
    const tx = s.entries.filter((e) => e.dir === 'tx' && e.index !== 0).length;
    const rx = s.entries.filter((e) => e.dir === 'rx' && e.index !== 0).length;
    const parts: string[] = [];
    if (tx) parts.push(`${tx} in field${tx === 1 ? '' : 's'}`);
    if (rx) parts.push(`${rx} out field${rx === 1 ? '' : 's'}`);
    if (parts.length) return parts.join(' · ');
  }
  const bits: string[] = [];
  if (s.di) bits.push(`${s.di} DI`);
  if (s.do) bits.push(`${s.do} DO`);
  if (s.ai) bits.push(`${s.ai} AI`);
  if (s.ao) bits.push(`${s.ao} AO`);
  if (!bits.length)
    return s.coupler ? 'coupler'
         : s.supported === false ? 'unsupported'
         : '—';
  return bits.join(' · ');
}

/* ------------------------------------------------------------------ */
/* device-block factory (shared: palette wizard ↔ bus-discovery add)    */
/* ------------------------------------------------------------------ */

/** One channel group of a device block — the same spec the FBD device
    wizard edits, extracted so discovery-add uses the identical pin
    layout. `base` is the region byte the group starts at. */
export interface DeviceChannelSpec {
  channel: 'DI' | 'DO' | 'AI' | 'AO';
  count: number;
  ty: string;
  base: number;
  /** bytes per channel in the image (analog: 2 = EL int16, 4 = REAL). */
  pitch?: number;
  prefix?: string;
}

/** Generate located-var channel pins — DI/DO pack bits at
    `%IX<base>.<bit>`/`%QX<base>.<bit>` (var_output/var_input),
    AI/AO land pitch-aligned at `%ID`/`%QD`. */
export function deviceChannelPins(f: DeviceChannelSpec): IfaceVar[] {
  const p = f.prefix ?? '';
  const out: IfaceVar[] = [];
  const digital = f.channel === 'DI' || f.channel === 'DO';
  const dir = f.channel === 'DI' || f.channel === 'AI' ? 'var_output' : 'var_input';
  const region = f.channel === 'DO' || f.channel === 'AO' ? 'Q' : 'I';
  const width = digital ? 'X' : 'D';
  const pitch = Math.max(1, f.pitch ?? 4);
  for (let i = 0; i < f.count; i++) {
    const name = `${p}${f.channel}${i}`;
    if (digital) {
      const byte = f.base + (i >> 3);
      const bit = i & 7;
      out.push({ name, kind: dir, type: f.ty, at: `%${region}${width}${byte}.${bit}` });
    } else {
      const byte = f.base + i * pitch;
      out.push({ name, kind: dir, type: f.ty, at: `%${region}${width}${byte}.0` });
    }
  }
  return out;
}

/** Everything a caller needs to insert a device block for a
    discovered terminal — pins are auto-allocated into free %I/%Q
    image ranges, `endpoint` is the live PDO key from the scan. */
export interface DiscoveredDeviceSpec {
  /** part number → device block type_ref, e.g. 'EL2008'. */
  type_ref: string;
  /** PDO endpoint key from .topology, e.g. 'el2008.c1'. */
  endpoint: string;
  comment: string;
  pins: IfaceVar[];
  /** optional device-block parameters; SII devices use these to carry
      exact PDO byte sizes and image bases into deploy-map generation */
  params?: Record<string, string>;
}

/** Endpoint keys already claimed by project device blocks — used to
    suggest fresh occurrence names and diff against the bus. */
export function projectEndpointKeys(fbd: FbdProject): Set<string> {
  const s = new Set<string>();
  for (const pou of fbd.pous)
    for (const net of pou.networks)
      for (const b of net.blocks)
        if (b.kind === 'device' && b.endpoint) s.add(b.endpoint);
  return s;
}

/** Endpoint key without its `<bus>/` qualifier (`fast/el2004.c1` →
    `el2004.c1`); unqualified endpoints are returned unchanged. */
export function endpointKey(endpoint: string): string {
  const i = endpoint.indexOf('/');
  return i >= 0 ? endpoint.slice(i + 1) : endpoint;
}

/** IEC type for a CiA 301 data-type code.  Returns undefined for
    string/domain/bitfield types that cannot be represented as one IEC
    scalar located variable. */
export function ciaEntryIecType(type: number, bits: number): string | undefined {
  switch (type) {
    case 0x0001: return 'BOOL';
    case 0x0002: return 'SINT';
    case 0x0003: return 'INT';
    case 0x0004: return 'DINT';
    case 0x0005: return 'USINT';
    case 0x0006: return 'UINT';
    case 0x0007: return 'UDINT';
    case 0x0008: return 'REAL';
    case 0x0011: return 'LREAL';
    case 0x0015: return 'LINT';
    case 0x001b: return 'ULINT';
    default:
      if (bits === 1) return 'BOOL';
      if (bits === 8) return 'USINT';
      if (bits === 16) return 'UINT';
      if (bits === 32) return 'UDINT';
      if (bits === 64) return 'ULINT';
      return undefined;
  }
}

function widthForBytes(n: number): string {
  return n === 1 ? 'B' : n === 2 ? 'W' : n === 4 ? 'D' : 'L';
}

/** Located-var pin for one SII PDO entry.  Only exactly representable
    entries are emitted: 1-bit entries at any bit offset, and 8/16/32/64-bit
    entries at byte boundaries.  Multi-bit unaligned bitfields are visible in
    the topology metadata but have no exact IEC located-var representation. */
export function siiEntryPin(
  e: BusPdoEntry,
  base: number,
  name: string,
): IfaceVar | undefined {
  const tx = e.dir === 'tx';
  const region = tx ? 'I' : 'Q';
  const kind = tx ? 'var_output' : 'var_input';
  const ty = ciaEntryIecType(e.type, e.bits);
  if (!ty || !e.bits) return undefined;
  const byte = base + Math.floor(e.bitoff / 8);
  if (e.bits === 1) {
    return { name, kind, type: 'BOOL', at: `%${region}X${byte}.${e.bitoff % 8}` };
  }
  if ((e.bitoff % 8) !== 0 || ![8, 16, 32, 64].includes(e.bits)) return undefined;
  const width = widthForBytes(e.bits / 8);
  return { name, kind, type: ty, at: `%${region}${width}${byte}.0` };
}

/** Build a device-block spec for a supported, non-coupler bus slave.
    Returns undefined for couplers, unsupported slaves, and terminals
    with no process image (tx==0 && rx==0).

    Topology v3 slaves use the slave's own SII PDO entries: pins land at
    bit-exact process-image offsets and the whole sync-manager byte span is
    carried in device params so deploy-map generation copies the exact PDO
    payload, including status/padding bytes that have no pin.  Legacy v2
    slaves keep the old packed-digital/int16-analog model. */
export function mkDiscoveredDevice(
  project: { fbd: FbdProject; stSources?: Record<string, string> },
  s: BusSlave,
): DiscoveredDeviceSpec | undefined {
  return mkDiscoveredDeviceEx(projectIoBindingsEx(project), s);
}

export function mkDiscoveredDeviceEx(
  bindings: ProjectBinding[],
  s: BusSlave,
): DiscoveredDeviceSpec | undefined {
  if (s.coupler || s.supported === false) return undefined;

  if (s.sii) {
    const needI = s.tx ?? 0, needQ = s.rx ?? 0;
    if (!needI && !needQ) return undefined;
    const baseI = needI ? nextFreeBaseFor(bindings, 'I', needI) : 0;
    const baseQ = needQ ? nextFreeBaseFor(bindings, 'Q', needQ) : 0;
    const pins: IfaceVar[] = [];
    const entries = s.entries ?? [];
    const seq = { DI: 0, AI: 0, DO: 0, AO: 0 };
    for (const e of entries) {
      if (e.index === 0) continue;   // padding entry
      const tx = e.dir === 'tx';
      const base = tx ? baseI : baseQ;
      const family = e.bits === 1 ? (tx ? 'DI' : 'DO') : (tx ? 'AI' : 'AO');
      const name = `${family}${seq[family]++}`;
      const pin = siiEntryPin(e, base, name);
      if (pin) pins.push(pin);
    }
    if (!entries.length) {
      /* Some fixed-PDO terminals expose SM lengths but no PDO-entry
         category.  Keep their process data usable as raw bytes rather than
         silently dropping the terminal. */
      for (let i = 0; i < needI; ++i)
        pins.push({ name: `DIB${i}`, kind: 'var_output', type: 'BYTE', at: `%IB${baseI + i}.0` });
      for (let i = 0; i < needQ; ++i)
        pins.push({ name: `DOB${i}`, kind: 'var_input', type: 'BYTE', at: `%QB${baseQ + i}.0` });
    }
    const summary = channelSummary(s);
    return {
      type_ref: s.part,
      endpoint: s.key,
      comment: `${s.part} — ${summary}${s.name ? ` — ${s.name}` : ''} — SII PDO layout`,
      pins,
      params: {
        pdo_in_off: String(baseI), pdo_in_bytes: String(needI),
        pdo_out_off: String(baseQ), pdo_out_bytes: String(needQ),
      },
    };
  }

  const di = s.di ?? 0, dout = s.do ?? 0;
  const ai = s.ai ?? 0, ao = s.ao ?? 0;
  const diB = Math.ceil(di / 8), doB = Math.ceil(dout / 8);
  const needI = diB + ai * 2, needQ = doB + ao * 2;
  if (!needI && !needQ) return undefined;

  const baseI = needI ? nextFreeBaseFor(bindings, 'I', needI) : 0;
  const baseQ = needQ ? nextFreeBaseFor(bindings, 'Q', needQ) : 0;

  const pins: IfaceVar[] = [];
  /* digital groups sit at the region base; analog groups follow the
     packed digital bytes in the same region — mirrors the wizard's
     channel2 layout (EK1110/EK1122 style). */
  if (di) pins.push(...deviceChannelPins({ channel: 'DI', count: di, ty: 'BOOL', base: baseI }));
  if (ai) pins.push(...deviceChannelPins({ channel: 'AI', count: ai, ty: 'INT', base: baseI + diB, pitch: 2 }));
  if (dout) pins.push(...deviceChannelPins({ channel: 'DO', count: dout, ty: 'BOOL', base: baseQ }));
  if (ao) pins.push(...deviceChannelPins({ channel: 'AO', count: ao, ty: 'INT', base: baseQ + doB, pitch: 2 }));

  const summary = channelSummary(s);
  return {
    type_ref: s.part,
    endpoint: s.key,
    comment: `${s.part} — ${summary}${s.name ? ` — ${s.name}` : ''}`,
    pins,
  };
}

/** Build a device-block spec from the offline terminal catalog
    (TERMINALS — virtual EK terminals and EL parts when no bus scan is
    available). Same pin/auto-AT path as discovery-add; the endpoint is
    a suggested fleet occurrence name for pdoKey terminals, empty for
    file-transport ones. */
export function mkTerminalDevice(
  project: { fbd: FbdProject; stSources?: Record<string, string> },
  t: TerminalSpec,
): DiscoveredDeviceSpec | undefined {
  return mkTerminalDeviceEx(
    projectIoBindingsEx(project),
    projectEndpointKeys(project.fbd),
    t,
  );
}

/** `mkTerminalDevice` with the project-derived inputs passed
    explicitly — the FBD canvas calls this with its `ioBindings` prop
    + endpoints scanned from the visible POUs (no FbdProject handle). */
export function mkTerminalDeviceEx(
  bindings: ProjectBinding[],
  usedEndpoints: ReadonlySet<string>,
  t: TerminalSpec,
): DiscoveredDeviceSpec | undefined {
  const grpBytes = (g: TerminalGroup): number =>
    g.channel === 'DI' || g.channel === 'DO'
      ? Math.ceil(g.count / 8)
      : g.count * Math.max(1, g.pitch);
  const isI = (g: TerminalGroup) => g.channel === 'DI' || g.channel === 'AI';
  const needI = t.groups.reduce((n, g) => n + (isI(g) ? grpBytes(g) : 0), 0);
  const needQ = t.groups.reduce((n, g) => n + (isI(g) ? 0 : grpBytes(g)), 0);
  if (!needI && !needQ) return undefined;

  const baseI = needI ? nextFreeBaseFor(bindings, 'I', needI) : 0;
  const baseQ = needQ ? nextFreeBaseFor(bindings, 'Q', needQ) : 0;

  const pins: IfaceVar[] = [];
  let offI = 0, offQ = 0;
  for (const g of t.groups) {
    const base = isI(g) ? baseI + offI : baseQ + offQ;
    pins.push(
      ...deviceChannelPins({
        channel: g.channel,
        count: g.count,
        ty: g.ty,
        base,
        pitch: g.pitch,
      }),
    );
    if (isI(g)) offI += grpBytes(g);
    else offQ += grpBytes(g);
  }
  const endpoint = t.pdoKey ? suggestEndpoint(t.pdoKey, usedEndpoints) : '';
  const label = t.label.split('—')[1]?.trim();
  return {
    type_ref: t.part,
    endpoint,
    comment: `${t.part}${label ? ` — ${label}` : ''}`,
    pins,
  };
}

export interface MapViolation { rule: string; detail: string }

/** Mirror of the bridge validate_map rules that can be checked
    client-side. `bus` = live .bus catalog when known (pdo sizes). */
export function validateDeployMapText(
  text: string,
  bus?: BusEndpoint[],
): MapViolation[] {
  const v: MapViolation[] = [];
  const m = parseDeployMap(text);
  /* compiler-generated v2 maps omit pdo sizes and image extents: use
     the live bus catalog exactly like the runtime's infer_map_geometry.
     Explicit v1 values are left untouched and therefore still flag
     mismatches. */
  const channels = m.channels.map((c) => {
    if (!c.pdo || c.size !== 0 || !bus) return c;
    const ep = bus.find((e) => e.key === c.pdo && e.tx === (c.dir === 'in'));
    return ep ? { ...c, size: ep.size } : c;
  });
  const extent = (dir: 'in' | 'out') =>
    Math.max(0, ...channels.filter((c) => c.dir === dir).map((c) => c.off + c.size));
  const imgIn = m.hasInSize ? (m.inSize ?? 0) : extent('in');
  const imgOut = m.hasOutSize ? (m.outSize ?? 0) : extent('out');
  const bad = (rule: string, detail: string) => v.push({ rule, detail });

  /* channel range + same-dir owner overlap + safe policy + pdo size —
     %I channels are writers too (transport → image pump), so overlap
     corrupts in both directions (mirrors validate_map MAP_OWNER). */
  for (const c of channels) {
    const lim = c.dir === 'in' ? imgIn : imgOut;
    if (c.off + c.size > lim)
      bad('MAP_RANGE', `${c.dir} channel ${c.key} [${c.off}..${c.off + c.size}) outside image (${lim}B)`);
    if (c.dir === 'out' && !c.safe)
      bad('MAP_SAFE', `out channel ${c.key} has no safe policy`);
    for (const o of channels) {
      if (o === c || o.dir !== c.dir) continue;
      if (c.off < o.off + o.size && o.off < c.off + c.size)
        bad('MAP_OWNER', `%${c.dir === 'in' ? 'I' : 'Q'} range of ${c.key} overlaps ${o.key}`);
    }
    if (c.pdo && bus) {
      const ep = bus.find((e) => e.key === c.pdo && e.tx === (c.dir === 'in'));
      if (!ep) bad('MAP_PDO', `${c.dir} channel pdo ${c.pdo} not on bus`);
      else if (ep.size !== c.size)
        bad('MAP_PDO', `${c.dir} channel ${c.key} size ${c.size} != pdo ${c.pdo} size ${ep.size}`);
    }
  }
  /* binds: AT must be covered by a channel of matching direction */
  for (const b of m.bindings) {
    if (b.key === '*') continue;
    const a = parseAt(b.at);
    if (!a) { bad('MAP_AT', `unparseable AT ${b.at}`); continue; }
    const dir = a.region === 'I' ? 'in' : a.region === 'Q' ? 'out' : undefined;
    if (!dir) continue; /* %M scratch binds are unmanaged */
    const covered = channels.some((c) =>
      c.dir === dir && a.byte >= c.off && a.byte < c.off + c.size);
    if (!covered) bad('MAP_AT', `bind ${b.at} lands outside any ${dir} channel`);
    const ch = channels.find((c) => c.key === b.key);
    if (!ch) bad('MAP_BIND', `bind ${b.at} → missing channel ${b.key}`);
    else if (ch.dir !== dir) bad('MAP_DIR', `bind ${b.at} → ${b.key} direction mismatch`);
  }
  return v;
}

/* ------------------------------------------------------------------ */
/* allocation + collision helpers                                       */
/* ------------------------------------------------------------------ */

/** occupied byte intervals per image region across a flat binding
    list (image space is shared by every POU). */
export function occupiedIntervals(
  bindings: ProjectBinding[],
): Map<'I' | 'Q', [number, number][]> {
  const occ = new Map<'I' | 'Q', [number, number][]>();
  for (const b of bindings) {
    const a = parseAt(b.at);
    if (!a || a.region === 'M') continue;
    const span = Math.max(1, typeSize(b.type));
    const list = occ.get(a.region) ?? [];
    list.push([a.byte, a.byte + span]);
    occ.set(a.region, list);
  }
  for (const l of occ.values()) l.sort((a, b) => a[0] - b[0]);
  return occ;
}

/** lowest base byte where `need` contiguous image bytes are free in
    `region` for a flat binding list. Digital channels need
    ceil(count/8); analog count*pitch. */
export function nextFreeBaseFor(
  bindings: ProjectBinding[],
  region: 'I' | 'Q',
  needBytes: number,
  align = 1,
): number {
  const occ = occupiedIntervals(bindings).get(region) ?? [];
  let off = 0;
  for (;;) {
    off = Math.ceil(off / align) * align;
    const end = off + needBytes;
    const hit = occ.find(([s, e]) => off < e && end > s);
    if (!hit) return off;
    off = hit[1];
  }
}

export function nextFreeBase(
  project: { fbd: FbdProject; stSources?: Record<string, string> },
  region: 'I' | 'Q',
  needBytes: number,
  align = 1,
): number {
  return nextFreeBaseFor(projectIoBindingsEx(project), region, needBytes, align);
}

/** Suggest the next free PDO endpoint for a terminal prefix, matching
    the fleet's occurrence naming (`el1014.c1`, `el1014.c1.2`, …). */
export function suggestEndpoint(prefix: string, used: Iterable<string>): string {
  const taken = new Set(used);
  const cands: string[] = [];
  for (let chain = 1; chain <= 8; chain++) {
    cands.push(`${prefix}.c${chain}`);
    for (let occ = 2; occ <= 16; occ++) cands.push(`${prefix}.c${chain}.${occ}`);
  }
  for (const c of cands) if (!taken.has(c)) return c;
  return `${prefix}.c1`;
}

export interface AtCollision {
  /** image region + byte range, e.g. 'I[0..1)'. */
  at: string;
  claimants: string[];
}

/** image byte ranges claimed by pins of two or more different device
    blocks — `%IX0.0` and `%ID0.0` collide on byte 0 even though the AT
    strings differ. Almost always an unallocated-base mistake. */
export function atCollisions(fbd: FbdProject): AtCollision[] {
  interface Iv { s: number; e: number; owner: string; who: string }
  const byRegion = new Map<'I' | 'Q', Iv[]>();
  for (const pou of fbd.pous) {
    for (const net of pou.networks) {
      for (const blk of net.blocks) {
        if (blk.kind !== 'device') continue;
        for (const p of blk.pins ?? []) {
          if (!p.at) continue;
          const a = parseAt(p.at);
          if (!a || a.region === 'M') continue;
          const owner = `${blk.type_ref}#${blk.id}`;
          const list = byRegion.get(a.region) ?? [];
          list.push({
            s: a.byte, e: a.byte + Math.max(1, typeSize(p.type)),
            owner,
            who: `${owner}.${p.name} (${pou.name})`,
          });
          byRegion.set(a.region, list);
        }
      }
    }
  }
  const out: AtCollision[] = [];
  for (const [region, ivs] of byRegion) {
    const sorted = [...ivs].sort((a, b) => a.s - b.s || a.e - b.e);
    /* sweep: group transitively-overlapping intervals; a group owned
       by >1 block is a collision */
    let cur: Iv[] = [];
    let curEnd = -1;
    const flush = () => {
      const owners = new Set(cur.map((x) => x.owner));
      if (owners.size > 1) {
        const s = Math.min(...cur.map((x) => x.s));
        const e = Math.max(...cur.map((x) => x.e));
        out.push({ at: `${region}[${s}..${e})`, claimants: [...new Set(cur.map((x) => x.who))].sort() });
      }
      cur = [];
    };
    for (const iv of sorted) {
      if (cur.length && iv.s >= curEnd) { flush(); curEnd = -1; }
      cur.push(iv);
      curEnd = Math.max(curEnd, iv.e);
    }
    flush();
  }
  return out.sort((a, b) => a.at.localeCompare(b.at));
}

/** PDO endpoints claimed by more than one device block. */
export function endpointCollisions(fbd: FbdProject): { endpoint: string; claimants: string[] }[] {
  const byEp = new Map<string, Set<string>>();
  for (const pou of fbd.pous) {
    for (const net of pou.networks) {
      for (const blk of net.blocks) {
        if (blk.kind !== 'device' || !blk.endpoint) continue;
        const set = byEp.get(blk.endpoint) ?? new Set<string>();
        set.add(`${blk.type_ref}#${blk.id} (${pou.name})`);
        byEp.set(blk.endpoint, set);
      }
    }
  }
  const out: { endpoint: string; claimants: string[] }[] = [];
  for (const [endpoint, claimants] of byEp)
    if (claimants.size > 1) out.push({ endpoint, claimants: [...claimants].sort() });
  return out.sort((a, b) => a.endpoint.localeCompare(b.endpoint));
}

/* ------------------------------------------------------------------ */
/* ST AT declaration generator (M5)                                    */
/* ------------------------------------------------------------------ */

/** IEC located-var declarations for a device block's pins — paste
    into an ST source's VAR section. */
export function deviceStDecls(pou: Pou, blk: { type_ref: string; pins?: { name: string; kind: string; type: string; at?: string }[] }): string {
  const lines: string[] = [];
  const want = (k: string) => blk.pins?.filter((p) => p.at && p.kind === k);
  for (const group of [
    ['var_output', 'VAR_OUTPUT'],
    ['var_input', 'VAR_INPUT'],
    ['var_in_out', 'VAR_IN_OUT'],
  ] as const) {
    const pins = want(group[0]);
    if (!pins?.length) continue;
    lines.push(`${group[1]}`);
    for (const p of pins) lines.push(`    ${p.name} AT ${p.at} : ${p.type};`);
    lines.push('END_VAR');
  }
  return lines.join('\n') + '\n';
}
