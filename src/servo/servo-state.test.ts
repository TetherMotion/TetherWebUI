/**
 * servo-state.test.ts — TaggedWire codec + request encoders + RunSample
 * row decode + scaling math (Servo Magician M4).
 *
 * The codec must stay byte-compatible with tether::io::detail::TaggedWire
 * (Tether repo, include/tether/io/detail/TaggedWire.hpp) — these tests pin
 * the layout the C++ service emits and consumes.
 */

import { describe, expect, it } from 'vitest';
import {
  WireVec,
  WireReader,
  tagged,
  parseTagged,
  dynArray,
  parseArray,
  f64Field,
  u64Field,
  u32Field,
  u8Field,
  i32Field,
  boolField,
  strField,
  bytesField,
  u8ArrayField,
  u64ArrayField,
  f64ArrayField,
  strArrayField,
  encodeTestConfig,
  encodeAxesConfigureRequest,
  encodeCompareRequest,
  encodeHeatmapRequest,
  decodeHeatmapGrid,
  decodeRunSamples,
  RUN_SAMPLE_BYTES,
  ServoState,
} from './servo-state';
import { countsPerMm, mmToCounts, countsToMm } from './sections/setup';
import type { FunctionEntry, CatalogEntry } from '../protocol/types';
import type { TetherIOClient } from '../client';

const readF64 = (b: Uint8Array) => new WireReader(b).f64();
const readU8 = (b: Uint8Array) => new WireReader(b).u8();
const readI32 = (b: Uint8Array) => new WireReader(b).i32();
const readU64 = (b: Uint8Array) => new WireReader(b).u64();
const readStr = (b: Uint8Array) => new WireReader(b).cstr();
const readBool = (b: Uint8Array) => new WireReader(b).bool();

describe('WireVec / WireReader primitives', () => {
  it('round-trips fixed-width scalars little-endian', () => {
    const buf = new WireVec()
      .u8(0xab)
      .u16(0xbeef)
      .u32(0xdeadbeef)
      .u64(0x0123456789abcdefn)
      .i32(-42)
      .f64(3.25)
      .bool(true)
      .finish();
    const r = new WireReader(buf);
    expect(r.u8()).toBe(0xab);
    expect(r.u16()).toBe(0xbeef);
    expect(r.u32()).toBe(0xdeadbeef);
    expect(r.u64()).toBe(0x0123456789abcdefn);
    expect(r.i32()).toBe(-42);
    expect(r.f64()).toBe(3.25);
    expect(r.bool()).toBe(true);
    r.assertEnd();
  });

  it('varint encodes multi-byte values and rejects negatives', () => {
    const buf = new WireVec().varint(300).varint(0x80).finish();
    const r = new WireReader(buf);
    expect(r.varint()).toBe(300n);
    expect(r.varint()).toBe(128n);
    expect(() => new WireVec().varint(-1)).toThrow();
  });

  it('cstr round-trips UTF-8 and enforces NUL termination', () => {
    const buf = new WireVec().cstr('héllo').finish();
    expect(new WireReader(buf).cstr()).toBe('héllo');
    expect(() => new WireReader(new TextEncoder().encode('nope')).cstr()).toThrow();
  });

  it('bytes() reads varint-length-prefixed blobs', () => {
    const inner = new Uint8Array([1, 2, 3, 4]);
    const buf = new WireVec().varint(inner.length).raw(inner).finish();
    expect([...new WireReader(buf).bytes()]).toEqual([1, 2, 3, 4]);
  });
});

describe('tagged struct codec', () => {
  it('round-trips fields in ascending-key order', () => {
    const wire = tagged([
      [1, u8Field(7)],
      [2, f64Field(1.5)],
      [5, strField('abc')],
    ]);
    const fields = parseTagged(wire);
    expect(readU8(fields.get(1)!)).toBe(7);
    expect(readF64(fields.get(2)!)).toBe(1.5);
    expect(readStr(fields.get(5)!)).toBe('abc');
    expect(fields.has(3)).toBe(false);
  });

  it('rejects non-ascending keys (mirrors C++ parseTagged)', () => {
    const bad = tagged([
      [3, u8Field(1)],
      [2, u8Field(2)],
    ]);
    // Encoder emits in given order — the wire itself is malformed per spec.
    expect(() => parseTagged(bad)).toThrow();
  });

  it('rejects truncated and oversized field counts', () => {
    expect(() => parseTagged(new Uint8Array([]))).toThrow();
    const huge = new WireVec().varint(2000).finish();
    expect(() => parseTagged(huge)).toThrow();
  });
});

