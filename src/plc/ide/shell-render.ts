/** composition layer: top-level render, workbench, tabs, inspector and dock. */
import { html, nothing, TemplateResult } from 'lit';
import { icon } from '../../icons';
import type { EditorTab, DockTab } from './types';
import { SECTIONS, CTL_REFRESH_PANES } from './config';
import type { TetherPlcIde } from '../plc-ide';

export class ShellRenderCtl {
  constructor(private host: TetherPlcIde) {}
  /* forward composition contracts — later layers implement these
     members; the abstract declarations keep cross-layer calls typed. */

  activateTab(tab: EditorTab): void {
    this.host.activeTab = tab.key;
    if (tab.kind === 'pou') {
      this.host.selPou = tab.key;
      this.host.selLib = undefined;
    } else if (tab.kind === 'lib') {
      this.host.selLib = tab.key;
      this.host.selPou = '';
    } else if (tab.kind === 'devices') {
      this.host.selPou = '__devices';
      this.host.selLib = undefined;
    } else {
      this.host.selPou = '__globals';
      this.host.selLib = undefined;
    }
  }

  closeTab(key: string): void {
    const i = this.host.tabs.findIndex((t) => t.key === key);
    if (i < 0) return;
    this.host.tabs.splice(i, 1);
    if (this.host.activeTab === key) {
      const next = this.host.tabs[Math.min(i, this.host.tabs.length - 1)];
      if (next) this.activateTab(next);
      else this.host.activeTab = undefined;
    }
    this.host.requestUpdate();
  }

