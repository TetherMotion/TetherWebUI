/**
 * <hmi-screen-designer> — freeform WYSIWYG HMI screen editor.
 *
 * Fixed design surface (screen.w x screen.h) with absolutely-positioned
 * widgets from a palette. Click/shift-click selects, drag moves (grid
 * snap + edge guides), eight handles resize, Del removes. Multi-select
 * supports align/distribute, z-order, copy/paste, duplicate and group
 * drag. Undo/redo is a JSON snapshot stack; zoom and grid are local.
 *
 * The right-hand inspector edits kind-specific props and binds `signal`
 * to a catalog key; live `values` drive the preview so the screen shows
 * real PLC data while designing. Preview mode renders the composited
 * scene and emits `action` for control widgets (button/toggle/numeric/
 * selector/nav) so the host can write through the audited path.
 *
 * Emits `change` with the screen JSON on every mutation; the host owns
 * persistence (manifest.ui via PlcProject.screens).
 */
import { LitElement, html, nothing, TemplateResult } from 'lit';
import { unsafeHTML } from 'lit/directives/unsafe-html.js';
import { sceneToSvg } from './scene';
import {
  CONTROL_KINDS,
  HmiScreen,
  SCREEN_KINDS,
  ScreenContext,
  ScreenHistory,
  ScreenWidget,
  ScreenWidgetKind,
  ScreenValues,
  selectorOptions,
  defaultScreen,
  screenHitTest,
  screenScene,
  widgetScene,
} from './screen';

const GRID = 4;
const MIN_W = 24,
  MIN_H = 20;
const HANDLE = 7;

type Handle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';

interface DragState {
  mode: 'move' | 'resize' | 'marquee';
  handle?: Handle;
  sx: number;
  sy: number;
  origin: Map<number, { x: number; y: number; w: number; h: number }>;
  add: boolean;
}

export class HmiScreenDesigner extends LitElement {
  declare screen: HmiScreen;
  /** catalog signal keys offered in the binding dropdown */
  declare signals: string[];
  /** catalog keys that are writable parameters (control widgets) */
  declare writable: Record<string, boolean>;
  /** live values for preview (catalog key → value) */
  declare values: ScreenValues;
  /** live trend history for trend widgets */
  declare history: ScreenHistory;
  /** screen names offered as navigation targets */
  declare screens: string[];
  /** 'design' edits; 'preview' operates the screen */
  declare mode: 'design' | 'preview';
  /** optional alarm rows for alarm widgets */
  declare alarms: ScreenContext['alarms'];

  static properties = {
    screen: { attribute: false },
    signals: { attribute: false },
    writable: { attribute: false },
    values: { attribute: false },
    history: { attribute: false },
    screens: { attribute: false },
    mode: { attribute: false },
    alarms: { attribute: false },
  };

  private selIds = new Set<number>();
  private viewW = 800;
  private zoom = 1;
  private showGrid = true;
  private ro?: ResizeObserver;
  private drag?: DragState;
  private guideX: number[] = [];
  private guideY: number[] = [];
  private undoStack: string[] = [];
  private redoStack: string[] = [];
  /** JSON of the last emitted document — the state an undo restores. */
  private committed = '';
  private clipboard: ScreenWidget[] = [];
  private sigFilter = '';
  private sceneCache = new Map<number, string>();
  private marquee?: { x: number; y: number; w: number; h: number };

  constructor() {
    super();
    this.screen = defaultScreen();
    this.signals = [];
    this.writable = {};
    this.values = {};
    this.history = {};
    this.screens = [];
    this.mode = 'design';
    this.alarms = [];
    this.committed = JSON.stringify(this.screen);
  }

  createRenderRoot(): this {
    return this;
  }

  firstUpdated(): void {
    const outer = this.querySelector<HTMLElement>('.hmi-d-outer');
    if (outer && typeof ResizeObserver !== 'undefined') {
      this.ro = new ResizeObserver(() => {
        this.viewW = outer.clientWidth || this.viewW;
        this.requestUpdate();
      });
      this.ro.observe(outer);
      this.viewW = outer.clientWidth || this.viewW;
    }
  }

  disconnectedCallback(): void {
    this.ro?.disconnect();
    super.disconnectedCallback();
  }

  /** A different document (tab switch/import) resets transient state. */
  protected override willUpdate(changed: Map<string, unknown>): void {
    if (changed.has('screen')) {
      this.selIds.clear();
      this.undoStack = [];
      this.redoStack = [];
      this.sceneCache.clear();
      this.committed = JSON.stringify(this.screen);
    }
    super.willUpdate(changed);
  }

