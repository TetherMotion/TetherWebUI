/**
 * PlcCtl — browser client for the tether-plc control channel over the
 * `tplc serve` /ws WebSocket (see ws.ts). Binary messages carry the
 * native ctl frame: [u16 type][u16 flags][u32 len][u64 req][payload LE].
 * Error replies carry flags bit15 + TplcCtlError{code,subcode,msg}.
 * Text messages carry JSON meta-ops (compile/blocks/libsrc/pkgmap).
 */
import { CtlError, PlcWs } from './ws';
export { CtlError, WsError, ctlErrText } from './ws';

export const CTL = {
  HELLO: 0x0101,
  HELLO_ACK: 0x0102,
  PING: 0x0103,
  DEPLOY_BEGIN: 0x0201,
  DEPLOY_CHUNK: 0x0202,
  DEPLOY_COMMIT: 0x0203,
  DEPLOY_ABORT: 0x0204,
  PKG_LIST: 0x0205,
  PKG_INFO: 0x0206,
  PROG_PREPARE: 0x0301,
  PROG_START: 0x0302,
  PROG_STOP: 0x0303,
  PROG_KILL: 0x0304,
  PROG_RESET: 0x0305,
  PROG_UNLOAD: 0x0306,
  PROG_STATUS: 0x0307,
  PROG_LIST: 0x0308,
  PROG_LAYOUT: 0x0309,
  PROG_SWAP: 0x030a,
  PROG_ROLLBACK: 0x030b,
  TASK_STATS: 0x0401,
  TASK_SUSPEND: 0x0402,
  TASK_RESUME: 0x0403,
  TASK_STEP: 0x0404,
  DBG_RESOLVE: 0x0501,
  DBG_READ: 0x0502,
  DBG_WRITE: 0x0503,
  DBG_STATE: 0x0504,
  DBG_FORCE: 0x0505,
  DBG_FORCE_LIST: 0x0506,
  DBG_FORCE_CLEAR: 0x0507,
  DBG_BREAK: 0x0508,
  DBG_BREAK_LIST: 0x0509,
  DBG_BREAK_CLEAR: 0x050a,
  TRACE_CONF: 0x050b,
  TRACE_STATUS: 0x050c,
  TRACE_READ: 0x050d,
  TRACE_CLEAR: 0x050e,
  DBG_CAPTURE: 0x050f,
  DBG_WATCH_ADD: 0x0510,
  DBG_WATCH_GET: 0x0511,
  DBG_WATCH_REMOVE: 0x0512,
  DBG_WATCH_STREAM: 0x0513,
  DBG_WATCH_LIST: 0x0514,
  DBG_BREAK_EXPR: 0x0515,
  DBG_CAPTURE_EXPR: 0x0516,
  DBG_STATE_DIFF: 0x0517,
  DBG_FIELDS: 0x0518,
  IMAGE_STATS: 0x0701,
  IMAGE_READ: 0x0702,
  SHADOW_LOAD: 0x0801,
  SHADOW_STATUS: 0x0802,
  SHADOW_COMPARE: 0x0803,
  SHADOW_PROMOTE: 0x0804,
  SHADOW_DROP: 0x0805,
  SHADOW_RESET: 0x0806,
  RT_STATUS: 0x0901,
  OD_READ: 0x0a01,
  OD_LIST: 0x0a02,
  OD_WRITE: 0x0a03,
  MAP_GET: 0x0c01,
  JOURNAL_TAIL: 0x0d01,
  RETAIN_STATUS: 0x0601,
  RETAIN_FLUSH: 0x0602,
  RETAIN_CLEAR: 0x0603,
  RETAIN_DUMP: 0x0604,
  EVTLOG_LIST: 0x0f01,
  EVTLOG_QUERY: 0x0f02,
  EVTLOG_STATS: 0x0f03,
  EVTLOG_HISTORY: 0x0f04,
  EVTLOG_CONFIRM: 0x0f05,
  HIST_CONF: 0x0f10,
  HIST_LIST: 0x0f11,
  MQTT_STATUS: 0x0f20,
  MQTT_JOURNAL: 0x0f21,
} as const;

/** unsolicited event types (msg_type range 0x0E00, pushed over /ws) */
export const EV = {
  PROG_TRANSITION: 0x0e01,
  FAULT: 0x0e02,
  DBG_BREAK: 0x0e03,
  DBG_WATCH: 0x0e04,
  USER: 0x0e05,
} as const;

export interface CtlEvent {
  type: number;
  payload: Uint8Array;
}

export interface CtlReply {
  type: number;
  flags: number;
  req: bigint;
  payload: Uint8Array;
}

/** resolved symbol (DBG_RESOLVE reply) — placement + epoch tag */
export interface DbgSym {
  uuid: string;
  symIdx: number;
  kind: number;
  flags: number;
  region: number;
  access: number;
  typeRef: number;
  offset: bigint;
  size: number;
}

/** program blob geometry (DBG_STATE reply) */
export interface DbgState {
  uuid: string;
  blobSize: bigint;
  retainOff: bigint;
  retainLen: bigint;
  symCount: number;
}

/** one active force override (DBG_FORCE_LIST entry) */
export interface DbgForce {
  handle: number;
  offset: bigint;
  bytes: Uint8Array;
  mask: Uint8Array;
}

/** one armed conditional trigger (DBG_BREAK_LIST entry) */
export interface DbgBreak {
  handle: number;
  taskIdx: number;
  offset: bigint;
  len: number;
  cmp: number;
  /** 0 suspend task, 1 freeze recorder */
  kind: number;
  /** re-resolution failed after a program swap */
  stale: boolean;
  value: bigint;
  hits: bigint;
  /** expression source text for expr triggers (empty/absent for cmp) */
  src?: string;
}

/** cmp codes shared with the runtime's DBG_BREAK payload */
export const DBG_CMP = ['==', '!=', '<', '<=', '>', '>='] as const;

/** one flight-recorder channel (TRACE_CONF) */
export interface DbgTraceCh {
  offset: bigint;
  len: number;
}

/** one registered watch set (DBG_WATCH_LIST entry) */
export interface DbgWatchEntry {
  handle: number;
  items: number;
  rateHz: number;
  totalLen: number;
  /** items that failed post-swap re-resolution */
  stale: number;
}

/** ring counters (TRACE_STATUS); frozen = post-trigger hold */
export interface DbgTraceStatus {
  channels: number;
  frameLen: number;
  written: bigint;
  avail: bigint;
  frozen: boolean;
}

/** one recorded frame (TRACE_READ) */
export interface DbgTraceFrame {
  seq: bigint;
  ts: bigint;
  data: Uint8Array;
}

