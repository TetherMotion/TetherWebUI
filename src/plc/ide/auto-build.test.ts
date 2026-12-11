import { afterEach, describe, expect, it, vi } from 'vitest';
import '../plc-ide';
import { emptyProject } from '../model';
import type { TetherPlcIde } from '../plc-ide';
import type { MetaChannel } from '../build';

function makeIde() {
  const el = document.createElement('tether-plc-ide') as TetherPlcIde;
  el.project = { fbd: emptyProject('auto'), stSources: { main: 'PROGRAM M\nEND_PROGRAM\n' } };
  return el;
}

function mockBackend() {
  const calls = { compile: 0, pkgmap: 0, deployed: 0 };
  const meta = vi.fn(async (op: string) => {
    if (op === 'blocks') return { libs: [] };
    if (op === 'compile') {
      calls.compile++;
      return { compile: { ok: true, errors: 0, diags: [] }, package: btoa('pkg') };
    }
    if (op === 'pkgmap') {
      calls.pkgmap++;
      return { package: btoa('pkg+map') };
    }
    if (op === 'deployed') {
      calls.deployed++;
      return {};
    }
    return {};
  }) as MetaChannel['meta'] & ReturnType<typeof vi.fn>;
  return { calls, meta };
}

describe('AutoBuildCtl', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
  });

  it('debounces edits and refreshes the artifact through the backend', async () => {
    vi.useFakeTimers();
    const el = makeIde();
    const be = mockBackend();
    el.ctl = { meta: be.meta } as never;
    el.autoBuildCtl.schedule(0);
    el.autoBuildCtl.schedule(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(be.calls.compile).toBe(1);
    expect(el.compileStatus?.kind).toBe('build');
    expect(Array.from(el.autoBuildCtl.currentPackage() ?? [])).toEqual([112, 107, 103]);

    /* Non-compile project mutations still round-trip through the
       backend: the server-side compile cache is the correctness-aware
       deduplication layer (it knows compiler and library inputs). */
    el.project.watchExprs = ['main.x'];
    el.autoBuildCtl.schedule(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(be.calls.compile).toBe(2);

    el.project.stSources.main = 'PROGRAM M\nEND_PROGRAM\n(*changed*)\n';
    el.autoBuildCtl.schedule(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(be.calls.compile).toBe(3);
    el.autoBuildCtl.cancel();
  });

  it('injects a saved deploy map into the cached automatic package', async () => {
    vi.useFakeTimers();
    const el = makeIde();
    el.project.deployMap = 'in 8\nout 8\n';
    const be = mockBackend();
    el.ctl = { meta: be.meta } as never;
    el.autoBuildCtl.schedule(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(be.calls.compile).toBe(1);
    expect(be.calls.pkgmap).toBe(1);
    expect(Array.from(el.autoBuildCtl.currentPackage() ?? [])).toEqual([
      ...new TextEncoder().encode('pkg+map'),
    ]);
    el.autoBuildCtl.cancel();
  });

  it('start reuses the exact automatic package without recompiling', async () => {
    vi.useFakeTimers();
    const el = makeIde();
    el.project.deployMap = 'in 8\nout 8\n';
    const be = mockBackend();
    const deployed: Uint8Array[] = [];
    const base = {
      meta: be.meta,
      health: async () => true,
      events: () => () => {},
      ws: { onClose: () => () => {} },
      deploy: vi.fn(async (pkg: Uint8Array) => {
        deployed.push(pkg);
        return '0123456789abcdef';
      }),
      progStatus: async () => ({ state: 0, name: 'Main' }),
      progPrepare: async () => {},
      progStart: async () => {},
    };
    el.ctl = new Proxy(base, {
      get(target, prop) {
        if (prop in target) return target[prop as keyof typeof target];
        return () => Promise.reject(new Error('not implemented in test'));
      },
    }) as never;
    /* ctlUp() probes /health over fetch — 'ok' selects the hot-deploy
       path (the mock ctl stands in for a live runtime) */
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true, text: async () => 'ok' })),
    );
    el.autoBuildCtl.schedule(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(be.calls.compile).toBe(1);
    expect(be.calls.pkgmap).toBe(1);

    await el.deployCtl.deployAndStart();
    expect(be.calls.compile).toBe(1);
    expect(be.calls.pkgmap).toBe(1);
    expect(deployed).toHaveLength(1);
    expect(Array.from(deployed[0]!)).toEqual([...new TextEncoder().encode('pkg+map')]);
    expect(be.calls.deployed).toBe(1);
    el.autoBuildCtl.cancel();
  });

  it('skips blank projects instead of surfacing no-program noise', async () => {
    vi.useFakeTimers();
    const el = makeIde();
    el.project.stSources = {};
    const be = mockBackend();
    el.ctl = { meta: be.meta } as never;
    /* pretend an earlier build had results — deleting the last POU
       must clear them rather than leave a stale green/red chip */
    el.compileStatus = { ok: false, errors: 1, at: Date.now(), kind: 'build' };
    el.autoBuildCtl.schedule(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(be.calls.compile).toBe(0);
    expect(el.compileStatus).toBeUndefined();
    expect(el.diags).toEqual([]);
    el.autoBuildCtl.cancel();
  });
});
