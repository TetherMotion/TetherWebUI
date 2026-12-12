import { describe, expect, it, beforeEach, vi } from 'vitest';
import './plc-ide';
import { emptyProject } from './model';
import { loadProject, type PlcProject } from './store';
import type { TetherPlcIde } from './plc-ide';
import type { HaEntity } from './ha';

const KEY = 'tether.plc.project.v1';

function seed(): PlcProject {
  const fbd = emptyProject('demo');
  fbd.pous.push(
    { id: 'p1', name: 'main', kind: 'program', en_eno: 'off', interface: [], networks: [] },
    { id: 'p2', name: 'helper', kind: 'program', en_eno: 'off', interface: [], networks: [] },
  );
  const p: PlcProject = { fbd, stSources: {} };
  localStorage.setItem(KEY, JSON.stringify(p));
  return p;
}

async function mount() {
  const el = document.createElement('tether-plc-ide') as TetherPlcIde;
  document.body.appendChild(el);
  await el.updateComplete;
  return el;
}

function navTo(el: Element, label: string) {
  const btn = [...el.querySelectorAll<HTMLButtonElement>('.plc-nav-btn')].find(
    (b) => b.textContent?.trim() === label,
  )!;
  btn.click();
}

describe('plc-ide tasks pane', () => {
  beforeEach(() => {
    localStorage.clear();
    document.body.innerHTML = '';
  });

  const tasks = () => JSON.parse(localStorage.getItem(KEY)!).fbd.tasks;

  it('adds, edits, assigns, and deletes tasks', async () => {
    seed();
    const el = await mount();
    el.activity = 'configure';
    await el.updateComplete;
    navTo(el, 'Tasks');
    await el.updateComplete;

    // + task creates one bound to all program pous
    el.querySelector<HTMLButtonElement>('h3 .chip-btn')!.click();
    await el.updateComplete;
    expect(tasks()).toHaveLength(1);
    expect(tasks()[0]!.name).toBe('task1');
    expect(tasks()[0]!.programs).toEqual(['main', 'helper']);

    // period edit → ns conversion
    const periodIn = el.querySelectorAll<HTMLInputElement>('input[type=number]')[0]!;
    periodIn.value = '25';
    periodIn.dispatchEvent(new Event('change'));
    expect(tasks()[0]!.period_ns).toBe(25e6);

    // uncheck a program
    const cb = el.querySelector<HTMLInputElement>('.plc-task-prog input')!;
    cb.checked = false;
    cb.dispatchEvent(new Event('change'));
    expect(tasks()[0]!.programs).toEqual(['helper']);

    // delete
    el.querySelector<HTMLButtonElement>('td .chip-btn')!.click();
    await el.updateComplete;
    expect(tasks()).toHaveLength(0);

    el.remove();
  });

  it('shows retain card only when ctl reports a store', async () => {
    seed();
    const el = await mount();
    el.activity = 'debug';
    await el.updateComplete;
    navTo(el, 'Run');
    await el.updateComplete;
    expect(el.querySelector('h4')?.textContent ?? '').not.toContain('retain store');
    el.remove();
  });

  it('shows program bus health in the Run pane', async () => {
    seed();
    const el = await mount();
    const pou = el.project.fbd.pous[0]!;
    (pou.networks as unknown[]).push({
      id: 'n1',
      kind: 'fbd',
      label: '',
      comments: [],
      assocs: [],
      labels: [],
      jumps: [],
      returns: [],
      blocks: [
        {
          id: 1,
          kind: 'device',
          type_ref: 'EL2008',
          pos: { x: 0, y: 0 },
          params: {},
          exec_order: 0,
          negated: [],
          comment: '',
          endpoint: 'fast/el2008.c1',
          pins: [],
        },
        {
          id: 2,
          kind: 'device',
          type_ref: 'EL1004',
          pos: { x: 0, y: 0 },
          params: {},
          exec_order: 0,
          negated: [],
          comment: '',
          endpoint: 'el1004.c1',
          pins: [],
        },
        {
          id: 3,
          kind: 'device',
          type_ref: 'EL1859',
          pos: { x: 0, y: 0 },
          params: {},
          exec_order: 0,
          negated: [],
          comment: '',
          endpoint: 'slow/el1859.c1',
          pins: [],
        },
      ],
      wires: [],
    });
    (el as unknown as { prog: unknown }).prog = {
      name: 'POU1',
      state: 1,
      cycles: 0n,
      lastFaultCode: 0,
      forceCount: 0,
      tasks: [],
    };
    (el as unknown as { busData: unknown }).busData = {
      simdir: '/tmp/x',
      buses: [
        {
          name: 'default',
          running: true,
          pid: 42,
          wire: 'live',
          state: { cycles: 10, errors: 0, hz: 500 },
        },
        { name: 'fast', running: true, wire: 'dead' },
      ],
    };
    el.activity = 'debug';
    await el.updateComplete;
    navTo(el, 'Run');
    await el.updateComplete;

    const txt = el.querySelector('.tile-scroll')!.textContent!;
    expect(txt).toContain('buses:');
    expect(txt).toContain('default: running');
    expect(txt).toContain('fast: running');
    expect(txt).toContain('wire dead');
    expect(txt).toContain('slow: missing');
    el.remove();
  });
});

describe('parseDeployMap', () => {
  it('parses bridge-format channels, binds, safety and hash', async () => {
    const { parseDeployMap, deployMapOverlaps } = await import('./deploymap');
    const text = [
      '# deploy map',
      'image in=64 out=64',
      'in off=0 size=1 key=temp_in type=i16',
      'in off=4 size=2 pdo=el1004.c1 safe=last',
      'out off=0 size=1 key=heater safe=defined 42',
      'bind "%IX0.0" temp_in',
      'safety heater',
      'hash abcdef0123456789',
    ].join('\n');
    const m = parseDeployMap(text);
    expect(m.inSize).toBe(64);
    expect(m.outSize).toBe(64);
    expect(m.channels).toHaveLength(3);
    expect(m.channels[0]).toMatchObject({
      dir: 'in',
      off: 0,
      size: 1,
      key: 'temp_in',
      type: 'i16',
    });
    // pdo channel derives the runtime key suffix
    expect(m.channels[1]).toMatchObject({ key: 'el1004.c1.tx', pdo: 'el1004.c1', safe: 'last' });
    expect(m.channels[2]).toMatchObject({ dir: 'out', key: 'heater', safe: 'defined' });
    expect(m.bindings).toEqual([{ at: '%IX0.0', key: 'temp_in' }]);
    expect(m.safety).toEqual(['heater']);
    expect(m.hash).toBe('abcdef0123456789');
    expect(deployMapOverlaps(m.channels)).toHaveLength(0);
  });

  it('flags overlapping image ranges in the same direction only', async () => {
    const { parseDeployMap, deployMapOverlaps } = await import('./deploymap');
    const m = parseDeployMap(
      [
        'in off=0 size=4 key=a',
        'in off=2 size=4 key=b',
        'in off=8 size=1 key=c',
        'out off=0 size=4 key=a_out',
        'out off=2 size=4 key=b_out',
      ].join('\n'),
    );
    const bad = deployMapOverlaps(m.channels);
    // a/b overlap in, a_out/b_out overlap out; c is clean
    expect(bad).toHaveLength(4);
    expect(bad).not.toContain(2);
  });

  it('returns an empty map for missing section bytes', async () => {
    const { parseDeployMap } = await import('./deploymap');
    const m = parseDeployMap('');
    expect(m.channels).toHaveLength(0);
    expect(m.bindings).toHaveLength(0);
    expect(m.safety).toHaveLength(0);
  });
});

describe('projectIoBindings', () => {
  it('collects at bindings from globals, interfaces, vars and device pins', async () => {
    const { projectIoBindings } = await import('./deploymap');
    const { emptyProject } = await import('./model');
    const fbd = emptyProject('x');
    fbd.global_vars.push({ name: 'g_in', kind: 'var_global', type: 'BOOL', at: '%IX0.0' });
    fbd.pous.push({
      id: 'p1',
      name: 'main',
      kind: 'program',
      en_eno: 'off',
      interface: [{ name: 'pv', kind: 'var_input', type: 'LREAL', at: '%IW0' }],
      networks: [
        {
          id: 'n1',
          kind: 'fbd',
          label: '',
          comments: [],
          assocs: [],
          labels: [],
          jumps: [],
          returns: [],
          wires: [],
          blocks: [
            {
              id: 1,
              kind: 'variable',
              type_ref: '',
              pos: { x: 0, y: 0 },
              params: {},
              exec_order: 0,
              negated: [],
              comment: '',
              role: 'in',
              name: 'run',
              at: '%IX1.0',
            },
            {
              id: 2,
              kind: 'device',
              type_ref: 'EK1123',
              pos: { x: 0, y: 0 },
              params: {},
              exec_order: 0,
              negated: [],
              comment: '',
              pins: [{ name: 'CH1', kind: 'var_output', type: 'INT', at: '%QW2' }],
            },
          ],
        },
      ],
    });
    const binds = projectIoBindings(fbd);
    const names = binds.map((b) => b.name);
    expect(names).toContain('⚙ g_in');
    expect(names).toContain('main.pv');
    expect(names).toContain('main.run');
    expect(names).toContain('main.EK1123.CH1');
    expect(binds.find((b) => b.name === 'main.EK1123.CH1')?.at).toBe('%QW2');
  });
});

