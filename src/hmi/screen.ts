/**
 * Freeform HMI screen model — `hmi.screen.v1`.
 *
 * A screen is an absolutely-positioned widget list on a fixed design
 * surface (default 800x480). Widgets reference live signals by catalog
 * key (`plc.*` names from the data hub) and render through the shared
 * scene IR — the same builders the dashboard tiles use — so a screen
 * designed here can later feed the WebGPU/native backends unchanged.
 *
 * Two widget families share one document:
 *   - display  gauge/bar/digital/lamp/text/alarmboard/trend/alarmbanner
 *   - control  button/toggle/numeric/selector/nav (write via setParameter)
 *
 * The runtime viewer and the WYSIWYG designer both consume this model;
 * `screenHitTest()` maps pointer coordinates to widgets so a screen can
 * be operated, not just displayed.
 */
import { HmiScene, SceneOp, ScenePt } from './scene';
import {
  AlarmRow,
  alarmBoardScene,
  bargraphScene,
  digitalScene,
  gaugeScene,
  HMI_COLORS,
  lampStackScene,
} from './widgets';

export type ScreenWidgetKind =
  | 'gauge'
  | 'bar'
  | 'digital'
  | 'lamp'
  | 'text'
  | 'alarmboard'
  | 'button'
  | 'toggle'
  | 'numeric'
  | 'selector'
  | 'nav'
  | 'trend'
  | 'alarmbanner';

export type ScreenWidgetGroup = 'Display' | 'Control' | 'Data';

export interface ScreenWidget {
  id: number;
  kind: ScreenWidgetKind;
  x: number;
  y: number;
  w: number;
  h: number;
  /** caption / static text */
  label?: string;
  /** catalog signal key, e.g. 'plc.Main.pv' or 'plc.image.I.ch.temp' */
  signal?: string;
  unit?: string;
  min?: number;
  max?: number;
  warn?: number;
  crit?: number;
  decimals?: number;
  /** static text payload (kind 'text') */
  text?: string;
  /** bar orientation */
  vertical?: boolean;
  /** control: momentary press/release or latched toggle */
  mode?: 'momentary' | 'toggle';
  /** control: values written on press / release (default 1 / 0) */
  onValue?: number;
  offValue?: number;
  /** selector: comma-separated option labels */
  options?: string;
  /** nav: target screen name */
  target?: string;
  /** trend: visible window in seconds */
  windowSec?: number;
  /** alarm banner: max rows */
  maxRows?: number;
  /** minimum role allowed to operate the widget */
  role?: 'observer' | 'operator' | 'engineer';
  /** accent color for controls/headers */
  color?: string;
}

export interface HmiScreen {
  version: 'hmi.screen.v1';
  name: string;
  w: number;
  h: number;
  widgets: ScreenWidget[];
}

/** A project may carry several screens; `start` names the boot screen. */
export interface HmiScreenSet {
  version: 'hmi.screens.v1';
  start: string;
  screens: HmiScreen[];
}

export interface TrendPoint {
  t: number;
  v: number;
}
export type ScreenHistory = Record<string, TrendPoint[]>;

export interface ScreenContext {
  history?: ScreenHistory;
  alarms?: AlarmRow[];
  connected?: boolean;
}

export const SCREEN_KINDS: {
  kind: ScreenWidgetKind;
  label: string;
  group: ScreenWidgetGroup;
  defW: number;
  defH: number;
}[] = [
  { kind: 'gauge', label: 'Gauge', group: 'Display', defW: 160, defH: 110 },
  { kind: 'bar', label: 'Bar graph', group: 'Display', defW: 60, defH: 140 },
  { kind: 'digital', label: 'Digital', group: 'Display', defW: 140, defH: 56 },
  { kind: 'lamp', label: 'Lamps', group: 'Display', defW: 120, defH: 90 },
  { kind: 'text', label: 'Text', group: 'Display', defW: 160, defH: 28 },
  { kind: 'trend', label: 'Trend', group: 'Data', defW: 240, defH: 120 },
  { kind: 'alarmboard', label: 'Alarm board', group: 'Data', defW: 320, defH: 160 },
  { kind: 'alarmbanner', label: 'Alarm banner', group: 'Data', defW: 320, defH: 44 },
  { kind: 'button', label: 'Button', group: 'Control', defW: 104, defH: 44 },
  { kind: 'toggle', label: 'Toggle', group: 'Control', defW: 104, defH: 44 },
  { kind: 'numeric', label: 'Numeric input', group: 'Control', defW: 128, defH: 48 },
  { kind: 'selector', label: 'Selector', group: 'Control', defW: 148, defH: 48 },
  { kind: 'nav', label: 'Navigation', group: 'Control', defW: 120, defH: 44 },
];