/** live alarm/event journal entry (EVTLOG_LIST/QUERY record) */
export interface EvlogInfo {
  id: number;
  cls: number;
  eventId: number;
  severity: number; // 0 verbose .. 4 critical
  state: number; // 1 raised, 2 cleared, 3 confirmed
  args: number;
  raisedNs: bigint;
  clearedNs: bigint;
  confirmedNs: bigint;
  text: string;
}

/** append-only transition record (EVTLOG_HISTORY) */
export interface EvlogRecord {
  tsNs: bigint;
  journalId: number;
  cls: number;
  eventId: number;
  severity: number;
  state: number;
  text: string;
}

/** journal counters (EVTLOG_STATS) */
export interface EvlogStats {
  live: number;
  raised: number;
  cleared: number;
  confirmed: number;
  dropped: number;
}

/** named historian channel (HIST_LIST) */
export interface HistChannel {
  name: string;
  off: bigint;
  len: number;
}

/** MQTT broker connection (MQTT_STATUS row).  state: 0 down,
    1 connecting, 2 connected.  journalCount = retained inbound
    messages on this handle's ring (≤64). */
export interface MqttConn {
  handle: number;
  state: number;
  journalCount: number;
  port: number;
  transport: number; // 0 auto 1 tcp 2 ssl 3 ws 4 wss
  tls: number;
  mqttVersion: number;
  host: string;
  clientId: string;
}

/** one journaled inbound MQTT message (MQTT_JOURNAL entry) */
export interface MqttJournalEntry {
  tsMs: bigint; // wall-clock ms since epoch
  qos: number;
  retain: number;
  msgid: number;
  topic: string;
  payload: Uint8Array;
}

/** one object-dictionary row (OD_LIST) — access 0 ro, 1 rw, 2 wo */
export interface OdEntry {
  index: number;
  sub: number;
  access: number;
  /** declared value length in bytes */
  len: number;
  name: string;
}

/** OD_READ result — type: 0 u8 1 u16 2 u32 3 u64 4 i32 5 str 6 bytes */
export interface OdValue {
  type: number;
  access: number;
  data: Uint8Array;
}

/** one migrate rule in a state.diff report.
    kind: 0 copy 1 transform 2 init 3 drop 4 deny 5 alias */
export interface DbgDiffRule {
  kind: number;
  sev: number;
  tid: number;
  aux: number;
  oldOff: bigint;
  oldLen: number;
  newOff: bigint;
  newLen: number;
  oldVal: Uint8Array;
  newVal: Uint8Array;
  oldName: string;
  newName: string;
}

/** post-migration report (DBG_STATE_DIFF) */
export interface DbgStateDiff {
  sameLayout: boolean;
  migStatus: number;
  rules: DbgDiffRule[];
}

export interface ProgStatus {
  uuid: string;
  name: string;
  state: number;
  cycles: bigint;
  lastFaultCode: number;
  forceCount: number;
  /** program-set generation (proto v2+; bumps on deploy/promote) */
  epoch?: bigint;
  /** proto-v2 program metadata (absent on v1 runtimes) */
  version?: string;
  faultTask?: number;
  faultCycle?: bigint;
  retainRestored?: number;
  retainDirtyBytes?: bigint;
  /** CLOCK_REALTIME ns when the active package was deployed */
  deployedAtNs?: bigint;
  swapStage?: number;
  quarantineLeft?: number;
  /** proto-v3 shadow tail (absent on older runtimes) */
  shadowState?: number;
  shadowCycles?: bigint;
  shadowMissed?: bigint;
  shadowDiffCount?: bigint;
  tasks: {
    name: string;
    state: number;
    periodNs: bigint;
    runs: bigint;
    /** release jitter count — starts after the ideal grid point;
        noise on non-RT kernels, kept for diagnostics only */
    late: bigint;
    faults: bigint;
    /** proto-v2 tail (stride-136 layouts only): missed releases —
        the real deadline-miss signal */
    overruns?: bigint;
    execMaxNs?: bigint;
    execAvgNs?: bigint;
    lastLateNs?: number;
  }[];
}

/** SHADOW_STATUS reply — loaded flag + TplcCtlShadowStatus fields */
export interface ShadowStatus {
  loaded: boolean;
  uuid?: string;
  name?: string;
  state?: number;
  cycles?: bigint;
  missed?: bigint;
  diffCount?: bigint;
  lastDiffCycle?: bigint;
  runs?: bigint;
}

/** SHADOW_COMPARE ring entry — one bounded differing byte-run */
export interface ShadowDiff {
  cycle: bigint;
  imgOff: bigint;
  len: number;
  active: Uint8Array;
  shadow: Uint8Array;
}

export interface RtStatus {
  uptimeS: number;
  progCount: number;
  runningCount: number;
  masterStatus: number;
  plcStatus: number;
  /** CLOCK_MONOTONIC ns heartbeats — staleness needs a local poll
      delta, the browser has no shared monotonic clock           */
  masterHbNs?: bigint;
  plcHbNs?: bigint;
  version?: string;
}

export interface RetainStatus {
  attached: boolean;
  dirty: boolean;
  /** bytes in the program's retain region */
  len: bigint;
  generation: bigint;
  flushes: bigint;
  restores: bigint;
  losses: bigint;
}

function u32(v: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, v, true);
  return b;
}

function u64(v: bigint | number): Uint8Array {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, BigInt(v), true);
  return b;
}

const cstr = (b: Uint8Array): string => {
  const n = b.indexOf(0);
  return new TextDecoder().decode(n < 0 ? b : b.subarray(0, n));
};

export class PlcCtl {
  private _ws?: PlcWs;

  constructor(
    public url = localStorage.getItem('tether.plc.ctlUrl') ?? location.origin,
    ws?: PlcWs,
  ) {
    this._ws = ws;
  }

  /** the shared /ws channel (ctl frames + JSON meta-ops). */
  get ws(): PlcWs {
    return (this._ws ??= new PlcWs(this.url));
  }

  async call(type: number, payload: Uint8Array = new Uint8Array()): Promise<CtlReply> {
    return this.ws.sendCtl(type, payload);
  }

  /** JSON meta-op on the same socket (compile/blocks/libsrc/pkgmap). */
  meta<T = unknown>(op: string, fields: Record<string, unknown> = {}): Promise<T> {
    return this.ws.meta<T>(op, fields);
  }

  /** subscribe to runtime events; returns an unsubscribe function. */
  events(onEvent: (e: CtlEvent) => void): () => void {
    return this.ws.onEvent(onEvent);
  }

  /**
   * Backend reachability — /health is a pure liveness probe: tplc
   * serve always answers 200 with body 'ok' (ctl socket up) or 'down'
   * (socket dead but meta-ops still work). Any other response — SPA
   * fallback HTML, proxy error page, non-2xx — is NOT our backend, so
   * the body is checked rather than mere HTTP success.
   */
  async health(): Promise<boolean> {
    try {
      const r = await fetch(`${this.url}/health`);
      if (!r.ok) return false;
      const body = (await r.text()).trim();
      return body === 'ok' || body === 'down';
    } catch {
      return false;
    }
  }

