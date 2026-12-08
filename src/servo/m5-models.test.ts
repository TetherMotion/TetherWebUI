/**
 * m5-models.test.ts — pure helpers for the M5 Tests/Run sections:
 * form generation (defaultConfigFor/clampParam), override slider
 * log-mapping, and the sequences.list wire decode path.
 */

import { describe, expect, it, vi } from 'vitest';
import { clampParam, defaultConfigFor } from './sections/tests';
import { overrideToSlider, sliderToOverride } from './sections/run';
import {
  ServoState,
  ServoTestSpec,
  ServoTestParam,
  tagged,
  dynArray,
  strField,
  f64Field,
  u8ArrayField,
  u8Field,
  parseTagged,
} from './servo-state';
import type { TetherIOClient } from '../client';
import type { FunctionEntry } from '../protocol/types';

const param = (over: Partial<ServoTestParam>): ServoTestParam => ({
  key: 'k',
  label: 'K',
  unit: '',
  minValue: 0,
  maxValue: 100,
  defaultValue: 10,
  integerOnly: false,
  ...over,
});

const spec = (over: Partial<ServoTestSpec>): ServoTestSpec => ({
  kind: 'circle',
  name: 'circle',
  title: 'Circle',
  description: '',
  minAxes: 2,
  maxAxes: 2,
  coordinated: true,
  params: [],
  recommendedPlots: [],
  recommendedMetrics: [],
  ...over,
});

describe('defaultConfigFor', () => {
  it('fills params with spec defaults and requested axes', () => {
    const s = spec({
      params: [
        param({ key: 'radiusMm', defaultValue: 25 }),
        param({ key: 'revolutions', defaultValue: 5, integerOnly: true }),
      ],
    });
    const cfg = defaultConfigFor(s, [0, 1], ['X', 'Y', 'Z']);
    expect(cfg.kind).toBe('circle');
    expect(cfg.axes).toEqual([0, 1]);
    expect(cfg.params).toEqual([
      { key: 'radiusMm', value: 25 },
      { key: 'revolutions', value: 5 },
    ]);
    expect(cfg.centerMm).toEqual([0, 0, 0]);
  });
});

describe('clampParam', () => {
  it('clamps into [min,max] and rounds integerOnly', () => {
    const p = param({ minValue: 1, maxValue: 10, integerOnly: true });
    expect(clampParam(p, 99)).toBe(10);
    expect(clampParam(p, 0)).toBe(1);
    expect(clampParam(p, 4.6)).toBe(5);
  });
  it('falls back to default on NaN', () => {
    const p = param({ defaultValue: 7 });
    expect(clampParam(p, NaN)).toBe(7);
  });
});

describe('override slider mapping', () => {
  it('is logarithmic: slider midpoint ≈ geometric mean', () => {
    // log range 0.01..2.0 → geometric mean sqrt(0.02) ≈ 0.1414
    const mid = sliderToOverride(0.5);
    expect(mid).toBeCloseTo(Math.sqrt(0.01 * 2.0), 3);
  });
  it('round-trips slider→factor→slider', () => {
    for (const f of [0.01, 0.05, 0.25, 1.0, 1.7, 2.0]) {
      expect(sliderToOverride(overrideToSlider(f))).toBeCloseTo(f, 6);
    }
  });
  it('clamps out-of-range factors', () => {
    expect(sliderToOverride(-1)).toBe(0.01);
    expect(sliderToOverride(2)).toBe(2.0);
    expect(overrideToSlider(100)).toBe(1);
  });
});

describe('sequences.list decode', () => {
  const fn = (name: string, id: bigint): FunctionEntry => ({
    id,
    name,
    description: '',
    group: 'machine',
    parameters: [],
    returnPresent: true,
    metadata: {},
  });

  it('decodes SequenceV1 structs with TestConfigV1 steps', async () => {
    // Build a wire payload identical to the C++ encoder:
    // bare DynamicArray of SequenceV1 {1:name,2:desc,3:steps[]}
    // steps are TestConfigV1 {1:kind,2:axes,3:observe,4:center,5:params,6:dur,7:rate}
    const stepBytes = tagged([
      [1, strField('sinusoid')],
      [2, u8ArrayField([0])],
      [6, f64Field(10)],
      [7, f64Field(1000)],
    ]);
    const seqBytes = tagged([
      [1, strField('quick-calibration')],
      [2, strField('desc')],
      [3, dynArray([stepBytes, stepBytes])],
    ]);
    const payload = dynArray([seqBytes]);

    const callFunction = vi.fn().mockResolvedValue({
      success: true,
      error: 0,
      errorMessage: '',
      returnValue: payload,
    });
    const client = { callFunction } as unknown as TetherIOClient;
    const state = ServoState.detect(
      client,
      [fn('machine.servo.capabilities', 1n), fn('machine.servo.sequences.list', 2n)],
      [],
    );
    expect(state).toBeDefined();

    const seqs = await state!.sequencesList();
    expect(seqs).toHaveLength(1);
    expect(seqs[0]!.name).toBe('quick-calibration');
    expect(seqs[0]!.steps).toHaveLength(2);
    expect(seqs[0]!.steps[0]!.kind).toBe('sinusoid');
    expect(seqs[0]!.steps[0]!.axes).toEqual([0]);
    expect(seqs[0]!.steps[0]!.durationSec).toBe(10);
    // Sanity: the step payload parses as a tagged struct with ascending keys.
    const f = parseTagged(stepBytes);
    expect(f.has(1)).toBe(true);
  });
});
