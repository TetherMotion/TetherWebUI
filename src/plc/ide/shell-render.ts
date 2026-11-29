/** composition layer: top-level render, workbench, tabs, inspector and dock. */
import { html, nothing, TemplateResult } from 'lit';
import { icon } from '../../icons';
import type { EditorTab, DockTab } from './types';
import { SECTIONS, CTL_REFRESH_PANES } from './config';
import { IdeStnav } from './stnav';

export abstract class IdeShellRender extends IdeStnav {
  /* forward composition contracts — later layers implement these
     members; the abstract declarations keep cross-layer calls typed. */
  protected abstract backendBanner(...args: any[]): any;
  protected abstract curveDialog(...args: any[]): any;
  protected abstract curveEditor(...args: any[]): any;
  protected abstract detachSource(...args: any[]): any;
  protected abstract devicesDoc(...args: any[]): any;
  protected abstract diagRows(...args: any[]): any;
  protected abstract explorerTree(...args: any[]): any;
  protected abstract fbdPane(...args: any[]): any;
  protected abstract flushStEditors(...args: any[]): any;
  protected abstract globalsDetail(...args: any[]): any;
  protected abstract libEditor(...args: any[]): any;
  protected abstract mergedEvents(...args: any[]): any;
  protected abstract onCheck(...args: any[]): any;
  protected abstract paneBody(...args: any[]): any;
  protected abstract projectPicker(...args: any[]): any;
  protected abstract refreshCtl(...args: any[]): any;
  protected abstract runHeader(...args: any[]): any;
  protected abstract selPouDetail(...args: any[]): any;
  protected abstract stEditorArea(...args: any[]): any;
  protected abstract tuneDialog(...args: any[]): any;
  protected abstract tuneEditor(...args: any[]): any;
  protected abstract watchPane(...args: any[]): any;

  render(): TemplateResult {
    const fbd = this.project.fbd;
    return html`
      <div class="plc-ide">
        <datalist id="plc-sig-names">
          ${this.sigNameOptions().map((n) => html`<option value=${n}></option>`)}
        </datalist>
        <div class="plc-toolbar">
          <span class="plc-brand">TetherPLC</span>
          <span class="plc-proj">${fbd.project}</span>
          <span class="spacer"></span>
          <button
            class="chip-btn"
            title="import a project file (.fbd.json / ST sources)"
            @click=${this.onImport}
          >
            ${icon('file-input')} Import…
          </button>
          <button
            class="chip-btn"
            title="open the project template picker"
            @click=${() => {
              this.tplPicker = true;
            }}
          >
            ${icon('layout-template')} Templates…
          </button>
          <button
            class="chip-btn"
            title="download the project as .fbd.json"
            @click=${this.onExport}
          >
            ${icon('download')} Export .fbd.json
          </button>
          <button
            class="chip-btn"
            title="open project snapshot history — restore or delete autosaved states"
            @click=${() => {
              this.historyOpen = true;
            }}
          >
            ${icon('history')} History
          </button>
          <button
            class="chip-btn"
            title="export the project as PLCopen XML"
            @click=${this.onExportXml}
          >
            ${icon('file-code')} Export .xml
          </button>
          <button
            class="chip-btn"
            title="compile-check the project and refresh the Problems dock"
            ?disabled=${this.compiling}
            @click=${() => void this.onCheck()}
          >
            ${this.compiling ? 'checking…' : html`${icon('clipboard-check')} check`}
          </button>
          ${this.status ? html`<span class="plc-status">${this.status}</span>` : nothing}
          ${this.suspendedTasksChip()}
          ${
            this.compileStatus
              ? html`<span
                  class="plc-ckstat ${this.compileStatus.ok ? 'plc-ok' : 'fbd-warn'}"
                  title="last compile-check result — persists until the next check or build"
                  >check ${this.compileStatus.ok ? '✓' : `✗ ${this.compileStatus.errors} error(s)`}
                  · ${new Date(this.compileStatus.at).toLocaleTimeString()}</span
                >`
              : nothing
          }
        </div>
        ${this.activity === 'debug' ? this.runHeader() : nothing}
        ${
          SECTIONS[this.activity].length
            ? html`<div class="plc-nav">
                ${SECTIONS[this.activity].map(
                  (p) => html`
                    <button
                      class="plc-nav-btn ${this.pane === p.id ? 'active' : ''}"
                      title=${`open the ${p.label} section`}
                      @click=${() => {
                        this.flushStEditors();
                        this.pane = p.id;
                        if (CTL_REFRESH_PANES.has(p.id)) void this.refreshCtl();
                      }}
                    >
                      ${icon(p.icon)} ${p.label}
                    </button>
                  `,
                )}
              </div>`
            : nothing
        }
        ${
          this.activity === 'program'
            ? this.workbench()
            : html`<div class="plc-main">${this.paneBody()}</div>`
        }
        ${this.dock()} ${this.tplPicker ? this.templatePicker() : nothing}
        ${this.historyOpen ? this.historyDialog() : nothing}
        ${this.inputDlg ? this.inputDialog() : nothing}
        ${this.confirmDlg ? this.confirmDialog() : nothing} ${this.shortcutsDialog()}
        ${this.projPickerOpen ? this.projectPicker() : nothing}
        ${this.curveDlg ? this.curveDialog() : nothing}
        ${this.tuneDlg ? this.tuneDialog() : nothing}
      </div>
    `;
  }