export const CONTROL_KINDS = new Set<ScreenWidgetKind>([
  'button',
  'toggle',
  'numeric',
  'selector',
  'nav',
]);

export function defaultScreen(name = 'screen1'): HmiScreen {
  return { version: 'hmi.screen.v1', name, w: 800, h: 480, widgets: [] };
}

export function defaultScreenSet(name = 'screen1'): HmiScreenSet {
  return { version: 'hmi.screens.v1', start: name, screens: [defaultScreen(name)] };
}

export const SCREEN_PRESETS: { label: string; w: number; h: number }[] = [
  { label: '800 × 480', w: 800, h: 480 },
  { label: '1024 × 600', w: 1024, h: 600 },
  { label: '1280 × 800', w: 1280, h: 800 },
  { label: '1920 × 1080', w: 1920, h: 1080 },
];

function numD(v: unknown, d: number): number {
  return typeof v === 'number' && isFinite(v) ? v : d;
}

function numOpt(v: unknown): number | undefined {
  return typeof v === 'number' && isFinite(v) ? v : undefined;
}

function strOpt(v: unknown): string | undefined {
  return typeof v === 'string' && v ? v : undefined;
}

/** tolerant parse — drops malformed widgets, clamps geometry. */
export function normalizeScreen(j: unknown): HmiScreen | undefined {
  if (!j || typeof j !== 'object') return undefined;
  const o = j as Record<string, unknown>;
  if (o.version !== 'hmi.screen.v1') return undefined;
  const widgets: ScreenWidget[] = [];
  let nextId = 1;
  for (const w of Array.isArray(o.widgets) ? o.widgets : []) {
    const x = w as Record<string, unknown>;
    const kind = SCREEN_KINDS.find((k) => k.kind === x.kind)?.kind;
    if (!kind) continue;
    const role = x.role === 'operator' || x.role === 'engineer' ? x.role : undefined;
    const mode = x.mode === 'toggle' ? 'toggle' : x.mode === 'momentary' ? 'momentary' : undefined;
    widgets.push({
      id: numD(x.id, 0) || nextId++,
      kind,
      x: Math.max(0, numD(x.x, 0)),
      y: Math.max(0, numD(x.y, 0)),
      w: Math.min(4000, Math.max(16, numD(x.w, 100))),
      h: Math.min(4000, Math.max(16, numD(x.h, 60))),
      label: strOpt(x.label),
      signal: strOpt(x.signal),
      unit: strOpt(x.unit),
      text: strOpt(x.text),
      min: numOpt(x.min),
      max: numOpt(x.max),
      warn: numOpt(x.warn),
      crit: numOpt(x.crit),
      decimals: numOpt(x.decimals),
      vertical: x.vertical === true ? true : undefined,
      mode,
      onValue: numOpt(x.onValue),
      offValue: numOpt(x.offValue),
      options: strOpt(x.options),
      target: strOpt(x.target),
      windowSec: numOpt(x.windowSec),
      maxRows: numOpt(x.maxRows),
      role,
      color: strOpt(x.color),
    });
  }
  return {
    version: 'hmi.screen.v1',
    name: typeof o.name === 'string' && o.name ? o.name : 'screen',
    w: Math.min(4000, Math.max(100, numD(o.w, 800))),
    h: Math.min(4000, Math.max(100, numD(o.h, 480))),
    widgets,
  };
}

/** Normalize a screen-set document (or a single screen). */
export function normalizeScreenSet(j: unknown): HmiScreenSet | undefined {
  if (!j || typeof j !== 'object') return undefined;
  const o = j as Record<string, unknown>;
  if (o.version === 'hmi.screens.v1') {
    const screens: HmiScreen[] = [];
    for (const s of Array.isArray(o.screens) ? o.screens : []) {
      const n = normalizeScreen(s);
      if (n) screens.push(n);
    }
    if (!screens.length) return undefined;
    const start =
      typeof o.start === 'string' && screens.some((s) => s.name === o.start)
        ? o.start
        : screens[0]!.name;
    return { version: 'hmi.screens.v1', start, screens };
  }
  const one = normalizeScreen(j);
  return one ? { version: 'hmi.screens.v1', start: one.name, screens: [one] } : undefined;
}

