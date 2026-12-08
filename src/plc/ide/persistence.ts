/** composition layer: hub synchronization, project persistence, import/export and POU creation. */
import { html, nothing } from 'lit';
import { Pou } from '../model';
import { exportFbdJson, importFbdJson, saveProject, saveProjectRemote } from '../store';
import { pushSnapshot } from '../history';
import type { Activity, Pane } from './types';
import { SECTIONS } from './config';
import { IdeCoreLifecycle } from './core-lifecycle';
import { ctlErrText } from '../ctl';

export abstract class IdePersistence extends IdeCoreLifecycle {
  /* forward composition contracts — later layers implement these
     members; the abstract declarations keep cross-layer calls typed. */
  protected abstract ctlOp(...args: any[]): any;
  protected abstract flushStEditors(...args: any[]): any;
  protected abstract openTab(...args: any[]): any;

  protected lastPane: Partial<Record<Activity, Pane>> = {};

  willUpdate(changed: Map<string, unknown>): void {
    if (changed.has('hub')) this.syncHub();
    const oldActivity = changed.get('activity') as Activity | undefined;
    if (oldActivity && oldActivity !== this.activity) {
      /* `changed.get('pane')` is the pane that was actually showing under
         the old activity — gotoActivity may have already overwritten it */
      const prevPane = (changed.get('pane') as Pane | undefined) ?? this.pane;
      if (SECTIONS[oldActivity].some((s) => s.id === prevPane))
        this.lastPane[oldActivity] = prevPane;
    }
    /* keep the visible section inside the active activity — the shell
       drives `activity` and may hand the IDE a pane id from another
       one (e.g. a deep link from Debug while still on Program) */
    if (changed.has('activity') || changed.has('pane')) {
      const valid = SECTIONS[this.activity]?.some((s) => s.id === this.pane);
      if (!valid) {
        const remembered = this.lastPane[this.activity];
        this.pane =
          remembered && SECTIONS[this.activity].some((s) => s.id === remembered)
            ? remembered
            : (SECTIONS[this.activity]?.[0]?.id ?? 'explorer');
      }
    }
    if (changed.has('pane')) this.flushStEditors();
  }

  protected syncHub(): void {
    this.unsubs.forEach((u) => u());
    this.unsubs = [];
    this.bindingRelease?.();
    this.bindingRelease = undefined;
    if (!this.hub || !this.isConnected) return;
    this.unsubs.push(
      this.hub.on('catalog', () => {
        this.rebind();
        this.requestUpdate();
      }),
    );
    this.unsubs.push(
      this.hub.on('values', () => {
        this.watchCtl.sampleExprs();
        this.requestUpdate();
      }),
    );
    this.rebind();
  }

  /** Bind every plc.* entry so the hub polls it; values land in hub.values. */
  protected rebind(): void {
    this.bindingRelease?.();
    this.bindingRelease = undefined;
    const hub = this.hub;
    if (!hub) return;
    const keys = [...hub.params, ...hub.signals]
      .filter((e) => e.name.startsWith('plc.') || e.group.startsWith('plc'))
      .map((e) => e.name);
    if (keys.length) this.bindingRelease = hub.acquireBindings(keys);
  }

  save(): void {
    pushSnapshot(this.project, `auto ${new Date().toLocaleTimeString()}`, true);
    saveProject(this.project);
    this.localDirty = true;
    /* persist into the backend project manifest (best-effort,
       fire-and-forget — no project open / backend down = no-op) */
    void saveProjectRemote(this.ctl, this.project).catch(() => {});
    this.requestUpdate();
  }

  flash(msg: string): void {
    this.status = msg;
    setTimeout(() => {
      this.status = '';
      this.requestUpdate();
    }, 3000);
  }

  /** persistent toolbar warning while any runtime task is suspended —
      a stopped scan means the PLC is not controlling, and breakpoint
      hits land here. Offers resume directly. */
  protected suspendedTasksChip(): unknown {
    const susp = (this.prog?.tasks ?? [])
      .map((t, i) => ({ t, i }))
      .filter(({ t }) => t.state === 2);
    if (!susp.length) return nothing;
    return html`<span
      class="plc-suspchip fbd-warn"
      title="a suspended task does not scan — the PLC is not controlling its outputs. Suspended by a breakpoint hit or Debug → Run."
    >
      ⚠ ${susp.length === 1 ? `task ${susp[0]!.i} suspended` : `${susp.length} tasks suspended`}
      <button
        class="chip-btn"
        title="resume all suspended tasks"
        @click=${() => {
          for (const { i } of susp) void this.ctlOp('resume', () => this.ctl.taskResume(i));
        }}
      >
        resume
      </button>
    </span>`;
  }

  // ---- actions -------------------------------------------------------

  protected onImport(): void {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json,.xml,application/json,application/xml,text/xml';
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        let notes: string[] = [];
        if (/\.xml$/i.test(file.name) || /^\s*<\?xml|^\s*<project/.test(text)) {
          const { importPlcopenXml } = await import('../plcopen');
          const res = importPlcopenXml(text);
          this.project = { fbd: res.project, stSources: {} };
          notes = res.notes;
        } else {
          this.project = importFbdJson(text);
        }
        this.selPou = this.project.fbd.pous[0]?.id ?? '';
        this.save();
        this.flash(`imported ${file.name}${notes.length ? ` (${notes.length} notes)` : ''}`);
      } catch (e) {
        this.flash(`import failed: ${ctlErrText(e)}`);
      }
    };
    input.click();
  }

  protected onExport(): void {
    const blob = new Blob([exportFbdJson(this.project)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${this.project.fbd.project || 'project'}.fbd.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  protected async onExportXml(): Promise<void> {
    const { exportPlcopenXml } = await import('../plcopen');
    const blob = new Blob([exportPlcopenXml(this.project.fbd)], {
      type: 'application/xml',
    });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${this.project.fbd.project || 'project'}.xml`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  protected onNewPou(kind: Pou['kind']): void {
    const name = `POU${this.project.fbd.pous.length + 1}`;
    this.project.fbd.pous.push({
      id: name,
      name,
      kind,
      en_eno: 'inherit',
      interface: [],
      // FBD-authored functions need an explicit return type — it
      // becomes the implicit output pin and the MIR return var.
      ...(kind === 'function' ? { ret_ty: 'REAL' } : {}),
      networks: [
        {
          id: 'net1',
          kind: 'fbd',
          label: '',
          comments: [],
          assocs: [],
          labels: [],
          jumps: [],
          returns: [],
          blocks: [],
          wires: [],
        },
      ],
    });
    this.selPou = name;
    this.openTab(name, 'fbd');
    this.save();
  }

  protected onStEdit(pou: Pou, text: string): void {
    this.project.stSources[pou.name] = text;
    this.save();
  }

  // ---- ST semantic navigation (stnav.ts) ------------------------------
}