  /** Host entry point: replace the document and reset transient state. */
  setScreen(screen: HmiScreen): void {
    this.screen = screen;
    this.selIds.clear();
    this.undoStack = [];
    this.redoStack = [];
    this.sceneCache.clear();
    this.committed = JSON.stringify(this.screen);
    this.requestUpdate();
  }

  // ---- history -------------------------------------------------------

  /** Push the last emitted state (pre-mutation) onto the undo stack. */
  private snapshot(): void {
    if (!this.committed) this.committed = JSON.stringify(this.screen);
    this.undoStack.push(this.committed);
    if (this.undoStack.length > 100) this.undoStack.shift();
    this.redoStack = [];
  }

  undo(): void {
    const prev = this.undoStack.pop();
    if (!prev) return;
    this.redoStack.push(JSON.stringify(this.screen));
    this.restore(prev);
  }

  redo(): void {
    const next = this.redoStack.pop();
    if (!next) return;
    this.undoStack.push(JSON.stringify(this.screen));
    this.restore(next);
  }

  private restore(json: string): void {
    /* Mutate in place: assigning a new object would trip willUpdate's
       external-screen reset and wipe the redo stack. */
    Object.assign(this.screen, JSON.parse(json) as HmiScreen);
    this.selIds.clear();
    this.sceneCache.clear();
    this.committed = json;
    this.emit(false);
  }

  private emit(record = true): void {
    if (record) this.snapshot();
    this.committed = JSON.stringify(this.screen);
    this.sceneCache.clear();
    this.dispatchEvent(
      new CustomEvent('change', {
        detail: this.committed,
        bubbles: true,
        composed: true,
      }),
    );
    this.requestUpdate();
  }

  private get scale(): number {
    return (this.viewW > 0 ? this.viewW / this.screen.w : 1) * this.zoom;
  }

  private sel(): ScreenWidget | undefined {
    return this.selIds.size === 1
      ? this.screen.widgets.find((w) => this.selIds.has(w.id))
      : undefined;
  }

  private selected(): ScreenWidget[] {
    return this.screen.widgets.filter((w) => this.selIds.has(w.id));
  }

  // ---- widget ops ----------------------------------------------------

  private addWidget(kind: ScreenWidgetKind): void {
    const def = SCREEN_KINDS.find((k) => k.kind === kind)!;
    const id = Math.max(0, ...this.screen.widgets.map((w) => w.id)) + 1;
    const control = CONTROL_KINDS.has(kind);
    this.screen.widgets.push({
      id,
      kind,
      x: Math.round((this.screen.w - def.defW) / 2 / GRID) * GRID,
      y: Math.round((this.screen.h - def.defH) / 2 / GRID) * GRID,
      w: def.defW,
      h: def.defH,
      label: kind === 'text' ? 'Text' : kind === 'lamp' ? 'RUN' : control ? def.label : undefined,
      text: kind === 'text' ? 'Static text' : undefined,
      min: kind === 'gauge' || kind === 'bar' || kind === 'digital' ? 0 : undefined,
      max: kind === 'gauge' || kind === 'bar' || kind === 'digital' ? 100 : undefined,
      decimals:
        kind === 'gauge' || kind === 'bar' || kind === 'digital' || kind === 'numeric'
          ? 1
          : undefined,
      mode: kind === 'toggle' ? 'toggle' : kind === 'button' ? 'momentary' : undefined,
      onValue: control ? 1 : undefined,
      offValue: control ? 0 : undefined,
      windowSec: kind === 'trend' ? 60 : undefined,
      maxRows: kind === 'alarmboard' || kind === 'alarmbanner' ? 6 : undefined,
    });
    this.selIds = new Set([id]);
    this.emit();
  }

  private delSelected(): void {
    if (!this.selIds.size) return;
    this.screen.widgets = this.screen.widgets.filter((w) => !this.selIds.has(w.id));
    this.selIds.clear();
    this.emit();
  }

  /** Remove one widget by id (host/test entry point). */
  deleteWidget(id: number): void {
    const before = this.screen.widgets.length;
    this.screen.widgets = this.screen.widgets.filter((w) => w.id !== id);
    if (this.screen.widgets.length === before) return;
    this.selIds.delete(id);
    this.emit();
  }

  private duplicateSelected(): void {
    const sel = this.selected();
    if (!sel.length) return;
    this.snapshot();
    const base = Math.max(0, ...this.screen.widgets.map((w) => w.id));
    const copies = sel.map((w, i) => ({ ...w, id: base + i + 1, x: w.x + 16, y: w.y + 16 }));
    this.screen.widgets.push(...copies);
    this.selIds = new Set(copies.map((w) => w.id));
    this.emit(false);
  }

