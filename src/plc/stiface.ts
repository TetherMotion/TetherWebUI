/**
 * Minimal ST interface parser for attached library sources.
 *
 * The canvas needs pin names/types to draw and typecheck a block. Project
 * POUs carry their interface in the fbd.v1 doc, but a library attached as
 * a `.st` source only exists as text — this extracts
 * `FUNCTION_BLOCK` / `FUNCTION` declarations with their VAR_INPUT /
 * VAR_OUTPUT / VAR_IN_OUT sections into synthetic `Pou` objects that
 * `sigs.pouSig` and `types.inferNetwork` can consume unchanged.
 *
 * Deliberately not a full ST parser: bodies, VAR/VAR_TEMP locals, and
 * type declarations are ignored. Comment blocks attached to a declaration
 * (and trailing `//` comments on pins) become block documentation.
 */
import { IfaceKind, IfaceVar, Pou } from './model';

interface CommentBlock {
  end: number;
  lines: string[];
}

export interface StDoc {
  description?: string;
  /** pin name → trailing declaration comment. */
  pins: Record<string, string>;
}

/** Strip `(* … *)` and `// …` comments (strings are not modeled). */
function stripComments(src: string): string {
  return src
    .replace(/\(\*[\s\S]*?\*\)/g, ' ')
    .split('\n')
    .map((l) => {
      const i = l.indexOf('//');
      return i >= 0 ? l.slice(0, i) : l;
    })
    .join('\n');
}

function stripKw(line: string, kw: string): string | undefined {
  if (line.slice(0, kw.length).toUpperCase() !== kw.toUpperCase()) return undefined;
  const rest = line.slice(kw.length);
  if (!/^\s/.test(rest)) return undefined;
  return rest.trimStart();
}

function declAt(line: string): string | undefined {
  const t = line.trimStart();
  const rest = stripKw(t, 'FUNCTION_BLOCK') ?? stripKw(t, 'FUNCTION');
  return rest?.match(/^[A-Za-z_]\w*/)?.[0];
}

function commentBlocks(lines: string[]): CommentBlock[] {
  const out: CommentBlock[] = [];
  let i = 0;
  while (i < lines.length) {
    const t = lines[i]!.trimStart();
    if (t.startsWith('//')) {
      const body: string[] = [];
      while (i < lines.length && lines[i]!.trimStart().startsWith('//')) {
        body.push(lines[i]!.trimStart().slice(2).trim());
        i++;
      }
      out.push({ end: i - 1, lines: body });
    } else if (t.startsWith('(*')) {
      const body: string[] = [];
      const rest = t.slice(2);
      const close = rest.indexOf('*)');
      if (close >= 0) {
        body.push(rest.slice(0, close).trim());
        i++;
      } else {
        body.push(rest.trim());
        i++;
        while (i < lines.length) {
          const line = lines[i]!.trimStart();
          const end = line.indexOf('*)');
          if (end >= 0) {
            body.push(line.slice(0, end).trim().replace(/^\*+/, '').trim());
            i++;
            break;
          }
          body.push(line.replace(/^\*+/, '').trim());
          i++;
        }
      }
      out.push({ end: i - 1, lines: body });
    } else {
      i++;
    }
  }
  return out;
}

