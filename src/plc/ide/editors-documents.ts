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
import { IdeExplorer } from './explorer';

export abstract class IdeEditorsDocuments extends IdeExplorer {
  /* forward composition contracts — later layers implement these
     members; the abstract declarations keep cross-layer calls typed. */

  /* forward composition contracts — later layers implement these
     members; the abstract declarations keep cross-layer calls typed. */
  protected abstract addNetwork(...args: any[]): any;
  protected abstract discoveredDeviceSpecs(...args: any[]): any;
  protected abstract moveNetwork(...args: any[]): any;
  protected abstract queueFileSync(...args: any[]): any;

  protected stEditorArea(): TemplateResult {
    void ensureEditorTag('st-editor');
    const pou = this.project.fbd.pous.find((p) => p.id === this.selPou) ?? this.project.fbd.pous[0];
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
        .value=${this.project.stSources[pou.name] ?? ''}
        .symbols=${{
          pous: this.project.fbd.pous.map((p) => p.name),
          vars: pou.interface.map((v) => v.name),
        }}
        .world=${this.stNavWorld()}
        .pouName=${pou.name}
        .breakLines=${this.breakLinesFor(pou.name)}
        @change=${(e: CustomEvent<string>) => this.onStEdit(pou, e.detail)}
        @st-nav=${(e: CustomEvent<StNavEvent>) => this.onStNav(e)}
        @st-break=${(e: CustomEvent<{ line: number; custom?: boolean; text: string }>) =>
          this.onStBreak(pou.name, e.detail.line, e.detail.custom, e.detail.text)}
      ></st-editor>
      ${
        this.usagesPanel
          ? html`<div class="plc-usages">
              <div class="plc-usages-head">
                <b>${this.usagesPanel.list.length}</b> use(s) of
                <b>${this.usagesPanel.name}</b>
                <button
                  class="chip-btn"
                  title="close the usages panel"
                  @click=${() => (this.usagesPanel = undefined)}
                >
                  ✕
                </button>
              </div>
              ${this.usagesPanel.list.map(
                (u) =>
                  html`<div class="plc-usage" @click=${() => this.onUsageClick(u)}>
                    ${u.where.replace(/^st:/, '')}:${u.line}:${u.col}
                  </div>`,
              )}
            </div>`
          : nothing
      }
    `;
  }

  /** read/write view of an attached library .st source (no fbd POU). */
  protected libEditor(name: string): TemplateResult {
    void ensureEditorTag('st-editor');
    const src = this.project.stSources[name] ?? '';
    const mirror = this.project.fileMap?.[name];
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
        .world=${this.stNavWorld()}
        .pouName=${name}
        .breakLines=${this.breakLinesFor(name)}
        @change=${(e: CustomEvent<string>) => {
          this.project.stSources[name] = e.detail;
          this.save();
          if (mirror) this.queueFileSync(name);
        }}
        @st-nav=${(e: CustomEvent<StNavEvent>) => this.onStNav(e)}
        @st-break=${(e: CustomEvent<{ line: number; custom?: boolean; text: string }>) =>
          this.onStBreak(name, e.detail.line, e.detail.custom, e.detail.text)}
      ></st-editor>
    `;
  }

  // ---- FBD -----------------------------------------------------------

