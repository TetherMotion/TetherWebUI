import { describe, expect, it } from 'vitest';
import './screen-designer';
import { emptyPlcProject, loadProject, saveProject } from '../plc/store';
import {
  SCREEN_KINDS,
  autoSpecToScreen,
  defaultScreen,
  exportScreenJson,
  importScreenJson,
  normalizeScreen,
  normalizeScreenSet,
  screenHitTest,
  screenScene,
  widgetScene,
  saveScreen,
  loadScreen,
  listScreens,
  type HmiScreen,
} from './screen';

function scr(): HmiScreen {
  const s = defaultScreen('ops');
  s.widgets = [
    {
      id: 1,
      kind: 'gauge',
      x: 10,
      y: 20,
      w: 160,
      h: 110,
      label: 'Temp',
      signal: 'plc.Main.pv',
      unit: '°C',
      min: 0,
      max: 200,
      warn: 150,
      crit: 180,
    },
    { id: 2, kind: 'digital', x: 200, y: 20, w: 140, h: 56, signal: 'plc.Main.sp' },
    { id: 3, kind: 'text', x: 0, y: 400, w: 200, h: 28, text: 'Line 1' },
    { id: 4, kind: 'lamp', x: 400, y: 20, w: 120, h: 90, signal: 'plc.Main.run' },
  ];
  return s;
}

describe('hmi screen model', () => {
  it('normalizeScreen round-trips and drops bad widgets', () => {
    const s = scr();
    const j = JSON.parse(JSON.stringify(s));
    j.widgets.push({ kind: 'bogus', x: 0, y: 0, w: 10, h: 10 });
    j.widgets.push({ kind: 'gauge' }); // missing w/h → defaults
    const n = normalizeScreen(j)!;
    expect(n.version).toBe('hmi.screen.v1');
    expect(n.widgets).toHaveLength(5);
    expect(n.widgets[4]!.w).toBeGreaterThanOrEqual(16);
    expect(normalizeScreen({ version: 'other' })).toBeUndefined();
    expect(normalizeScreen(null)).toBeUndefined();
  });

  it('widgetScene resolves bound signals into scenes', () => {
    const g = widgetScene(scr().widgets[0]!, { 'plc.Main.pv': 175 });
    expect(g.ops.length).toBeGreaterThan(3);
    // value above crit → needle/zone ops exist; just assert ops non-empty
    const d = widgetScene(scr().widgets[1]!, { 'plc.Main.sp': 80.25 });
    expect(d.ops.some((o) => o.k === 'text')).toBe(true);
  });

  it('screenScene translates widget ops into screen coords', () => {
    const sc = screenScene(scr(), { 'plc.Main.pv': 50 });
    expect(sc.w).toBe(800);
    expect(sc.ops.length).toBeGreaterThan(10);
    // every op coordinate shifted by widget pos — spot-check a text op
    const texts = sc.ops.filter((o) => o.k === 'text');
    expect(texts.length).toBeGreaterThan(0);
  });

  it('normalizes control widgets and their fields', () => {
    const n = normalizeScreen({
      version: 'hmi.screen.v1',
      name: 'ctrl',
      w: 1024,
      h: 600,
      widgets: [
        {
          kind: 'button',
          x: 1,
          y: 2,
          w: 100,
          h: 40,
          signal: 'plc.Main.start',
          label: 'START',
          mode: 'momentary',
          onValue: 1,
          offValue: 0,
          role: 'operator',
        },
        {
          kind: 'selector',
          x: 0,
          y: 0,
          w: 100,
          h: 40,
          signal: 'plc.Main.mode',
          options: 'off,heat,auto',
        },
        { kind: 'nav', x: 0, y: 0, w: 100, h: 40, target: 'settings' },
        { kind: 'trend', x: 0, y: 0, w: 240, h: 120, signal: 'plc.Main.pv', windowSec: 30 },
      ],
    })!;
    expect(n.w).toBe(1024);
    expect(n.widgets).toHaveLength(4);
    expect(n.widgets[0]!.mode).toBe('momentary');
    expect(n.widgets[0]!.role).toBe('operator');
    expect(n.widgets[1]!.options).toBe('off,heat,auto');
    expect(n.widgets[2]!.target).toBe('settings');
    expect(n.widgets[3]!.windowSec).toBe(30);
  });

  it('control widgets render through the scene IR', () => {
    const w = (kind: HmiScreen['widgets'][number]['kind']): HmiScreen['widgets'][number] => ({
      id: 1,
      kind,
      x: 0,
      y: 0,
      w: 100,
      h: 40,
      signal: 'plc.Main.x',
      label: 'X',
    });
    for (const kind of ['button', 'toggle', 'numeric', 'selector', 'nav'] as const) {
      const sc = widgetScene(w(kind), { 'plc.Main.x': 1 });
      expect(sc.ops.length).toBeGreaterThan(0);
    }
    const trend = widgetScene(
      w('trend'),
      { 'plc.Main.x': 5 },
      {
        history: {
          'plc.Main.x': [
            { t: Date.now() - 1000, v: 1 },
            { t: Date.now(), v: 5 },
          ],
        },
      },
    );
    expect(trend.ops.some((o) => o.k === 'path')).toBe(true);
  });

  it('screenHitTest returns the topmost widget', () => {
    const s = defaultScreen('hit');
    s.widgets = [
      { id: 1, kind: 'text', x: 0, y: 0, w: 100, h: 100 },
      { id: 2, kind: 'text', x: 50, y: 50, w: 100, h: 100 },
    ];
    expect(screenHitTest(s, 60, 60)?.id).toBe(2);
    expect(screenHitTest(s, 10, 10)?.id).toBe(1);
    expect(screenHitTest(s, 500, 500)).toBeUndefined();
  });

  it('normalizeScreenSet accepts a set or a single screen', () => {
    const set = normalizeScreenSet({
      version: 'hmi.screens.v1',
      start: 'b',
      screens: [defaultScreen('a'), defaultScreen('b')],
    })!;
    expect(set.start).toBe('b');
    expect(set.screens.map((s) => s.name)).toEqual(['a', 'b']);
    const one = normalizeScreenSet(defaultScreen('solo'))!;
    expect(one.start).toBe('solo');
    expect(one.screens).toHaveLength(1);
  });

  it('autoSpecToScreen positions auto widgets and maps alarms/profile', () => {
    const s = autoSpecToScreen(
      {
        widgets: [
          {
            type: 'gauge',
            w: 160,
            h: 110,
            options: { label: 'PV', min: '0', max: '100' },
            signals: ['plc.Main.pv'],
          },
          { type: 'alarms', w: 320, h: 160, options: { title: 'ALARMS' }, signals: [] },
          {
            type: 'profile',
            w: 300,
            h: 170,
            options: { label: 'prof' },
            signals: ['plc.Main.prof.Done'],
          },
        ],
      },
      'auto',
    );
    expect(s.name).toBe('auto');
    expect(s.widgets).toHaveLength(3);
    expect(s.widgets[0]!.kind).toBe('gauge');
    expect(s.widgets[0]!.x).toBe(8);
    expect(s.widgets[1]!.kind).toBe('alarmboard');
    expect(s.widgets[2]!.kind).toBe('digital');
    expect(s.widgets[2]!.signal).toBe('plc.Main.prof.Done');
  });

  it('export/import round-trips the authored document', () => {
    const s = scr();
    const back = importScreenJson(exportScreenJson(s))!;
    expect(back.name).toBe('ops');
    expect(back.widgets).toHaveLength(4);
    expect(importScreenJson('{"version":"nope"}')).toBeUndefined();
  });

  it('screens ride in the project document (manifest.ui)', () => {
    localStorage.clear();
    const p = emptyPlcProject();
    p.screens = [scr()];
    p.activeScreen = 'ops';
    saveProject(p);
    const back = loadProject();
    expect(back.activeScreen).toBe('ops');
    expect(back.screens).toHaveLength(1);
    expect(back.screens![0]!.widgets).toHaveLength(4);
    localStorage.clear();
  });

  it('persistence round-trips via localStorage-shaped store', () => {
    const mem = new Map<string, string>();
    const store = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => void mem.set(k, v),
      key: (i: number) => [...mem.keys()][i] ?? null,
      get length() {
        return mem.size;
      },
    };
    const s = scr();
    saveScreen(store, s);
    expect(listScreens(store)).toEqual(['ops']);
    const back = loadScreen(store, 'ops')!;
    expect(back.widgets).toHaveLength(4);
    expect(back.widgets[0]!.signal).toBe('plc.Main.pv');
    saveScreen(store, defaultScreen('second'));
    expect(listScreens(store)).toEqual(['ops', 'second']);
  });
});

