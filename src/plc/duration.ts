/**
 * TIME/duration literal helpers for pin-parameter editors.
 *
 * This mirrors `fbd-lower::ty::parse_duration`: the IEC `T#…`/`TIME#…`
 * prefix is optional in graphical pin fields, units are case-insensitive,
 * components may be concatenated or whitespace/underscore-separated, and
 * common long unit spellings are accepted.
 */
export const TIME_LITERAL_HINT =
  'TIME accepts 3s, 500ms, 1h30m, PT3S or T#3s (units ns/us/ms/s/m/h/d/w)';
export const TIME_LITERAL_FORMAT_DOC =
  'Duration syntax: 3s, 500ms, 1.5s, 1h30m, PT3S or T#3s (units ns/us/ms/s/m/h/d/w).';
export const TIME_LITERAL_EXAMPLES = [
  '3s',
  '500ms',
  '1.5s',
  '1h30m',
  'PT3S',
  'T#200ms',
] as const;
export const TIME_LITERAL_HELP_LINES = [
  `Examples: ${TIME_LITERAL_EXAMPLES.join(' · ')}`,
  'Units: ns, us/µs, ms, s, m, h, d, w — long forms like minutes, hours, days, and weeks also work.',
  'Case-insensitive; spaces and underscores are ignored.',
  'A bare integer is interpreted as nanoseconds; canonical IEC forms are T#3s or TIME#3s.',
] as const;
export const TIME_LITERAL_TITLE = [TIME_LITERAL_HINT, '', ...TIME_LITERAL_HELP_LINES].join('\n');

const UNIT_NS: Record<string, number> = {
  ns: 1,
  nsec: 1,
  nanosecond: 1,
  nanoseconds: 1,
  us: 1_000,
  µs: 1_000,
  μs: 1_000,
  usec: 1_000,
  microsecond: 1_000,
  microseconds: 1_000,
  ms: 1_000_000,
  msec: 1_000_000,
  millisecond: 1_000_000,
  milliseconds: 1_000_000,
  s: 1_000_000_000,
  sec: 1_000_000_000,
  secs: 1_000_000_000,
  second: 1_000_000_000,
  seconds: 1_000_000_000,
  m: 60_000_000_000,
  min: 60_000_000_000,
  mins: 60_000_000_000,
  minute: 60_000_000_000,
  minutes: 60_000_000_000,
  h: 3_600_000_000_000,
  hr: 3_600_000_000_000,
  hrs: 3_600_000_000_000,
  hour: 3_600_000_000_000,
  hours: 3_600_000_000_000,
  d: 86_400_000_000_000,
  day: 86_400_000_000_000,
  days: 86_400_000_000_000,
  w: 604_800_000_000_000,
  week: 604_800_000_000_000,
  weeks: 604_800_000_000_000,
};

/* f64/i64 boundary is deliberately approximate here: the compiler does
   the authoritative range check; normal PLC durations are far below it. */
const I64_MAX_AS_F64 = 9.223372036854776e18;

/** Parse a bare duration (`3s`, `1h30m`, `PT3S`) to nanoseconds. */
export function parseDurationNs(text: string): bigint | undefined {
  let rest = text
    .trim()
    .replace(/[\s_]+/g, '')
    .toLowerCase();
  if (!rest) return undefined;
  if (rest.length > 2 && rest.startsWith('pt') && /\d/.test(rest[2]!)) rest = rest.slice(2);
  if (!rest) return undefined;
  let negative = false;
  if (rest.startsWith('-') || rest.startsWith('+')) {
    negative = rest.startsWith('-');
    rest = rest.slice(1);
  }
  let total = 0;
  let parts = 0;
  while (rest) {
    const num = /^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?/.exec(rest);
    if (!num) return undefined;
    rest = rest.slice(num[0].length);
    const unit = /^[a-zµμ]+/.exec(rest);
    if (!unit) return undefined;
    const factor = UNIT_NS[unit[0]];
    if (factor === undefined) return undefined;
    total += Number(num[0]) * factor;
    parts += 1;
    rest = rest.slice(unit[0].length);
  }
  if (!parts || !Number.isFinite(total) || total > I64_MAX_AS_F64) return undefined;
  const ns = BigInt(Math.trunc(total));
  return negative ? -ns : ns;
}

/** Parse an IEC TIME literal or the bare shorthand accepted in pin fields. */
export function parseTimeLiteralNs(text: string): bigint | undefined {
  const s = text.trim();
  if (!s) return undefined;
  let sign = 1n;
  let body = s;
  if (body.startsWith('-') || body.startsWith('+')) {
    sign = body.startsWith('-') ? -1n : 1n;
    body = body.slice(1).trim();
  }
  const hash = body.indexOf('#');
  if (hash > 0) {
    const pre = body.slice(0, hash).toUpperCase();
    if (pre !== 'T' && pre !== 'TIME') return undefined;
    const inner = parseDurationNs(body.slice(hash + 1));
    return inner === undefined ? undefined : sign * inner;
  }
  return parseDurationNs(s);
}

/** Decimal/based/typed integer literal — valid as a TIME nanosecond count. */
function isIntegerLiteral(text: string): boolean {
  let s = text.trim();
  if (!s) return false;
  if (s.startsWith('-') || s.startsWith('+')) s = s.slice(1).trim();
  const hash = s.indexOf('#');
  if (hash > 0) {
    const pre = s.slice(0, hash).toUpperCase();
    const payload = s.slice(hash + 1).replace(/_/g, '');
    if (pre === '2' || pre === '8' || pre === '16') {
      const digit = pre === '2' ? /[01]/ : pre === '8' ? /[0-7]/ : /[0-9a-fA-F]/;
      return !!payload && [...payload].every((c) => digit.test(c));
    }
    return isIntegerLiteral(payload);
  }
  const digits = s.replace(/_/g, '');
  if (!/^\d+$/.test(digits)) return false;
  try {
    return BigInt(digits) <= 9_223_372_036_854_775_807n;
  } catch {
    return false;
  }
}

/** True when `text` is a valid value for a TIME pin parameter. */
export function isValidTimeLiteral(text: string): boolean {
  return parseTimeLiteralNs(text) !== undefined || isIntegerLiteral(text);
}
