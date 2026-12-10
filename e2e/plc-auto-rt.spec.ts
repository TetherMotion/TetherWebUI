import { expect, test } from '@playwright/test';
import { existsSync } from 'node:fs';
import { act, newPou, openFreshIde } from './plc-helpers';

/* Auto-runtime whole-chain test: `tplc serve --auto-rt` on :18090 with
   a private ctl sock and NO runtime running.  Build & deploy must
   compile → spawn tether-plc itself → deploy → start the program.
   This is the user's "serve should start its own instance" scenario. */
const tplcRoot = process.env.TPLC_ROOT ?? '..';
const AUTO_CTL = 'http://127.0.0.1:18090';
const hasRt =
  existsSync(`${tplcRoot}/build/tether-plc`) && existsSync(`${tplcRoot}/build/tplc-image`);

test.describe('auto runtime', () => {
  test.skip(!hasRt, 'needs build/tether-plc + build/tplc-image');

  test('build & deploy spawns its own runtime and runs the program', async ({ page }) => {
    await openFreshIde(page, AUTO_CTL);
    await newPou(page, 'program');
    await act(page, 'Debug');

    await page.locator('button', { hasText: 'build & deploy' }).click();

    /* the whole chain: compile (meta-op) → last_pkg stashed → first
       ctl frame hits backend-down → supervisor spawns tether-plc →
       deploy commits → prepare → start.  Generous budget for spawn. */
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
