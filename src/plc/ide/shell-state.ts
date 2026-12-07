/** composition layer: diagnostics propagation, plc-state publication, commands and pane dispatch. */
import { html, TemplateResult } from 'lit';
import { DataHub } from '../../data/hub';
import { ensureTileTag } from '../../dash/loaders';
import { byteToOffset, compileProject, CompileDiag, diagsForFile } from '../build';
import type { StEditor } from '../st-editor';
import type { Activity, Pane, EditorTab, DockTab, PlcStatePayload } from './types';
import { SECTION_TILES } from './config';
import { IdeShellRender } from './shell-render';
import { ctlErrText } from '../ctl';

export abstract class IdeShellState extends IdeShellRender {
  /* forward composition contracts — later layers implement these
     members; the abstract declarations keep cross-layer calls typed. */
  protected abstract ctlOp(...args: any[]): any;
  protected abstract discoverySection(...args: any[]): any;
  protected abstract ensureImageTimer(...args: any[]): any;
  protected abstract ensureLiveTimer(...args: any[]): any;
  protected abstract ensureMqttTimer(...args: any[]): any;
  protected abstract ensureTrendTimer(...args: any[]): any;
  protected abstract eventsPane(...args: any[]): any;
  protected abstract gotoActivity(...args: any[]): any;
  protected abstract homeassistantSection(...args: any[]): any;
  protected abstract ioImageSection(...args: any[]): any;
  protected abstract iomapSection(...args: any[]): any;
  protected abstract librariesSection(...args: any[]): any;
  protected abstract onBuildDeploy(...args: any[]): any;
  protected abstract projectPane(...args: any[]): any;
  protected abstract refreshCtl(...args: any[]): any;
  protected abstract runSection(...args: any[]): any;
  protected abstract servicesSection(...args: any[]): any;
  protected abstract simulateSection(...args: any[]): any;
  protected abstract targetSection(...args: any[]): any;
  protected abstract tasksPane(...args: any[]): any;
  protected abstract tasksRtSection(...args: any[]): any;
  protected abstract tilesSection(...args: any[]): any;
  protected abstract watchPane(...args: any[]): any;

  protected diagRows(): TemplateResult {
    return html`
      <div class="plc-diags tile-scroll">
        ${(this.diags ?? []).map(
          (d) => html`
            <div class="plc-diag ${d.severity}" @click=${() => this.onDiagClick(d)}>
              <span class="plc-diag-sev"
                >${d.severity === 'error' ? '✕' : d.severity === 'warning' ? '!' : '·'}</span
              >
              <span class="plc-diag-code">${d.code}</span>
              <span
                >${d.file ? `${d.file}${d.line ? `:${d.line}:${d.col}` : ''}` : d.fbd ? `fbd net ${d.fbd.sheet + 1} node ${d.fbd.node}` : ''}</span
              >
              <span class="plc-diag-msg">${d.message}</span>
            </div>
          `,
        )}
      </div>
    `;
  }

  /** apply the current check diags to the ST editor's lint markers. */
  protected applyEditorDiags(): void {
    const ed = this.querySelector<StEditor>('st-editor');
    const pou = this.project.fbd.pous.find((p) => p.id === this.selPou) ?? this.project.fbd.pous[0];
    if (!ed || !pou) return;
    const src = this.project.stSources[pou.name] ?? '';
    ed.setDiags(this.diags ? diagsForFile(this.diags, `${pou.name}.st`, src) : []);
  }

