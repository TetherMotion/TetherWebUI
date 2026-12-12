/**
 * Freeform HMI screen runtime tile — renders an authored `hmi.screen.v1`
 * document (src/hmi/screen.ts) with live catalog values, and operates
 * control widgets through the audited setParameter path.
 *
 * The screen document is project data (`PlcProject.screens`, persisted
 * in manifest.ui); the tile falls back to the legacy localStorage copy
 * for browser-local screens. Screen name comes from tile option
 * `screen`, else the project's active/start screen.
 *
 * Authoring lives in Configure → Screens (the WYSIWYG designer pane);
 * this tile is the operator view and the full-screen Operate surface.
 */
import { html, TemplateResult } from 'lit';
import { unsafeHTML } from 'lit/directives/unsafe-html.js';
import { HubTopic } from '../data/hub';
import { TileDef } from '../dash/model';
import { TileElement, optString } from './base';
import { sceneToSvg } from '../hmi/scene';
import { webgpuSceneEnabled, paintWebGpuScene } from '../hmi/webgpu-scene';
import {
  CONTROL_KINDS,
  HmiScreen,
  ScreenContext,
  ScreenHistory,
  ScreenValues,
  ScreenWidget,
  defaultScreen,
  loadScreen,
  normalizeScreen,
  screenHitTest,
  screenScene,
  selectorOptions,
} from '../hmi/screen';
import { loadProject } from '../plc/store';
import { entryWritable, writeScalar } from '../plc/mon';
import type { AlarmRow } from '../hmi/widgets';

const SAMPLE_MS = 500;
const HISTORY_LEN = 600;

/* The viewer samples every 500 ms; parsing the whole project document
   each tick is wasteful. Cache the screen list briefly — the designer's
   manifest.ui save is picked up within a second. */
let screenCache: { at: number; screens: HmiScreen[]; active?: string } | undefined;

function projectScreens(): HmiScreen[] {
  const now = Date.now();
  if (screenCache && now - screenCache.at < 1000) return screenCache.screens;
  try {
    const p = loadProject();
    const screens = (p.screens ?? [])
      .map((s) => normalizeScreen(s))
      .filter((s): s is HmiScreen => !!s);
    screenCache = { at: now, screens, active: p.activeScreen };
    return screens;
  } catch {
    screenCache = { at: now, screens: [] };
    return [];
  }
}

function projectActiveScreen(): string | undefined {
  if (!screenCache || Date.now() - screenCache.at >= 1000) projectScreens();
  return screenCache?.active;
}

function screenName(def?: TileDef): string | undefined {
  return optString(def, 'screen') ?? projectActiveScreen();
}

function screenValues(hubValues: Map<string, number | string>): ScreenValues {
  const out: ScreenValues = {};
  for (const [k, v] of hubValues) out[k] = v;
  return out;
}

export class TileHmiScreen extends TileElement {
  private screen?: HmiScreen;
  private lastScene?: ReturnType<typeof screenScene>;
  private currentName?: string;
  private history: ScreenHistory = {};
  private lastSample = 0;
  private timer?: number;

  connectedCallback(): void {
    super.connectedCallback();
    if (this.timer === undefined)
      this.timer = window.setInterval(() => {
        this.sample();
        this.rebuild();
        this.requestUpdate();
      }, SAMPLE_MS);
  }

  disconnectedCallback(): void {
    if (this.timer !== undefined) {
      window.clearInterval(this.timer);
      this.timer = undefined;
    }
    super.disconnectedCallback();
  }

  protected topics(): HubTopic[] {
    return ['values', 'catalog', 'alarms', 'connection'];
  }

  protected bindingKeys(): string[] {
    return (this.screen?.widgets ?? []).map((w) => w.signal).filter((s): s is string => !!s);
  }

  /** Resolve the screen before the base class acquires poll bindings. */
  override willUpdate(changed: Map<string, unknown>): void {
    if (changed.has('hub') || changed.has('def')) this.screen = this.load();
    super.willUpdate(changed);
  }

  protected onHub(): void {
    this.rebuild();
    this.requestUpdate();
  }

  private load(): HmiScreen {
    const wanted = this.currentName ?? screenName(this.def);
    const project = projectScreens();
    const found = wanted ? project.find((s) => s.name === wanted) : undefined;
    if (found) return found;
    const fallback = project[0];
    if (fallback) return fallback;
    const legacy = wanted ? loadScreen(localStorage, wanted) : undefined;
    return legacy ?? defaultScreen(wanted ?? 'screen1');
  }

  private sample(): void {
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

  private rebuild(): void {
    this.screen = this.load();
    const ctx: ScreenContext = {
      history: this.history,
      alarms: this.alarms(),
      connected: this.hub?.connected,
    };
    this.lastScene = screenScene(this.screen, screenValues(this.hub?.values ?? new Map()), ctx);
  }

  private async operate(w: ScreenWidget): Promise<void> {
    const hub = this.hub;
    if (!hub || this.editing || !w.signal) return;
    const entry = [...hub.params, ...hub.signals].find((e) => e.name === w.signal);
    if (!entry || !entryWritable(entry)) {
      hub.toast(`${w.signal}: not a writable parameter`, 'error');
      return;
    }
    const current = hub.values.get(w.signal);
    const cur = typeof current === 'number' ? current : undefined;
    try {
      if (w.kind === 'selector') {
        const opts = selectorOptions(w);
        if (!opts.length) return;
        const idx = cur === undefined ? -1 : Math.round(cur);
        await writeScalar(hub.client, entry, (idx + 1) % opts.length);
      } else if (w.kind === 'numeric') {
        const raw = window.prompt(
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

  private onClick(e: MouseEvent): void {
    const s = this.screen;
    if (!s) return;
    const layer = e.currentTarget as HTMLElement;
    const r = layer.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * s.w;
    const y = ((e.clientY - r.top) / r.height) * s.h;
    const w = screenHitTest(s, x, y);
    if (!w) return;
    if (w.kind === 'nav') {
      if (w.target && w.target !== this.currentName) {
        this.currentName = w.target;
        this.rebuild();
        this.refreshBindings();
        this.requestUpdate();
      }
      return;
    }
    if (CONTROL_KINDS.has(w.kind)) void this.operate(w);
  }

  render(): TemplateResult {
    const sc = this.lastScene;
    if (!sc) return html`<div class="hmi-scene-wrap plc-dim">no screen</div>`;
    const stale = this.hub?.connected ? '' : ' hmi-stale';
    if (webgpuSceneEnabled()) {
      return html`<div class="hmi-scene-wrap${stale}"><div class="hmi-gpu-host"></div></div>`;
    }
    return html`<div class="hmi-scene-wrap${stale}" @click=${(e: MouseEvent) => this.onClick(e)}>
      ${unsafeHTML(sceneToSvg(sc, 'hmi-scene-svg'))}
    </div>`;
  }

  protected override updated(): void {
    if (webgpuSceneEnabled() && this.lastScene) paintWebGpuScene(this, this.lastScene);
  }
}
customElements.define('tile-hmi-screen', TileHmiScreen);
