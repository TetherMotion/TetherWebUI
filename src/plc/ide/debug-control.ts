/** composition layer: debug resolve/read/write/force/break/trace actions. */
import { html, nothing, TemplateResult } from 'lit';
import { CtlError, DbgSym, DbgTraceFrame } from '../ctl';
import { codecsForSize, defaultCodec, hex } from '../typedval';
import { codecForSym, safeDecode } from './utils';
import { IdeDebugRender } from './debug-render';

export abstract class IdeDebugControl extends IdeDebugRender {
  /* forward composition contracts — later layers implement these
     members; the abstract declarations keep cross-layer calls typed. */
  protected abstract ctlOp(...args: any[]): any;

  protected async onStateDiff(): Promise<void> {
    try {
      this.stateDiff = await this.ctl.dbgStateDiff();
      this.ctlErr = '';
    } catch (e) {
      this.stateDiff = undefined;
      this.ctlErr = `state diff: ${e instanceof CtlError ? e.message : e}`;
    }
    this.requestUpdate();
  }

  protected async onDbgResolve(): Promise<void> {
    const name = this.dbgSymName.trim();
    try {
      this.dbgSym = await this.ctl.dbgResolve(name);
      this.dbgSymShadow = name.startsWith('SHADOW.');
      this.dbgHex = undefined;
      this.dbgRawVal = '';
      this.dbgTypedVal = '';
      this.dbgTypedDirty = false;
      this.dbgCodec = this.dbgSym ? codecForSym(this.dbgSym).label : '';
      this.ctlErr = '';
    } catch (e) {
      /* multi-program packages qualify every var PROGRAM.var — probe
         the project's programs and adopt the hit, so the user learns
         the qualified spelling instead of just failing with 410 */
      const progs = this.project.fbd.pous.filter((p) => p.kind === 'program').map((p) => p.name);
      let hit: string | undefined;
      if (
        !name.startsWith('SHADOW.') &&
        progs.length > 1 &&
        !progs.some((pn) => name.startsWith(`${pn}.`))
      ) {
        for (const pn of progs) {
          try {
            this.dbgSym = await this.ctl.dbgResolve(`${pn}.${name}`);
            hit = `${pn}.${name}`;
            break;
          } catch {
            /* next program */
          }
        }
      }
      if (hit) {
        this.dbgSymName = hit;
        this.dbgSymShadow = false;
        this.dbgHex = undefined;
        this.dbgRawVal = '';
        this.dbgTypedVal = '';
        this.dbgTypedDirty = false;
        this.dbgCodec = this.dbgSym ? codecForSym(this.dbgSym).label : '';
        this.ctlErr = '';
        this.flash(`resolved as ${hit} — multi-program packages qualify PROGRAM.var`);
      } else {
        this.dbgSym = undefined;
        this.dbgSymShadow = false;
        this.ctlErr = `symbol lookup: ${e instanceof CtlError ? e.message : e}`;
      }
    }
    this.requestUpdate();
  }

  protected async onDbgRead(): Promise<void> {
    const s = this.dbgSym;
    if (!s) return;
    try {
      const b = await this.ctl.dbgRead(s.offset, Math.min(s.size, 256), this.dbgSymShadow ? 1 : 0);
      this.dbgHex = [...b].map((x) => x.toString(16).padStart(2, '0')).join(' ');
      const c = codecForSym(s, this.dbgCodec);
      this.dbgRawVal = `${c.label}: ${safeDecode(c, b.slice(0, c.size))}`;
      this.dbgTypedVal = safeDecode(c, b.slice(0, c.size));
      this.dbgTypedDirty = false;
      this.ctlErr = '';
    } catch (e) {
      this.ctlErr = `read failed: ${e instanceof CtlError ? e.message : e}`;
    }
    this.requestUpdate();
  }

  /** codec picker for the resolved symbol — switches interpretation of
      the typed value field; size-constrained by the symbol. */
  protected codecPicker(): TemplateResult | typeof nothing {
    const s = this.dbgSym;
    if (!s) return nothing;
    const opts = codecsForSize(s.size);
    if (opts.length <= 1) return nothing;
    return html`<select
      class="fbd-in"
      title="value interpretation"
      .value=${this.dbgCodec}
      @change=${(e: Event) => {
        this.dbgCodec = (e.target as HTMLSelectElement).value;
        if (this.dbgRawVal) {
          /* re-decode last read under the new codec */
          const bytes = this.dbgHexBytesFromDisplay();
          if (bytes) {
            const c = codecForSym(s, this.dbgCodec);
            this.dbgRawVal = `${c.label}: ${safeDecode(c, bytes.slice(0, c.size))}`;
            this.dbgTypedVal = safeDecode(c, bytes.slice(0, c.size));
          }
        }
        this.requestUpdate();
      }}
    >
      ${opts.map((o) => html`<option value=${o.label}>${o.label}</option>`)}
    </select>`;
  }