describe('dynamic array codec', () => {
  it('round-trips elements', () => {
    const wire = dynArray([u8Field(1), u8Field(2), u8Field(3)]);
    const elems = parseArray(wire);
    expect(elems.map(readU8)).toEqual([1, 2, 3]);
  });

  it('round-trips nested tagged elements (TestConfig params)', () => {
    const p = tagged([
      [1, strField('amplitudeMm')],
      [2, f64Field(12.5)],
    ]);
    const wire = dynArray([
      p,
      tagged([
        [1, strField('cycles')],
        [2, f64Field(3)],
      ]),
    ]);
    const [a, b] = parseArray(wire).map(parseTagged);
    expect(readStr(a!.get(1)!)).toBe('amplitudeMm');
    expect(readF64(a!.get(2)!)).toBe(12.5);
    expect(readStr(b!.get(1)!)).toBe('cycles');
    expect(readF64(b!.get(2)!)).toBe(3);
  });
});

describe('scalar array fields', () => {
  it('u8ArrayField / f64ArrayField / strArrayField / u64ArrayField', () => {
    expect(parseArray(u8ArrayField([0, 1, 255])).map(readU8)).toEqual([0, 1, 255]);
    expect(parseArray(f64ArrayField([0.5, -2])).map(readF64)).toEqual([0.5, -2]);
    expect(parseArray(strArrayField(['x', 'yz'])).map(readStr)).toEqual(['x', 'yz']);
    expect(parseArray(u64ArrayField([1n, 2n])).map((b) => readU64(b))).toEqual([1n, 2n]);
  });
});

