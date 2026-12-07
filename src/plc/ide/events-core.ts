/** composition layer: event/alarm formatting, historian trends and process-image polling. */
import {CtlError, ctlErrText, HistChannel } from '../ctl';
import { codecsForSize, defaultCodec, type ScalarCodec } from '../typedval';
import { IdeWatch } from './watch';

export abstract class IdeEventsCore extends IdeWatch {
  /* forward composition contracts — later layers implement these
     members; the abstract declarations keep cross-layer calls typed. */
  protected abstract ctlOp(...args: any[]): any;
  protected abstract refreshCtl(...args: any[]): any;

  protected static readonly SEV_NAMES = ['verbose', 'info', 'warning', 'error', 'critical'];
  protected static readonly EV_STATE = ['?', 'raised', 'cleared', 'confirmed'];

  protected sevName(sev: number): string {
    return IdeEventsCore.SEV_NAMES[sev] ?? `sev${sev}`;
  }

  protected evStateName(st: number): string {
    return IdeEventsCore.EV_STATE[st] ?? `st${st}`;
  }

  protected fmtNs(ns: bigint): string {
    const ms = Number(ns / 1000000n);
    const s = Math.floor(ms / 1000);
    const m = Math.floor(s / 60);
    const h = Math.floor(m / 60);
    const pad = (v: number) => String(v).padStart(2, '0');
    return `${pad(h)}:${pad(m % 60)}:${pad(s % 60)}.${String(ms % 1000).padStart(3, '0')}`;
  }

  protected confirmAlarm = async (id: number): Promise<void> => {
    await this.ctlOp(`ack #${id}`, () => this.ctl.evlogConfirm(id));
    void this.refreshCtl();
  };

  protected armHist = async (): Promise<void> => {
    const names = this.histNamesInput
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 8);
    if (!names.length) {
      this.flash('historian: enter up to 8 symbol names, comma-separated');
      return;
    }
    try {
      const total = await this.ctl.histConf(names);
      this.trendSamples = [];
      this.trendLastSeq = 0n;
      this.trendCh = 0;
      await this.refreshCtl();
      this.flash(`historian recording ${names.length} channel(s) — ${total} B per frame`);
    } catch (e) {
      this.ctlErr = `historian: ${ctlErrText(e)}`;
      this.requestUpdate();
    }
  };

  /** byte range of channel i inside a packed trace frame. */
  protected trendChanRange(): { off: number; len: number } | undefined {
    const chs = this.histChans;
    if (!chs?.length) return undefined;
    const i = Math.min(this.trendCh, chs.length - 1);
    let off = 0;
    for (let k = 0; k < i; k++) off += chs[k]!.len;
    return { off, len: chs[i]!.len };
  }

  protected trendCodecFor(ch: HistChannel | undefined): ScalarCodec {
    if (!ch) return defaultCodec(4);
    const opts = codecsForSize(ch.len);
    if (this.trendCodecLabel) {
      const pick = opts.find((c) => c.label === this.trendCodecLabel);
      if (pick) return pick;
    }
    /* prefer a float codec for 4/8-byte channels — historian feeds
       are usually REAL/LREAL process values */
    const flt = opts.find((c) => c.label === 'REAL' || c.label === 'LREAL');
    return flt ?? defaultCodec(ch.len);
  }

  /** poll TRACE_READ for new frames; decode the selected channel. */
  protected trendTick = async (): Promise<void> => {
    if (this.pane !== 'alarms' || !this.histChans?.length || !this.ctlOk) {
      if (this.trendTimer !== undefined) {
        clearInterval(this.trendTimer);
        this.trendTimer = undefined;
      }
      return;
    }
    const range = this.trendChanRange();
    if (!range) return;
    try {
      const r = await this.ctl.dbgTraceRead(this.trendLastSeq, 256);
      if (!r.frames.length) {
        this.requestUpdate();
        return;
      }
      const codec = this.trendCodecFor(this.histChans[this.trendCh]);
      for (const f of r.frames) {
        this.trendLastSeq = f.seq + 1n;
        if (f.data.length < range.off + range.len) continue;
        const bytes = f.data.slice(range.off, range.off + range.len);
        const v = Number(codec.decode(bytes));
        if (Number.isFinite(v)) {
          this.trendSamples.push(v);
          if (this.trendSamples.length > 240) this.trendSamples.shift();
        }
      }
      this.requestUpdate();
    } catch {
      /* transient ctl error — next tick retries */
    }
  };

  protected ensureTrendTimer(): void {
    if (this.trendTimer !== undefined) return;
    this.trendTimer = window.setInterval(() => void this.trendTick(), 700);
  }

  protected ensureImageTimer(): void {
    if (this.imageTimer !== undefined) return;
    void this.imageTick();
    this.imageTimer = window.setInterval(() => void this.imageTick(), 700);
  }

  /** Universal live-state tick: program state, rt heartbeat, forces and
      debug state change underneath the user (a redeploy restarts the
      program, a crash halts it, force expiry clears entries) — without
      a poll the Debug panes silently show stale truth. Runs whenever
      the debug activity is open; cheap observer-role ops only. */
  protected ensureLiveTimer(): void {
    if (this.liveTimer !== undefined) return;
    void this.liveTick();
    this.liveTimer = window.setInterval(() => void this.liveTick(), 1500);
  }

  protected async liveTick(): Promise<void> {
    if (this.activity !== 'debug' || !this.ctlOk) {
      if (this.liveTimer !== undefined) {
        clearInterval(this.liveTimer);
        this.liveTimer = undefined;
      }
      return;
    }
    try {
      const [prog, rt, forces, dbg, watches] = await Promise.all([
        this.ctl.progStatus().catch(() => undefined),
        this.ctl.rtStatus().catch(() => undefined),
        this.ctl.dbgForceList().catch(() => undefined),
        this.ctl.dbgState().catch(() => undefined),
        this.ctl.dbgWatchList().catch(() => undefined),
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
      this.prog = set(this.prog, prog);
      this.rt = set(this.rt, rt);
      this.forces = set(this.forces, forces);
      this.dbg = set(this.dbg, dbg);
      this.watches = set(this.watches, watches);
      if (changed) {
        this.requestUpdate();
        /* prog state feeds the shell status strip (run state, force count) */
        this.publishPlcState();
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
  protected abstract refreshBus(): Promise<void>;

  private lastBusPoll = 0;

  protected async imageTick(): Promise<void> {
    /* bus wire-state piggybacks here at a slower cadence — the I/O
       Image warning and the Discovery chips both read busData, and
       the pump heartbeat is the only proof frames reach hardware */
    if (Date.now() - this.lastBusPoll > 5000) {
      this.lastBusPoll = Date.now();
      void this.refreshBus();
    }
    try {
      const st = await this.ctl.imageStats();
      const inSz = Math.min(st.inSize, 4096);
      const outSz = Math.min(st.outSize, 4096);
      this.imgInSize = inSz;
      this.imgOutSize = outSz;
      [this.imgIn, this.imgOut] = await Promise.all([
        inSz ? this.ctl.imageRead(0, 0, inSz) : Promise.resolve(new Uint8Array(0)),
        outSz ? this.ctl.imageRead(1, 0, outSz) : Promise.resolve(new Uint8Array(0)),
      ]);
      this.requestUpdate();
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
