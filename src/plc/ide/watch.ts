/** composition layer: watch expressions, history, CSV and dock pane. */
import { html, nothing, TemplateResult } from 'lit';
import { entryWritable } from '../mon';
import { icon } from '../../icons';
import { sparkline, evalWatchExpr } from './utils';
import { IdeNetworksTasks } from './networks-tasks';

export abstract class IdeWatch extends IdeNetworksTasks {
  protected sampleExprs(): void {
    const hub = this.hub;
    if (!hub) return;
    for (const ex of this.watchExprs) {
      const v = evalWatchExpr(ex, (n) => {
        const raw = hub.values.get(n);
        return typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : undefined;
      });
      if (v === undefined || !Number.isFinite(v)) continue;
      let h = this.exprHistories.get(ex);
      if (!h) this.exprHistories.set(ex, (h = []));
      if (h[h.length - 1] !== v) {
        h.push(v);
        if (h.length > 120) h.shift();
      }
    }
  }

  protected addWatchExpr(): void {
    const ex = this.watchExprInput.trim();
    if (!ex || this.watchExprs.includes(ex)) return;
    this.watchExprs.push(ex);
    this.watchExprInput = '';
    this.save();
    this.requestUpdate();
  }

  protected removeWatchExpr(i: number): void {
    const ex = this.watchExprs[i];
    this.watchExprs.splice(i, 1);
    if (ex) this.exprHistories.delete(ex);
    this.save();
    this.requestUpdate();
  }

  protected moveWatchExpr(i: number, dir: -1 | 1): void {
    const j = i + dir;
    if (j < 0 || j >= this.watchExprs.length) return;
    const arr = this.watchExprs;
    [arr[i], arr[j]] = [arr[j]!, arr[i]!];
    this.save();
    this.requestUpdate();
  }