  private copySelected(): void {
    this.clipboard = this.selected().map((w) => ({ ...w }));
  }

  private paste(): void {
    if (!this.clipboard.length) return;
    this.snapshot();
    const base = Math.max(0, ...this.screen.widgets.map((w) => w.id));
    const copies = this.clipboard.map((w, i) => ({
      ...w,
      id: base + i + 1,
      x: w.x + 16,
      y: w.y + 16,
    }));
    this.screen.widgets.push(...copies);
    this.selIds = new Set(copies.map((w) => w.id));
    this.emit(false);
  }

  private zorder(mode: 'front' | 'back' | 'forward' | 'backward'): void {
    const sel = this.selected();
    if (!sel.length) return;
    this.snapshot();
    const ids = new Set(sel.map((w) => w.id));
    const rest = this.screen.widgets.filter((w) => !ids.has(w.id));
    const picked = this.screen.widgets.filter((w) => ids.has(w.id));
    if (mode === 'front') this.screen.widgets = [...rest, ...picked];
    else if (mode === 'back') this.screen.widgets = [...picked, ...rest];
    else {
      for (const w of picked) {
        const i = this.screen.widgets.indexOf(w);
        const j =
          mode === 'forward' ? Math.min(this.screen.widgets.length - 1, i + 1) : Math.max(0, i - 1);
        if (i !== j) {
          this.screen.widgets.splice(i, 1);
          this.screen.widgets.splice(j, 0, w);
        }
      }
    }
    this.emit(false);
  }

  private distribute(axis: 'h' | 'v'): void {
    const sel = this.selected();
    if (sel.length < 3) return;
    this.snapshot();
    const sorted = [...sel].sort((a, b) => (axis === 'h' ? a.x - b.x : a.y - b.y));
    const first = sorted[0]!;
    const last = sorted[sorted.length - 1]!;
    const start = axis === 'h' ? first.x : first.y;
    const end = axis === 'h' ? last.x + last.w : last.y + last.h;
    const total = sorted.reduce((n, w) => n + (axis === 'h' ? w.w : w.h), 0);
    const gap = (end - start - total) / (sorted.length - 1);
    let pos = start;
    for (const w of sorted) {
      if (axis === 'h') w.x = Math.round(pos);
      else w.y = Math.round(pos);
      pos += (axis === 'h' ? w.w : w.h) + gap;
    }
    this.emit(false);
  }

  private align(kind: 'left' | 'right' | 'top' | 'bottom' | 'hcenter' | 'vcenter'): void {
    const sel = this.selected();
    if (sel.length < 2) return;
    this.snapshot();
    const minX = Math.min(...sel.map((w) => w.x));
    const maxX = Math.max(...sel.map((w) => w.x + w.w));
    const minY = Math.min(...sel.map((w) => w.y));
    const maxY = Math.max(...sel.map((w) => w.y + w.h));
    for (const w of sel) {
      if (kind === 'left') w.x = minX;
      else if (kind === 'right') w.x = maxX - w.w;
      else if (kind === 'top') w.y = minY;
      else if (kind === 'bottom') w.y = maxY - w.h;
      else if (kind === 'hcenter') w.x = Math.round((minX + maxX) / 2 - w.w / 2);
      else w.y = Math.round((minY + maxY) / 2 - w.h / 2);
    }
    this.emit(false);
  }

  // ---- pointer handling ----------------------------------------------

  /** client px → screen units via the layer's post-transform rect. */
  private svgPoint(e: PointerEvent, layer: HTMLElement): { x: number; y: number } {
    const r = layer.getBoundingClientRect();
    return {
      x: ((e.clientX - r.left) / r.width) * this.screen.w,
      y: ((e.clientY - r.top) / r.height) * this.screen.h,
    };
  }

  private handleAt(w: ScreenWidget, p: { x: number; y: number }): Handle | undefined {
    const nearL = Math.abs(p.x - w.x) <= HANDLE;
    const nearR = Math.abs(p.x - (w.x + w.w)) <= HANDLE;
    const nearT = Math.abs(p.y - w.y) <= HANDLE;
    const nearB = Math.abs(p.y - (w.y + w.h)) <= HANDLE;
    if (nearL && nearT) return 'nw';
    if (nearR && nearT) return 'ne';
    if (nearL && nearB) return 'sw';
    if (nearR && nearB) return 'se';
    if (nearL) return 'w';
    if (nearR) return 'e';
    if (nearT) return 'n';
    if (nearB) return 's';
    return undefined;
  }

