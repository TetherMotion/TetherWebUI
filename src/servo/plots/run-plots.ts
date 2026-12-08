/**
 * Shared plot builders + metric helpers for the Servo Magician Analysis
 * and Compare sections (plan §3.7/§3.8).
 *
 * Everything here operates on *sealed* run data — decoded RunSample rows
 * from machine.servo.run.export plus the run's TestConfig — never on the
 * live trace ring (that path lives in sections/run.ts).
 */
import { VolcanoPlotCanvas } from '../../vendor/volcanoplot';
import { ServoMetricScalar, ServoRunSample, ServoTestConfig } from '../servo-state';

// ---- sampling -----------------------------------------------------------------

/**
 * Uniform-stride decimation preserving first and last points. VolcanoPlot
 * line layers are cheap but a 500k-sample run is wasteful — ~1500 points
 * is visually identical at dashboard sizes.
 */
export function decimate(
  xs: number[],
  ys: number[],
  maxPoints = 1500,
): { xs: number[]; ys: number[] } {
  if (xs.length <= maxPoints) return { xs, ys };
  const stride = (xs.length - 1) / (maxPoints - 1);
  const ox: number[] = [];
  const oy: number[] = [];
  for (let i = 0; i < maxPoints; i++) {
    const idx = Math.min(xs.length - 1, Math.round(i * stride));
    ox.push(xs[idx]!);
    oy.push(ys[idx]!);
  }
  return { xs: ox, ys: oy };
}

// ---- series extraction ---------------------------------------------------------

export type RunSampleField =
  'idealPosMm' | 'actualPosMm' | 'actualVelMmPerSec' | 'torquePercent' | 'lagMm';

/** (τ, value) pairs for one machine axis across all samples. */
export function axisSeries(
  samples: ServoRunSample[],
  axis: number,
  field: RunSampleField,
): { t: number[]; v: number[] } {
  const t: number[] = [];
  const v: number[] = [];
  for (const s of samples) {
    const val = s[field][axis];
    if (val === undefined || !Number.isFinite(val)) continue;
    t.push(s.tauSec);
    v.push(val);
  }
  return { t, v };
}

// ---- tracking-error decomposition (mirrors LiveTune::decomposeTrackingError) ---

export interface TrackingDeviation {
  tauSec: number;
  lagMm: number;
  contourMm: number;
}

/**
 * Per-sample lag (along-track) / contour (cross-track) decomposition for a
 * run's participant axes. Mirrors src/livetune/RunMetrics.cpp — central-
 * difference tangent on the ideal path, error projected onto it.
 */
export function trackingDeviation(samples: ServoRunSample[], axes: number[]): TrackingDeviation[] {
  const use = axes.filter((a) => a >= 0 && a < 3).slice(0, 3);
  if (!use.length || samples.length < 2) return [];
  const pos = (s: ServoRunSample, which: 'idealPosMm' | 'actualPosMm') => {
    const p = [0, 0, 0];
    for (let i = 0; i < use.length; i++) p[i] = s[which][use[i]!] ?? 0;
    return p;
  };
  const out: TrackingDeviation[] = [];
  const n = samples.length;
  for (let i = 0; i < n; i++) {
    const i0 = i === 0 ? 0 : i - 1;
    const i1 = i + 1 >= n ? n - 1 : i + 1;
    const t = [0, 0, 0];
    const ip = pos(samples[i]!, 'idealPosMm');
    const im1 = pos(samples[i0]!, 'idealPosMm');
    const ip1 = pos(samples[i1]!, 'idealPosMm');
    for (let a = 0; a < use.length; a++) t[a] = ip1[a]! - im1[a]!;
    const tn = Math.hypot(t[0]!, t[1]!, t[2]!);
    const ap = pos(samples[i]!, 'actualPosMm');
    const e = [ap[0]! - ip[0]!, ap[1]! - ip[1]!, ap[2]! - ip[2]!];
    const en = Math.hypot(e[0]!, e[1]!, e[2]!);
    if (tn < 1e-12) {
      out.push({ tauSec: samples[i]!.tauSec, lagMm: 0, contourMm: en });
      continue;
    }
    const lag = (e[0]! * t[0]! + e[1]! * t[1]! + e[2]! * t[2]!) / tn;
    let c2 = 0;
    for (let a = 0; a < use.length; a++) {
      const c = e[a]! - (lag * t[a]!) / tn;
      c2 += c * c;
    }
    out.push({ tauSec: samples[i]!.tauSec, lagMm: lag, contourMm: Math.sqrt(c2) });
  }
  return out;
}

// ---- scene builders ---------------------------------------------------------------

