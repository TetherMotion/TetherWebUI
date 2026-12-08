/**
 * servo-state.ts — `machine.servo.*` client facade + tagged wire codec.
 *
 * Servo Magician (ServoMagigianPlan.md §3.1/M4): mirrors the C++ wire
 * contract in docs/IOProtocolServoTest.md and
 * include/tether/io/detail/TaggedWire.hpp exactly — tagged structs
 * (count varint + [key varint][len varint][payload]), dynamic arrays
 * (count varint + len-prefixed elements), NUL-terminated strings,
 * varint-length-prefixed bytes, little-endian fixed-width scalars.
 *
 * The facade resolves function ids by name from the catalog (ids are
 * sequential from kFnBase but clients must not assume that), encodes
 * arguments, and decodes tagged returns into typed objects. Live
 * executor state arrives via the polled `machine.servo.status` /
 * `machine.servo.trace` signals — `startLive()` polls them and emits
 * 'update' events; sections read `state.status` / `state.trace`.
 */
import { TetherIOClient } from '../client';
import { CatalogEntry, FunctionEntry } from '../protocol';

// ---------------------------------------------------------------------------
// Wire codec — mirror of tether::io::detail (TaggedWire.hpp)
// ---------------------------------------------------------------------------

/** Growable little-endian byte writer for tagged payloads. */
export class WireVec {
  private bytes: number[] = [];

  varint(value: number | bigint): this {
    let v = BigInt(value);
    if (v < 0n) throw new Error('varint value must be non-negative');
    while (v >= 0x80n) {
      this.bytes.push(Number(v & 0x7fn) | 0x80);
      v >>= 7n;
    }
    this.bytes.push(Number(v));
    return this;
  }

  private fixed(size: number, write: (d: DataView) => void): this {
    const buf = new ArrayBuffer(size);
    write(new DataView(buf));
    for (const b of new Uint8Array(buf)) this.bytes.push(b);
    return this;
  }

  u8(v: number): this {
    return this.fixed(1, (d) => d.setUint8(0, v));
  }
  u16(v: number): this {
    return this.fixed(2, (d) => d.setUint16(0, v, true));
  }
  u32(v: number): this {
    return this.fixed(4, (d) => d.setUint32(0, v, true));
  }
  u64(v: number | bigint): this {
    return this.fixed(8, (d) => d.setBigUint64(0, BigInt(v), true));
  }
  i32(v: number): this {
    return this.fixed(4, (d) => d.setInt32(0, v, true));
  }
  i64(v: number | bigint): this {
    return this.fixed(8, (d) => d.setBigInt64(0, BigInt(v), true));
  }
  f64(v: number): this {
    return this.fixed(8, (d) => d.setFloat64(0, v, true));
  }
  bool(v: boolean): this {
    return this.u8(v ? 1 : 0);
  }

  raw(bytes: Uint8Array): this {
    for (const b of bytes) this.bytes.push(b);
    return this;
  }

  /** NUL-terminated UTF-8 string field payload. */
  cstr(s: string): this {
    for (const b of new TextEncoder().encode(s)) this.bytes.push(b);
    this.bytes.push(0);
    return this;
  }

  finish(): Uint8Array {
    return Uint8Array.from(this.bytes);
  }
}

/** Cursor reader over a wire payload. */
export class WireReader {
  private pos = 0;
  private readonly view: DataView;

  constructor(private readonly input: Uint8Array) {
    this.view = new DataView(input.buffer, input.byteOffset, input.byteLength);
  }

  get remaining(): number {
    return this.input.length - this.pos;
  }

  private take(n: number): number {
    if (n < 0 || this.remaining < n) throw new Error('truncated wire payload');
    const start = this.pos;
    this.pos += n;
    return start;
  }

  varint(): bigint {
    let value = 0n;
    for (let shift = 0n; shift < 70n; shift += 7n) {
      const byte = this.u8();
      value |= BigInt(byte & 0x7f) << shift;
      if (!(byte & 0x80)) return value;
    }
    throw new Error('invalid varint');
  }

  u8(): number {
    return this.view.getUint8(this.take(1));
  }
  u16(): number {
    return this.view.getUint16(this.take(2), true);
  }
  u32(): number {
    return this.view.getUint32(this.take(4), true);
  }
  u64(): bigint {
    return this.view.getBigUint64(this.take(8), true);
  }
  i32(): number {
    return this.view.getInt32(this.take(4), true);
  }
  f64(): number {
    return this.view.getFloat64(this.take(8), true);
  }
  bool(): boolean {
    return this.u8() !== 0;
  }

  bytesOf(n: number): Uint8Array {
    const start = this.take(n);
    return this.input.slice(start, start + n);
  }

  /** varint-length-prefixed byte blob (SchemaValueWire Bytes layout). */
  bytes(): Uint8Array {
    return this.bytesOf(Number(this.varint()));
  }

  /** NUL-terminated UTF-8 string. */
  cstr(): string {
    const start = this.pos;
    while (this.pos < this.input.length && this.input[this.pos] !== 0) this.pos++;
    if (this.pos >= this.input.length) throw new Error('unterminated string');
    const s = new TextDecoder().decode(this.input.slice(start, this.pos));
    this.pos++; // skip NUL
    return s;
  }

  assertEnd(): void {
    if (this.remaining !== 0) throw new Error('trailing wire payload bytes');
  }
}

// ---- Scalar / composite field payloads -------------------------------------

