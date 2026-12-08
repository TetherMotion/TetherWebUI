/** composition layer: explorer tree, context menus and POU detail. */
import { html, nothing, TemplateResult } from 'lit';
import { showContextMenu } from '../../ctxmenu';
import { renamePou } from '../stnav';
import { Block, IfaceKind, Pou } from '../model';
import { icon } from '../../icons';
import { IFACE_KINDS } from './config';
import type { TetherPlcIde } from '../plc-ide';

export class ExplorerCtl {
  constructor(private host: TetherPlcIde) {}
  /* forward composition contracts — later layers implement these
     members; the abstract declarations keep cross-layer calls typed. */

  /** The workbench sidebar tree — POUs, networks, globals, tasks,
      libraries. Clicks open editor tabs instead of switching panes. */
  explorerTree(): TemplateResult {
    const fbd = this.host.project.fbd;
    const sel = this.host.selPou;
    return html`
      <div class="plc-tree">
        <div
          class="plc-tree-head plc-tree-proj"
          title="the open project — select or create another from the top bar"
          @contextmenu=${(e: MouseEvent) => this.projectMenu(e)}
        >
          ${icon('folder')}
          <span class="plc-tree-projname">${this.host.projInfo?.name ?? fbd.project}</span>
          <span class="plc-dim plc-tree-proot"
            >${this.host.projInfo ? this.host.projInfo.root : 'browser-local — no workspace'}</span
          >
        </div>
        <div class="plc-tree-head">
          ${icon('boxes')}<span
            title="Program Organization Units — the programs, function blocks and functions your application is built from (IEC 61131-3)"
            >POUs</span
          >
          <button
            class="chip-btn"
            title="add a Program — top-level cyclic logic, bound to a task and run every scan"
            @click=${() => this.host.persistCtl.onNewPou('program')}
          >
            +PRG
          </button>
          <button
            class="chip-btn"
            title="add a Function Block — reusable stateful logic with its own memory (timers, counters, edge detection)"
            @click=${() => this.host.persistCtl.onNewPou('function_block')}
          >
            +FB
          </button>
          <button
            class="chip-btn"
            title="add a Function — stateless reusable logic; same inputs always give the same output"
            @click=${() => this.host.persistCtl.onNewPou('function')}
          >
            +FN
          </button>
        </div>
        ${fbd.pous.map(
          (pou) => html`
            <div
              class="plc-tree-pou ${sel === pou.id ? 'sel' : ''}"
              title="${pou.kind === 'program' ? 'program — top-level cyclic logic' : pou.kind === 'function_block' ? 'function block — stateful reusable logic' : 'function — stateless reusable logic'} — click to edit, right-click for actions"
              @click=${() => {
                this.host.selNet = 0;
                this.host.openTab(pou.id, 'fbd');
              }}
              @contextmenu=${(e: MouseEvent) => this.pouMenu(e, pou)}
            >
              ${icon(pou.kind === 'program' ? 'boxes' : pou.kind === 'function_block' ? 'workflow' : 'code')}
              <span class="plc-kind"
                >${pou.kind === 'program' ? 'PRG' : pou.kind === 'function_block' ? 'FB' : 'FUN'}</span
              >
              ${pou.name}
            </div>
            ${
              sel === pou.id
                ? pou.networks.map(
                    (n, i) => html`
                      <div
                        class="plc-tree-net ${this.host.selNet === i ? 'sel' : ''}"
                        title="network — one sheet/rung of wired blocks inside the POU, executed top to bottom"
                        @click=${() => {
                          this.host.selNet = i;
                          this.host.openTab(pou.id, 'fbd');
                        }}
                        @contextmenu=${(e: MouseEvent) => this.netMenu(e, pou, i)}
                      >
                        net ${i + 1}${n.label ? ` · ${n.label}` : ''}
                        <span class="plc-dim">(${n.blocks.length}b ${n.wires.length}w)</span>
                      </div>
                    `,
                  )
                : nothing
            }
          `,
        )}
        <div
          class="plc-tree-pou ${this.host.selPou === '__globals' ? 'sel' : ''}"
          title="global variables — declared once, visible to every POU in the project"
          @click=${() => this.host.openTab('__globals', 'globals')}
          @contextmenu=${(e: MouseEvent) => this.globalsMenu(e)}
        >
          ${icon('braces')} <span class="plc-kind">VAR</span> globals
        </div>
        ${
          fbd.tasks.length
            ? html`<div class="plc-tree-head">${icon('timer')}<span>Tasks</span></div>
                ${fbd.tasks.map(
                  (t, ti) =>
                    html`<div
                      class="plc-tree-net"
                      title="task ${t.name} — ${t.period_ns / 1e6}ms period"
                      @click=${() => this.host.alarmsEventsCtl.gotoActivity('configure', 'tasks')}
                      @contextmenu=${(e: MouseEvent) => this.taskMenu(e, ti)}
                    >
                      ${t.name} <span class="plc-dim">${t.period_ns / 1e6}ms</span>
                    </div>`,
                )}`
            : nothing
        }
        <div class="plc-tree-head">
          ${icon('book-open')}<span>Libraries</span>
          <label
            class="chip-btn"
            title="attach a .st source file manually — installed libraries are added automatically when the project uses them"
          >
            + .st
            <input
              type="file"
              accept=".st,text/plain"
              hidden
              @change=${(e: Event) => this.host.editorsDocsCtl.onAttachLibrary(e)}
            />
          </label>
        </div>
        ${this.libraryRows()}
      </div>
    `;
  }

