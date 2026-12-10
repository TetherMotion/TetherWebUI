/** composition layer: lifecycle, dialogs, templates, history and catalog loading. */
import { html, nothing, TemplateResult } from 'lit';
import { deleteSnapshot, diffSummary, getSnapshot, historyIndex, pushSnapshot } from '../history';
import { saveProject, saveProjectRemote } from '../store';
import {
  blockSource,
  catalogGroups,
  fetchCatalog,
  fetchLibSrc,
  libStem,
  projectLibRefs,
  srcBase,
} from '../catalog';
import {
  loadTemplates,
  TPL_PICKER_FOREVER_KEY,
  TPL_PICKER_SESSION_KEY,
  tplPickerWanted,
  type ProjectTemplate,
} from '../templates';
import { icon } from '../../icons';
import { CTL_REFRESH_PANES, SECTIONS, TEMPLATE_ICONS } from './config';
import type { Activity, EditorTab, Pane } from './types';
import { IdeCoreState } from './core-state';

export abstract class IdeCoreLifecycle extends IdeCoreState {
  private autoLibsMigrated = false;
  private autoLibsRefreshed = false;

  /* forward composition contracts — later layers implement these
     members; the abstract declarations keep cross-layer calls typed. */
  protected abstract flushStEditors(...args: any[]): any;
  protected abstract onCheck(...args: any[]): any;
  protected abstract paneBody(...args: any[]): any;

  save(): void {
    pushSnapshot(this.project, `auto ${new Date().toLocaleTimeString()}`, true);
    saveProject(this.project);
    this.localDirty = true;
    /* persist into the backend project manifest (best-effort,
       fire-and-forget — no project open / backend down = no-op) */
    void saveProjectRemote(this.ctl, this.project).catch(() => {});
    this.autoBuildCtl?.schedule();
    this.requestUpdate();
  }

  flash(msg: string): void {
    this.status = msg;
    setTimeout(() => {
      this.status = '';
      this.requestUpdate();
    }, 3000);
  }

  render(): TemplateResult {
    const fbd = this.project.fbd;
    return html`
      <div class="plc-ide">
        <datalist id="plc-sig-names">
          ${this.stnavCtl.sigNameOptions().map((n) => html`<option value=${n}></option>`)}
        </datalist>
        <div class="plc-toolbar">
          <span class="plc-brand">TetherPLC</span>
          <span class="plc-proj">${fbd.project}</span>
          <span class="spacer"></span>
          <button
            class="chip-btn"
            title="import a project file (.fbd.json / ST sources)"
            @click=${() => this.persistCtl.onImport()}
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
            @click=${() => this.persistCtl.onExport()}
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
            @click=${() => this.persistCtl.onExportXml()}
          >
            ${icon('file-code')} Export .xml
          </button>
          <button
            class="chip-btn"
            title="compile-check the project and refresh the Problems dock"
            ?disabled=${this.compiling}
            @click=${() => void this.onCheck()}
          >
            ${this.compiling
              ? this.compileActivity === 'build'
                ? 'building…'
                : 'checking…'
              : html`${icon('clipboard-check')} check`}
          </button>
          ${this.status ? html`<span class="plc-status">${this.status}</span>` : nothing}
          ${this.persistCtl.suspendedTasksChip()}
          ${
            this.compileStatus
              ? html`<span
                  class="plc-ckstat ${this.compileStatus.ok ? 'plc-ok' : 'fbd-warn'}"
                  title="last compile result — automatic builds refresh it after edits"
                  >${this.compileStatus.kind === 'build' ? 'build' : 'check'}
                  ${this.compileStatus.ok ? '✓' : `✗ ${this.compileStatus.errors} error(s)`} ·
                  ${new Date(this.compileStatus.at).toLocaleTimeString()}</span
                >`
              : nothing
          }
        </div>
        ${this.activity === 'debug' ? this.configureCtl.runHeader() : nothing}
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
                        if (CTL_REFRESH_PANES.has(p.id)) void this.deployCtl.refreshCtl();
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
            ? this.shellRenderCtl.workbench()
            : html`<div class="plc-main">${this.paneBody()}</div>`
        }
        ${this.shellRenderCtl.dock()} ${this.tplPicker ? this.templatePicker() : nothing}
        ${this.historyOpen ? this.historyDialog() : nothing}
        ${this.inputDlg ? this.inputDialog() : nothing}
        ${this.confirmDlg ? this.confirmDialog() : nothing} ${this.shortcutsDialog()}
        ${this.projPickerOpen ? this.projectCtl.projectPicker() : nothing}
        ${this.curveDlg ? this.editorsDocsCtl.curveDialog() : nothing}
        ${this.tuneDlg ? this.editorsDocsCtl.tuneDialog() : nothing}
      </div>
    `;
  }