  async ping(): Promise<void> {
    await this.call(CTL.PING);
  }

  progStatus(): Promise<ProgStatus> {
    return this.call(CTL.PROG_STATUS).then((r) => {
      const d = new DataView(r.payload.buffer, r.payload.byteOffset);
      const taskCount = d.getUint32(84, true);
      /* the task array trails the versioned base struct: v1 = 104 B
         base/112 B stride, v2 = 296/136, v3 = 336/136 (shadow tail).
         Detect by exact reply length. */
      const lay = [
        { base: 336, stride: 136 },
        { base: 296, stride: 136 },
        { base: 104, stride: 112 },
      ].find((c) => r.payload.length === c.base + taskCount * c.stride) ?? {
        base: 104,
        stride: 112,
      };
      const tasks: ProgStatus['tasks'] = [];
      for (let i = 0; i < taskCount; i++) {
        const o = lay.base + i * lay.stride;
        tasks.push({
          name: cstr(r.payload.subarray(o, o + 64)),
          state: r.payload[o + 65]!,
          periodNs: d.getBigUint64(o + 72, true),
          runs: d.getBigUint64(o + 80, true),
          late: d.getBigUint64(o + 88, true),
          faults: d.getBigUint64(o + 96, true),
          /* proto-v2 task tail — present only on the 136-byte stride
             layouts (v1 replies end at faults) */
          ...(lay.stride >= 136
            ? {
                overruns: d.getBigUint64(o + 112, true),
                execMaxNs: d.getBigUint64(o + 120, true),
                execAvgNs: d.getBigUint64(o + 128, true),
                lastLateNs: d.getInt32(o + 108, true),
              }
            : {}),
        });
      }
      const v3 = lay.base === 336;
      return {
        uuid: [...r.payload.subarray(0, 16)].map((b) => b.toString(16).padStart(2, '0')).join(''),
        name: cstr(r.payload.subarray(16, 80)),
        state: r.payload[80]!,
        cycles: d.getBigUint64(88, true),
        lastFaultCode: d.getInt32(96, true),
        forceCount: d.getUint32(100, true),
        epoch: lay.base >= 296 ? d.getBigUint64(288, true) : undefined,
        version: lay.base >= 296 ? cstr(r.payload.subarray(168, 200)) : undefined,
        faultTask: lay.base >= 296 ? d.getUint32(200, true) : undefined,
        faultCycle: lay.base >= 296 ? d.getBigUint64(208, true) : undefined,
        retainRestored: lay.base >= 296 ? r.payload[216]! : undefined,
        retainDirtyBytes: lay.base >= 296 ? d.getBigUint64(224, true) : undefined,
        deployedAtNs: lay.base >= 296 ? d.getBigUint64(240, true) : undefined,
        swapStage: lay.base >= 296 ? r.payload[272]! : undefined,
        quarantineLeft: lay.base >= 296 ? d.getUint32(280, true) : undefined,
        shadowState: v3 ? r.payload[296]! : undefined,
        shadowCycles: v3 ? d.getBigUint64(304, true) : undefined,
        shadowMissed: v3 ? d.getBigUint64(312, true) : undefined,
        shadowDiffCount: v3 ? d.getBigUint64(320, true) : undefined,
        tasks,
      };
    });
  }

  rtStatus(): Promise<RtStatus> {
    return this.call(CTL.RT_STATUS).then((r) => {
      const d = new DataView(r.payload.buffer, r.payload.byteOffset);
      return {
        uptimeS: d.getUint32(4, true),
        progCount: d.getUint32(8, true),
        runningCount: d.getUint32(12, true),
        masterStatus: d.getUint32(16, true),
        plcStatus: d.getUint32(20, true),
        masterHbNs: r.payload.length >= 40 ? d.getBigUint64(24, true) : undefined,
        plcHbNs: r.payload.length >= 40 ? d.getBigUint64(32, true) : undefined,
        version: r.payload.length >= 104 ? cstr(r.payload.subarray(40, 104)) : undefined,
      };
    });
  }

  progStart(): Promise<CtlReply> {
    return this.call(CTL.PROG_START);
  }

  progStop(): Promise<CtlReply> {
    return this.call(CTL.PROG_STOP);
  }

  /**
   * Load a stored package (by 16-byte uuid hex from DEPLOY_COMMIT, or a
   * `packages_dir` path) as the program — lands STOPPED; PROG_START runs
   * it. Rejected while a program is RUNNING (stop first).
   */
  progPrepare(uuidHex: string): Promise<CtlReply> {
    const b = new Uint8Array(16);
    for (let i = 0; i < 16; i++) b[i] = parseInt(uuidHex.slice(i * 2, i * 2 + 2), 16);
    return this.call(CTL.PROG_PREPARE, b);
  }

  taskSuspend(idx: number): Promise<CtlReply> {
    return this.call(CTL.TASK_SUSPEND, u32(idx));
  }

  taskResume(idx: number): Promise<CtlReply> {
    return this.call(CTL.TASK_RESUME, u32(idx));
  }

  taskStep(idx: number, n = 1): Promise<CtlReply> {
    const p = new Uint8Array(8);
    const d = new DataView(p.buffer);
    d.setUint32(0, idx, true);
    d.setUint32(4, n, true);
    return this.call(CTL.TASK_STEP, p);
  }

  /** qualified name → placement. Errors -410 (not found) / -416 (no map). */
  dbgResolve(name: string): Promise<DbgSym> {
    const nb = new TextEncoder().encode(name);
    const p = new Uint8Array(2 + nb.length);
    new DataView(p.buffer).setUint16(0, nb.length, true);
    p.set(nb, 2);
    return this.call(CTL.DBG_RESOLVE, p).then((r) => {
      const d = new DataView(r.payload.buffer, r.payload.byteOffset);
      return {
        uuid: [...r.payload.subarray(0, 16)].map((b) => b.toString(16).padStart(2, '0')).join(''),
        symIdx: d.getUint32(16, true),
        kind: r.payload[20]!,
        flags: r.payload[21]!,
        region: r.payload[22]!,
        access: r.payload[23]!,
        typeRef: d.getUint32(24, true),
        offset: d.getBigUint64(28, true),
        size: d.getUint32(36, true),
      };
    });
  }

  /** cycle-consistent read of the program blob.
      sel 0 = active (default), 1 = shadow blob (read-only). */
  dbgRead(offset: bigint | number, len: number, sel = 0): Promise<Uint8Array> {
    const p = new Uint8Array(sel ? 13 : 12);
    const d = new DataView(p.buffer);
    d.setBigUint64(0, BigInt(offset), true);
    d.setUint32(8, len, true);
    if (sel) p[12] = sel;
    return this.call(CTL.DBG_READ, p).then((r) => r.payload);
  }