export function f64Field(v: number): Uint8Array {
  return new WireVec().f64(v).finish();
}
export function u64Field(v: number | bigint): Uint8Array {
  return new WireVec().u64(v).finish();
}
export function u32Field(v: number): Uint8Array {
  return new WireVec().u32(v).finish();
}
export function u8Field(v: number): Uint8Array {
  return new WireVec().u8(v).finish();
}
export function i32Field(v: number): Uint8Array {
  return new WireVec().i32(v).finish();
}
export function boolField(v: boolean): Uint8Array {
  return new WireVec().bool(v).finish();
}
export function strField(s: string): Uint8Array {
  return new WireVec().cstr(s).finish();
}
export function bytesField(b: Uint8Array): Uint8Array {
  return new WireVec().varint(b.length).raw(b).finish();
}

/** Tagged struct: field-count varint + [key varint][len varint][payload]. */
export function tagged(fields: [number, Uint8Array][]): Uint8Array {
  const w = new WireVec().varint(fields.length);
  for (const [key, payload] of fields) w.varint(key).varint(payload.length).raw(payload);
  return w.finish();
}

/** Dynamic array: count varint + [len varint][payload] per element. */
export function dynArray(elements: Uint8Array[]): Uint8Array {
  const w = new WireVec().varint(elements.length);
  for (const e of elements) w.varint(e.length).raw(e);
  return w.finish();
}

/** Parse a tagged struct into key → payload bytes (ascending-key order). */
export function parseTagged(bytes: Uint8Array): Map<number, Uint8Array> {
  const r = new WireReader(bytes);
  const count = Number(r.varint());
  if (count > 1024) throw new Error('tagged struct field count exceeds limit');
  const fields = new Map<number, Uint8Array>();
  let previous = 0;
  for (let i = 0; i < count; i++) {
    const key = Number(r.varint());
    const len = Number(r.varint());
    if (key <= previous || key > 0xffffffff || len > r.remaining)
      throw new Error('invalid tagged struct field');
    previous = key;
    fields.set(key, r.bytesOf(len));
  }
  r.assertEnd();
  return fields;
}

/** Parse a dynamic array into element payloads. */
export function parseArray(bytes: Uint8Array): Uint8Array[] {
  const r = new WireReader(bytes);
  const count = Number(r.varint());
  if (count > 1_000_000) throw new Error('array element count exceeds limit');
  const out: Uint8Array[] = [];
  for (let i = 0; i < count; i++) out.push(r.bytesOf(Number(r.varint())));
  r.assertEnd();
  return out;
}

// ---- Scalar array helpers ---------------------------------------------------

function scalarArray<T>(items: T[], encodeOne: (v: T) => Uint8Array): Uint8Array {
  return dynArray(items.map(encodeOne));
}

export const u8ArrayField = (v: number[]) => scalarArray(v, u8Field);
export const u64ArrayField = (v: (number | bigint)[]) => scalarArray(v, u64Field);
export const f64ArrayField = (v: number[]) => scalarArray(v, f64Field);
export const strArrayField = (v: string[]) => scalarArray(v, strField);

function readScalarArray<T>(bytes: Uint8Array, decodeOne: (b: Uint8Array) => T): T[] {
  return parseArray(bytes).map(decodeOne);
}

const readU8 = (b: Uint8Array) => new WireReader(b).u8();
const readU64 = (b: Uint8Array) => Number(new WireReader(b).u64());
const readF64 = (b: Uint8Array) => new WireReader(b).f64();
const readStr = (b: Uint8Array) => new WireReader(b).cstr();

// ---- Schema types (docs/IOProtocolServoTest.md) ------------------------------

export interface ServoScaling {
  mmPerRevolution: number;
  countsPerRevolution: number;
  gearRatio: number;
  direction: 1 | -1;
  /** Derived read-only: counts_per_mm. */
  countsPerMm: number;
}

export interface ServoAxisLimits {
  minPositionMm: number;
  maxPositionMm: number;
  maxVelocityMmPerSec: number;
  maxAccelerationMmPerSec2: number;
  maxTorquePercent: number;
  followingErrorAbortMm: number;
  stallTorqueFraction: number;
  stallVelocityEpsMmPerSec: number;
  stallPauseAfterMs: number;
  stallAbortAfterMs: number;
}

export interface ServoAxisFeedback {
  positionMm: number;
  velocityMmPerSec: number;
  torquePercent: number;
  enabled: boolean;
  faulted: boolean;
  statuswordRaw: number;
}

export interface ServoAxisInfo {
  name: string;
  scaling: ServoScaling;
  limits: ServoAxisLimits;
  feedback: ServoAxisFeedback;
}

export interface ServoAxesResult {
  axes: ServoAxisInfo[];
}

export interface ServoTestParam {
  key: string;
  label: string;
  unit: string;
  minValue: number;
  maxValue: number;
  defaultValue: number;
  integerOnly: boolean;
}

export interface ServoTestSpec {
  kind: string;
  name: string;
  title: string;
  description: string;
  minAxes: number;
  maxAxes: number;
  coordinated: boolean;
  params: ServoTestParam[];
  recommendedPlots: string[];
  recommendedMetrics: string[];
}

export interface ServoParamValue {
  key: string;
  value: number;
}

export interface ServoTestConfig {
  kind: string;
  axes: number[];
  observeAxes?: number[];
  centerMm?: [number, number, number];
  params?: ServoParamValue[];
  durationSec?: number;
  sampleRateHz?: number;
}

export interface ServoSequence {
  name: string;
  description: string;
  steps: ServoTestConfig[];
}

