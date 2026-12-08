/** composition layer: event/alarm formatting, historian trends and process-image polling. */
import { CtlError, ctlErrText, HistChannel } from '../ctl';
import { codecsForSize, defaultCodec, type ScalarCodec } from '../typedval';
import type { TetherPlcIde } from '../plc-ide';

export class EventsCtl {
  constructor(private host: TetherPlcIde) {}

  readonly SEV_NAMES = ['verbose', 'info', 'warning', 'error', 'critical'];
  readonly EV_STATE = ['?', 'raised', 'cleared', 'confirmed'];

  sevName(sev: number): string {
    return this.SEV_NAMES[sev] ?? `sev${sev}`;
  }

  evStateName(st: number): string {
    return this.EV_STATE[st] ?? `st${st}`;
  }

  fmtNs(ns: bigint): string {
    const ms = Number(ns / 1000000n);
    const s = Math.floor(ms / 1000);
    const m = Math.floor(s / 60);
    const h = Math.floor(m / 60);
    const pad = (v: number) => String(v).padStart(2, '0');
    return `${pad(h)}:${pad(m % 60)}:${pad(s % 60)}.${String(ms % 1000).padStart(3, '0')}`;
  }

  confirmAlarm = async (id: number): Promise<void> => {
    await this.host.deployCtl.ctlOp(`ack #${id}`, () => this.host.ctl.evlogConfirm(id));
    void this.host.deployCtl.refreshCtl();
  };

