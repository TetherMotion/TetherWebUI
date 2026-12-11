import { afterEach, describe, expect, it } from 'vitest';
import { EcHealthData, TetherMachineStateWidget } from './machine-widgets';

const ec = (over: Partial<EcHealthData> = {}): EcHealthData => ({
  present: true,
  buses: 1,
  running: 1,
  linked: 1,
  slaves: 4,
  endpoints: 8,
  cycles: 12345,
  errors: 0,
  wkcErrors: 0,
  stalls: 0,
  lastCycleAgeMs: 3,
  ...over,
});

const pill = (w: TetherMachineStateWidget) => w.querySelector('.state-pill');

function widget(): TetherMachineStateWidget {
  const w = new TetherMachineStateWidget();
  document.body.appendChild(w);
  return w;
}

afterEach(() => {
  document.body.replaceChildren();
});

describe('TetherMachineStateWidget EC fallback', () => {
  it('shows WAITING with no snapshot and no ec signals', () => {
    const w = widget();
    w.model = undefined;
    expect(w.textContent).toContain('WAITING');
    expect(w.textContent).toContain('Waiting for typed snapshot');
  });

  it('renders LINK health from ec.* signals', () => {
    const w = widget();
    w.model = { ec: ec(), ageMs: 0 };
    expect(pill(w)?.textContent).toBe('LINK');
    expect(pill(w)?.className).toContain('healthy');
    expect(w.textContent).toContain('In-process EC pump · RT_STATUS');
    expect(w.textContent).toContain('4 scanned');
    expect(w.textContent).toContain('12,345');
    expect(w.textContent).toContain('3 ms ago');
  });

  it('marks a stopped pump STOPPED and a dead bus DOWN', () => {
    const w = widget();
    w.model = { ec: ec({ running: 0, linked: 0 }), ageMs: 0 };
    expect(pill(w)?.textContent).toBe('STOPPED');
    expect(pill(w)?.className).toContain('muted');
    w.model = { ec: ec({ linked: 0 }), ageMs: 0 };
    expect(pill(w)?.textContent).toBe('DOWN');
    expect(pill(w)?.className).toContain('fault');
  });

  it('shows PARTIAL when only some buses are linked', () => {
    const w = widget();
    w.model = { ec: ec({ buses: 2, running: 2, linked: 1 }), ageMs: 0 };
    expect(pill(w)?.textContent).toBe('PARTIAL');
    expect(pill(w)?.className).toContain('fault');
    expect(w.textContent).toContain('1/2 buses up');
  });

  it('renders UINT64_MAX exchange age as never', () => {
    const w = widget();
    w.model = { ec: ec({ lastCycleAgeMs: 1.8e19 }), ageMs: 0 };
    expect(w.textContent).toContain('never');
  });
});