export interface ServoValidationReport {
  ok: boolean;
  violations: string[];
  peakVelMmPerSec: number;
  peakAccelMmPerSec2: number;
  durationSec: number;
  estSamples: number;
}

export interface ServoCapabilities {
  axisCount: number;
  schemaVersion: number;
  axisNames: string[];
  testKindNames: string[];
  dataDir: string;
}

export type ServoExecState =
  | 'idle'
  | 'armed'
  | 'running'
  | 'paused_user'
  | 'stall_frozen'
  | 'completing'
  | 'completed'
  | 'aborted'
  | 'faulted';

export type ServoEndState =
  | 'none'
  | 'completed'
  | 'aborted_user'
  | 'aborted_stall'
  | 'aborted_lag'
  | 'faulted'
  | 'interrupted';

export interface ServoExecStatus {
  state: ServoExecState;
  runId: number;
  tauSec: number;
  durationSec: number;
  speedOverride: number;
  stalled: number[];
  frozen: number[];
  torqueLimitPercent: number[];
  endReason: string;
  sampleCount: number;
}

export interface ServoControlResult {
  ok: boolean;
  runId: number;
  state: ServoExecState;
  message: string;
  appliedValue: number;
}

export interface ServoRunListEntry {
  runId: number;
  startedUs: number;
  endedUs: number;
  endState: ServoEndState;
  testName: string;
  axisCount: number;
  sampleCount: number;
  totalBytes: number;
  pinned: boolean;
  partial: boolean;
}

export interface ServoMetricScalar {
  key: string;
  value: number;
}
export interface ServoMetricText {
  key: string;
  value: string;
}
export interface ServoRunEvent {
  timestampUs: number;
  kind: string;
  detail: string;
}

export interface ServoRunInfo {
  runId: number;
  startedUs: number;
  endedUs: number;
  endState: ServoEndState;
  pinned: boolean;
  partial: boolean;
  sealed: boolean;
  config: ServoTestConfig;
  speedOverrideFinal: number;
  torqueLimitPercentPerAxis: number[];
  sampleCount: number;
  metricScalars: ServoMetricScalar[];
  metricTexts: ServoMetricText[];
  events: ServoRunEvent[];
}

export interface ServoRunExport {
  /** Raw RunSample rows, fixed 144-byte stride — identical to .bin payloads. */
  chunk: Uint8Array;
  nextCursor: number;
  totalRows: number;
  done: boolean;
}

export interface ServoStorageStatus {
  dataDir: string;
  policy: {
    maxRuns: number;
    maxTotalBytes: number;
    maxAgeDays: number;
    usedBytes: number;
    runCount: number;
  };
  usedBytes: number;
  runCount: number;
}

export interface ServoCompareResult {
  metricKeys: string[];
  runIds: number[];
  rows: { runId: number; values: number[] }[];
}

/** machine.servo.tune.analyze — server-side system identification (M7). */
export interface ServoTuneReport {
  runId: number;
  axis: number;
  scalars: ServoMetricScalar[];
  texts: ServoMetricText[];
}

/** machine.servo.heatmap.build — workspace performance grid (M7 stretch). */
export interface ServoHeatmapGrid {
  plane: number; // 0=XY 1=XZ 2=YZ
  metric: number; // 0=mean tracking error 1=max tracking error 2=speed
  rows: number;
  cols: number;
  minU: number;
  maxU: number;
  minV: number;
  maxV: number;
  /** Row-major cell values; NaN = fewer than 3 samples in the cell. */
  values: number[];
  samplesUsed: number;
  cellsValid: number;
  runCount: number;
}

// ---- RunSample row codec (144-byte fixed stride, RunRecord.hpp) --------------

export const RUN_SAMPLE_BYTES = 144;

export interface ServoRunSample {
  timestampUs: number;
  tauSec: number;
  idealPosMm: number[];
  actualPosMm: number[];
  actualVelMmPerSec: number[];
  torquePercent: number[];
  lagMm: number[];
  stallMask: number;
  freezeMask: number;
}

/** Decode concatenated raw RunSample rows (polled trace payload / export chunk). */
export function decodeRunSamples(bytes: Uint8Array): ServoRunSample[] {
  const out: ServoRunSample[] = [];
  const rows = Math.floor(bytes.length / RUN_SAMPLE_BYTES);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 0; i < rows; i++) {
    const o = i * RUN_SAMPLE_BYTES;
    const arr = (off: number) => [
      dv.getFloat64(off, true),
      dv.getFloat64(off + 8, true),
      dv.getFloat64(off + 16, true),
    ];
    out.push({
      timestampUs: Number(dv.getBigUint64(o, true)),
      tauSec: dv.getFloat64(o + 8, true),
      idealPosMm: arr(o + 16),
      actualPosMm: arr(o + 40),
      actualVelMmPerSec: arr(o + 64),
      torquePercent: arr(o + 88),
      lagMm: arr(o + 112),
      stallMask: dv.getUint8(o + 136),
      freezeMask: dv.getUint8(o + 137),
    });
  }
  return out;
}

// ---- Payload decoders (tagged struct → typed object) -------------------------

function field(fields: Map<number, Uint8Array>, key: number): Uint8Array {
  const v = fields.get(key);
  if (!v) throw new Error(`missing tagged field ${key}`);
  return v;
}
function optField(fields: Map<number, Uint8Array>, key: number): Uint8Array | undefined {
  return fields.get(key);
}