  /** Attached library sources — stSources that aren't a POU of the same
      name — shared by the Explorer tree and Configure → Libraries. */
  libraryRows(): TemplateResult {
    const pouNames = new Set(this.host.project.fbd.pous.map((p) => p.name.toUpperCase()));
    const libs = Object.keys(this.host.project.stSources).filter(
      (n) => this.host.project.stSources[n]!.trim() && !pouNames.has(n.toUpperCase()),
    );
    if (!libs.length) {
      return html`<p class="plc-dim">
        no library sources yet — they appear automatically when the project uses an
        installed-library block, or attach one with + .st.
      </p>`;
    }
    return html`${libs.map(
      (n) =>
        html`<div
          class="plc-tree-net plc-tree-lib"
          @click=${() => {
            this.host.alarmsEventsCtl.gotoActivity('program', 'explorer');
            this.host.openTab(n, 'lib');
          }}
          @contextmenu=${(e: MouseEvent) => this.libraryMenu(e, n)}
        >
          ${icon('code')} ${n} <span class="plc-dim">${this.host.project.stSources[n]!.length} B</span>
          <button class="chip-btn" title="detach source" @click=${() => this.host.editorsDocsCtl.detachSource(n)}>
            ✕
          </button>
        </div>`,
    )}`;
  }

  // ---- explorer context menus -------------------------------------------

  projectMenu(e: MouseEvent): void {
    e.preventDefault();
    showContextMenu(e.clientX, e.clientY, [
      {
        label: 'Select / create project…',
        title: 'open the project picker — switch workspace, open or scaffold a new project',
        action: () => this.host.projectCtl.openProjectPicker(),
      },
      {
        label: 'Project settings…',
        title: 'open Configure → Project (manifest, sources, UI document)',
        action: () => this.host.alarmsEventsCtl.gotoActivity('configure', 'project'),
      },
    ]);
  }

  pouMenu(e: MouseEvent, pou: Pou): void {
    e.preventDefault();
    showContextMenu(e.clientX, e.clientY, [
      {
        label: 'Open FBD',
        title: `open ${pou.name} in the function-block diagram editor`,
        action: () => {
          this.host.selNet = 0;
          this.host.openTab(pou.id, 'fbd');
        },
      },
      {
        label: 'Open ST source',
        title: `open ${pou.name}'s structured-text source`,
        action: () => void this.host.stnavCtl.openStSource(pou.name),
      },
      { sep: true },
      {
        label: 'Duplicate POU',
        title: `deep-copy ${pou.name} — networks, blocks, wires and ST source — as ${pou.name}_copy`,
        action: () => this.duplicatePou(pou),
      },
      {
        label: 'Rename…',
        title: `rename ${pou.name} — updates call sites in ST sources and task bindings`,
        action: () => this.renamePouItem(pou),
      },
      { sep: true },
      {
        label: 'Delete POU',
        danger: true,
        title: `remove ${pou.name}, its ST source and its task bindings — cannot be undone`,
        action: () => this.onDelPou(pou),
      },
    ]);
  }