  private snap(v: number, others: number[]): { v: number; guide?: number } {
    let best = Math.round(v / GRID) * GRID;
    let guide: number | undefined;
    let bestD = GRID;
    for (const o of others) {
      const d = Math.abs(v - o);
      if (d <= 4 && d < bestD) {
        best = o;
        guide = o;
        bestD = d;
      }
    }
    return { v: best, guide };
  }

  private onCanvasDown(e: PointerEvent): void {
    if (this.mode === 'preview') return;
    const layer = e.currentTarget as HTMLElement;
    const p = this.svgPoint(e, layer);
    const w = screenHitTest(this.screen, p.x, p.y);
    if (!w) {
      this.drag = {
        mode: 'marquee',
        sx: p.x,
        sy: p.y,
        origin: new Map(),
        add: e.shiftKey,
      };
      this.marquee = { x: p.x, y: p.y, w: 0, h: 0 };
      if (!e.shiftKey) this.selIds.clear();
      layer.setPointerCapture(e.pointerId);
      this.requestUpdate();
      return;
    }
    if (e.shiftKey) {
      if (this.selIds.has(w.id)) this.selIds.delete(w.id);
      else this.selIds.add(w.id);
    } else if (!this.selIds.has(w.id)) {
      this.selIds = new Set([w.id]);
    }
    const handle = this.handleAt(w, p);
    const origin = new Map<number, { x: number; y: number; w: number; h: number }>();
    for (const s of this.selected()) origin.set(s.id, { x: s.x, y: s.y, w: s.w, h: s.h });
    this.drag = {
      mode: handle ? 'resize' : 'move',
      handle,
      sx: p.x,
      sy: p.y,
      origin,
      add: e.shiftKey,
    };
    layer.setPointerCapture(e.pointerId);
    this.requestUpdate();
  }

  private onCanvasMove(e: PointerEvent): void {
    if (!this.drag || this.mode === 'preview') return;
    const layer = e.currentTarget as HTMLElement;
    const p = this.svgPoint(e, layer);
    if (this.drag.mode === 'marquee') {
      const x = Math.min(this.drag.sx, p.x),
        y = Math.min(this.drag.sy, p.y);
      const w = Math.abs(p.x - this.drag.sx),
        h = Math.abs(p.y - this.drag.sy);
      this.marquee = { x, y, w, h };
      this.requestUpdate();
      return;
    }
    const dx = p.x - this.drag.sx,
      dy = p.y - this.drag.sy;
    this.guideX = [];
    this.guideY = [];
    const others = this.screen.widgets.filter((w) => !this.selIds.has(w.id));
    const xLines = others.flatMap((w) => [w.x, w.x + w.w / 2, w.x + w.w]);
    const yLines = others.flatMap((w) => [w.y, w.y + w.h / 2, w.y + w.h]);
    for (const [id, o] of this.drag.origin) {
      const w = this.screen.widgets.find((x) => x.id === id);
      if (!w) continue;
      if (this.drag.mode === 'move') {
        const sx = this.snap(o.x + dx, xLines);
        const sy = this.snap(o.y + dy, yLines);
        w.x = Math.max(0, sx.v);
        w.y = Math.max(0, sy.v);
        if (sx.guide !== undefined) this.guideX.push(sx.guide);
        if (sy.guide !== undefined) this.guideY.push(sy.guide);
      } else {
        const h = this.drag.handle!;
        let x = o.x,
          y = o.y,
          rw = o.w,
          rh = o.h;
        if (h.includes('e')) rw = Math.max(MIN_W, o.w + dx);
        if (h.includes('s')) rh = Math.max(MIN_H, o.h + dy);
        if (h.includes('w')) {
          rw = Math.max(MIN_W, o.w - dx);
          x = o.x + (o.w - rw);
        }
        if (h.includes('n')) {
          rh = Math.max(MIN_H, o.h - dy);
          y = o.y + (o.h - rh);
        }
        w.x = Math.max(0, Math.round(x / GRID) * GRID);
        w.y = Math.max(0, Math.round(y / GRID) * GRID);
        w.w = Math.max(MIN_W, Math.round(rw / GRID) * GRID);
        w.h = Math.max(MIN_H, Math.round(rh / GRID) * GRID);
      }
      this.sceneCache.delete(id);
    }
    this.requestUpdate();
  }

