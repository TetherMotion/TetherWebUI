/** debug feature — controller for TetherPlcIde: live-value inspect/
    write/force, breakpoints & expression triggers, flight recorder,
    watch groups, state diff, and the shadow-run card. State lives on
    the host element. */
import { html, nothing, TemplateResult } from 'lit';
import { ctlErrText, DBG_CMP, DbgState, DbgSym, DbgTraceFrame } from '../ctl';
import { codecsForSize, defaultCodec, hex } from '../typedval';
import { DBG_DIFF_KIND } from './config';
import { codecForSym, safeDecode } from './utils';
import type { TetherPlcIde } from '../plc-ide';

export class DebugCtl {
  constructor(private host: TetherPlcIde) {}

  shadowCard(): TemplateResult | typeof nothing {
    if (!this.host.ctlOk || !this.host.prog) return nothing;
    const sh = this.host.shadow;
    const diffs = this.host.shadowDiffs ?? [];
    const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, '0')).join(' ');
    return html`
      <h4>
        shadow run
        ${
          sh?.loaded
            ? html`<span class="plc-dim"
                >${sh.name} ${sh.uuid?.slice(0, 8)} ·
                ${['stopped', 'running', 'fault'][sh.state ?? 0] ?? sh.state} · ${sh.cycles} cycles
                · ${sh.missed} missed · ${sh.diffCount} diffs
                ${sh.diffCount ? html`· last @ cycle ${sh.lastDiffCycle}` : nothing}</span
              >`
            : html`<span class="plc-dim">none loaded</span>`
        }
      </h4>
      <div class="plc-ops">
        <input type="file" id="plc-shpkg" accept=".tplc" hidden @change=${this.onShadowPkgFile} />
        <button
          class="chip-btn"
          ?disabled=${this.host.prog.state !== 1}
          title="deploy a .tplc package and run it as the shadow candidate"
          @click=${() => this.host.querySelector<HTMLInputElement>('#plc-shpkg')?.click()}
        >
          ${sh?.loaded ? 'reload…' : 'deploy as shadow…'}
        </button>
        ${
          sh?.loaded
            ? html`<button
                  class="chip-btn"
                  title="atomically adopt the shadow program and its live state"
                  @click=${() => this.onShadowPromote()}
                >
                  promote</button
                ><button
                  class="chip-btn"
                  title="re-run active→shadow state migration"
                  @click=${() => this.host.deployCtl.ctlOp('shadow reset', () => this.host.ctl.shadowReset())}
                >
                  reset</button
                ><button
                  class="chip-btn"
                  title="unload the shadow candidate program"
                  @click=${() => this.host.deployCtl.ctlOp('shadow drop', () => this.host.ctl.shadowDrop())}
                >
                  drop
                </button>`
            : nothing
        }
      </div>
      ${
        sh?.loaded
          ? html`<p class="plc-dim">
              outputs private · diffs are post-%Q byte runs · watch a candidate var as
              <code>SHADOW.&lt;sym&gt;</code>
            </p>`
          : nothing
      }
      ${
        diffs.length
          ? html`<table class="plc-table">
              <thead>
                <tr>
                  <th>cycle</th>
                  <th>img+off</th>
                  <th>active</th>
                  <th>shadow</th>
                </tr>
              </thead>
              <tbody>
                ${diffs.map(
                  (d) =>
                    html`<tr>
                      <td>${d.cycle}</td>
                      <td>0x${d.imgOff.toString(16)}</td>
                      <td><code>${hex(d.active)}</code></td>
                      <td><code>${hex(d.shadow)}</code></td>
                    </tr>`,
                )}
              </tbody>
            </table>`
          : nothing
      }
    `;
  }

  /** upload + deploy a .tplc, then load it as the shadow candidate. */
  onShadowPkgFile = async (e: Event): Promise<void> => {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    const bytes = new Uint8Array(await file.arrayBuffer());
    this.host.deployFrac = 0;
    this.host.requestUpdate();
    try {
      const uuid = await this.host.ctl.deploy(bytes, 0, (f) => {
        this.host.deployFrac = f;
        this.host.requestUpdate();
      });
      await this.host.ctl.shadowLoad(uuid);
      this.host.ctlErr = '';
      this.host.flash(
        `shadow candidate loaded: ${file.name} (${uuid.slice(0, 8)}) — it now runs beside the active program`,
      );
      await this.host.deployCtl.refreshCtl();
    } catch (e2) {
      this.host.ctlErr = `online change: ${ctlErrText(e2)}`;
    } finally {
      this.host.deployFrac = undefined;
      this.host.requestUpdate();
    }
  };

  /** confirm-with-summary, then adopt the shadow as the active program. */
  async onShadowPromote(): Promise<void> {
    const sh = this.host.shadow;
    if (!sh?.loaded) return;
    const n = this.host.shadowDiffs?.length ?? 0;
    const sum =
      `shadow ${sh.name ?? ''} (${sh.uuid?.slice(0, 8)}) becomes the active program.\n\n` +
      `cycles ${sh.cycles} · missed ${sh.missed} · ` +
      `${sh.diffCount} diff${sh.diffCount === 1n ? '' : 's'} ` +
      `(${n} shown)\n\n` +
      `the shadow's live state is adopted atomically; rollback stays armed.`;
    if (!(await this.host.confirmModal('Promote shadow program?', sum, 'promote'))) return;
    void this.host.deployCtl.ctlOp('shadow promote', async () => {
      const r = await this.host.ctl.shadowPromote();
      this.host.flash(`shadow program promoted — running epoch ${r.epoch}`);
    });
  }

  debugCard(d: DbgState): TemplateResult {
    const s = this.host.dbgSym;
    /* SHADOW.<sym> resolutions carry the shadow program uuid — compare
       against the shadow identity, not the active one */
    const stale = s && s.uuid !== (this.host.dbgSymShadow ? this.host.shadow?.uuid : d.uuid);
    return html`
      <h4>
        live values
        <span
          class="plc-dim"
          title="the runtime exposes a memory window into the running program — read or write any variable by name below"
        >
          program memory ${d.blobSize}B · ${d.symCount} variables exposed
          ${d.retainLen > 0n ? ' · has retain data' : ''}
        </span>
      </h4>
      <p class="plc-dim">
        Inspect or override any variable of the running program by name — e.g.
        <code>ctu1.CV</code> for a counter's value. Writes take effect on the next program scan.
      </p>
      <div class="plc-ops">
        <input
          class="fbd-in"
          list="plc-sig-names"
          placeholder="symbol name (e.g. ctu1.CV, SHADOW.cnt)"
          .value=${this.host.dbgSymName}
          @input=${(e: Event) => (this.host.dbgSymName = (e.target as HTMLInputElement).value)}
          @keydown=${(e: KeyboardEvent) => e.key === 'Enter' && void this.onDbgResolve()}
        />
        <button
          class="chip-btn"
          title="resolve the symbol name to a debug address"
          @click=${() => void this.onDbgResolve()}
        >
          resolve
        </button>
        ${
          s
            ? html`<span class="${stale ? 'fbd-warn' : 'plc-dim'}">
                  ${this.host.dbgSymShadow ? 'shadow ' : ''}found — ${s.size}B at offset
                  ${s.offset}${stale ? ' · STALE — redeploy since resolution, resolve again' : ''}
                </span>
                <button
                  class="chip-btn"
                  title="read the resolved symbol's current value"
                  @click=${() => void this.onDbgRead()}
                >
                  read
                </button>
                ${
                  !this.host.dbgSymShadow
                    ? html`<input
                          class="fbd-in"
                          placeholder="hex (e.g. 07000000)"
                          .value=${this.host.dbgWriteHex}
                          @input=${(e: Event) =>
                            (this.host.dbgWriteHex = (e.target as HTMLInputElement).value)}
                        />
                        ${this.codecPicker()}
                        <input
                          class="fbd-in"
                          placeholder=${this.host.dbgCodec ? `${this.host.dbgCodec} value` : 'typed value'}
                          .value=${this.host.dbgTypedVal}
                          @input=${(e: Event) => {
                            this.host.dbgTypedVal = (e.target as HTMLInputElement).value;
                            this.host.dbgTypedDirty = true;
                          }}
                        />
                        <button
                          class="chip-btn"
                          title="write the entered value (hex or typed) to the resolved symbol"
                          @click=${() => void this.onDbgWrite()}
                        >
                          write
                        </button>
                        <input
                          class="fbd-in plc-brk-task"
                          title="optional bit mask (hex, same byte count)"
                          placeholder="mask"
                          .value=${this.host.dbgMaskHex}
                          @input=${(e: Event) =>
                            (this.host.dbgMaskHex = (e.target as HTMLInputElement).value)}
                        />
                        <button
                          class="chip-btn plc-force-btn"
                          title="force the symbol to the entered value until force-clear (or the chosen expiry)"
                          @click=${() => void this.onDbgForce()}
                        >
                          force
                        </button>
                        <select
                          class="fbd-in"
                          .value=${this.host.dbgForceTtl}
                          title="force expiry — the runtime keeps forces until cleared, so the IDE auto-clears them client-side (only while this page is open)"
                          @change=${(e: Event) =>
                            (this.host.dbgForceTtl = (e.target as HTMLSelectElement).value)}
                        >
                          <option value="0">until cleared</option>
                          <option value="1">1 min</option>
                          <option value="5">5 min</option>
                          <option value="15">15 min</option>
                          <option value="60">1 h</option>
                        </select>`
                    : html`<span class="plc-dim">shadow blob is read-only</span>`
                }
                <button
                  class="chip-btn"
                  title="stage as a flight-recorder channel"
                  @click=${() => this.onTraceChAdd()}
                >
                  + rec
                </button>
                <button
                  class="chip-btn"
                  title="stage as a watch item"
                  @click=${() => this.onWatchChAdd()}
                >
                  + watch
                </button>`
            : nothing
        }
      </div>
      ${this.host.dbgHex ? html`<code class="plc-dbg-hex">${this.host.dbgHex}</code>` : nothing}
      ${this.host.dbgRawVal ? html`<code class="plc-dbg-hex">${this.host.dbgRawVal}</code>` : nothing}
      ${
        this.host.forces && this.host.forces.length > 0
          ? html`<div class="plc-forces">
              ${this.host.forces.map((f) => {
                const exp = this.host.forceExpiry.get(f.handle);
                return html`<span
                  class="plc-force-tag"
                  title=${exp !== undefined ? `auto-clears at ${new Date(exp).toLocaleTimeString()} (client-side expiry)` : 'persists until force-clear'}
                >
                  off ${f.offset} =
                  ${[...f.bytes].map((b) => b.toString(16).padStart(2, '0')).join('')}
                  ${
                    f.mask && f.mask.some((m) => m !== 0xff)
                      ? html` & ${[...f.mask].map((m) => m.toString(16).padStart(2, '0')).join('')}`
                      : nothing
                  }
                  ${
                    exp !== undefined
                      ? html`<span class="plc-dim"
                          >· exp ${new Date(exp).toLocaleTimeString()}</span
                        >`
                      : nothing
                  }
                  <button
                    class="chip-btn"
                    title="clear this force"
                    @click=${() => {
                      this.host.forceExpiry.delete(f.handle);
                      void this.host.deployCtl.ctlOp('force clear', () => this.host.ctl.dbgForceClear(f.handle));
                    }}
                  >
                    ×
                  </button>
                </span>`;
              })}
              <button
                class="chip-btn"
                title="clear all active forces"
                @click=${() => {
                  this.host.forceExpiry.clear();
                  void this.host.deployCtl.ctlOp('force clear', () => this.host.ctl.dbgForceClear());
                }}
              >
                clear all
              </button>
            </div>`
          : nothing
      }
      ${
        s && [1, 2, 4, 8].includes(s.size)
          ? html`<div class="plc-ops">
              <select
                class="fbd-in"
                .value=${this.host.brkKind}
                @change=${(e: Event) => (this.host.brkKind = (e.target as HTMLSelectElement).value)}
              >
                <option value="0">break task</option>
                <option value="1">capture on</option>
              </select>
              <input
                class="fbd-in plc-brk-task"
                .value=${this.host.brkTask}
                @input=${(e: Event) => (this.host.brkTask = (e.target as HTMLInputElement).value)}
              />
              <span class="plc-dim">when ${this.host.dbgSymName || 'sym'}</span>
              <select
                class="fbd-in"
                .value=${this.host.brkCmp}
                @change=${(e: Event) => (this.host.brkCmp = (e.target as HTMLSelectElement).value)}
              >
                ${DBG_CMP.map((c, i) => html`<option value=${i}>${c}</option>`)}
              </select>
              <input
                class="fbd-in"
                placeholder="value"
                .value=${this.host.brkVal}
                @input=${(e: Event) => (this.host.brkVal = (e.target as HTMLInputElement).value)}
              />
              <button
                class="chip-btn"
                title="arm a breakpoint or capture trigger on the resolved symbol"
                @click=${() => void this.onDbgBreak()}
              >
                arm
              </button>
              <input
                class="fbd-in"
                placeholder="or expr: counter % 50 == 0 && flag"
                .value=${this.host.brkExpr}
                @input=${(e: Event) => (this.host.brkExpr = (e.target as HTMLInputElement).value)}
              />
              <button
                class="chip-btn"
                title="arm expression trigger (paths resolve at arm time)"
                @click=${() => void this.onDbgBreakExpr()}
              >
                arm expr
              </button>
            </div>`
          : nothing
      }
      ${
        this.host.breaks && this.host.breaks.length > 0
          ? html`<div class="plc-forces">
              ${this.host.breaks.map(
                (b) =>
                  html`<span class="plc-force-tag">
                    h${b.handle} ${b.kind ? 'cap' : 'brk'} ${b.stale ? 'stale ' : ''}task
                    ${b.taskIdx}
                    ${
                      b.cmp === 0xff
                        ? html`expr ${b.src ? html`<code>${b.src}</code>` : ''}`
                        : html`blob[${b.offset}..${b.len}] ${DBG_CMP[b.cmp] ?? b.cmp} ${b.value}`
                    }
                    · hits ${b.hits}
                    <button
                      class="chip-btn"
                      title="clear this breakpoint or capture"
                      @click=${() =>
                        this.host.deployCtl.ctlOp('break clear', () => this.host.ctl.dbgBreakClear(b.handle))}
                    >
                      ×
                    </button>
                  </span>`,
              )}
              <button
                class="chip-btn"
                title="clear all breakpoints and captures"
                @click=${() => this.host.deployCtl.ctlOp('break clear', () => this.host.ctl.dbgBreakClear())}
              >
                clear all
              </button>
            </div>`
          : nothing
      }
      ${
        this.host.traceChs.length > 0
          ? html`<div class="plc-forces">
              <span class="plc-dim">record:</span>
              ${this.host.traceChs.map(
                (c, i) =>
                  html`<span class="plc-force-tag">
                    ${c.name} ${c.off}:${c.len}
                    <button
                      class="chip-btn"
                      title="remove this channel from the record list"
                      @click=${() => {
                        this.host.traceChs.splice(i, 1);
                        this.host.requestUpdate();
                      }}
                    >
                      ×
                    </button>
                  </span>`,
              )}
              <button
                class="chip-btn"
                title="arm the flight recorder for the staged channels"
                @click=${() => void this.onTraceArm()}
              >
                record
              </button>
              <label class="plc-dim">
                <input
                  type="checkbox"
                  .checked=${this.host.traceNoFreeze}
                  @change=${(e: Event) =>
                    (this.host.traceNoFreeze = (e.target as HTMLInputElement).checked)}
                />
                don't freeze on trigger
              </label>
            </div>`
          : nothing
      }
      ${
        this.host.trace && this.host.trace.channels > 0
          ? html`<div class="plc-forces">
              <span
                class="plc-force-tag"
                title="the flight recorder captures one snapshot per program cycle into a ring buffer — read pulls the captured history out for inspection"
              >
                recorded ${this.host.trace.written} snapshots · ${this.host.trace.avail} in buffer
                ${this.host.trace.frozen ? ' · frozen (trigger hit)' : ' · recording…'}
              </span>
              <button
                class="chip-btn"
                title="read recorded frames from the trace ring"
                @click=${() => void this.onTraceRead()}
              >
                read
              </button>
              <button
                class="chip-btn"
                title="stop recording and clear the trace ring"
                @click=${() => this.host.deployCtl.ctlOp('trace clear', () => this.host.ctl.dbgTraceClear())}
              >
                stop
              </button>
            </div>`
          : nothing
      }
      ${
        this.host.watchChs.length > 0
          ? html`<div class="plc-forces">
              <span class="plc-dim">watch items:</span>
              ${this.host.watchChs.map(
                (c, i) =>
                  html`<span class="plc-force-tag">
                    ${c.name} ${c.off}:${c.len}
                    <button
                      class="chip-btn"
                      title="remove this item from the watch list"
                      @click=${() => {
                        this.host.watchChs.splice(i, 1);
                        this.host.requestUpdate();
                      }}
                    >
                      ×
                    </button>
                  </span>`,
              )}
              <button
                class="chip-btn"
                title="register the staged items as a watch group on the target"
                @click=${() => void this.onWatchAdd()}
              >
                add watch
              </button>
            </div>`
          : nothing
      }
      ${
        this.host.watches && this.host.watches.length > 0
          ? html`<div class="plc-forces">
              ${this.host.watches.map(
                (wt) =>
                  html`<span class="plc-force-tag">
                    watch h${wt.handle} ${wt.items}×${wt.totalLen}B
                    ${wt.rateHz ? ` · ${wt.rateHz}Hz` : ''} ${wt.stale ? ' · STALE' : ''}
                    ${this.host.watchVals.get(wt.handle)?.map((v) => html` =${v}`)}
                    <button
                      class="chip-btn"
                      title="one-shot read"
                      @click=${() => void this.onWatchGet(wt.handle)}
                    >
                      get
                    </button>
                    <button
                      class="chip-btn"
                      title=${wt.rateHz ? 'stop streaming' : 'stream at 10 Hz'}
                      @click=${() =>
                        this.host.deployCtl.ctlOp('watch stream', () =>
                          this.host.ctl.dbgWatchStream(wt.handle, wt.rateHz ? 0 : 10),
                        )}
                    >
                      ${wt.rateHz ? 'stop' : 'stream'}
                    </button>
                    <button
                      class="chip-btn"
                      title="remove this watch group"
                      @click=${() => this.host.deployCtl.ctlOp('watch rm', () => this.host.ctl.dbgWatchRemove(wt.handle))}
                    >
                      ×
                    </button>
                  </span>`,
              )}
            </div>`
          : nothing
      }
      ${this.traceChart()}
      ${
        this.host.traceLines
          ? html`<details class="plc-trace-raw">
              <summary class="plc-dim">raw frames</summary>
              <code class="plc-dbg-hex">${this.host.traceLines.map((l) => html`${l}<br />`)}</code>
            </details>`
          : nothing
      }
      <div class="plc-forces">
        <button
          class="chip-btn"
          title="what the last swap's migrate rules did"
          @click=${() => void this.onStateDiff()}
        >
          state diff
        </button>
        ${
          this.host.stateDiff
            ? html`<span class="plc-dim">
                ${this.host.stateDiff.sameLayout ? 'same-layout' : 'migrated'} ·
                ${this.host.stateDiff.rules.length} rules</span
              >`
            : nothing
        }
      </div>
      ${
        this.host.stateDiff
          ? html`<div class="plc-forces">
              ${this.host.stateDiff.rules.map(
                (r) =>
                  html`<span class="plc-force-tag">
                    ${DBG_DIFF_KIND[r.kind] ?? r.kind} ${r.oldName || '-'}[${r.oldOff}:${r.oldLen}]
                    → ${r.newName || '-'}[${r.newOff}:${r.newLen}]
                    ${r.sev === 1 ? ' · degraded' : nothing} ${r.sev === 2 ? ' · deny' : nothing}
                  </span>`,
              )}
            </div>`
          : nothing
      }
    `;
  }

  async onStateDiff(): Promise<void> {
    try {
      this.host.stateDiff = await this.host.ctl.dbgStateDiff();
      this.host.ctlErr = '';
    } catch (e) {
      this.host.stateDiff = undefined;
      this.host.ctlErr = `state diff: ${ctlErrText(e)}`;
    }
    this.host.requestUpdate();
  }

  async onDbgResolve(): Promise<void> {
    const name = this.host.dbgSymName.trim();
    try {
      this.host.dbgSym = await this.host.ctl.dbgResolve(name);
      this.host.dbgSymShadow = name.startsWith('SHADOW.');
      this.host.dbgHex = undefined;
      this.host.dbgRawVal = '';
      this.host.dbgTypedVal = '';
      this.host.dbgTypedDirty = false;
      this.host.dbgCodec = this.host.dbgSym ? codecForSym(this.host.dbgSym).label : '';
      this.host.ctlErr = '';
    } catch (e) {
      /* multi-program packages qualify every var PROGRAM.var — probe
         the project's programs and adopt the hit, so the user learns
         the qualified spelling instead of just failing with 410 */
      const progs = this.host.project.fbd.pous.filter((p) => p.kind === 'program').map((p) => p.name);
      let hit: string | undefined;
      if (
        !name.startsWith('SHADOW.') &&
        progs.length > 1 &&
        !progs.some((pn) => name.startsWith(`${pn}.`))
      ) {
        for (const pn of progs) {
          try {
            this.host.dbgSym = await this.host.ctl.dbgResolve(`${pn}.${name}`);
            hit = `${pn}.${name}`;
            break;
          } catch {
            /* next program */
          }
        }
      }
      if (hit) {
        this.host.dbgSymName = hit;
        this.host.dbgSymShadow = false;
        this.host.dbgHex = undefined;
        this.host.dbgRawVal = '';
        this.host.dbgTypedVal = '';
        this.host.dbgTypedDirty = false;
        this.host.dbgCodec = this.host.dbgSym ? codecForSym(this.host.dbgSym).label : '';
        this.host.ctlErr = '';
        this.host.flash(`resolved as ${hit} — multi-program packages qualify PROGRAM.var`);
      } else {
        this.host.dbgSym = undefined;
        this.host.dbgSymShadow = false;
        this.host.ctlErr = `symbol lookup: ${ctlErrText(e)}`;
      }
    }
    this.host.requestUpdate();
  }

  async onDbgRead(): Promise<void> {
    const s = this.host.dbgSym;
    if (!s) return;
    try {
      const b = await this.host.ctl.dbgRead(s.offset, Math.min(s.size, 256), this.host.dbgSymShadow ? 1 : 0);
      this.host.dbgHex = [...b].map((x) => x.toString(16).padStart(2, '0')).join(' ');
      const c = codecForSym(s, this.host.dbgCodec);
      this.host.dbgRawVal = `${c.label}: ${safeDecode(c, b.slice(0, c.size))}`;
      this.host.dbgTypedVal = safeDecode(c, b.slice(0, c.size));
      this.host.dbgTypedDirty = false;
      this.host.ctlErr = '';
    } catch (e) {
      this.host.ctlErr = `read failed: ${ctlErrText(e)}`;
    }
    this.host.requestUpdate();
  }

  /** codec picker for the resolved symbol — switches interpretation of
      the typed value field; size-constrained by the symbol. */
  codecPicker(): TemplateResult | typeof nothing {
    const s = this.host.dbgSym;
    if (!s) return nothing;
    const opts = codecsForSize(s.size);
    if (opts.length <= 1) return nothing;
    return html`<select
      class="fbd-in"
      title="value interpretation"
      .value=${this.host.dbgCodec}
      @change=${(e: Event) => {
        this.host.dbgCodec = (e.target as HTMLSelectElement).value;
        if (this.host.dbgRawVal) {
          /* re-decode last read under the new codec */
          const bytes = this.dbgHexBytesFromDisplay();
          if (bytes) {
            const c = codecForSym(s, this.host.dbgCodec);
            this.host.dbgRawVal = `${c.label}: ${safeDecode(c, bytes.slice(0, c.size))}`;
            this.host.dbgTypedVal = safeDecode(c, bytes.slice(0, c.size));
          }
        }
        this.host.requestUpdate();
      }}
    >
      ${opts.map((o) => html`<option value=${o.label}>${o.label}</option>`)}
    </select>`;
  }

  /** re-parse the displayed hex blob (used when switching codecs). */
  dbgHexBytesFromDisplay(): Uint8Array | undefined {
    const clean = (this.host.dbgHex ?? '').replace(/\s+/g, '');
    if (!/^[0-9a-f]+$/i.test(clean) || clean.length % 2) return undefined;
    const out = new Uint8Array(clean.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16)!;
    return out;
  }

  /** value bytes for write/force: typed field wins when non-empty and
      decodable, else fall back to the raw hex field. */
  dbgWriteBytes(s: DbgSym): Uint8Array | undefined {
    const t = this.host.dbgTypedDirty ? this.host.dbgTypedVal.trim() : '';
    if (t) {
      const c = codecForSym(s, this.host.dbgCodec);
      try {
        const b = c.encode(t);
        if (b.length === s.size) return b;
        this.host.ctlErr = `the ${c.label} format writes ${b.length} B but the symbol is ${s.size} B — pick a matching format`;
        this.host.requestUpdate();
        return undefined;
      } catch (e) {
        this.host.ctlErr = ctlErrText(e);
        this.host.requestUpdate();
        return undefined;
      }
    }
    return this.dbgHexBytes();
  }

  dbgHexBytes(): Uint8Array | undefined {
    const hex = this.host.dbgWriteHex.replace(/\s+/g, '');
    if (!/^[0-9a-fA-F]+$/.test(hex) || hex.length % 2) {
      this.host.ctlErr = 'enter the value as hexadecimal bytes (e.g. 01 FF 2A)';
      this.host.requestUpdate();
      return undefined;
    }
    const bytes = new Uint8Array(hex.length / 2);
    for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    return bytes;
  }

  async onDbgWrite(): Promise<void> {
    const s = this.host.dbgSym;
    const bytes = s && this.dbgWriteBytes(s);
    if (!s || !bytes) return;
    await this.host.deployCtl.ctlOp('dbg write', async () => {
      await this.host.ctl.dbgWrite(s.offset, bytes);
      await this.onDbgRead();
    });
  }

  async onDbgForce(): Promise<void> {
    const s = this.host.dbgSym;
    const bytes = s && this.dbgWriteBytes(s);
    if (!s || !bytes) return;
    const mh = this.host.dbgMaskHex.trim();
    let mask: Uint8Array | undefined;
    if (mh) {
      if (mh.length !== bytes.length * 2 || !/^[0-9a-fA-F]+$/.test(mh)) {
        this.host.ctlErr = 'the force mask must be hexadecimal with the same byte count as the value';
        this.host.requestUpdate();
        return;
      }
      mask = Uint8Array.from(mh.match(/../g)!.map((x) => parseInt(x, 16)));
    }
    await this.host.deployCtl.ctlOp('dbg force', async () => {
      const handle = await this.host.ctl.dbgForce(s.offset, bytes, mask);
      const mins = Number(this.host.dbgForceTtl);
      if (mins > 0) this.host.forceExpiry.set(handle, Date.now() + mins * 60_000);
      else this.host.forceExpiry.delete(handle);
      await this.onDbgRead();
    });
  }

  async onDbgBreak(): Promise<void> {
    const s = this.host.dbgSym;
    if (!s) return;
    const taskIdx = parseInt(this.host.brkTask, 10);
    let value: bigint;
    try {
      value = BigInt(this.host.brkVal.trim());
    } catch {
      /* not a plain integer — try the typed codec against the resolved
         symbol (encode → LE bytes → bigint compare value) */
      try {
        const b = codecForSym(s, this.host.dbgCodec).encode(this.host.brkVal.trim());
        if (b.length > 8) throw new Error('compare value exceeds 8 B');
        let v = 0n;
        for (let i = b.length - 1; i >= 0; i--) v = (v << 8n) | BigInt(b[i]!);
        value = v;
      } catch (e2) {
        this.host.ctlErr = `trigger: ${ctlErrText(e2)}`;
        this.host.requestUpdate();
        return;
      }
    }
    if (isNaN(taskIdx)) {
      this.host.ctlErr = 'pick the task this trigger applies to (0 = the first task)';
      this.host.requestUpdate();
      return;
    }
    const kind = Number(this.host.brkKind);
    await this.host.deployCtl.ctlOp(kind ? 'dbg capture' : 'dbg break', () =>
      (kind ? this.host.ctl.dbgCapture : this.host.ctl.dbgBreak).call(
        this.host.ctl,
        taskIdx,
        s.offset,
        s.size,
        Number(this.host.brkCmp),
        value,
      ),
    );
  }

  async onDbgBreakExpr(): Promise<void> {
    const taskIdx = parseInt(this.host.brkTask, 10);
    const expr = this.host.brkExpr.trim();
    if (isNaN(taskIdx)) {
      this.host.ctlErr = 'pick the task this trigger applies to (0 = the first task)';
      this.host.requestUpdate();
      return;
    }
    if (!expr) return;
    const kind = Number(this.host.brkKind);
    await this.host.deployCtl.ctlOp(kind ? 'dbg capture expr' : 'dbg break expr', () =>
      this.host.ctl.dbgBreakExpr(taskIdx, expr, kind === 1),
    );
  }

  onTraceChAdd(): void {
    const s = this.host.dbgSym;
    if (!s) return;
    if (s.size > 8) {
      this.host.ctlErr = 'a recorded channel can be at most 8 bytes';
      this.host.requestUpdate();
      return;
    }
    if (this.host.traceChs.length >= 8) {
      this.host.ctlErr = 'at most 8 channels can be recorded at once';
      this.host.requestUpdate();
      return;
    }
    this.host.traceChs.push({
      name: this.host.dbgSymName.trim() || `off${s.offset}`,
      off: s.offset,
      len: s.size,
    });
    this.host.requestUpdate();
  }

  onWatchChAdd(): void {
    const s = this.host.dbgSym;
    if (!s) return;
    if (s.size > 64) {
      this.host.ctlErr = 'a watched item can be at most 64 bytes';
      this.host.requestUpdate();
      return;
    }
    if (this.host.watchChs.length >= 16) {
      this.host.ctlErr = 'at most 16 items can be watched at once';
      this.host.requestUpdate();
      return;
    }
    this.host.watchChs.push({
      name: this.host.dbgSymName.trim() || `off${s.offset}`,
      off: s.offset,
      len: s.size,
    });
    this.host.requestUpdate();
  }

  async onWatchAdd(): Promise<void> {
    const items = this.host.watchChs;
    await this.host.deployCtl.ctlOp('watch add', async () => {
      await this.host.ctl.dbgWatchAdd(items.map((c) => ({ offset: c.off, len: c.len, name: c.name })));
      this.host.watchChs = [];
    });
  }

  async onWatchGet(handle: number): Promise<void> {
    await this.host.deployCtl.ctlOp('watch get', async () => {
      const items = await this.host.ctl.dbgWatchGet(handle);
      this.host.watchVals.set(
        handle,
        items.map((b) =>
          b.length ? [...b].map((x) => x.toString(16).padStart(2, '0')).join('') : 'stale',
        ),
      );
      this.host.requestUpdate();
    });
  }

  async onTraceArm(): Promise<void> {
    await this.host.deployCtl.ctlOp('trace arm', () =>
      this.host.ctl.dbgTraceConf(
        this.host.traceChs.map((c) => ({ offset: c.off, len: c.len })),
        this.host.traceNoFreeze,
      ),
    );
  }

  async onTraceRead(): Promise<void> {
    await this.host.deployCtl.ctlOp('trace read', async () => {
      const r = await this.host.ctl.dbgTraceRead(0n, 64);
      this.host.traceFrames = r.frames;
      this.host.traceFrameLen = r.frameLen;
      this.host.traceLines = r.frames.length
        ? r.frames
            .slice(0, 8)
            .map(
              (f) =>
                `#${f.seq} ${[...f.data].map((b) => b.toString(16).padStart(2, '0')).join(' ')}`,
            )
        : ['(ring empty)'];
      this.host.requestUpdate();
    });
  }

  /** decode one channel's bytes out of a frame (channels are packed
      consecutively, each `len` bytes, in traceChs order). */
  traceChannelValue(frame: DbgTraceFrame, chIdx: number): number | undefined {
    const ch = this.host.traceChs[chIdx];
    if (!ch) return undefined;
    /* channels are laid out in traceChs order within frame.data */
    let off = 0;
    for (let i = 0; i < chIdx; i++) off += this.host.traceChs[i]!.len;
    const bytes = frame.data.slice(off, off + ch.len);
    if (bytes.length < ch.len) return undefined;
    const c = defaultCodec(ch.len);
    const s = safeDecode(c, bytes);
    const n = Number(s);
    return Number.isFinite(n) ? n : undefined;
  }

  /** waveform chart: one polyline per recorded channel. */
  traceChart(): TemplateResult | typeof nothing {
    const frames = this.host.traceFrames;
    if (!frames?.length || !this.host.traceChs.length) return nothing;
    const w = 560,
      h = 120,
      pad = 4;
    const nCh = Math.min(this.host.traceChs.length, 8);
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
            >${this.host.traceChs[ch]!.name}</text
          >
          <polyline points=${pts} fill="none" stroke="hsl(${hue},70%,60%)" stroke-width="1" />
        </g>`;
      })}
    </svg>`;
  }
}