export interface RunPlotData {
  runId: number;
  /** Legend/tooltip label, e.g. "run 3 · circle". */
  label: string;
  color: string;
  samples: ServoRunSample[];
  cfg?: ServoTestConfig;
}

/** Distinct per-run palette (index 0 reserved-ish for ideal gray). */
export const RUN_COLORS = ['#ff8844', '#44dd88', '#8888ff', '#ff5566', '#ffcc44', '#66ddff'];

/** XY position series for a run's first two participant axes. */
export function pathXY(
  samples: ServoRunSample[],
  cfg: ServoTestConfig | undefined,
  which: 'idealPosMm' | 'actualPosMm',
): { xs: number[]; ys: number[] } {
  const ax = cfg?.axes ?? [0, 1];
  const a0 = ax[0] ?? 0;
  const a1 = ax[1] ?? 1;
  const xs: number[] = [];
  const ys: number[] = [];
  for (const s of samples) {
    const x = s[which][a0];
    const y = s[which][a1];
    if (x === undefined || y === undefined || !Number.isFinite(x) || !Number.isFinite(y)) continue;
    xs.push(x);
    ys.push(y);
  }
  return { xs, ys };
}

/**
 * X/Y path overlay: ideal path (muted) + actual path per run. For compare
 * mode pass `showIdeal=false` to drop the ideal traces.
 */
export function buildXYOverlay(
  plot: VolcanoPlotCanvas,
  runs: RunPlotData[],
  opts: { showIdeal?: boolean } = {},
): void {
  const showIdeal = opts.showIdeal ?? true;
  for (const run of runs) {
    if (showIdeal) {
      const ideal = pathXY(run.samples, run.cfg, 'idealPosMm');
      if (ideal.xs.length > 1) {
        const d = decimate(ideal.xs, ideal.ys);
        plot.line(d.xs, d.ys, '#5a5f7a');
      }
    }
    const actual = pathXY(run.samples, run.cfg, 'actualPosMm');
    if (actual.xs.length > 1) {
      const d = decimate(actual.xs, actual.ys);
      plot.line(d.xs, d.ys, run.color);
    }
  }
  plot.xlabel('X (mm)');
  plot.ylabel('Y (mm)');
  plot.legend('best');
}

export type TrackingMode = 'position' | 'lag' | 'contour';

/**
 * Per-axis tracking subplots. `position`: ideal+actual vs τ per axis.
 * `lag`: signed lagMm per axis. `contour`: cross-track error per axis
 * (only meaningful for ≥2 participant axes — falls back to lag
 * magnitude). Each run gets its own color; multiple runs overlay.
 */
export function buildTrackingSubplots(
  plot: VolcanoPlotCanvas,
  runs: RunPlotData[],
  mode: TrackingMode,
  axes: number[],
  names: string[],
): void {
  const use = axes.filter((a) => a >= 0 && a < 3);
  const n = Math.max(1, Math.min(3, use.length || 1));
  for (let i = 0; i < n; i++) {
    plot.subplot(n, 1, i);
    const ax = use[i] ?? i;
    if (mode === 'position') {
      for (const run of runs) {
        const ideal = axisSeries(run.samples, ax, 'idealPosMm');
        const actual = axisSeries(run.samples, ax, 'actualPosMm');
        const di = decimate(ideal.t, ideal.v);
        const da = decimate(actual.t, actual.v);
        plot.line(di.xs, di.ys, '#5a5f7a');
        plot.line(da.xs, da.ys, run.color);
      }
      plot.ylabel(`${names[ax] ?? `A${ax}`} pos (mm)`);
    } else if (mode === 'lag') {
      for (const run of runs) {
        const s = axisSeries(run.samples, ax, 'lagMm');
        const d = decimate(s.t, s.v);
        plot.line(d.xs, d.ys, run.color);
      }
      plot.ylabel(`${names[ax] ?? `A${ax}`} lag (mm)`);
    } else {
      // contour: needs ≥2 axes — project onto the test plane.
      const plane = use.slice(0, 2);
      for (const run of runs) {
        const dev = trackingDeviation(run.samples, plane);
        const t = dev.map((d) => d.tauSec);
        const c = dev.map((d) => d.contourMm);
        const d = decimate(t, c);
        plot.line(d.xs, d.ys, run.color);
      }
      plot.ylabel('contour err (mm)');
    }
    plot.xlabel('τ (s)');
  }
  plot.legend('best');
}

