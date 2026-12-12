/**
 * <hmi-workspace> — first-class HMI surface.
 *
 * Hosts the WYSIWYG screen designer, the screen list, import/export and
 * a one-click jump to the operator view. Used by the shell's **HMI**
 * activity (full-screen) and by the IDE's Configure → Screens pane
 * (embedded, sharing the IDE's project object and meta channel).
 *
 * Screens are `PlcProject.screens` + `activeScreen` in `manifest.ui`;
 * localStorage is written synchronously (reload/tests), the backend
 * manifest save is debounced.
 */
import { LitElement, html, nothing, TemplateResult } from 'lit';
import { icon } from '../icons';
import { DataHub } from '../data/hub';
import { entryWritable, writeScalar } from '../plc/mon';
import {
  PROJECT_STORAGE_KEY,
  loadProject,
  saveProject,
  saveProjectRemote,
  type PlcProject,
} from '../plc/store';
import { PlcCtl } from '../plc/ctl';
import type { MetaChannel } from '../plc/build';
import type { CatalogEntry } from '../protocol';
import { autoScreen } from './autoscreen';
import {
  CONTROL_KINDS,
  HmiScreen,
  SCREEN_PRESETS,
  ScreenHistory,
  ScreenValues,
  ScreenWidget,
  autoSpecToScreen,
  defaultScreen,
  exportScreenJson,
  importScreenJson,
  listScreens,
  loadScreen,
  normalizeScreen,
  selectorOptions,
  uniqueScreenName,
} from './screen';
import type { AlarmRow } from './widgets';
import './screen-designer';

const SAMPLE_MS = 500;
const HISTORY_LEN = 600;

const defaultPrompt = (title: string, value: string): Promise<string | null> =>
  Promise.resolve(window.prompt(title, value));
const defaultConfirm = (title: string, body: string): Promise<boolean> =>
  Promise.resolve(window.confirm(`${title}\n\n${body}`));

export class HmiWorkspace extends LitElement {
  declare hub?: DataHub;
  /** Project document (shared with the IDE when embedded). */
  declare project: PlcProject;
  /** Backend meta channel; absent in a project-less browser session. */
  declare ctl?: MetaChannel;
  /** Embedded in the IDE pane: tighter header, IDE modal prompts. */
  declare embedded: boolean;
  /** False while the HMI activity is parked — do not seed screens yet. */
  declare visible: boolean;
  declare prompt?: (title: string, value: string, hint?: string) => Promise<string | null>;
  declare confirm?: (title: string, body: string, okLabel?: string) => Promise<boolean>;

  static properties = {
    hub: { attribute: false },
    project: { attribute: false },
    ctl: { attribute: false },
    embedded: { type: Boolean, reflect: true },
    visible: { type: Boolean, reflect: true },
    prompt: { attribute: false },
    confirm: { attribute: false },
  };

  private history: ScreenHistory = {};
  private historyTimer?: number;
  private lastSample = 0;
  private bindingRelease?: () => void;
  private boundSig = '';
  private editing?: string;
  private saveTimer?: number;
  private fallbackCtl?: PlcCtl;
  private status = '';
  private statusTimer?: number;

  constructor() {
    super();
    this.project = loadProject();
    this.embedded = false;
    this.visible = true;
  }

  createRenderRoot(): this {
    return this;
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.ensureHistory();
  }

  disconnectedCallback(): void {
    if (this.historyTimer !== undefined) window.clearInterval(this.historyTimer);
    if (this.saveTimer !== undefined) window.clearTimeout(this.saveTimer);
    if (this.statusTimer !== undefined) window.clearTimeout(this.statusTimer);
    this.bindingRelease?.();
    super.disconnectedCallback();
  }

  /** Re-hydrate the shared project when the activity/pane becomes active.
   *  The shell workspace is mounted for the whole session; the IDE may
   *  have changed FBD/sources while it was parked. */
  protected override willUpdate(changed: Map<string, unknown>): void {
    if (changed.has('visible') && this.visible) {
      const latest = loadProject();
      if (this.embedded) {
        if (latest.screens?.length) {
          this.project.screens = latest.screens;
          this.project.activeScreen = latest.activeScreen;
        }
      } else {
        this.project = latest;
      }
    }
    super.willUpdate(changed);
  }