  protected updated(): void {
    if (this.pane === 'st') this.applyEditorDiags();
    if (this.activity === 'debug') this.ensureLiveTimer();
    this.mountSectionTiles();
    if (this.inputDlg && !this._inputDlgFocused) {
      this._inputDlgFocused = true;
      void this.updateComplete.then(() => {
        const inp = this.renderRoot.querySelector<HTMLInputElement>('.plc-inputdlg-in');
        inp?.focus();
        inp?.select();
      });
    }
    if (!this.inputDlg) this._inputDlgFocused = false;
    if (this.confirmDlg && !this._confirmDlgFocused) {
      this._confirmDlgFocused = true;
      void this.updateComplete.then(() =>
        this.renderRoot.querySelector<HTMLElement>('.plc-confirm-ok')?.focus(),
      );
    }
    if (!this.confirmDlg) this._confirmDlgFocused = false;
    /* prune tabs whose document vanished (deleted POU, detached
       source, project reload) */
    const valid = new Set<string>([
      '__globals',
      '__devices',
      ...this.project.fbd.pous.map((p) => p.id),
      ...Object.keys(this.project.stSources),
    ]);
    const before = this.tabs.length;
    this.tabs = this.tabs.filter((t) => valid.has(t.key));
    if (this.tabs.length !== before && !this.tabs.some((t) => t.key === this.activeTab))
      this.activeTab = this.tabs[0]?.key;
    /* fresh compile errors surface the Problems dock automatically */
    const errs = this.diags?.filter((d) => d.severity === 'error').length ?? 0;
    if (errs > this.prevErrCount) {
      this.dockTab = 'problems';
      this.dockOpen = true;
    }
    this.prevErrCount = errs;
    this.publishPlcState();
    /* deep-link sync: report every effective navigation — direct pane
       clicks, gotoActivity, willUpdate coercion — exactly once per
       (activity, pane) pair, so the shell can mirror it into the URL
       hash and F5 lands back here */
    const navKey = `${this.activity}/${this.pane}`;
    /* the gotoActivity intent is consumed by EVERY update — even one
       without a nav echo — so a no-op navigation can never leak it
       into a later unrelated echo */
    const intended = this.navIntended;
    this.navIntended = undefined;
    if (navKey !== this.lastNavKey) {
      this.lastNavKey = navKey;
      const initiated = intended !== undefined && intended === this.activity;
      this.dispatchEvent(
        new CustomEvent<{ activity: Activity; pane: Pane; initiated: boolean }>(
          'plc-navigate',
          {
            detail: { activity: this.activity, pane: this.pane, initiated },
            bubbles: true,
            composed: true,
          },
        ),
      );
    }
  }

  /** set by gotoActivity to the intended activity — the next update's
      plc-navigate echo is user/deep-link initiated only if the echo's
      activity matches. Consumed by every update so it cannot leak into
      unrelated echoes; shell-driven activity forcing (operate mode)
      never sets it. */
  protected navIntended?: Activity;

  protected prevErrCount = 0;
  protected lastPlcStateJson = '';
  protected lastNavKey = '';

  /** Publish a `plc-state` summary for the shell status strip —
      emitted whenever the payload actually changes. */
  protected publishPlcState(): void {
    const p = this.prog;
    const state: PlcStatePayload = {
      project: this.project.fbd.project,
      projectRoot: this.projInfo?.root,
      runState: p ? ((['stopped', 'running', 'fault'] as const)[p.state] ?? 'stopped') : undefined,
      epoch: p?.epoch !== undefined ? Number(p.epoch) : undefined,
      version: p?.version,
      forces: this.forces?.length ?? p?.forceCount ?? 0,
      alarms: this.alarms?.filter((a) => a.state !== 0 && a.state !== 3).length ?? 0,
      errors: this.prevErrCount,
      pous: this.project.fbd.pous.map((x) => ({ id: x.id, name: x.name, kind: x.kind })),
      tab: this.activeTab,
    };
    const json = JSON.stringify(state, (_k, v) => (typeof v === 'bigint' ? Number(v) : v));
    if (json === this.lastPlcStateJson) return;
    this.lastPlcStateJson = json;
    this.dispatchEvent(
      new CustomEvent<PlcStatePayload>('plc-state', {
        detail: state,
        bubbles: true,
        composed: true,
      }),
    );
  }

  // ---- public API — used by the shell status strip and ⌘K palette ----

  /** Navigate activities/sections (Program panes map to editor tabs). */
  navigate(activity: Activity, pane: Pane): void {
    this.gotoActivity(activity, pane);
  }

  /** Open the bottom dock on a tab (or close it). */
  openDock(tab?: DockTab): void {
    if (tab) this.dockTab = tab;
    this.dockOpen = tab !== undefined;
    this.requestUpdate();
  }

  /** Open a POU's editor tab by name (defaults to FBD). */
  openEditor(name: string, editor: EditorTab['editor'] = 'fbd'): void {
    const pou = this.project.fbd.pous.find((p) => p.name === name || p.id === name);
    if (pou) {
      this.gotoActivity('program', 'explorer');
      this.openTab(pou.id, editor);
    }
  }

  /** Add a catalog key to the watch list and reveal the Watch dock. */
  watchKey(name: string): void {
    if (!this.watchExprs.includes(name)) {
      this.watchExprs.push(name);
      this.save();
    }
    this.dockTab = 'watch';
    this.dockOpen = true;
    this.requestUpdate();
  }

  /** Named IDE commands for the command palette. */
  command(name: string): void {
    switch (name) {
      case 'check':
        void this.onCheck();
        break;
      case 'deploy':
        void this.onBuildDeploy();
        break;
      case 'start':
        this.ctlOp('start', () => this.ctl.progStart());
        break;
      case 'stop':
        this.ctlOp('stop', () => this.ctl.progStop());
        break;
      case 'rollback':
        this.ctlOp('rollback', () => this.ctl.progRollback());
        break;
      case 'refresh':
        void this.refreshCtl();
        break;
      case 'new-program':
        this.onNewPou('program');
        break;
      case 'new-fb':
        this.onNewPou('function_block');
        break;
      case 'new-fn':
        this.onNewPou('function');
        break;
    }
  }

