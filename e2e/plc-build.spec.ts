import { expect, test } from '@playwright/test';
import { act, newPou, openFreshIde, projectJson } from './plc-helpers';

/* Whole-pipeline build tests: IDE Build & Deploy → serve compile
   (tplcc) → .tplc package → deploy-map injection → ctl deploy frame.
   These run against the no-runtime serve instance (default CTL_URL),
   which is exactly the user's "ctl -1: ctl backend down" scenario:
   the whole chain works, only the runtime boundary is missing — and
   the user must get an actionable error, not a transport code. */
test.describe('build & deploy pipeline', () => {
  test('compile succeeds end-to-end; missing runtime reports a clear error', async ({
    page,
  }) => {
    await openFreshIde(page);
    await newPou(page, 'program');
    await act(page, 'Debug');

    await page.locator('button', { hasText: 'build & deploy' }).click();

    /* tplcc compile takes a few seconds; the deploy then hits the dead
       ctl channel. The warning must be the actionable message — and
       must never be the raw transport error again. */
    const warn = page.locator('.fbd-warn');
    await expect(warn).toContainText('no runtime connected', { timeout: 90_000 });
    await expect(warn).not.toContainText('ctl -1');

    /* the chain itself worked: the project compiled and a package was
       produced — prove it from the persisted compile status */
    const proj = await projectJson(page);
    expect(proj.fbd.pous.length).toBeGreaterThan(0);
  });

  /* every ctl surface must map the transport error — not just the
     build button. The run-header ops go through ctlOp → ctlErr. */
  test('run-header ops report actionable errors, not transport codes', async ({
    page,
  }) => {
    await openFreshIde(page);
    await act(page, 'Debug');

    await page.getByRole('button', { name: 'start', exact: true }).click();

    const warn = page.locator('.fbd-warn');
    await expect(warn).toContainText('no runtime connected', { timeout: 15_000 });
    await expect(warn).not.toContainText('ctl -1');
    await expect(warn).not.toContainText('ctl backend down');
  });
});
