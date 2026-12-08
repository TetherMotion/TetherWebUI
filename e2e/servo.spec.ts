import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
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
const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
/* second instance for the restart-persistence spec — same binary/data dir */
const SERVO_EXAMPLE = resolve(
  REPO_ROOT,
  process.env.SERVO_EXAMPLE ?? '../../Tether/build-servo/bin/web_dashboard_example',
);
const DIST_DIR = fileURLToPath(new URL('../dist', import.meta.url));
const SERVO_DATA_DIR = '/tmp/tether-servo-e2e';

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

async function openServo(page: Page, section?: string, base: string = SERVO_URL): Promise<void> {
  await page.goto(section ? `${base}?servo=${section}` : base);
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
async function connectAsAdmin(page: Page, wsUrl?: string): Promise<void> {
  await page.evaluate(async (url) => {
    const shell = document.querySelector('tether-shell') as
      (HTMLElement & { hub?: { connect(u: string): Promise<void> } }) | null;
    await shell?.hub?.connect(url);
  }, wsUrl ?? 'ws://127.0.0.1:8100/tether-io?role=engineer');
  // Catalog resync rebuilds the servo facade — wait for live status to
  // populate (works from any section, unlike .servo-axis-card which is
  // Setup-only).
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const shell = document.querySelector('tether-shell') as
          (HTMLElement & { hub?: { servo?: { status?: unknown } } }) | null;
        return !!shell?.hub?.servo?.status;
      }),
    )
    .toBe(true);
}

