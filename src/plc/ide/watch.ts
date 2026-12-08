/** watch expressions feature — controller for TetherPlcIde: expression
    sampling/history, the Watch dock pane, CSV export. State lives on
    the host element. */
import { html, nothing, TemplateResult } from 'lit';
import { entryWritable } from '../mon';
import { sparkline, evalWatchExpr } from './utils';
import type { TetherPlcIde } from '../plc-ide';

export class WatchCtl {
  constructor(private host: TetherPlcIde) {}

  sampleExprs(): void {
    const host = this.host;
    const hub = host.hub;
    if (!hub) return;
    for (const ex of host.watchExprs) {
      const v = evalWatchExpr(ex, (n) => {
        const raw = hub.values.get(n);
        return typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : undefined;
      });
      if (v === undefined || !Number.isFinite(v)) continue;
      let h = host.exprHistories.get(ex);
      if (!h) host.exprHistories.set(ex, (h = []));
      if (h[h.length - 1] !== v) {
        h.push(v);
        if (h.length > 120) h.shift();
      }
    }
  }

  addWatchExpr(): void {
    const host = this.host;
    const ex = host.watchExprInput.trim();
    if (!ex || host.watchExprs.includes(ex)) return;
    host.watchExprs.push(ex);
    host.watchExprInput = '';
    host.save();
    host.requestUpdate();
  }

  removeWatchExpr(i: number): void {
    const host = this.host;
    const ex = host.watchExprs[i];
    host.watchExprs.splice(i, 1);
    if (ex) host.exprHistories.delete(ex);
    host.save();
    host.requestUpdate();
  }

  moveWatchExpr(i: number, dir: -1 | 1): void {
    const host = this.host;
    const j = i + dir;
    if (j < 0 || j >= host.watchExprs.length) return;
    const arr = host.watchExprs;
    [arr[i], arr[j]] = [arr[j]!, arr[i]!];
    host.save();
    host.requestUpdate();
  }

  /** download one expression's sampled history as CSV. */
  exportWatchCsv(ex: string): void {
    const h = this.host.exprHistories.get(ex) ?? [];
    const csv = `sample,${ex.replaceAll(',', ';')}\n${h.map((v, k) => `${k},${v}`).join('\n')}\n`;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    a.download = `watch-${ex.replaceAll(/[^A-Za-z0-9_.-]+/g, '_').slice(0, 60)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  exprHistory(ex: string): number[] {
    return this.host.exprHistories.get(ex) ?? [];
  }

  watchPane(): TemplateResult {
    const host = this.host;
    const hub = host.hub;
    const q = host.watchCatFilter.trim().toLowerCase();
    const entries = hub
      ? [...hub.params, ...hub.signals].filter(
          (e) =>
            (e.name.startsWith('plc.') || e.group.startsWith('plc')) &&
            (!q || e.name.toLowerCase().includes(q)),
        )
      : [];
    /* evaluate watch expressions against live catalog values */
    const exprRows = host.watchExprs.map((ex, i) => {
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
                  .value=${host.watchExprInput}
                  @input=${(e: Event) =>
                    (host.watchExprInput = (e.target as HTMLInputElement).value)}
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
                            ?disabled=${i === host.watchExprs.length - 1}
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
                      .value=${host.watchCatFilter}
                      @input=${(e: Event) => {
                        host.watchCatFilter = (e.target as HTMLInputElement).value;
                        host.requestUpdate();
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
                                  if (!host.watchExprs.includes(e.name)) {
                                    host.watchExprs.push(e.name);
                                    host.save();
                                    host.requestUpdate();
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
                                            host.stnavCtl.onForce(e, ev.target as HTMLInputElement);
                                          }
                                        }}
                                      />
                                      <button
                                        class="chip-btn"
                                        title="force this variable to the entered value (persists until force-clear)"
                                        @click=${(ev: Event) =>
                                          host.stnavCtl.onForce(
                                            e,
                                            (ev.target as HTMLElement)
                                              .previousElementSibling as HTMLInputElement,
                                          )}
                                        }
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
                                              void host.stnavCtl.onImageForce(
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
                                            void host.stnavCtl.onImageForce(
                                              e,
                                              (ev.target as HTMLElement)
                                                .previousElementSibling as HTMLInputElement,
                                            )}
                                          }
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
}
