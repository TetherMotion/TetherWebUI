import { expect, test } from '@playwright/test';
import { act, openFreshIde } from './plc-helpers';

/* Deep-link routing: #/<activity>/<pane> — navigation writes the hash,
   reload/hashchange restores the exact page (Angular-style). */
test.describe('hash routing', () => {
  test('navigating writes the hash; F5 restores activity + pane', async ({ page }) => {
    await openFreshIde(page);

    /* Debug → I/O Image — the nav click must surface in the URL */
    await act(page, 'Debug');
    await page.locator('.plc-nav-btn', { hasText: 'I/O Image' }).click();
    await expect(page).toHaveURL(/#\/debug\/ioimage/, { timeout: 10_000 });

    /* reload — the same pane must come back without any clicks */
    await page.reload();
    await expect(page.locator('.plc-nav-btn.active')).toContainText('I/O Image', {
      timeout: 30_000,
    });
    /* the rail must agree on the activity */
    await expect(page.locator('.rail-act.active')).toContainText('Debug');
  });

  test('deep link on a cold load lands on the target pane', async ({ page }) => {
    await openFreshIde(page);
    await page.goto('/#/configure/target');
    /* no clicks — the Target section must be active straight off the hash */
    await expect(page.locator('.plc-nav-btn.active')).toContainText('Target', {
      timeout: 30_000,
    });
    await expect(page.locator('.rail-act.active')).toContainText('Configure');
  });

  test('HMI deep link opens the first-class workspace', async ({ page }) => {
    await openFreshIde(page);
    await page.goto('/#/hmi');
    await expect(page.locator('.rail-act.active')).toContainText('HMI', {
      timeout: 30_000,
    });
    const ws = page.locator('tether-hmi-workspace');
    await expect(ws).toBeVisible({ timeout: 30_000 });
    await expect(ws.locator('hmi-screen-designer')).toBeVisible({
      timeout: 30_000,
    });
  });

  test('switching activities keeps distinct hash entries (back button)', async ({ page }) => {
    await openFreshIde(page);
    await act(page, 'Debug');
    await expect(page).toHaveURL(/#\/debug/, { timeout: 10_000 });
    await act(page, 'Configure');
    await expect(page).toHaveURL(/#\/configure/, { timeout: 10_000 });

    /* browser back → debug again */
    await page.goBack();
    await expect(page).toHaveURL(/#\/debug/, { timeout: 10_000 });
    await expect(page.locator('.rail-act.active')).toContainText('Debug', { timeout: 15_000 });
  });
});