describe('plc-ide workbench (program activity)', () => {
  beforeEach(() => {
    localStorage.clear();
    document.body.innerHTML = '';
  });

  it('renders explorer + tabs + inspector instead of pane nav', async () => {
    seed();
    const el = await mount();
    el.activity = 'program';
    await el.updateComplete;
    expect(el.querySelector('.plc-workbench')).toBeTruthy();
    expect(el.querySelector('.plc-side')).toBeTruthy();
    expect(el.querySelector('.plc-nav-btn')).toBeFalsy();
    // no tabs until a document is opened
    expect(el.querySelectorAll('.plc-tab').length).toBe(0);

    // clicking a POU in the explorer opens its FBD tab
    el.querySelector<HTMLElement>('.plc-tree-pou')!.click();
    await el.updateComplete;
    const tabs = el.querySelectorAll('.plc-tab');
    expect(tabs.length).toBe(1);
    expect(tabs[0]!.textContent).toContain('main');
    expect(el.querySelector('.plc-edkind')).toBeTruthy();

    // switching editor kind to ST mounts the st editor
    [...el.querySelectorAll<HTMLButtonElement>('.plc-edkind .chip-btn')]
      .find((b) => b.textContent?.trim() === 'ST')!
      .click();
    await el.updateComplete;
    expect(el.querySelector('st-editor')).toBeTruthy();

    // globals row opens a second tab; closing leaves the first
    [...el.querySelectorAll<HTMLElement>('.plc-tree-pou')]
      .find((r) => r.textContent?.includes('globals'))!
      .click();
    await el.updateComplete;
    expect(el.querySelectorAll('.plc-tab').length).toBe(2);
    el.querySelector<HTMLElement>('.plc-tab-x')!.click();
    await el.updateComplete;
    expect(el.querySelectorAll('.plc-tab').length).toBe(1);
    el.remove();
  });
});