  /** process-image dimensions from the live header — the deploy map's
      `image in/out` can be smaller than a guessed size, and IMAGE_READ
      range-checks against the real region. */
  imageStats(): Promise<{ inSize: number; outSize: number }> {
    return this.call(CTL.IMAGE_STATS).then((r) => {
      const d = new DataView(r.payload.buffer, r.payload.byteOffset);
      return {
        inSize: Number(d.getBigUint64(56, true)),
        outSize: Number(d.getBigUint64(64, true)),
      };
    });
  }

  /** raw process-image bytes. region 0 = %I, 1 = %Q; `off`/`len` are
      image byte offsets. */
  imageRead(region: 0 | 1, off: number, len: number): Promise<Uint8Array> {
    const p = new Uint8Array(13);
    const d = new DataView(p.buffer);
    p[0] = region;
    d.setBigUint64(1, BigInt(off), true);
    d.setUint32(9, len, true);
    return this.call(CTL.IMAGE_READ, p).then((r) => r.payload);
  }

  /** one-shot write at the next task boundary (no force semantics). */
  dbgWrite(offset: bigint | number, bytes: Uint8Array): Promise<CtlReply> {
    const p = new Uint8Array(12 + bytes.length);
    const d = new DataView(p.buffer);
    d.setBigUint64(0, BigInt(offset), true);
    d.setUint32(8, bytes.length, true);
    p.set(bytes, 12);
    return this.call(CTL.DBG_WRITE, p);
  }

  /** persistent override at every boundary until cleared → handle.
      mask (same length) limits the override to the marked bits;
      omitted = full overwrite. */
  dbgForce(offset: bigint | number, bytes: Uint8Array, mask?: Uint8Array): Promise<number> {
    const p = new Uint8Array(12 + bytes.length + (mask?.length ?? 0));
    const d = new DataView(p.buffer);
    d.setBigUint64(0, BigInt(offset), true);
    d.setUint32(8, bytes.length, true);
    p.set(bytes, 12);
    if (mask) p.set(mask, 12 + bytes.length);
    return this.call(CTL.DBG_FORCE, p).then((r) =>
      new DataView(r.payload.buffer, r.payload.byteOffset).getUint32(0, true),
    );
  }

  dbgForceList(): Promise<DbgForce[]> {
    return this.call(CTL.DBG_FORCE_LIST).then((r) => {
      const d = new DataView(r.payload.buffer, r.payload.byteOffset);
      const n = d.getUint32(0, true);
      const out: DbgForce[] = [];
      let o = 4;
      for (let i = 0; i < n; i++) {
        const handle = d.getUint32(o, true);
        const offset = d.getBigUint64(o + 4, true);
        const len = d.getUint32(o + 12, true);
        out.push({
          handle,
          offset,
          bytes: r.payload.slice(o + 16, o + 16 + len),
          mask: r.payload.slice(o + 16 + len, o + 16 + 2 * len),
        });
        o += 16 + 2 * len;
      }
      return out;
    });
  }

  /** clear one handle, or all when omitted (0xFFFFFFFF). */
  dbgForceClear(handle = 0xffffffff): Promise<CtlReply> {
    return this.call(CTL.DBG_FORCE_CLEAR, u32(handle));
  }

  /** arm a conditional suspend: len∈{1,2,4,8}, cmp 0..5 → handle. */
  dbgBreak(
    taskIdx: number,
    offset: bigint | number,
    len: number,
    cmp: number,
    value: bigint | number,
  ): Promise<number> {
    const p = new Uint8Array(28);
    const d = new DataView(p.buffer);
    d.setUint32(0, taskIdx, true);
    d.setBigUint64(4, BigInt(offset), true);
    d.setUint32(12, len, true);
    d.setUint8(16, cmp);
    d.setBigUint64(20, BigInt(value), true);
    return this.call(CTL.DBG_BREAK, p).then((r) =>
      new DataView(r.payload.buffer, r.payload.byteOffset).getUint32(0, true),
    );
  }

  /** capture trigger: same payload; freezes the recorder on hit. */
  dbgCapture(
    taskIdx: number,
    offset: bigint | number,
    len: number,
    cmp: number,
    value: bigint | number,
  ): Promise<number> {
    const p = new Uint8Array(28);
    const d = new DataView(p.buffer);
    d.setUint32(0, taskIdx, true);
    d.setBigUint64(4, BigInt(offset), true);
    d.setUint32(12, len, true);
    d.setUint8(16, cmp);
    d.setBigUint64(20, BigInt(value), true);
    return this.call(CTL.DBG_CAPTURE, p).then((r) =>
      new DataView(r.payload.buffer, r.payload.byteOffset).getUint32(0, true),
    );
  }

  /** expression trigger: paths resolve via SMAP at arm time;
      capture=true freezes the recorder on true, else suspends. */
  dbgBreakExpr(taskIdx: number, expr: string, capture = false): Promise<number> {
    const enc = new TextEncoder().encode(expr);
    const p = new Uint8Array(6 + enc.length);
    const d = new DataView(p.buffer);
    d.setUint32(0, taskIdx, true);
    d.setUint16(4, enc.length, true);
    p.set(enc, 6);
    return this.call(capture ? CTL.DBG_CAPTURE_EXPR : CTL.DBG_BREAK_EXPR, p).then((r) =>
      new DataView(r.payload.buffer, r.payload.byteOffset).getUint32(0, true),
    );
  }

  dbgBreakList(): Promise<DbgBreak[]> {
    return this.call(CTL.DBG_BREAK_LIST).then((r) => {
      const d = new DataView(r.payload.buffer, r.payload.byteOffset);
      const n = d.getUint32(0, true);
      const out: DbgBreak[] = [];
      let o = 4;
      const dec = new TextDecoder();
      for (let i = 0; i < n; i++) {
        const row: DbgBreak = {
          handle: d.getUint32(o, true),
          taskIdx: d.getUint32(o + 4, true),
          offset: d.getBigUint64(o + 8, true),
          len: d.getUint32(o + 16, true),
          cmp: r.payload[o + 20]!,
          kind: r.payload[o + 21]!,
          stale: r.payload[o + 22] !== 0,
          value: d.getBigUint64(o + 24, true),
          hits: d.getBigUint64(o + 32, true),
        };
        o += 40;
        /* trailing {u16 slen, char src[slen]} — expression source
           text; absent in replies from older daemons */
        if (o + 2 <= r.payload.length) {
          const slen = d.getUint16(o, true);
          o += 2;
          if (o + slen <= r.payload.length) {
            if (slen > 0) row.src = dec.decode(r.payload.slice(o, o + slen));
            o += slen;
          } else {
            break; /* desynced — stop parsing rows */
          }
        }
        out.push(row);
      }
      return out;
    });
  }