  private onCanvasUp(e: PointerEvent): void {
    if (!this.drag) return;
    if (this.drag.mode === 'marquee' && this.marquee) {
      const m = this.marquee;
      for (const w of this.screen.widgets) {
        if (w.x >= m.x && w.y >= m.y && w.x + w.w <= m.x + m.w && w.y + w.h <= m.y + m.h)
          this.selIds.add(w.id);
      }
      this.marquee = undefined;
    } else if (this.drag.mode !== 'marquee') {
      this.emit();
    }
    this.drag = undefined;
    this.guideX = [];
    this.guideY = [];
    (e.currentTarget as HTMLElement).releasePointerCapture?.(e.pointerId);
    this.requestUpdate();
  }

  protected onKeyDown(e: KeyboardEvent): void {
    if (this.mode === 'preview') return;
    const t = e.target as HTMLElement;
    if (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA') return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      e.shiftKey ? this.redo() : this.undo();
      return;
    }
    if (mod && e.key.toLowerCase() === 'y') {
      e.preventDefault();
      this.redo();
      return;
    }
    if (mod && e.key.toLowerCase() === 'd') {
      e.preventDefault();
      this.duplicateSelected();
      return;
    }
    if (mod && e.key.toLowerCase() === 'c') {
      e.preventDefault();
      this.copySelected();
      return;
    }
    if (mod && e.key.toLowerCase() === 'v') {
      e.preventDefault();
      this.paste();
      return;
    }
    if (mod && e.key.toLowerCase() === 'a') {
      e.preventDefault();
      this.selIds = new Set(this.screen.widgets.map((w) => w.id));
      this.requestUpdate();
      return;
    }
    if ((e.key === 'Delete' || e.key === 'Backspace') && this.selIds.size) {
      this.delSelected();
      e.preventDefault();
      return;
    }
    if (e.key === 'Escape') {
      this.selIds.clear();
      this.requestUpdate();
      return;
    }
    const nudge = e.shiftKey ? 1 : GRID;
    const dirs: Record<string, [number, number]> = {
      ArrowLeft: [-nudge, 0],
      ArrowRight: [nudge, 0],
      ArrowUp: [0, -nudge],
      ArrowDown: [0, nudge],
    };
    const d = dirs[e.key];
    if (d && this.selIds.size) {
      e.preventDefault();
      this.snapshot();
      for (const w of this.selected()) {
        w.x = Math.max(0, w.x + d[0]);
        w.y = Math.max(0, w.y + d[1]);
        this.sceneCache.delete(w.id);
      }
      this.emit(false);
    }
  }

  // ---- preview actions ------------------------------------------------

  private onPreviewClick(e: MouseEvent): void {
    if (this.mode !== 'preview') return;
    const layer = e.currentTarget as HTMLElement;
    const r = layer.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * this.screen.w;
    const y = ((e.clientY - r.top) / r.height) * this.screen.h;
    const w = screenHitTest(this.screen, x, y);
    if (!w) return;
    if (w.kind === 'nav') {
      this.dispatchEvent(
        new CustomEvent('action', {
          detail: { widget: w, action: 'nav', target: w.target },
          bubbles: true,
          composed: true,
        }),
      );
      return;
    }
    if (CONTROL_KINDS.has(w.kind)) {
      this.dispatchEvent(
        new CustomEvent('action', {
          detail: { widget: w, action: 'write' },
          bubbles: true,
          composed: true,
        }),
      );
    }
  }

  // ---- property edits -------------------------------------------------

  private setProp(k: string, v: unknown): void {
    const w = this.sel();
    if (!w) return;
    const rec = w as unknown as Record<string, unknown>;
    if (v === undefined || v === '') delete rec[k];
    else rec[k] = v;
    this.emit();
  }

  private setProps(patch: Record<string, unknown>): void {
    const sel = this.selected();
    if (!sel.length) return;
    this.snapshot();
    for (const w of sel) {
      const rec = w as unknown as Record<string, unknown>;
      for (const [k, v] of Object.entries(patch)) {
        if (v === undefined || v === '') delete rec[k];
        else rec[k] = v;
      }
    }
    this.emit(false);
  }

  private numProp(k: string, raw: string): void {
    const v = raw.trim() === '' ? undefined : Number(raw);
    this.setProp(k, Number.isFinite(v) ? v : undefined);
  }

  private catalogWritable(key: string | undefined): boolean {
    return !!key && this.writable[key] === true;
  }

  private catalogMissing(key: string | undefined): boolean {
    return !!key && !this.signals.includes(key);
  }

  // ---- render ---------------------------------------------------------

  private widgetSvg(w: ScreenWidget): string {
    const hit = this.sceneCache.get(w.id);
    if (hit) return hit;
    const ctx: ScreenContext = { history: this.history, alarms: this.alarms };
    const svg = sceneToSvg(widgetScene(w, this.values, ctx), 'hmi-scene-svg');
    this.sceneCache.set(w.id, svg);
    return svg;
  }

