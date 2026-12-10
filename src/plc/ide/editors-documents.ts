/** composition layer: ST/library/FBD/curve/tune document panes. */
import { html, nothing, TemplateResult } from 'lit';
import { projectSources } from '../build';
import { projectIoBindingsEx } from '../deploymap';
import type { StNavEvent } from '../st-editor';
import { ensureEditorTag } from '../editors';
import { Pou } from '../model';
import { parseStInterfaces } from '../stiface';
import { catalogPous } from '../catalog';
import {
  applyProfileToNet,
  CurveProfile,
  defaultProfile,
  profileFromGroup,
  profileFromPou,
  profileGroupAt,
  sourceStem,
} from '../curve';
import { applyTunerToNet, TuneCfg, tunerCfgFromGroup, tunerFromPou, tuneGroupAt } from '../tune';
import type { TetherPlcIde } from '../plc-ide';

export class EditorsDocsCtl {
  constructor(private host: TetherPlcIde) {}
  /* forward composition contracts — later layers implement these
     members; the abstract declarations keep cross-layer calls typed. */

  /* forward composition contracts — later layers implement these
     members; the abstract declarations keep cross-layer calls typed. */

  stEditorArea(): TemplateResult {
    void ensureEditorTag('st-editor');
    const pou = this.host.project.fbd.pous.find((p) => p.id === this.host.selPou) ?? this.host.project.fbd.pous[0];
    if (!pou) return html`<p class="plc-dim">No POU selected.</p>`;
    return html`
      <h3>
        ${pou.name} <span class="plc-dim">structured text</span>
        <span class="plc-dim plc-st-hint"
          >— click the left gutter to break when a line's variable changes (shift-click: custom
          expression); F12 goto · ⇧F12 usages · F2 rename</span
        >
      </h3>
      <st-editor
        class="plc-st-editor"
        .value=${this.host.project.stSources[pou.name] ?? ''}
        .symbols=${{
          pous: this.host.project.fbd.pous.map((p) => p.name),
          vars: pou.interface.map((v) => v.name),
        }}
        .world=${this.host.stnavCtl.stNavWorld()}
        .pouName=${pou.name}
        .breakLines=${this.host.stnavCtl.breakLinesFor(pou.name)}
        @change=${(e: CustomEvent<string>) => this.host.persistCtl.onStEdit(pou, e.detail)}
        @st-nav=${(e: CustomEvent<StNavEvent>) => this.host.stnavCtl.onStNav(e)}
        @st-break=${(e: CustomEvent<{ line: number; custom?: boolean; text: string }>) =>
          this.host.stnavCtl.onStBreak(pou.name, e.detail.line, e.detail.custom, e.detail.text)}
      ></st-editor>
      ${
        this.host.usagesPanel
          ? html`<div class="plc-usages">
              <div class="plc-usages-head">
                <b>${this.host.usagesPanel.list.length}</b> use(s) of
                <b>${this.host.usagesPanel.name}</b>
                <button
                  class="chip-btn"
                  title="close the usages panel"
                  @click=${() => (this.host.usagesPanel = undefined)}
                >
                  ✕
                </button>
              </div>
              ${this.host.usagesPanel.list.map(
                (u) =>
                  html`<div class="plc-usage" @click=${() => this.host.stnavCtl.onUsageClick(u)}>
                    ${u.where.replace(/^st:/, '')}:${u.line}:${u.col}
                  </div>`,
              )}
            </div>`
          : nothing
      }
    `;
  }

  /** read/write view of an attached library .st source (no fbd POU). */
  libEditor(name: string): TemplateResult {
    void ensureEditorTag('st-editor');
    const src = this.host.project.stSources[name] ?? '';
    const mirror = this.host.project.fileMap?.[name];
    return html`
      <h3>
        ${name}.st
        <span class="plc-dim"
          >${mirror ? `↔ ${mirror} — edits write back to the project file` : 'library source'}</span
        >
      </h3>
      <st-editor
        class="plc-st-editor"
        .value=${src}
        .symbols=${{ pous: [], vars: [] }}
        .world=${this.host.stnavCtl.stNavWorld()}
        .pouName=${name}
        .breakLines=${this.host.stnavCtl.breakLinesFor(name)}
        @change=${(e: CustomEvent<string>) => {
          this.host.project.stSources[name] = e.detail;
          if (this.host.project.autoLibs?.[name]) delete this.host.project.autoLibs[name];
          this.host.save();
          if (mirror) this.host.projectCtl.queueFileSync(name);
        }}
        @st-nav=${(e: CustomEvent<StNavEvent>) => this.host.stnavCtl.onStNav(e)}
        @st-break=${(e: CustomEvent<{ line: number; custom?: boolean; text: string }>) =>
          this.host.stnavCtl.onStBreak(name, e.detail.line, e.detail.custom, e.detail.text)}
      ></st-editor>
    `;
  }

