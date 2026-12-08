import { beforeEach, describe, expect, it } from 'vitest';
import { SECTIONS } from './config';
import { cleanHaBroker, loadHaInstances, saveHaInstances } from './ha-state';
import { evalWatchExpr, fmtDur, rtSummary } from './utils';

describe('ide shared contracts', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('keeps section ids unique inside every activity', () => {
    for (const panes of Object.values(SECTIONS)) {
      expect(new Set(panes.map((p) => p.id)).size).toBe(panes.length);
    }
    expect(SECTIONS.configure.map((p) => p.id)).toContain('homeassistant');
  });

  it('evaluates watch arithmetic without eval-like identifiers', () => {
    const lookup = (name: string) => (name === 'plc.a' ? 3 : undefined);
    expect(evalWatchExpr('plc.a * 2 + 4', lookup)).toBe(10);
    expect(evalWatchExpr('-(plc.a + 1) / 2', lookup)).toBe(-2);
    expect(evalWatchExpr('process.exit(1)', lookup)).toBeUndefined();
  });

  it('formats compact durations', () => {
    expect(fmtDur(42n)).toBe('42 ns');
    expect(fmtDur(1500n)).toBe('1.5 µs');
    expect(fmtDur(2_500_000n)).toBe('2.50 ms');
  });

  it('summarizes runtime status without raw enum numbers', () => {
    expect(
      rtSummary({
        uptimeS: 3725,
        progCount: 2,
        runningCount: 1,
        masterStatus: 1,
        plcStatus: 1,
        version: '0.4.2',
      }),
    ).toBe('runtime up 1h 2m · 2 programs (1 running) · master running · plc running · 0.4.2');
    expect(
      rtSummary({ uptimeS: 0n, progCount: 0, runningCount: 0, masterStatus: 0, plcStatus: 3 }),
    ).toBe('runtime up 0s · no programs · master starting · plc stopped');
    expect(
      rtSummary({ uptimeS: 90, progCount: 1, runningCount: 0, masterStatus: 9, plcStatus: 9 }),
    ).toContain('master ? · plc ?');
  });

  it('normalizes broker URLs and strips REST tokens from persisted broker state', () => {
    const broker = cleanHaBroker({
      host: 'ha.example',
      port: 8883,
      transport: 2,
      useTls: true,
      haToken: 'secret',
    });
    expect(broker.url).toBe('mqtts://ha.example:8883');
    expect(broker.haToken).toBe('');
  });

  it('migrates legacy HA preferences and never persists instance tokens', () => {
    localStorage.setItem('plc.ha.bus', '1');
    localStorage.setItem('plc.ha.url', 'http://ha.example:8123');
    const migrated = loadHaInstances();
    expect(migrated).toHaveLength(1);
    expect(migrated[0]).toMatchObject({ id: 'default', url: 'http://ha.example:8123' });

    const broker = { ...cleanHaBroker(), haToken: 'secret' };
    saveHaInstances([{ id: 'x', name: 'X', url: 'http://x', broker }]);
    const saved = JSON.parse(localStorage.getItem('plc.ha.instances')!);
    expect(saved[0].broker.haToken).toBe('');
  });
});
