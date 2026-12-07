/** composition layer: shadow, debug and diagnostic cards. */
import { html, nothing, TemplateResult } from 'lit';
import {ctlErrText, DBG_CMP, DbgState } from '../ctl';
import { hex } from '../typedval';
import { DBG_DIFF_KIND } from './config';
import { IdeProjectPane } from './project-pane';

export abstract class IdeDebugRender extends IdeProjectPane {
  /* forward composition contracts — later layers implement these
     members; the abstract declarations keep cross-layer calls typed. */
  protected abstract codecPicker(...args: any[]): any;
  protected abstract ctlOp(...args: any[]): any;
  protected abstract onDbgBreak(...args: any[]): any;
  protected abstract onDbgBreakExpr(...args: any[]): any;
  protected abstract onDbgForce(...args: any[]): any;
  protected abstract onDbgRead(...args: any[]): any;
  protected abstract onDbgResolve(...args: any[]): any;
  protected abstract onDbgWrite(...args: any[]): any;
  protected abstract onStateDiff(...args: any[]): any;
  protected abstract onTraceArm(...args: any[]): any;
  protected abstract onTraceChAdd(...args: any[]): any;
  protected abstract onTraceRead(...args: any[]): any;
  protected abstract onWatchAdd(...args: any[]): any;
  protected abstract onWatchChAdd(...args: any[]): any;
  protected abstract onWatchGet(...args: any[]): any;
  protected abstract refreshCtl(...args: any[]): any;
  protected abstract traceChart(...args: any[]): any;

