import { expect, test, type Page } from '@playwright/test';
import { execSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { act, edKind, newPou, openFreshIde, setStSource } from './plc-helpers';

/* Automatic-build UX verification: edits autosave and the debounced
   AutoBuildCtl compiles them on the serve backend without any manual
   check/build click. These tests never press the compile buttons —
   the chip MUST appear by itself. */
const tplcRoot = process.env.TPLC_ROOT ?? '..';
/* dedicated auto-rt backend used by the crash-recovery test — see
   playwright.config.ts. */
const AUTOBOOT_CTL = 'http://127.0.0.1:18091';
const hasRt =
  existsSync(`${tplcRoot}/build/tether-plc`) && existsSync(`${tplcRoot}/build/tplc-image`);

const chip = (page: Page) => page.locator('tether-plc-ide .plc-ckstat');

/** Poll until the automatic build of the CURRENT project sources has
    completed successfully — currentPackage() is only non-null when the
    cached artifact key exactly matches the live project. Unlike the
    green chip this distinguishes two consecutive successful builds. */
async function waitAutobuild(page: Page): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const ide = document.querySelector('tether-plc-ide') as any;
          return ide?.autoBuildCtl?.currentPackage() ? true : false;
        }),
      { timeout: 30_000 },
    )
    .toBe(true);
}

/** SIGKILL the auto-rt runtime on :18090 — a crash, not a shutdown.
    pgrep matches the serve process cmdline too (it carries the same
    --ctl path), so filter by /proc comm. */
function killAutoRuntime(): void {
  const pids = execSync('pgrep -f e2e-auto[.]ctl || true').toString().split('\n').filter(Boolean);
  let killed = 0;
  for (const pid of pids) {
    try {
      const comm = execSync(`cat /proc/${pid}/comm`).toString().trim();
      if (comm === 'tether-plc') {
        process.kill(Number(pid), 'SIGKILL');
        killed++;
      }
    } catch {
      /* process already gone */
    }
  }
  if (!killed) throw new Error('no tether-plc auto runtime found to kill');
}