  // ---- FBD -----------------------------------------------------------

  fbdPane(): TemplateResult {
    this.host.targetCtl.ensureBusData();
    const pou = this.host.project.fbd.pous.find((p) => p.id === this.host.selPou);
    const net = pou?.networks[this.host.selNet];
    if (net) void ensureEditorTag(net.kind === 'ld' ? 'ld-canvas' : 'fbd-canvas');
    if (!pou || !net) {
      return this.host.project.fbd.pous.length === 0
        ? html`<p class="plc-dim">
            No POUs yet — add one with <b>+PRG</b>, <b>+FB</b> or <b>+FN</b> in the Explorer, or
            load a template / project.
          </p>`
        : html`<p class="plc-dim">Select a network in the explorer.</p>`;
    }
    return html`
      <div class="plc-fbd-pane">
        <div class="plc-fbd-head">
          <b>${pou.name}</b> · net ${this.host.selNet + 1} of
          ${pou.networks.length}${net.label ? ` — ${net.label}` : ''}
          <span class="spacer"></span>
          <button
            class="chip-btn"
            title="Move network earlier (runs first)"
            ?disabled=${this.host.selNet === 0}
            @click=${() => this.host.netTasksCtl.moveNetwork(pou, -1)}
          >
            ◀
          </button>
          <button
            class="chip-btn"
            title="Move network later (runs after)"
            ?disabled=${this.host.selNet >= pou.networks.length - 1}
            @click=${() => this.host.netTasksCtl.moveNetwork(pou, 1)}
          >
            ▶
          </button>
          <button
            class="chip-btn"
            title="add a new FBD network to this POU"
            @click=${() => this.host.netTasksCtl.addNetwork(pou, 'fbd')}
          >
            + fbd
          </button>
          <button
            class="chip-btn"
            title="add a new ladder-diagram network to this POU"
            @click=${() => this.host.netTasksCtl.addNetwork(pou, 'ld')}
          >
            + ld
          </button>
        </div>
        ${
          pou.kind === 'function'
            ? html`<div class="plc-dim">
                function ${pou.name} : ${pou.ret_ty ?? 'REAL'} — a var-out block named
                <b>${pou.name}</b> writes the return value; callers see it as the first output pin
              </div>`
            : nothing
        }
        ${
          net.kind === 'ld'
            ? html`<ld-canvas
                .pou=${pou}
                .netIndex=${this.host.selNet}
                .pous=${this.pousWithLibraries()}
                .values=${this.host.hub ? new Map(this.host.hub.values) : undefined}
                @change=${() => this.host.save()}
              ></ld-canvas>`
            : html`<fbd-canvas
                .pou=${pou}
                .netIndex=${this.host.selNet}
                .pous=${this.pousWithLibraries()}
                .values=${this.host.hub ? new Map(this.host.hub.values) : undefined}
                .diags=${this.host.diags}
                .libSources=${Object.values(this.host.project.stSources)}
                .catalog=${this.host.catGroups}
                .ioBindings=${projectIoBindingsEx(this.host.project)}
                .discoveredDevices=${this.host.busMgmtCtl.discoveredDeviceSpecs()}
                .haInstances=${this.host.haInstances.map((i) => ({ id: i.id, name: i.name }))}
                .haCatalog=${this.host.project.haSignals ?? []}
                .haScan=${this.host.haCtl.haScanByInstance()}
                @change=${() => this.host.save()}
                @ha-insert=${(e: CustomEvent) => this.host.haCtl.onFbdHaInsert(e)}
                @ha-scan=${(e: CustomEvent) => this.host.haCtl.onFbdHaScan(e)}
                @need-libsrc=${(e: CustomEvent<{ lib: string; file: string }>) => this.host.onNeedLibSrc(e)}
                @edit-curve=${(e: CustomEvent<{ pou: Pou; netIndex: number; blockId: number }>) =>
                  this.onBlockEditCurve(e)}
                @edit-tune=${(e: CustomEvent<{ pou: Pou; netIndex: number; blockId: number }>) =>
                  this.onBlockEditTune(e)}
              ></fbd-canvas>`
        }
      </div>
    `;
  }