  dbgBreakClear(handle = 0xffffffff): Promise<CtlReply> {
    return this.call(CTL.DBG_BREAK_CLEAR, u32(handle));
  }

  /** what the last committed swap's migrate rules did */
  dbgStateDiff(): Promise<DbgStateDiff> {
    return this.call(CTL.DBG_STATE_DIFF).then((r) => {
      const d = new DataView(r.payload.buffer, r.payload.byteOffset);
      const p = r.payload;
      const rules: DbgDiffRule[] = [];
      let o = 8;
      const n = d.getUint32(4, true);
      const td = new TextDecoder();
      for (let i = 0; i < n; i++) {
        const rule: DbgDiffRule = {
          kind: p[o]!,
          sev: p[o + 1]!,
          tid: d.getUint16(o + 2, true),
          aux: d.getUint32(o + 4, true),
          oldOff: d.getBigUint64(o + 8, true),
          oldLen: d.getUint32(o + 16, true),
          newOff: d.getBigUint64(o + 24, true),
          newLen: d.getUint32(o + 32, true),
          oldVal: p.slice(o + 44, o + 44 + p[o + 40]!),
          newVal: p.slice(o + 52, o + 52 + p[o + 41]!),
          oldName: '',
          newName: '',
        };
        o += 60;
        const ol = d.getUint16(o, true);
        o += 2;
        rule.oldName = td.decode(p.subarray(o, o + ol));
        o += ol;
        const nl = d.getUint16(o, true);
        o += 2;
        rule.newName = td.decode(p.subarray(o, o + nl));
        o += nl;
        rules.push(rule);
      }
      return {
        sameLayout: p[0] !== 0,
        migStatus: p[1]!,
        rules,
      };
    });
  }

  /** arm the flight recorder: ≤8 channels, per-ch len ≤8, Σlen ≤64.
      nofreeze keeps recording through faults (default freezes on fault). */
  dbgTraceConf(chs: { offset: bigint | number; len: number }[], nofreeze = false): Promise<number> {
    const p = new Uint8Array(8 + chs.length * 16);
    const d = new DataView(p.buffer);
    d.setUint32(0, chs.length, true);
    d.setUint32(4, nofreeze ? 1 : 0, true);
    chs.forEach((c, i) => {
      d.setBigUint64(8 + i * 16, BigInt(c.offset), true);
      d.setUint32(8 + i * 16 + 8, c.len, true);
    });
    return this.call(CTL.TRACE_CONF, p).then((r) =>
      new DataView(r.payload.buffer, r.payload.byteOffset).getUint32(0, true),
    );
  }

  dbgTraceStatus(): Promise<DbgTraceStatus> {
    return this.call(CTL.TRACE_STATUS).then((r) => {
      const d = new DataView(r.payload.buffer, r.payload.byteOffset);
      return {
        channels: d.getUint32(0, true),
        frameLen: d.getUint32(4, true),
        written: d.getBigUint64(8, true),
        avail: d.getBigUint64(16, true),
        frozen: r.payload.length >= 28 && (d.getUint32(24, true) & 1) !== 0,
      };
    });
  }

  /** frames with seq ≥ fromSeq still in the ring; ≤512 per call. */
  dbgTraceRead(
    fromSeq: bigint | number,
    max = 256,
  ): Promise<{ first: bigint; frameLen: number; frames: DbgTraceFrame[] }> {
    const p = new Uint8Array(12);
    const d = new DataView(p.buffer);
    d.setBigUint64(0, BigInt(fromSeq), true);
    d.setUint32(8, max, true);
    return this.call(CTL.TRACE_READ, p).then((r) => {
      const dv = new DataView(r.payload.buffer, r.payload.byteOffset);
      const n = dv.getUint32(8, true);
      const frameLen = dv.getUint32(12, true);
      const frames: DbgTraceFrame[] = [];
      let o = 16;
      for (let i = 0; i < n; i++) {
        frames.push({
          seq: dv.getBigUint64(o, true),
          ts: dv.getBigUint64(o + 8, true),
          data: r.payload.slice(o + 16, o + 16 + frameLen),
        });
        o += 16 + frameLen;
      }
      return { first: dv.getBigUint64(0, true), frameLen, frames };
    });
  }

  dbgTraceClear(): Promise<CtlReply> {
    return this.call(CTL.TRACE_CLEAR);
  }

  /** register a watch set (≤16 items, Σlen ≤ 512). Items with a
      name resolve through the symmap and re-resolve after a swap;
      nameless offset items go stale on swap. */
  dbgWatchAdd(items: { offset: bigint | number; len: number; name?: string }[]): Promise<number> {
    const enc = new TextEncoder();
    const names = items.map((c) => enc.encode(c.name ?? ''));
    const size = 8 + items.reduce((s, c, i) => s + 14 + names[i]!.length, 0);
    const p = new Uint8Array(size);
    const d = new DataView(p.buffer);
    d.setUint32(0, items.length, true);
    let o = 8;
    items.forEach((c, i) => {
      const nm = names[i]!;
      d.setBigUint64(o, BigInt(c.offset), true);
      d.setUint32(o + 8, c.len, true);
      d.setUint16(o + 12, nm.length, true);
      p.set(nm, o + 14);
      o += 14 + nm.length;
    });
    return this.call(CTL.DBG_WATCH_ADD, p).then((r) =>
      new DataView(r.payload.buffer, r.payload.byteOffset).getUint32(0, true),
    );
  }

  /** one-shot boundary-consistent read of a watch set. */
  dbgWatchGet(handle: number): Promise<Uint8Array[]> {
    return this.call(CTL.DBG_WATCH_GET, u32(handle)).then((r) => {
      const d = new DataView(r.payload.buffer, r.payload.byteOffset);
      const n = d.getUint32(0, true);
      const out: Uint8Array[] = [];
      let o = 4;
      for (let i = 0; i < n; i++) {
        const l = d.getUint32(o, true);
        out.push(r.payload.slice(o + 4, o + 4 + l));
        o += 4 + l;
      }
      return out;
    });
  }

  /** arm/disarm a ≤50 Hz EV_DBG_WATCH push for a watch set. */
  dbgWatchStream(handle: number, rateHz: number): Promise<CtlReply> {
    const p = new Uint8Array(8);
    const d = new DataView(p.buffer);
    d.setUint32(0, handle, true);
    d.setUint32(4, rateHz, true);
    return this.call(CTL.DBG_WATCH_STREAM, p);
  }

  /** drop one watch, or all when omitted (0xFFFFFFFF). */
  dbgWatchRemove(handle = 0xffffffff): Promise<CtlReply> {
    return this.call(CTL.DBG_WATCH_REMOVE, u32(handle));
  }

