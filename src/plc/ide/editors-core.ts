/** composition layer: interface/global variable editing. */
import { html, nothing, TemplateResult } from 'lit';
import { IfaceVar, Pou } from '../model';
import { IdeExplorer } from './explorer';

export abstract class IdeEditorsCore extends IdeExplorer {
  protected addIfaceVar(pou: Pou): void {
    let n = pou.interface.length + 1;
    while (pou.interface.some((v) => v.name === `var${n}`)) n++;
    pou.interface.push({ name: `var${n}`, kind: 'var', type: 'INT' });
    this.save();
  }

  protected delIfaceVar(pou: Pou, i: number): void {
    pou.interface.splice(i, 1);
    this.save();
  }

  protected editIfaceVar(pou: Pou, i: number, patch: Partial<IfaceVar>): void {
    Object.assign(pou.interface[i]!, patch);
    this.save();
  }

  // ---- globals ---------------------------------------------------------

  /** VAR_GLOBAL table — same columns as a POU interface, kind forced
      to var_global; emits a `g.<name>` symbol in the compiled package. */
  protected globalsDetail(): TemplateResult {
    const gvars = this.project.fbd.global_vars;
    return html`
      <h3>globals <span class="plc-dim">VAR_GLOBAL</span></h3>
      <p class="plc-dim">
        Shared variables visible to every POU. Located globals carry an
        <code>at</code> process-image address.
      </p>
      <h4>
        variables
        <button
          class="chip-btn"
          title="add a VAR_GLOBAL variable shared by all POUs"
          @click=${this.addGlobalVar}
        >
          + var
        </button>
      </h4>
      <table class="plc-table">
        <thead>
          <tr>
            <th>name</th>
            <th>type</th>
            <th>init</th>
            <th>at</th>
            <th>retain</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          ${gvars.map(
            (v, vi) => html`
              <tr>
                <td>
                  <input
                    class="fbd-in"
                    .value=${v.name}
                    @change=${(e: Event) =>
                      this.editGlobalVar(vi, { name: (e.target as HTMLInputElement).value })}
                  />
                </td>
                <td>
                  <input
                    class="fbd-in"
                    .value=${v.type}
                    @change=${(e: Event) =>
                      this.editGlobalVar(vi, { type: (e.target as HTMLInputElement).value })}
                  />
                </td>
                <td>
                  <input
                    class="fbd-in"
                    .value=${v.init ?? ''}
                    @change=${(e: Event) =>
                      this.editGlobalVar(vi, { init: (e.target as HTMLInputElement).value })}
                  />
                </td>
                <td>
                  <input
                    class="fbd-in"
                    list="plc-sig-names"
                    .value=${v.at ?? ''}
                    placeholder="%MW0 / %QX0.0"
                    @change=${(e: Event) =>
                      this.editGlobalVar(vi, { at: (e.target as HTMLInputElement).value })}
                  />
                </td>
                <td>
                  <input
                    type="checkbox"
                    .checked=${v.retain === true}
                    @change=${(e: Event) =>
                      this.editGlobalVar(vi, {
                        retain: (e.target as HTMLInputElement).checked || undefined,
                      })}
                  />
                </td>
                <td>
                  <button
                    class="chip-btn"
                    title="remove this global variable"
                    @click=${() => this.delGlobalVar(vi)}
                  >
                    ✕
                  </button>
                </td>
              </tr>
            `,
          )}
          ${
            gvars.length
              ? nothing
              : html`<tr>
                  <td colspan="6" class="plc-dim">No globals — add shared variables here.</td>
                </tr>`
          }
        </tbody>
      </table>
    `;
  }

  protected addGlobalVar(): void {
    const gv = this.project.fbd.global_vars;
    let n = gv.length + 1;
    while (gv.some((v) => v.name === `gVar${n}`)) n++;
    gv.push({ name: `gVar${n}`, kind: 'var_global', type: 'INT' });
    this.save();
  }

  protected delGlobalVar(i: number): void {
    this.project.fbd.global_vars.splice(i, 1);
    this.save();
  }

  protected editGlobalVar(i: number, patch: Partial<IfaceVar>): void {
    const gv = this.project.fbd.global_vars;
    gv[i] = { ...gv[i]!, ...patch, kind: 'var_global' };
    this.save();
  }

  // ---- ST ------------------------------------------------------------

  /** ST editor for the selected POU — workbench editor area, no own
      tree (POU selection lives in the explorer sidebar / tab bar). */
}