function cleanDoc(lines: string[], name: string): string {
  const out: string[] = [];
  for (const raw of lines) {
    let s = raw.trim();
    if (!s) {
      if (out.length && out[out.length - 1]) out.push('');
      continue;
    }
    if (/^[=\-*#_~\s]+$/.test(s)) continue;
    s = s
      .replace(/^[=\-*#_~\s]+/, '')
      .replace(/[=\-*#_~\s]+$/, '')
      .trim();
    if (s) out.push(s);
  }
  while (out[0] === '') out.shift();
  while (out[out.length - 1] === '') out.pop();
  const first = out.find((l) => l.length > 0);
  if (first && first.slice(0, name.length).toUpperCase() === name.toUpperCase()) {
    const i = out.indexOf(first);
    out[i] = first
      .slice(name.length)
      .replace(/^[\s\-—–:=]+/, '')
      .trim();
  }
  while (out[0] === '') out.shift();
  return out.join('\n').trim();
}

function docFor(blocks: CommentBlock[], declIdx: number, name: string): string | undefined {
  const up = name.toUpperCase();
  let immediate: string | undefined;
  let named: string | undefined;
  for (let i = blocks.length - 1; i >= 0; i--) {
    const b = blocks[i]!;
    if (b.end >= declIdx) continue;
    const raw = b.lines.join('\n');
    const text = cleanDoc(b.lines, name);
    if (!text) continue;
    if (raw.toUpperCase().includes(up)) {
      named = text;
      break;
    }
    if (immediate === undefined && declIdx - b.end <= 2) immediate = text;
  }
  const header = blocks.length ? cleanDoc(blocks[0]!.lines, name) : '';
  return named ?? immediate ?? (header || undefined);
}

function pinDocs(lines: string[], declIdx: number): Record<string, string> {
  const out: Record<string, string> = {};
  let inVars = false;
  for (const line of lines.slice(declIdx + 1)) {
    const t = line.trimStart();
    if (t.startsWith('END_FUNCTION')) break;
    const kw = t.split(/[^A-Za-z0-9_]/)[0]?.toUpperCase() ?? '';
    if (kw === 'VAR_INPUT' || kw === 'VAR_OUTPUT' || kw === 'VAR_IN_OUT') {
      inVars = true;
      continue;
    }
    if (kw === 'END_VAR' || kw === 'VAR' || kw === 'VAR_TEMP') {
      inVars = false;
      continue;
    }
    if (!inVars) continue;
    const c = line.indexOf('//');
    if (c < 0) continue;
    const code = line.slice(0, c);
    const desc = line.slice(c + 2).trim();
    const colon = code.indexOf(':');
    if (!desc || colon < 0) continue;
    for (const n of code.slice(0, colon).split(',')) {
      const name = n.trim();
      if (/^[A-Za-z_]\w*$/.test(name)) out[name] = desc;
    }
  }
  return out;
}

/** Documentation attached to one POU declaration in an ST source. */
export function extractStDoc(src: string, name: string): StDoc {
  const lines = src.split(/\r?\n/);
  const idx = lines.findIndex((l) => declAt(l)?.toUpperCase() === name.toUpperCase());
  if (idx < 0) return { pins: {} };
  const description = docFor(commentBlocks(lines), idx, name);
  return { ...(description ? { description } : {}), pins: pinDocs(lines, idx) };
}

/** Parse one `A, B : TYPE;` declaration line into interface vars. */
function parseDeclLine(line: string, kind: IfaceKind): IfaceVar[] {
  const m = /^\s*([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*:\s*([^;]+);?/.exec(line);
  if (!m) return [];
  const names = m[1]!
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const type = m[2]!.trim().replace(/\s+/g, ' ');
  return names.map((name) => ({ name, kind, type }));
}

/**
 * Extract every FB/FUNCTION interface from ST source text.
 * Ids are prefixed `lib:` so callers can tell synthetic decls apart.
 */
export function parseStInterfaces(sources: string[]): Pou[] {
  const out: Pou[] = [];
  const seen = new Set<string>();
  for (const raw of sources) {
    const src = stripComments(raw);
    const re =
      /\b(FUNCTION_BLOCK|FUNCTION)\s+([A-Za-z_]\w*)\s*(?::\s*([A-Za-z_][\w\s()[\].]*?))?\s*(?:\r?\n|$)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(src))) {
      const isFn = m[1]!.toUpperCase() === 'FUNCTION';
      const name = m[2]!;
      const up = name.toUpperCase();
      if (seen.has(up)) continue;
      seen.add(up);
      const start = re.lastIndex;
      const end = src.slice(start).search(/\bEND_(FUNCTION_BLOCK|FUNCTION)\b/i);
      const body = end >= 0 ? src.slice(start, start + end) : src.slice(start);
      const iface: IfaceVar[] = [];
      const doc = extractStDoc(raw, name);
      const secRe = /\b(VAR_INPUT|VAR_OUTPUT|VAR_IN_OUT|VAR_TEMP|VAR)\b([\s\S]*?)\bEND_VAR\b/gi;
      let s: RegExpExecArray | null;
      while ((s = secRe.exec(body))) {
        const kw = s[1]!.toUpperCase();
        // VAR / VAR_TEMP are locals, not pins — skipped
        if (kw !== 'VAR_INPUT' && kw !== 'VAR_OUTPUT' && kw !== 'VAR_IN_OUT') continue;
        const kind: IfaceKind =
          kw === 'VAR_INPUT' ? 'var_input' : kw === 'VAR_OUTPUT' ? 'var_output' : 'var_in_out';
        for (const line of s[2]!.split(';')) {
          for (const v of parseDeclLine(line, kind)) {
            const description = doc.pins[v.name];
            iface.push(description ? { ...v, description } : v);
          }
        }
      }
      out.push({
        id: `lib:${name}`,
        name,
        kind: isFn ? 'function' : 'function_block',
        en_eno: 'off',
        interface: iface,
        networks: [],
        ...(isFn && m[3] ? { ret_ty: m[3].trim() } : {}),
        ...(doc.description ? { description: doc.description } : {}),
      });
    }
  }
  return out;
}

/** True when a POU is a synthetic library declaration. */
export const isLibPou = (p: Pou): boolean => p.id.startsWith('lib:');