  netMenu(e: MouseEvent, pou: Pou, i: number): void {
    e.preventDefault();
    const n = pou.networks[i]!;
    showContextMenu(e.clientX, e.clientY, [
      {
        label: `Open net ${i + 1}`,
        title: `switch to network ${i + 1}${n.label ? ` (${n.label})` : ''} — ${n.blocks.length} blocks, ${n.wires.length} wires`,
        action: () => {
          this.host.selNet = i;
          this.host.openTab(pou.id, 'fbd');
        },
      },
      {
        label: 'Move earlier',
        title: 'run this network before the previous one',
        disabled: i === 0,
        action: () => {
          this.host.selNet = i;
          this.host.netTasksCtl.moveNetwork(pou, -1);
        },
      },
      {
        label: 'Move later',
        title: 'run this network after the next one',
        disabled: i >= pou.networks.length - 1,
        action: () => {
          this.host.selNet = i;
          this.host.netTasksCtl.moveNetwork(pou, 1);
        },
      },
      { sep: true },
      {
        label: 'Add FBD network',
        title: 'append a new function-block diagram network to this POU',
        action: () => this.host.netTasksCtl.addNetwork(pou, 'fbd'),
      },
      {
        label: 'Add LD network',
        title: 'append a new ladder-diagram network to this POU',
        action: () => this.host.netTasksCtl.addNetwork(pou, 'ld'),
      },
      { sep: true },
      {
        label: 'Delete network',
        danger: true,
        title: 'remove this network and all its blocks/wires — cannot be undone',
        action: () => this.delNetwork(pou, i),
      },
    ]);
  }

  globalsMenu(e: MouseEvent): void {
    e.preventDefault();
    showContextMenu(e.clientX, e.clientY, [
      {
        label: 'Open globals',
        title: 'open the VAR_GLOBAL table — shared variables visible to every POU',
        action: () => this.host.openTab('__globals', 'globals'),
      },
      {
        label: 'Add variable…',
        title: 'open globals and append a new VAR_GLOBAL entry',
        action: () => {
          this.host.openTab('__globals', 'globals');
          this.host.ifaceVarsCtl.addGlobalVar();
        },
      },
    ]);
  }

  taskMenu(e: MouseEvent, i: number): void {
    e.preventDefault();
    const t = this.host.project.fbd.tasks[i];
    if (!t) return;
    showContextMenu(e.clientX, e.clientY, [
      {
        label: 'Open Tasks settings',
        title: `edit ${t.name} — period ${t.period_ns / 1e6}ms, priority ${t.priority}, bound programs`,
        action: () => this.host.alarmsEventsCtl.gotoActivity('configure', 'tasks'),
      },
      {
        label: 'Delete task',
        danger: true,
        title: `remove ${t.name} — its programs stop being scheduled`,
        action: () => this.host.netTasksCtl.delTask(i),
      },
    ]);
  }

  libraryMenu(e: MouseEvent, name: string): void {
    e.preventDefault();
    showContextMenu(e.clientX, e.clientY, [
      {
        label: 'Open source',
        title: `open ${name} in the ST editor`,
        action: () => {
          this.host.alarmsEventsCtl.gotoActivity('program', 'explorer');
          this.host.openTab(name, 'lib');
        },
      },
      {
        label: 'Detach source',
        danger: true,
        title: `remove ${name} from the project — blocks using it will no longer resolve`,
        action: () => this.host.editorsDocsCtl.detachSource(name),
      },
    ]);
  }