test.describe('automatic builds', () => {
  test('blank project stays quiet; first POU builds without any click', async ({ page }) => {
    await openFreshIde(page);

    /* a blank canvas has no program — the autobuilder must skip it
       rather than flash `no PROGRAM found` noise. Budget covers the
       initial schedule + a full compile round-trip. */
    await page.waitForTimeout(5_000);
    await expect(chip(page)).toHaveCount(0);

    /* creating a program POU autosaves → debounced server build →
       the status chip appears with no manual compile action */
    await newPou(page, 'program');
    await expect(chip(page)).toContainText('build ✓', { timeout: 30_000 });
  });

  test('source edits rebuild automatically; errors do not snap the dock open', async ({ page }) => {
    await openFreshIde(page);
    await newPou(page, 'program');
    await edKind(page, 'ST');
    await page.waitForSelector('st-editor .cm-content', { timeout: 15_000 });

    await setStSource(page, 'PROGRAM POU1\nVAR r : LREAL; END_VAR\nr := 1.5;\nEND_PROGRAM\n');
    await expect(chip(page)).toContainText('build ✓', { timeout: 30_000 });

    /* break the source — the chip must turn red by itself, and the
       diagnostics count reaches the Problems tab label… */
    await setStSource(page, 'PROGRAM POU1\nVAR\nBROKEN := ;\nEND_PROGRAM\n');
    await expect(chip(page)).toContainText('build ✗', { timeout: 30_000 });
    await expect(
      page.locator('tether-plc-ide .plc-dock-tab', { hasText: 'Problems (' }),
    ).toBeVisible({ timeout: 15_000 });

    /* …but the dock must NOT snap open while the user is typing:
       the body only renders when dockOpen is set. */
    await expect(page.locator('tether-plc-ide .plc-dock-body')).toHaveCount(0);

    /* fixing the source recovers to green — still no clicks */
    await setStSource(page, 'PROGRAM POU1\nVAR r : LREAL; END_VAR\nr := 2.5;\nEND_PROGRAM\n');
    await expect(chip(page)).toContainText('build ✓', { timeout: 30_000 });
  });

  test('library references resolve through the backend during autobuild', async ({ page }) => {
    await openFreshIde(page);
    await newPou(page, 'program');
    await edKind(page, 'ST');
    await page.waitForSelector('st-editor .cm-content', { timeout: 15_000 });

    /* reference a catalog FB without attaching its source — the serve
       backend autoresolves it from --libdir. This is the path that
       makes iterative autobuilds cheap (binary library objects). */
    await setStSource(page, 'PROGRAM POU1\nVAR\n  pid : FB_AtcPid;\nEND_VAR\nEND_PROGRAM\n');
    await expect(chip(page)).toContainText('build ✓', { timeout: 60_000 });
  });

  test('auto-runtime bootstraps RUNNING — the supervisor starts the program', async ({ page }) => {
    test.skip(!hasRt, 'needs build/tether-plc + build/tplc-image');
    await openFreshIde(page, AUTOBOOT_CTL);
    await newPou(page, 'program');

    /* the automatic build completes → last_pkg stashed → the
       supervisor spawns tether-plc itself and the program boots
       running (serve no longer injects --stopped). */
    await expect(chip(page)).toContainText('build ✓', { timeout: 60_000 });
    await act(page, 'Debug');

    const runstate = page.locator('.plc-runstate');
    await expect(runstate).toContainText('running', { timeout: 90_000 });

    /* and it must STAY running — give the supervisor several of its
       tick cycles to prove the boot is stable. */
    await page.waitForTimeout(6_000);
    await expect(runstate).toContainText('running');
  });

  test('crash recovery boots the frozen DEPLOYED package, not a newer undeployed autobuild', async ({
    page,
  }) => {
    test.skip(!hasRt, 'needs build/tether-plc + build/tplc-image');
    await openFreshIde(page, 'http://127.0.0.1:18090');
    await newPou(page, 'program');
    await edKind(page, 'ST');
    await page.waitForSelector('st-editor .cm-content', { timeout: 15_000 });

    /* v1: deploy PROGRAM POU1 explicitly */
    await setStSource(page, 'PROGRAM POU1\nVAR r : LREAL; END_VAR\nr := 1.5;\nEND_PROGRAM\n');
    await waitAutobuild(page);
    await act(page, 'Debug');
    await page.locator('button', { hasText: 'restart' }).click();
    /* :18090 may still run a program from another spec — accept the
       state-reset confirm if it appears */
    const ok = page.locator('.plc-confirm-ok');
    try {
      await ok.waitFor({ state: 'visible', timeout: 3_000 });
      await ok.click();
    } catch {
      /* nothing was running */
    }
    const runstate = page.locator('.plc-runstate');
    await expect(runstate).toContainText('running', { timeout: 90_000 });
    const progLine = page.locator('.plc-runbar .plc-dim').first();
    await expect(progLine).toContainText('POU1');

    /* v2: valid but DIFFERENT program — automatic build compiles it
       (last_pkg advances), yet it is never deployed. The rename makes
       the booted package identifiable in the run header. */
    await act(page, 'Program');
    await page.waitForSelector('st-editor .cm-content', { timeout: 15_000 });
    await setStSource(page, 'PROGRAM CrashEdit\nVAR r : LREAL; END_VAR\nr := 9.9;\nEND_PROGRAM\n');
    await waitAutobuild(page);

    /* crash the runtime — the supervisor must restart it from the
       frozen deployed artifact (POU1), not the automatic v2 build */
    killAutoRuntime();
    await act(page, 'Debug');
    await expect(runstate).toContainText('running', { timeout: 90_000 });
    await expect(progLine).toContainText('POU1', { timeout: 30_000 });
    await expect(progLine).not.toContainText('CrashEdit');

    /* authoritative check straight from the runtime's ctl channel —
       the UI header could in principle be a stale cache, this cannot.
       A dead supervisor would also fail here (no ctl listener). */
    const tplc = `${tplcRoot}/compiler/target/debug/tplc`;
    const prog = execSync(`${tplc} ctl ${tplcRoot}/build/.e2e-auto.ctl prog`).toString();
    expect(prog).toContain('POU1');
    expect(prog).toContain('running');
    expect(prog).not.toContain('CrashEdit');
  });
});