  /** re-parse the displayed hex blob (used when switching codecs). */
  protected dbgHexBytesFromDisplay(): Uint8Array | undefined {
    const clean = (this.dbgHex ?? '').replace(/\s+/g, '');
    if (!/^[0-9a-f]+$/i.test(clean) || clean.length % 2) return undefined;
    const out = new Uint8Array(clean.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16)!;
    return out;
  }

  /** value bytes for write/force: typed field wins when non-empty and
      decodable, else fall back to the raw hex field. */
  protected dbgWriteBytes(s: DbgSym): Uint8Array | undefined {
    const t = this.dbgTypedDirty ? this.dbgTypedVal.trim() : '';
    if (t) {
      const c = codecForSym(s, this.dbgCodec);
      try {
        const b = c.encode(t);
        if (b.length === s.size) return b;
        this.ctlErr = `the ${c.label} format writes ${b.length} B but the symbol is ${s.size} B — pick a matching format`;
        this.requestUpdate();
        return undefined;
      } catch (e) {
        this.ctlErr = e instanceof Error ? e.message : String(e);
        this.requestUpdate();
        return undefined;
      }
    }
    return this.dbgHexBytes();
  }

  protected dbgHexBytes(): Uint8Array | undefined {
    const hex = this.dbgWriteHex.replace(/\s+/g, '');
    if (!/^[0-9a-fA-F]+$/.test(hex) || hex.length % 2) {
      this.ctlErr = 'enter the value as hexadecimal bytes (e.g. 01 FF 2A)';
      this.requestUpdate();
      return undefined;
    }
    const bytes = new Uint8Array(hex.length / 2);
    for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    return bytes;
  }

  protected async onDbgWrite(): Promise<void> {
    const s = this.dbgSym;
    const bytes = s && this.dbgWriteBytes(s);
    if (!s || !bytes) return;
    await this.ctlOp('dbg write', async () => {
      await this.ctl.dbgWrite(s.offset, bytes);
      await this.onDbgRead();
    });
  }

  protected async onDbgForce(): Promise<void> {
    const s = this.dbgSym;
    const bytes = s && this.dbgWriteBytes(s);
    if (!s || !bytes) return;
    const mh = this.dbgMaskHex.trim();
    let mask: Uint8Array | undefined;
    if (mh) {
      if (mh.length !== bytes.length * 2 || !/^[0-9a-fA-F]+$/.test(mh)) {
        this.ctlErr = 'the force mask must be hexadecimal with the same byte count as the value';
        this.requestUpdate();
        return;
      }
      mask = Uint8Array.from(mh.match(/../g)!.map((x) => parseInt(x, 16)));
    }
    await this.ctlOp('dbg force', async () => {
      const handle = await this.ctl.dbgForce(s.offset, bytes, mask);
      const mins = Number(this.dbgForceTtl);
      if (mins > 0) this.forceExpiry.set(handle, Date.now() + mins * 60_000);
      else this.forceExpiry.delete(handle);
      await this.onDbgRead();
    });
  }

  protected async onDbgBreak(): Promise<void> {
    const s = this.dbgSym;
    if (!s) return;
    const taskIdx = parseInt(this.brkTask, 10);
    let value: bigint;
    try {
      value = BigInt(this.brkVal.trim());
    } catch {
      /* not a plain integer — try the typed codec against the resolved
         symbol (encode → LE bytes → bigint compare value) */
      try {
        const b = codecForSym(s, this.dbgCodec).encode(this.brkVal.trim());
        if (b.length > 8) throw new Error('compare value exceeds 8 B');
        let v = 0n;
        for (let i = b.length - 1; i >= 0; i--) v = (v << 8n) | BigInt(b[i]!);
        value = v;
      } catch (e2) {
        this.ctlErr = `trigger: ${e2 instanceof Error ? e2.message : e2}`;
        this.requestUpdate();
        return;
      }
    }
    if (isNaN(taskIdx)) {
      this.ctlErr = 'pick the task this trigger applies to (0 = the first task)';
      this.requestUpdate();
      return;
    }
    const kind = Number(this.brkKind);
    await this.ctlOp(kind ? 'dbg capture' : 'dbg break', () =>
      (kind ? this.ctl.dbgCapture : this.ctl.dbgBreak).call(
        this.ctl,
        taskIdx,
        s.offset,
        s.size,
        Number(this.brkCmp),
        value,
      ),
    );
  }

  protected async onDbgBreakExpr(): Promise<void> {
    const taskIdx = parseInt(this.brkTask, 10);
    const expr = this.brkExpr.trim();
    if (isNaN(taskIdx)) {
      this.ctlErr = 'pick the task this trigger applies to (0 = the first task)';
      this.requestUpdate();
      return;
    }
    if (!expr) return;
    const kind = Number(this.brkKind);
    await this.ctlOp(kind ? 'dbg capture expr' : 'dbg break expr', () =>
      this.ctl.dbgBreakExpr(taskIdx, expr, kind === 1),
    );
  }