  /** Deep-copy a POU — networks, blocks, wires, annotations and its ST
      source — under `<name>_copy` (suffixed until unique). Node ids are
      remapped so they stay unique inside the new POU. */
  duplicatePou(pou: Pou): void {
    const fbd = this.host.project.fbd;
    const base = `${pou.name}_copy`;
    let name = base;
    for (let n = 2; fbd.pous.some((p) => p.name.toUpperCase() === name.toUpperCase()); n++)
      name = `${base}${n}`;
    const clone = structuredClone(pou) as Pou;
    clone.id = name;
    clone.name = name;
    /* ids come from one per-POU counter — find its ceiling, then remap
       every node id in the clone through a single old→new map */
    let next = 1;
    for (const net of pou.networks)
      for (const coll of [net.blocks, net.wires, net.comments, net.labels, net.jumps, net.returns])
        for (const node of coll) next = Math.max(next, (node as { id: number }).id + 1);
    const remap = new Map<number, number>();
    const nid = (old: number): number => {
      let v = remap.get(old);
      if (v === undefined) {
        v = next++;
        remap.set(old, v);
      }
      return v;
    };
    for (const net of clone.networks) {
      for (const b of net.blocks) b.id = nid(b.id);
      for (const w of net.wires) {
        const src = w.src.block;
        const dsts = w.dsts.map((d) => ({ block: d.block, port: d.port }));
        w.id = nid(w.id);
        w.src = { block: remap.get(src)!, port: w.src.port };
        w.dsts = dsts.map((d) => ({ block: remap.get(d.block)!, port: d.port }));
      }
      for (const a of net.assocs) a.dst.block = remap.get(a.dst.block)!;
      for (const c of net.comments) c.id = nid(c.id);
      for (const l of net.labels) l.id = nid(l.id);
      for (const j of net.jumps) j.id = nid(j.id);
      for (const r of net.returns) r.id = nid(r.id);
    }
    const at = fbd.pous.indexOf(pou);
    fbd.pous.splice(at < 0 ? fbd.pous.length : at + 1, 0, clone);
    if (this.host.project.stSources[pou.name] !== undefined)
      this.host.project.stSources[name] = this.host.project.stSources[pou.name]!;
    this.host.selPou = name;
    this.host.selNet = 0;
    this.host.openTab(name, 'fbd');
    this.host.save();
    this.host.status = `duplicated ${pou.name} → ${name}`;
  }

  /** Rename a POU project-wide — same semantics as the ST-editor rename:
      stSources keys + call sites, fbd name, task program bindings. */
  renamePouItem(pou: Pou): void {
    const nw = window.prompt(`Rename '${pou.name}' to:`, pou.name);
    if (!nw || nw === pou.name || !/^[A-Za-z_]\w*$/.test(nw)) return;
    if (this.host.project.fbd.pous.some((p) => p !== pou && p.name.toUpperCase() === nw.toUpperCase())) {
      this.host.status = `rename failed — '${nw}' already exists`;
      return;
    }
    const r = renamePou(this.host.stnavCtl.stNavWorld(), pou.name, nw);
    this.host.project.stSources = r.stSources;
    for (const p of this.host.project.fbd.pous)
      if (p.name.toUpperCase() === pou.name.toUpperCase()) p.name = nw;
    for (const tk of this.host.project.fbd.tasks ?? []) {
      const progs = (tk as { programs?: string[] }).programs;
      if (progs)
        for (let i = 0; i < progs.length; i++)
          if (progs[i]!.toUpperCase() === pou.name.toUpperCase()) progs[i] = nw;
    }
    this.host.save();
    this.host.status = `renamed ${pou.name} → ${nw}`;
  }

  delNetwork(pou: Pou, i: number): void {
    if (i < 0 || i >= pou.networks.length) return;
    pou.networks.splice(i, 1);
    /* keep selNet on the same network — indices above the deleted one
       shift down; clamp into range (a POU may end up with zero nets) */
    if (i < this.host.selNet) this.host.selNet--;
    this.host.selNet = Math.max(0, Math.min(this.host.selNet, pou.networks.length - 1));
    this.host.save();
  }