function decodeScaling(b: Uint8Array): ServoScaling {
  const f = parseTagged(b);
  return {
    mmPerRevolution: readF64(field(f, 1)),
    countsPerRevolution: readF64(field(f, 2)),
    gearRatio: readF64(field(f, 3)),
    direction: new WireReader(field(f, 4)).i32() as 1 | -1,
    countsPerMm: readF64(field(f, 5)),
  };
}

function decodeLimits(b: Uint8Array): ServoAxisLimits {
  const f = parseTagged(b);
  const g = (k: number) => readF64(field(f, k));
  return {
    minPositionMm: g(1),
    maxPositionMm: g(2),
    maxVelocityMmPerSec: g(3),
    maxAccelerationMmPerSec2: g(4),
    maxTorquePercent: g(5),
    followingErrorAbortMm: g(6),
    stallTorqueFraction: g(7),
    stallVelocityEpsMmPerSec: g(8),
    stallPauseAfterMs: g(9),
    stallAbortAfterMs: g(10),
  };
}

function decodeFeedback(b: Uint8Array): ServoAxisFeedback {
  const f = parseTagged(b);
  const g = (k: number) => readF64(field(f, k));
  return {
    positionMm: g(1),
    velocityMmPerSec: g(2),
    torquePercent: g(3),
    enabled: new WireReader(field(f, 4)).bool(),
    faulted: new WireReader(field(f, 5)).bool(),
    statuswordRaw: new WireReader(field(f, 6)).u16(),
  };
}

function decodeAxisInfo(b: Uint8Array): ServoAxisInfo {
  const f = parseTagged(b);
  return {
    name: readStr(field(f, 1)),
    scaling: decodeScaling(field(f, 2)),
    limits: decodeLimits(field(f, 3)),
    feedback: decodeFeedback(field(f, 4)),
  };
}

function decodeTestParam(b: Uint8Array): ServoTestParam {
  const f = parseTagged(b);
  const g = (k: number) => readF64(field(f, k));
  return {
    key: readStr(field(f, 1)),
    label: readStr(field(f, 2)),
    unit: readStr(field(f, 3)),
    minValue: g(4),
    maxValue: g(5),
    defaultValue: g(6),
    integerOnly: new WireReader(field(f, 7)).bool(),
  };
}

function decodeTestSpec(b: Uint8Array): ServoTestSpec {
  const f = parseTagged(b);
  return {
    kind: readStr(field(f, 1)),
    name: readStr(field(f, 2)),
    title: readStr(field(f, 3)),
    description: readStr(field(f, 4)),
    minAxes: new WireReader(field(f, 5)).u8(),
    maxAxes: new WireReader(field(f, 6)).u8(),
    coordinated: new WireReader(field(f, 7)).bool(),
    params: readScalarArray(field(f, 8), decodeTestParam),
    recommendedPlots: readScalarArray(field(f, 9), readStr),
    recommendedMetrics: readScalarArray(field(f, 10), readStr),
  };
}

function decodeParamValue(b: Uint8Array): ServoParamValue {
  const f = parseTagged(b);
  return { key: readStr(field(f, 1)), value: readF64(field(f, 2)) };
}

function decodeTestConfig(b: Uint8Array): ServoTestConfig {
  const f = parseTagged(b);
  const cfg: ServoTestConfig = {
    kind: readStr(field(f, 1)),
    axes: readScalarArray(field(f, 2), readU8),
  };
  const obs = optField(f, 3);
  if (obs) cfg.observeAxes = readScalarArray(obs, readU8);
  const center = optField(f, 4);
  if (center) {
    const c = readScalarArray(center, readF64);
    if (c.length === 3) cfg.centerMm = [c[0]!, c[1]!, c[2]!];
  }
  const params = optField(f, 5);
  if (params) cfg.params = readScalarArray(params, decodeParamValue);
  const dur = optField(f, 6);
  if (dur) cfg.durationSec = readF64(dur);
  const rate = optField(f, 7);
  if (rate) cfg.sampleRateHz = readF64(rate);
  return cfg;
}

function decodeSequence(b: Uint8Array): ServoSequence {
  const f = parseTagged(b);
  return {
    name: readStr(field(f, 1)),
    description: readStr(field(f, 2)),
    steps: readScalarArray(field(f, 3), decodeTestConfig),
  };
}

function decodeValidationReport(b: Uint8Array): ServoValidationReport {
  const f = parseTagged(b);
  return {
    ok: new WireReader(field(f, 1)).bool(),
    violations: readScalarArray(field(f, 2), readStr),
    peakVelMmPerSec: readF64(field(f, 3)),
    peakAccelMmPerSec2: readF64(field(f, 4)),
    durationSec: readF64(field(f, 5)),
    estSamples: readU64(field(f, 6)),
  };
}

function decodeCapabilities(b: Uint8Array): ServoCapabilities {
  const f = parseTagged(b);
  return {
    axisCount: new WireReader(field(f, 1)).u8(),
    schemaVersion: new WireReader(field(f, 2)).u32(),
    axisNames: readScalarArray(field(f, 3), readStr),
    testKindNames: readScalarArray(field(f, 4), readStr),
    dataDir: readStr(field(f, 5)),
  };
}

function decodeExecStatus(b: Uint8Array): ServoExecStatus {
  const f = parseTagged(b);
  return {
    state: readStr(field(f, 1)) as ServoExecState,
    runId: readU64(field(f, 2)),
    tauSec: readF64(field(f, 3)),
    durationSec: readF64(field(f, 4)),
    speedOverride: readF64(field(f, 5)),
    stalled: readScalarArray(field(f, 6), readU8),
    frozen: readScalarArray(field(f, 7), readU8),
    torqueLimitPercent: readScalarArray(field(f, 8), readF64),
    endReason: readStr(field(f, 9)),
    sampleCount: readU64(field(f, 10)),
  };
}