describe('hmi-screen-designer element', () => {
  it('adds widgets from the palette and emits change', async () => {
    const { HmiScreenDesigner } = await import('./screen-designer');
    void HmiScreenDesigner;
    const el = document.createElement('hmi-screen-designer') as InstanceType<
      typeof HmiScreenDesigner
    >;
    document.body.appendChild(el);
    await el.updateComplete;
    const changes: string[] = [];
    el.addEventListener('change', (e) => changes.push((e as CustomEvent<string>).detail));
    const btns = [...el.querySelectorAll<HTMLButtonElement>('.hmi-d-palette .chip-btn')];
    expect(btns.length).toBe(SCREEN_KINDS.length);
    btns[0]!.click(); // gauge
    await el.updateComplete;
    expect(el.screen.widgets).toHaveLength(1);
    expect(el.screen.widgets[0]!.kind).toBe('gauge');
    expect(changes.length).toBe(1);
    // props panel shows for selection
    expect(el.querySelector('.hmi-d-props input')).toBeTruthy();
    el.remove();
  });

  it('undo/redo restores palette mutations', async () => {
    const el = document.createElement('hmi-screen-designer') as InstanceType<
      typeof import('./screen-designer').HmiScreenDesigner
    >;
    document.body.appendChild(el);
    await el.updateComplete;
    (el as unknown as { addWidget(k: string): void }).addWidget('gauge');
    await el.updateComplete;
    expect(el.screen.widgets).toHaveLength(1);
    el.undo();
    await el.updateComplete;
    expect(el.screen.widgets).toHaveLength(0);
    el.redo();
    await el.updateComplete;
    expect(el.screen.widgets).toHaveLength(1);
    el.remove();
  });

  it('deletes the selected widget', async () => {
    const el = document.createElement('hmi-screen-designer') as InstanceType<
      typeof import('./screen-designer').HmiScreenDesigner
    >;
    document.body.appendChild(el);
    await el.updateComplete;
    (el as unknown as { addWidget(k: string): void }).addWidget('text');
    await el.updateComplete;
    expect(el.screen.widgets).toHaveLength(1);
    el.deleteWidget(1);
    await el.updateComplete;
    expect(el.screen.widgets).toHaveLength(0);
    el.remove();
  });
});