  /** Mount the re-homed rail tiles into tile sections (commissioning /
      diagnostics / explore). Elements get the shared `hub` like the
      old shell overlay did. */
  protected tileSeq = 0;
  protected mountSectionTiles(): void {
    const tags = SECTION_TILES[this.pane];
    const host = this.querySelector<HTMLElement>('.plc-tiles');
    if (!tags || !host) return;
    const seq = ++this.tileSeq;
    void Promise.all(tags.map(ensureTileTag)).then(() => {
      if (seq !== this.tileSeq || !SECTION_TILES[this.pane] || !this.isConnected) return;
      const fresh = this.querySelector<HTMLElement>('.plc-tiles');
      if (!fresh) return;
      fresh.replaceChildren(
        ...tags.map((tag) => {
          const el = document.createElement(tag) as HTMLElement & { hub?: DataHub };
          el.hub = this.hub;
          return el;
        }),
      );
    });
  }

  /** jump to the offending source: st pane on the file's POU, or the fbd network. */
  protected async onDiagClick(d: CompileDiag): Promise<void> {
    if (d.file) {
      const name = d.file.replace(/\.st$/, '');
      const pou = this.project.fbd.pous.find((p) => p.name === name);
      if (pou) {
        this.selPou = pou.id;
        this.gotoActivity('program', 'st');
        if (d.offset !== undefined) {
          await this.updateComplete;
          const src = this.project.stSources[pou.name] ?? '';
          this.querySelector<StEditor>('st-editor')?.jumpTo(byteToOffset(src, d.offset));
        }
      }
    } else if (d.fbd) {
      // Prov::Fbd{sheet} is the network index inside its pou; find the
      // pou whose that network holds the flagged node id.
      const pou = this.project.fbd.pous.find((p) =>
        p.networks[d.fbd!.sheet]?.blocks.some((b) => b.id === d.fbd!.node),
      );
      if (pou) {
        this.selPou = pou.id;
        this.selNet = d.fbd.sheet;
        this.gotoActivity('program', 'fbd');
      }
    }
  }

  /** commit any debounced st-editor edits before they can be lost
      (pane unmount) or missed (compile reads stSources, not the DOM) */
  protected flushStEditors(): void {
    this.querySelectorAll('st-editor').forEach((ed) =>
      (ed as HTMLElement & { flushPending?: () => void }).flushPending?.(),
    );
  }

  /** run `tplcc check` through the /ws compile meta-op; results land in the diags strip. */
  protected async onCheck(): Promise<void> {
    if (this.compiling) return;
    this.compiling = true;
    this.flushStEditors();
    try {
      await this.ensureLibSources();
      const r = await compileProject(this.ctl, this.project);
      this.diags = r.diags;
      this.compileStatus = { ok: r.ok, errors: r.errors, at: Date.now() };
      this.flash(r.ok ? 'check ok' : `${r.errors} error(s)`);
    } catch (e) {
      this.flash(`check failed: ${ctlErrText(e)}`);
    } finally {
      this.compiling = false;
    }
  }

  protected paneBody(): TemplateResult {
    switch (this.pane) {
      // ---- Program — unreachable: program renders workbench(), kept
      //      in the union so Pane stays the closed section-id type.
      case 'explorer':
      case 'st':
      case 'fbd':
      case 'curves':
      case 'devices':
        return this.workbench();
      // ---- Configure
      case 'project':
        return this.projectPane();
      case 'target':
        return this.targetSection();
      case 'discovery':
        return this.discoverySection();
      case 'homeassistant':
        return this.homeassistantSection();
      case 'iomap':
        return this.iomapSection();
      case 'tasks':
        return this.tasksPane();
      case 'libraries':
        return this.librariesSection();
      case 'services':
        this.ensureMqttTimer();
        return this.servicesSection();
      case 'commissioning':
        return this.tilesSection('Commissioning');
      // ---- Debug
      case 'run':
        return this.runSection();
      case 'tasksrt':
        return this.tasksRtSection();
      case 'watch':
        return this.watchPane();
      case 'events':
      case 'alarms':
        /* 'alarms' folded into 'events' (Events & Alarms) — kept in the
           Pane union so stale lastPane/coerced values still resolve */
        this.ensureMqttTimer();
        this.ensureTrendTimer();
        return this.eventsPane();
      case 'ioimage':
        this.ensureImageTimer();
        return this.ioImageSection();
      case 'diagnostics':
        return this.tilesSection('Diagnostics');
      case 'simulate':
        return this.simulateSection();
      case 'explore':
        return this.tilesSection('Explore');
    }
  }

  // ---- explorer ------------------------------------------------------
}
