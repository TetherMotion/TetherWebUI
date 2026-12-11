import { expect, test } from '@playwright/test';
import { existsSync } from 'node:fs';
import { act, newPou, openFreshIde } from './plc-helpers';

/* Auto-runtime whole-chain test: `tplc serve --auto-rt` on :18090 with
   a private ctl sock and NO runtime running.  Start must build the
   package → freeze it via the `deployed` meta-op → the supervisor
   spawns tether-plc running it.  This is the user's "serve should
   start its own instance" scenario — including the cached-package
   bootstrap where serve never saw a compile meta-op. */
const tplcRoot = process.env.TPLC_ROOT ?? '..';
const AUTO_CTL = 'http://127.0.0.1:18090';
const hasRt =
  existsSync(`${tplcRoot}/build/tether-plc`) && existsSync(`${tplcRoot}/build/tplc-image`);

test.describe('auto runtime', () => {
  test.skip(!hasRt, 'needs build/tether-plc + build/tplc-image');

  test('start/restart spawns its own runtime and runs the program', async ({ page }) => {
    await openFreshIde(page, AUTO_CTL);
    await newPou(page, 'program');
    await act(page, 'Debug');

    /* 'restart' is always enabled (a warm re-run may find the runtime
       already running — 'start' would be disabled then); accept the
       state-reset confirm if it appears */
    await page.locator('.plc-runbar button', { hasText: 'restart' }).click();
    const ok = page.locator('.plc-confirm-ok');
    try {
      await ok.waitFor({ state: 'visible', timeout: 3_000 });
      await ok.click();
    } catch {
      /* no confirm — nothing was running */
    }

    /* the whole chain: auto-build package → `deployed` meta-op →
       supervisor spawns tether-plc with the frozen artifact → program
       boots running.  Generous budget for spawn + EC-free bring-up. */
    const runstate = page.locator('.plc-runstate');
    await expect(runstate).toContainText('running', { timeout: 90_000 });

    /* and the runtime is really up — the run header's rt line */
    await expect(page.locator('.plc-dim', { hasText: 'runtime up' })).toBeVisible({
      timeout: 30_000,
    });

    /* no transport error may surface anywhere */
    await expect(page.locator('.fbd-warn')).toHaveCount(0);
  });
});