  // ---- temperature curves ----------------------------------------------

  /** Project POUs + synthetic decls from attached sources + catalog. */
  pousWithLibraries(): Pou[] {
    const srcs = Object.values(this.host.project.stSources);
    const key = srcs.map((s) => s.length).join(',');
    if (this.host.libCache?.key !== key) {
      this.host.libCache = { key, pous: parseStInterfaces(srcs) };
    }
    // catalog decls fill in blocks whose source isn't attached yet;
    // skip names already declared so attached sources win
    const have = new Set(
      [...this.host.project.fbd.pous, ...this.host.libCache.pous].map((p) => p.name.toUpperCase()),
    );
    const cat = catalogPous(this.host.catalogLibs ?? []).filter((p) => !have.has(p.name.toUpperCase()));
    return [...this.host.project.fbd.pous, ...this.host.libCache.pous, ...cat];
  }

  /** Curve editor for the selected POU — workbench 'curve' tab. */
  curveEditor(): TemplateResult {
    void ensureEditorTag('temp-curve');
    const pou = this.host.project.fbd.pous.find((p) => p.id === this.host.selPou);
    const key = pou?.name ?? '';
    // saved editor state wins; otherwise recover the profile from the
    // POU's own blocks (imported project, or one saved before the pane)
    const prof =
      (key ? this.host.project.curves?.[key] : undefined) ??
      (pou ? profileFromPou(pou) : undefined) ??
      defaultProfile();
    return html`
      <temp-curve
        .pou=${pou}
        .profile=${prof}
        @inserted=${() => void this.host.ensureLibSources()}
        @change=${(e: CustomEvent<CurveProfile>) => {
          if (key) (this.host.project.curves ??= {})[key] = e.detail;
          this.host.save();
          this.host.requestUpdate();
        }}
        @export-st=${(e: CustomEvent<{ name: string; source: string }>) => {
          this.host.project.stSources[e.detail.name] = e.detail.source;
          // register the POU so the export shows up in the tree and the
          // ST pane (projectSources drops it from the fbd JSON: no blocks)
          if (!this.host.project.fbd.pous.some((p) => p.name === e.detail.name)) {
            this.host.project.fbd.pous.push({
              id: e.detail.name,
              name: e.detail.name,
              kind: 'function_block',
              en_eno: 'off',
              interface: [
                { name: 'CFG', kind: 'var_input', type: 'BOOL' },
                { name: 'PROF', kind: 'var_in_out', type: 'FB_AtcProfile' },
                { name: 'DONE', kind: 'var_output', type: 'BOOL' },
              ],
              networks: [],
            });
          }
          this.host.save();
          this.host.requestUpdate();
          this.host.flash(`exported ${e.detail.name}.st`);
          // the exported FB takes PROF : FB_AtcProfile — resolve its library now
          void this.host.ensureLibSources();
        }}
      ></temp-curve>
    `;
  }

  /** Tune editor for the selected POU — workbench 'tune' tab. */
  tuneEditor(): TemplateResult {
    void ensureEditorTag('temp-tune');
    const pou = this.host.project.fbd.pous.find((p) => p.id === this.host.selPou);
    const key = pou?.name ?? '';
    const tune =
      (key ? this.host.project.tunes?.[key] : undefined) ?? (pou ? tunerFromPou(pou) : undefined);
    return html`
      <temp-tune
        .pou=${pou}
        .tune=${tune}
        .values=${this.host.hub ? new Map(this.host.hub.values) : undefined}
        @inserted=${() => void this.host.ensureLibSources()}
        @change=${(e: CustomEvent<TuneCfg>) => {
          if (key) (this.host.project.tunes ??= {})[key] = e.detail;
          this.host.save();
          this.host.requestUpdate();
        }}
      ></temp-tune>
    `;
  }

  // ---- block-scoped curve/tune dialogs ---------------------------------

  /** FBD canvas asked to edit the profile group owning `blockId`. */
  onBlockEditCurve(
    e: CustomEvent<{ pou: Pou; netIndex: number; blockId: number }>,
  ): void {
    const { pou, netIndex, blockId } = e.detail;
    const g = profileGroupAt(pou, netIndex, blockId);
    const net = pou.networks[netIndex];
    const prof = (net && g ? profileFromGroup(net, g) : undefined) ?? defaultProfile();
    this.host.curveDlg = { pou, netIndex, blockId, prof };
    this.host.requestUpdate();
  }