  // ---- Program workbench: explorer sidebar + editor tabs + inspector --

  /** Open (or activate) a document tab. `key`: pou.id | '__globals' |
      library source stem; `editor`: which editor the tab shows. */
  openTab(key: string, editor: EditorTab['editor']): void {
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
    this.shellRenderCtl.activateTab(tab);
    this.requestUpdate();
  }


  createRenderRoot(): this {
    return this;
  }

  protected onGlobalKey = (e: KeyboardEvent): void => {
    const t = e.target as HTMLElement | null;
    if (
      t &&
      (t.tagName === 'INPUT' ||
        t.tagName === 'TEXTAREA' ||
        t.tagName === 'SELECT' ||
        t.isContentEditable)
    )
      return;
    if (e.key === '?' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      this.toggleShortcuts();
      e.preventDefault();
    }
  };

  /** last visible pane per activity — restored when the user
      switches back (see willUpdate coercion). */
  lastPane: Partial<Record<Activity, Pane>> = {};

  willUpdate(changed: Map<string, unknown>): void {
    if (changed.has('hub')) this.persistCtl.syncHub();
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

  connectedCallback(): void {
    super.connectedCallback();
    this.addEventListener('keydown', this.onGlobalKey);
    this.persistCtl.syncHub();
    void this.loadCatalog();
    /* bring the ctl plane up on load: status, /ws event subscription,
       and the one-shot manifest.ui → project hydrate all live inside
       refreshCtl — without this they only ran on Deploy/Events visits */
    void this.deployCtl.refreshCtl();
    this.autoBuildCtl?.schedule(250);
    /* first-run guidance: offer project templates on a fresh empty
       project until the user picks one, starts blank, or opts out */
    if (this.project.fbd.pous.length === 0 && tplPickerWanted(sessionStorage, localStorage)) {
      this.tplPicker = true;
    }
  }

  /** Apply a starter template — replaces the whole project document.
      Confirms first when the current project has real content; the
      empty-project first-run picker applies straight away. */
  protected async applyTemplate(t: ProjectTemplate): Promise<void> {
    const hasContent =
      this.project.fbd.pous.length > 0 ||
      Object.values(this.project.stSources).some((s) => s.trim());
    if (
      hasContent &&
      !(await this.confirmModal(
        `Load template "${t.name}"?`,
        `This replaces the current project (${this.project.fbd.pous.length} POU(s)). ` +
          `A snapshot is auto-saved — History restores it.`,
        'load template',
      ))
    )
      return;
    const { instantiateTemplate } = await loadTemplates();
    this.project = instantiateTemplate(t);
    this.project.stSources = {};
    this.project.autoLibs = undefined;
    this.selPou = this.project.fbd.pous[0]?.id ?? '';
    this.selNet = 0;
    this.tplPicker = false;
    this.save();
    this.flash(`loaded template "${t.name}"`);
  }

  /** Close the picker; `forever` also suppresses future auto-opens. */
  protected dismissTplPicker(forever: boolean): void {
    this.tplPicker = false;
    sessionStorage.setItem(TPL_PICKER_SESSION_KEY, '1');
    if (forever) localStorage.setItem(TPL_PICKER_FOREVER_KEY, '1');
    this.requestUpdate();
  }

  /** public toggle — the ⌘K palette reaches this through ide(). */
  toggleShortcuts(): void {
    this.shortcutsOpen = !this.shortcutsOpen;
    this.requestUpdate();
  }

  protected static SHORTCUTS: [string, string][] = [
    ['⌘K / ctrl-K', 'jump anywhere — palette'],
    ['?', 'this cheat sheet'],
    ['F2', 'rename the symbol under the caret (ST)'],
    ['B', 'block library (canvas)'],
    ['P', 'probe the selected wire (canvas)'],
    ['Del / ⌫', 'delete selection'],
    ['Esc', 'cancel placing/wire — close dialogs'],
    ['ctrl-Z / ctrl-Y', 'undo / redo'],
    ['ctrl-C/V/D', 'copy / paste / duplicate blocks'],
    ['ctrl-A', 'select all blocks in the network'],
    ['dbl-click canvas', 'open the block library'],
    ['dbl-click note/block', 'edit text inline'],
    ['shift-click pin', 'negate the pin'],
    ['shift-click library item', 'multi-place (library stays open)'],
    ['drag background', 'box-select'],
    ['ctrl/middle-drag', 'pan'],
    ['wheel', 'zoom'],
  ];

  shortcutsDialog(): unknown {
    if (!this.shortcutsOpen) return nothing;
    return html`
      <div
        class="plc-tpl-overlay"
        @click=${(e: Event) => {
          if (e.target === e.currentTarget) this.toggleShortcuts();
        }}
      >
        <div class="plc-tpl-dialog" style="max-width:26rem">
          <div class="plc-tpl-title">Keyboard shortcuts</div>
          <table class="plc-table">
            <tbody>
              ${IdeCoreLifecycle.SHORTCUTS.map(
                ([k, d]) =>
                  html`<tr>
                    <td><code>${k}</code></td>
                    <td class="plc-dim">${d}</td>
                  </tr>`,
              )}
            </tbody>
          </table>
          <div class="plc-tpl-foot">
            <button class="chip-btn" @click=${() => this.toggleShortcuts()}>close</button>
          </div>
        </div>
      </div>
    `;
  }

  /** modal confirm — promise resolves true on ok, false otherwise. */
  confirmModal(
    title: string,
    body: string,
    okLabel = 'ok',
    skipKey?: string,
  ): Promise<boolean> {
    if (skipKey && this.confirmSkips.has(skipKey)) return Promise.resolve(true);
    this.closeConfirmDlg(false);
    return new Promise((resolve) => {
      this.confirmDlgResolve = resolve;
      this.confirmDlg = { title, body, okLabel, skipKey };
    });
  }

  protected closeConfirmDlg(v: boolean): void {
    const d = this.confirmDlg;
    if (v && d?.skipKey && d.skipChecked) this.confirmSkips.add(d.skipKey);
    this.confirmDlg = undefined;
    const r = this.confirmDlgResolve;
    this.confirmDlgResolve = undefined;
    r?.(v);
  }

  confirmDialog(): unknown {
    const d = this.confirmDlg;
    if (!d) return nothing;
    return html`
      <div
        class="plc-tpl-overlay"
        @click=${(e: Event) => {
          if (e.target === e.currentTarget) this.closeConfirmDlg(false);
        }}
      >
        <div
          class="plc-tpl-dialog plc-confirmdlg"
          style="max-width:26rem"
          tabindex="-1"
          @keydown=${(e: KeyboardEvent) => {
            if (e.key === 'Enter') this.closeConfirmDlg(true);
            else if (e.key === 'Escape') this.closeConfirmDlg(false);
          }}
        >
          <div class="plc-tpl-title">${d.title}</div>
          <div class="plc-confirmdlg-body">${d.body}</div>
          ${
            d.skipKey
              ? html`<label
                  class="plc-dim"
                  style="display:flex;gap:6px;align-items:center;margin:8px 0 0"
                >
                  <input
                    type="checkbox"
                    class="plc-confirm-skip"
                    .checked=${d.skipChecked ?? false}
                    @change=${(e: Event) => {
                      d.skipChecked = (e.target as HTMLInputElement).checked;
                    }}
                  />
                  don't ask again this session
                </label>`
              : nothing
          }
          <div class="plc-tpl-foot">
            <button
              class="chip-btn plc-confirm-ok"
              title="confirm (Enter)"
              @click=${() => this.closeConfirmDlg(true)}
            >
              ${d.okLabel}
            </button>
            <button
              class="chip-btn"
              title="cancel (Esc)"
              @click=${() => this.closeConfirmDlg(false)}
            >
              cancel
            </button>
          </div>
        </div>
      </div>
    `;
  }

  /** modal input prompt — promise resolves with the text or null on
      cancel, mirroring window.prompt's contract. */
  promptInput(title: string, value: string, hint?: string): Promise<string | null> {
    /* a second prompt while one is open cancels the first — matches
       window.prompt's one-at-a-time semantics */
    this.closeInputDlg(false);
    return new Promise((resolve) => {
      this.inputDlgResolve = resolve;
      this.inputDlg = { title, value, hint };
    });
  }

  protected closeInputDlg(commit: boolean): void {
    const v = commit ? (this.inputDlg?.value ?? '') : null;
    this.inputDlg = undefined;
    const r = this.inputDlgResolve;
    this.inputDlgResolve = undefined;
    r?.(v);
  }

  inputDialog(): unknown {
    const d = this.inputDlg;
    if (!d) return nothing;
    return html`
      <div
        class="plc-tpl-overlay"
        @click=${(e: Event) => {
          if (e.target === e.currentTarget) this.closeInputDlg(false);
        }}
      >
        <div class="plc-tpl-dialog plc-inputdlg" style="max-width:22rem">
          <div class="plc-tpl-title">${d.title}</div>
          ${d.hint ? html`<div class="plc-tpl-sub">${d.hint}</div>` : nothing}
          <input
            class="plc-inputdlg-in"
            .value=${d.value}
            @input=${(e: InputEvent) => {
              d.value = (e.target as HTMLInputElement).value;
            }}
            @keydown=${(e: KeyboardEvent) => {
              e.stopPropagation();
              if (e.key === 'Enter') this.closeInputDlg(true);
              else if (e.key === 'Escape') this.closeInputDlg(false);
            }}
          />
          <div class="plc-tpl-foot">
            <button
              class="chip-btn"
              title="confirm (Enter)"
              @click=${() => this.closeInputDlg(true)}
            >
              ok
            </button>
            <button class="chip-btn" title="cancel (Esc)" @click=${() => this.closeInputDlg(false)}>
              cancel
            </button>
          </div>
        </div>
      </div>
    `;
  }

  historyDialog(): unknown {
    const items = historyIndex();
    return html`
      <div
        class="plc-tpl-overlay"
        @click=${(e: Event) => {
          if (e.target === e.currentTarget) this.historyOpen = false;
        }}
      >
        <div class="plc-tpl-dialog" style="max-width:34rem">
          <div class="plc-tpl-title">Project history</div>
          <div class="plc-tpl-sub">
            ${items.length} snapshots · auto-saved on edits (30s throttle)
          </div>
          <div class="plc-tpl-grid" style="grid-template-columns:1fr;max-height:50vh;overflow:auto">
            ${items.map(
              (h) => html`
                <div class="plc-tpl-card" style="cursor:default;text-align:left">
                  <span class="plc-tpl-name">${new Date(h.ts).toLocaleString()}</span>
                  <span class="plc-tpl-desc">${h.label} · id ${h.id}</span>
                  <span style="display:flex;gap:.4rem;margin-top:.3rem">
                    <button
                      class="chip-btn"
                      title="restore this snapshot as the current project"
                      @click=${() => this.restoreSnapshot(h.id)}
                    >
                      restore
                    </button>
                    <button
                      class="chip-btn"
                      title="delete this snapshot permanently"
                      @click=${() => {
                        deleteSnapshot(h.id);
                        this.requestUpdate();
                      }}
                    >
                      delete
                    </button>
                  </span>
                </div>
              `,
            )}
            ${items.length ? nothing : html`<p class="plc-dim">no snapshots yet — edits auto-snapshot after the first save.</p>`}
          </div>
          <div class="plc-tpl-foot">
            <button
              class="chip-btn"
              title="save a snapshot of the current project immediately"
              @click=${() => {
                pushSnapshot(this.project, 'manual', false);
                this.requestUpdate();
              }}
            >
              snapshot now
            </button>
            <button
              class="chip-btn"
              title="close project history"
              @click=${() => {
                this.historyOpen = false;
              }}
            >
              close
            </button>
          </div>
        </div>
      </div>
    `;
  }

  protected restoreSnapshot(id: number): void {
    const p = getSnapshot(id);
    if (!p) return;
    const d = diffSummary(this.project, p);
    this.project = p;
    this.selPou = p.fbd.pous[0]?.id ?? '';
    this.save();
    this.historyOpen = false;
    this.flash(`restored snapshot ${id} (${d} vs current)`);
  }

  /** Template-picker dialog — cards + blank/never-show row. The catalog
      (JSON docs) lazy-loads on first open; until it lands the grid shows
      a hint instead of cards. */
  templatePicker(): unknown {
    if (!this.tplCatalog) {
      void loadTemplates().then((m) => {
        this.tplCatalog = m.PROJECT_TEMPLATES;
        this.requestUpdate();
      });
    }
    return html`
      <div
        class="plc-tpl-overlay"
        @click=${(e: Event) => {
          if (e.target === e.currentTarget) this.dismissTplPicker(false);
        }}
      >
        <div class="plc-tpl-dialog">
          <div class="plc-tpl-title">Start a project</div>
          <div class="plc-tpl-sub">Pick a template or start blank.</div>
          <div class="plc-tpl-grid">
            ${
              this.tplCatalog === undefined
                ? html`<p class="plc-dim">loading templates…</p>`
                : this.tplCatalog.map(
              (t) => html`
                <button
                  class="plc-tpl-card"
                  title=${`create the project from the "${t.name}" template`}
                  @click=${() => void this.applyTemplate(t)}
                >
                  <span class="plc-tpl-name"
                    >${icon(TEMPLATE_ICONS[t.id] ?? 'layout-template')} ${t.name}</span
                  >
                  <span class="plc-tpl-desc">${t.desc}</span>
                </button>
              `,
            )}
          </div>
          <div class="plc-tpl-foot">
            <button
              class="chip-btn"
              title="dismiss the picker for this session and keep the blank project"
              @click=${() => this.dismissTplPicker(false)}
            >
              Blank project
            </button>
            <button
              class="chip-btn"
              title="dismiss the picker and never show it again"
              @click=${() => this.dismissTplPicker(true)}
            >
              Don't show again
            </button>
          </div>
        </div>
      </div>
    `;
  }

  /** Fetch the library block catalog once (no-op without backend/libs). */
  protected async loadCatalog(): Promise<void> {
    const libs = await fetchCatalog(this.ctl);
    if (libs.length && JSON.stringify(libs) !== JSON.stringify(this.catalogLibs ?? [])) {
      this.catalogLibs = libs;
      this.catGroups = catalogGroups(libs);
      this.requestUpdate();
    }
  }

  /** Attach library sources for every type the project references but
      doesn't declare (blocks, pins, interface/global vars, ST bodies)
      — the user never attaches libraries by hand; if a generated or
      dropped block uses `FB_X`, its source silently joins the project
      so the next compile is self-contained. */
  async ensureLibSources(): Promise<void> {
    if (!this.catalogLibs?.length) await this.loadCatalog();
    const libs = this.catalogLibs ?? [];
    if (!libs.length) return;
    /* Projects saved before autoLibs existed carry the same attached
       library text without a marker. Once per session, compare those
       copies with the backend catalog and mark exact matches; edited or
       manually frozen copies stay inline compile inputs. */
    if (!this.autoLibsMigrated) {
      this.autoLibsMigrated = true;
      let migrated = false;
      for (const stem of Object.keys(this.project.stSources)) {
        if (this.project.autoLibs?.[stem] || this.project.fileMap?.[stem]) continue;
        for (const l of libs) {
          const file = [
            ...new Set(l.catalog.blocks.map((b) => srcBase(b.file)).filter(Boolean)),
          ].find((f) => libStem(f).toUpperCase() === stem.toUpperCase());
          if (!file) continue;
          const text = await fetchLibSrc(this.ctl, l.name, file);
          if (text !== undefined && text === this.project.stSources[stem]) {
            (this.project.autoLibs ??= {})[stem] = { lib: l.name, file };
            migrated = true;
          }
          break;
        }
      }
      if (migrated) this.save();
    }
    /* Auto-attached sources are cache/documentation of backend libraries,
       not frozen project sources. If this backend no longer provides one
       (project moved to another host), drop the marker once so the
       embedded copy becomes the compile input again. */
    if (this.project.autoLibs) {
      let repaired = false;
      for (const [stem, meta] of Object.entries(this.project.autoLibs)) {
        const available = libs.some(
          (l) =>
            l.name === meta.lib &&
            l.catalog.blocks.some((b) => srcBase(b.file) === srcBase(meta.file)),
        );
        if (!available || this.project.fileMap?.[stem]) {
          delete this.project.autoLibs[stem];
          repaired = true;
        }
      }
      /* The embedded text is a viewing cache, not the compile input.
         Refresh it once per session so it cannot drift misleadingly from
         the backend library that actually resolves the reference. Any
         user edit drops the marker before this point, so this never
         overwrites customized sources. */
      if (!this.autoLibsRefreshed) {
        this.autoLibsRefreshed = true;
        for (const [stem, meta] of Object.entries(this.project.autoLibs ?? {})) {
          if (this.project.fileMap?.[stem]) continue;
          const text = await fetchLibSrc(this.ctl, meta.lib, meta.file);
          if (text !== undefined && text !== this.project.stSources[stem]) {
            this.project.stSources[stem] = text;
            repaired = true;
          }
        }
      }
      if (!Object.keys(this.project.autoLibs).length) this.project.autoLibs = undefined;
      if (repaired) this.save();
    }
    const added: string[] = [];
    for (const ref of projectLibRefs(this.project.fbd, this.project.stSources)) {
      const src = blockSource(libs, ref);
      if (!src) continue;
      const stem = libStem(src.file);
      const have = Object.keys(this.project.stSources).some(
        (k) => k.toUpperCase() === stem.toUpperCase(),
      );
      if (have) continue;
      const text = await fetchLibSrc(this.ctl, src.lib, src.file);
      if (text) {
        this.project.stSources[stem] = text;
        (this.project.autoLibs ??= {})[stem] = { lib: src.lib, file: src.file };
        added.push(stem);
      }
    }
    if (added.length) {
      this.save();
      this.flash(`added library source${added.length > 1 ? 's' : ''}: ${added.join(', ')}`);
    }
  }

  /** Canvas placed a catalog block — attach its library source. */
  onNeedLibSrc(e: CustomEvent<{ lib: string; file: string }>): void {
    void this.haCtl.attachLibSrc(e.detail.lib, e.detail.file);
  }

  disconnectedCallback(): void {
    this.autoBuildCtl?.cancel();
    this.removeEventListener('keydown', this.onGlobalKey);
    this.unsubs.forEach((u) => u());
    this.unsubs = [];
    this.bindingRelease?.();
    this.bindingRelease = undefined;
    this.evOff?.();
    this.evOff = undefined;
    this.wsOff?.();
    this.wsOff = undefined;
    if (this.projectCtl.fileSyncTimer !== undefined) {
      clearTimeout(this.projectCtl.fileSyncTimer);
      this.projectCtl.fileSyncTimer = undefined;
    }
    void this.projectCtl.flushFileSync();
    if (this.evTimer !== undefined) clearTimeout(this.evTimer);
    if (this.trendTimer !== undefined) {
      clearInterval(this.trendTimer);
      this.trendTimer = undefined;
    }
    if (this.mqttTimer !== undefined) {
      clearInterval(this.mqttTimer);
      this.mqttTimer = undefined;
    }
    if (this.haProbeTimer !== undefined) {
      clearTimeout(this.haProbeTimer);
      this.haProbeTimer = undefined;
    }
    this.haProbeSeq++; // invalidate any in-flight probe result
    if (this.haApiProbeTimer !== undefined) {
      clearTimeout(this.haApiProbeTimer);
      this.haApiProbeTimer = undefined;
    }
    this.haApiProbeSeq++; // invalidate any in-flight probe result
    if (this.imageTimer !== undefined) {
      clearInterval(this.imageTimer);
      this.imageTimer = undefined;
    }
    if (this.liveTimer !== undefined) {
      clearInterval(this.liveTimer);
      this.liveTimer = undefined;
    }
    super.disconnectedCallback();
  }

  /** last visited section per activity — switching activities keeps
      your place instead of always landing on the first section. */
}