function decodeControlResult(b: Uint8Array): ServoControlResult {
  const f = parseTagged(b);
  return {
    ok: new WireReader(field(f, 1)).bool(),
    runId: readU64(field(f, 2)),
    state: readStr(field(f, 3)) as ServoExecState,
    message: readStr(field(f, 4)),
    appliedValue: readF64(field(f, 5)),
  };
}

function decodeRunListEntry(b: Uint8Array): ServoRunListEntry {
  const f = parseTagged(b);
  return {
    runId: readU64(field(f, 1)),
    startedUs: readU64(field(f, 2)),
    endedUs: readU64(field(f, 3)),
    endState: readStr(field(f, 4)) as ServoEndState,
    testName: readStr(field(f, 5)),
    axisCount: new WireReader(field(f, 6)).u8(),
    sampleCount: readU64(field(f, 7)),
    totalBytes: readU64(field(f, 8)),
    pinned: new WireReader(field(f, 9)).bool(),
    partial: new WireReader(field(f, 10)).bool(),
  };
}

function decodeMetricScalar(b: Uint8Array): ServoMetricScalar {
  const f = parseTagged(b);
  return { key: readStr(field(f, 1)), value: readF64(field(f, 2)) };
}
function decodeMetricText(b: Uint8Array): ServoMetricText {
  const f = parseTagged(b);
  return { key: readStr(field(f, 1)), value: readStr(field(f, 2)) };
}
function decodeRunEvent(b: Uint8Array): ServoRunEvent {
  const f = parseTagged(b);
  return {
    timestampUs: readU64(field(f, 1)),
    kind: readStr(field(f, 2)),
    detail: readStr(field(f, 3)),
  };
}

function decodeRunInfo(b: Uint8Array): ServoRunInfo {
  const f = parseTagged(b);
  const info: ServoRunInfo = {
    runId: readU64(field(f, 1)),
    startedUs: readU64(field(f, 2)),
    endedUs: readU64(field(f, 3)),
    endState: readStr(field(f, 4)) as ServoEndState,
    pinned: new WireReader(field(f, 5)).bool(),
    partial: new WireReader(field(f, 6)).bool(),
    sealed: new WireReader(field(f, 7)).bool(),
    config: decodeTestConfig(field(f, 8)),
    speedOverrideFinal: readF64(field(f, 9)),
    torqueLimitPercentPerAxis: readScalarArray(field(f, 10), readF64),
    sampleCount: readU64(field(f, 11)),
    metricScalars: readScalarArray(field(f, 12), decodeMetricScalar),
    metricTexts: readScalarArray(field(f, 13), decodeMetricText),
    events: readScalarArray(field(f, 14), decodeRunEvent),
  };
  return info;
}

function decodeTuneReport(b: Uint8Array): ServoTuneReport {
  const f = parseTagged(b);
  return {
    runId: readU64(field(f, 1)),
    axis: readU64(field(f, 2)),
    scalars: readScalarArray(field(f, 3), decodeMetricScalar),
    texts: readScalarArray(field(f, 4), decodeMetricText),
  };
}

export function decodeHeatmapGrid(b: Uint8Array): ServoHeatmapGrid {
  const f = parseTagged(b);
  return {
    plane: readU64(field(f, 1)),
    metric: readU64(field(f, 2)),
    rows: readU64(field(f, 3)),
    cols: readU64(field(f, 4)),
    minU: readF64(field(f, 5)),
    maxU: readF64(field(f, 6)),
    minV: readF64(field(f, 7)),
    maxV: readF64(field(f, 8)),
    values: readScalarArray(field(f, 9), readF64),
    samplesUsed: readU64(field(f, 10)),
    cellsValid: readU64(field(f, 11)),
    runCount: readU64(field(f, 12)),
  };
}

function decodeRunExport(b: Uint8Array): ServoRunExport {
  const f = parseTagged(b);
  return {
    chunk: new WireReader(field(f, 1)).bytes(),
    nextCursor: readU64(field(f, 2)),
    totalRows: readU64(field(f, 3)),
    done: new WireReader(field(f, 4)).bool(),
  };
}

function decodeStorageStatus(b: Uint8Array): ServoStorageStatus {
  const f = parseTagged(b);
  const pf = parseTagged(field(f, 2));
  return {
    dataDir: readStr(field(f, 1)),
    policy: {
      maxRuns: readU64(field(pf, 1)),
      maxTotalBytes: readU64(field(pf, 2)),
      maxAgeDays: new WireReader(field(pf, 3)).u32(),
      usedBytes: readU64(field(pf, 4)),
      runCount: readU64(field(pf, 5)),
    },
    usedBytes: readU64(field(f, 3)),
    runCount: readU64(field(f, 4)),
  };
}

function decodeCompareResult(b: Uint8Array): ServoCompareResult {
  const f = parseTagged(b);
  const rows = parseArray(field(f, 3)).map((b) => {
    const rf = parseTagged(b);
    return { runId: readU64(field(rf, 1)), values: readScalarArray(field(rf, 2), readF64) };
  });
  return {
    metricKeys: readScalarArray(field(f, 1), readStr),
    runIds: readScalarArray(field(f, 2), readU64),
    rows,
  };
}