describe('plc-ide discovery card', () => {
  beforeEach(() => {
    localStorage.clear();
    document.body.innerHTML = '';
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false }) as Response),
    );
  });

  const showDiscovery = async (el: TetherPlcIde) => {
    el.activity = 'configure';
    await el.updateComplete;
    navTo(el, 'Discovery');
    await el.updateComplete;
    // refreshIfaces resolves a meta-op promise — let microtasks settle
    await new Promise((r) => setTimeout(r, 0));
    await el.updateComplete;
  };

  const stubCtl = (
    el: TetherPlcIde,
    meta: (op: string, fields: Record<string, unknown>) => Promise<unknown>,
  ) => {
    (el as unknown as { ctl: { meta: typeof meta } }).ctl = { meta };
  };

  const showDefaultDiscovery = async (el: TetherPlcIde) => {
    (el as unknown as { busData: unknown }).busData = {
      simdir: '/tmp/x',
      topology: '{"v":3,"slaves":[]}',
      buses: [],
    };
    await showDiscovery(el);
  };

  it('keeps Home Assistant out of Discovery and exposes a dedicated configure tab', async () => {
    seed();
    const el = await mount();
    await showDefaultDiscovery(el);

    const txt = el.querySelector<HTMLElement>('.tile-scroll')?.textContent ?? '';
    expect(txt).toContain('fieldbus terminals');
    expect(txt).toContain('Home Assistant instances and signal onboarding');
    expect(el.querySelector('.plc-ha-card.plc-ha')).toBeFalsy();
    expect(
      [...el.querySelectorAll<HTMLButtonElement>('.plc-nav-btn')].some(
        (b) => b.textContent?.trim() === 'Home Assistant',
      ),
    ).toBe(true);
    el.remove();
  });

  it('auto-picks raw NIC transport when iface_list yields a sole physical NIC', async () => {
    seed();
    const el = await mount();
    const meta = vi.fn(async (op: string, _fields: Record<string, unknown> = {}) => {
      if (op === 'iface_list')
        return {
          ifaces: [
            {
              name: 'enp6s0',
              kind: 'ethernet',
              state: 'up',
              mac: '9c:6b:00:11:22:33',
              mtu: '1500',
            },
            {
              name: 'lo',
              kind: 'loopback',
              state: 'unknown',
              mac: '00:00:00:00:00:00',
              mtu: '65536',
            },
            { name: 'veth0', kind: 'virtual', state: 'up', mac: 'aa:bb:cc:dd:ee:ff', mtu: '1500' },
          ],
          auto: 'enp6s0',
        };
      return { exit: 0, stderr: '', fleet: '' };
    });
    stubCtl(el, meta);
    await showDefaultDiscovery(el);

    /* the default (root) bus card is the first .plc-buscard — the
       "+ bus" form renders a second .plc-buslink row */
    const card = el.querySelector<HTMLElement>('.plc-buscard')!;

    // transport picker rendered, raw auto-selected
    const segs = [...card.querySelectorAll<HTMLButtonElement>('.plc-ops .chip-btn')].map((b) =>
      b.textContent?.trim(),
    );
    expect(segs).toContain('EtherCAT/UDP');
    expect(segs).toContain('raw NIC');
    const active = card.querySelector<HTMLButtonElement>('.plc-ops .chip-btn.active');
    expect(active?.textContent?.trim()).toBe('raw NIC');

    // NIC select shows the auto-picked physical NIC, peer field hidden
    const sel = card.querySelector<HTMLSelectElement>('select.fbd-in');
    expect(sel).toBeTruthy();
    expect(sel!.value).toBe('enp6s0');
    expect([...sel!.querySelectorAll('option')].some((o) => o.textContent?.includes('auto'))).toBe(
      true,
    );
    const inputs = [...card.querySelectorAll<HTMLInputElement>('input.fbd-in')].map(
      (i) => i.placeholder,
    );
    expect(inputs).not.toContain('peer');

    // scan sends iface only (no peer/port leakage)
    meta.mockClear();
    [...card.querySelectorAll<HTMLButtonElement>('.plc-ops .chip-btn')]
      .find((b) => b.textContent?.trim() === 'scan bus')!
      .click();
    await new Promise((r) => setTimeout(r, 0));
    const scan = meta.mock.calls.find(([op]) => op === 'bus_scan');
    expect(scan?.[1]).toEqual({ iface: 'enp6s0' });
    el.remove();
  });

  it('removes an unmanaged default bus and hides it once artifacts are gone', async () => {
    seed();
    const el = await mount();
    const meta = vi.fn(async (op: string, _fields: Record<string, unknown> = {}) => {
      if (op === 'iface_list') return { ifaces: [], auto: '' };
      if (op === 'bus_delete')
        return { deleted: 'default', existed: true, stopped: false, purged: true };
      return { exit: 0, stderr: '', fleet: '' };
    });
    stubCtl(el, meta);
    (el as unknown as { busData: unknown }).busData = {
      simdir: '/tmp/x',
      topology: '{"v":3,"slaves":[]}',
      buses: [],
    };
    await showDiscovery(el);

    const cards = () =>
      [...el.querySelectorAll<HTMLElement>('.plc-buscard')].filter(
        (c) => !c.classList.contains('plc-buscard-new'),
      );
    expect(cards()).toHaveLength(1);
    const remove = [...cards()[0]!.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'remove',
    )!;
    expect(remove).toBeTruthy();
    remove.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(meta.mock.calls.find(([op]) => op === 'bus_delete')?.[1]).toEqual({
      name: 'default',
    });

    (el as unknown as { busData: unknown }).busData = { simdir: '/tmp/x', buses: [] };
    el.requestUpdate();
    await el.updateComplete;
    expect(cards()).toHaveLength(0);

    const nameIn = el.querySelector<HTMLInputElement>(
      '.plc-buscard-new input[placeholder="bus name"]',
    )!;
    nameIn.value = 'default';
    nameIn.dispatchEvent(new Event('input'));
    await el.updateComplete;
    const add = [...el.querySelectorAll<HTMLButtonElement>('.plc-buscard-new button')].find(
      (b) => b.textContent?.trim() === 'add bus',
    )!;
    expect(add.disabled).toBe(false);
    add.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(meta.mock.calls.find(([op]) => op === 'bus_save')?.[1]).toMatchObject({
      name: 'default',
    });
    el.remove();
  });

  it('defaults to UDP with peer/port when no NIC can be auto-selected', async () => {
    seed();
    const el = await mount();
    const meta = vi.fn(async (op: string, _fields: Record<string, unknown> = {}) => {
      if (op === 'iface_list')
        return {
          ifaces: [
            { name: 'eth0', kind: 'ethernet', state: 'up', mac: 'aa:00:00:00:00:01', mtu: '1500' },
            {
              name: 'eth1',
              kind: 'ethernet',
              state: 'down',
              mac: 'aa:00:00:00:00:02',
              mtu: '1500',
            },
          ],
          auto: '',
        };
      return { exit: 0, stderr: '', fleet: '' };
    });
    stubCtl(el, meta);
    await showDefaultDiscovery(el);

    const card = el.querySelector<HTMLElement>('.plc-buscard')!;
    const active = card.querySelector<HTMLButtonElement>('.plc-ops .chip-btn.active');
    expect(active?.textContent?.trim()).toBe('EtherCAT/UDP');
    const peer = card.querySelector<HTMLInputElement>('input[list="plc-bus-peers"]');
    expect(peer).toBeTruthy();
    expect(peer!.value).toBe('127.0.0.1');
    expect(card.querySelector('datalist#plc-bus-peers')).toBeTruthy();

    meta.mockClear();
    [...card.querySelectorAll<HTMLButtonElement>('.plc-ops .chip-btn')]
      .find((b) => b.textContent?.trim() === 'scan bus')!
      .click();
    await new Promise((r) => setTimeout(r, 0));
    const scan = meta.mock.calls.find(([op]) => op === 'bus_scan');
    expect(scan?.[1]).toEqual({ peer: '127.0.0.1', port: 34980 });
    el.remove();
  });

  it('switches contextual fields when the transport changes', async () => {
    seed();
    const el = await mount();
    stubCtl(el, async (op) =>
      op === 'iface_list'
        ? {
            ifaces: [{ name: 'eth0', kind: 'ethernet', state: 'up', mac: 'aa', mtu: '1500' }],
            auto: 'eth0',
          }
        : { exit: 0, stderr: '', fleet: '' },
    );
    await showDefaultDiscovery(el);

    const card = el.querySelector<HTMLElement>('.plc-buscard')!;
    // raw → select; switch to udp → peer input appears, select gone
    expect(card.querySelector('select.fbd-in')).toBeTruthy();
    [...card.querySelectorAll<HTMLButtonElement>('.plc-ops .chip-btn')]
      .find((b) => b.textContent?.trim() === 'EtherCAT/UDP')!
      .click();
    await el.updateComplete;
    expect(card.querySelector('select.fbd-in')).toBeFalsy();
    expect(card.querySelector('input[list="plc-bus-peers"]')).toBeTruthy();

    // back to raw → select again; 'other…' yields the manual fallback
    [...card.querySelectorAll<HTMLButtonElement>('.plc-ops .chip-btn')]
      .find((b) => b.textContent?.trim() === 'raw NIC')!
      .click();
    await el.updateComplete;
    const sel = card.querySelector<HTMLSelectElement>('select.fbd-in')!;
    sel.value = '__custom';
    sel.dispatchEvent(new Event('change'));
    await el.updateComplete;
    const manual = card.querySelector<HTMLInputElement>('input.fbd-in[placeholder="iface"]');
    expect(manual).toBeTruthy();
    el.remove();
  });

  it('warns about missing CAP_NET_RAW in raw mode when the backend says so', async () => {
    seed();
    const el = await mount();
    stubCtl(el, async (op) =>
      op === 'iface_list'
        ? {
            ifaces: [{ name: 'eth0', kind: 'ethernet', state: 'up', mac: 'aa', mtu: '1500' }],
            auto: 'eth0',
            raw_capable: false,
          }
        : { exit: 0, stderr: '', fleet: '' },
    );
    await showDefaultDiscovery(el);

    const warn = el.querySelector('.plc-ops .plc-warn');
    expect(warn).toBeTruthy();
    expect(warn!.textContent).toContain('CAP_NET_RAW');
    expect(warn!.getAttribute('title')).toContain('setcap');
    el.remove();
  });

  it('shows no CAP_NET_RAW warning when the backend does not report it', async () => {
    seed();
    const el = await mount();
    stubCtl(el, async (op) =>
      op === 'iface_list'
        ? {
            ifaces: [{ name: 'eth0', kind: 'ethernet', state: 'up', mac: 'aa', mtu: '1500' }],
            auto: 'eth0',
            raw_capable: true,
          }
        : { exit: 0, stderr: '', fleet: '' },
    );
    await showDefaultDiscovery(el);
    expect(el.querySelector('.plc-ops .plc-warn')).toBeFalsy();
    el.remove();
  });

  it('blocks a raw scan until an interface is chosen', async () => {
    seed();
    const el = await mount();
    const meta = vi.fn(async (_op: string, _fields: Record<string, unknown> = {}) => ({
      exit: 0,
      stderr: '',
      fleet: '',
    }));
    stubCtl(el, meta);
    // force raw mode with no iface_list data and no iface picked —
    // drafts replaced the old busLink field
    (
      el as unknown as { busMgmtCtl: { busDraft(n: string): { link: string } } }
    ).busMgmtCtl.busDraft('').link = 'raw';
    await showDefaultDiscovery(el);

    const card = el.querySelector<HTMLElement>('.plc-buscard')!;
    [...card.querySelectorAll<HTMLButtonElement>('.plc-ops .chip-btn')]
      .find((b) => b.textContent?.trim() === 'scan bus')!
      .click();
    await el.updateComplete;
    expect(meta.mock.calls.some(([op]) => op === 'bus_scan')).toBe(false);
    expect(el.textContent).toContain('pick an interface first');
    el.remove();
  });

  it('adds a named bus via the + bus form and scans into its namespace', async () => {
    seed();
    const el = await mount();
    const meta = vi.fn(async (op: string, _fields: Record<string, unknown> = {}) => {
      if (op === 'iface_list') return { ifaces: [], auto: '' };
      if (op === 'bus_save') return { saved: 'cell1' };
      return { exit: 0, stderr: '', fleet: '' };
    });
    stubCtl(el, meta);
    await showDiscovery(el);

    // name + save → bus_save with the UDP link defaults
    const nameIn = el.querySelector<HTMLInputElement>(
      '.plc-buscard-new input[placeholder="bus name"]',
    )!;
    nameIn.value = 'cell1';
    nameIn.dispatchEvent(new Event('input'));
    await el.updateComplete;
    [...el.querySelectorAll<HTMLButtonElement>('.plc-buscard-new .chip-btn')]
      .find((b) => b.textContent?.trim() === 'add bus')!
      .click();
    await new Promise((r) => setTimeout(r, 0));
    const save = meta.mock.calls.find(([op]) => op === 'bus_save');
    expect(save?.[1]).toMatchObject({
      name: 'cell1',
      kind: 'udp',
      peer: '127.0.0.1',
      port: 34980,
      hz: 500,
    });
    el.remove();
  });

  it('renders named bus cards with lifecycle ops and bus-qualified scans', async () => {
    seed();
    const el = await mount();
    const meta = vi.fn(async (op: string, _fields: Record<string, unknown> = {}) => {
      if (op === 'iface_list') return { ifaces: [], auto: '' };
      return { ok: true };
    });
    stubCtl(el, meta);
    // GET /bus payload with one configured named bus
    (el as unknown as { ctl: { url: string } }).ctl.url = 'http://bus.test';
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          ({
            ok: true,
            json: async () => ({
              simdir: '/s',
              buses: [
                {
                  name: 'cell1',
                  configured: true,
                  kind: 'udp',
                  peer: '10.0.0.2',
                  port: 34980,
                  hz: 250,
                  running: true,
                  pid: 4242,
                },
              ],
            }),
          }) as Response,
      ),
    );
    await showDiscovery(el);
    await new Promise((r) => setTimeout(r, 0));
    await el.updateComplete;

    const cards = [...el.querySelectorAll<HTMLElement>('.plc-buscard')];
    const card = cards.find((c) => c.textContent?.includes('cell1'))!;
    expect(card).toBeTruthy();
    expect(card.textContent).toContain('running');
    expect(card.textContent).toContain('cell1/<endpoint>');

    // start is disabled while running; stop/delete fire their ops
    const stopBtn = [...card.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('stop'),
    )!;
    expect(stopBtn.disabled).toBe(false);
    stopBtn.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(
      meta.mock.calls.some(
        ([op, f]) => op === 'bus_stop' && (f as { name?: string }).name === 'cell1',
      ),
    ).toBe(true);

    // scan on the named bus carries the bus param + saved link
    meta.mockClear();
    [...card.querySelectorAll<HTMLButtonElement>('.plc-ops .chip-btn')]
      .find((b) => b.textContent?.trim() === 'scan bus')!
      .click();
    await new Promise((r) => setTimeout(r, 0));
    const scan = meta.mock.calls.find(([op]) => op === 'bus_scan');
    expect(scan?.[1]).toMatchObject({ bus: 'cell1', peer: '10.0.0.2', port: 34980 });
    el.remove();
  });

  it('qualifies device-block endpoints with the bus name', async () => {
    seed();
    const el = await mount();
    const { devicesInsertCtl } = el as unknown as {
      devicesInsertCtl: {
        addBusDevice: (s: unknown, wire: boolean, pou: unknown, prefix: string) => boolean;
      };
    };
    const slave = { i: 0, part: 'EL1004', key: 'el1004.c1', di: 4, tx: 1 };
    expect(devicesInsertCtl.addBusDevice(slave, false, undefined, 'cell1')).toBe(true);
    const pou = (
      el as unknown as {
        project: {
          fbd: { pous: { networks: { blocks: { kind: string; endpoint?: string }[] }[] }[] };
        };
      }
    ).project.fbd.pous[0]!;
    const blk = pou.networks.flatMap((n) => n.blocks).find((b) => b.kind === 'device')!;
    expect(blk.endpoint).toBe('cell1/el1004.c1');
    el.remove();
  });
  it('shows the pump failure inline when a bus pump exits', async () => {
    seed();
    const el = await mount();
    stubCtl(
      el,
      vi.fn(async (op: string) => (op === 'iface_list' ? { ifaces: [], auto: '' } : { ok: true })),
    );
    (el as unknown as { ctl: { url: string } }).ctl.url = 'http://bus.test';
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          ({
            ok: true,
            json: async () => ({
              simdir: '/s',
              buses: [
                {
                  name: 'cell1',
                  configured: true,
                  kind: 'raw',
                  iface: 'eth9',
                  hz: 500,
                  running: false,
                  exit: 1,
                  logtail:
                    "tplc-ec-pump: error: bind AF_PACKET on 'eth9' failed: no such interface",
                },
              ],
            }),
          }) as Response,
      ),
    );
    await showDiscovery(el);
    await new Promise((r) => setTimeout(r, 0));
    await el.updateComplete;

    const cards = [...el.querySelectorAll<HTMLElement>('.plc-buscard')];
    const card = cards.find((c) => c.textContent?.includes('cell1'))!;
    expect(card).toBeTruthy();
    /* exited chip carries the failure as its tooltip */
    const chip = card.querySelector<HTMLElement>('.plc-busstat-exit')!;
    expect(chip).toBeTruthy();
    expect(chip.getAttribute('title')).toContain('no such interface');
    /* and the failure text is visible in the card itself — no digging
       through pump.log files */
    expect(card.textContent).toContain("bind AF_PACKET on 'eth9' failed");
    el.remove();
  });
});

