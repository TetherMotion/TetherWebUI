import { expect, test, type Page } from '@playwright/test';

/**
 * Servo Magician smoke spec (M4): the simulated 3-axis machine served by
 * the servo-enabled web_dashboard_example on :8100 (see playwright.config
 * servoE2E). Verifies the activity shell, Setup gearing/limits editing,
 * and the Geometry workspace preview against the live sim.
 *
 * Skips when the servo server isn't running (binary built without
 * TETHER_BUILD_SERVO, or SERVO_EXAMPLE pointing elsewhere).
 */

const SERVO_URL = 'http://127.0.0.1:8100/';

let servoUp = false;

test.beforeAll(async ({ request }) => {
  try {
    const res = await request.get(SERVO_URL);
    servoUp = res.ok();
  } catch {
    servoUp = false;
  }
});

test.beforeEach(() => {
  test.skip(!servoUp, 'servo-enabled example server not running on :8100');
});

async function openServo(page: Page, section?: string): Promise<void> {
  await page.goto(section ? `${SERVO_URL}?servo=${section}` : SERVO_URL);
  await page.waitForLoadState('networkidle');
  // The servo chunk loads lazily — give the rail a beat to appear.
  await page.locator('.rail-act', { hasText: 'Servo Magician' }).waitFor();
  await page.locator('.rail-act', { hasText: 'Servo Magician' }).click();
  await expect(page.locator('tether-servo-magician')).toBeVisible();
}

/**
 * Reconnect as an authenticated dev role. The example's dev-mode
 * `role` query param on the /tether-io upgrade marks the session
 * authenticated (observer default otherwise) — servo mutations and
 * authority acquire are role-gated server-side.
 */
async function connectAsAdmin(page: Page): Promise<void> {
  await page.evaluate(async (url) => {
    const shell = document.querySelector('tether-shell') as
      | (HTMLElement & { hub?: { connect(u: string): Promise<void> } })
      | null;
    await shell?.hub?.connect(url);
  }, 'ws://127.0.0.1:8100/tether-io?role=engineer');
  // Catalog resync rebuilds the servo facade — wait for axes to repopulate.
  await expect(page.locator('.servo-axis-card').first()).toBeVisible({
    timeout: 15_000,
  });
}

test.describe('servo magician', () => {
  test('rail activity mounts the magician with all section nav', async ({ page }) => {
    await openServo(page);
    await expect(page.locator('.servo-magician')).toBeVisible();
    await expect(page.locator('.servo-nav-btn')).toHaveCount(7);
    // Default section is Setup; later-milestone sections carry a badge.
    await expect(page.locator('.servo-nav-btn.active')).toContainText('Machine setup');
    await expect(page.locator('.servo-nav-btn', { hasText: 'Compare runs' })).toContainText('M6');
  });

  test('setup shows three simulated axes with gearing math', async ({ page }) => {
    await openServo(page, 'setup');
    await connectAsAdmin(page);
    const cards = page.locator('.servo-axis-card');
    await expect(cards).toHaveCount(3);
    // Live feedback header renders once axes.get lands.
    await expect(cards.first().locator('.servo-axis-state')).toBeVisible();
    await expect(cards.first()).toContainText('mm ·');

    // Derived counts/mm line appears under each card.
    const derived = cards.first().locator('.servo-derived');
    await expect(derived).toContainText('counts/mm');
    await expect(derived).toContainText('round-trip');

    // Editing gearing recomputes the derived value client-side. Pick a
    // value distinct from whatever the (possibly reused) server holds.
    const before = await derived.textContent();
    const mmRev = cards.first().locator('.servo-field', { hasText: 'mm / rev' }).locator('input');
    const cur = Number(await mmRev.inputValue());
    const nv = Number.isFinite(cur) && cur > 0 ? cur * 2 + 1 : 20;
    await mmRev.fill(String(nv));
    await mmRev.dispatchEvent('change');
    await expect(derived).not.toHaveText(before ?? '');

    // Apply requires the machine lease — acquire it, then apply scaling.
    const leaseBar = page.locator('servo-lease-bar').first();
    const acquire = leaseBar.locator('button', { hasText: 'acquire lease' });
    if (await acquire.count()) await acquire.click();
    await expect(leaseBar).toContainText('control lease held', { timeout: 10_000 });

    const applyBtn = cards.first().locator('button', { hasText: 'apply gearing' });
    await expect(applyBtn).toBeEnabled();
    await applyBtn.click();
    await expect(cards.first()).toContainText('scaling applied', { timeout: 10_000 });
  });

  test('geometry shows workspace preview and test-path selector', async ({ page }) => {
    await openServo(page, 'geometry');
    await expect(page.locator('.servo-geo-grid')).toBeVisible();
    // Test-kind selector populated from machine.servo.tests.list.
    // (<option> elements never count as "visible" — assert attachment.)
    const kindSelect = page.locator('.servo-geo-side select').first();
    await expect(kindSelect).toBeVisible();
    await expect(kindSelect.locator('option').first()).toBeAttached();
    await expect(kindSelect.locator('option').nth(1)).toBeAttached();
    // Center position entry fields.
    await expect(page.locator('.servo-geo-side .servo-grid input').first()).toBeVisible();
    // The VolcanoPlot canvas or its graceful fallback must render.
    const plot = page.locator('.servo-geo-plot');
    await expect(plot).toBeVisible();
    await expect
      .poll(async () => {
        const canvas = await plot.locator('canvas').count();
        const notice = await plot.locator('.servo-vplot-unavailable').count();
        return canvas + notice;
      })
      .toBeGreaterThan(0);
  });

  test('later sections render labeled placeholders', async ({ page }) => {
    await openServo(page);
    await page.locator('.servo-nav-btn', { hasText: 'Test library' }).click();
    await expect(page.locator('.servo-placeholder h3')).toContainText('Test library');
    await expect(page.locator('.servo-placeholder')).toContainText('M5');
  });
});
