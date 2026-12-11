/** composition layer: input forcing simulation and deterministic sim runner. */
import { html, nothing, TemplateResult } from 'lit';
import {ctlErrText, DbgSym } from '../ctl';
import { projectSources } from '../build';
import { parseAt, projectIoBindingsEx, typeSize, type ProjectBinding } from '../deploymap';
import { defaultCodec, IEC_SCALARS, hex } from '../typedval';
import { safeDecode } from './utils';
import type { TetherPlcIde } from '../plc-ide';

export class InputSimCtl {
  constructor(private host: TetherPlcIde) {}
  /* forward composition contracts — later layers implement these
     members; the abstract declarations keep cross-layer calls typed. */

  readonly inputSimSyms = new Map<string, DbgSym | null>();

  /** resolve a binding to its debug symbol — qualified first, then the
      bare variable name (the symmap indexes both spellings in practice). */
  async inputSimResolve(name: string): Promise<DbgSym | undefined> {
    if (this.inputSimSyms.has(name)) return this.inputSimSyms.get(name) ?? undefined;
    let sym: DbgSym | undefined;
    const bare = name.replace(/^⚙ /, '').split('.').pop()!;
    const qualified = name.replace(/^⚙ /, '');
    for (const cand of qualified === bare ? [bare] : [qualified, bare]) {
      try {
        sym = await this.host.ctl.dbgResolve(cand);
        break;
      } catch {
        /* try the next spelling */
      }
    }
    this.inputSimSyms.set(name, sym ?? null);
    return sym;
  }

  /** force/clear one input binding from the simulation panel. */
  async inputSimForce(b: ProjectBinding, text: string): Promise<void> {
    const sym = await this.inputSimResolve(b.name);
    if (!sym) {
      this.host.flash(`${b.name}: not in the running program's symmap — deploy first?`);
      return;
    }
    const size = typeSize(b.type);
    const codec =
      IEC_SCALARS.find((c) => c.label === (b.type ?? '').toUpperCase() && c.size === size) ??
      defaultCodec(sym.size);
    let bytes: Uint8Array;
    try {
      bytes = codec.encode(text);
    } catch (e) {
      this.host.flash(`${b.name}: ${ctlErrText(e)}`);
      return;
    }
    try {
      await this.host.ctl.dbgForce(sym.offset, bytes);
      this.host.flash(`${b.name} := ${text} — input forced (clear to release)`);
    } catch (e) {
      this.host.flash(`cannot force ${b.name}: ${ctlErrText(e)}`);
    }
    this.host.forces = await this.host.ctl.dbgForceList().catch(() => this.host.forces);
    this.host.requestUpdate();
  }

  async inputSimClear(b: ProjectBinding): Promise<void> {
    const sym = await this.inputSimResolve(b.name);
    if (!sym || !this.host.forces) return;
    const hit = this.host.forces.filter((f) => f.offset === sym.offset);
    for (const f of hit) await this.host.ctl.dbgForceClear(f.handle).catch(() => undefined);
    if (hit.length) this.host.flash(`${b.name}: force cleared`);
    this.host.forces = await this.host.ctl.dbgForceList().catch(() => this.host.forces);
    this.host.requestUpdate();
  }

  /** live value of a binding decoded from the polled image bytes. */
  inputSimLive(b: ProjectBinding): string {
    const a = parseAt(b.at);
    const img = a?.region === 'Q' ? this.host.imgOut : this.host.imgIn;
    if (!a || !img) return '—';
    if (a.width === 'X') {
      const byte = img[a.byte];
      if (byte === undefined) return '—';
      return byte & (1 << (a.bit ?? 0)) ? '1' : '0';
    }
    const size = typeSize(b.type);
    const bytes = img.slice(a.byte, a.byte + size);
    if (bytes.length < size) return '—';
    const codec =
      IEC_SCALARS.find((c) => c.label === (b.type ?? '').toUpperCase() && c.size === size) ??
      defaultCodec(size);
    return safeDecode(codec, bytes);
  }