describe('plc-ide devices panel (fbd workbench)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    document.body.innerHTML = '';
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false }) as Response),
    );
  });

  const seedWithNet = (): PlcProject => {
    const fbd = emptyProject('demo');
    fbd.pous.push({
      id: 'p1',
      name: 'main',
      kind: 'program',
      en_eno: 'off',
      interface: [],
      networks: [
        {
          id: 'n1',
          kind: 'fbd',
          label: '',
          comments: [],
          assocs: [],
          labels: [],
          jumps: [],
          returns: [],
          blocks: [],
          wires: [],
        },
      ],
    });
    const p: PlcProject = { fbd, stSources: {} };
    localStorage.setItem(KEY, JSON.stringify(p));
    return p;
  };

  const topo = JSON.stringify({
    v: 2,
    slaves: [
      {
        i: 0,
        part: 'EK1100',
        key: 'ek1100.c1',
        coupler: true,
        coupler_idx: 1,
        name: 'EK1100 coupler',
        vendor: 2,
        supported: true,
      },
      {
        i: 1,
        part: 'EL2008',
        key: 'el2008.c1',
        coupler_idx: 1,
        name: '8-ch DO',
        do: 8,
        rx: 1,
        vendor: 2,
        supported: true,
      },
    ],
  });

  const openDevices = async () => {
    const el = await mount();
    el.activity = 'program';
    await el.updateComplete;
    // devices lives behind the rail entry, not the project tree
    el.navigate('program', 'devices');
    await el.updateComplete;
    return el;
  };

  const blocks = () =>
    JSON.parse(localStorage.getItem(KEY)!).fbd.pous.find((p: { name: string }) => p.name === 'main')
      .networks[0].blocks;

  it('renders the doc even with no bus (offline catalog always usable)', async () => {
    seedWithNet();
    const el = await openDevices();
    const dev = el.querySelector<HTMLElement>('.plc-dev-doc');
    expect(dev).toBeTruthy();
    expect(dev!.textContent).toContain('Devices');
    expect(dev!.textContent).toContain('terminal catalog');
    // target selector lists the project POUs
    expect(dev!.querySelector('select option')?.textContent).toBe('main');
    el.remove();
  });

  it('shows live bus + entity sections and adds blocks into the target POU', async () => {
    seedWithNet();
    const el = await openDevices();
    (el as unknown as { busData: unknown }).busData = { simdir: '/tmp/x', topology: topo };
    (el as unknown as { catGroups: unknown }).catGroups = [
      {
        name: 'homeassistant · ha_entity',
        items: [
          {
            kind: 'fb',
            type: 'FB_HaEntity',
            label: 'FB_HaEntity',
            hint: 'ha entity',
            lib: 'homeassistant',
            srcFile: 'ha_entity.st',
          },
        ],
      },
    ];
    el.requestUpdate();
    await el.updateComplete;

    const dev = () => el.querySelector<HTMLElement>('.plc-dev-doc')!;
    expect(dev().textContent).toContain('EtherCAT bus');
    expect(dev().textContent).toContain('EL2008');
    expect(dev().textContent).toContain('entities');
    expect(dev().textContent).toContain('FB_HaEntity');

    // + device on the bus row → device block with the live endpoint
    const row = [...el.querySelectorAll<HTMLElement>('.plc-busterm')].find((r) =>
      r.textContent?.includes('EL2008'),
    )!;
    [...row.querySelectorAll<HTMLButtonElement>('.chip-btn')]
      .find((b) => b.textContent?.trim() === '+ device')!
      .click();
    await el.updateComplete;
    expect(blocks()).toHaveLength(1);
    expect(blocks()[0].kind).toBe('device');
    expect(blocks()[0].endpoint).toBe('el2008.c1');
    expect(blocks()[0].pins).toHaveLength(8);

    // entity button → catalog FB block in the same network
    [...el.querySelectorAll<HTMLButtonElement>('.plc-dev-items .chip-btn')]
      .find((b) => b.textContent?.includes('FB_HaEntity'))!
      .click();
    await el.updateComplete;
    expect(
      blocks().some(
        (b: { kind: string; type_ref: string }) => b.kind === 'fb' && b.type_ref === 'FB_HaEntity',
      ),
    ).toBe(true);

    el.remove();
  });

  it('passes scan-ordered discovered devices into the FBD canvas, prefixed per bus', async () => {
    seedWithNet();
    const el = await mount();
    (el as unknown as { busData: unknown }).busData = {
      simdir: '/tmp/x',
      topology: topo,
      buses: [{ name: 'fast', topology: topo }],
    };
    el.activity = 'program';
    el.requestUpdate();
    await el.updateComplete;

    el.querySelector<HTMLElement>('.plc-tree-pou')!.click();
    await el.updateComplete;
    const cv = el.querySelector('fbd-canvas') as unknown as {
      discoveredDevices?: { endpoint: string; type_ref: string }[];
    };
    expect(cv).toBeTruthy();
    expect(cv.discoveredDevices?.map((d) => `${d.type_ref}:${d.endpoint}`)).toEqual([
      'EL2008:el2008.c1',
      'EL2008:fast/el2008.c1',
    ]);
    el.remove();
  });

  it('adds an offline catalog terminal wired (vars + wires) via ⚡', async () => {
    seedWithNet();
    const el = await openDevices();
    const zap = [...el.querySelectorAll<HTMLButtonElement>('.plc-dev-zap')].find((b) =>
      b.title?.includes('EL2008'),
    )!;
    zap.click();
    await el.updateComplete;

    const p = JSON.parse(localStorage.getItem(KEY)!).fbd.pous.find(
      (x: { name: string }) => x.name === 'main',
    );
    const net = p.networks[0];
    expect(net.blocks.some((b: { kind: string }) => b.kind === 'device')).toBe(true);
    const vars = net.blocks.filter((b: { kind: string }) => b.kind === 'variable');
    expect(vars).toHaveLength(8);
    expect(net.wires.length).toBeGreaterThan(0);
    expect(p.interface.length).toBe(8);
    const ids = [...net.blocks, ...net.wires].map((x: { id: number }) => x.id);
    expect(new Set(ids).size).toBe(ids.length);
    const ys = vars
      .map((b: { pos: { y: number } }) => b.pos.y)
      .sort((a: number, b: number) => a - b);
    for (let i = 1; i < ys.length; i++) expect(ys[i]! - ys[i - 1]!).toBeGreaterThanOrEqual(4);
    for (const w of net.wires) {
      const src = net.blocks.find((b: { id: number }) => b.id === w.src.block);
      const dst = net.blocks.find((b: { id: number }) => b.id === w.dsts[0]!.block);
      expect(src.kind).toBe('variable');
      expect(dst.kind).toBe('device');
    }
    el.remove();
  });

  it('refuses a second autoconnect of an already-claimed bus endpoint', async () => {
    seedWithNet();
    const el = await openDevices();
    (el as unknown as { busData: unknown }).busData = { simdir: '/tmp/x', topology: topo };
    el.requestUpdate();
    await el.updateComplete;

    const row = [...el.querySelectorAll<HTMLElement>('.plc-busterm')].find((r) =>
      r.textContent?.includes('EL2008'),
    )!;
    const wire = [...row.querySelectorAll<HTMLButtonElement>('.chip-btn')].find((b) =>
      b.textContent?.includes('wire'),
    )!;
    /* two clicks before the panel re-renders — the guard must catch the
       second one even though the first block is not visible yet */
    wire.click();
    wire.click();
    await el.updateComplete;

    const p = JSON.parse(localStorage.getItem(KEY)!).fbd.pous.find(
      (x: { name: string }) => x.name === 'main',
    );
    const net = p.networks[0];
    expect(net.blocks.filter((b: { kind: string }) => b.kind === 'device')).toHaveLength(1);
    expect(p.interface).toHaveLength(8);
    expect(p.interface.some((v: { name: string }) => /_\d+$/.test(v.name))).toBe(false);
    el.remove();
  });

  it('recognizes an unqualified catalog endpoint as the named-bus terminal', async () => {
    const seeded = seedWithNet();
    seeded.fbd.pous[0]!.networks[0]!.blocks.push({
      id: 1,
      kind: 'device',
      type_ref: 'EL2008',
      pos: { x: 20, y: 2 },
      params: {},
      exec_order: 0,
      negated: [],
      comment: '',
      endpoint: 'el2008.c1',
      pins: Array.from({ length: 8 }, (_, i) => ({
        name: `DO${i}`,
        kind: 'var_input',
        type: 'BOOL',
        at: `%QX0.${i}`,
      })),
    } as never);
    localStorage.setItem(KEY, JSON.stringify(seeded));

    const el = await openDevices();
    (el as unknown as { busData: unknown }).busData = {
      simdir: '/tmp/x',
      topology: null,
      buses: [{ name: 'fast', topology: topo }],
    };
    el.requestUpdate();
    await el.updateComplete;

    const row = [...el.querySelectorAll<HTMLElement>('.plc-busterm')].find((r) =>
      r.textContent?.includes('EL2008'),
    )!;
    expect(row.textContent).toContain('mapped ✓');
    const labels = [...row.querySelectorAll<HTMLButtonElement>('.chip-btn')].map((b) =>
      b.textContent?.trim(),
    );
    expect(labels).not.toContain('+ device');
    expect(labels.some((t) => t?.includes('wire'))).toBe(false);
    el.remove();
  });

  it('uses the live bus endpoint when the catalog adds a terminal', async () => {
    seedWithNet();
    const el = await openDevices();
    (el as unknown as { busData: unknown }).busData = {
      simdir: '/tmp/x',
      topology: null,
      buses: [{ name: 'fast', topology: topo }],
    };
    el.requestUpdate();
    await el.updateComplete;

    const add = [...el.querySelectorAll<HTMLButtonElement>('.plc-dev-term .chip-btn')].find(
      (b) => b.textContent?.trim() === '+ EL2008',
    )!;
    add.click();
    await el.updateComplete;

    const net = JSON.parse(localStorage.getItem(KEY)!).fbd.pous.find(
      (x: { name: string }) => x.name === 'main',
    ).networks[0];
    const dev = net.blocks.find((b: { kind: string }) => b.kind === 'device');
    expect(dev.endpoint).toBe('fast/el2008.c1');
    expect(dev.pins).toHaveLength(8);
    el.remove();
  });
});