// ---------------------------------------------------------------------------
// scene rendering
// ---------------------------------------------------------------------------

export type ScreenValues = Record<string, number | boolean | string | undefined>;

function num(v: unknown): number | undefined {
  if (typeof v === 'number' && isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '' && isFinite(Number(v))) return Number(v);
  return undefined;
}

function bool(v: unknown): boolean | undefined {
  if (typeof v === 'boolean') return v;
  const n = num(v);
  return n === undefined ? undefined : n !== 0;
}

function translateOp(op: SceneOp, dx: number, dy: number): SceneOp {
  switch (op.k) {
    case 'rect':
      return { ...op, x: op.x + dx, y: op.y + dy };
    case 'line':
      return { ...op, x1: op.x1 + dx, y1: op.y1 + dy, x2: op.x2 + dx, y2: op.y2 + dy };
    case 'path':
      return { ...op, pts: op.pts.map(([px, py]: ScenePt) => [px + dx, py + dy] as ScenePt) };
    case 'text':
      return { ...op, x: op.x + dx, y: op.y + dy };
    default:
      return op;
  }
}

function txt(
  x: number,
  y: number,
  s: string,
  color: string = HMI_COLORS.text,
  size = 12,
  anchor: 'start' | 'middle' | 'end' = 'start',
): SceneOp {
  return { k: 'text', x, y, s, color, size, anchor };
}

function rect(
  x: number,
  y: number,
  w: number,
  h: number,
  fill?: string,
  stroke?: string,
  sw = 1,
): SceneOp {
  return { k: 'rect', x, y, w, h, fill, stroke, sw };
}

function line(x1: number, y1: number, x2: number, y2: number, color: string, w = 1): SceneOp {
  return { k: 'line', x1, y1, x2, y2, color, w };
}

function fmt(v: number | undefined, decimals: number | undefined): string {
  if (v === undefined || !isFinite(v)) return '—';
  const d = decimals ?? (Math.abs(v) >= 100 ? 0 : 1);
  return v.toFixed(d);
}

function controlFrame(
  w: number,
  h: number,
  label: string | undefined,
  color: string,
  active: boolean,
  value?: string,
): SceneOp[] {
  const bg = active ? color : HMI_COLORS.panel;
  const edge = active ? color : HMI_COLORS.panelEdge;
  const ops: SceneOp[] = [
    rect(0, 0, w, h, bg, edge, 1.5),
    txt(8, h / 2 + 4, label ?? '', active ? '#0d1117' : HMI_COLORS.text, 12, 'start'),
  ];
  if (value !== undefined)
    ops.push(txt(w - 8, h / 2 + 4, value, active ? '#0d1117' : HMI_COLORS.text, 12, 'end'));
  return ops;
}

function trendScene(
  w: number,
  h: number,
  wdg: ScreenWidget,
  history: TrendPoint[] | undefined,
  value: number | undefined,
): HmiScene {
  const pad = 4;
  const plotW = Math.max(1, w - pad * 2);
  const plotH = Math.max(1, h - 24);
  const ops: SceneOp[] = [
    rect(0, 0, w, h, HMI_COLORS.bg, HMI_COLORS.panelEdge, 1),
    txt(pad, 14, wdg.label ?? wdg.signal ?? 'trend', HMI_COLORS.text, 11, 'start'),
  ];
  if (value !== undefined)
    ops.push(txt(w - pad, 14, fmt(value, wdg.decimals), HMI_COLORS.info, 11, 'end'));
  for (let i = 0; i <= 3; i++) {
    const gy = 22 + (i / 3) * plotH;
    ops.push(line(pad, gy, pad + plotW, gy, HMI_COLORS.track, 1));
  }
  const now = Date.now();
  const windowMs = Math.max(1, (wdg.windowSec ?? 60) * 1000);
  const pts = (history ?? []).filter((p) => p.t >= now - windowMs);
  if (pts.length > 1) {
    let lo = wdg.min ?? Infinity,
      hi = wdg.max ?? -Infinity;
    if (wdg.min === undefined) for (const p of pts) lo = Math.min(lo, p.v);
    if (wdg.max === undefined) for (const p of pts) hi = Math.max(hi, p.v);
    if (lo === Infinity) lo = 0;
    if (hi === -Infinity || hi <= lo) hi = lo + 1;
    const x = (t: number) => pad + ((t - (now - windowMs)) / windowMs) * plotW;
    const y = (v: number) => 22 + plotH - ((v - lo) / (hi - lo)) * plotH;
    ops.push({
      k: 'path',
      pts: pts.map((p) => [x(p.t), y(p.v)] as ScenePt),
      color: wdg.color ?? HMI_COLORS.info,
      w: 1.5,
    });
  } else {
    ops.push(txt(w / 2, 22 + plotH / 2 + 4, 'no samples', HMI_COLORS.dim, 11, 'middle'));
  }
  return { w, h, bg: HMI_COLORS.bg, ops };
}

