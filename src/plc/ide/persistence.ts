/** composition layer: hub synchronization, project persistence, import/export and POU creation. */
import { html, nothing } from 'lit';
import { Pou } from '../model';
import { exportFbdJson, importFbdJson, saveProject, saveProjectRemote } from '../store';
import { pushSnapshot } from '../history';
import type { Activity, Pane } from './types';
import { SECTIONS } from './config';
import { ctlErrText } from '../ctl';
import type { TetherPlcIde } from '../plc-ide';

export class PersistCtl {
  constructor(private host: TetherPlcIde) {}
  /* forward composition contracts — later layers implement these
     members; the abstract declarations keep cross-layer calls typed. */



  syncHub(): void {
    this.host.unsubs.forEach((u) => u());
    this.host.unsubs = [];
    this.host.bindingRelease?.();
    this.host.bindingRelease = undefined;
    if (!this.host.hub || !this.host.isConnected) return;
    this.host.unsubs.push(
      this.host.hub.on('catalog', () => {
        this.rebind();
        this.host.requestUpdate();
      }),
    );
    this.host.unsubs.push(
      this.host.hub.on('values', () => {
        this.host.watchCtl.sampleExprs();
        this.host.requestUpdate();
      }),
    );
    this.rebind();
  }

  /** Bind every plc.* entry so the hub polls it; values land in hub.values. */
  rebind(): void {
    this.host.bindingRelease?.();
    this.host.bindingRelease = undefined;
    const hub = this.host.hub;
    if (!hub) return;
    const keys = [...hub.params, ...hub.signals]
      .filter((e) => e.name.startsWith('plc.') || e.group.startsWith('plc'))
      .map((e) => e.name);
    if (keys.length) this.host.bindingRelease = hub.acquireBindings(keys);
  }



  /** persistent toolbar warning while any runtime task is suspended —
      a stopped scan means the PLC is not controlling, and breakpoint
      hits land here. Offers resume directly. */
  suspendedTasksChip(): unknown {
    const susp = (this.host.prog?.tasks ?? [])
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
          for (const { i } of susp) void this.host.deployCtl.ctlOp('resume', () => this.host.ctl.taskResume(i));
        }}
      >
        resume
      </button>
    </span>`;
  }

  // ---- actions -------------------------------------------------------

  onImport(): void {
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
          this.host.project = { fbd: res.project, stSources: {} };
          notes = res.notes;
        } else {
          this.host.project = importFbdJson(text);
        }
        this.host.selPou = this.host.project.fbd.pous[0]?.id ?? '';
        this.host.save();
        this.host.flash(`imported ${file.name}${notes.length ? ` (${notes.length} notes)` : ''}`);
      } catch (e) {
        this.host.flash(`import failed: ${ctlErrText(e)}`);
      }
    };
    input.click();
  }

  onExport(): void {
    const blob = new Blob([exportFbdJson(this.host.project)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${this.host.project.fbd.project || 'project'}.fbd.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  async onExportXml(): Promise<void> {
    const { exportPlcopenXml } = await import('../plcopen');
    const blob = new Blob([exportPlcopenXml(this.host.project.fbd)], {
      type: 'application/xml',
    });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${this.host.project.fbd.project || 'project'}.xml`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  onNewPou(kind: Pou['kind']): void {
    const name = `POU${this.host.project.fbd.pous.length + 1}`;
    this.host.project.fbd.pous.push({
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
    this.host.selPou = name;
    this.host.openTab(name, 'fbd');
    this.host.save();
  }

  onStEdit(pou: Pou, text: string): void {
    this.host.project.stSources[pou.name] = text;
    this.host.save();
  }

  // ---- ST semantic navigation (stnav.ts) ------------------------------
}