// ---- Request encoders ---------------------------------------------------------

/** TestConfigV1 tagged payload for validate/arm. */
export function encodeTestConfig(cfg: ServoTestConfig): Uint8Array {
  const fields: [number, Uint8Array][] = [
    [1, strField(cfg.kind)],
    [2, u8ArrayField(cfg.axes)],
  ];
  if (cfg.observeAxes?.length) fields.push([3, u8ArrayField(cfg.observeAxes)]);
  if (cfg.centerMm) fields.push([4, f64ArrayField([...cfg.centerMm])]);
  if (cfg.params?.length)
    fields.push([
      5,
      dynArray(
        cfg.params.map((p) =>
          tagged([
            [1, strField(p.key)],
            [2, f64Field(p.value)],
          ]),
        ),
      ),
    ]);
  if (cfg.durationSec !== undefined) fields.push([6, f64Field(cfg.durationSec)]);
  if (cfg.sampleRateHz !== undefined) fields.push([7, f64Field(cfg.sampleRateHz)]);
  return tagged(fields);
}

/** AxesConfigureRequestV1 {axis u8, scaling?, limits?}. */
export function encodeAxesConfigureRequest(
  axis: number,
  scaling?: Omit<ServoScaling, 'countsPerMm'>,
  limits?: ServoAxisLimits,
): Uint8Array {
  const fields: [number, Uint8Array][] = [[1, u8Field(axis)]];
  if (scaling)
    fields.push([
      2,
      tagged([
        [1, f64Field(scaling.mmPerRevolution)],
        [2, f64Field(scaling.countsPerRevolution)],
        [3, f64Field(scaling.gearRatio)],
        [4, i32Field(scaling.direction)],
        // field 5 counts_per_mm is derived server-side — never sent.
      ]),
    ]);
  if (limits)
    fields.push([
      3,
      tagged([
        [1, f64Field(limits.minPositionMm)],
        [2, f64Field(limits.maxPositionMm)],
        [3, f64Field(limits.maxVelocityMmPerSec)],
        [4, f64Field(limits.maxAccelerationMmPerSec2)],
        [5, f64Field(limits.maxTorquePercent)],
        [6, f64Field(limits.followingErrorAbortMm)],
        [7, f64Field(limits.stallTorqueFraction)],
        [8, f64Field(limits.stallVelocityEpsMmPerSec)],
        [9, f64Field(limits.stallPauseAfterMs)],
        [10, f64Field(limits.stallAbortAfterMs)],
      ]),
    ]);
  return tagged(fields);
}

/** CompareRequestV1 {run_ids u64[]}. */
export function encodeCompareRequest(runIds: number[]): Uint8Array {
  return tagged([[1, u64ArrayField(runIds)]]);
}

/** HeatmapRequestV1 payload for machine.servo.heatmap.build. */
export function encodeHeatmapRequest(opts: {
  runIds?: number[];
  plane?: number;
  metric?: number;
  resolutionMm?: number;
  maxSamples?: number;
}): Uint8Array {
  const fields: [number, Uint8Array][] = [
    [1, u64ArrayField(opts.runIds ?? [])],
    [2, u64Field(opts.plane ?? 0)],
    [3, u64Field(opts.metric ?? 0)],
    [4, f64Field(opts.resolutionMm ?? 0)],
  ];
  if (opts.maxSamples) fields.push([5, u64Field(opts.maxSamples)]);
  return tagged(fields);
}

// ---------------------------------------------------------------------------
// ServoState — discovery + typed calls + live polling
// ---------------------------------------------------------------------------

const STATUS_SIGNAL = 'machine.servo.status';
const TRACE_SIGNAL = 'machine.servo.trace';

/**
 * Facade over the `machine.servo.*` function/signal surface. Created by the
 * DataHub when the catalog advertises `machine.servo.capabilities`; absent
 * service ⇒ `detect()` returns undefined and views render an empty state.
 */
export class ServoState extends EventTarget {
  private readonly fns = new Map<string, bigint>();
  private readonly client: TetherIOClient;
  statusSignalId?: bigint;
  traceSignalId?: bigint;
  private liveTimer?: number;
  private inflight = false;

  capabilities?: ServoCapabilities;
  /** Latest polled ExecStatusV1 (undefined until first live poll). */
  status?: ServoExecStatus;
  /**
   * Live trace ring — decoded RunSample rows, oldest → newest, capped at
   * `traceCapacity`. Fed by the polled `machine.servo.trace` signal; rows
   * are deduplicated across overlapping polls by (timestampUs, tauSec).
   */
  readonly trace: ServoRunSample[] = [];
  traceCapacity = 4096;
  /**
   * Transient armed config handed from the Tests section to the Run
   * section ("Run this test" deep link). The Run section consumes and
   * clears it; never persisted.
   */
  pendingRun?: ServoTestConfig;

  private constructor(client: TetherIOClient) {
    super();
    this.client = client;
  }

  /**
   * Build a facade when the catalog advertises the servo surface.
   * @returns undefined when `machine.servo.capabilities` is absent.
   */
  static detect(
    client: TetherIOClient,
    functions: FunctionEntry[],
    signals: CatalogEntry[],
  ): ServoState | undefined {
    const caps = functions.find((f) => f.name === 'machine.servo.capabilities');
    if (!caps) return undefined;
    const state = new ServoState(client);
    for (const f of functions) if (f.name.startsWith('machine.servo.')) state.fns.set(f.name, f.id);
    state.statusSignalId = signals.find((s) => s.name === STATUS_SIGNAL)?.id;
    state.traceSignalId = signals.find((s) => s.name === TRACE_SIGNAL)?.id;
    return state;
  }