/** Error FFT: magnitude spectrum of one axis' lag (or position) series. */
export function buildErrorSpectrum(
  plot: VolcanoPlotCanvas,
  run: RunPlotData,
  axis: number,
  field: 'lagMm' | 'actualPosMm' = 'lagMm',
): void {
  const s = axisSeries(run.samples, axis, field);
  if (s.v.length > 8) {
    // Estimate sample rate from median Δτ.
    let dt = 0;
    let cnt = 0;
    for (let i = 1; i < s.t.length && cnt < 50; i++) {
      const d = s.t[i]! - s.t[i - 1]!;
      if (d > 1e-6) {
        dt += d;
        cnt++;
      }
    }
    const fs = cnt ? cnt / dt : 100;
    // spectrum() wants the raw signal; mean-remove for a useful magnitude.
    const mean = s.v.reduce((a, b) => a + b, 0) / s.v.length;
    const sig = s.v.map((v) => v - mean);
    plot.spectrum(sig, fs);
  } else {
    plot.text(0.5, 0.5, 'not enough samples for a spectrum', 'figure');
  }
  plot.xlabel('freq');
  plot.ylabel('magnitude');
}

// ---- metric helpers -----------------------------------------------------------------

const UNIT_SUFFIX: [RegExp, string][] = [
  [/RmsMm$|MaxMm$|P95Mm$|MeanMm$|lagMm$|contourMm$|\.Mm$|Mm$/, ' mm'],
  [/MmPerSec|VelMm/, ' mm/s'],
  [/Pct$|Percent/, ' %'],
  [/Sec$|Seconds/, ' s'],
  [/Deg$/, ' °'],
  [/Hz$/, ' Hz'],
  [/Count$|Samples$/, ''],
];

/** Best-effort unit label for a metric key ("axis0.lagRmsMm" → "mm"). */
export function metricUnit(key: string): string {
  for (const [re, unit] of UNIT_SUFFIX) if (re.test(key)) return unit;
  return '';
}

/** Human label for a metric key: "axis0.lagRmsMm" → "axis0 · lag rms". */
export function metricLabel(key: string): string {
  const dot = key.lastIndexOf('.');
  const group = dot > 0 ? key.slice(0, dot) : '';
  let name = dot > 0 ? key.slice(dot + 1) : key;
  // Split camelCase and known suffixes into words.
  name = name
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/(Rms|Max|P95|P99|Mean|Total|Final)(?=[A-Z]|$)/g, ' $1')
    .toLowerCase()
    .trim();
  return group ? `${group} · ${name}` : name;
}

/** Format a metric value with its inferred unit. */
export function formatMetric(key: string, value: number): string {
  if (!Number.isFinite(value)) return '—';
  const unit = metricUnit(key);
  const abs = Math.abs(value);
  const digits = abs !== 0 && (abs >= 1000 || abs < 0.01) ? 2 : abs < 10 ? 3 : 2;
  return `${value.toFixed(digits)}${unit}`;
}

/** Group flat metric scalars by their first dotted prefix. */
export function groupMetrics(
  scalars: ServoMetricScalar[],
): { group: string; items: ServoMetricScalar[] }[] {
  const map = new Map<string, ServoMetricScalar[]>();
  for (const m of scalars) {
    const dot = m.key.indexOf('.');
    const g = dot > 0 ? m.key.slice(0, dot) : 'run';
    const list = map.get(g) ?? [];
    list.push(m);
    map.set(g, list);
  }
  const order = ['run', 'axis0', 'axis1', 'axis2', 'lag', 'contour', 'circle', 'stall'];
  return [...map.entries()]
    .sort(([a], [b]) => {
      const ia = order.indexOf(a);
      const ib = order.indexOf(b);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
    })
    .map(([group, items]) => ({
      group,
      items: items.sort((x, y) => x.key.localeCompare(y.key)),
    }));
}

/** Metrics where a *smaller* value is better (for delta coloring). */
const LOWER_BETTER =
  /error|lag|rms|p95|p99|max|overshoot|settling|delay|friction|circularity|deviation/i;

export type DeltaDirection = 'lower' | 'higher' | 'neutral';

/** Whether smaller or larger is "better" for a metric key. */
export function metricDirection(key: string): DeltaDirection {
  if (/score|margin|bandwidth|r2|quality/i.test(key)) return 'higher';
  if (LOWER_BETTER.test(key)) return 'lower';
  return 'neutral';
}

/** Signed delta b−a with improvement classification vs baseline a. */
export function metricDelta(
  key: string,
  baseline: number,
  value: number,
): { delta: number; better: boolean | null } {
  if (!Number.isFinite(baseline) || !Number.isFinite(value)) return { delta: NaN, better: null };
  const delta = value - baseline;
  const dir = metricDirection(key);
  if (dir === 'neutral' || delta === 0) return { delta, better: null };
  return { delta, better: dir === 'lower' ? delta < 0 : delta > 0 };
}