  private handles(w: ScreenWidget): TemplateResult {
    const hs: Handle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
    return html`${hs.map((h) => html`<div class="hmi-d-h ${h}"></div>`)}`;
  }

  private palette(): TemplateResult {
    const groups: { group: string; items: typeof SCREEN_KINDS }[] = [
      { group: 'Display', items: SCREEN_KINDS.filter((k) => k.group === 'Display') },
      { group: 'Data', items: SCREEN_KINDS.filter((k) => k.group === 'Data') },
      { group: 'Control', items: SCREEN_KINDS.filter((k) => k.group === 'Control') },
    ];
    return html`<div class="hmi-d-palette">
      ${groups.map(
        (g) =>
          html`<div class="hmi-d-pgroup">
            <span class="hmi-d-pglabel">${g.group}</span>
            ${g.items.map(
              (kd) => html`
                <button
                  class="chip-btn"
                  data-kind=${kd.kind}
                  title=${`add a ${kd.label} widget to the screen`}
                  @click=${() => this.addWidget(kd.kind)}
                >
                  ${kd.label}
                </button>
              `,
            )}
          </div>`,
      )}
    </div>`;
  }

  private toolbar(): TemplateResult {
    const multi = this.selIds.size > 1;
    return html`<div class="hmi-d-toolbar">
      <button
        class="chip-btn"
        title="undo (Ctrl+Z)"
        ?disabled=${!this.undoStack.length}
        @click=${() => this.undo()}
      >
        ↶
      </button>
      <button
        class="chip-btn"
        title="redo (Ctrl+Y)"
        ?disabled=${!this.redoStack.length}
        @click=${() => this.redo()}
      >
        ↷
      </button>
      <span class="hmi-d-sep"></span>
      <button
        class="chip-btn"
        title="zoom out"
        @click=${() => {
          this.zoom = Math.max(0.25, this.zoom - 0.25);
          this.requestUpdate();
        }}
      >
        −
      </button>
      <span class="hmi-d-zoom">${Math.round(this.zoom * 100)}%</span>
      <button
        class="chip-btn"
        title="zoom in"
        @click=${() => {
          this.zoom = Math.min(4, this.zoom + 0.25);
          this.requestUpdate();
        }}
      >
        +
      </button>
      <button
        class="chip-btn ${this.showGrid ? 'on' : ''}"
        title="toggle grid"
        @click=${() => {
          this.showGrid = !this.showGrid;
          this.requestUpdate();
        }}
      >
        #
      </button>
      <span class="hmi-d-sep"></span>
      ${
        multi
          ? html`
              <button class="chip-btn" title="align left" @click=${() => this.align('left')}>
                ⇤
              </button>
              <button class="chip-btn" title="align right" @click=${() => this.align('right')}>
                ⇥
              </button>
              <button class="chip-btn" title="align top" @click=${() => this.align('top')}>
                ⤒
              </button>
              <button class="chip-btn" title="align bottom" @click=${() => this.align('bottom')}>
                ⤓
              </button>
              <button
                class="chip-btn"
                title="center horizontally"
                @click=${() => this.align('hcenter')}
              >
                ↔
              </button>
              <button
                class="chip-btn"
                title="center vertically"
                @click=${() => this.align('vcenter')}
              >
                ↕
              </button>
              <button
                class="chip-btn"
                title="distribute horizontally (3+)"
                @click=${() => this.distribute('h')}
              >
                ⇹
              </button>
              <button
                class="chip-btn"
                title="distribute vertically (3+)"
                @click=${() => this.distribute('v')}
              >
                ⇕
              </button>
            `
          : nothing
      }
      <span class="hmi-d-sep"></span>
      <button class="chip-btn" title="bring to front" @click=${() => this.zorder('front')}>
        ⤊
      </button>
      <button class="chip-btn" title="send to back" @click=${() => this.zorder('back')}>⤋</button>
      <span class="hmi-d-spacer"></span>
      <button
        class="chip-btn ${this.mode === 'preview' ? 'on' : ''}"
        title="toggle preview / operate mode"
        @click=${() => {
          this.mode = this.mode === 'preview' ? 'design' : 'preview';
          this.requestUpdate();
        }}
      >
        ${this.mode === 'preview' ? 'Design' : 'Preview'}
      </button>
    </div>`;
  }

