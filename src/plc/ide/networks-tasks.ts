/** composition layer: network ordering and task table editing. */
import { html, TemplateResult } from 'lit';
import { Pou, Task, TaskTrigger } from '../model';
import { sparkline } from './utils';
import type { TetherPlcIde } from '../plc-ide';

export class NetTasksCtl {
  constructor(private host: TetherPlcIde) {}
  moveNetwork(pou: Pou, dir: -1 | 1): void {
    const i = this.host.selNet;
    const j = i + dir;
    if (j < 0 || j >= pou.networks.length) return;
    const [n] = pou.networks.splice(i, 1);
    pou.networks.splice(j, 0, n!);
    this.host.selNet = j;
    this.host.save();
  }

  addNetwork(pou: Pou, kind: 'fbd' | 'ld' = 'fbd'): void {
    pou.networks.push({
      id: `net${pou.networks.length + 1}`,
      kind,
      label: '',
      comments: [],
      assocs: [],
      labels: [],
      jumps: [],
      returns: [],
      blocks: [],
      wires: [],
    });
    this.host.selNet = pou.networks.length - 1;
    this.host.save();
  }

  // ---- tasks ---------------------------------------------------------

  tasksPane(): TemplateResult {
    const tasks = this.host.project.fbd.tasks;
    const progs = this.host.project.fbd.pous.filter((p) => p.kind === 'program');
    return html`
      <div class="tile-scroll">
        <h3>
          Tasks
          <button
            class="chip-btn"
            title="add a task binding program POUs to a scan period"
            @click=${() => this.addTask()}
          >
            + task
          </button>
        </h3>
        ${
          tasks.length
            ? html`
                <table class="plc-table">
                  <thead>
                    <tr>
                      <th>name</th>
                      <th>kind</th>
                      <th>period (ms)</th>
                      <th>trigger</th>
                      <th>priority</th>
                      <th>programs</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    ${tasks.map(
                      (t, ti) => html`
                        <tr>
                          <td>
                            <input
                              class="fbd-in"
                              .value=${t.name}
                              @change=${(e: Event) =>
                                this.editTask(ti, { name: (e.target as HTMLInputElement).value })}
                            />
                          </td>
                          <td>
                            <select
                              class="fbd-in"
                              .value=${t.kind ?? 'cyclic'}
                              @change=${(e: Event) =>
                                this.editTask(ti, {
                                  kind: (e.target as HTMLSelectElement).value as Task['kind'],
                                  trigger:
                                    (e.target as HTMLSelectElement).value === 'event'
                                      ? (t.trigger ?? { type: 'rise' })
                                      : undefined,
                                })}
                            >
                              <option value="cyclic">cyclic</option>
                              <option value="freewheeling">freewheel</option>
                              <option value="event">event</option>
                            </select>
                          </td>
                          <td>
                            ${
                              (t.kind ?? 'cyclic') === 'cyclic'
                                ? html`<input
                                    class="fbd-in"
                                    type="number"
                                    min="1"
                                    .value=${String(t.period_ns / 1e6)}
                                    @change=${(e: Event) =>
                                      this.editTask(ti, {
                                        period_ns:
                                          Math.max(
                                            1,
                                            Number((e.target as HTMLInputElement).value),
                                          ) * 1e6,
                                      })}
                                  />`
                                : html`<span class="plc-dim">—</span>`
                            }
                          </td>
                          <td>
                            ${
                              (t.kind ?? 'cyclic') === 'event'
                                ? html`<span class="plc-task-trig">
                                    <select
                                      class="fbd-in"
                                      .value=${t.trigger?.type ?? 'rise'}
                                      @change=${(e: Event) =>
                                        this.editTask(ti, {
                                          trigger: {
                                            type: (e.target as HTMLSelectElement)
                                              .value as TaskTrigger['type'],
                                            signal: t.trigger?.signal,
                                          },
                                        })}
                                    >
                                      <option value="rise">rise</option>
                                      <option value="level">level</option>
                                      <option value="manual">manual</option>
                                    </select>
                                    ${
                                      (t.trigger?.type ?? 'rise') !== 'manual'
                                        ? html`<input
                                            class="fbd-in"
                                            list="plc-sig-names"
                                            placeholder="GVL.sig / PROG.var / %IX0.0"
                                            .value=${t.trigger?.signal ?? ''}
                                            @change=${(e: Event) =>
                                              this.editTask(ti, {
                                                trigger: {
                                                  type: t.trigger?.type ?? 'rise',
                                                  signal: (e.target as HTMLInputElement).value,
                                                },
                                              })}
                                          />`
                                        : ''
                                    }
                                  </span>`
                                : html`<span class="plc-dim">—</span>`
                            }
                          </td>
                          <td>
                            <input
                              class="fbd-in"
                              type="number"
                              min="0"
                              .value=${String(t.priority)}
                              @change=${(e: Event) =>
                                this.editTask(ti, {
                                  priority: Number((e.target as HTMLInputElement).value),
                                })}
                            />
                          </td>
                          <td>
                            ${progs.map(
                              (p) => html`
                                <label class="plc-task-prog">
                                  <input
                                    type="checkbox"
                                    .checked=${t.programs.includes(p.name)}
                                    @change=${(e: Event) =>
                                      this.toggleTaskProgram(
                                        ti,
                                        p.name,
                                        (e.target as HTMLInputElement).checked,
                                      )}
                                  />
                                  ${p.name}
                                </label>
                              `,
                            )}
                          </td>
                          <td>
                            <button
                              class="chip-btn"
                              title="delete this task"
                              @click=${() => this.delTask(ti)}
                            >
                              ✕
                            </button>
                          </td>
                        </tr>
                      `,
                    )}
                  </tbody>
                </table>
              `
            : html`<p class="plc-dim">
                No tasks yet. A task decides how often your program runs — e.g. a
                <em>cyclic</em> task every 10&nbsp;ms is the common default. Click
                <strong>+ task</strong> above, keep the defaults, and assign your program to it;
                without a task the program compiles but never executes.
              </p>`
        }
      </div>
    `;
  }

  addTask(): void {
    let n = this.host.project.fbd.tasks.length + 1;
    while (this.host.project.fbd.tasks.some((t) => t.name === `task${n}`)) n++;
    this.host.project.fbd.tasks.push({
      name: `task${n}`,
      period_ns: 10e6,
      priority: 1,
      programs: this.host.project.fbd.pous.filter((p) => p.kind === 'program').map((p) => p.name),
    });
    this.host.save();
  }

  delTask(i: number): void {
    this.host.project.fbd.tasks.splice(i, 1);
    this.host.save();
  }

  editTask(i: number, patch: Partial<Task>): void {
    Object.assign(this.host.project.fbd.tasks[i]!, patch);
    this.host.save();
  }

  toggleTaskProgram(i: number, prog: string, on: boolean): void {
    const t = this.host.project.fbd.tasks[i];
    if (!t) return;
    t.programs = on ? [...new Set([...t.programs, prog])] : t.programs.filter((p) => p !== prog);
    this.host.save();
  }

  // ---- watch ---------------------------------------------------------

  /** push one sample per watch expression into its sparkline history. */
}