  // ---- project document -------------------------------------------------

  private screens(): HmiScreen[] {
    const p = this.project;
    if (!p.screens?.length) {
      p.screens = this.migrateScreens() ?? [defaultScreen(uniqueScreenName(undefined, 'main'))];
      p.activeScreen = p.screens[0]!.name;
      this.saveDoc();
    }
    return p.screens;
  }

  private migrateScreens(): HmiScreen[] | undefined {
    try {
      const out: HmiScreen[] = [];
      for (const n of listScreens(localStorage)) {
        const s = loadScreen(localStorage, n);
        if (s) out.push(s);
      }
      return out.length ? out : undefined;
    } catch {
      return undefined;
    }
  }

  private activeName(): string {
    const list = this.screens();
    const p = this.project;
    if (this.editing && list.some((s) => s.name === this.editing)) return this.editing;
    if (p.activeScreen && list.some((s) => s.name === p.activeScreen)) {
      this.editing = p.activeScreen;
      return p.activeScreen;
    }
    this.editing = list[0]!.name;
    p.activeScreen = this.editing;
    return this.editing;
  }

  private activeScreen(): HmiScreen {
    const name = this.activeName();
    return this.screens().find((s) => s.name === name) ?? this.screens()[0]!;
  }

  private flash(msg: string): void {
    this.status = msg;
    if (this.statusTimer !== undefined) window.clearTimeout(this.statusTimer);
    this.statusTimer = window.setTimeout(() => {
      this.status = '';
      this.requestUpdate();
    }, 3000);
    this.requestUpdate();
  }