describe('plc-ide Home Assistant panel', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    document.body.innerHTML = '';
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false }) as Response),
    );
  });

  const sensor = (id: string, domain = 'sensor'): HaEntity => ({
    entity_id: `${domain}.${id}`,
    domain,
    object_id: id,
    name: id.replace(/_/g, ' '),
    state: '1',
    unit: domain === 'sensor' ? '°C' : undefined,
    device_class: domain === 'sensor' ? 'temperature' : undefined,
    kind: domain === 'sensor' ? 0 : 2,
    direction: domain === 'sensor' ? 'plc_to_ha' : 'both',
    supported: true,
    writable: domain !== 'sensor',
    import_topic: `homeassistant/${domain}/${id}/state`,
    suggested_var: id.replace(/(^|_)(\w)/g, (_m, _p, c: string) => c.toUpperCase()),
  });

  const seedHa = (): PlcProject => {
    const fbd = emptyProject('demo');
    fbd.pous.push({
      id: 'p1',
      name: 'main',
      kind: 'program',
      en_eno: 'off',
      interface: [
        { name: 'PV', kind: 'var', type: 'LREAL' },
        { name: 'Pump', kind: 'var', type: 'BOOL' },
      ],
      networks: [
        {
          id: 'n1',
          kind: 'fbd',
          label: '',
          comments: [],
          assocs: [],
          labels: [],
          jumps: [],
          returns: [],
          blocks: [],
          wires: [],
        },
      ],
    });
    const p: PlcProject = { fbd, stSources: {} };
    localStorage.setItem(KEY, JSON.stringify(p));
    // the HA section is gated behind the discovery-bus add row
    localStorage.setItem('plc.ha.bus', '1');
    return p;
  };

  const openDevices = async () => {
    const el = await mount();
    el.activity = 'program';
    await el.updateComplete;
    el.navigate('program', 'devices');
    await el.updateComplete;
    return el;
  };

  const openHaTab = async () => {
    const el = await mount();
    el.activity = 'configure';
    await el.updateComplete;
    navTo(el, 'Home Assistant');
    await el.updateComplete;
    return el;
  };

  const pou = () =>
    JSON.parse(localStorage.getItem(KEY)!).fbd.pous.find(
      (p: { name: string }) => p.name === 'main',
    );

  it('renders discovery + PLC signal onboarding', async () => {
    seedHa();
    const el = await openDevices();
    const doc = el.querySelector<HTMLElement>('.plc-dev-doc')!;
    expect(doc.textContent).toContain('Home Assistant');
    expect(doc.textContent).toContain('PLC signals');
    expect(doc.textContent).toContain('PV');
    expect(doc.textContent).toContain('Pump');
    el.remove();
  });

  it('edits the MQTT broker as a URL including HTTPS websocket endpoints', async () => {
    seedHa();
    const el = await openDevices();
    const input = el.querySelector<HTMLInputElement>('.plc-ha-url input')!;
    expect(input.value).toBe('mqtt://homeassistant.local:1883');
    input.value = 'https://u%40ha:p%40ss@ha.example:4443/mqtt';
    input.dispatchEvent(new Event('change'));
    await el.updateComplete;

    const broker = (
      el as unknown as {
        haBroker: {
          host: string;
          port: number;
          transport: number;
          useTls: boolean;
          user: string;
          pass: string;
        };
      }
    ).haBroker;
    expect(broker).toMatchObject({
      host: 'ha.example/mqtt',
      port: 4443,
      transport: 4,
      useTls: true,
      user: 'u@ha',
      pass: 'p@ss',
    });
    expect(el.querySelector('.plc-ha-broker summary')?.textContent?.replace(/\s+/g, ' ')).toContain(
      'tplc @ https://ha.example:4443/mqtt',
    );
    expect(localStorage.getItem('plc.ha.broker')).toContain('ha.example/mqtt');
    el.remove();
  });

  it('imports one entity as an FB_HaEntity (kind 7) with a wired variable', async () => {
    seedHa();
    const el = await openDevices();
    (el as unknown as { haEntities: HaEntity[] }).haEntities = [sensor('outdoor_temp')];
    el.requestUpdate();
    await el.updateComplete;

    [...el.querySelectorAll<HTMLButtonElement>('.plc-ha-table .chip-btn')]
      .find((b) => b.textContent?.includes('+ import'))!
      .click();
    await el.updateComplete;

    const p = pou();
    const ha = p.networks[0].blocks.find((b: { type_ref: string }) => b.type_ref === 'FB_HaEntity');
    expect(ha).toBeTruthy();
    expect(ha.params.Kind).toBe('7');
    expect(ha.params.Topic).toContain("'homeassistant/sensor/outdoor_temp/state'");
    /* bare insertion: JUST the block — no pre-connected variable, no
       wires, no interface variable — presenting exactly its state
       output pin for the user to wire */
    expect(p.networks[0].blocks.some((b: { kind: string }) => b.kind === 'variable')).toBe(false);
    expect(p.networks[0].wires).toHaveLength(0);
    expect(p.interface.some((v: { name: string }) => v.name === 'OutdoorTemp')).toBe(false);
    expect(ha.pins_show).toEqual(['OutValue']);
    el.remove();
  });

  it('imports several entities as one FB_HaBridge group', async () => {
    seedHa();
    const el = await openDevices();
    (el as unknown as { haEntities: HaEntity[] }).haEntities = [
      sensor('outdoor_temp'),
      sensor('indoor_temp'),
    ];
    (el as unknown as { haSel: Set<string> }).haSel = new Set([
      'sensor.outdoor_temp',
      'sensor.indoor_temp',
    ]);
    el.requestUpdate();
    await el.updateComplete;

    [...el.querySelectorAll<HTMLButtonElement>('.plc-ha-filter .chip-btn')]
      .find((b) => b.textContent?.includes('import selected'))!
      .click();
    await el.updateComplete;

    const p = pou();
    const st = p.networks[0].blocks.find((b: { kind: string }) => b.kind === 'st');
    expect(st).toBeTruthy();
    expect(st.params.CODE).toContain('br1.CHAN[1].Kind := 7;');
    expect(st.params.CODE).toContain('br1.CHAN[2].Kind := 7;');
    expect(
      st.pins.some(
        (pin: { name: string; type: string }) => pin.name === 'br1' && pin.type === 'FB_HaBridge',
      ),
    ).toBe(true);
    /* bare insertion: the group block alone — no pre-connected
       variable blocks, no wires */
    expect(
      p.networks[0].blocks.filter((b: { kind: string }) => b.kind === 'variable'),
    ).toHaveLength(0);
    expect(p.networks[0].wires).toHaveLength(0);
    el.remove();
  });

  it('infers the HA kind from the variable type in auto mode', async () => {
    seedHa();
    const el = await openDevices();
    (el as unknown as { haSignalKind: number }).haSignalKind = -1;
    el.requestUpdate();
    await el.updateComplete;

    const row = [...el.querySelectorAll<HTMLElement>('.plc-ha-table tr')].find((r) =>
      r.textContent?.includes('Pump'),
    )!;
    [...row.querySelectorAll<HTMLButtonElement>('.chip-btn')]
      .find((b) => b.textContent?.includes('+ expose'))!
      .click();
    await el.updateComplete;

    const ha = pou().networks[0].blocks.find(
      (b: { type_ref: string }) => b.type_ref === 'FB_HaEntity',
    );
    expect(ha).toBeTruthy();
    expect(ha.params.Kind).toBe('1');
    el.remove();
  });

  it('creates a new signal variable and exposes it', async () => {
    seedHa();
    const el = await openDevices();
    (el as unknown as { haNewName: string }).haNewName = 'NewTemp';
    (el as unknown as { haNewType: string }).haNewType = 'LREAL';
    (el as unknown as { haSignalKind: number }).haSignalKind = 0;
    el.requestUpdate();
    await el.updateComplete;

    [...el.querySelectorAll<HTMLButtonElement>('.plc-ha-filter .chip-btn')]
      .find((b) => b.textContent?.includes('create'))!
      .click();
    await el.updateComplete;

    const p = pou();
    expect(p.interface.some((v: { name: string }) => v.name === 'NewTemp')).toBe(true);
    const ha = p.networks[0].blocks.find((b: { type_ref: string }) => b.type_ref === 'FB_HaEntity');
    expect(ha).toBeTruthy();
    expect(ha.params.ObjId).toBe("'new_temp'");
    el.remove();
  });

  it('exposes a project variable as a new HA entity', async () => {
    seedHa();
    const el = await openDevices();
    (el as unknown as { haSignalKind: number }).haSignalKind = 0;
    el.requestUpdate();
    await el.updateComplete;

    const row = [...el.querySelectorAll<HTMLElement>('.plc-ha-table tr')].find((r) =>
      r.textContent?.includes('PV'),
    )!;
    [...row.querySelectorAll<HTMLButtonElement>('.chip-btn')]
      .find((b) => b.textContent?.includes('+ expose'))!
      .click();
    await el.updateComplete;

    const p = pou();
    const ha = p.networks[0].blocks.find((b: { type_ref: string }) => b.type_ref === 'FB_HaEntity');
    expect(ha).toBeTruthy();
    expect(ha.params.Kind).toBe('0');
    expect(ha.params.ObjId).toBe("'pv'");
    const vb = p.networks[0].blocks.find(
      (b: { kind: string; name: string; role: string }) =>
        b.kind === 'variable' && b.name === 'PV' && b.role === 'in',
    );
    expect(vb).toBeTruthy();
    el.remove();
  });

  it('renders named instance tabs and input/output/connection subtabs', async () => {
    seedHa();
    const el = await openHaTab();
    expect(el.querySelector('.plc-ha-insttabs')?.textContent).toContain('Home Assistant');
    const subtabs = [...el.querySelectorAll<HTMLButtonElement>('.plc-ha-subtab')].map((b) =>
      b.textContent?.trim(),
    );
    expect(subtabs).toEqual(['connection', 'inputs', 'outputs']);
    expect(el.textContent).toContain('new input from Home Assistant');
    expect(el.textContent).toContain('existing inputs from Home Assistant');
    el.remove();
  });

  it('keeps connection visible when REST scan or MQTT probe fails', async () => {
    seedHa();
    const el = await openHaTab();
    const meta = vi.fn(async (op: string) => {
      if (op === 'ha_discover') throw new Error('REST unreachable');
      if (op === 'mqtt_probe')
        return {
          connected: false,
          detail: 'wss upgrade refused',
          transport: 'wss',
          tls: true,
          mqttVersion: 5,
          elapsedMs: 3,
        };
      return {};
    });
    (el as unknown as { ctl: { meta: typeof meta } }).ctl = { meta };

    await (el as unknown as { haCtl: { haScan(): Promise<void> } }).haCtl.haScan();
    await el.updateComplete;
    expect((el as unknown as { haSubtab: string }).haSubtab).toBe('connection');
    expect(el.querySelector('.plc-ha-connwarn')?.textContent).toContain('API scan failed');

    [...el.querySelectorAll<HTMLButtonElement>('.plc-ha-subtab')]
      .find((b) => b.textContent?.trim() === 'inputs')!
      .click();
    await el.updateComplete;
    await (el as unknown as { haCtl: { runHaProbe(): Promise<void> } }).haCtl.runHaProbe();
    await el.updateComplete;
    expect((el as unknown as { haSubtab: string }).haSubtab).toBe('connection');
    expect(el.querySelector('.plc-ha-connwarn')?.textContent).toContain('WSS probe failed');
    expect(el.querySelector('.plc-ha-connwarn')?.textContent).toContain('wss upgrade refused');
    el.remove();
  });

  it('creates a switch input without FBD, then inserts it on demand', async () => {
    seedHa();
    const el = await openHaTab();
    (el as unknown as { haInputName: string }).haInputName = 'Kitchen switch';
    (el as unknown as { haInputKind: number }).haInputKind = 2;
    (el as unknown as { haInputAddFbd: boolean }).haInputAddFbd = false;
    el.requestUpdate();
    await el.updateComplete;

    [...el.querySelectorAll<HTMLButtonElement>('.plc-ha-pane .chip-btn')]
      .find((b) => b.textContent?.includes('+ create input'))!
      .click();
    await el.updateComplete;

    let saved = JSON.parse(localStorage.getItem(KEY)!);
    expect(saved.haSignals).toHaveLength(1);
    expect(saved.haSignals[0]).toMatchObject({
      instance: 'default',
      role: 'input',
      binding: { kind: 2, var: 'KitchenSwitch', objId: 'kitchen_switch', ty: 'BOOL' },
    });
    expect(loadProject().haSignals).toHaveLength(1);
    expect(
      pou().networks[0].blocks.some((b: { type_ref: string }) => b.type_ref === 'FB_HaEntity'),
    ).toBe(false);

    [...el.querySelectorAll<HTMLButtonElement>('.plc-ha-table .chip-btn')]
      .find((b) => b.textContent?.trim() === '+ FBD')!
      .click();
    await el.updateComplete;
    saved = JSON.parse(localStorage.getItem(KEY)!);
    const ha = pou().networks[0].blocks.find(
      (b: { type_ref: string }) => b.type_ref === 'FB_HaEntity',
    );
    expect(ha).toBeTruthy();
    expect(ha.params.Kind).toBe('2');
    expect(ha.params.ObjId).toBe("'kitchen_switch'");
    /* bare insertion: JUST the block — no pre-connected variables, no
       wires, no interface variable. A read-only input presents exactly
       its state output pin, so the block on canvas is output-only. */
    expect(
      saved.fbd.pous[0].interface.some((v: { name: string }) => v.name === 'KitchenSwitch'),
    ).toBe(false);
    expect(pou().networks[0].wires).toHaveLength(0);
    expect(ha.pins_show).toEqual(['OutBVal']);
    expect(saved.haSignals[0].binding.direction).toBe('ha_to_plc');
    el.remove();
  });

  it('wires the control side too when the bidirectional opt-in is checked', async () => {
    seedHa();
    const el = await openHaTab();
    Object.assign(el as unknown as Record<string, unknown>, {
      haInputName: 'Den light',
      haInputKind: 2,
      haInputAddFbd: true,
      haInputBidir: true,
    });
    el.requestUpdate();
    await el.updateComplete;

    [...el.querySelectorAll<HTMLButtonElement>('.plc-ha-pane .chip-btn')]
      .find((b) => b.textContent?.includes('+ create input'))!
      .click();
    await el.updateComplete;

    const saved = JSON.parse(localStorage.getItem(KEY)!);
    expect(saved.haSignals[0].binding.direction).toBe('both');
    /* still bare — but a bidirectional signal presents BOTH primary
       pins: the control input and the state output */
    const ha = pou().networks[0].blocks.find(
      (b: { type_ref: string }) => b.type_ref === 'FB_HaEntity',
    );
    expect(pou().networks[0].wires).toHaveLength(0);
    expect(ha.pins_show).toEqual(['BVal', 'OutBVal']);
    el.remove();
  });

  it('passes preconfigured instances into the FBD canvas and inserts a dialog-created signal', async () => {
    seedHa();
    const el = await mount();
    el.activity = 'program';
    el.requestUpdate();
    await el.updateComplete;
    el.querySelector<HTMLElement>('.plc-tree-pou')!.click();
    await el.updateComplete;

    const cv = el.querySelector('fbd-canvas') as unknown as HTMLElement & {
      haInstances?: { id: string; name: string }[];
      haCatalog?: unknown[];
    };
    expect(cv).toBeTruthy();
    // the legacy bus flag migrates to a preconfigured default instance
    expect(cv.haInstances?.length).toBeGreaterThanOrEqual(1);

    cv.dispatchEvent(
      new CustomEvent('ha-insert', {
        bubbles: true,
        composed: true,
        detail: {
          instance: 'default',
          role: 'input',
          binding: {
            kind: 2,
            objId: 'kitchen_switch',
            name: 'Kitchen switch',
            unit: '',
            deviceClass: '',
            min: 0,
            max: 0,
            step: 0,
            autoWr: true,
            topic: '',
            var: 'KitchenSwitch',
            ty: 'BOOL',
            direction: 'both',
            entityId: '',
            stateClass: '',
            icon: '',
            entityCategory: '',
            precision: -1,
          },
        },
      }),
    );
    await el.updateComplete;

    const net = pou().networks[0];
    const ha = net.blocks.find((b: { type_ref: string }) => b.type_ref === 'FB_HaEntity');
    expect(ha).toBeTruthy();
    expect(ha.params.Kind).toBe('2');
    expect(ha.params.ObjId).toBe("'kitchen_switch'");
    // bare insertion: no pre-connected variable blocks or wires
    expect(net.blocks.some((b: { kind: string }) => b.kind === 'variable')).toBe(false);
    expect(net.wires).toHaveLength(0);
    // create-new also catalogs the signal for the instance
    const saved = JSON.parse(localStorage.getItem(KEY)!);
    expect(saved.haSignals).toHaveLength(1);
    expect(saved.haSignals[0]).toMatchObject({ instance: 'default', role: 'input' });
    el.remove();
  });

  it('inserts a picked catalog entry without re-cataloging it', async () => {
    const proj = seedHa();
    proj.haSignals = [
      {
        instance: 'default',
        role: 'output',
        binding: {
          kind: 0,
          objId: 'oven_temp',
          name: 'Oven temp',
          unit: '°C',
          deviceClass: 'temperature',
          min: 0,
          max: 0,
          step: 0,
          autoWr: false,
          topic: '',
          var: 'OvenTemp',
          ty: 'REAL',
          direction: 'plc_to_ha',
          entityId: '',
          stateClass: '',
          icon: '',
          entityCategory: '',
          precision: -1,
        },
      },
    ];
    localStorage.setItem(KEY, JSON.stringify(proj));
    const el = await mount();
    el.activity = 'program';
    el.requestUpdate();
    await el.updateComplete;
    el.querySelector<HTMLElement>('.plc-tree-pou')!.click();
    await el.updateComplete;

    const cv = el.querySelector('fbd-canvas')!;
    const entry = (loadProject().haSignals ?? [])[0];
    cv.dispatchEvent(
      new CustomEvent('ha-insert', {
        bubbles: true,
        composed: true,
        detail: { instance: 'default', role: 'output', catalogEntry: entry },
      }),
    );
    await el.updateComplete;

    const net = pou().networks[0];
    const ha = net.blocks.find((b: { type_ref: string }) => b.type_ref === 'FB_HaEntity');
    expect(ha).toBeTruthy();
    expect(ha.params.Kind).toBe('0');
    // exactly one catalog entry — insertion must not duplicate it
    expect(JSON.parse(localStorage.getItem(KEY)!).haSignals).toHaveLength(1);
    el.remove();
  });

  it('imports a picked scanned entity as a kind-7 mirror', async () => {
    seedHa();
    const el = await mount();
    el.activity = 'program';
    el.requestUpdate();
    await el.updateComplete;
    el.querySelector<HTMLElement>('.plc-tree-pou')!.click();
    await el.updateComplete;

    const cv = el.querySelector('fbd-canvas')!;
    cv.dispatchEvent(
      new CustomEvent('ha-insert', {
        bubbles: true,
        composed: true,
        detail: { instance: 'default', role: 'input', entity: sensor('living_room_temp') },
      }),
    );
    await el.updateComplete;

    const net = pou().networks[0];
    const ha = net.blocks.find((b: { type_ref: string }) => b.type_ref === 'FB_HaEntity');
    expect(ha).toBeTruthy();
    expect(ha.params.Kind).toBe('7');
    expect(ha.params.Topic).toBe("'homeassistant/sensor/living_room_temp/state'");
    el.remove();
  });

  it('inserts at the click position when the dialog supplies one', async () => {
    seedHa();
    const el = await mount();
    el.activity = 'program';
    el.requestUpdate();
    await el.updateComplete;
    el.querySelector<HTMLElement>('.plc-tree-pou')!.click();
    await el.updateComplete;
    const cv = el.querySelector('fbd-canvas')!;
    cv.dispatchEvent(
      new CustomEvent('ha-insert', {
        bubbles: true,
        composed: true,
        detail: {
          instance: 'default',
          role: 'input',
          pos: { x: 12, y: 7 },
          binding: {
            kind: 2,
            objId: 'pos_test',
            name: 'Pos test',
            unit: '',
            deviceClass: '',
            min: 0,
            max: 0,
            step: 0,
            autoWr: true,
            topic: '',
            var: 'PosTest',
            ty: 'BOOL',
            direction: 'both',
            entityId: '',
            stateClass: '',
            icon: '',
            entityCategory: '',
            precision: -1,
          },
        },
      }),
    );
    await el.updateComplete;
    const ha = pou().networks[0].blocks.find(
      (b: { type_ref: string }) => b.type_ref === 'FB_HaEntity',
    );
    expect(ha.pos).toEqual({ x: 12, y: 7 });
    // bare insertion: the block alone lands at the click — no variable
    // blocks are pre-connected at all
    expect(pou().networks[0].blocks.some((b: { kind: string }) => b.kind === 'variable')).toBe(
      false,
    );
    el.remove();
  });

  it('stamps hainst on insertion and propagates connection changes from the instance settings', async () => {
    seedHa();
    const el = await mount();
    el.activity = 'program';
    el.requestUpdate();
    await el.updateComplete;
    el.querySelector<HTMLElement>('.plc-tree-pou')!.click();
    await el.updateComplete;
    const cv = el.querySelector('fbd-canvas')!;
    cv.dispatchEvent(
      new CustomEvent('ha-insert', {
        bubbles: true,
        composed: true,
        detail: {
          instance: 'default',
          role: 'input',
          binding: {
            kind: 2,
            objId: 'prop_test',
            name: 'Prop test',
            unit: '',
            deviceClass: '',
            min: 0,
            max: 0,
            step: 0,
            autoWr: true,
            topic: '',
            var: 'PropTest',
            ty: 'BOOL',
            direction: 'both',
            entityId: '',
            stateClass: '',
            icon: '',
            entityCategory: '',
            precision: -1,
          },
        },
      }),
    );
    await el.updateComplete;
    let ha = pou().networks[0].blocks.find(
      (b: { type_ref: string }) => b.type_ref === 'FB_HaEntity',
    );
    expect(ha.hainst).toBe('default');
    const origHost = ha.params.Host;
    expect(ha.params.Port).toBe('1883');

    // change the broker host+port centrally on the instance
    (el as unknown as { haBroker: { host: string; port: number } }).haBroker = {
      ...(el as unknown as { haBroker: object }).haBroker,
      host: 'broker.lan',
      port: 8883,
    };
    (
      el as unknown as { haCtl: { propagateHaInstance: (id: string) => void } }
    ).haCtl.propagateHaInstance('default');
    await el.updateComplete;

    ha = pou().networks[0].blocks.find((b: { type_ref: string }) => b.type_ref === 'FB_HaEntity');
    expect(ha.params.Host).toBe("'broker.lan'");
    expect(ha.params.Port).toBe('8883');
    expect(ha.params.Host).not.toBe(origHost);
    // signal-specific pins untouched
    expect(ha.params.ObjId).toBe("'prop_test'");
    expect(ha.params.Kind).toBe('2');
    el.remove();
  });

  it('adopts legacy unstamped blocks by host/port match during propagation', async () => {
    const proj = seedHa();
    // legacy block: no hainst, params matching the default broker
    proj.fbd.pous[0]!.networks[0]!.blocks.push({
      id: 50,
      kind: 'fb',
      type_ref: 'FB_HaEntity',
      instance: 'ha1',
      pos: { x: 5, y: 5 },
      params: {
        Host: "'homeassistant.local'",
        Port: '1883',
        User: "''",
        Pass: "''",
        ObjId: "'legacy_lamp'",
        Kind: '2',
      },
      exec_order: 0,
      negated: [],
      comment: '',
    });
    localStorage.setItem(KEY, JSON.stringify(proj));
    const el = await mount();
    el.activity = 'program';
    el.requestUpdate();
    await el.updateComplete;

    (el as unknown as { haBroker: object }).haBroker = {
      ...(el as unknown as { haBroker: object }).haBroker,
      host: 'newbox.lan',
    };
    (
      el as unknown as { haCtl: { propagateHaInstance: (id: string) => void } }
    ).haCtl.propagateHaInstance('default');
    await el.updateComplete;

    const ha = pou().networks[0].blocks.find(
      (b: { type_ref: string }) => b.type_ref === 'FB_HaEntity',
    );
    expect(ha.hainst).toBe('default');
    expect(ha.params.Host).toBe("'newbox.lan'");
    el.remove();
  });

  it('scans a non-active instance into its snapshot on ha-scan', async () => {
    seedHa();
    localStorage.setItem(
      'plc.ha.instances',
      JSON.stringify([
        { id: 'default', name: 'Home Assistant', url: 'http://ha1:8123', broker: {} },
        { id: 'cabin', name: 'Cabin', url: 'http://ha2:8123', broker: {} },
      ]),
    );
    const el = await mount();
    el.activity = 'program';
    el.requestUpdate();
    await el.updateComplete;
    el.querySelector<HTMLElement>('.plc-tree-pou')!.click();
    await el.updateComplete;

    // stub the meta channel: ha_discover returns two entities for the cabin
    const scannedUrls: string[] = [];
    (el as unknown as { ctl: unknown }).ctl = {
      meta: async (op: string, fields: { url: string }) => {
        expect(op).toBe('ha_discover');
        scannedUrls.push(fields.url);
        return { entities: [sensor('cabin_temp')] };
      },
    };
    const cv = el.querySelector('fbd-canvas')!;
    cv.dispatchEvent(
      new CustomEvent('ha-scan', { bubbles: true, composed: true, detail: { instance: 'cabin' } }),
    );
    await new Promise((r) => setTimeout(r, 30));
    await el.updateComplete;

    expect(scannedUrls).toHaveLength(1);
    const scan = (
      el as unknown as {
        haCtl: {
          haScanByInstance: () => Record<string, { entities?: unknown[]; scanning: boolean }>;
        };
      }
    ).haCtl.haScanByInstance();
    expect(scan.cabin?.entities).toHaveLength(1);
    expect(scan.cabin?.scanning).toBe(false);
    el.remove();
  });

  it('creates the two PLC output kinds as instance-scoped catalog entries', async () => {
    seedHa();
    const el = await openHaTab();
    [...el.querySelectorAll<HTMLButtonElement>('.plc-ha-subtab')]
      .find((b) => b.textContent?.trim() === 'outputs')!
      .click();
    await el.updateComplete;

    const create = (name: string, kind: number) => {
      (el as unknown as { haOutputName: string }).haOutputName = name;
      (el as unknown as { haOutputKind: number }).haOutputKind = kind;
      (el as unknown as { haOutputAddFbd: boolean }).haOutputAddFbd = false;
      el.requestUpdate();
    };
    create('Oven temperature', 0);
    await el.updateComplete;
    [...el.querySelectorAll<HTMLButtonElement>('.plc-ha-pane .chip-btn')]
      .find((b) => b.textContent?.includes('+ create output'))!
      .click();
    await el.updateComplete;
    create('Pump running', 1);
    await el.updateComplete;
    [...el.querySelectorAll<HTMLButtonElement>('.plc-ha-pane .chip-btn')]
      .find((b) => b.textContent?.includes('+ create output'))!
      .click();
    await el.updateComplete;

    const saved = JSON.parse(localStorage.getItem(KEY)!);
    expect(saved.haSignals.map((x: { binding: { kind: number } }) => x.binding.kind)).toEqual([
      0, 1,
    ]);
    expect(saved.haSignals.every((x: { role: string }) => x.role === 'output')).toBe(true);
    expect(el.textContent).toContain('sensor');
    expect(el.textContent).toContain('binary_sensor');
    el.remove();
  });

  it('supports multiple named instances with independent URLs and brokers', async () => {
    seedHa();
    const el = await openHaTab();
    [...el.querySelectorAll<HTMLButtonElement>('.plc-ha-subtab')]
      .find((b) => b.textContent?.trim() === 'connection')!
      .click();
    await el.updateComplete;

    const urlInput = () =>
      [...el.querySelectorAll<HTMLInputElement>('.plc-ha-conn input')].find(
        (i) => i.type !== 'password',
      )!;
    urlInput().value = 'http://ha-one.local:8123';
    urlInput().dispatchEvent(new Event('change'));
    await el.updateComplete;

    const name = el.querySelector<HTMLInputElement>('.plc-ha-newinst')!;
    name.value = 'Mountain cabin';
    name.dispatchEvent(new Event('input'));
    await el.updateComplete;
    [...el.querySelectorAll<HTMLButtonElement>('.plc-ha-insttabs .chip-btn')]
      .find((b) => b.textContent?.trim() === '+ add')!
      .click();
    await el.updateComplete;

    expect(
      [...el.querySelectorAll<HTMLButtonElement>('.plc-ha-insttab')].map((b) =>
        b.textContent?.trim(),
      ),
    ).toEqual(['Home Assistant', 'Mountain cabin']);
    urlInput().value = 'http://ha-two.local:8123';
    urlInput().dispatchEvent(new Event('change'));
    await el.updateComplete;

    [...el.querySelectorAll<HTMLButtonElement>('.plc-ha-insttab')]
      .find((b) => b.textContent?.trim() === 'Home Assistant')!
      .click();
    await el.updateComplete;
    expect(urlInput().value).toBe('http://ha-one.local:8123');

    [...el.querySelectorAll<HTMLButtonElement>('.plc-ha-insttab')]
      .find((b) => b.textContent?.trim() === 'Mountain cabin')!
      .click();
    await el.updateComplete;
    expect(urlInput().value).toBe('http://ha-two.local:8123');

    const instances = JSON.parse(localStorage.getItem('plc.ha.instances')!);
    expect(instances.map((x: { name: string }) => x.name)).toEqual([
      'Home Assistant',
      'Mountain cabin',
    ]);
    expect(instances.map((x: { url: string }) => x.url)).toEqual([
      'http://ha-one.local:8123',
      'http://ha-two.local:8123',
    ]);
    el.remove();
  });

  it('copies the selected instance broker into inserted FBD blocks', async () => {
    seedHa();
    const el = await openHaTab();
    const api = el as unknown as {
      haInstName: string;
      haCtl: { addHaInstance(): void; setHaBrokerUrl(v: string): void };
      haInputName: string;
      haInputKind: number;
      haInputAddFbd: boolean;
    };
    api.haInstName = 'Cabin';
    api.haCtl.addHaInstance();
    api.haCtl.setHaBrokerUrl('mqtts://cabin.example:8883');
    api.haInputName = 'Cabin switch';
    api.haInputKind = 2;
    api.haInputAddFbd = true;
    el.requestUpdate();
    await el.updateComplete;

    [...el.querySelectorAll<HTMLButtonElement>('.plc-ha-pane .chip-btn')]
      .find((b) => b.textContent?.includes('+ create input'))!
      .click();
    await el.updateComplete;

    const ha = pou().networks[0].blocks.find(
      (b: { type_ref: string }) => b.type_ref === 'FB_HaEntity',
    );
    expect(ha).toBeTruthy();
    expect(ha.params.Host).toBe("'cabin.example'");
    expect(ha.params.Port).toBe('8883');
    expect(ha.params.Transport).toBe('2');
    expect(ha.params.UseTls).toBe('TRUE');
    el.remove();
  });
});

