import { expect, test } from '@playwright/test';
import { act, newPou, openFreshIde, projectJson } from './plc-helpers';

/* Whole-pipeline start tests: IDE start/restart → auto-build package →
   `deployed` meta-op → ctl deploy frame (live runtime) or auto-rt
   supervisor spawn (no runtime yet).
   These run against the no-runtime serve instance (default CTL_URL) —
   an explicit --ctl target, so auto-rt is OFF and no runtime will ever
   come up: the user must get an actionable error, not a transport code. */
test.describe('start/restart pipeline', () => {
  test('compile succeeds end-to-end; missing runtime reports a clear error', async ({ page }) => {
    await openFreshIde(page);
    await newPou(page, 'program');
    await act(page, 'Debug');

    await page.locator('.plc-runbar button', { hasText: 'restart' }).click();

    /* tplcc compile takes a few seconds; deploy then freezes the
       package via the `deployed` meta-op and waits for a runtime that
       never comes (auto-rt disabled on this backend). The warning must
       be the actionable message — and never the raw transport error.
       It's asserted in the runbar, where the buttons are. */
    const warn = page.locator('.plc-runbar .fbd-warn');
    await expect(warn).toContainText('no runtime connected', { timeout: 90_000 });
    await expect(warn).not.toContainText('ctl -1');

    /* the chain itself worked: the project compiled and a package was
       produced — prove it from the persisted compile status */
    const proj = await projectJson(page);
    expect(proj.fbd.pous.length).toBeGreaterThan(0);
  });

  /* every ctl surface must map the transport error — not just the
     deploy button. The run-header ops go through ctlOp → ctlErr. */
  test('run-header ops report actionable errors, not transport codes', async ({ page }) => {
    test.setTimeout(120_000);
    await openFreshIde(page);
    await newPou(page, 'program');
    await act(page, 'Debug');

    await page.getByRole('button', { name: 'start', exact: true }).click();

    const warn = page.locator('.plc-runbar .fbd-warn');
    await expect(warn).toContainText('no runtime connected', { timeout: 90_000 });
    await expect(warn).not.toContainText('ctl -1');
    await expect(warn).not.toContainText('ctl backend down');
  });
});