  /** True when the server advertises the servo testbench. */
  get available(): boolean {
    return this.fns.has('machine.servo.capabilities');
  }

  private fnId(name: string): bigint {
    const id = this.fns.get(name);
    if (id === undefined) throw new Error(`servo function not advertised: ${name}`);
    return id;
  }

  /** Invoke a servo function; returns raw return-value bytes. */
  private async invoke(name: string, args: { key: number; value: Uint8Array }[] = []) {
    const result = await this.client.callFunction(this.fnId(name), args);
    if (!result.success) throw new Error(result.errorMessage || `${name} failed (${result.error})`);
    return result.returnValue;
  }

  private async invokeDecoded<T>(
    name: string,
    decode: (b: Uint8Array) => T,
    args: { key: number; value: Uint8Array }[] = [],
  ): Promise<T> {
    return decode(await this.invoke(name, args));
  }

  // ---- Discovery / config -----------------------------------------------------

  async fetchCapabilities(): Promise<ServoCapabilities> {
    this.capabilities = await this.invokeDecoded('machine.servo.capabilities', decodeCapabilities);
    return this.capabilities;
  }

  async testsList(): Promise<ServoTestSpec[]> {
    // Bare DynamicArray of TestSpecV1 — NOT a tagged struct.
    return parseArray(await this.invoke('machine.servo.tests.list')).map(decodeTestSpec);
  }

  async sequencesList(): Promise<ServoSequence[]> {
    // Bare DynamicArray of SequenceV1; steps are TestConfigV1 structs.
    return parseArray(await this.invoke('machine.servo.sequences.list')).map(decodeSequence);
  }

  async axesGet(): Promise<ServoAxesResult> {
    const f = parseTagged(await this.invoke('machine.servo.axes.get'));
    return { axes: readScalarArray(field(f, 1), decodeAxisInfo) };
  }

  async axesConfigure(
    axis: number,
    opts: { scaling?: Omit<ServoScaling, 'countsPerMm'>; limits?: ServoAxisLimits },
  ): Promise<{ applied: boolean; errors: string[] }> {
    const b = await this.invoke('machine.servo.axes.configure', [
      { key: 1, value: encodeAxesConfigureRequest(axis, opts.scaling, opts.limits) },
    ]);
    const f = parseTagged(b);
    return {
      applied: new WireReader(field(f, 1)).bool(),
      errors: readScalarArray(field(f, 2), readStr),
    };
  }

  // ---- Test lifecycle -----------------------------------------------------------

  async validate(cfg: ServoTestConfig): Promise<ServoValidationReport> {
    return this.invokeDecoded('machine.servo.validate', decodeValidationReport, [
      { key: 1, value: encodeTestConfig(cfg) },
    ]);
  }

  async arm(cfg: ServoTestConfig): Promise<ServoControlResult> {
    return this.invokeDecoded('machine.servo.arm', decodeControlResult, [
      { key: 1, value: encodeTestConfig(cfg) },
    ]);
  }

  async start(): Promise<ServoControlResult> {
    return this.invokeDecoded('machine.servo.start', decodeControlResult);
  }
  async pause(): Promise<ServoControlResult> {
    return this.invokeDecoded('machine.servo.pause', decodeControlResult);
  }
  async resume(): Promise<ServoControlResult> {
    return this.invokeDecoded('machine.servo.resume', decodeControlResult);
  }
  async abort(reason = ''): Promise<ServoControlResult> {
    const args = reason ? [{ key: 1, value: strField(reason) }] : [];
    return this.invokeDecoded('machine.servo.abort', decodeControlResult, args);
  }

  async overrideSet(factor: number): Promise<ServoControlResult> {
    return this.invokeDecoded('machine.servo.override.set', decodeControlResult, [
      { key: 1, value: f64Field(factor) },
    ]);
  }

  async torqueLimitSet(axis: number, percent: number): Promise<ServoControlResult> {
    return this.invokeDecoded('machine.servo.torquelimit.set', decodeControlResult, [
      { key: 1, value: u8Field(axis) },
      { key: 2, value: f64Field(percent) },
    ]);
  }

  async fetchStatus(): Promise<ServoExecStatus> {
    return this.invokeDecoded('machine.servo.status', decodeExecStatus);
  }

  // ---- Runs / storage -------------------------------------------------------------

  async runsList(): Promise<ServoRunListEntry[]> {
    const f = parseTagged(await this.invoke('machine.servo.runs.list'));
    return readScalarArray(field(f, 1), decodeRunListEntry);
  }

  async runInfo(runId: number): Promise<ServoRunInfo> {
    return this.invokeDecoded('machine.servo.run.info', decodeRunInfo, [
      { key: 1, value: u64Field(runId) },
    ]);
  }

  async runExport(runId: number, cursor = 0, maxBytes = 262144): Promise<ServoRunExport> {
    return this.invokeDecoded('machine.servo.run.export', decodeRunExport, [
      { key: 1, value: u64Field(runId) },
      { key: 2, value: u64Field(cursor) },
      { key: 3, value: u64Field(maxBytes) },
    ]);
  }