  dbgWatchList(): Promise<DbgWatchEntry[]> {
    return this.call(CTL.DBG_WATCH_LIST).then((r) => {
      const d = new DataView(r.payload.buffer, r.payload.byteOffset);
      const n = d.getUint32(0, true);
      const out: DbgWatchEntry[] = [];
      let o = 4;
      const rowSize = n > 0 ? (r.payload.length - 4) / n : 16;
      for (let i = 0; i < n; i++) {
        out.push({
          handle: d.getUint32(o, true),
          items: d.getUint32(o + 4, true),
          rateHz: d.getUint32(o + 8, true),
          totalLen: d.getUint32(o + 12, true),
          stale: rowSize >= 20 ? d.getUint32(o + 16, true) : 0,
        });
        o += rowSize;
      }
      return out;
    });
  }

  dbgState(): Promise<DbgState> {
    return this.call(CTL.DBG_STATE).then((r) => {
      const d = new DataView(r.payload.buffer, r.payload.byteOffset);
      return {
        uuid: [...r.payload.subarray(0, 16)].map((b) => b.toString(16).padStart(2, '0')).join(''),
        blobSize: d.getBigUint64(16, true),
        retainOff: d.getBigUint64(24, true),
        retainLen: d.getBigUint64(32, true),
        symCount: d.getUint32(40, true),
      };
    });
  }

  progSwap(uuidHex: string): Promise<CtlReply> {
    const uuid = new Uint8Array(16);
    for (let i = 0; i < 16; i++) uuid[i] = parseInt(uuidHex.slice(i * 2, i * 2 + 2), 16);
    return this.call(CTL.PROG_SWAP, uuid);
  }

  progRollback(): Promise<CtlReply> {
    return this.call(CTL.PROG_ROLLBACK);
  }

  /* ---- shadow run (doc 19) --------------------------------------- */

  /** load a deployed package as the shadow candidate → uuid + loaded */
  shadowLoad(uuidHex: string): Promise<{ uuid: string }> {
    const uuid = new Uint8Array(16);
    for (let i = 0; i < 16; i++) uuid[i] = parseInt(uuidHex.slice(i * 2, i * 2 + 2), 16);
    return this.call(CTL.SHADOW_LOAD, uuid).then((r) => ({
      uuid: [...r.payload.subarray(1, 17)].map((b) => b.toString(16).padStart(2, '0')).join(''),
    }));
  }

  shadowStatus(): Promise<ShadowStatus> {
    return this.call(CTL.SHADOW_STATUS).then((r) => {
      if (r.payload.length <= 1) return { loaded: false };
      const d = new DataView(r.payload.buffer, r.payload.byteOffset);
      return {
        loaded: true,
        uuid: [...r.payload.subarray(0, 16)].map((b) => b.toString(16).padStart(2, '0')).join(''),
        name: cstr(r.payload.subarray(16, 80)),
        state: r.payload[80]!,
        cycles: d.getBigUint64(88, true),
        missed: d.getBigUint64(96, true),
        diffCount: d.getBigUint64(104, true),
        lastDiffCycle: d.getBigUint64(112, true),
        runs: d.getBigUint64(120, true),
      };
    });
  }

  /** newest %Q diffs (bounded byte runs, ≤ max entries) */
  shadowCompare(max = 64): Promise<ShadowDiff[]> {
    return this.call(CTL.SHADOW_COMPARE, u32(max)).then((r) => {
      const d = new DataView(r.payload.buffer, r.payload.byteOffset);
      const n = r.payload.length >= 4 ? d.getUint32(0, true) : 0;
      const out: ShadowDiff[] = [];
      for (let i = 0; i < n && 4 + (i + 1) * 84 <= r.payload.length; i++) {
        const o = 4 + i * 84;
        const len = d.getUint32(o + 16, true);
        out.push({
          cycle: d.getBigUint64(o, true),
          imgOff: d.getBigUint64(o + 8, true),
          len,
          active: r.payload.slice(o + 20, o + 20 + Math.min(len, 32)),
          shadow: r.payload.slice(o + 52, o + 52 + Math.min(len, 32)),
        });
      }
      return out;
    });
  }

  /** adopt the shadow as the active program → uuid + new epoch */
  shadowPromote(): Promise<{ uuid: string; epoch: bigint }> {
    return this.call(CTL.SHADOW_PROMOTE).then((r) => {
      const d = new DataView(r.payload.buffer, r.payload.byteOffset);
      return {
        uuid: [...r.payload.subarray(0, 16)].map((b) => b.toString(16).padStart(2, '0')).join(''),
        epoch: d.getBigUint64(16, true),
      };
    });
  }

  shadowDrop(): Promise<CtlReply> {
    return this.call(CTL.SHADOW_DROP);
  }

  /** re-run the active→shadow migration → out_status + first_error */
  shadowReset(): Promise<{ outStatus: number; firstErr: number }> {
    return this.call(CTL.SHADOW_RESET).then((r) => {
      const d = new DataView(r.payload.buffer, r.payload.byteOffset);
      return {
        outStatus: d.getUint32(0, true),
        firstErr: d.getUint32(4, true),
      };
    });
  }

  retainStatus(): Promise<RetainStatus> {
    return this.call(CTL.RETAIN_STATUS).then((r) => {
      const d = new DataView(r.payload.buffer, r.payload.byteOffset);
      return {
        attached: r.payload[0] === 1,
        dirty: r.payload[1] === 1,
        len: d.getBigUint64(4, true),
        generation: d.getBigUint64(12, true),
        flushes: d.getBigUint64(20, true),
        restores: d.getBigUint64(28, true),
        losses: d.getBigUint64(36, true),
      };
    });
  }

  retainFlush(): Promise<CtlReply> {
    return this.call(CTL.RETAIN_FLUSH);
  }

  retainClear(): Promise<CtlReply> {
    return this.call(CTL.RETAIN_CLEAR);
  }

  /** raw bytes of the running program's retain region. */
  retainDump(): Promise<Uint8Array> {
    return this.call(CTL.RETAIN_DUMP).then((r) => r.payload);
  }

  /** durable audit journal tail — newest `n` lines (≤256). */
  journalTail(n = 50): Promise<string[]> {
    const p = u32(n);
    return this.call(CTL.JOURNAL_TAIL, p).then((r) => {
      const d = new DataView(r.payload.buffer, r.payload.byteOffset);
      const count = d.getUint32(0, true);
      const out: string[] = [];
      let o = 4;
      for (let i = 0; i < count; i++) {
        const l = d.getUint16(o, true);
        out.push(new TextDecoder().decode(r.payload.subarray(o + 2, o + 2 + l)));
        o += 2 + l;
      }
      return out;
    });
  }

