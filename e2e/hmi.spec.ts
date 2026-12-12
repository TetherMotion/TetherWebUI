import { expect, test } from '@playwright/test';
import { act, dismissTplPicker, openFreshIde, pane } from './plc-helpers';

/**
 * Configure → Screens WYSIWYG designer: palette add, undo/redo and
 * project persistence (the screen rides in manifest.ui/localStorage).
 * Live-catalog binding/write flows live in plc-live.spec.ts.
 */
test.describe('HMI WYSIWYG designer', () => {
  test('is a first-class shell activity', async ({ page }) => {
    await openFreshIde(page);
    await act(page, 'HMI');
    const ws = page.locator('tether-hmi-workspace');
    await expect(ws).toBeVisible({ timeout: 30_000 });
    await expect(ws.locator('hmi-screen-designer')).toBeVisible({
      timeout: 30_000,
    });
    /* the IDE is parked while HMI is active */
    await expect(page.locator('tether-plc-ide')).toBeHidden();
    /* one click opens the operator view */
    await ws.locator('h3 .chip-btn', { hasText: 'Operate' }).click();
    await expect(page.locator('board-view')).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('.board-tab.active')).toContainText('HMI');
  });

  test('authors, undoes and persists a screen', async ({ page }) => {
    await openFreshIde(page);
    await act(page, 'Configure');
    await pane(page, 'Screens');

    const designer = page.locator('hmi-screen-designer');
    await expect(designer).toBeVisible({ timeout: 20_000 });
    await expect(designer.locator('.hmi-d-palette')).toBeVisible();
    await expect(designer.locator('.hmi-d-toolbar')).toBeVisible();

    /* add a gauge from the palette */
    await designer.locator('.hmi-d-palette .chip-btn', { hasText: 'Gauge' }).click();
    await expect(designer.locator('.hmi-d-wdg')).toHaveCount(1);

    /* undo removes it, redo restores it */
    await designer.locator('.hmi-d-toolbar .chip-btn[title^="undo"]').click();
    await expect(designer.locator('.hmi-d-wdg')).toHaveCount(0);
    await designer.locator('.hmi-d-toolbar .chip-btn[title^="redo"]').click();
    await expect(designer.locator('.hmi-d-wdg')).toHaveCount(1);

    /* control widgets are offered too */
    await designer.locator('.hmi-d-palette .chip-btn', { hasText: 'Button' }).click();
    await expect(designer.locator('.hmi-d-wdg')).toHaveCount(2);

    /* reload: the screen is project data, not transient editor state */
    await page.reload();
    await act(page, 'Configure');
    await dismissTplPicker(page);
    await pane(page, 'Screens');
    await expect(page.locator('hmi-screen-designer .hmi-d-wdg')).toHaveCount(2, {
      timeout: 20_000,
    });
  });
});