  protected onTraceChAdd(): void {
    const s = this.dbgSym;
    if (!s) return;
    if (s.size > 8) {
      this.ctlErr = 'a recorded channel can be at most 8 bytes';
      this.requestUpdate();
      return;
    }
    if (this.traceChs.length >= 8) {
      this.ctlErr = 'at most 8 channels can be recorded at once';
      this.requestUpdate();
      return;
    }
    this.traceChs.push({
      name: this.dbgSymName.trim() || `off${s.offset}`,
      off: s.offset,
      len: s.size,
    });
    this.requestUpdate();
  }

  protected onWatchChAdd(): void {
    const s = this.dbgSym;
    if (!s) return;
    if (s.size > 64) {
      this.ctlErr = 'a watched item can be at most 64 bytes';
      this.requestUpdate();
      return;
    }
    if (this.watchChs.length >= 16) {
      this.ctlErr = 'at most 16 items can be watched at once';
      this.requestUpdate();
      return;
    }
    this.watchChs.push({
      name: this.dbgSymName.trim() || `off${s.offset}`,
      off: s.offset,
      len: s.size,
    });
    this.requestUpdate();
  }

  protected async onWatchAdd(): Promise<void> {
    const items = this.watchChs;
    await this.ctlOp('watch add', async () => {
      await this.ctl.dbgWatchAdd(items.map((c) => ({ offset: c.off, len: c.len, name: c.name })));
      this.watchChs = [];
    });
  }

  protected async onWatchGet(handle: number): Promise<void> {
    await this.ctlOp('watch get', async () => {
      const items = await this.ctl.dbgWatchGet(handle);
      this.watchVals.set(
        handle,
        items.map((b) =>
          b.length ? [...b].map((x) => x.toString(16).padStart(2, '0')).join('') : 'stale',
        ),
      );
      this.requestUpdate();
    });
  }

  protected async onTraceArm(): Promise<void> {
    await this.ctlOp('trace arm', () =>
      this.ctl.dbgTraceConf(
        this.traceChs.map((c) => ({ offset: c.off, len: c.len })),
        this.traceNoFreeze,
      ),
    );
  }

  protected async onTraceRead(): Promise<void> {
    await this.ctlOp('trace read', async () => {
      const r = await this.ctl.dbgTraceRead(0n, 64);
      this.traceFrames = r.frames;
      this.traceFrameLen = r.frameLen;
      this.traceLines = r.frames.length
        ? r.frames
            .slice(0, 8)
            .map(
              (f) =>
                `#${f.seq} ${[...f.data].map((b) => b.toString(16).padStart(2, '0')).join(' ')}`,
            )
        : ['(ring empty)'];
      this.requestUpdate();
    });
  }

  /** decode one channel's bytes out of a frame (channels are packed
      consecutively, each `len` bytes, in traceChs order). */
  protected traceChannelValue(frame: DbgTraceFrame, chIdx: number): number | undefined {
    const ch = this.traceChs[chIdx];
    if (!ch) return undefined;
    /* channels are laid out in traceChs order within frame.data */
    let off = 0;
    for (let i = 0; i < chIdx; i++) off += this.traceChs[i]!.len;
    const bytes = frame.data.slice(off, off + ch.len);
    if (bytes.length < ch.len) return undefined;
    const c = defaultCodec(ch.len);
    const s = safeDecode(c, bytes);
    const n = Number(s);
    return Number.isFinite(n) ? n : undefined;
  }

  /** waveform chart: one polyline per recorded channel. */
  protected traceChart(): TemplateResult | typeof nothing {
    const frames = this.traceFrames;
    if (!frames?.length || !this.traceChs.length) return nothing;
    const w = 560,
      h = 120,
      pad = 4;
    const nCh = Math.min(this.traceChs.length, 8);
    const laneH = (h - pad * 2) / nCh;
    return html`<svg class="plc-trace" width=${w} height=${h}>
      ${Array.from({ length: nCh }, (_, ch) => {
        const vals = frames
          .map((f) => this.traceChannelValue(f, ch))
          .filter((v): v is number => v !== undefined);
        if (vals.length < 2) return nothing;
        let lo = Infinity,
          hi = -Infinity;
        for (const v of vals) {
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
        if (lo === hi) {
          lo -= 1;
          hi += 1;
        }
        const y0 = pad + ch * laneH;
        const pts = vals
          .map((v, i) => {
            const x = pad + (i / (vals.length - 1)) * (w - pad * 2);
            const y = y0 + laneH - 2 - ((v - lo) / (hi - lo)) * (laneH - 4);
            return `${x.toFixed(1)},${y.toFixed(1)}`;
          })
          .join(' ');
        const hue = (ch * 67) % 360;
        return html`<g>
          <text x=${pad + 2} y=${y0 + 10} class="plc-trace-lbl" fill="hsl(${hue},70%,65%)"
            >${this.traceChs[ch]!.name}</text
          >
          <polyline points=${pts} fill="none" stroke="hsl(${hue},70%,60%)" stroke-width="1" />
        </g>`;
      })}
    </svg>`;
  }
}
