import { describe, expect, it } from 'vitest';
import { DataHub } from '../data/hub';
import './app';
import type { TetherShell } from './app';
import type { TetherPlcIde } from '../plc/plc-ide';
import '../tiles';

function makeHub(): DataHub {
  const hub = new DataHub();
  hub.connect = (() => Promise.resolve()) as typeof hub.connect;
  return hub;
}

const activity = (shell: Element, label: string) =>
  [...shell.querySelectorAll<HTMLButtonElement>('.rail-act')].find(
    (b) => b.textContent?.trim() === label,
  )!;

describe('tether-shell', () => {
  it('renders the status strip and the activity bar', async () => {
    localStorage.clear();
    const shell = document.createElement('tether-shell') as TetherShell;
    shell.hub = makeHub();
    document.body.appendChild(shell);
    await shell.updateComplete;
    await new Promise((r) => setTimeout(r, 0));
    expect(shell.querySelector('.status-strip')).toBeTruthy();
    for (const label of ['Configure', 'Program', 'Debug', 'Operate', 'HMI'])
      expect(activity(shell, label)).toBeTruthy();
    shell.remove();
  });

  it('hosts the first-class HMI workspace under the HMI activity', async () => {
    localStorage.clear();
    const shell = document.createElement('tether-shell') as TetherShell;
    shell.hub = makeHub();
    document.body.appendChild(shell);
    await shell.updateComplete;
    await new Promise((r) => setTimeout(r, 0));

    activity(shell, 'HMI').click();
    await shell.updateComplete;
    await customElements.whenDefined('tether-hmi-workspace');
    await shell.updateComplete;
    await new Promise((r) => setTimeout(r, 0));
    const ws = shell.querySelector('tether-hmi-workspace') as
      (HTMLElement & { updateComplete: Promise<unknown> }) | null;
    expect(ws).toBeTruthy();
    expect(ws!.hidden).toBe(false);
    await ws!.updateComplete;
    expect(ws!.querySelector('hmi-screen-designer')).toBeTruthy();
    /* the IDE is parked while HMI is active */
    expect(shell.querySelector<HTMLElement>('tether-plc-ide')!.hidden).toBe(true);

    /* one-click operator view: creates/activates the HMI board */
    ws!.querySelector<HTMLButtonElement>('h3 .chip-btn')!.click();
    await shell.updateComplete;
    await new Promise((r) => setTimeout(r, 0));
    expect(shell.querySelector('board-view')).toBeTruthy();
    expect(shell.querySelector('.board-tab.active')?.textContent).toContain('HMI');
    /* don't leak #/operate into the next test's cold-load route */
    location.hash = '';
    shell.remove();
  });

  it('hosts the PLC IDE under the Program activity; boards under Operate', async () => {
    localStorage.clear();
    const shell = document.createElement('tether-shell') as TetherShell;
    shell.hub = makeHub();
    document.body.appendChild(shell);
    await shell.updateComplete;
    await new Promise((r) => setTimeout(r, 0));
    // default activity is program — the IDE is mounted already (it
    // lazy-imports, so wait for the upgrade before probing shadow DOM)
    await customElements.whenDefined('tether-plc-ide');
    const ide = shell.querySelector('tether-plc-ide');
    expect(ide).toBeTruthy();
    await (ide as unknown as { updateComplete: Promise<boolean> }).updateComplete;
    expect(ide!.querySelector('.plc-ide')).toBeTruthy();
    // Program renders the workbench (explorer + tabs + inspector), not nav
    expect(ide!.querySelectorAll('.plc-nav-btn').length).toBe(0);
    expect(ide!.querySelector('.plc-workbench')).toBeTruthy();
    expect(shell.querySelector('board-view')).toBeFalsy();
    // Operate shows the board tabs + board grid
    activity(shell, 'Operate').click();
    await shell.updateComplete;
    await new Promise((r) => setTimeout(r, 0));
    expect(shell.querySelectorAll('.board-tab').length).toBeGreaterThanOrEqual(4);
    expect(shell.querySelector('board-view')).toBeTruthy();
    expect(shell.querySelector<HTMLElement>('tether-plc-ide')!.hidden).toBe(true);
    shell.remove();
  });

  it('follows plc-navigate deep links back out of Operate', async () => {
    localStorage.clear();
    const shell = document.createElement('tether-shell') as TetherShell;
    shell.hub = makeHub();
    document.body.appendChild(shell);
    await shell.updateComplete;
    await new Promise((r) => setTimeout(r, 0));
    await customElements.whenDefined('tether-plc-ide');
    const ide = shell.querySelector('tether-plc-ide') as TetherPlcIde;
    await ide.updateComplete;
    // park on Operate — the IDE is hidden there
    activity(shell, 'Operate').click();
    await shell.updateComplete;
    await new Promise((r) => setTimeout(r, 0));
    expect(ide.hidden).toBe(true);
    // a deep link (status strip, ⌘K, in-IDE nav) must un-hide the IDE —
    // regression: the plc-navigate handler set activity without
    // requestUpdate, so the shell never re-rendered
    ide.navigate('debug', 'run');
    await shell.updateComplete;
    await new Promise((r) => setTimeout(r, 0));
    expect(ide.hidden).toBe(false);
    shell.remove();
  });

  it('adds a tile to the active board in edit mode', async () => {
    localStorage.clear();
    const shell = document.createElement('tether-shell') as TetherShell;
    shell.hub = makeHub();
    document.body.appendChild(shell);
    await shell.updateComplete;
    await new Promise((r) => setTimeout(r, 0));
    activity(shell, 'Operate').click();
    await shell.updateComplete;
    shell.editing = true;
    await shell.updateComplete;
    const view = shell.querySelector('board-view') as unknown as {
      addTile: (type: string) => void;
      board?: { tiles: unknown[] };
    } | null;
    expect(view).toBeTruthy();
    const before = view!.board?.tiles.length ?? 0;
    view!.addTile('note');
    await shell.updateComplete;
    expect(view!.board?.tiles.length).toBe(before + 1);
    shell.remove();
  });
});