  /** object-dictionary listing (index/sub/access/len/name rows). */
  odList(): Promise<OdEntry[]> {
    return this.call(CTL.OD_LIST).then((r) => {
      const d = new DataView(r.payload.buffer, r.payload.byteOffset);
      const n = d.getUint32(0, true);
      const out: OdEntry[] = [];
      let o = 4;
      for (let i = 0; i < n; i++) {
        const index = d.getUint16(o, true);
        const sub = r.payload[o + 2]!;
        const access = r.payload[o + 3]!;
        const len = d.getUint16(o + 4, true);
        const nlen = d.getUint16(o + 6, true);
        const name = new TextDecoder().decode(r.payload.subarray(o + 8, o + 8 + nlen));
        out.push({ index, sub, access, len, name });
        o += 8 + nlen;
      }
      return out;
    });
  }

  /** read one OD object → {type, access, data}. */
  odRead(index: number, sub: number): Promise<OdValue> {
    const p = new Uint8Array(4);
    const d = new DataView(p.buffer);
    d.setUint16(0, index, true);
    p[2] = sub;
    return this.call(CTL.OD_READ, p).then((r) => {
      const dv = new DataView(r.payload.buffer, r.payload.byteOffset);
      const len = dv.getUint16(2, true);
      return {
        type: r.payload[0]!,
        access: r.payload[1]!,
        data: r.payload.slice(4, 4 + len),
      };
    });
  }

  /** write one OD object (rw/wo only); resolves false on refusal. */
  async odWrite(index: number, sub: number, data: Uint8Array): Promise<boolean> {
    /* wire: {u16 index, u8 sub, u8 pad, u32 len, u8 data[]} — the
       runtime validates an 8-byte header before the payload */
    const p = new Uint8Array(8 + data.length);
    const d = new DataView(p.buffer);
    d.setUint16(0, index, true);
    p[2] = sub;
    d.setUint32(4, data.length, true);
    p.set(data, 8);
    const r = await this.call(CTL.OD_WRITE, p);
    return r.payload.length > 0 && r.payload[0] === 1;
  }

  /** deploy-map (I/O binding) section bytes of the loaded package. */
  mapGet(): Promise<Uint8Array> {
    return this.call(CTL.MAP_GET).then((r) => r.payload);
  }

  /** Deploy a .tplc package: BEGIN{size,sha256,mode} → CHUNKs → COMMIT. */
  async deploy(pkg: Uint8Array, mode = 0, onProgress?: (frac: number) => void): Promise<string> {
    const sha = new Uint8Array(await crypto.subtle.digest('SHA-256', pkg as BufferSource));
    const begin = new Uint8Array(41);
    begin.set(u64(pkg.length), 0);
    begin.set(sha, 8);
    begin[40] = mode;
    let r1: CtlReply;
    try {
      r1 = await this.call(CTL.DEPLOY_BEGIN, begin);
    } catch (e) {
      /* a previous client that died mid-upload leaves the slot occupied —
         abort it once and retry rather than failing every deploy       */
      if (e instanceof CtlError && /in progress/.test(e.message)) {
        await this.call(CTL.DEPLOY_ABORT).catch(() => {});
        r1 = await this.call(CTL.DEPLOY_BEGIN, begin);
      } else {
        throw e;
      }
    }
    const d1 = new DataView(r1.payload.buffer, r1.payload.byteOffset);
    const upid = d1.getBigUint64(0, true);
    let maxc = d1.getUint32(8, true);
    if (maxc === 0 || maxc > 48 * 1024) maxc = 48 * 1024;
    try {
      /* the runtime meters mutating ctl ops (20/s sustained, burst 40)
         and DEPLOY_CHUNK spends a token — a package over ~1.9 MB would
         413 mid-upload. Pace chunks under the sustained rate and back
         off+retry if a throttle still lands. */
      for (let off = 0; off < pkg.length; off += maxc) {
        const n = Math.min(maxc, pkg.length - off);
        const frame_ = new Uint8Array(16 + n);
        frame_.set(u64(upid), 0);
        frame_.set(u64(off), 8);
        frame_.set(pkg.subarray(off, off + n), 16);
        for (let attempt = 0; ; attempt++) {
          try {
            await this.call(CTL.DEPLOY_CHUNK, frame_);
            break;
          } catch (e) {
            if (!(e instanceof CtlError && e.code === -413 && attempt < 4)) throw e;
            await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
          }
        }
        onProgress?.((off + n) / pkg.length);
        await new Promise((r) => setTimeout(r, 55));
      }
      const r3 = await this.call(CTL.DEPLOY_COMMIT, u64(upid));
      return [...r3.payload.subarray(1, 17)].map((b) => b.toString(16).padStart(2, '0')).join('');
    } catch (e) {
      /* don't leave the runtime's single upload slot occupied */
      await this.call(CTL.DEPLOY_ABORT, u64(upid)).catch(() => {});
      throw e;
    }
  }

  // ---- event log (0x0F0x) --------------------------------------------

  /** live alarm journal entries, oldest slot order. cap ≤ 128. */
  evlogList(cap = 128): Promise<EvlogInfo[]> {
    const p = u32(cap);
    return this.call(CTL.EVTLOG_LIST, p).then((r) => {
      const d = new DataView(r.payload.buffer, r.payload.byteOffset);
      const n = d.getUint32(4, true); // second u32 = entries shown
      const out: EvlogInfo[] = [];
      let o = 8;
      for (let i = 0; i < n && o + 49 <= r.payload.length; i++) {
        const tl = r.payload[o + 48] ?? 0;
        out.push({
          id: d.getUint32(o, true),
          cls: d.getUint32(o + 4, true),
          eventId: d.getUint32(o + 8, true),
          severity: d.getUint32(o + 12, true),
          state: d.getUint32(o + 16, true),
          args: d.getUint32(o + 20, true),
          raisedNs: d.getBigUint64(o + 28, true),
          clearedNs: d.getBigUint64(o + 36, true),
          confirmedNs: d.getBigUint64(o + 44, true),
          text: new TextDecoder().decode(r.payload.subarray(o + 49, o + 49 + tl)),
        });
        o += 49 + tl;
      }
      return out;
    });
  }

  /** single journal entry by id; throws CtlError when unknown. */
  evlogQuery(id: number): Promise<EvlogInfo> {
    return this.call(CTL.EVTLOG_QUERY, u32(id)).then((r) => {
      const d = new DataView(r.payload.buffer, r.payload.byteOffset);
      const tl = r.payload[48] ?? 0;
      return {
        id: d.getUint32(0, true),
        cls: d.getUint32(4, true),
        eventId: d.getUint32(8, true),
        severity: d.getUint32(12, true),
        state: d.getUint32(16, true),
        args: d.getUint32(20, true),
        raisedNs: d.getBigUint64(28, true),
        clearedNs: d.getBigUint64(36, true),
        confirmedNs: d.getBigUint64(44, true),
        text: new TextDecoder().decode(r.payload.subarray(49, 49 + tl)),
      };
    });
  }