  // ---- Program workbench: explorer sidebar + editor tabs + inspector --

  /** Open (or activate) a document tab. `key`: pou.id | '__globals' |
      library source stem; `editor`: which editor the tab shows. */
  protected openTab(key: string, editor: EditorTab['editor']): void {
    const kind: EditorTab['kind'] =
      key === '__globals'
        ? 'globals'
        : key === '__devices'
          ? 'devices'
          : editor === 'lib'
            ? 'lib'
            : 'pou';
    let tab = this.tabs.find((t) => t.key === key);
    if (!tab) {
      tab = { key, kind, editor };
      this.tabs = [...this.tabs, tab];
    } else if (kind === 'pou' && tab.editor !== editor) {
      tab.editor = editor;
    }
    this.activateTab(tab);
    this.requestUpdate();
  }

  protected activateTab(tab: EditorTab): void {
    this.activeTab = tab.key;
    if (tab.kind === 'pou') {
      this.selPou = tab.key;
      this.selLib = undefined;
    } else if (tab.kind === 'lib') {
      this.selLib = tab.key;
      this.selPou = '';
    } else if (tab.kind === 'devices') {
      this.selPou = '__devices';
      this.selLib = undefined;
    } else {
      this.selPou = '__globals';
      this.selLib = undefined;
    }
  }

  protected closeTab(key: string): void {
    const i = this.tabs.findIndex((t) => t.key === key);
    if (i < 0) return;
    this.tabs.splice(i, 1);
    if (this.activeTab === key) {
      const next = this.tabs[Math.min(i, this.tabs.length - 1)];
      if (next) this.activateTab(next);
      else this.activeTab = undefined;
    }
    this.requestUpdate();
  }

  /** Drag-resize the explorer/inspector — pointer-captured so the
      handle can't lose the drag mid-flight. */
  protected startResize(e: PointerEvent, which: 'side' | 'insp'): void {
    e.preventDefault();
    const startX = e.clientX;
    const startW = which === 'side' ? this.sideW : this.inspW;
    const handle = e.currentTarget as HTMLElement;
    handle.setPointerCapture(e.pointerId);
    handle.classList.add('drag');
    const move = (ev: PointerEvent) => {
      const dx = (ev.clientX - startX) * (which === 'side' ? 1 : -1);
      const w = Math.min(560, Math.max(140, startW + dx));
      if (which === 'side') this.sideW = w;
      else this.inspW = w;
      this.requestUpdate();
    };
    const done = () => {
      handle.classList.remove('drag');
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', done);
      handle.removeEventListener('pointercancel', done);
      localStorage.setItem('plc.sideW', String(this.sideW));
      localStorage.setItem('plc.inspW', String(this.inspW));
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', done);
    handle.addEventListener('pointercancel', done);
  }

  protected setInspector(open: boolean): void {
    this.inspectorOpen = open;
    localStorage.setItem('plc.inspOpen', open ? '1' : '0');
    this.requestUpdate();
  }

  protected setSideCollapsed(collapsed: boolean): void {
    this.sideCollapsed = collapsed;
    localStorage.setItem('plc.sideCollapsed', collapsed ? '1' : '0');
    this.requestUpdate();
  }

  /** The workbench — Program activity's whole body. */
  protected workbench(): TemplateResult {
    const tab = this.tabs.find((t) => t.key === this.activeTab);
    return html`
      ${this.ctlOk === false ? this.backendBanner() : nothing}
      <div class="plc-workbench">
        ${
          this.sideCollapsed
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
            : html`<aside class="plc-side tile-scroll" style="width:${this.sideW}px">
                  <button
                    class="plc-colbtn plc-side-hide"
                    title="collapse explorer"
                    @click=${() => this.setSideCollapsed(true)}
                  >
                    ◂
                  </button>
                  ${this.explorerTree()}
                </aside>
                <div
                  class="plc-rsz"
                  title="drag to resize the explorer"
                  @pointerdown=${(e: PointerEvent) => this.startResize(e, 'side')}
                ></div>`
        }
        <div class="plc-editor">
          <div class="plc-tabs">
            ${this.tabs.map((t) => this.tabChip(t))}
            ${!this.tabs.length ? html`<span class="plc-dim plc-tab-hint">open a POU, a library source, or globals from the explorer</span>` : nothing}
            <span class="spacer"></span>
            <button
              class="chip-btn"
              title=${this.inspectorOpen ? 'hide inspector' : 'show inspector'}
              @click=${() => this.setInspector(!this.inspectorOpen)}
            >
              ${this.inspectorOpen ? 'inspector ▸' : '◂ inspector'}
            </button>
          </div>
          ${tab?.kind === 'pou' ? this.editorKindBar(tab) : nothing}
          <div class="plc-edbody">${this.tabBody(tab)}</div>
        </div>
        ${
          this.inspectorOpen
            ? html`<div
                  class="plc-rsz"
                  title="drag to resize the inspector"
                  @pointerdown=${(e: PointerEvent) => this.startResize(e, 'insp')}
                ></div>
                <aside class="plc-insp tile-scroll" style="width:${this.inspW}px">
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

  protected tabChip(t: EditorTab): TemplateResult {
    const label =
      t.kind === 'globals'
        ? 'globals'
        : t.kind === 'devices'
          ? 'devices'
          : t.kind === 'lib'
            ? `${t.key}.st`
            : (this.project.fbd.pous.find((p) => p.id === t.key)?.name ?? t.key);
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
        class="plc-tab ${this.activeTab === t.key ? 'active' : ''}"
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
  protected editorKindBar(tab: EditorTab): TemplateResult {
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
              this.requestUpdate();
            }}
          >
            ${icon(k.icon)} ${k.label}
          </button>`,
      )}
    </div>`;
  }

  protected tabBody(tab?: EditorTab): TemplateResult {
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
        return this.fbdPane();
      case 'st':
        return this.stEditorArea();
      case 'curve':
        return this.curveEditor();
      case 'tune':
        return this.tuneEditor();
      case 'lib':
        return this.libEditor(tab.key);
      case 'globals':
        return this.globalsDetail();
      case 'devices':
        return this.devicesDoc();
    }
  }