  /** Persist without scheduling a program build. The shell workspace
   *  merges screens into the latest stored project so IDE-side FBD/ST
   *  edits are not overwritten by a parked snapshot. */
  private saveDoc(): void {
    if (!this.embedded && localStorage.getItem(PROJECT_STORAGE_KEY)) {
      const latest = loadProject();
      latest.screens = this.project.screens;
      latest.activeScreen = this.project.activeScreen;
      /* in-place so the designer keeps its screen object identity */
      Object.assign(this.project, latest);
    }
    saveProject(this.project);
    this.requestUpdate();
    if (this.saveTimer !== undefined) window.clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => {
      this.saveTimer = undefined;
      const ch = this.ctl ?? (this.fallbackCtl ??= new PlcCtl());
      void saveProjectRemote(ch, this.project).catch(() => {});
    }, 300);
  }

  private persist(screen: HmiScreen): void {
    const list = this.screens();
    const cur = list.find((s) => s.name === screen.name);
    /* Merge in place so the designer keeps its object identity (undo stack). */
    if (cur) Object.assign(cur, screen);
    else list.push(screen);
    this.editing = screen.name;
    this.saveDoc();
  }

  private addScreen(): void {
    const list = this.screens();
    const name = uniqueScreenName(
      { version: 'hmi.screens.v1', start: '', screens: list },
      'screen',
    );
    list.push(defaultScreen(name));
    this.editing = name;
    if (!this.project.activeScreen) this.project.activeScreen = name;
    this.saveDoc();
  }

  private autoScreenFromCatalog(): void {
    const hub = this.hub;
    if (!hub) {
      this.flash('no catalog — deploy and start a program first');
      return;
    }
    const entries = [...hub.params, ...hub.signals].map((e) => ({ name: e.name }));
    const spec = autoScreen(entries);
    if (!spec.widgets.length) {
      this.flash('no plc.* catalog entries — start the program first');
      return;
    }
    const name = uniqueScreenName(
      { version: 'hmi.screens.v1', start: '', screens: this.screens() },
      'auto',
    );
    this.screens().push(autoSpecToScreen(spec, name));
    this.editing = name;
    if (!this.project.activeScreen) this.project.activeScreen = name;
    this.saveDoc();
    this.flash(`generated screen "${name}" from ${entries.length} catalog entries`);
  }

  private duplicateScreen(): void {
    const src = this.activeScreen();
    const list = this.screens();
    const name = uniqueScreenName(
      { version: 'hmi.screens.v1', start: '', screens: list },
      `${src.name}Copy`,
    );
    const copy: HmiScreen = JSON.parse(JSON.stringify(src)) as HmiScreen;
    copy.name = name;
    list.push(copy);
    this.editing = name;
    if (!this.project.activeScreen) this.project.activeScreen = name;
    this.saveDoc();
  }

  private async deleteScreen(): Promise<void> {
    const list = this.screens();
    if (list.length <= 1) {
      this.flash('at least one screen is required');
      return;
    }
    const name = this.activeName();
    const confirm = this.confirm ?? defaultConfirm;
    if (!(await confirm('Delete screen', `Delete "${name}"?`, 'delete'))) return;
    list.splice(
      list.findIndex((s) => s.name === name),
      1,
    );
    this.editing = list[0]!.name;
    if (this.project.activeScreen === name) this.project.activeScreen = list[0]!.name;
    this.saveDoc();
  }

  private async renameScreen(): Promise<void> {
    const s = this.activeScreen();
    const prompt = this.prompt ?? defaultPrompt;
    const next = (await prompt('Screen name', s.name))?.trim();
    if (!next || next === s.name) return;
    if (this.screens().some((x) => x.name === next)) {
      this.flash(`screen "${next}" already exists`);
      return;
    }
    const old = s.name;
    s.name = next;
    this.editing = next;
    if (this.project.activeScreen === old) this.project.activeScreen = next;
    this.saveDoc();
  }

  private setSize(w: number, h: number): void {
    const s = this.activeScreen();
    s.w = w;
    s.h = h;
    this.saveDoc();
  }

  private exportScreen(): void {
    const s = this.activeScreen();
    const blob = new Blob([exportScreenJson(s)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${s.name}.hmi.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  private importScreen(file: File): void {
    void file.text().then((text) => {
      const s = importScreenJson(text);
      if (!s) {
        this.flash('not an hmi.screen.v1 document');
        return;
      }
      const name = uniqueScreenName(
        { version: 'hmi.screens.v1', start: '', screens: this.screens() },
        s.name,
      );
      s.name = name;
      this.screens().push(s);
      this.editing = name;
      if (!this.project.activeScreen) this.project.activeScreen = name;
      this.saveDoc();
      this.flash(`imported screen "${name}"`);
    });
  }

  // ---- live data --------------------------------------------------------

  private ensureHistory(): void {
    if (this.historyTimer !== undefined) return;
    this.historyTimer = window.setInterval(() => {
      if (!this.isConnected || !this.visible || this.getClientRects().length === 0) {
        this.bindingRelease?.();
        this.bindingRelease = undefined;
        this.boundSig = '';
        return;
      }
      const hub = this.hub;
      if (!hub) return;
      const now = Date.now();
      if (now - this.lastSample < SAMPLE_MS) return;
      this.lastSample = now;
      for (const [k, v] of hub.values) {
        if (typeof v !== 'number' || !Number.isFinite(v)) continue;
        let buf = this.history[k];
        if (!buf) this.history[k] = buf = [];
        buf.push({ t: now, v });
        if (buf.length > HISTORY_LEN) buf.shift();
      }
      this.requestUpdate();
    }, SAMPLE_MS);
  }

  private values(): ScreenValues {
    const out: ScreenValues = {};
    for (const [k, v] of this.hub?.values ?? new Map()) out[k] = v;
    return out;
  }

  private syncBindings(screen: HmiScreen): void {
    const keys = screen.widgets.map((w) => w.signal).filter((s): s is string => !!s);
    const sig = keys.join('\n');
    if (sig === this.boundSig) return;
    this.bindingRelease?.();
    this.bindingRelease = this.hub && keys.length ? this.hub.acquireBindings(keys) : undefined;
    this.boundSig = sig;
  }

  private catalog(): {
    signals: string[];
    writable: Record<string, boolean>;
    entries: Map<string, CatalogEntry>;
  } {
    const hub = this.hub;
    const entries = new Map<string, CatalogEntry>();
    const writable: Record<string, boolean> = {};
    if (!hub) return { signals: [], writable, entries };
    for (const e of [...hub.params, ...hub.signals]) {
      entries.set(e.name, e);
      if (entryWritable(e)) writable[e.name] = true;
    }
    return { signals: [...entries.keys()].sort(), writable, entries };
  }

  private alarms(): AlarmRow[] {
    const hub = this.hub;
    if (!hub) return [];
    return [...hub.alarms.values()]
      .sort((a, b) => (a.alarmId < b.alarmId ? 1 : -1))
      .map((a) => ({
        text: `#${a.alarmId.toString()} ${a.description || a.sourceId || 'alarm'}`,
        level: a.severity >= 3 ? 'crit' : a.severity >= 1 ? 'warn' : 'ok',
        acked: a.state === 1 || a.state === 2,
      }));
  }

  // ---- operations -------------------------------------------------------

  private async onAction(e: Event): Promise<void> {
    const detail = (e as CustomEvent<{ widget: ScreenWidget; action: string; target?: string }>)
      .detail;
    const w = detail.widget;
    if (detail.action === 'nav') {
      if (detail.target && this.screens().some((s) => s.name === detail.target)) {
        this.editing = detail.target;
        this.requestUpdate();
      }
      return;
    }
    if (detail.action !== 'write' || !CONTROL_KINDS.has(w.kind)) return;
    const hub = this.hub;
    if (!hub || !w.signal) return;
    const entry = this.catalog().entries.get(w.signal);
    if (!entry || !entryWritable(entry)) {
      hub.toast(`${w.signal}: not a writable parameter`, 'error');
      return;
    }
    try {
      const current = hub.values.get(w.signal);
      const cur = typeof current === 'number' ? current : undefined;
      if (w.kind === 'selector') {
        const opts = selectorOptions(w);
        if (!opts.length) return;
        const idx = cur === undefined ? -1 : Math.round(cur);
        await writeScalar(hub.client, entry, (idx + 1) % opts.length);
      } else if (w.kind === 'numeric') {
        const prompt = this.prompt ?? defaultPrompt;
        const raw = await prompt(
          `${w.label ?? w.signal} value`,
          cur === undefined ? '' : String(cur),
        );
        if (raw === null) return;
        const v = Number(raw);
        if (Number.isFinite(v)) await writeScalar(hub.client, entry, v);
      } else if (w.kind === 'toggle') {
        const on = w.onValue ?? 1,
          off = w.offValue ?? 0;
        await writeScalar(hub.client, entry, cur === off || cur === undefined ? on : off);
      } else {
        const on = w.onValue ?? 1,
          off = w.offValue ?? 0;
        await writeScalar(hub.client, entry, on);
        if ((w.mode ?? 'momentary') === 'momentary')
          window.setTimeout(() => {
            void writeScalar(hub.client, entry, off).catch(() => {});
          }, 150);
      }
    } catch (err) {
      hub.toast(`write failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  }

  private onScreenChange = (e: CustomEvent<string>): void => {
    const s = normalizeScreen(JSON.parse(e.detail));
    if (!s) return;
    this.persist(s);
  };

  private openOperate(): void {
    const active = this.activeScreen();
    this.dispatchEvent(
      new CustomEvent('hmi-operate', {
        detail: { screen: active.name },
        bubbles: true,
        composed: true,
      }),
    );
  }

  // ---- render -----------------------------------------------------------

  render(): TemplateResult {
    if (!this.visible && !this.project.screens?.length) return html``;
    this.ensureHistory();
    const list = this.screens();
    const active = this.activeScreen();
    this.syncBindings(active);
    const cat = this.catalog();
    const screenNames = list.map((s) => s.name);
    const preset = SCREEN_PRESETS.find((p) => p.w === active.w && p.h === active.h);
    return html`
      <div class="tile-scroll hmi-screens">
        <h3>
          HMI
          <span class="plc-dim">
            WYSIWYG screen designer — saved in the project (manifest.ui)
            ${this.status ? html`<b class="hmi-status">${this.status}</b>` : nothing}
          </span>
          <span class="hmi-d-spacer"></span>
          <button
            class="chip-btn"
            title="open the operator view for this screen (Operate activity)"
            @click=${() => this.openOperate()}
          >
            ${icon('play')} Operate
          </button>
        </h3>
        <div class="hmi-screens-bar">
          <div class="hmi-screen-tabs">
            ${list.map(
              (s) =>
                html` <button
                  class="hmi-screen-tab ${s.name === active.name ? 'active' : ''}"
                  title=${`edit ${s.name}`}
                  @click=${() => {
                    this.editing = s.name;
                    this.requestUpdate();
                  }}
                >
                  ${s.name}
                </button>`,
            )}
          </div>
          <span class="hmi-d-spacer"></span>
          <button class="chip-btn" title="new screen" @click=${() => this.addScreen()}>
            ${icon('plus')} new
          </button>
          <button
            class="chip-btn"
            title="generate a screen from the live plc.* catalog"
            @click=${() => this.autoScreenFromCatalog()}
          >
            from catalog
          </button>
          <button class="chip-btn" title="duplicate screen" @click=${() => this.duplicateScreen()}>
            duplicate
          </button>
          <button class="chip-btn" title="rename screen" @click=${() => this.renameScreen()}>
            rename
          </button>
          <button class="chip-btn" title="delete screen" @click=${() => this.deleteScreen()}>
            delete
          </button>
          <button
            class="chip-btn"
            title="export the screen as JSON (native hmi_remote --screen)"
            @click=${() => this.exportScreen()}
          >
            export
          </button>
          <label class="chip-btn hmi-import" title="import an hmi.screen.v1 JSON document">
            import
            <input
              type="file"
              accept=".json,.hmi.json"
              @change=${(e: Event) => {
                const f = (e.target as HTMLInputElement).files?.[0];
                if (f) this.importScreen(f);
              }}
            />
          </label>
        </div>
        <div class="hmi-screens-bar">
          <label class="hmi-size"
            >Size
            <select
              .value=${preset ? `${preset.w}x${preset.h}` : 'custom'}
              @change=${(e: Event) => {
                const v = (e.target as HTMLSelectElement).value;
                const p = SCREEN_PRESETS.find((x) => `${x.w}x${x.h}` === v);
                if (p) this.setSize(p.w, p.h);
              }}
            >
              ${SCREEN_PRESETS.map((p) => html`<option value=${`${p.w}x${p.h}`} ?selected=${preset === p}>${p.label}</option>`)}
              ${preset ? nothing : html`<option value="custom" selected>custom</option>`}
            </select>
          </label>
          <label class="hmi-size"
            >Start screen
            <select
              .value=${this.project.activeScreen ?? active.name}
              @change=${(e: Event) => {
                this.project.activeScreen = (e.target as HTMLSelectElement).value;
                this.saveDoc();
              }}
            >
              ${screenNames.map((n) => html`<option value=${n} ?selected=${n === this.project.activeScreen}>${n}</option>`)}
            </select>
          </label>
          <span class="plc-dim"
            >${active.w}×${active.h} · ${active.widgets.length} widget(s) · ${cat.signals.length}
            catalog signal(s)</span
          >
        </div>
        <div class="hmi-screens-editor">
          <hmi-screen-designer
            .screen=${active}
            .signals=${cat.signals}
            .writable=${cat.writable}
            .values=${this.values()}
            .history=${this.history}
            .screens=${screenNames}
            .alarms=${this.alarms()}
            @change=${this.onScreenChange}
            @action=${(e: Event) => void this.onAction(e)}
          ></hmi-screen-designer>
        </div>
      </div>
    `;
  }
}

customElements.define('tether-hmi-workspace', HmiWorkspace);
