import { html, type TemplateResult } from 'lit';
import type { DbgSym } from '../ctl';
import { codecsForSize, defaultCodec, type ScalarCodec } from '../typedval';

/** codec for a resolved symbol — prefer the user-picked label when it
    fits the symbol's byte size, else the size-based default. */
function codecForSym(s: DbgSym, preferred?: string): ScalarCodec {
  const opts = codecsForSize(s.size);
  if (preferred) {
    const hit = opts.find((o) => o.label === preferred);
    if (hit) return hit;
  }
  return defaultCodec(s.size);
}

function safeDecode(c: ScalarCodec, b: Uint8Array): string {
  try {
    return c.decode(b);
  } catch {
    return '—';
  }
}

/** duration in ns → compact unit (exec-time stats live in the
    ns..low-ms range; HH:MM:SS formatting would be noise here). */
function fmtDur(ns: bigint): string {
  const n = Number(ns);
  if (n >= 1e6) return `${(n / 1e6).toFixed(2)} ms`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)} µs`;
  return `${n} ns`;
}

/** inline SVG sparkline for a numeric history sample. */
function sparkline(samples: number[], w = 90, h = 22): TemplateResult {
  if (samples.length < 2) return html`<span class="plc-dim">·</span>`;
  let lo = Infinity,
    hi = -Infinity;
  for (const v of samples) {
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  if (lo === hi) {
    lo -= 1;
    hi += 1;
  }
  const pts = samples
    .map((v, i) => {
      const x = (i / (samples.length - 1)) * (w - 2) + 1;
      const y = h - 2 - ((v - lo) / (hi - lo)) * (h - 4);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
  return html`<svg class="plc-spark" width=${w} height=${h}>
    <polyline points=${pts} fill="none" stroke="var(--accent, #6cf)" stroke-width="1" />
  </svg>`;
}

/** runtime status snapshot shape rtSummary decodes — structural so
    callers don't have to import the ctl RtStatus type. */
export interface RtSummaryInput {
  uptimeS: number | bigint;
  progCount: number;
  runningCount: number;
  masterStatus: number;
  plcStatus: number;
  version?: string;
}

/** Human one-liner for the runtime status — decoded states, readable
    uptime, no raw enum numbers. Shared by the Run and Target panes. */
function rtSummary(rt: RtSummaryInput): string {
  const up = Number(rt.uptimeS);
  const uptime =
    up >= 3600
      ? `${Math.floor(up / 3600)}h ${Math.floor((up % 3600) / 60)}m`
      : up >= 60
        ? `${Math.floor(up / 60)}m ${up % 60}s`
        : `${up}s`;
  const master = ['starting', 'running', 'degraded', 'stopping'][rt.masterStatus] ?? '?';
  const plc = ['open', 'running', 'faulted', 'stopped', 'safe state'][rt.plcStatus] ?? '?';
  const progs =
    rt.progCount === 0
      ? 'no programs'
      : `${rt.progCount} program${rt.progCount === 1 ? '' : 's'} (${rt.runningCount} running)`;
  return `runtime up ${uptime} · ${progs} · master ${master} · plc ${plc}${rt.version ? ` · ${rt.version}` : ''}`;
}

/** safe arithmetic evaluator for watch expressions: numbers, plc.*
    identifiers, + - * / % ( ) and unary minus. No eval(). */
function evalWatchExpr(
  expr: string,
  lookup: (name: string) => number | undefined,
): number | undefined {
  const tokens = expr.match(/(?:plc\.[A-Za-z0-9_.]+|[A-Za-z_][A-Za-z0-9_.]*|\d+\.?\d*|[-+*/%()])/g);
  if (!tokens || tokens.join('').replace(/\s+/g, '') !== expr.replace(/\s+/g, '')) return undefined;
  let pos = 0;
  const peek = () => tokens[pos];
  const eat = () => tokens[pos++];
  function parseExpr(): number | undefined {
    let v = parseTerm();
    if (v === undefined) return undefined;
    while (peek() === '+' || peek() === '-') {
      const op = eat();
      const r = parseTerm();
      if (r === undefined) return undefined;
      v = op === '+' ? v + r : v - r;
    }
    return v;
  }
  function parseTerm(): number | undefined {
    let v = parseFactor();
    if (v === undefined) return undefined;
    while (peek() === '*' || peek() === '/' || peek() === '%') {
      const op = eat();
      const r = parseFactor();
      if (r === undefined) return undefined;
      v = op === '*' ? v * r : op === '/' ? v / r : v % r;
    }
    return v;
  }
  function parseFactor(): number | undefined {
    const t = peek();
    if (t === undefined) return undefined;
    if (t === '-') {
      eat();
      const v = parseFactor();
      return v === undefined ? undefined : -v;
    }
    if (t === '+') {
      eat();
      return parseFactor();
    }
    if (t === '(') {
      eat();
      const v = parseExpr();
      if (eat() !== ')') return undefined;
      return v;
    }
    if (/^\d/.test(t)) {
      eat();
      return parseFloat(t);
    }
    if (/^[A-Za-z_]/.test(t)) {
      eat();
      /* strip a leading "plc." the lexer may have split oddly — names
         already include dots via the identifier pattern */
      const name = t.startsWith('plc.') ? t : `plc.${t}`;
      const v = lookup(name) ?? lookup(t);
      return typeof v === 'number' ? v : undefined;
    }
    return undefined;
  }
  const r = parseExpr();
  return pos === tokens.length ? r : undefined;
}

export { codecForSym, safeDecode, fmtDur, sparkline, evalWatchExpr, rtSummary };