  /** download one expression's sampled history as CSV. */
  protected exportWatchCsv(ex: string): void {
    const h = this.exprHistories.get(ex) ?? [];
    const csv = `sample,${ex.replaceAll(',', ';')}\n${h.map((v, k) => `${k},${v}`).join('\n')}\n`;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    a.download = `watch-${ex.replaceAll(/[^A-Za-z0-9_.-]+/g, '_').slice(0, 60)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  protected exprHistory(ex: string): number[] {
    return this.exprHistories.get(ex) ?? [];
  }

  protected watchPane(): TemplateResult {
    const hub = this.hub;
    const q = this.watchCatFilter.trim().toLowerCase();
    const entries = hub
      ? [...hub.params, ...hub.signals].filter(
          (e) =>
            (e.name.startsWith('plc.') || e.group.startsWith('plc')) &&
            (!q || e.name.toLowerCase().includes(q)),
        )
      : [];
    /* evaluate watch expressions against live catalog values */
    const exprRows = this.watchExprs.map((ex, i) => {
      const v = hub
        ? evalWatchExpr(ex, (n) => {
            const raw = hub.values.get(n);
            return typeof raw === 'number'
              ? raw
              : typeof raw === 'string'
                ? Number(raw)
                : undefined;
          })
        : undefined;
      return { ex, i, v };
    });
    return html`
      <div class="tile-scroll">
        <h3>Watch <span class="plc-dim">plc.* catalog entries</span></h3>
        ${
          hub
            ? html`<div class="plc-ops">
                <input
                  class="fbd-in wide"
                  list="plc-sig-names"
                  placeholder="expression e.g. plc.POU1.sp - plc.POU1.pv"
                  .value=${this.watchExprInput}
                  @input=${(e: Event) =>
                    (this.watchExprInput = (e.target as HTMLInputElement).value)}
                  @keydown=${(e: KeyboardEvent) => {
                    if (e.key === 'Enter') this.addWatchExpr();
                  }}
                />
                <button
                  class="chip-btn"
                  title="add the typed expression to the watch list"
                  @click=${() => this.addWatchExpr()}
                >
                  + expr
                </button>
              </div>`
            : nothing
        }
        ${
          exprRows.length
            ? html`<table class="plc-table">
                <thead>
                  <tr>
                    <th>expr</th>
                    <th>value</th>
                    <th>trend</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  ${exprRows.map(
                    ({ ex, i, v }) =>
                      html`<tr>
                        <td><code>${ex}</code></td>
                        <td class=${v === undefined ? 'plc-dim' : ''}>
                          ${v === undefined ? '—' : v}
                        </td>
                        <td>${v === undefined ? nothing : sparkline(this.exprHistory(ex))}</td>
                        <td class="plc-watch-ops">
                          <button
                            class="chip-btn"
                            title="move up"
                            ?disabled=${i === 0}
                            @click=${() => this.moveWatchExpr(i, -1)}
                          >
                            ↑
                          </button>
                          <button
                            class="chip-btn"
                            title="move down"
                            ?disabled=${i === this.watchExprs.length - 1}
                            @click=${() => this.moveWatchExpr(i, 1)}
                          >
                            ↓
                          </button>
                          <button
                            class="chip-btn"
                            title="download the sampled history as CSV"
                            @click=${() => this.exportWatchCsv(ex)}
                          >
                            csv
                          </button>
                          <button
                            class="chip-btn"
                            title="remove this watch expression"
                            @click=${() => this.removeWatchExpr(i)}
                          >
                            ×
                          </button>
                        </td>
                      </tr>`,
                  )}
                </tbody>
              </table>`
            : nothing
        }
        ${
          !hub
            ? html`<p class="plc-dim">
                No live data connection — use the plug icon in the left rail to connect, then values
                stream in.
              </p>`
            : entries.length || q
              ? html`
                  <div class="plc-ops">
                    <input
                      class="fbd-in"
                      placeholder="filter catalog entries…"
                      .value=${this.watchCatFilter}
                      @input=${(e: Event) => {
                        this.watchCatFilter = (e.target as HTMLInputElement).value;
                        this.requestUpdate();
                      }}
                    />
                    <span class="plc-dim">${entries.length} entries</span>
                  </div>
                  <table class="plc-table">
                    <thead>
                      <tr>
                        <th>name</th>
                        <th>kind</th>
                        <th>value</th>
                        <th>trend</th>
                        <th>force</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${entries.map(
                        (e) => html`
                          <tr>
                            <td>
                              <span class="plc-entry-name">${e.name}</span>
                              <button
                                class="chip-btn plc-watch-add"
                                title="add to the watch expression list"
                                @click=${() => {
                                  if (!this.watchExprs.includes(e.name)) {
                                    this.watchExprs.push(e.name);
                                    this.save();
                                    this.requestUpdate();
                                  }
                                }}
                              >
                                +watch
                              </button>
                            </td>
                            <td>${e.kind}</td>
                            <td>${hub.values.get(e.name) ?? '—'}</td>
                            <td>${sparkline(hub.history.get(e.name) ?? [])}</td>
                            <td>
                              ${
                                entryWritable(e)
                                  ? html`<input
                                        class="fbd-in plc-force-in"
                                        placeholder="val"
                                        @keydown=${(ev: KeyboardEvent) => {
                                          if (ev.key === 'Enter') {
                                            this.onForce(e, ev.target as HTMLInputElement);
                                          }
                                        }}
                                      />
                                      <button
                                        class="chip-btn"
                                        title="force this variable to the entered value (persists until force-clear)"
                                        @click=${(ev: Event) =>
                                          this.onForce(
                                            e,
                                            (ev.target as HTMLElement)
                                              .previousElementSibling as HTMLInputElement,
                                          )}
                                      >
                                        set
                                      </button>`
                                  : /^plc\.image\.[IQM]\.ch\./.test(e.name)
                                    ? html`<input
                                          class="fbd-in plc-force-in"
                                          placeholder="force"
                                          title="force this channel (BOOL channels only; persists until force-clear)"
                                          @keydown=${(ev: KeyboardEvent) => {
                                            if (ev.key === 'Enter') {
                                              void this.onImageForce(
                                                e,
                                                ev.target as HTMLInputElement,
                                              );
                                            }
                                          }}
                                        />
                                        <button
                                          class="chip-btn"
                                          title="force this %I/%Q channel (BOOL channels only; persists until force-clear)"
                                          @click=${(ev: Event) =>
                                            void this.onImageForce(
                                              e,
                                              (ev.target as HTMLElement)
                                                .previousElementSibling as HTMLInputElement,
                                            )}
                                        >
                                          force
                                        </button>`
                                    : nothing
                              }
                            </td>
                          </tr>
                        `,
                      )}
                    </tbody>
                  </table>
                `
              : html`<p class="plc-dim">
                  Nothing to watch yet. Deploy and start a program, then add variables with
                  <strong>+ expr</strong> above — type a variable or block pin name (e.g.
                  <code>ctu1.CV</code>) and its live value appears here.
                </p>`
        }
      </div>
    `;
  }

  // ---- alarms --------------------------------------------------------
}