  selPouDetail(): TemplateResult {
    if (this.host.selPou === '__globals') return this.host.ifaceVarsCtl.globalsDetail();
    const pou = this.host.project.fbd.pous.find((p) => p.id === this.host.selPou);
    if (!pou) return html`<p class="plc-dim">Select a POU, or create one.</p>`;
    return html`
      <h3>
        ${pou.name} <span class="plc-dim">${pou.kind}</span>
        <button
          class="chip-btn"
          title="delete this POU and detach its ST source"
          @click=${() => this.onDelPou(pou)}
        >
          delete pou
        </button>
      </h3>
      ${
        pou.kind === 'function'
          ? html`<div class="plc-dim">
              return type
              <input
                class="fbd-in"
                .value=${pou.ret_ty ?? 'REAL'}
                @change=${(e: Event) => {
                  pou.ret_ty = (e.target as HTMLInputElement).value.trim() || 'REAL';
                  this.host.save();
                  this.host.requestUpdate();
                }}
              />
            </div>`
          : nothing
      }
      <h4>
        interface
        <button
          class="chip-btn"
          title="add an interface variable to this POU"
          @click=${() => this.host.ifaceVarsCtl.addIfaceVar(pou)}
        >
          + var
        </button>
      </h4>
      <table class="plc-table">
        <thead>
          <tr>
            <th>name</th>
            <th>kind</th>
            <th>type</th>
            <th>init</th>
            <th>at</th>
            <th>retain</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          ${pou.interface.map(
            (v, vi) => html`
              <tr>
                <td>
                  <input
                    class="fbd-in"
                    .value=${v.name}
                    @change=${(e: Event) =>
                      this.host.ifaceVarsCtl.editIfaceVar(pou, vi, { name: (e.target as HTMLInputElement).value })}
                  />
                </td>
                <td>
                  <select
                    .value=${v.kind}
                    @change=${(e: Event) =>
                      this.host.ifaceVarsCtl.editIfaceVar(pou, vi, {
                        kind: (e.target as HTMLSelectElement).value as IfaceKind,
                      })}
                  >
                    ${IFACE_KINDS.map((k) => html`<option value=${k}>${k}</option>`)}
                  </select>
                </td>
                <td>
                  <input
                    class="fbd-in"
                    .value=${v.type}
                    @change=${(e: Event) =>
                      this.host.ifaceVarsCtl.editIfaceVar(pou, vi, { type: (e.target as HTMLInputElement).value })}
                  />
                </td>
                <td>
                  <input
                    class="fbd-in"
                    .value=${v.init ?? ''}
                    @change=${(e: Event) =>
                      this.host.ifaceVarsCtl.editIfaceVar(pou, vi, { init: (e.target as HTMLInputElement).value })}
                  />
                </td>
                <td>
                  <input
                    class="fbd-in"
                    .value=${v.at ?? ''}
                    @change=${(e: Event) =>
                      this.host.ifaceVarsCtl.editIfaceVar(pou, vi, { at: (e.target as HTMLInputElement).value })}
                  />
                </td>
                <td>
                  <input
                    type="checkbox"
                    .checked=${v.retain === true}
                    @change=${(e: Event) =>
                      this.host.ifaceVarsCtl.editIfaceVar(pou, vi, {
                        retain: (e.target as HTMLInputElement).checked || undefined,
                      })}
                  />
                </td>
                <td>
                  <button
                    class="chip-btn"
                    title="remove this interface variable"
                    @click=${() => this.host.ifaceVarsCtl.delIfaceVar(pou, vi)}
                  >
                    ✕
                  </button>
                </td>
              </tr>
            `,
          )}
        </tbody>
      </table>
    `;
  }

  onDelPou(pou: Pou): void {
    const fbd = this.host.project.fbd;
    fbd.pous = fbd.pous.filter((p) => p.id !== pou.id);
    delete this.host.project.stSources[pou.name];
    for (const t of fbd.tasks) t.programs = t.programs.filter((n) => n !== pou.name);
    this.host.selPou = fbd.pous[0]?.id ?? '';
    this.host.save();
  }
}