  protected shadowCard(): TemplateResult | typeof nothing {
    if (!this.ctlOk || !this.prog) return nothing;
    const sh = this.shadow;
    const diffs = this.shadowDiffs ?? [];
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
          ?disabled=${this.prog.state !== 1}
          title="deploy a .tplc package and run it as the shadow candidate"
          @click=${() => this.querySelector<HTMLInputElement>('#plc-shpkg')?.click()}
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
                  @click=${() => this.ctlOp('shadow reset', () => this.ctl.shadowReset())}
                >
                  reset</button
                ><button
                  class="chip-btn"
                  title="unload the shadow candidate program"
                  @click=${() => this.ctlOp('shadow drop', () => this.ctl.shadowDrop())}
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
  protected onShadowPkgFile = async (e: Event): Promise<void> => {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    const bytes = new Uint8Array(await file.arrayBuffer());
    this.deployFrac = 0;
    this.requestUpdate();
    try {
      const uuid = await this.ctl.deploy(bytes, 0, (f) => {
        this.deployFrac = f;
        this.requestUpdate();
      });
      await this.ctl.shadowLoad(uuid);
      this.ctlErr = '';
      this.flash(
        `shadow candidate loaded: ${file.name} (${uuid.slice(0, 8)}) — it now runs beside the active program`,
      );
      await this.refreshCtl();
    } catch (e2) {
      this.ctlErr = `online change: ${ctlErrText(e2)}`;
    } finally {
      this.deployFrac = undefined;
      this.requestUpdate();
    }
  };

  /** confirm-with-summary, then adopt the shadow as the active program. */
  protected async onShadowPromote(): Promise<void> {
    const sh = this.shadow;
    if (!sh?.loaded) return;
    const n = this.shadowDiffs?.length ?? 0;
    const sum =
      `shadow ${sh.name ?? ''} (${sh.uuid?.slice(0, 8)}) becomes the active program.\n\n` +
      `cycles ${sh.cycles} · missed ${sh.missed} · ` +
      `${sh.diffCount} diff${sh.diffCount === 1n ? '' : 's'} ` +
      `(${n} shown)\n\n` +
      `the shadow's live state is adopted atomically; rollback stays armed.`;
    if (!(await this.confirmModal('Promote shadow program?', sum, 'promote'))) return;
    void this.ctlOp('shadow promote', async () => {
      const r = await this.ctl.shadowPromote();
      this.flash(`shadow program promoted — running epoch ${r.epoch}`);
    });
  }

  protected debugCard(d: DbgState): TemplateResult {
    const s = this.dbgSym;
    /* SHADOW.<sym> resolutions carry the shadow program uuid — compare
       against the shadow identity, not the active one */
    const stale = s && s.uuid !== (this.dbgSymShadow ? this.shadow?.uuid : d.uuid);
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
          .value=${this.dbgSymName}
          @input=${(e: Event) => (this.dbgSymName = (e.target as HTMLInputElement).value)}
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
                  ${this.dbgSymShadow ? 'shadow ' : ''}found — ${s.size}B at offset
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
                  !this.dbgSymShadow
                    ? html`<input
                          class="fbd-in"
                          placeholder="hex (e.g. 07000000)"
                          .value=${this.dbgWriteHex}
                          @input=${(e: Event) =>
                            (this.dbgWriteHex = (e.target as HTMLInputElement).value)}
                        />
                        ${this.codecPicker()}
                        <input
                          class="fbd-in"
                          placeholder=${this.dbgCodec ? `${this.dbgCodec} value` : 'typed value'}
                          .value=${this.dbgTypedVal}
                          @input=${(e: Event) => {
                            this.dbgTypedVal = (e.target as HTMLInputElement).value;
                            this.dbgTypedDirty = true;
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
                          .value=${this.dbgMaskHex}
                          @input=${(e: Event) =>
                            (this.dbgMaskHex = (e.target as HTMLInputElement).value)}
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
                          .value=${this.dbgForceTtl}
                          title="force expiry — the runtime keeps forces until cleared, so the IDE auto-clears them client-side (only while this page is open)"
                          @change=${(e: Event) =>
                            (this.dbgForceTtl = (e.target as HTMLSelectElement).value)}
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
      ${this.dbgHex ? html`<code class="plc-dbg-hex">${this.dbgHex}</code>` : nothing}
      ${this.dbgRawVal ? html`<code class="plc-dbg-hex">${this.dbgRawVal}</code>` : nothing}
      ${
        this.forces && this.forces.length > 0
          ? html`<div class="plc-forces">
              ${this.forces.map((f) => {
                const exp = this.forceExpiry.get(f.handle);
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
                      this.forceExpiry.delete(f.handle);
                      void this.ctlOp('force clear', () => this.ctl.dbgForceClear(f.handle));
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
                  this.forceExpiry.clear();
                  void this.ctlOp('force clear', () => this.ctl.dbgForceClear());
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
                .value=${this.brkKind}
                @change=${(e: Event) => (this.brkKind = (e.target as HTMLSelectElement).value)}
              >
                <option value="0">break task</option>
                <option value="1">capture on</option>
              </select>
              <input
                class="fbd-in plc-brk-task"
                .value=${this.brkTask}
                @input=${(e: Event) => (this.brkTask = (e.target as HTMLInputElement).value)}
              />
              <span class="plc-dim">when ${this.dbgSymName || 'sym'}</span>
              <select
                class="fbd-in"
                .value=${this.brkCmp}
                @change=${(e: Event) => (this.brkCmp = (e.target as HTMLSelectElement).value)}
              >
                ${DBG_CMP.map((c, i) => html`<option value=${i}>${c}</option>`)}
              </select>
              <input
                class="fbd-in"
                placeholder="value"
                .value=${this.brkVal}
                @input=${(e: Event) => (this.brkVal = (e.target as HTMLInputElement).value)}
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
                .value=${this.brkExpr}
                @input=${(e: Event) => (this.brkExpr = (e.target as HTMLInputElement).value)}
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
        this.breaks && this.breaks.length > 0
          ? html`<div class="plc-forces">
              ${this.breaks.map(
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
                        this.ctlOp('break clear', () => this.ctl.dbgBreakClear(b.handle))}
                    >
                      ×
                    </button>
                  </span>`,
              )}
              <button
                class="chip-btn"
                title="clear all breakpoints and captures"
                @click=${() => this.ctlOp('break clear', () => this.ctl.dbgBreakClear())}
              >
                clear all
              </button>
            </div>`
          : nothing
      }
      ${
        this.traceChs.length > 0
          ? html`<div class="plc-forces">
              <span class="plc-dim">record:</span>
              ${this.traceChs.map(
                (c, i) =>
                  html`<span class="plc-force-tag">
                    ${c.name} ${c.off}:${c.len}
                    <button
                      class="chip-btn"
                      title="remove this channel from the record list"
                      @click=${() => {
                        this.traceChs.splice(i, 1);
                        this.requestUpdate();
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
                  .checked=${this.traceNoFreeze}
                  @change=${(e: Event) =>
                    (this.traceNoFreeze = (e.target as HTMLInputElement).checked)}
                />
                don't freeze on trigger
              </label>
            </div>`
          : nothing
      }
      ${
        this.trace && this.trace.channels > 0
          ? html`<div class="plc-forces">
              <span
                class="plc-force-tag"
                title="the flight recorder captures one snapshot per program cycle into a ring buffer — read pulls the captured history out for inspection"
              >
                recorded ${this.trace.written} snapshots · ${this.trace.avail} in buffer
                ${this.trace.frozen ? ' · frozen (trigger hit)' : ' · recording…'}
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
                @click=${() => this.ctlOp('trace clear', () => this.ctl.dbgTraceClear())}
              >
                stop
              </button>
            </div>`
          : nothing
      }
      ${
        this.watchChs.length > 0
          ? html`<div class="plc-forces">
              <span class="plc-dim">watch items:</span>
              ${this.watchChs.map(
                (c, i) =>
                  html`<span class="plc-force-tag">
                    ${c.name} ${c.off}:${c.len}
                    <button
                      class="chip-btn"
                      title="remove this item from the watch list"
                      @click=${() => {
                        this.watchChs.splice(i, 1);
                        this.requestUpdate();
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
        this.watches && this.watches.length > 0
          ? html`<div class="plc-forces">
              ${this.watches.map(
                (wt) =>
                  html`<span class="plc-force-tag">
                    watch h${wt.handle} ${wt.items}×${wt.totalLen}B
                    ${wt.rateHz ? ` · ${wt.rateHz}Hz` : ''} ${wt.stale ? ' · STALE' : ''}
                    ${this.watchVals.get(wt.handle)?.map((v) => html` =${v}`)}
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
                        this.ctlOp('watch stream', () =>
                          this.ctl.dbgWatchStream(wt.handle, wt.rateHz ? 0 : 10),
                        )}
                    >
                      ${wt.rateHz ? 'stop' : 'stream'}
                    </button>
                    <button
                      class="chip-btn"
                      title="remove this watch group"
                      @click=${() => this.ctlOp('watch rm', () => this.ctl.dbgWatchRemove(wt.handle))}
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
        this.traceLines
          ? html`<details class="plc-trace-raw">
              <summary class="plc-dim">raw frames</summary>
              <code class="plc-dbg-hex">${this.traceLines.map((l) => html`${l}<br />`)}</code>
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
          this.stateDiff
            ? html`<span class="plc-dim">
                ${this.stateDiff.sameLayout ? 'same-layout' : 'migrated'} ·
                ${this.stateDiff.rules.length} rules</span
              >`
            : nothing
        }
      </div>
      ${
        this.stateDiff
          ? html`<div class="plc-forces">
              ${this.stateDiff.rules.map(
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
}
