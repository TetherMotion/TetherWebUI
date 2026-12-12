import { afterEach, describe, expect, it, vi } from 'vitest';
import '../plc-ide';
import { emptyProject } from '../model';
import type { TetherPlcIde } from '../plc-ide';

function makeIde(remote = true) {
  const el = document.createElement('tether-plc-ide') as TetherPlcIde;
  el.project = { fbd: emptyProject('remoteproj'), stSources: { main: 'PROGRAM M\nEND_PROGRAM\n' } };
  if (remote) {
    el.project.remoteTarget = {
      enabled: true,
      destination: 'plc@example.test',
      name: 'remoteproj',
      acceptNew: true,
    };
  }
  return el;
}

describe('SSH remote deploy integration', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
  });

  it('connects the configured target, updates its runtime, then hot-deploys over ctl', async () => {
    const el = makeIde();
    const ops: string[] = [];
    const close = vi.fn();
    const deploy = vi.fn(async () => '0123456789abcdef');
    let remoteDeployFields: Record<string, unknown> | undefined;
    const meta = vi.fn(async (op: string, fields?: Record<string, unknown>) => {
      ops.push(op);
      if (op === 'blocks') return { libs: [] };
      if (op === 'compile') return { compile: { ok: true, errors: 0, diags: [] }, package: btoa('pkg') };
      if (op === 'remote_status') return { configured: false, active: false, local: {} };
      if (op === 'remote_connect') {
        return {
          configured: true,
          active: true,
          target: fields,
          local: { runtimeCore: 'localcore' },
          probe: { runtime_core: 'localcore', pid: 123 },
        };
      }
      if (op === 'remote_deploy') {
        remoteDeployFields = fields;
        return {
          configured: true,
          active: true,
          target: el.project.remoteTarget,
          local: { runtimeCore: 'localcore' },
          probe: { runtime_core: 'localcore', pid: 123 },
          deploy: { log: ['runtime already current'] },
        };
      }
      if (op === 'deployed') return {};
      return {};
    });
    el.ctl = {
      meta,
      deploy,
      health: async () => true,
      events: () => () => {},
      ws: { close, onClose: () => () => {} },
      progStatus: async () => ({ state: 0, name: 'M' }),
      progPrepare: async () => {},
      progStart: async () => {},
    } as never;
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, text: async () => 'ok' })));

    await el.deployCtl.deployAndStart();

    expect(ops.filter((op) => op !== 'blocks').slice(0, 4)).toEqual([
      'remote_status',
      'remote_connect',
      'compile',
      'remote_deploy',
    ]);
    expect(close).toHaveBeenCalledTimes(1);
    expect(remoteDeployFields?.deployMap).toBe('');
    expect((remoteDeployFields?.files as unknown[]).length).toBeGreaterThan(0);
    expect(deploy).toHaveBeenCalledTimes(1);
    expect(el.deployErr).toBe('');
  });

  it('uses an already-active backend target even without project connection settings', async () => {
    const el = makeIde(false);
    const ops: string[] = [];
    const meta = vi.fn(async (op: string) => {
      ops.push(op);
      if (op === 'blocks') return { libs: [] };
      if (op === 'compile') return { compile: { ok: true, errors: 0, diags: [] }, package: btoa('pkg') };
      if (op === 'remote_status') return { configured: true, active: true, target: { destination: 'other' } };
      if (op === 'remote_deploy') return { configured: true, active: true, probe: { pid: 1 } };
      if (op === 'deployed') return {};
      return {};
    });
    el.ctl = {
      meta,
      deploy: vi.fn(async () => '0123456789abcdef'),
      health: async () => true,
      events: () => () => {},
      ws: { close: vi.fn(), onClose: () => () => {} },
      progStatus: async () => ({ state: 0, name: 'M' }),
      progPrepare: async () => {},
      progStart: async () => {},
    } as never;
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, text: async () => 'ok' })));

    await el.deployCtl.deployAndStart();

    expect(ops).toContain('remote_deploy');
    expect(ops).not.toContain('remote_connect');
  });
});