  render(): TemplateResult {
    const s = this.screen;
    const k = this.scale;
    if (this.mode === 'preview') {
      const ctx: ScreenContext = { history: this.history, alarms: this.alarms };
      const svg = sceneToSvg(screenScene(s, this.values, ctx), 'hmi-scene-svg');
      return html`<div
        class="hmi-designer preview"
        @keydown=${(e: KeyboardEvent) => this.onKeyDown(e)}
        tabindex="0"
      >
        <div class="hmi-d-left">
          ${this.toolbar()}
          <div class="hmi-d-outer" style="height:${(s.h * k).toFixed(1)}px">
            <div
              class="hmi-d-layer"
              style="width:${s.w}px;height:${s.h}px;transform:scale(${k})"
              @click=${(e: MouseEvent) => this.onPreviewClick(e)}
            >
              ${unsafeHTML(svg)}
            </div>
          </div>
        </div>
      </div>`;
    }
    return html`
      <div class="hmi-designer" @keydown=${(e: KeyboardEvent) => this.onKeyDown(e)} tabindex="0">
        <div class="hmi-d-left">
          ${this.toolbar()} ${this.palette()}
          <div class="hmi-d-outer" style="height:${(s.h * k).toFixed(1)}px">
            <div
              class="hmi-d-layer ${this.showGrid ? 'grid' : ''}"
              style="width:${s.w}px;height:${s.h}px;transform:scale(${k});background-size:${GRID * 2}px ${GRID * 2}px"
              @pointerdown=${(e: PointerEvent) => this.onCanvasDown(e)}
              @pointermove=${(e: PointerEvent) => this.onCanvasMove(e)}
              @pointerup=${(e: PointerEvent) => this.onCanvasUp(e)}
            >
              ${s.widgets.map(
                (w) => html`
                  <div
                    class="hmi-d-wdg ${this.selIds.has(w.id) ? 'sel' : ''}
                    ${this.catalogMissing(w.signal) ? 'missing' : ''}
                    ${CONTROL_KINDS.has(w.kind) && w.signal && !this.catalogWritable(w.signal) ? 'ro' : ''}"
                    style="left:${w.x}px;top:${w.y}px;width:${w.w}px;height:${w.h}px"
                    @pointerdown=${(e: PointerEvent) => {
                      e.stopPropagation();
                      this.onCanvasDown(e);
                    }}
                  >
                    ${unsafeHTML(this.widgetSvg(w))}
                    ${this.selIds.has(w.id) && this.selIds.size === 1 ? this.handles(w) : nothing}
                  </div>
                `,
              )}
              ${
                this.marquee
                  ? html`<div
                      class="hmi-d-marquee"
                      style="left:${this.marquee.x}px;top:${this.marquee.y}px;width:${this.marquee.w}px;height:${this.marquee.h}px"
                    ></div>`
                  : nothing
              }
              ${this.guideX.map((x) => html`<div class="hmi-d-guide v" style="left:${x}px"></div>`)}
              ${this.guideY.map((y) => html`<div class="hmi-d-guide h" style="top:${y}px"></div>`)}
            </div>
          </div>
        </div>
        <div class="hmi-d-props">
          ${
            this.selIds.size > 1
              ? html`<p class="plc-dim">
                  ${this.selIds.size} widgets selected — align/z-order from the toolbar.
                </p>`
              : this.sel()
                ? this.propsPanel(this.sel()!)
                : html`<p class="plc-dim">Select a widget.</p>`
          }
        </div>
      </div>
    `;
  }

  private signalOptions(current: string | undefined): TemplateResult {
    const filter = this.sigFilter.toLowerCase();
    const list = this.signals.filter((s) => !filter || s.toLowerCase().includes(filter));
    return html` <label
        >Filter
        <input
          placeholder="filter signals…"
          .value=${this.sigFilter}
          @input=${(e: Event) => {
            this.sigFilter = (e.target as HTMLInputElement).value;
            this.requestUpdate();
          }}
        />
      </label>
      <label
        >Signal
        <select
          .value=${current ?? ''}
          @change=${(e: Event) => this.setProp('signal', (e.target as HTMLSelectElement).value)}
        >
          <option value="">— unbound —</option>
          ${list.map((sg) => html`<option value=${sg} ?selected=${sg === current}>${sg}${this.writable[sg] ? ' · writable' : ''}</option>`)}
          ${
            current && !list.includes(current)
              ? html`<option value=${current} selected>${current}</option>`
              : nothing
          }
        </select>
      </label>`;
  }