  evlogStats(): Promise<EvlogStats> {
    return this.call(CTL.EVTLOG_STATS).then((r) => {
      const d = new DataView(r.payload.buffer, r.payload.byteOffset);
      return {
        live: d.getUint32(0, true),
        raised: d.getUint32(4, true),
        cleared: d.getUint32(8, true),
        confirmed: d.getUint32(12, true),
        dropped: d.getUint32(16, true),
      };
    });
  }

  /** append-only transition history, oldest→newest, ≤512 records. */
  evlogHistory(cap = 64): Promise<EvlogRecord[]> {
    return this.call(CTL.EVTLOG_HISTORY, u32(cap)).then((r) => {
      const d = new DataView(r.payload.buffer, r.payload.byteOffset);
      const n = d.getUint32(0, true);
      const out: EvlogRecord[] = [];
      let o = 4;
      for (let i = 0; i < n && o + 29 <= r.payload.length; i++) {
        const tl = r.payload[o + 28] ?? 0;
        out.push({
          tsNs: d.getBigUint64(o, true),
          journalId: d.getUint32(o + 8, true),
          cls: d.getUint32(o + 12, true),
          eventId: d.getUint32(o + 16, true),
          severity: d.getUint32(o + 20, true),
          state: d.getUint32(o + 24, true),
          text: new TextDecoder().decode(r.payload.subarray(o + 29, o + 29 + tl)),
        });
        o += 29 + tl;
      }
      return out;
    });
  }

  /** acknowledge/confirm a live alarm (engineer role). */
  evlogConfirm(id: number): Promise<CtlReply> {
    return this.call(CTL.EVTLOG_CONFIRM, u32(id));
  }

  // ---- historian (0x0F1x) --------------------------------------------

  /** arm the flight-recorder ring with named symmap channels.
      ≤8 names, each resolved via the package symbol map; a zero
      width takes the symbol's natural size (≤8 B, frame ≤64 B). */
  histConf(names: string[]): Promise<number> {
    let total = 4;
    for (const nm of names) total += 2 + nm.length + 8;
    const p = new Uint8Array(total);
    const d = new DataView(p.buffer);
    d.setUint32(0, names.length, true);
    let o = 4;
    for (const nm of names) {
      const nb = new TextEncoder().encode(nm);
      d.setUint16(o, nb.length, true);
      o += 2;
      p.set(nb, o);
      o += nb.length;
      d.setUint32(o, 0, true);
      o += 4; // len 0 = natural width
      d.setUint32(o, 0, true);
      o += 4; // pad
    }
    return this.call(CTL.HIST_CONF, p).then((r) =>
      new DataView(r.payload.buffer, r.payload.byteOffset).getUint32(0, true),
    );
  }

  histList(): Promise<HistChannel[]> {
    return this.call(CTL.HIST_LIST).then((r) => {
      const d = new DataView(r.payload.buffer, r.payload.byteOffset);
      const n = d.getUint32(0, true);
      const out: HistChannel[] = [];
      let o = 4;
      for (let i = 0; i < n && o + 2 <= r.payload.length; i++) {
        const nl = d.getUint16(o, true);
        o += 2;
        if (o + nl + 12 > r.payload.length) break;
        out.push({
          name: new TextDecoder().decode(r.payload.subarray(o, o + nl)),
          off: d.getBigUint64(o + nl, true),
          len: d.getUint32(o + nl + 8, true),
        });
        o += nl + 12;
      }
      return out;
    });
  }

  // ---- mqtt journal (0x0F2x) ------------------------------------------

  /** allocated MQTT broker connections + journal depths.  Empty
      array when the runtime has no MQTT connections (feature
      compiled out or program never connected). */
  mqttStatus(): Promise<MqttConn[]> {
    return this.call(CTL.MQTT_STATUS).then((r) => {
      const d = new DataView(r.payload.buffer, r.payload.byteOffset);
      const n = d.getUint32(0, true);
      const out: MqttConn[] = [];
      let o = 4;
      const dec = new TextDecoder();
      for (let i = 0; i < n && o + 32 <= r.payload.length; i++) {
        const handle = d.getUint32(o, true);
        const state = d.getUint32(o + 4, true);
        const journalCount = d.getUint32(o + 8, true);
        const port = d.getUint32(o + 12, true);
        const transport = d.getUint32(o + 16, true);
        const tls = d.getUint32(o + 20, true);
        const mqttVersion = d.getUint32(o + 24, true);
        o += 28;
        const hl = d.getUint16(o, true);
        o += 2;
        if (o + hl + 2 > r.payload.length) break;
        const host = dec.decode(r.payload.subarray(o, o + hl));
        o += hl;
        const cl = d.getUint16(o, true);
        o += 2;
        if (o + cl > r.payload.length) break;
        const clientId = dec.decode(r.payload.subarray(o, o + cl));
        o += cl;
        out.push({
          handle,
          state,
          journalCount,
          port,
          transport,
          tls,
          mqttVersion,
          host,
          clientId,
        });
      }
      return out;
    });
  }

  /** inbound-message journal for one connection, oldest→newest.
      idx = first logical index (0 = oldest retained), max ≤ 64. */
  mqttJournal(
    handle: number,
    idx = 0,
    max = 64,
  ): Promise<{ total: number; entries: MqttJournalEntry[] }> {
    const p = new Uint8Array(12);
    const d = new DataView(p.buffer);
    d.setUint32(0, handle, true);
    d.setUint32(4, idx, true);
    d.setUint32(8, max, true);
    return this.call(CTL.MQTT_JOURNAL, p).then((r) => {
      const dv = new DataView(r.payload.buffer, r.payload.byteOffset);
      const total = dv.getInt32(0, true);
      const n = dv.getUint32(4, true);
      const dec = new TextDecoder();
      const entries: MqttJournalEntry[] = [];
      let o = 8;
      for (let i = 0; i < n && o + 30 <= r.payload.length; i++) {
        const tsMs = dv.getBigUint64(o, true);
        const qos = dv.getUint32(o + 8, true);
        const retain = dv.getUint32(o + 12, true);
        const msgid = dv.getUint32(o + 16, true);
        const tl = dv.getUint16(o + 20, true);
        if (o + 22 + tl + 4 > r.payload.length) break;
        const topic = dec.decode(r.payload.subarray(o + 22, o + 22 + tl));
        let q = o + 22 + tl;
        const plen = dv.getUint32(q, true);
        q += 4;
        if (q + plen > r.payload.length) break;
        entries.push({
          tsMs,
          qos,
          retain,
          msgid,
          topic,
          payload: r.payload.slice(q, q + plen),
        });
        o = q + plen;
      }
      return { total, entries };
    });
  }
}