describe('plc-ide HMI screens', () => {
  beforeEach(() => {
    localStorage.clear();
    document.body.innerHTML = '';
  });

  it('mounts the WYSIWYG designer in Configure → Screens and persists edits', async () => {
    seed();
    const el = await mount();
    el.activity = 'configure';
    await el.updateComplete;
    navTo(el, 'Screens');
    await el.updateComplete;

    const ws = el.querySelector('tether-hmi-workspace') as
      (HTMLElement & { updateComplete: Promise<unknown> }) | null;
    expect(ws).toBeTruthy();
    await ws!.updateComplete;
    const designer = ws!.querySelector('hmi-screen-designer') as
      (HTMLElement & { updateComplete: Promise<unknown> }) | null;
    expect(designer).toBeTruthy();
    await designer!.updateComplete;
    expect(ws!.querySelector('.hmi-d-palette')).toBeTruthy();
    /* first open seeds the project with one screen */
    expect(loadProject().screens?.length).toBe(1);
    expect(loadProject().activeScreen).toBeTruthy();

    const gauge = [...ws!.querySelectorAll<HTMLButtonElement>('.hmi-d-palette .chip-btn')][0]!;
    gauge.click();
    await designer!.updateComplete;
    expect(loadProject().screens![0]!.widgets).toHaveLength(1);
    expect(loadProject().screens![0]!.widgets[0]!.kind).toBe('gauge');

    el.remove();
  });
});
