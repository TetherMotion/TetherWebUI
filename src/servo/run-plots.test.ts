import { describe, expect, it } from 'vitest';
import {
  axisSeries,
  decimate,
  formatMetric,
  groupMetrics,
  metricDelta,
  metricDirection,
  metricLabel,
  metricUnit,
  pathXY,
  trackingDeviation,
} from './plots/run-plots';
import { ServoRunSample, ServoTestConfig } from './servo-state';

function sample(tau: number, ideal: number[], actual: number[]): ServoRunSample {
  return {
    timestampUs: tau * 1e6,
    tauSec: tau,
    idealPosMm: ideal,
    actualPosMm: actual,
    actualVelMmPerSec: [0, 0, 0],
    torquePercent: [0, 0, 0],
    lagMm: ideal.map((v, i) => (actual[i] ?? 0) - v),
    stallMask: 0,
    freezeMask: 0,
  };
}

describe('decimate', () => {
  it('returns input untouched under the cap', () => {
    const xs = [1, 2, 3];
    const ys = [4, 5, 6];
    const d = decimate(xs, ys);
    expect(d.xs).toEqual(xs);
    expect(d.ys).toEqual(ys);
  });

  it('preserves endpoints and caps length', () => {
    const n = 10_000;
    const xs = Array.from({ length: n }, (_, i) => i);
    const ys = xs.slice();
    const d = decimate(xs, ys, 100);
    expect(d.xs.length).toBe(100);
    expect(d.xs[0]).toBe(0);
    expect(d.xs[99]).toBe(n - 1);
    expect(d.ys[50]).toBe(d.xs[50]);
  });
});

describe('axisSeries / pathXY', () => {
  const cfg: ServoTestConfig = { kind: 'step', axes: [0, 1] };
  const samples = [
    sample(0, [0, 0, 0], [0.1, 0, 0]),
    sample(0.1, [10, 5, 0], [9.9, 5.1, 0]),
    sample(0.2, [10, 5, 0], [10.2, 4.8, 0]),
  ];

  it('extracts per-axis series', () => {
    const s = axisSeries(samples, 0, 'actualPosMm');
    expect(s.t).toEqual([0, 0.1, 0.2]);
    expect(s.v).toEqual([0.1, 9.9, 10.2]);
  });

  it('builds XY path from first two participant axes', () => {
    const p = pathXY(samples, cfg, 'idealPosMm');
    expect(p.xs).toEqual([0, 10, 10]);
    expect(p.ys).toEqual([0, 5, 5]);
  });
});

describe('trackingDeviation', () => {
  it('decomposes lag along a straight-line path', () => {
    // Ideal moves along +X; actual lags behind by 0.5mm at every sample.
    const samples = [0, 1, 2, 3].map((i) =>
      sample(i * 0.1, [i * 10, 0, 0], [i * 10 - 0.5, 0.2, 0]),
    );
    const dev = trackingDeviation(samples, [0, 1]);
    expect(dev.length).toBe(4);
    // Interior points: error ≈ (-0.5, +0.2); tangent ≈ +X → lag ≈ -0.5,
    // contour ≈ 0.2.
    const mid = dev[1]!;
    expect(mid.lagMm).toBeCloseTo(-0.5, 1);
    expect(mid.contourMm).toBeCloseTo(0.2, 1);
  });

  it('reports pure contour when ideal is stationary', () => {
    const samples = [sample(0, [5, 5, 0], [5, 6, 0]), sample(0.1, [5, 5, 0], [5, 6.5, 0])];
    const dev = trackingDeviation(samples, [0, 1]);
    expect(dev[0]!.lagMm).toBe(0);
    expect(dev[0]!.contourMm).toBeCloseTo(1, 5);
  });

  it('returns empty for too few samples', () => {
    expect(trackingDeviation([sample(0, [0], [0])], [0])).toEqual([]);
  });
});

describe('metric helpers', () => {
  it('infers units', () => {
    expect(metricUnit('axis0.lagRmsMm')).toBe(' mm');
    expect(metricUnit('axis1.torqueRmsPct')).toBe(' %');
    expect(metricUnit('run.durationSec')).toBe(' s');
    expect(metricUnit('circle.radialRmsMm')).toBe(' mm');
  });

  it('formats values with units', () => {
    expect(formatMetric('axis0.lagRmsMm', 1.23456)).toBe('1.235 mm');
    expect(formatMetric('axis0.lagRmsMm', NaN)).toBe('—');
    expect(formatMetric('run.samples', 1234)).toBe('1234.00');
  });

  it('labels keys readably', () => {
    expect(metricLabel('axis0.lagRmsMm')).toBe('axis0 · lag rms mm');
    expect(metricLabel('run.durationSec')).toBe('run · duration sec');
    expect(metricLabel('circle.circularityMm')).toBe('circle · circularity mm');
  });

  it('groups scalars by prefix', () => {
    const groups = groupMetrics([
      { key: 'run.samples', value: 10 },
      { key: 'axis0.lagRmsMm', value: 1 },
      { key: 'axis1.lagRmsMm', value: 2 },
      { key: 'circle.radiusMm', value: 8 },
    ]);
    const names = groups.map((g) => g.group);
    expect(names).toEqual(['run', 'axis0', 'axis1', 'circle']);
    expect(groups[1]!.items[0]!.key).toBe('axis0.lagRmsMm');
  });

  it('classifies delta direction', () => {
    expect(metricDirection('axis0.lagRmsMm')).toBe('lower');
    expect(metricDirection('run.score')).toBe('higher');
    expect(metricDirection('run.samples')).toBe('neutral');
    expect(metricDelta('axis0.lagRmsMm', 2, 1).better).toBe(true);
    expect(metricDelta('axis0.lagRmsMm', 1, 2).better).toBe(false);
    expect(metricDelta('axis0.lagRmsMm', NaN, 2).better).toBeNull();
  });
});