  /** Fetch every export chunk for a run; resolves concatenated RunSample bytes. */
  async exportRun(
    runId: number,
    onProgress?: (rows: number, total: number) => void,
  ): Promise<Uint8Array> {
    const parts: Uint8Array[] = [];
    let cursor = 0;
    let total = 0;
    for (;;) {
      const page = await this.runExport(runId, cursor);
      total = page.totalRows;
      if (page.chunk.length) parts.push(page.chunk);
      cursor = page.nextCursor;
      onProgress?.(cursor, total);
      if (page.done || !page.chunk.length) break;
    }
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of parts) {
      out.set(p, o);
      o += p.length;
    }
    return out;
  }

  async runDelete(runId: number): Promise<ServoControlResult> {
    return this.invokeDecoded('machine.servo.run.delete', decodeControlResult, [
      { key: 1, value: u64Field(runId) },
    ]);
  }

  async runPin(runId: number, pinned: boolean): Promise<ServoControlResult> {
    return this.invokeDecoded('machine.servo.run.pin', decodeControlResult, [
      { key: 1, value: u64Field(runId) },
      { key: 2, value: boolField(pinned) },
    ]);
  }

  async runCompare(runIds: number[]): Promise<ServoCompareResult> {
    return this.invokeDecoded('machine.servo.run.compare', decodeCompareResult, [
      { key: 1, value: encodeCompareRequest(runIds) },
    ]);
  }

  /** System identification over one axis of a sealed run (observer role). */
  async tuneAnalyze(runId: number, axis: number): Promise<ServoTuneReport> {
    return this.invokeDecoded('machine.servo.tune.analyze', decodeTuneReport, [
      { key: 1, value: u64Field(runId) },
      { key: 2, value: u64Field(axis) },
    ]);
  }

  /** Aggregate sealed runs into a workspace performance grid (observer role). */
  async heatmapBuild(opts: {
    runIds?: number[];
    plane?: number;
    metric?: number;
    resolutionMm?: number;
    maxSamples?: number;
  }): Promise<ServoHeatmapGrid> {
    return this.invokeDecoded('machine.servo.heatmap.build', decodeHeatmapGrid, [
      { key: 1, value: encodeHeatmapRequest(opts) },
    ]);
  }

  async storageGet(): Promise<ServoStorageStatus> {
    return this.invokeDecoded('machine.servo.storage.get', decodeStorageStatus);
  }

  async storageConfigure(opts: {
    maxRuns?: number;
    maxTotalBytes?: number;
    maxAgeDays?: number;
  }): Promise<ServoStorageStatus> {
    const args: { key: number; value: Uint8Array }[] = [];
    if (opts.maxRuns !== undefined) args.push({ key: 1, value: u64Field(opts.maxRuns) });
    if (opts.maxTotalBytes !== undefined)
      args.push({ key: 2, value: u64Field(opts.maxTotalBytes) });
    if (opts.maxAgeDays !== undefined) args.push({ key: 3, value: u64Field(opts.maxAgeDays) });
    return this.invokeDecoded('machine.servo.storage.configure', decodeStorageStatus, args);
  }

  // ---- Live polling ---------------------------------------------------------------

  /**
   * Poll `machine.servo.status` + `machine.servo.trace` every `intervalMs`
   * (default 50 ms ≈ 20 Hz). Emits 'update' after each successful poll.
   * Safe to call repeatedly — replaces the previous timer.
   */
  startLive(intervalMs = 50): void {
    this.stopLive();
    const tick = async () => {
      if (this.inflight || !this.available) return;
      this.inflight = true;
      try {
        const [statusBytes, traceBytes] = await Promise.all([
          this.statusSignalId !== undefined
            ? this.client.get('signal', this.statusSignalId).catch(() => undefined)
            : Promise.resolve(undefined),
          this.traceSignalId !== undefined
            ? this.client.get('signal', this.traceSignalId).catch(() => undefined)
            : Promise.resolve(undefined),
        ]);
        if (statusBytes?.length) this.status = decodeExecStatus(statusBytes);
        if (traceBytes?.length) this.mergeTrace(decodeRunSamples(traceBytes));
        this.dispatchEvent(new Event('update'));
      } finally {
        this.inflight = false;
      }
    };
    void tick();
    this.liveTimer = window.setInterval(() => void tick(), intervalMs);
  }

  stopLive(): void {
    if (this.liveTimer !== undefined) window.clearInterval(this.liveTimer);
    this.liveTimer = undefined;
  }

  /** Merge freshly-polled rows into the trace ring, deduping overlap. */
  private mergeTrace(incoming: ServoRunSample[]): void {
    if (!incoming.length) return;
    // The polled payload is the executor's latest ≤64 samples; consecutive
    // polls overlap. Find the largest suffix/prefix match on
    // (timestampUs, tauSec) and append only the new tail.
    const key = (s: ServoRunSample) => `${s.timestampUs}:${s.tauSec}`;
    const existing = this.trace;
    let overlap = 0;
    const maxOverlap = Math.min(existing.length, incoming.length);
    for (let k = maxOverlap; k > 0; k--) {
      let match = true;
      for (let i = 0; i < k; i++) {
        if (key(existing[existing.length - k + i]!) !== key(incoming[i]!)) {
          match = false;
          break;
        }
      }
      if (match) {
        overlap = k;
        break;
      }
    }
    const fresh = incoming.slice(overlap);
    if (fresh.length) {
      existing.push(...fresh);
      if (existing.length > this.traceCapacity)
        existing.splice(0, existing.length - this.traceCapacity);
    }
  }

  /** Reset the client-side trace ring (e.g. on run start). */
  clearTrace(): void {
    this.trace.length = 0;
  }
}