test.describe('servo magician', () => {
  test('rail activity mounts the magician with all section nav', async ({ page }) => {
    await openServo(page);
    await expect(page.locator('.servo-magician')).toBeVisible();
    await expect(page.locator('.servo-nav-btn')).toHaveCount(7);
    // All seven sections are implemented — no milestone badges remain.
    await expect(page.locator('.servo-nav-btn.active')).toContainText('Machine setup');
    await expect(page.locator('.servo-nav-btn', { hasText: 'Compare runs' })).not.toContainText(
      'M6',
    );
    await expect(page.locator('.servo-nav-btn .servo-soon')).toHaveCount(0);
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

  test('tests section lists the catalog and validates a config', async ({ page }) => {
    await openServo(page);
    await connectAsAdmin(page);
    await page.locator('.servo-nav-btn', { hasText: 'Test library' }).click();
    // Catalog browser populated from machine.servo.tests.list.
    const items = page.locator('.servo-test-item');
    await expect(items.first()).toBeVisible({ timeout: 15_000 });
    await expect(items.filter({ hasText: 'Circle' }).first()).toBeVisible();
    // Generated param form for the default (first) spec.
    await expect(page.locator('.servo-param-grid .servo-field').first()).toBeVisible();
    // validate is lease-gated server-side — acquire first.
    const leaseBar = page.locator('servo-tests servo-lease-bar');
    const acquire = leaseBar.locator('button', { hasText: 'acquire lease' });
    if (await acquire.count()) await acquire.click();
    await expect(leaseBar).toContainText('control lease held', { timeout: 10_000 });
    // Dry-run validation renders the report.
    await page.locator('button', { hasText: 'Validate' }).click();
    await expect(page.locator('.servo-report')).toBeVisible({ timeout: 10_000 });
  });

  test('run a circle test end-to-end at low feed', async ({ page }) => {
    test.setTimeout(120_000);
    await openServo(page);
    await connectAsAdmin(page);
    await page.locator('.servo-nav-btn', { hasText: 'Test library' }).click();
    await expect(page.locator('.servo-test-item').first()).toBeVisible({ timeout: 15_000 });
    // Lease is required for arm/start — acquire via the section lease bar.
    const leaseBar = page.locator('servo-tests servo-lease-bar');
    const acquire = leaseBar.locator('button', { hasText: 'acquire lease' });
    if (await acquire.count()) await acquire.click();
    await expect(leaseBar).toContainText('control lease held', { timeout: 10_000 });

    // Pick the circle test and shrink it for the sim: r=8 mm, 300 mm/min
    // (5 mm/s), 1 rev ≈ 10 s of trajectory — trackable by the simulated PD
    // loop even with the example's Coulomb friction (≈2% torque adds
    // ~1.5 mm steady-state lag at this speed; faster feeds risk the
    // 5 mm following-error abort).
    // Axes {1,2}: the setup test above mutates axis-0 gearing on this
    // shared server, which would corrupt following error on axis 0.
    // Center X = -radius puts the path start at the origin — otherwise the
    // ideal jumps r mm instantly and trips the 5 mm following-error abort.
    await page.locator('.servo-test-item', { hasText: 'Circle' }).click();
    await page.locator('.servo-check', { hasText: 'axis0' }).locator('input').uncheck();
    await page.locator('.servo-check', { hasText: 'axis2' }).locator('input').check();
    const fields = page.locator('.servo-param-grid .servo-field');
    await fields.nth(0).locator('input').fill('8'); // radiusMm
    await fields.nth(1).locator('input').fill('300'); // feedMmMin
    await fields.nth(2).locator('input').fill('1'); // revolutions
    await fields.nth(5).locator('input').fill('-8'); // Center X (u-frame)
    await page.locator('button', { hasText: 'Run this test' }).click();

    // Deep-links to the Run section and auto-starts the armed config.
    await expect(page.locator('servo-run')).toBeVisible({ timeout: 10_000 });
    await expect(page.locator('.servo-state-badge')).toContainText('running', {
      timeout: 15_000,
    });

    // Run to completion — the sim seals the run and status reports it.
    await expect(page.locator('.servo-state-badge')).toContainText('completed', {
      timeout: 90_000,
    });
    await expect(page.locator('.servo-run-config')).toContainText('circle');

    // Live plots mounted VolcanoPlot canvases fed by the trace ring.
    const plots = page.locator('.servo-run-plots servo-vplot canvas');
    await expect(plots.first()).toBeVisible({ timeout: 15_000 });
    // The trace ring accumulated samples and at least one canvas has
    // painted content (2D fallback) or a live WebGPU surface.
    const drawn = await page.evaluate(() => {
      const shell = document.querySelector('tether-shell') as
        (HTMLElement & { hub?: { servo?: { trace?: unknown[] } } }) | null;
      const traceLen = shell?.hub?.servo?.trace?.length ?? 0;
      const canvases = [
        ...document.querySelectorAll<HTMLCanvasElement>('.servo-run-plots servo-vplot canvas'),
      ];
      let painted = 0;
      for (const c of canvases) {
        if (!c.width || !c.height) continue;
        const g = c.getContext('2d');
        if (!g) {
          painted++; // WebGPU canvas — can't readback, counts as live
          continue;
        }
        const d = g.getImageData(0, 0, c.width, c.height).data;
        for (let i = 3; i < d.length; i += 400) {
          if (d[i]! > 0) {
            painted++;
            break;
          }
        }
      }
      return { traceLen, painted };
    });
    expect(drawn.traceLen).toBeGreaterThan(0);
    expect(drawn.painted).toBeGreaterThan(0);
  });

  test('torque limit drives the sim into a stall freeze', async ({ page }) => {
    test.setTimeout(120_000);
    await openServo(page);
    await connectAsAdmin(page);
    await page.locator('.servo-nav-btn', { hasText: 'Test library' }).click();
    await expect(page.locator('.servo-test-item').first()).toBeVisible({ timeout: 15_000 });
    const leaseBar = page.locator('servo-tests servo-lease-bar');
    const acquire = leaseBar.locator('button', { hasText: 'acquire lease' });
    if (await acquire.count()) await acquire.click();
    await expect(leaseBar).toContainText('control lease held', { timeout: 10_000 });

    // Slow single-axis sinusoid on axis 1 (axis 0's gearing was mutated by
    // the setup test on this shared server). amplitude 2 mm @ 0.2 Hz →
    // peak speed ≈ 2.5 mm/s, ~20 s of trajectory — plenty of time to cut
    // the torque limit mid-run.
    await page.locator('.servo-test-item', { hasText: 'Sinusoid' }).click();
    await page.locator('.servo-check', { hasText: 'axis0' }).locator('input').uncheck();
    await page.locator('.servo-check', { hasText: 'axis1' }).locator('input').check();
    const fields = page.locator('.servo-param-grid .servo-field');
    await fields.nth(0).locator('input').fill('2'); // amplitudeMm
    await fields.nth(1).locator('input').fill('0.2'); // frequencyHz
    await fields.nth(2).locator('input').fill('4'); // cycles → 20 s
    await page.locator('button', { hasText: 'Run this test' }).click();

    await expect(page.locator('servo-run')).toBeVisible({ timeout: 10_000 });
    await expect(page.locator('.servo-state-badge')).toContainText('running', {
      timeout: 15_000,
    });

    // Drop axis-1 torque limit to 1% — below the sim's Coulomb friction
    // (≈2% rated), so the axis pins while torque stays saturated: the
    // stall detector freezes τ and the banner appears.
    const torqueAxis = page.locator('.servo-torque-axis').nth(1);
    await torqueAxis.locator('.servo-torque-num').fill('1');

    await expect(page.locator('.servo-frozen-banner')).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('.servo-state-badge')).toContainText('stall frozen', {
      timeout: 10_000,
    });

    // Clean up: abort the frozen run (restores torque limits server-side).
    await page.locator('button', { hasText: 'Abort' }).click();
    await expect(page.locator('.servo-state-badge')).toContainText('aborted', {
      timeout: 15_000,
    });
  });

  /** Arm + start a short single-axis sinusoid on axis 1 via the Tests UI. */
  async function runShortSinusoid(page: Page): Promise<void> {
    await page.locator('.servo-nav-btn', { hasText: 'Test library' }).click();
    await expect(page.locator('.servo-test-item').first()).toBeVisible({ timeout: 15_000 });
    await page.locator('.servo-test-item', { hasText: 'Sinusoid' }).click();
    // Exactly axis 1 — axis 0's gearing was mutated by the setup test on
    // this shared server.
    await page.locator('.servo-check', { hasText: 'axis0' }).locator('input').uncheck();
    await page.locator('.servo-check', { hasText: 'axis1' }).locator('input').check();
    await page.locator('.servo-check', { hasText: 'axis2' }).locator('input').uncheck();
    const fields = page.locator('.servo-param-grid .servo-field');
    await fields.nth(0).locator('input').fill('2'); // amplitudeMm
    await fields.nth(1).locator('input').fill('0.4'); // frequencyHz
    await fields.nth(2).locator('input').fill('2'); // cycles → 5 s
    await page.locator('button', { hasText: 'Run this test' }).click();
    await expect(page.locator('servo-run')).toBeVisible({ timeout: 10_000 });
    await expect(page.locator('.servo-state-badge')).toContainText('running', {
      timeout: 15_000,
    });
  }

  async function leaseForTests(page: Page): Promise<void> {
    const leaseBar = page.locator('servo-tests servo-lease-bar');
    const acquire = leaseBar.locator('button', { hasText: 'acquire lease' });
    if (await acquire.count()) await acquire.click();
    await expect(leaseBar).toContainText('control lease held', { timeout: 10_000 });
  }

  test('analysis lists runs and opens a sealed run', async ({ page }) => {
    test.setTimeout(60_000);
    await openServo(page);
    await connectAsAdmin(page);
    await page.locator('.servo-nav-btn', { hasText: 'Analysis' }).click();
    // Earlier specs sealed runs on this shared server — the list must show
    // them with end-state badges and a storage footer.
    const rows = page.locator('.servo-run-row');
    await expect(rows.first()).toBeVisible({ timeout: 15_000 });
    expect(await rows.count()).toBeGreaterThan(0);
    await expect(page.locator('.servo-storage-footer')).toContainText('runs');
    // Open the newest run: detail header + metrics + plots mount.
    await rows.first().click();
    await expect(page.locator('.servo-detail-head')).toContainText('run #', {
      timeout: 15_000,
    });
    await expect(page.locator('.servo-endbadge').first()).toBeVisible();
    // Export CSV/JSON/BIN buttons are offered once samples stream in.
    await expect(page.locator('button', { hasText: 'CSV' })).toBeVisible();
  });

  test('compare two runs at different overrides — delta vs export', async ({ page }) => {
    test.setTimeout(180_000);
    await openServo(page);
    await connectAsAdmin(page);
    await page.locator('.servo-nav-btn', { hasText: 'Test library' }).click();
    await expect(page.locator('.servo-test-item').first()).toBeVisible({ timeout: 15_000 });
    await leaseForTests(page);

    // Run A at the default 100% override.
    await runShortSinusoid(page);
    await page.evaluate(async () => {
      const shell = document.querySelector('tether-shell') as
        (HTMLElement & { hub?: { servo?: { overrideSet(f: number): Promise<unknown> } } }) | null;
      await shell?.hub?.servo?.overrideSet(1.0);
    });
    await expect(page.locator('.servo-state-badge')).toContainText('completed', {
      timeout: 60_000,
    });

    // Run B at 50% override — slower trajectory, different lag profile.
    await runShortSinusoid(page);
    await page.evaluate(async () => {
      const shell = document.querySelector('tether-shell') as
        (HTMLElement & { hub?: { servo?: { overrideSet(f: number): Promise<unknown> } } }) | null;
      await shell?.hub?.servo?.overrideSet(0.5);
    });
    await expect(page.locator('.servo-state-badge')).toContainText('completed', {
      timeout: 90_000,
    });

    // Identify the two newest run ids via the facade.
    const runIds = await page.evaluate(async () => {
      const shell = document.querySelector('tether-shell') as
        (HTMLElement & { hub?: { servo?: { runsList(): Promise<{ runId: number }[]> } } }) | null;
      const runs = (await shell?.hub?.servo?.runsList()) ?? [];
      return runs
        .map((r) => r.runId)
        .sort((a, b) => b - a)
        .slice(0, 2);
    });
    expect(runIds.length).toBe(2);
    const [newest, older] = runIds as [number, number];

    // Compute expected RMS lag per axis straight from the sealed export —
    // the same 144-byte rows the Analysis section decodes.
    const expected = await page.evaluate(async (ids) => {
      const shell = document.querySelector('tether-shell') as
        | (HTMLElement & {
            hub?: { servo?: { exportRun(id: number): Promise<Uint8Array> } };
          })
        | null;
      const servo = shell?.hub?.servo;
      const out: Record<number, Record<number, number>> = {};
      for (const id of ids) {
        const bytes = await servo!.exportRun(id);
        const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        const perAxis: Record<number, { sum: number; n: number }> = {};
        for (let o = 0; o + 144 <= bytes.length; o += 144) {
          for (let a = 0; a < 3; a++) {
            const v = dv.getFloat64(o + 112 + a * 8, true);
            if (!Number.isFinite(v)) continue;
            const e = (perAxis[a] ??= { sum: 0, n: 0 });
            e.sum += v * v;
            e.n++;
          }
        }
        out[id] = {};
        for (const [a, e] of Object.entries(perAxis))
          out[id]![Number(a)] = e.n ? Math.sqrt(e.sum / e.n) : NaN;
      }
      return out;
    }, runIds);

    // Compare section: pick exactly those two runs (baseline = first click).
    await page.locator('.servo-nav-btn', { hasText: 'Compare runs' }).click();
    await expect(page.locator('.servo-compare-picker .servo-run-row').first()).toBeVisible({
      timeout: 15_000,
    });
    // Click older first so newest is the delta target… actually baseline is
    // first-selected; order doesn't matter for value verification.
    await page.locator('.servo-compare-picker .servo-run-row', { hasText: `#${older}` }).click();
    await page.locator('.servo-compare-picker .servo-run-row', { hasText: `#${newest}` }).click();

    const table = page.locator('.servo-delta-table');
    await expect(table).toBeVisible({ timeout: 60_000 });

    // Every axisN.lagRmsMm row: both run cells must match the RMS computed
    // from the raw export (formatMetric prints 3 decimals below 10).
    const lagRows = table.locator('tr', {
      has: page.locator('td.servo-delta-key[title^="axis"][title$=".lagRmsMm"]'),
    });
    const rowCount = await lagRows.count();
    expect(rowCount).toBeGreaterThan(0);
    for (let i = 0; i < rowCount; i++) {
      const row = lagRows.nth(i);
      const key = await row.locator('td.servo-delta-key').getAttribute('title');
      const axis = Number(/^axis(\d)\./.exec(key ?? '')?.[1]);
      const texts = await row.locator('td').allTextContents();
      // cells: [key, runA, runB]
      const order = [older, newest];
      for (let c = 0; c < 2; c++) {
        const shown = parseFloat(texts[c + 1] ?? '');
        const want = expected[order[c]!]?.[axis] ?? NaN;
        expect(Number.isFinite(want), `no export data for ${key} run ${order[c]}`).toBe(true);
        expect(
          Math.abs(shown - want),
          `${key} run #${order[c]}: table=${shown} export-rms=${want}`,
        ).toBeLessThan(0.002);
      }
    }

    // The 50 % run must actually differ — otherwise the compare is vacuous.
    const rmsA = expected[older]?.[1];
    const rmsB = expected[newest]?.[1];
    if (Number.isFinite(rmsA) && Number.isFinite(rmsB))
      expect(Math.abs(rmsA - rmsB)).toBeGreaterThan(1e-4);
  });

  test('runs persist across a server restart', async ({ page }) => {
    test.skip(!existsSync(SERVO_EXAMPLE), 'servo example binary not built');
    test.setTimeout(90_000);

    // Baseline: run ids visible on the long-lived :8100 instance.
    await openServo(page, 'analysis');
    await connectAsAdmin(page);
    const idsBefore = await page.evaluate(async () => {
      const shell = document.querySelector('tether-shell') as
        (HTMLElement & { hub?: { servo?: { runsList(): Promise<{ runId: number }[]> } } }) | null;
      const runs = (await shell?.hub?.servo?.runsList()) ?? [];
      return runs.map((r) => r.runId).sort((a, b) => a - b);
    });

    // Second instance on :8101 sharing the same --servo-data-dir — its
    // RunStore recovers sealed runs from disk at startup.
    const { spawn } = await import('node:child_process');
    const child = spawn(SERVO_EXAMPLE, [
      '--port',
      '8101',
      '--web-root',
      DIST_DIR,
      '--axes',
      '3',
      '--servo-data-dir',
      SERVO_DATA_DIR,
    ]);
    try {
      await expect
        .poll(
          async () => {
            try {
              const res = await fetch('http://127.0.0.1:8101/');
              return res.ok;
            } catch {
              return false;
            }
          },
          { timeout: 15_000 },
        )
        .toBe(true);

      await openServo(page, 'analysis', 'http://127.0.0.1:8101/');
      // Reconnect the hub to the :8101 instance as engineer (the default
      // connect targets :8100 — connectAsAdmin's hardcoded URL would
      // silently switch back).
      await connectAsAdmin(page, 'ws://127.0.0.1:8101/tether-io?role=engineer');
      const rows = page.locator('.servo-run-row');
      await expect(rows.first()).toBeVisible({ timeout: 20_000 });
      const idsAfter = await page.evaluate(async () => {
        const shell = document.querySelector('tether-shell') as
          (HTMLElement & { hub?: { servo?: { runsList(): Promise<{ runId: number }[]> } } }) | null;
        const runs = (await shell?.hub?.servo?.runsList()) ?? [];
        return runs.map((r) => r.runId).sort((a, b) => a - b);
      });
      expect(idsAfter).toEqual(idsBefore);

      // And the recovered runs are openable — detail pane loads info.
      if (idsAfter.length) {
        await rows.first().click();
        await expect(page.locator('.servo-detail-head')).toContainText('run #', {
          timeout: 15_000,
        });
      }
    } finally {
      child.kill('SIGTERM');
    }
  });

  test('tune section analyzes a sealed run per axis', async ({ page }) => {
    test.setTimeout(90_000);
    await openServo(page);
    await connectAsAdmin(page);
    await page.locator('.servo-nav-btn', { hasText: 'Test library' }).click();
    await expect(page.locator('.servo-test-item').first()).toBeVisible({ timeout: 15_000 });
    await leaseForTests(page);
    // Seal a fresh single-axis run so the picker has known-good data.
    await runShortSinusoid(page);
    await expect(page.locator('.servo-state-badge')).toContainText('completed', {
      timeout: 30_000,
    });
    await page.locator('.servo-nav-btn', { hasText: 'Tuning' }).click();
    // Mounting refreshes the run list; newest sealed run is preselected.
    const runSelect = page.locator('.servo-tune-picker select').first();
    await expect(runSelect.locator('option').first()).not.toHaveText('— no runs —', {
      timeout: 15_000,
    });
    // The sinusoid only recorded axis 1.
    await page.locator('.servo-tune-picker select').nth(1).selectOption('1');
    await page.locator('button', { hasText: 'Analyze' }).click();
    const report = page.locator('.servo-tune-report');
    await expect(report).toBeVisible({ timeout: 30_000 });
    await expect(report).toContainText('Transport delay');
    await expect(report).toContainText('Friction fit');
    await expect(report).toContainText('Tracking assessment');
    await expect(report).toContainText('Dynamics / frequency');
    // Display-only disclaimer is shown.
    await expect(report).toContainText('Display-only');
  });

  test('analysis builds a workspace heatmap over sealed runs', async ({ page }) => {
    test.setTimeout(120_000);
    await openServo(page);
    await connectAsAdmin(page);
    await page.locator('.servo-nav-btn', { hasText: 'Test library' }).click();
    await expect(page.locator('.servo-test-item').first()).toBeVisible({ timeout: 15_000 });
    await leaseForTests(page);
    // Seal a fresh TWO-axis run on axes 1+2 (axis 0's gearing was mutated
    // by the setup test) — the YZ heatmap needs finite samples on both
    // plane axes; single-axis runs leave the other axis NaN.
    await page.locator('.servo-test-item', { hasText: 'Sinusoid' }).click();
    await page.locator('.servo-check', { hasText: 'axis0' }).locator('input').uncheck();
    await page.locator('.servo-check', { hasText: 'axis1' }).locator('input').check();
    await page.locator('.servo-check', { hasText: 'axis2' }).locator('input').check();
    const fields = page.locator('.servo-param-grid .servo-field');
    await fields.nth(0).locator('input').fill('2'); // amplitudeMm
    await fields.nth(1).locator('input').fill('0.4'); // frequencyHz
    await fields.nth(2).locator('input').fill('2'); // cycles → 5 s
    await page.locator('button', { hasText: 'Run this test' }).click();
    await expect(page.locator('servo-run')).toBeVisible({ timeout: 10_000 });
    await expect(page.locator('.servo-state-badge')).toContainText('running', {
      timeout: 15_000,
    });
    await expect(page.locator('.servo-state-badge')).toContainText('completed', {
      timeout: 30_000,
    });

    await page.locator('.servo-nav-btn', { hasText: 'Analysis' }).click();
    const card = page.locator('.servo-heatcard');
    await expect(card).toBeVisible({ timeout: 15_000 });
    // YZ plane — the fresh run moved axes 1+2; older retained runs may be
    // single-axis and leave a plane axis all-NaN.
    await card.locator('.servo-heat-controls select').nth(0).selectOption('2');
    const build = card.locator('button', { hasText: 'build heatmap' });
    await build.click();

    // Grid meta reports cells/samples/runs once heatmap.build returns.
    const meta = card.locator('.servo-heat-meta');
    await expect(meta).toBeVisible({ timeout: 30_000 });
    await expect(meta).toContainText('cells');
    await expect(meta).toContainText('samples');
    await expect(meta).toContainText('runs');
    // XY plane over axis-1-only data still yields a valid strip.
    await expect(meta).toContainText('valid cells');

    // The plot canvas mounts once the WASM bundle loads (WebGPU may be
    // unavailable headless — the element itself is the honest check).
    await expect(card.locator('.servo-heat-plot servo-vplot canvas')).toBeVisible({
      timeout: 30_000,
    });

    // Rebuild on a different metric — meta line must refresh to mm/s.
    await card.locator('.servo-heat-controls select').nth(1).selectOption('2');
    await build.click();
    await expect(meta).toContainText('mm/s', { timeout: 30_000 });
  });
});