  /** Input simulation — every %I binding as a live row with one-click
      force. This is the no-hardware test loop: toggle inputs here and
      watch the logic react on the canvas/watch pane. */
  inputSimCard(): TemplateResult | typeof nothing {
    const binds = projectIoBindingsEx(this.host.project).filter((b) => b.at.startsWith('%I'));
    if (!binds.length) return nothing;
    /* resolve once per binding in the background — the map gains a key
       (or null) after the first attempt, so this cannot loop */
    if (this.host.ctlOk !== false)
      for (const b of binds)
        if (!this.inputSimSyms.has(b.name))
          void this.inputSimResolve(b.name).then(() => this.host.requestUpdate());
    const forcedOffs = new Set((this.host.forces ?? []).map((f) => f.offset));
    const row = (b: ProjectBinding) => {
      const sym = this.inputSimSyms.get(b.name);
      const forced = sym ? forcedOffs.has(sym.offset) : false;
      const isBool = (b.type ?? '').toUpperCase() === 'BOOL' || b.at.startsWith('%IX');
      const live = this.inputSimLive(b);
      return html`<tr class=${forced ? 'plc-row-warn' : nothing}>
        <td>${b.name}</td>
        <td class="plc-dim">${b.at}</td>
        <td class="plc-dim">${b.type ?? ''}</td>
        <td class=${live === '1' ? 'plc-inpsim-on' : 'plc-dim'}>${live}</td>
        <td>
          ${
            isBool
              ? html`<button
                  class="chip-btn plc-inpsim-tgl ${live === '1' ? 'on' : ''}"
                  title=${
                    forced
                      ? 'forced — click again to flip the forced value'
                      : 'force this input — click toggles the forced value'
                  }
                  @click=${() => void this.inputSimForce(b, live === '1' ? 'FALSE' : 'TRUE')}
                >
                  ${live === '1' ? '1' : '0'}
                </button>`
              : html`<input
                    class="fbd-in plc-inpsim-val"
                    placeholder="value"
                    @keydown=${(e: KeyboardEvent) => {
                      if (e.key === 'Enter')
                        void this.inputSimForce(b, (e.target as HTMLInputElement).value);
                    }}
                  />
                  <button
                    class="chip-btn"
                    title="force the typed value"
                    @click=${(e: Event) => {
                      const inp = (e.target as HTMLElement).parentElement?.querySelector('input');
                      if (inp) void this.inputSimForce(b, (inp as HTMLInputElement).value);
                    }}
                  >
                    force
                  </button>`
          }
          ${
            forced
              ? html`<button
                  class="chip-btn"
                  title="clear the force — input follows the channel again"
                  @click=${() => void this.inputSimClear(b)}
                >
                  clear
                </button>`
              : nothing
          }
          ${
            sym === null
              ? html`<span
                  class="plc-dim"
                  title="the running program has no such symbol — deploy the project first"
                  >not deployed</span
                >`
              : nothing
          }
        </td>
      </tr>`;
    };
    return html`
      <h4>
        simulate inputs
        <span class="plc-dim">force %I values — no hardware needed; clears on force-clear</span>
      </h4>
      <table class="plc-table plc-inpsim">
        <tbody>
          ${binds.map(row)}
        </tbody>
      </table>
    `;
  }

  /** decode one %I/%Q binding's live value out of the image bytes. */
  ioBindingValue(b: ProjectBinding, bytes?: Uint8Array): string {
    const a = parseAt(b.at);
    if (!a || !bytes?.length) return '—';
    const size = a.width === 'X' || a.width === 'B' ? 1 : a.width === 'W' ? 2 : a.width === 'D' ? 4 : 8;
    if (a.byte + size > bytes.length) return 'oob';
    if (a.width === 'X') {
      const bit = a.bit ?? 0;
      if (bit > 7) return 'oob';
      const v = (bytes[a.byte]! >> bit) & 1;
      return (b.type ?? 'BOOL').toUpperCase() === 'BOOL' ? (v ? 'TRUE' : 'FALSE') : String(v);
    }
    const ty = (b.type ?? '').toUpperCase();
    const codec =
      IEC_SCALARS.find((c) => c.label === ty && c.size === size) ?? defaultCodec(size);
    return codec.decode(bytes.slice(a.byte, a.byte + size));
  }

  /** human explanation of an AT address for tooltips. */
  atExplain(at: string): string {
    const a = parseAt(at);
    if (!a) return at;
    const region =
      a.region === 'I' ? 'input memory %I' : a.region === 'Q' ? 'output memory %Q' : 'marker memory %M';
    const width =
      a.width === 'X'
        ? a.bit !== undefined
          ? `bit ${a.bit} of byte ${a.byte}`
          : `byte ${a.byte}`
        : a.width === 'B'
          ? `byte ${a.byte} (8 bits)`
          : a.width === 'W'
            ? `bytes ${a.byte}–${a.byte + 1} (16 bits)`
            : a.width === 'D'
              ? `bytes ${a.byte}–${a.byte + 3} (32 bits)`
              : `bytes ${a.byte}–${a.byte + 7} (64 bits)`;
    return `${at} — ${region}, ${width}`;
  }