function alarmBannerScene(w: number, h: number, wdg: ScreenWidget, rows: AlarmRow[]): HmiScene {
  const active = rows.filter((r) => r.level !== 'ok');
  const worst = active.some((r) => r.level === 'crit')
    ? HMI_COLORS.crit
    : active.length
      ? HMI_COLORS.warn
      : HMI_COLORS.ok;
  const latest = active[active.length - 1] ?? rows[rows.length - 1];
  const ops: SceneOp[] = [
    rect(0, 0, w, h, HMI_COLORS.panel, worst, 1.5),
    rect(0, 0, 5, h, worst),
    txt(12, h / 2 + 4, wdg.label ?? 'ALARMS', HMI_COLORS.text, 12, 'start'),
    txt(w - 10, h / 2 + 4, `${active.length} active`, worst, 12, 'end'),
  ];
  if (latest) ops.push(txt(12 + 74, h / 2 + 4, latest.text, HMI_COLORS.dim, 11, 'start'));
  return { w, h, bg: HMI_COLORS.bg, ops };
}

function buttonScene(w: number, h: number, wdg: ScreenWidget, on: boolean): HmiScene {
  const color = wdg.color ?? HMI_COLORS.info;
  const label =
    wdg.label ??
    (wdg.kind === 'nav' ? (wdg.target ?? 'screen') : (wdg.signal?.split('.').pop() ?? 'Button'));
  const value = wdg.kind === 'nav' ? '›' : undefined;
  return { w, h, bg: HMI_COLORS.bg, ops: controlFrame(w, h, label, color, on, value) };
}