  /** FBD canvas asked to edit the autotune group owning `blockId`. */
  onBlockEditTune(e: CustomEvent<{ pou: Pou; netIndex: number; blockId: number }>): void {
    const { pou, netIndex, blockId } = e.detail;
    const g = tuneGroupAt(pou, netIndex, blockId);
    const net = pou.networks[netIndex];
    const cfg =
      (net && g ? tunerCfgFromGroup(net, g) : undefined) ??
      ({ kind: 'relay', instance: 'tune' } as TuneCfg);
    this.host.tuneDlg = { pou, netIndex, blockId, cfg };
    this.host.requestUpdate();
  }

  closeCurveDlg(): void {
    this.host.curveDlg = undefined;
    this.host.requestUpdate();
  }

  closeTuneDlg(): void {
    this.host.tuneDlg = undefined;
    this.host.requestUpdate();
  }

  /** Curve editor dialog — every change rewrites the owning block
      group's blocks in place (segment CODE, instances, wiring). */
  curveDialog(): TemplateResult {
    void ensureEditorTag('temp-curve');
    const d = this.host.curveDlg!;
    return html`
      <div
        class="plc-tpl-overlay"
        @click=${(e: Event) => {
          if (e.target === e.currentTarget) this.closeCurveDlg();
        }}
      >
        <div class="plc-tpl-dialog plc-blockdlg">
          <div class="plc-tpl-title">
            temperature profile — ${d.pou.name} · network ${d.netIndex + 1}
          </div>
          <temp-curve
            dialog
            .pou=${d.pou}
            .profile=${d.prof}
            @change=${(e: CustomEvent<CurveProfile>) => {
              d.prof = e.detail;
              applyProfileToNet(d.pou, d.netIndex, e.detail);
              this.host.save();
              (
                this.host.querySelector('fbd-canvas') as { requestUpdate?: () => void } | null
              )?.requestUpdate?.();
            }}
          ></temp-curve>
          <div class="plc-dlg-btns">
            <button
              class="chip-btn"
              title="close the profile editor — changes are already applied to the blocks"
              @click=${() => this.closeCurveDlg()}
            >
              Close
            </button>
          </div>
        </div>
      </div>
    `;
  }

  /** Tune editor dialog — every change rewrites the owning tuner group. */
  tuneDialog(): TemplateResult {
    void ensureEditorTag('temp-tune');
    const d = this.host.tuneDlg!;
    return html`
      <div
        class="plc-tpl-overlay"
        @click=${(e: Event) => {
          if (e.target === e.currentTarget) this.closeTuneDlg();
        }}
      >
        <div class="plc-tpl-dialog plc-blockdlg">
          <div class="plc-tpl-title">autotune — ${d.pou.name} · network ${d.netIndex + 1}</div>
          <temp-tune
            dialog
            .pou=${d.pou}
            .tune=${d.cfg}
            .values=${this.host.hub ? new Map(this.host.hub.values) : undefined}
            @change=${(e: CustomEvent<TuneCfg>) => {
              d.cfg = e.detail;
              applyTunerToNet(d.pou, d.netIndex, e.detail);
              this.host.save();
              (
                this.host.querySelector('fbd-canvas') as { requestUpdate?: () => void } | null
              )?.requestUpdate?.();
            }}
          ></temp-tune>
          <div class="plc-dlg-btns">
            <button
              class="chip-btn"
              title="close the tuner editor — changes are already applied to the blocks"
              @click=${() => this.closeTuneDlg()}
            >
              Close
            </button>
          </div>
        </div>
      </div>
    `;
  }

  /** Attach a user-picked `.st` source — fallback for sources the
      installed-library catalog can't provide. */
  onAttachLibrary(e: Event): void {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const name = sourceStem(file.name);
      this.host.project.stSources[name] = String(reader.result ?? '');
      this.host.save();
      this.host.requestUpdate();
      this.host.flash(`attached ${file.name} as ${name}.st`);
    };
    reader.readAsText(file);
  }

  /** Drop an attached library source. */
  detachSource(name: string): void {
    delete this.host.project.stSources[name];
    if (this.host.project.autoLibs?.[name]) delete this.host.project.autoLibs[name];
    this.host.save();
    this.host.requestUpdate();
  }

  /** Reorder networks — execution follows array order. */
}