  /** one row per %I/%Q binding — grouped by device/POU, state as a
      scannable ON/OFF chip rather than raw TRUE/FALSE text. */
  ioBindingTable(
    region: 'I' | 'Q',
    bytes: Uint8Array | undefined,
    binds: ProjectBinding[],
  ): TemplateResult {
    interface Item {
      b: ProjectBinding;
      label: string;
    }
    const rows = binds.filter((b) => parseAt(b.at)?.region === region);
    if (!rows.length)
      return html`<p class="plc-dim">
        no %${region} bindings — declare variables with AT %${region}… to see them here
      </p>`;
    const groups = new Map<string, Item[]>();
    for (const b of rows) {
      const parts = b.name.replace(/^⚙\s*/, '').split('.');
      const g = parts.length > 1 ? parts.slice(0, -1).join('.') : 'project globals';
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g)!.push({ b, label: parts[parts.length - 1]! });
    }
    const chip = (b: ProjectBinding): TemplateResult => {
      const val = this.ioBindingValue(b, bytes);
      if (val === '—' || val === 'oob')
        return html`<span class="io-chip off">—</span>`;
      if (val === 'TRUE') return html`<span class="io-chip on">ON</span>`;
      if (val === 'FALSE') return html`<span class="io-chip off">off</span>`;
      return html`<span class="io-chip num">${val}</span>`;
    };
    return html`${[...groups].map(
      ([g, items]) => html`
        <div class="io-group">
          <div class="io-group-name">${g}</div>
          ${items.map(
            ({ b, label }) => html`<div class="io-row">
              <span class="io-label">${label}</span>
              ${chip(b)}
              <span class="io-meta" title=${this.atExplain(b.at)}
                >${b.at}${b.type ? ` · ${b.type}` : ''}</span
              >
            </div>`,
          )}
        </div>
      `,
    )}`;
  }

  /** Wire-health warning — the failure this pane used to hide: the
      image can show outputs ON while a dead pump means nothing reaches
      hardware. Polled with the bus list; only shown when a configured
      bus's heartbeat is stale/dead. */
  wireWarning(): TemplateResult | typeof nothing {
    const bad = (this.host.busData?.buses ?? []).filter(
      (b) => b.wire === 'dead' || b.wire === 'stale',
    );
    if (!bad.length) return nothing;
    return html`<div class="plc-warnbar io-wirewarn">
      ⚠ <b>outputs are not reaching hardware.</b>
      ${bad.map(
        (b) => html`bus <b>${b.name}</b>: pump heartbeat ${b.wire}
          ${b.exit !== undefined ? html`(pump exited ${b.exit}) ` : nothing}${' '}—
          the values below are what the program <i>wants</i>, not what devices see.`,
      )}
      Check Configure → Discovery for pump state.
    </div>`;
  }

  ioImageSection(): TemplateResult {
    const dump = (region: 'I' | 'Q', bytes?: Uint8Array) => {
      if (!bytes?.length)
        return html`<p class="plc-dim">
          ${this.host.ctlOk === false ? 'backend offline — no image data' : `no %${region} bytes (size 0?)`}
        </p>`;
      const rows: TemplateResult[] = [];
      for (let off = 0; off < bytes.length; off += 16) {
        const chunk = bytes.subarray(off, Math.min(off + 16, bytes.length));
        rows.push(
          html`<tr>
            <td class="plc-dim">%${region}${off.toString().padStart(4, '0')}</td>
            <td class="plc-hex">
              ${[...chunk].map((b) => b.toString(16).padStart(2, '0')).join(' ')}
            </td>
          </tr>`,
        );
      }
      return html`<table class="plc-table plc-imgtable">
        <tbody>
          ${rows}
        </tbody>
      </table>`;
    };
    const binds = projectIoBindingsEx(this.host.project).filter(
      (b) => b.at.startsWith('%I') || b.at.startsWith('%Q'),
    );
    const region = (
      r: 'I' | 'Q',
      dir: string,
      bytes?: Uint8Array,
      size?: number,
    ) => html`
      <h4
        title=${r === 'I'
          ? '%I — the input image. Before every program scan the PLC copies the current state of the inputs (sensors, buttons, fieldbus data) into this memory. Your program logic reads %I — it never talks to hardware directly.'
          : '%Q — the output image. Your program writes its decisions into this memory. After every scan the PLC pushes it out to the devices (relays, drives, fieldbus slaves).'}
      >
        ${r === 'I' ? 'inputs' : 'outputs'}
        <span class="plc-dim">(%${r}) · ${size ?? 0} B · ${dir}</span>
      </h4>
      ${this.ioBindingTable(r, bytes, binds)}
      <details class="io-raw">
        <summary>raw memory bytes</summary>
        ${dump(r, bytes)}
      </details>
    `;
    return html`
      <div class="tile-scroll">
        <h3>
          I/O Image
          <span class="plc-dim"
            >live view — what devices and the program exchange (updates every 700&nbsp;ms)</span
          >
        </h3>
        <p class="plc-dim io-explainer">
          The PLC never touches hardware mid-calculation. Inputs are copied into
          <b>%I</b> memory before each scan, the program reads and writes memory, and outputs in
          <b>%Q</b> memory go out to the devices after the scan. An address like
          <b>%QX0.0</b> just names the spot: %Q output memory, byte 0, bit 0 —
          here that's your EL2004's first channel.
        </p>
        ${this.host.ctlOk === false ? this.host.alarmsEventsCtl.ctlOfflineNote() : nothing} ${this.inputSimCard()}
        ${this.wireWarning()}
        ${region('I', 'devices → program', this.host.imgIn, this.host.imgInSize)}
        ${region('Q', 'program → devices', this.host.imgOut, this.host.imgOutSize)}
      </div>
    `;
  }

  /** Simulate — deterministic step-file runs against tether-plc-sim,
      no live target needed. Sources compile through the same path as
      start/restart; the sim runs server-side via the sim_run meta-op. */
  simulateSection(): TemplateResult {
    return html`
      <div class="tile-scroll">
        <h3>
          Simulate
          <span class="plc-dim">tether-plc-sim — deterministic steps, no target</span>
        </h3>
        <p class="plc-dim">
          Step format:
          <code
            >step &lt;n&gt; time=&lt;ns|ms|s&gt; in &lt;i&gt;=&lt;hex&gt; expect
            &lt;o&gt;=&lt;hex&gt;</code
          >
          — the project compiles, then the sim replays the steps against a fresh image and reports
          pass/fail per expectation.
        </p>
        <textarea
          class="fbd-textarea plc-simsteps"
          rows="10"
          spellcheck="false"
          .value=${this.host.simSteps}
          @input=${(e: Event) => (this.host.simSteps = (e.target as HTMLTextAreaElement).value)}
        ></textarea>
        <div class="plc-ops">
          <button
            class="chip-btn"
            title="compile the project and replay the step file in tether-plc-sim"
            ?disabled=${this.host.simBusy}
            @click=${() => void this.onSimRun()}
          >
            ${this.host.simBusy ? 'running…' : 'compile & run'}
          </button>
          ${this.host.simOut ? html`<span class="plc-dim">${this.simVerdict()}</span>` : nothing}
        </div>
        ${this.host.simOut ? html`<pre class="plc-dim plc-simlog">${this.host.simOut}</pre>` : nothing}
      </div>
    `;
  }

  simVerdict(): string {
    const m = /(\d+) pass,\s*(\d+) fail/.exec(this.host.simOut);
    if (!m) return this.host.simOut.includes('exit 0') ? 'passed' : 'see output';
    return m[2] === '0' ? `✓ ${m[1]} passed` : `✗ ${m[2]} failed / ${m[1]} passed`;
  }

  async onSimRun(): Promise<void> {
    this.host.simBusy = true;
    this.host.simOut = '';
    this.host.requestUpdate();
    try {
      await this.host.ensureLibSources();
      const { files } = projectSources(this.host.project);
      const r = await this.host.ctl.meta<{ exit: number; output: string; compile?: unknown }>(
        'sim_run',
        {
          files,
          steps: this.host.simSteps,
          in: this.host.mapRows?.inSize ?? 64,
          out: this.host.mapRows?.outSize ?? 64,
        },
      );
      this.host.simOut = (r.output ?? '(no output)').trimEnd();
      if (r.exit !== 0 && !this.host.simOut) this.host.simOut = `sim exited ${r.exit}`;
    } catch (e) {
      this.host.simOut = `sim_run failed: ${ctlErrText(e)}`;
    } finally {
      this.host.simBusy = false;
      this.host.requestUpdate();
    }
  }

  // ---- alarm rules ----------------------------------------------------
}
