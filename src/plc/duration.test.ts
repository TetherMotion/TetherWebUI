import { describe, expect, it } from 'vitest';
import {
  isValidTimeLiteral,
  parseDurationNs,
  parseTimeLiteralNs,
  TIME_LITERAL_HINT,
  TIME_LITERAL_HELP_LINES,
  TIME_LITERAL_TITLE,
} from './duration';

describe('duration literals', () => {
  it('parses bare and IEC-prefixed durations', () => {
    expect(parseDurationNs('3s')).toBe(3_000_000_000n);
    expect(parseTimeLiteralNs('T#3s')).toBe(3_000_000_000n);
    expect(parseTimeLiteralNs('TIME#3s')).toBe(3_000_000_000n);
    expect(parseDurationNs('500ms')).toBe(500_000_000n);
    expect(parseDurationNs('1.5s')).toBe(1_500_000_000n);
    expect(parseDurationNs('1h30m')).toBe(5_400_000_000_000n);
  });

  it('is forgiving about case, spaces, separators and unit spelling', () => {
    expect(parseDurationNs('3S')).toBe(3_000_000_000n);
    expect(parseDurationNs('500MS')).toBe(500_000_000n);
    expect(parseDurationNs('1h 30m')).toBe(5_400_000_000_000n);
    expect(parseDurationNs('1h_30m')).toBe(5_400_000_000_000n);
    expect(parseDurationNs('2 minutes')).toBe(120_000_000_000n);
    expect(parseDurationNs('3sec')).toBe(3_000_000_000n);
    expect(parseDurationNs('250µs')).toBe(250_000n);
    expect(parseDurationNs('1e2ms')).toBe(100_000_000n);
    expect(parseDurationNs('1w')).toBe(604_800_000_000_000n);
    expect(parseDurationNs('PT3S')).toBe(3_000_000_000n);
    expect(parseTimeLiteralNs('T#-3s')).toBe(-3_000_000_000n);
  });

  it('publishes expanded format documentation for pin editors', () => {
    expect(TIME_LITERAL_HELP_LINES.join('\n')).toContain('1h30m');
    expect(TIME_LITERAL_HELP_LINES.join('\n')).toContain('PT3S');
    expect(TIME_LITERAL_HELP_LINES.join('\n')).toContain('T#200ms');
    expect(TIME_LITERAL_HELP_LINES.join('\n')).toContain('nanoseconds');
    expect(TIME_LITERAL_TITLE).toContain(TIME_LITERAL_HINT);
    expect(TIME_LITERAL_TITLE.split('\n').length).toBeGreaterThan(1);
  });

  it('rejects malformed or overflowing durations', () => {
    for (const bad of ['', 'abc', '3ss', '1e20d1e20d', 'T#']) {
      expect(parseDurationNs(bad), bad).toBeUndefined();
      expect(parseTimeLiteralNs(bad), bad).toBeUndefined();
    }
    expect(TIME_LITERAL_HINT).toContain('3s');
    expect(TIME_LITERAL_HINT).toContain('500ms');
    expect(TIME_LITERAL_HINT).toContain('1h30m');
  });

  it('accepts integer nanosecond counts but not other literal classes', () => {
    for (const good of ['0', '5', '-5', '16#FF', 'DINT#5']) {
      expect(isValidTimeLiteral(good), good).toBe(true);
    }
    for (const bad of ['3.5', 'TRUE', "'3s'", 'abc', '3ss']) {
      expect(isValidTimeLiteral(bad), bad).toBe(false);
    }
  });
});