  private propsPanel(w: ScreenWidget): TemplateResult {
    const numIn = (key: string, label: string) =>
      html` <label
        >${label}<input
          type="number"
          step="any"
          .value=${(w as unknown as Record<string, unknown>)[key] ?? ''}
          @change=${(e: Event) => this.numProp(key, (e.target as HTMLInputElement).value)}
      /></label>`;
    const showRange =
      w.kind === 'gauge' ||
      w.kind === 'bar' ||
      w.kind === 'digital' ||
      w.kind === 'numeric' ||
      w.kind === 'trend';
    const control = CONTROL_KINDS.has(w.kind);
    const live = w.signal ? this.values[w.signal] : undefined;
    const writable = this.catalogWritable(w.signal);
    return html`
      <h4>
        ${SCREEN_KINDS.find((kd) => kd.kind === w.kind)?.label ?? w.kind}
        <button
          class="chip-btn"
          title="delete the selected widget from the screen"
          @click=${() => this.delSelected()}
        >
          delete
        </button>
      </h4>
      ${
        w.signal
          ? html`<div class="hmi-d-live">
              live: <b>${live === undefined ? '—' : String(live)}</b>
              ${this.catalogMissing(w.signal) ? html`<span class="hmi-d-warn">missing from catalog</span>` : nothing}
              ${control && !writable ? html`<span class="hmi-d-warn">not writable</span>` : nothing}
            </div>`
          : nothing
      }
      <label
        >Label<input
          .value=${w.label ?? ''}
          @change=${(e: Event) => this.setProp('label', (e.target as HTMLInputElement).value)}
      /></label>
      ${
        w.kind === 'text'
          ? html` <label
              >Text<input
                .value=${w.text ?? ''}
                @change=${(e: Event) => this.setProp('text', (e.target as HTMLInputElement).value)}
            /></label>`
          : nothing
      }
      ${
        w.kind === 'nav'
          ? html` <label
              >Target screen
              <select
                .value=${w.target ?? ''}
                @change=${(e: Event) => this.setProp('target', (e.target as HTMLSelectElement).value)}
              >
                <option value="">— none —</option>
                ${this.screens.map((s) => html`<option value=${s} ?selected=${s === w.target}>${s}</option>`)}
              </select></label
            >`
          : this.signalOptions(w.signal)
      }
      ${
        showRange
          ? html` ${numIn('min', 'min')}${numIn('max', 'max')}${numIn('warn', 'warn ≥')}
              ${numIn('crit', 'crit ≥')}${numIn('decimals', 'decimals')}
              <label
                >Unit<input
                  .value=${w.unit ?? ''}
                  @change=${(e: Event) => this.setProp('unit', (e.target as HTMLInputElement).value)}
              /></label>`
          : nothing
      }
      ${
        w.kind === 'bar'
          ? html` <label
              ><input
                type="checkbox"
                .checked=${w.vertical === true}
                @change=${(e: Event) => this.setProp('vertical', (e.target as HTMLInputElement).checked ? true : undefined)}
              />
              vertical</label
            >`
          : nothing
      }
      ${w.kind === 'trend' ? html` ${numIn('windowSec', 'window (s)')}` : nothing}
      ${
        w.kind === 'alarmboard' || w.kind === 'alarmbanner'
          ? html` ${numIn('maxRows', 'max rows')}`
          : nothing
      }
      ${
        control
          ? html` <label
                >Mode
                <select
                  .value=${w.mode ?? 'momentary'}
                  @change=${(e: Event) => this.setProp('mode', (e.target as HTMLSelectElement).value)}
                >
                  <option value="momentary">Momentary</option>
                  <option value="toggle">Toggle</option>
                </select></label
              >
              ${numIn('onValue', 'on value')}${numIn('offValue', 'off value')}
              <label
                >Minimum role
                <select
                  .value=${w.role ?? ''}
                  @change=${(e: Event) => this.setProp('role', (e.target as HTMLSelectElement).value)}
                >
                  <option value="">— inherit —</option>
                  <option value="operator">operator</option>
                  <option value="engineer">engineer</option>
                </select></label
              >`
          : nothing
      }
      ${
        w.kind === 'selector'
          ? html` <label
                >Options (comma-separated)
                <input
                  .value=${w.options ?? ''}
                  placeholder="off,heat,auto"
                  @change=${(e: Event) => this.setProp('options', (e.target as HTMLInputElement).value)}
              /></label>
              <div class="hmi-d-live">${selectorOptions(w).length} option(s)</div>`
          : nothing
      }
      <label
        >Accent
        <input
          .value=${w.color ?? ''}
          placeholder="#6ab0ff"
          @change=${(e: Event) => this.setProp('color', (e.target as HTMLInputElement).value)}
      /></label>
      <div class="hmi-d-pos">${w.x},${w.y} — ${w.w}×${w.h}</div>
      <div class="hmi-d-pos">id ${w.id}</div>
    `;
  }
}

customElements.define('hmi-screen-designer', HmiScreenDesigner);