describe('request encoders', () => {
  it('encodeTestConfig emits kind/axes/params/center fields', () => {
    const wire = encodeTestConfig({
      kind: 'step',
      axes: [0, 1],
      observeAxes: [0],
      centerMm: [1, 2, 3],
      params: [{ key: 'amplitudeMm', value: 5 }],
      durationSec: 2,
      sampleRateHz: 500,
    });
    const f = parseTagged(wire);
    expect(readStr(f.get(1)!)).toBe('step');
    expect(parseArray(f.get(2)!).map(readU8)).toEqual([0, 1]);
    expect(parseArray(f.get(3)!).map(readU8)).toEqual([0]);
    expect(parseArray(f.get(4)!).map(readF64)).toEqual([1, 2, 3]);
    const params = parseArray(f.get(5)!).map(parseTagged);
    expect(readStr(params[0]!.get(1)!)).toBe('amplitudeMm');
    expect(readF64(params[0]!.get(2)!)).toBe(5);
    expect(readF64(f.get(6)!)).toBe(2);
    expect(readF64(f.get(7)!)).toBe(500);
  });

  it('encodeTestConfig omits optional fields when unset', () => {
    const f = parseTagged(encodeTestConfig({ kind: 'circle', axes: [0] }));
    expect([...f.keys()].sort()).toEqual([1, 2]);
  });

  it('encodeAxesConfigureRequest emits scaling without derived countsPerMm', () => {
    const scaling = {
      mmPerRevolution: 10,
      countsPerRevolution: 2000,
      gearRatio: 3,
      direction: -1 as const,
    };
    const f = parseTagged(
      encodeAxesConfigureRequest(2, scaling, {
        minPositionMm: -50,
        maxPositionMm: 50,
        maxVelocityMmPerSec: 100,
        maxAccelerationMmPerSec2: 500,
        maxTorquePercent: 80,
        followingErrorAbortMm: 2,
        stallTorqueFraction: 0.9,
        stallVelocityEpsMmPerSec: 0.5,
        stallPauseAfterMs: 250,
        stallAbortAfterMs: 2000,
      }),
    );
    expect(readU8(f.get(1)!)).toBe(2);
    const s = parseTagged(f.get(2)!);
    expect([...s.keys()].sort()).toEqual([1, 2, 3, 4]); // no field 5
    expect(readF64(s.get(1)!)).toBe(10);
    expect(readI32(s.get(4)!)).toBe(-1);
    const l = parseTagged(f.get(3)!);
    expect([...l.keys()].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(readF64(l.get(6)!)).toBe(2);
    expect(readF64(l.get(10)!)).toBe(2000);
  });

  it('encodeAxesConfigureRequest limits-only is valid', () => {
    const f = parseTagged(
      encodeAxesConfigureRequest(0, undefined, {
        minPositionMm: 0,
        maxPositionMm: 10,
        maxVelocityMmPerSec: 1,
        maxAccelerationMmPerSec2: 1,
        maxTorquePercent: 1,
        followingErrorAbortMm: 1,
        stallTorqueFraction: 1,
        stallVelocityEpsMmPerSec: 1,
        stallPauseAfterMs: 1,
        stallAbortAfterMs: 1,
      }),
    );
    expect(f.has(2)).toBe(false);
    expect(f.has(3)).toBe(true);
  });

  it('encodeCompareRequest wraps run ids in field 1', () => {
    const f = parseTagged(encodeCompareRequest([4, 7]));
    expect(parseArray(f.get(1)!).map((b) => readU64(b))).toEqual([4n, 7n]);
  });

  it('encodeHeatmapRequest emits plane/metric/resolution fields', () => {
    const f = parseTagged(
      encodeHeatmapRequest({ runIds: [3], plane: 1, metric: 2, resolutionMm: 2.5 }),
    );
    expect(parseArray(f.get(1)!).map((b) => readU64(b))).toEqual([3n]);
    expect(readU64(f.get(2)!)).toBe(1n);
    expect(readU64(f.get(3)!)).toBe(2n);
    expect(readF64(f.get(4)!)).toBe(2.5);
    expect(f.has(5)).toBe(false);
    const withMax = parseTagged(encodeHeatmapRequest({ maxSamples: 1000 }));
    expect(readU64(withMax.get(5)!)).toBe(1000n);
    // Defaults: empty run list + zeroed scalars, field 5 omitted.
    const d = parseTagged(encodeHeatmapRequest({}));
    expect(d.get(1)).toHaveLength(1); // empty dyn array header
    expect(readU64(d.get(2)!)).toBe(0n);
  });

  it('decodeHeatmapGrid round-trips the HeatmapGridV1 layout', () => {
    const values = [1.5, NaN, 2.5, 3.5];
    const wire = tagged([
      [1, u64Field(0)],
      [2, u64Field(1)],
      [3, u64Field(2)],
      [4, u64Field(2)],
      [5, f64Field(-10)],
      [6, f64Field(10)],
      [7, f64Field(-5)],
      [8, f64Field(5)],
      [9, f64ArrayField(values)],
      [10, u64Field(40)],
      [11, u64Field(3)],
      [12, u64Field(2)],
    ]);
    const g = decodeHeatmapGrid(wire);
    expect(g).toMatchObject({
      plane: 0,
      metric: 1,
      rows: 2,
      cols: 2,
      minU: -10,
      maxU: 10,
      minV: -5,
      maxV: 5,
      samplesUsed: 40,
      cellsValid: 3,
      runCount: 2,
    });
    expect(g.values).toEqual(values);
    expect(Number.isNaN(g.values[1]!)).toBe(true);
  });

  it('field helpers produce the scalar layouts C++ expects', () => {
    expect(readBool(boolField(true))).toBe(true);
    expect(readBool(boolField(false))).toBe(false);
    expect(readF64(f64Field(-0.0))).toBe(-0.0);
    expect(u32Field(0xffffffff)).toHaveLength(4);
    expect(bytesField(new Uint8Array([9, 9]))[0]).toBe(2); // varint len prefix
  });
});

describe('decodeRunSamples', () => {
  it('decodes a full 144-byte row', () => {
    const buf = new ArrayBuffer(RUN_SAMPLE_BYTES);
    const dv = new DataView(buf);
    dv.setBigUint64(0, 123456n, true);
    dv.setFloat64(8, 0.5, true);
    for (let i = 0; i < 3; i++) {
      dv.setFloat64(16 + i * 8, 10 + i, true); // idealPosMm
      dv.setFloat64(40 + i * 8, 9 + i, true); // actualPosMm
      dv.setFloat64(64 + i * 8, 100 + i, true); // actualVel
      dv.setFloat64(88 + i * 8, 50 + i, true); // torque
      dv.setFloat64(112 + i * 8, 1 + i, true); // lag
    }
    dv.setUint8(136, 0b101);
    dv.setUint8(137, 0b010);
    const [s] = decodeRunSamples(new Uint8Array(buf));
    expect(s!.timestampUs).toBe(123456);
    expect(s!.tauSec).toBe(0.5);
    expect(s!.idealPosMm).toEqual([10, 11, 12]);
    expect(s!.actualPosMm).toEqual([9, 10, 11]);
    expect(s!.actualVelMmPerSec).toEqual([100, 101, 102]);
    expect(s!.torquePercent).toEqual([50, 51, 52]);
    expect(s!.lagMm).toEqual([1, 2, 3]);
    expect(s!.stallMask).toBe(0b101);
    expect(s!.freezeMask).toBe(0b010);
  });

  it('decodes multiple rows and ignores a partial tail', () => {
    const two = new Uint8Array(RUN_SAMPLE_BYTES * 2 + 17);
    const s = decodeRunSamples(two);
    expect(s).toHaveLength(2);
    expect(s[0]!.timestampUs).toBe(0);
    expect(s[1]!.tauSec).toBe(0);
  });
});

describe('scaling math (AxisScaling parity)', () => {
  const s = {
    mmPerRevolution: 10,
    countsPerRevolution: 2000,
    gearRatio: 3,
    direction: 1 as const,
  };

  it('countsPerMm = countsPerRev * gearRatio / mmPerRev', () => {
    expect(countsPerMm(s)).toBe(600);
  });

  it('mmToCounts / countsToMm round-trip with direction applied', () => {
    expect(mmToCounts(s, 2)).toBe(1200);
    expect(countsToMm(s, 1200)).toBe(2);
    const inv = { ...s, direction: -1 as const };
    expect(mmToCounts(inv, 2)).toBe(-1200);
    expect(countsToMm(inv, -1200)).toBe(2);
  });

  it('returns NaN on degenerate gearing', () => {
    expect(countsPerMm({ ...s, mmPerRevolution: 0 })).toBeNaN();
    expect(mmToCounts({ ...s, countsPerRevolution: 0 }, 5)).toBeNaN();
    expect(countsToMm({ ...s, gearRatio: 0 }, 5)).toBeNaN();
  });
});

describe('ServoState.detect', () => {
  const fn = (name: string, id: bigint): FunctionEntry => ({
    id,
    name,
    description: '',
    group: 'machine',
    parameters: [],
    returnPresent: true,
    metadata: {},
  });
  const sig = (name: string, id: bigint): CatalogEntry => ({
    id,
    schemaEpoch: 1n,
    schemaSlot: 0,
    flags: 0,
    name,
    description: '',
    group: 'machine',
    kind: 'signal',
  });
  const client = {} as TetherIOClient;

  it('returns undefined without machine.servo.capabilities', () => {
    expect(ServoState.detect(client, [fn('machine.command', 1n)], [])).toBeUndefined();
  });

  it('builds a facade and indexes servo functions + signals', () => {
    const state = ServoState.detect(
      client,
      [
        fn('machine.servo.capabilities', 0x5345525600000001n),
        fn('machine.servo.axes.get', 0x5345525600000002n),
        fn('machine.other', 9n),
      ],
      [
        sig('machine.servo.status', 0x53455256000000fen),
        sig('machine.servo.trace', 0x53455256000000ffn),
      ],
    );
    expect(state).toBeDefined();
    expect(state!.available).toBe(true);
    expect(state!.statusSignalId).toBe(0x53455256000000fen);
    expect(state!.traceSignalId).toBe(0x53455256000000ffn);
  });
});