  /** Inspector — context panel for the active document. POU tabs get
      the full properties editor; library/globals get a summary. */
  protected inspectorBody(tab?: EditorTab): TemplateResult {
    if (!tab) {
      return html`<p class="plc-dim">Nothing selected — open a document to inspect it.</p>`;
    }
    if (tab.kind === 'pou') {
      return this.selPouDetail();
    }
    if (tab.kind === 'lib') {
      const src = this.project.stSources[tab.key] ?? '';
      return html`
        <h3>${tab.key}.st <span class="plc-dim">library source</span></h3>
        <p class="plc-dim">${src.length} B attached to the project.</p>
        <button
          class="chip-btn"
          title="detach this library source from the project"
          @click=${() => this.detachSource(tab.key)}
        >
          detach
        </button>
      `;
    }
    if (tab.kind === 'devices') {
      const n = this.project.fbd.pous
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

  protected dock(): TemplateResult | typeof nothing {
    /* the dock is shared by Program and Debug — Configure has no
       problems/watch surface to pin it to */
    if (this.activity === 'configure') return nothing;
    const diags = this.diags?.length ?? 0;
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
                class="plc-dock-tab ${this.dockTab === t.id && this.dockOpen ? 'active' : ''}"
                title=${this.dockTab === t.id && this.dockOpen ? `collapse the ${t.label} dock` : `open the ${t.label} dock`}
                @click=${() => {
                  if (this.dockTab === t.id) this.dockOpen = !this.dockOpen;
                  else {
                    this.dockTab = t.id;
                    this.dockOpen = true;
                  }
                }}
              >
                ${icon(t.icon)} ${t.label}
              </button>`,
          )}
          <span class="spacer"></span>
          <button
            class="chip-btn"
            title=${this.dockOpen ? 'collapse dock' : 'expand dock'}
            @click=${() => {
              this.dockOpen = !this.dockOpen;
            }}
          >
            ${this.dockOpen ? '▾' : '▴'}
          </button>
        </div>
        ${this.dockOpen ? html`<div class="plc-dock-body">${this.dockBody()}</div>` : nothing}
      </div>
    `;
  }

  protected dockBody(): TemplateResult {
    switch (this.dockTab) {
      case 'problems':
        return this.diags
          ? this.diagRows()
          : html`<p class="plc-dim">no problems — run check to compile.</p>`;
      case 'watch':
        return this.watchPane();
      case 'events':
        return this.mergedEvents();
    }
  }

  /** compile diagnostic rows — the dock's Problems tab. */
}