  armHist = async (): Promise<void> => {
    const names = this.host.histNamesInput
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 8);
    if (!names.length) {
      this.host.flash('historian: enter up to 8 symbol names, comma-separated');
      return;
    }
    try {
      const total = await this.host.ctl.histConf(names);
      this.host.trendSamples = [];
      this.host.trendLastSeq = 0n;
      this.host.trendCh = 0;
      await this.host.deployCtl.refreshCtl();
      this.host.flash(`historian recording ${names.length} channel(s) — ${total} B per frame`);
    } catch (e) {
      this.host.ctlErr = `historian: ${ctlErrText(e)}`;
      this.host.requestUpdate();
    }
  };

  /** byte range of channel i inside a packed trace frame. */
  trendChanRange(): { off: number; len: number } | undefined {
    const chs = this.host.histChans;
    if (!chs?.length) return undefined;
    const i = Math.min(this.host.trendCh, chs.length - 1);
    let off = 0;
    for (let k = 0; k < i; k++) off += chs[k]!.len;
    return { off, len: chs[i]!.len };
  }

  trendCodecFor(ch: HistChannel | undefined): ScalarCodec {
    if (!ch) return defaultCodec(4);
    const opts = codecsForSize(ch.len);
    if (this.host.trendCodecLabel) {
      const pick = opts.find((c) => c.label === this.host.trendCodecLabel);
      if (pick) return pick;
    }
    /* prefer a float codec for 4/8-byte channels — historian feeds
       are usually REAL/LREAL process values */
    const flt = opts.find((c) => c.label === 'REAL' || c.label === 'LREAL');
    return flt ?? defaultCodec(ch.len);
  }

  /** poll TRACE_READ for new frames; decode the selected channel. */
  trendTick = async (): Promise<void> => {
    if (this.host.pane !== 'alarms' || !this.host.histChans?.length || !this.host.ctlOk) {
      if (this.host.trendTimer !== undefined) {
        clearInterval(this.host.trendTimer);
        this.host.trendTimer = undefined;
      }
      return;
    }
    const range = this.trendChanRange();
    if (!range) return;
    try {
      const r = await this.host.ctl.dbgTraceRead(this.host.trendLastSeq, 256);
      if (!r.frames.length) {
        this.host.requestUpdate();
        return;
      }
      const codec = this.trendCodecFor(this.host.histChans[this.host.trendCh]);
      for (const f of r.frames) {
        this.host.trendLastSeq = f.seq + 1n;
        if (f.data.length < range.off + range.len) continue;
        const bytes = f.data.slice(range.off, range.off + range.len);
        const v = Number(codec.decode(bytes));
        if (Number.isFinite(v)) {
          this.host.trendSamples.push(v);
          if (this.host.trendSamples.length > 240) this.host.trendSamples.shift();
        }
      }
      this.host.requestUpdate();
    } catch {
      /* transient ctl error — next tick retries */
    }
  };

  ensureTrendTimer(): void {
    if (this.host.trendTimer !== undefined) return;
    this.host.trendTimer = window.setInterval(() => void this.trendTick(), 700);
  }

  ensureImageTimer(): void {
    if (this.host.imageTimer !== undefined) return;
    void this.imageTick();
    this.host.imageTimer = window.setInterval(() => void this.imageTick(), 700);
  }

  /** Universal live-state tick: program state, rt heartbeat, forces and
      debug state change underneath the user (a redeploy restarts the
      program, a crash halts it, force expiry clears entries) — without
      a poll the Debug panes silently show stale truth. Runs whenever
      the debug activity is open; cheap observer-role ops only. */
  ensureLiveTimer(): void {
    if (this.host.liveTimer !== undefined) return;
    void this.liveTick();
    this.host.liveTimer = window.setInterval(() => void this.liveTick(), 1500);
  }

  async liveTick(): Promise<void> {
    if (this.host.activity !== 'debug' || !this.host.ctlOk) {
      if (this.host.liveTimer !== undefined) {
        clearInterval(this.host.liveTimer);
        this.host.liveTimer = undefined;
      }
      return;
    }
    /* bus wire-state at a slower cadence — the Run pane's program-bus
       chips read busData, and the pump heartbeat is the only proof
       frames reach hardware (imageTick only runs on the I/O Image pane) */
    if (Date.now() - this.lastLiveBusPoll > 4000) {
      this.lastLiveBusPoll = Date.now();
      void this.host.busMgmtCtl.refreshBus();
    }
    try {
      const [prog, rt, forces, dbg, watches] = await Promise.all([
        this.host.ctl.progStatus().catch(() => undefined),
        this.host.ctl.rtStatus().catch(() => undefined),
        this.host.ctl.dbgForceList().catch(() => undefined),
        this.host.ctl.dbgState().catch(() => undefined),
        this.host.ctl.dbgWatchList().catch(() => undefined),
      ]);
      let changed = false;
      /* bigint-safe compare — prog/rt carry ns timestamps */
      const snap = (v: unknown): string =>
        JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? Number(x) : x)) ?? '';
      const set = <T>(cur: T, next: T | undefined): T => {
        if (next !== undefined && snap(cur) !== snap(next)) {
          changed = true;
          return next;
        }
        return cur;
      };
      this.host.prog = set(this.host.prog, prog);
      this.host.rt = set(this.host.rt, rt);
      this.host.forces = set(this.host.forces, forces);
      this.host.dbg = set(this.host.dbg, dbg);
      this.host.watches = set(this.host.watches, watches);
      if (changed) {
        this.host.requestUpdate();
        /* prog state feeds the shell status strip (run state, force count) */
        this.host.publishPlcState();
      }
    } catch {
      /* transient ctl error — next tick retries */
    }
  }

  /** poll raw %I/%Q bytes for the I/O Image section. Sizes come from
      IMAGE_STATS — the live image is sized by the deploy map (can be
      1 B), and IMAGE_READ range-errors on an over-large request. */
  /* implemented in bus-management.ts — the chain is linear so it
     lands on the final class, but TS needs the forward declaration */

  private lastBusPoll = 0;
  private lastLiveBusPoll = 0;

  async imageTick(): Promise<void> {
    /* bus wire-state piggybacks here at a slower cadence — the I/O
       Image warning and the Discovery chips both read busData, and
       the pump heartbeat is the only proof frames reach hardware */
    if (Date.now() - this.lastBusPoll > 5000) {
      this.lastBusPoll = Date.now();
      void this.host.busMgmtCtl.refreshBus();
    }
    try {
      const st = await this.host.ctl.imageStats();
      const inSz = Math.min(st.inSize, 4096);
      const outSz = Math.min(st.outSize, 4096);
      this.host.imgInSize = inSz;
      this.host.imgOutSize = outSz;
      [this.host.imgIn, this.host.imgOut] = await Promise.all([
        inSz ? this.host.ctl.imageRead(0, 0, inSz) : Promise.resolve(new Uint8Array(0)),
        outSz ? this.host.ctl.imageRead(1, 0, outSz) : Promise.resolve(new Uint8Array(0)),
      ]);
      this.host.requestUpdate();
    } catch {
      /* backend down — keep last bytes */
    }
  }

  // ---- Debug: I/O image + simulate -------------------------------------

  /** I/O Image — live %I/%Q dump with binding labels. Values come from
      IMAGE_READ; names from the project's `at` bindings. */
  /** resolved debug symbols for the input-sim rows, cached per binding
      name — null means the name is not in the running symmap (the row
      degrades to read-only). */
}