  /** Drag-resize the explorer/inspector — pointer-captured so the
      handle can't lose the drag mid-flight. */
  startResize(e: PointerEvent, which: 'side' | 'insp'): void {
    e.preventDefault();
    const startX = e.clientX;
    const startW = which === 'side' ? this.host.sideW : this.host.inspW;
    const handle = e.currentTarget as HTMLElement;
    handle.setPointerCapture(e.pointerId);
    handle.classList.add('drag');
    const move = (ev: PointerEvent) => {
      const dx = (ev.clientX - startX) * (which === 'side' ? 1 : -1);
      const w = Math.min(560, Math.max(140, startW + dx));
      if (which === 'side') this.host.sideW = w;
      else this.host.inspW = w;
      this.host.requestUpdate();
    };
    const done = () => {
      handle.classList.remove('drag');
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', done);
      handle.removeEventListener('pointercancel', done);
      localStorage.setItem('plc.sideW', String(this.host.sideW));
      localStorage.setItem('plc.inspW', String(this.host.inspW));
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', done);
    handle.addEventListener('pointercancel', done);
  }

  setInspector(open: boolean): void {
    this.host.inspectorOpen = open;
    localStorage.setItem('plc.inspOpen', open ? '1' : '0');
    this.host.requestUpdate();
  }

  setSideCollapsed(collapsed: boolean): void {
    this.host.sideCollapsed = collapsed;
    localStorage.setItem('plc.sideCollapsed', collapsed ? '1' : '0');
    this.host.requestUpdate();
  }

  /** The workbench — Program activity's whole body. */
  workbench(): TemplateResult {
    const tab = this.host.tabs.find((t) => t.key === this.host.activeTab);
    return html`
      ${this.host.ctlOk === false ? this.host.alarmsEventsCtl.backendBanner() : nothing}
      <div class="plc-workbench">
        ${
          this.host.sideCollapsed
            ? html`<div class="plc-side-col">
                <button
                  class="plc-colbtn"
                  title="show project explorer"
                  @click=${() => this.setSideCollapsed(false)}
                >
                  ▸
                </button>
                <span class="plc-collabel">explorer</span>
              </div>`
            : html`<aside class="plc-side tile-scroll" style="width:${this.host.sideW}px">
                  <button
                    class="plc-colbtn plc-side-hide"
                    title="collapse explorer"
                    @click=${() => this.setSideCollapsed(true)}
                  >
                    ◂
                  </button>
                  ${this.host.explorerCtl.explorerTree()}
                </aside>
                <div
                  class="plc-rsz"
                  title="drag to resize the explorer"
                  @pointerdown=${(e: PointerEvent) => this.startResize(e, 'side')}
                ></div>`
        }
        <div class="plc-editor">
          <div class="plc-tabs">
            ${this.host.tabs.map((t) => this.tabChip(t))}
            ${!this.host.tabs.length ? html`<span class="plc-dim plc-tab-hint">open a POU, a library source, or globals from the explorer</span>` : nothing}
            <span class="spacer"></span>
            <button
              class="chip-btn"
              title=${this.host.inspectorOpen ? 'hide inspector' : 'show inspector'}
              @click=${() => this.setInspector(!this.host.inspectorOpen)}
            >
              ${this.host.inspectorOpen ? 'inspector ▸' : '◂ inspector'}
            </button>
          </div>
          ${tab?.kind === 'pou' ? this.editorKindBar(tab) : nothing}
          <div class="plc-edbody">${this.tabBody(tab)}</div>
        </div>
        ${
          this.host.inspectorOpen
            ? html`<div
                  class="plc-rsz"
                  title="drag to resize the inspector"
                  @pointerdown=${(e: PointerEvent) => this.startResize(e, 'insp')}
                ></div>
                <aside class="plc-insp tile-scroll" style="width:${this.host.inspW}px">
                  <button
                    class="plc-colbtn plc-side-hide"
                    title="collapse inspector"
                    @click=${() => this.setInspector(false)}
                  >
                    ▸
                  </button>
                  ${this.inspectorBody(tab)}
                </aside>`
            : html`<div class="plc-side-col">
                <button
                  class="plc-colbtn"
                  title="show inspector"
                  @click=${() => this.setInspector(true)}
                >
                  ◂
                </button>
                <span class="plc-collabel">inspector</span>
              </div>`
        }
      </div>
    `;
  }

  tabChip(t: EditorTab): TemplateResult {
    const label =
      t.kind === 'globals'
        ? 'globals'
        : t.kind === 'devices'
          ? 'devices'
          : t.kind === 'lib'
            ? `${t.key}.st`
            : (this.host.project.fbd.pous.find((p) => p.id === t.key)?.name ?? t.key);
    const kind =
      t.editor === 'devices'
        ? 'DEV'
        : t.editor === 'fbd'
          ? 'FBD'
          : t.editor === 'st' || t.editor === 'lib'
            ? 'ST'
            : t.editor === 'curve'
              ? 'Curve'
              : t.editor === 'tune'
                ? 'Tune'
                : 'VAR';
    const tabIcon =
      t.kind === 'globals'
        ? 'braces'
        : t.kind === 'devices'
          ? 'cpu'
          : t.kind === 'lib'
            ? 'code'
            : 'boxes';
    return html`<span
        class="plc-tab ${this.host.activeTab === t.key ? 'active' : ''}"
        title=${`${label} — ${kind}`}
        @click=${() => this.activateTab(t)}
      >
        ${icon(tabIcon)} ${label} <span class="plc-tab-kind">${kind}</span></span
      ><button
        class="plc-tab-x"
        title="close tab"
        @click=${(e: Event) => {
          e.stopPropagation();
          this.closeTab(t.key);
        }}
      >
        ✕
      </button>`;
  }

  /** per-tab editor-kind switcher for POU documents. */
  editorKindBar(tab: EditorTab): TemplateResult {
    const kinds: { id: EditorTab['editor']; label: string; icon: string }[] = [
      { id: 'fbd', label: 'FBD', icon: 'workflow' },
      { id: 'st', label: 'ST', icon: 'code' },
    ];
    return html`<div class="plc-edkind">
      ${kinds.map(
        (k) =>
          html`<button
            class="chip-btn ${tab.editor === k.id ? 'active' : ''}"
            title=${`switch this document to the ${k.label} editor`}
            @click=${() => {
              tab.editor = k.id;
              this.host.requestUpdate();
            }}
          >
            ${icon(k.icon)} ${k.label}
          </button>`,
      )}
    </div>`;
  }

  tabBody(tab?: EditorTab): TemplateResult {
    if (!tab) {
      return html`<div class="plc-dim plc-edempty">
        <p>No document open.</p>
        <p>
          Click a POU (program organization unit — a program, function block or function) in the
          explorer to open its function-block diagram, or use <b>+PRG</b> / <b>+FB</b> /
          <b>+FN</b> to create one. Each POU opens as a tab — switch its editor between FBD and ST
          above. Temperature profiles and autotune are properties of individual FBD blocks:
          double-click one (or right-click → Edit) to open its editor.
        </p>
      </div>`;
    }
    switch (tab.editor) {
      case 'fbd':
        return this.host.editorsDocsCtl.fbdPane();
      case 'st':
        return this.host.editorsDocsCtl.stEditorArea();
      case 'curve':
        return this.host.editorsDocsCtl.curveEditor();
      case 'tune':
        return this.host.editorsDocsCtl.tuneEditor();
      case 'lib':
        return this.host.editorsDocsCtl.libEditor(tab.key);
      case 'globals':
        return this.host.ifaceVarsCtl.globalsDetail();
      case 'devices':
        return this.host.devicesInsertCtl.devicesDoc();
    }
  }

  /** Inspector — context panel for the active document. POU tabs get
      the full properties editor; library/globals get a summary. */
  inspectorBody(tab?: EditorTab): TemplateResult {
    if (!tab) {
      return html`<p class="plc-dim">Nothing selected — open a document to inspect it.</p>`;
    }
    if (tab.kind === 'pou') {
      return this.host.explorerCtl.selPouDetail();
    }
    if (tab.kind === 'lib') {
      const src = this.host.project.stSources[tab.key] ?? '';
      return html`
        <h3>${tab.key}.st <span class="plc-dim">library source</span></h3>
        <p class="plc-dim">${src.length} B attached to the project.</p>
        <button
          class="chip-btn"
          title="detach this library source from the project"
          @click=${() => this.host.editorsDocsCtl.detachSource(tab.key)}
        >
          detach
        </button>
      `;
    }
    if (tab.kind === 'devices') {
      const n = this.host.project.fbd.pous
        .flatMap((p) => p.networks)
        .flatMap((x) => x.blocks)
        .filter((b) => b.kind === 'device').length;
      return html`<p class="plc-dim">
        devices — ${n} device block(s) in the project. Pick a target POU in the document and add bus
        terminals, entities, or catalog devices into it.
      </p>`;
    }
    return html`<p class="plc-dim">globals — VAR_GLOBAL block shared by every POU.</p>`;
  }

  // ---- bottom dock: problems / watch / events (Program + Debug) -------

  dock(): TemplateResult | typeof nothing {
    /* the dock is shared by Program and Debug — Configure has no
       problems/watch surface to pin it to */
    if (this.host.activity === 'configure') return nothing;
    const diags = this.host.diags?.length ?? 0;
    const tabs: { id: DockTab; label: string; icon: string }[] = [
      { id: 'problems', label: `Problems${diags ? ` (${diags})` : ''}`, icon: 'triangle-alert' },
      { id: 'watch', label: 'Watch', icon: 'eye' },
      { id: 'events', label: 'Events', icon: 'bell' },
    ];
    return html`
      <div class="plc-dock">
        <div class="plc-dock-tabs">
          ${tabs.map(
            (t) =>
              html`<button
                class="plc-dock-tab ${this.host.dockTab === t.id && this.host.dockOpen ? 'active' : ''}"
                title=${this.host.dockTab === t.id && this.host.dockOpen ? `collapse the ${t.label} dock` : `open the ${t.label} dock`}
                @click=${() => {
                  if (this.host.dockTab === t.id) this.host.dockOpen = !this.host.dockOpen;
                  else {
                    this.host.dockTab = t.id;
                    this.host.dockOpen = true;
                  }
                }}
              >
                ${icon(t.icon)} ${t.label}
              </button>`,
          )}
          <span class="spacer"></span>
          <button
            class="chip-btn"
            title=${this.host.dockOpen ? 'collapse dock' : 'expand dock'}
            @click=${() => {
              this.host.dockOpen = !this.host.dockOpen;
            }}
          >
            ${this.host.dockOpen ? '▾' : '▴'}
          </button>
        </div>
        ${this.host.dockOpen ? html`<div class="plc-dock-body">${this.dockBody()}</div>` : nothing}
      </div>
    `;
  }

  dockBody(): TemplateResult {
    switch (this.host.dockTab) {
      case 'problems':
        return this.host.diags
          ? this.host.diagRows()
          : html`<p class="plc-dim">no problems — run check to compile.</p>`;
      case 'watch':
        return this.host.watchCtl.watchPane();
      case 'events':
        return this.host.alarmsEventsCtl.mergedEvents();
    }
  }

  /** compile diagnostic rows — the dock's Problems tab. */
}