  protected fbdPane(): TemplateResult {
    this.targetCtl.ensureBusData();
    const pou = this.project.fbd.pous.find((p) => p.id === this.selPou);
    const net = pou?.networks[this.selNet];
    if (net) void ensureEditorTag(net.kind === 'ld' ? 'ld-canvas' : 'fbd-canvas');
    if (!pou || !net) {
      return this.project.fbd.pous.length === 0
        ? html`<p class="plc-dim">
            No POUs yet — add one with <b>+PRG</b>, <b>+FB</b> or <b>+FN</b> in the Explorer, or
            load a template / project.
          </p>`
        : html`<p class="plc-dim">Select a network in the explorer.</p>`;
    }
    return html`
      <div class="plc-fbd-pane">
        <div class="plc-fbd-head">
          <b>${pou.name}</b> · net ${this.selNet + 1} of
          ${pou.networks.length}${net.label ? ` — ${net.label}` : ''}
          <span class="spacer"></span>
          <button
            class="chip-btn"
            title="Move network earlier (runs first)"
            ?disabled=${this.selNet === 0}
            @click=${() => this.moveNetwork(pou, -1)}
          >
            ◀
          </button>
          <button
            class="chip-btn"
            title="Move network later (runs after)"
            ?disabled=${this.selNet >= pou.networks.length - 1}
            @click=${() => this.moveNetwork(pou, 1)}
          >
            ▶
          </button>
          <button
            class="chip-btn"
            title="add a new FBD network to this POU"
            @click=${() => this.addNetwork(pou, 'fbd')}
          >
            + fbd
          </button>
          <button
            class="chip-btn"
            title="add a new ladder-diagram network to this POU"
            @click=${() => this.addNetwork(pou, 'ld')}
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
                .netIndex=${this.selNet}
                .pous=${this.pousWithLibraries()}
                .values=${this.hub ? new Map(this.hub.values) : undefined}
                @change=${() => this.save()}
              ></ld-canvas>`
            : html`<fbd-canvas
                .pou=${pou}
                .netIndex=${this.selNet}
                .pous=${this.pousWithLibraries()}
                .values=${this.hub ? new Map(this.hub.values) : undefined}
                .diags=${this.diags}
                .libSources=${Object.values(this.project.stSources)}
                .catalog=${this.catGroups}
                .ioBindings=${projectIoBindingsEx(this.project)}
                .discoveredDevices=${this.discoveredDeviceSpecs()}
                .haInstances=${this.haInstances.map((i) => ({ id: i.id, name: i.name }))}
                .haCatalog=${this.project.haSignals ?? []}
                .haScan=${this.haCtl.haScanByInstance()}
                @change=${() => this.save()}
                @ha-insert=${(e: CustomEvent) => this.haCtl.onFbdHaInsert(e)}
                @ha-scan=${(e: CustomEvent) => this.haCtl.onFbdHaScan(e)}
                @need-libsrc=${(e: CustomEvent<{ lib: string; file: string }>) => this.onNeedLibSrc(e)}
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
  protected pousWithLibraries(): Pou[] {
    const srcs = Object.values(this.project.stSources);
    const key = srcs.map((s) => s.length).join(',');
    if (this.libCache?.key !== key) {
      this.libCache = { key, pous: parseStInterfaces(srcs) };
    }
    // catalog decls fill in blocks whose source isn't attached yet;
    // skip names already declared so attached sources win
    const have = new Set(
      [...this.project.fbd.pous, ...this.libCache.pous].map((p) => p.name.toUpperCase()),
    );
    const cat = catalogPous(this.catalogLibs ?? []).filter((p) => !have.has(p.name.toUpperCase()));
    return [...this.project.fbd.pous, ...this.libCache.pous, ...cat];
  }

  /** Curve editor for the selected POU — workbench 'curve' tab. */
  protected curveEditor(): TemplateResult {
    void ensureEditorTag('temp-curve');
    const pou = this.project.fbd.pous.find((p) => p.id === this.selPou);
    const key = pou?.name ?? '';
    // saved editor state wins; otherwise recover the profile from the
    // POU's own blocks (imported project, or one saved before the pane)
    const prof =
      (key ? this.project.curves?.[key] : undefined) ??
      (pou ? profileFromPou(pou) : undefined) ??
      defaultProfile();
    return html`
      <temp-curve
        .pou=${pou}
        .profile=${prof}
        @inserted=${() => void this.ensureLibSources()}
        @change=${(e: CustomEvent<CurveProfile>) => {
          if (key) (this.project.curves ??= {})[key] = e.detail;
          this.save();
          this.requestUpdate();
        }}
        @export-st=${(e: CustomEvent<{ name: string; source: string }>) => {
          this.project.stSources[e.detail.name] = e.detail.source;
          // register the POU so the export shows up in the tree and the
          // ST pane (projectSources drops it from the fbd JSON: no blocks)
          if (!this.project.fbd.pous.some((p) => p.name === e.detail.name)) {
            this.project.fbd.pous.push({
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
          this.save();
          this.requestUpdate();
          this.flash(`exported ${e.detail.name}.st`);
          // the exported FB takes PROF : FB_AtcProfile — resolve its library now
          void this.ensureLibSources();
        }}
      ></temp-curve>
    `;
  }

  /** Tune editor for the selected POU — workbench 'tune' tab. */
  protected tuneEditor(): TemplateResult {
    void ensureEditorTag('temp-tune');
    const pou = this.project.fbd.pous.find((p) => p.id === this.selPou);
    const key = pou?.name ?? '';
    const tune =
      (key ? this.project.tunes?.[key] : undefined) ?? (pou ? tunerFromPou(pou) : undefined);
    return html`
      <temp-tune
        .pou=${pou}
        .tune=${tune}
        .values=${this.hub ? new Map(this.hub.values) : undefined}
        @inserted=${() => void this.ensureLibSources()}
        @change=${(e: CustomEvent<TuneCfg>) => {
          if (key) (this.project.tunes ??= {})[key] = e.detail;
          this.save();
          this.requestUpdate();
        }}
      ></temp-tune>
    `;
  }

  // ---- block-scoped curve/tune dialogs ---------------------------------

  /** FBD canvas asked to edit the profile group owning `blockId`. */
  protected onBlockEditCurve(
    e: CustomEvent<{ pou: Pou; netIndex: number; blockId: number }>,
  ): void {
    const { pou, netIndex, blockId } = e.detail;
    const g = profileGroupAt(pou, netIndex, blockId);
    const net = pou.networks[netIndex];
    const prof = (net && g ? profileFromGroup(net, g) : undefined) ?? defaultProfile();
    this.curveDlg = { pou, netIndex, blockId, prof };
    this.requestUpdate();
  }

  /** FBD canvas asked to edit the autotune group owning `blockId`. */
  protected onBlockEditTune(e: CustomEvent<{ pou: Pou; netIndex: number; blockId: number }>): void {
    const { pou, netIndex, blockId } = e.detail;
    const g = tuneGroupAt(pou, netIndex, blockId);
    const net = pou.networks[netIndex];
    const cfg =
      (net && g ? tunerCfgFromGroup(net, g) : undefined) ??
      ({ kind: 'relay', instance: 'tune' } as TuneCfg);
    this.tuneDlg = { pou, netIndex, blockId, cfg };
    this.requestUpdate();
  }

  protected closeCurveDlg(): void {
    this.curveDlg = undefined;
    this.requestUpdate();
  }

  protected closeTuneDlg(): void {
    this.tuneDlg = undefined;
    this.requestUpdate();
  }

  /** Curve editor dialog — every change rewrites the owning block
      group's blocks in place (segment CODE, instances, wiring). */
  protected curveDialog(): TemplateResult {
    void ensureEditorTag('temp-curve');
    const d = this.curveDlg!;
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
              this.save();
              (
                this.querySelector('fbd-canvas') as { requestUpdate?: () => void } | null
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
  protected tuneDialog(): TemplateResult {
    void ensureEditorTag('temp-tune');
    const d = this.tuneDlg!;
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
            .values=${this.hub ? new Map(this.hub.values) : undefined}
            @change=${(e: CustomEvent<TuneCfg>) => {
              d.cfg = e.detail;
              applyTunerToNet(d.pou, d.netIndex, e.detail);
              this.save();
              (
                this.querySelector('fbd-canvas') as { requestUpdate?: () => void } | null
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
  protected onAttachLibrary(e: Event): void {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const name = sourceStem(file.name);
      this.project.stSources[name] = String(reader.result ?? '');
      this.save();
      this.requestUpdate();
      this.flash(`attached ${file.name} as ${name}.st`);
    };
    reader.readAsText(file);
  }

  /** Drop an attached library source. */
  protected detachSource(name: string): void {
    delete this.project.stSources[name];
    this.save();
    this.requestUpdate();
  }

  /** Reorder networks — execution follows array order. */
}