/** one widget → its own scene (design space = widget w/h). */
export function widgetScene(
  w: ScreenWidget,
  values: ScreenValues,
  ctx: ScreenContext = {},
): HmiScene {
  const v = w.signal ? values[w.signal] : undefined;
  const vn = num(v);
  const vb = bool(v);
  switch (w.kind) {
    case 'gauge':
      return gaugeScene({
        w: w.w,
        h: w.h,
        label: w.label,
        unit: w.unit,
        min: w.min ?? 0,
        max: w.max ?? 100,
        value: vn,
        warn: w.warn,
        crit: w.crit,
        decimals: w.decimals,
      });
    case 'bar':
      return bargraphScene({
        w: w.w,
        h: w.h,
        label: w.label,
        unit: w.unit,
        min: w.min ?? 0,
        max: w.max ?? 100,
        value: vn,
        warn: w.warn,
        crit: w.crit,
        decimals: w.decimals,
        vertical: w.vertical,
      });
    case 'digital':
      return digitalScene({
        w: w.w,
        h: w.h,
        label: w.label,
        unit: w.unit,
        min: w.min,
        max: w.max,
        value: vn,
        warn: w.warn,
        crit: w.crit,
        decimals: w.decimals,
        window: true,
      });
    case 'lamp':
      return lampStackScene({
        w: w.w,
        h: w.h,
        phase: 0,
        run: vb ?? (vn !== undefined ? vn !== 0 : undefined),
        labels: w.label ? { run: w.label } : undefined,
      });
    case 'trend':
      return trendScene(w.w, w.h, w, w.signal ? ctx.history?.[w.signal] : undefined, vn);
    case 'alarmbanner': {
      const rows = ctx.alarms ?? [];
      return alarmBannerScene(w.w, w.h, w, rows);
    }
    case 'alarmboard': {
      /* alarm rows are supplied via the alarm service (ctx.alarms) or a
         synthetic signal key 'screen.alarms' — JSON array of
         {text,level,acked} — else a single bound signal renders as one row */
      const rows: AlarmRow[] = [...(ctx.alarms ?? [])];
      const raw = w.signal ? values[w.signal] : undefined;
      if (!rows.length && typeof raw === 'string' && raw.startsWith('[')) {
        try {
          for (const r of JSON.parse(raw) as { text?: string; level?: string; acked?: boolean }[])
            rows.push({
              text: r.text ?? '',
              level: r.level === 'crit' || r.level === 'warn' ? r.level : 'ok',
              acked: r.acked === true,
            });
        } catch {
          /* malformed → no rows */
        }
      } else if (!rows.length && (vn !== undefined || vb !== undefined)) {
        const bad =
          vb === false ||
          (vn !== undefined &&
            (w.crit !== undefined ? vn >= w.crit : w.warn !== undefined && vn >= w.warn));
        rows.push({ text: w.label ?? w.signal ?? 'alarm', level: bad ? 'crit' : 'ok' });
      }
      return alarmBoardScene({ w: w.w, h: w.h, title: w.label, rows, maxRows: w.maxRows ?? 8 });
    }
    case 'text':
      return {
        w: w.w,
        h: w.h,
        bg: '#14181d',
        ops: [
          {
            k: 'text',
            x: 4,
            y: w.h / 2 + 4,
            s: w.text ?? w.label ?? '',
            color: '#d7dee8',
            size: 12,
            anchor: 'start',
          } as SceneOp,
        ],
      };
    case 'button':
    case 'toggle':
      return buttonScene(w.w, w.h, w, vb ?? (vn !== undefined && vn !== (w.offValue ?? 0)));
    case 'nav':
      return buttonScene(w.w, w.h, w, false);
    case 'numeric': {
      const ops: SceneOp[] = [
        rect(0, 0, w.w, w.h, HMI_COLORS.panel, HMI_COLORS.panelEdge, 1),
        txt(8, 16, w.label ?? w.signal?.split('.').pop() ?? '', HMI_COLORS.dim, 10, 'start'),
        txt(w.w - 8, w.h - 10, `${fmt(vn, w.decimals)}${w.unit ?? ''}`, HMI_COLORS.text, 16, 'end'),
        line(8, w.h - 6, w.w - 8, w.h - 6, HMI_COLORS.info, 1),
      ];
      return { w: w.w, h: w.h, bg: HMI_COLORS.bg, ops };
    }
    case 'selector': {
      const options = (w.options ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const idx = vn === undefined ? -1 : Math.round(vn);
      const cur =
        idx >= 0 && idx < options.length ? options[idx]! : v !== undefined ? String(v) : '—';
      const ops: SceneOp[] = [
        rect(0, 0, w.w, w.h, HMI_COLORS.panel, HMI_COLORS.panelEdge, 1),
        txt(8, 16, w.label ?? 'select', HMI_COLORS.dim, 10, 'start'),
        txt(8, w.h - 12, cur, HMI_COLORS.text, 13, 'start'),
        txt(w.w - 10, w.h - 12, '▾', HMI_COLORS.info, 13, 'end'),
      ];
      return { w: w.w, h: w.h, bg: HMI_COLORS.bg, ops };
    }
  }
}

/** composite every widget into one scene at screen coordinates. */
export function screenScene(
  screen: HmiScreen,
  values: ScreenValues,
  ctx: ScreenContext = {},
): HmiScene {
  const ops: SceneOp[] = [];
  for (const w of screen.widgets) {
    const sc = widgetScene(w, values, ctx);
    for (const op of sc.ops) ops.push(translateOp(op, w.x, w.y));
  }
  return { w: screen.w, h: screen.h, bg: '#0d1117', ops };
}

/** Topmost widget at a screen-space point (later widgets paint over earlier). */
export function screenHitTest(screen: HmiScreen, x: number, y: number): ScreenWidget | undefined {
  for (let i = screen.widgets.length - 1; i >= 0; i--) {
    const w = screen.widgets[i]!;
    if (x >= w.x && x <= w.x + w.w && y >= w.y && y <= w.y + w.h) return w;
  }
  return undefined;
}

/** Options for a selector widget, normalized. */
export function selectorOptions(w: ScreenWidget): string[] {
  return (w.options ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

// ---------------------------------------------------------------------------
// screen-set helpers
// ---------------------------------------------------------------------------

export function findScreen(set: HmiScreenSet | undefined, name: string): HmiScreen | undefined {
  return set?.screens.find((s) => s.name === name);
}

export function upsertScreen(set: HmiScreenSet, screen: HmiScreen): HmiScreenSet {
  const i = set.screens.findIndex((s) => s.name === screen.name);
  if (i >= 0) set.screens[i] = screen;
  else set.screens.push(screen);
  if (!set.start || !findScreen(set, set.start)) set.start = screen.name;
  return set;
}

export function removeScreen(set: HmiScreenSet, name: string): HmiScreenSet {
  set.screens = set.screens.filter((s) => s.name !== name);
  if (set.start === name) set.start = set.screens[0]?.name ?? '';
  return set;
}

export function uniqueScreenName(set: HmiScreenSet | undefined, base = 'screen'): string {
  const names = new Set((set?.screens ?? []).map((s) => s.name));
  if (!names.has(base)) return base;
  let i = 2;
  while (names.has(`${base}${i}`)) i++;
  return `${base}${i}`;
}

// ---------------------------------------------------------------------------
// persistence (localStorage fallback, namespaced per screen name)
// ---------------------------------------------------------------------------

const KEY_PREFIX = 'tether.hmi.screen.';

export function screenKey(name: string): string {
  return KEY_PREFIX + name;
}

export function saveScreen(store: Pick<Storage, 'setItem'>, s: HmiScreen): void {
  store.setItem(screenKey(s.name), JSON.stringify(s));
}

export function loadScreen(store: Pick<Storage, 'getItem'>, name: string): HmiScreen | undefined {
  const raw = store.getItem(screenKey(name));
  if (!raw) return undefined;
  try {
    return normalizeScreen(JSON.parse(raw));
  } catch {
    return undefined;
  }
}

export function listScreens(store: Pick<Storage, 'length' | 'key'>): string[] {
  const out: string[] = [];
  for (let i = 0; i < store.length; i++) {
    const k = store.key(i);
    if (k?.startsWith(KEY_PREFIX)) out.push(k.slice(KEY_PREFIX.length));
  }
  return out.sort();
}

export function exportScreenJson(s: HmiScreen): string {
  return `${JSON.stringify(s, null, 1)}\n`;
}

export function importScreenJson(text: string): HmiScreen | undefined {
  try {
    return normalizeScreen(JSON.parse(text));
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------
// auto-screen → editable screen
// ---------------------------------------------------------------------------

/** Convert the auto-screen widget spec into an editable, positioned screen. */
export function autoSpecToScreen(
  spec: {
    widgets: {
      type: string;
      w: number;
      h: number;
      options: Record<string, string>;
      signals: string[];
    }[];
  },
  name = 'auto',
): HmiScreen {
  const screen = defaultScreen(name);
  let x = 8,
    y = 8,
    rowH = 0;
  const maxW = 780;
  const kindOf = (t: string): ScreenWidgetKind | undefined => {
    if (t === 'alarms') return 'alarmboard';
    if (t === 'profile') return 'digital';
    return SCREEN_KINDS.find((k) => k.kind === t)?.kind;
  };
  for (const ws of spec.widgets) {
    const kind = kindOf(ws.type);
    if (!kind) continue;
    const w = Math.max(32, Math.round(ws.w));
    const h = Math.max(24, Math.round(ws.h));
    if (x + w > maxW && x > 8) {
      x = 8;
      y += rowH + 8;
      rowH = 0;
    }
    const opts = ws.options ?? {};
    screen.widgets.push({
      id: screen.widgets.length + 1,
      kind,
      x,
      y,
      w,
      h,
      label: opts.label,
      unit: opts.unit,
      min: opts.min !== undefined ? Number(opts.min) : undefined,
      max: opts.max !== undefined ? Number(opts.max) : undefined,
      warn: opts.warn !== undefined ? Number(opts.warn) : undefined,
      crit: opts.crit !== undefined ? Number(opts.crit) : undefined,
      decimals: opts.decimals !== undefined ? Number(opts.decimals) : undefined,
      signal: ws.signals[0],
    });
    x += w + 8;
    rowH = Math.max(rowH, h);
  }
  return screen;
}
