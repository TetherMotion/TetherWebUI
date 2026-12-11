import { readFileSync } from 'node:fs';
import { type Locator, expect, test, type Page } from '@playwright/test';
import {
  act,
  edKind,
  block,
  connectDashboard,
  dragWire,
  freshPlcProject,
  newPou,
  openPou,
  openBlockLibrary,
  openFreshIde,
  openPlcIde,
  paletteItem,
  pane,
  pin,
  projectJson,
  setStSource,
} from './plc-helpers';

/**
 * Live-runtime E2E: e2e/live-stack.sh runs a real tether-plc (pre-deployed
 * LiveDemo package, free-running counter) behind `tplc serve` on :8090.
 * These tests drive the IDE's Deploy pane so every button is a real ctl
 * round-trip: PROG_STATUS, PROG_START/STOP, TASK_SUSPEND/RESUME/STEP,
 * DEPLOY_BEGIN/CHUNK/COMMIT.
 *
 * The stack is only spawned when tether-plc + tplc-image + tplcc exist;
 * the beforeAll health probe skips the file otherwise. Tests are
 * name-agnostic and leave the program running so repeated runs against a
 * reused stack stay green (a previous run may have deployed POU1).
 */
const LIVE_CTL = 'http://127.0.0.1:8090';

let liveUp = false;
test.beforeAll(async () => {
  liveUp = await fetch(`${LIVE_CTL}/health`)
    .then((r) => r.ok)
    .catch(() => false);
});
test.beforeEach(async ({ page }) => {
  test.skip(!liveUp, 'live tether-plc stack not running (e2e/live-stack.sh)');
  /* deploys against a RUNNING program now confirm state-loss, and
     shadow promote confirms too — these tests exercise the actions
     themselves, so accept every dialog */
  page.on('dialog', (d) => void d.accept());
});

/** progTable heading: `program <name>` + state/cycles dim span. */
function progHead(page: Page) {
  return page.locator('.tile-scroll > h4').filter({ hasText: 'program ' });
}
/** the task table directly following the program heading */
function progTable(page: Page) {
  return progHead(page).locator('xpath=following-sibling::table[1]');
}
async function cyclesOf(page: Page): Promise<bigint> {
  const text = await progHead(page).locator('.plc-dim').textContent();
  const m = /(\d+)\s+cycles/.exec(text ?? '');
  if (!m) throw new Error(`no cycles in status text: ${text}`);
  return BigInt(m[1]);
}
const refresh = (page: Page) =>
  page.locator('.plc-ctlbar button', { hasText: 'refresh' }).click();
/** poll-refresh until the program cycle counter moves past `prev` */
async function cyclesAdvance(page: Page, prev: bigint): Promise<void> {
  await expect
    .poll(
      async () => {
        await refresh(page);
        return cyclesOf(page);
      },
      { timeout: 15_000, intervals: [300, 600, 1000] },
    )
    .toBeGreaterThan(prev);
}
const progOps = (page: Page, name: string) =>
  /* accessible-name match: 'restart' contains 'start' as a substring,
     and raw textContent keeps template whitespace */
  page.locator('.plc-runbar').getByRole('button', { name, exact: true });

/** accept the IDE's modal confirm if it appears — the IDE uses in-app
    modals, not native dialogs */
async function acceptConfirmIfShown(page: Page, timeout = 3000): Promise<void> {
  const ok = page.locator('.plc-confirm-ok');
  try {
    await ok.waitFor({ state: 'visible', timeout });
    await ok.click();
  } catch {
    /* no confirm needed — nothing was running yet */
  }
}

/** click an action that may open the modal confirm (deploy over a running
    program, shadow promote, template apply) and accept the modal */
async function clickAndConfirm(page: Page, loc: ReturnType<typeof progOps> | Locator): Promise<void> {
  await loc.click();
  await acceptConfirmIfShown(page);
}

/** open the IDE on Deploy with a program reported running (starts it if a
    previous test/run left it stopped) */
async function openDeploy(page: Page): Promise<void> {
  await openFreshIde(page, LIVE_CTL);
  await act(page, 'Debug'); await pane(page, 'Run');
  await expect(page.locator('.plc-ctlbar')).toContainText('connected', {
    timeout: 15_000,
  });
  await expect(progHead(page)).toBeVisible({ timeout: 15_000 });
  if ((await progHead(page).textContent())?.includes('stopped')) {
    await progOps(page, 'start').click();
    await expect(progHead(page)).toContainText('running', { timeout: 10_000 });
  }
}

test.describe('TetherPLC IDE — live runtime', () => {
  /* these are wall-clock integration tests: real timers ramp in real
     time and ws streams pump at 10 Hz against a live runtime, so a
     loaded machine can starve a delivery that passes in isolation.
     One retry is the honest budget for that — deterministic specs
     stay strict. */
  test.describe.configure({ retries: 1 });

  test('deploy pane shows the real running program; stop/start toggle it', async ({
    page,
  }) => {
    await openDeploy(page);
    await expect(progHead(page)).toContainText('running');
    // proto-v2+ status surfaces the program-set epoch
    await expect(progHead(page).locator('.plc-dim')).toContainText('epoch');
    // v2 metadata line: deploy timestamp (LiveDemo was deployed at boot)
    await expect(page.locator('.plc-progmeta')).toContainText('deployed');

    // cycles must advance — proof the scan loop is live, not a cached reply
    const c1 = await cyclesOf(page);
    await cyclesAdvance(page, c1);

    // real PROG_STOP: state flips and cycles freeze
    await progOps(page, 'stop').click();
    await expect(progHead(page)).toContainText('stopped', { timeout: 10_000 });
    const frozen = await cyclesOf(page);
    await page.waitForTimeout(600);
    await refresh(page);
    expect(await cyclesOf(page)).toBe(frozen);

    // PROG_START resumes the scan loop
    await progOps(page, 'start').click();
    await expect(progHead(page)).toContainText('running', { timeout: 10_000 });
    await cyclesAdvance(page, frozen);
  });

  test('task suspend / step / resume drive the real scheduler', async ({ page }) => {
    await openDeploy(page);

    const table = progTable(page);
    const suspendBtn = table.locator('button', { hasText: 'suspend' }).first();
    test.skip(!(await suspendBtn.count()), 'program exposes no tasks');

    await suspendBtn.click();
    await expect(table.locator('tbody tr').first().locator('td').nth(1)).toHaveText(
      'susp',
      { timeout: 10_000 },
    );

    // single-step while suspended bumps the run counter (col 3 = runs)
    const runsCell = table.locator('tbody tr').first().locator('td').nth(3);
    const before = await runsCell.textContent();
    await table.locator('button', { hasText: 'step', exact: true }).first().click();
    await page.waitForTimeout(300);
    await refresh(page);
    expect(await runsCell.textContent()).not.toBe(before);

    await table.locator('button', { hasText: 'resume' }).first().click();
    await expect(
      table.locator('tbody tr').first().locator('td').nth(1),
    ).not.toHaveText('susp', { timeout: 10_000 });
    await expect(progHead(page)).toContainText('running');
  });

  test('LD rung: contact-TON-coil chain deploys and times live', async ({
    page,
  }) => {
    /* full ladder flow: place contact/box/coil in one rung — the editor
       wires the series chain, declares the BOOL vars and compiles the
       box as kind=fb — deploy, drive the contact over the catalog and
       watch the coil follow the timer. */
    await freshPlcProject(page, LIVE_CTL);
    await connectDashboard(page, 'operator', 'ws://127.0.0.1:8090/tether-io');
    await openPlcIde(page);
    await newPou(page, 'program');
    await edKind(page, 'FBD');
    await page.locator('button', { hasText: '+ ld' }).click();
    await expect(page.locator('ld-canvas')).toBeVisible();

    /* place the rung in canvas units through the same placeBlock path
       clicks take — pixel placement is unsound here because the svg
       height adapts to rung count, so the pixel→canvas transform
       shifts under the test as content grows. contact left, TON box
       middle, coil right, one rung row. */
    await page.evaluate(() => {
      const el = document.querySelector('ld-canvas') as any;
      el.tool = 'no';
      el.placeBlock(56, 168);
      el.tool = 'box';
      el.boxType = 'TON';
      el.placeBlock(224, 168);
      el.tool = 'coil';
      el.placeBlock(392, 168);
    });

    /* the series chain and auto declarations must land in the model */
    await expect
      .poll(async () => {
        const p = await projectJson(page);
        const net = p.fbd.pous.flatMap((q: any) => q.networks).find((n: any) => n.kind === 'ld');
        return net?.wires?.length ?? 0;
      })
      .toBeGreaterThanOrEqual(2);
    let proj = await projectJson(page);
    let net = proj.fbd.pous.flatMap((q: any) => q.networks).find((n: any) => n.kind === 'ld');
    const fb = net.blocks.find((b: any) => b.kind === 'fb');
    expect(fb.type_ref).toBe('TON');
    expect(fb.instance).toBeTruthy();
    const contact = net.blocks.find((b: any) => b.role === 'in');
    const coil = net.blocks.find((b: any) => b.role === 'out');
    const pou1 = proj.fbd.pous.find((p: any) => p.name === 'POU1') ?? proj.fbd.pous[0];
    for (const nm of [contact.name, coil.name]) {
      expect(
        pou1.interface.some((v: any) => v.name === nm && v.type === 'BOOL'),
      ).toBe(true);
    }

    /* select the box and give the timer a real PT through the strip */
    await page.evaluate(() => {
      const el = document.querySelector('ld-canvas') as any;
      const fb = el.net?.blocks.find((b: any) => b.kind === 'fb');
      el.selIds = new Set([fb.id]);
      el.requestUpdate();
    });
    const ptIn = page.locator('ld-canvas .ld-paramin').first();
    await expect(ptIn).toHaveCount(1);
    await ptIn.fill('T#400ms');
    await ptIn.evaluate((e: any) => e.dispatchEvent(new Event('change')));

    /* deploy */
    await act(page, 'Debug');
    await pane(page, 'Run');
    await clickAndConfirm(page, progOps(page, 'restart'));
    await expect(page.locator('.plc-status')).toContainText('deployed', {
      timeout: 60_000,
    });

    /* drive the contact over the catalog: coil must stay off before
       PT elapses, follow after, and drop on release — proving the FB
       body scans unconditionally (a gated timer could never reset) */
    await act(page, 'Debug');
    await pane(page, 'Watch');
    const crow = page.locator('tr', { hasText: `plc.POU1.${contact.name}` });
    const qrow = page.locator('tr', { hasText: `plc.POU1.${coil.name}` });
    await expect(qrow).toHaveCount(1, { timeout: 45_000 });
    const qval = qrow.locator('td').nth(2);
    await expect(qval).toHaveText(/false|0/i, { timeout: 20_000 });

    await crow.locator('.plc-force-in').fill('true');
    await crow.locator('button', { hasText: 'set' }).click();
    await expect(qval).toHaveText(/true|1/i, { timeout: 10_000 });
    await crow.locator('.plc-force-in').fill('false');
    await crow.locator('button', { hasText: 'set' }).click();
    await expect(qval).toHaveText(/false|0/i, { timeout: 10_000 });
  });

  test('source breakpoints: multi-program packages qualify PROGRAM.var', async ({
    page,
  }) => {
    /* two scanning programs — the symmap qualifies every var POU.var,
       so a bare changed(cnt) arm would fail 410. The IDE must probe
       the qualified spelling and arm with it. */
    await freshPlcProject(page, LIVE_CTL);
    await connectDashboard(page, 'operator', 'ws://127.0.0.1:8090/tether-io');
    await openPlcIde(page);
    await newPou(page, 'program');
    await edKind(page, 'ST');
    await setStSource(
      page,
      'PROGRAM POU1\nVAR\n    cnt : DINT := 0;\nEND_VAR\ncnt := cnt + 1;\nEND_PROGRAM',
    );
    await newPou(page, 'program');
    await edKind(page, 'ST');
    await setStSource(
      page,
      'PROGRAM POU2\nVAR\n    cnt : DINT := 0;\nEND_VAR\ncnt := cnt + 2;\nEND_PROGRAM',
    );
    await act(page, 'Debug');
    await pane(page, 'Run');
    await clickAndConfirm(page, progOps(page, 'restart'));
    await expect(page.locator('.plc-status')).toContainText('deployed', {
      timeout: 60_000,
    });

    /* the deploy proves both programs bound and scanned — verify the
       qualified catalog keys exist before trusting the breakpoint */
    await act(page, 'Debug');
    await pane(page, 'Watch');
    await expect(page.locator('tr', { hasText: 'plc.POU2.cnt' })).toHaveCount(1, {
      timeout: 45_000,
    });

    /* arm on POU2's increment line — must derive the qualified path */
    await act(page, 'Program');
    await openPou(page, 'POU2');
    await edKind(page, 'ST');
    const line = page.locator('.cm-line', { hasText: 'cnt := cnt + 2' }).first();
    await expect(line).toHaveCount(1, { timeout: 10_000 });
    const gutters = page.locator('.cm-gutters').first();
    const lb = await line.boundingBox();
    const gb = await gutters.boundingBox();
    if (!lb || !gb) throw new Error('editor geometry missing');
    await page.mouse.click(gb.x + 6, lb.y + lb.height / 2);
    await expect(page.locator('.st-bp-armed')).toHaveCount(1, { timeout: 10_000 });
    /* hit names the qualified path — proof the probe resolved
       POU2.cnt rather than failing on bare cnt */
    await expect(page.locator('.plc-status')).toContainText('breakpoint hit: POU2 line 5', {
      timeout: 20_000,
    });

    /* cleanup: clear all breakpoints and resume the task */
    await act(page, 'Debug');
    await pane(page, 'Tasks');
    const clearAll = page.locator('button', { hasText: 'clear all' });
    if (await clearAll.count()) await clearAll.first().click();
    await act(page, 'Debug');
    await pane(page, 'Run');
    const resumeBtn = progTable(page).locator('button', { hasText: 'resume' }).first();
    if (await resumeBtn.count()) await resumeBtn.click();
  });

  test('source breakpoints: gutter click arms, hit suspends the task', async ({
    page,
  }) => {
    /* full source-level flow: write ST, deploy, click the editor gutter
       on the counter line — the IDE derives changed(cnt), arms it as an
       expr trigger, and the hit suspends the scan task. */
    await freshPlcProject(page, LIVE_CTL);
    await connectDashboard(page, 'operator', 'ws://127.0.0.1:8090/tether-io');
    await openPlcIde(page);
    await newPou(page, 'program');
    await edKind(page, 'ST');
    await setStSource(
      page,
      'PROGRAM POU1\nVAR\n    cnt : DINT := 0;\nEND_VAR\ncnt := cnt + 1;\nEND_PROGRAM',
    );
    await act(page, 'Debug');
    await pane(page, 'Run');
    await clickAndConfirm(page, progOps(page, 'restart'));
    await expect(page.locator('.plc-status')).toContainText('deployed', {
      timeout: 60_000,
    });

    /* back to the ST editor — the tab persists across activities */
    await act(page, 'Program');
    const line = page.locator('.cm-line', { hasText: 'cnt := cnt + 1' }).first();
    await expect(line).toHaveCount(1, { timeout: 10_000 });
    const gutters = page.locator('.cm-gutters').first();
    const lb = await line.boundingBox();
    const gb = await gutters.boundingBox();
    if (!lb || !gb) throw new Error('editor geometry missing');
    /* click inside the breakpoint gutter strip at the line's height */
    await page.mouse.click(gb.x + 6, lb.y + lb.height / 2);
    /* cnt increments every scan, so the hit flash overrides the arm
       flash within milliseconds — the marker proves the armed state,
       the hit flash proves the trigger fired */
    await expect(page.locator('.st-bp-armed')).toHaveCount(1, { timeout: 10_000 });
    await expect(page.locator('.plc-status')).toContainText('breakpoint hit: POU1 line 5', {
      timeout: 20_000,
    });

    /* the hit leaves the task suspended — the persistent toolbar chip
       must warn (a stopped scan means the PLC is not controlling) and
       offer resume */
    const chip = page.locator('.plc-suspchip');
    await expect(chip).toHaveCount(1, { timeout: 15_000 });
    await expect(chip).toContainText('suspended');

    /* cleanup: clear all breakpoints and resume the task */
    await act(page, 'Debug');
    await pane(page, 'Tasks');
    const clearAll = page.locator('button', { hasText: 'clear all' });
    if (await clearAll.count()) await clearAll.first().click();
    await act(page, 'Debug');
    await pane(page, 'Run');
    const resumeBtn = progTable(page).locator('button', { hasText: 'resume' }).first();
    if (await resumeBtn.count()) await resumeBtn.click();
  });

  test('source breakpoints: shift-click opens the custom expression dialog', async ({
    page,
  }) => {
    await freshPlcProject(page, LIVE_CTL);
    await connectDashboard(page, 'operator', 'ws://127.0.0.1:8090/tether-io');
    await openPlcIde(page);
    await newPou(page, 'program');
    await edKind(page, 'ST');
    await setStSource(
      page,
      'PROGRAM POU1\nVAR\n    cnt : DINT := 0;\nEND_VAR\ncnt := cnt + 1;\nEND_PROGRAM',
    );

    const line = page.locator('.cm-line', { hasText: 'cnt := cnt + 1' }).first();
    await expect(line).toHaveCount(1, { timeout: 10_000 });
    const gb = await page.locator('.cm-gutters').first().boundingBox();
    const lb = await line.boundingBox();
    if (!lb || !gb) throw new Error('editor geometry missing');
    /* shift-click: the input dialog opens with the derived expression */
    await page.keyboard.down('Shift');
    await page.mouse.click(gb.x + 6, lb.y + lb.height / 2);
    await page.keyboard.up('Shift');
    const dlgInput = page.locator('.plc-inputdlg-in');
    await expect(dlgInput).toHaveCount(1, { timeout: 10_000 });
    await expect(dlgInput).toHaveValue('changed(cnt)');
    /* edit to a condition that never turns true, then cancel instead —
       arming is covered by the other test; here we verify the dialog
       contract (escape closes, no breakpoint defined) */
    await page.keyboard.press('Escape');
    await expect(dlgInput).toHaveCount(0);
    await expect(page.locator('.st-bp-armed')).toHaveCount(0);
    await expect(page.locator('.st-bp-idle')).toHaveCount(0);
  });

  test('restart deploys the project package to the live runtime', async ({
    page,
  }) => {
    await openFreshIde(page, LIVE_CTL);

    // real program through the ST pane: POU1.st must declare PROGRAM POU1
    await newPou(page, 'program');
    await edKind(page, 'ST');
    await setStSource(
      page,
      [
        'PROGRAM POU1',
        'VAR',
        '    cnt : DINT := 0;',
        'END_VAR',
        'cnt := cnt + 1;',
        'END_PROGRAM',
      ].join('\n'),
    );

    await act(page, 'Debug'); await pane(page, 'Run');
    await clickAndConfirm(page, progOps(page, 'restart'));
    await expect(page.locator('.plc-status')).toContainText('deployed', {
      timeout: 60_000,
    });

    // the runtime now reports the deployed program, running — leave it
    // running so a reused stack stays green for the other specs
    await expect(progHead(page)).toContainText('POU1', { timeout: 15_000 });
    await expect(progHead(page)).toContainText('running', { timeout: 15_000 });
    if ((await progHead(page).textContent())?.includes('stopped')) {
      await progOps(page, 'start').click();
      await expect(progHead(page)).toContainText('running', { timeout: 10_000 });
    }
    const c1 = await cyclesOf(page);
    await cyclesAdvance(page, c1);
  });

  test('debug plane: resolve/read/force drive live program memory', async ({
    page,
  }) => {
    await openDeploy(page);
    await pane(page, 'Tasks');

    /* debugCard = the .plc-ops containing the symbol input */
    const dbgOps = page.locator('.plc-ops', {
      has: page.locator('input[placeholder*="symbol name"]'),
    });
    await expect(dbgOps).toBeVisible({ timeout: 15_000 });

    // resolve 'cnt' — LiveDemo's DINT counter at blob offset 0
    await dbgOps.locator('input[placeholder*="symbol name"]').fill('cnt');
    await dbgOps.locator('button', { hasText: 'resolve' }).click();
    await expect(dbgOps).toContainText('4B at offset', { timeout: 10_000 });

    /* first .plc-dbg-hex is the symbol read-out (a second one exists
       for trace lines further down the card) */
    const hexOut = page.locator('.plc-dbg-hex').first();
    const hexText = () => hexOut.textContent().then((t) => (t ?? '').trim());
    const clickRead = () =>
      dbgOps.locator('button', { hasText: 'read', exact: true }).click();

    // the counter ticks every scan — two reads must differ. Wait for the
    // rendered text to actually change: toHaveText alone returns
    // immediately on the previous value.
    await clickRead();
    await expect(hexOut).toHaveText(/^[0-9a-f]{2}( [0-9a-f]{2})*$/, {
      timeout: 10_000,
    });
    const r1 = await hexText();
    await page.waitForTimeout(300);
    await clickRead();
    await expect.poll(hexText, { timeout: 10_000 }).not.toBe(r1);
    expect(await hexText()).not.toBe(r1);

    // force cnt := 0 — the image byte is pinned against the program's
    // cnt := cnt + 1 write, so reads keep returning 00 00 00 00
    await dbgOps.locator('input[placeholder*="07000000"]').fill('00000000');
    await dbgOps.locator('button', { hasText: 'force' }).click();
    await expect(page.locator('.plc-force-tag').first()).toContainText('00000000', {
      timeout: 10_000,
    });
    await page.waitForTimeout(300);
    await clickRead();
    await page.waitForTimeout(200);
    expect(await hexText()).toBe('00 00 00 00');
    await page.waitForTimeout(300);
    await clickRead();
    await page.waitForTimeout(200);
    expect(await hexText()).toBe('00 00 00 00');

    // clear all → the program owns the byte again; the counter resumes
    await page.locator('.plc-forces button', { hasText: 'clear all' }).click();
    await page.waitForTimeout(300);
    await clickRead();
    await expect.poll(hexText, { timeout: 10_000 }).not.toBe('00 00 00 00');
  });

  test('debug watch channel: staged item streams live memory at 10 Hz', async ({
    page,
  }) => {
    await openDeploy(page);
    await pane(page, 'Tasks');

    /* drop watch sets a previous (crashed) run may have left registered —
       handles persist on the runtime across browser sessions */
    const watchTags = page.locator('.plc-force-tag', { hasText: 'watch h' });
    for (let i = 0; i < 8 && (await watchTags.count()) > 0; i++) {
      await watchTags
        .first()
        .locator('button', { hasText: '×' })
        .click();
      await page.waitForTimeout(300);
    }

    const dbgOps = page.locator('.plc-ops', {
      has: page.locator('input[placeholder*="symbol name"]'),
    });
    await dbgOps.locator('input[placeholder*="symbol name"]').fill('cnt');
    await dbgOps.locator('button', { hasText: 'resolve' }).click();
    await expect(dbgOps).toContainText('4B at offset', { timeout: 10_000 });

    // stage cnt as a watch item, then register the set on the runtime
    await dbgOps.locator('button', { hasText: '+ watch' }).click();
    const staged = page.locator('.plc-forces', { hasText: 'watch items' });
    await expect(staged).toContainText('cnt', { timeout: 5_000 });
    await staged.locator('button', { hasText: 'add watch' }).click();

    // refreshCtl re-lists DBG_WATCH_LIST → the watch tag renders
    const tag = page.locator('.plc-force-tag', { hasText: 'watch h' });
    await expect(tag).toHaveCount(1, { timeout: 10_000 });
    await expect(tag).toContainText('1×4B', { timeout: 5_000 });

    // one-shot read → the 4-byte DINT as 8 hex nibbles
    await tag.locator('button', { hasText: 'get' }).click();
    await expect(tag).toContainText(/=[0-9a-f]{8}/, { timeout: 10_000 });

    // stream at 10 Hz — cnt increments every scan, so the streamed =hex
    // rendered from DBG_WATCH events must keep changing
    await tag.locator('button', { hasText: 'stream' }).click();
    await expect(tag).toContainText('10Hz', { timeout: 10_000 });
    const streamed = () => tag.textContent();
    const s1 = await streamed();
    await expect
      .poll(streamed, { timeout: 15_000, intervals: [300, 600, 1000] })
      .not.toBe(s1);

    // stop streaming and remove the watch — leaves the runtime clean
    await tag.locator('button', { hasText: 'stop' }).click();
    await expect(tag.locator('button', { hasText: 'stream' })).toHaveCount(1, {
      timeout: 5_000,
    });
    await tag.locator('button', { hasText: '×' }).click();
    await expect(tag).toHaveCount(0, { timeout: 10_000 });
  });

  test('live catalog: plc.* program values stream into the watch pane', async ({
    page,
  }) => {
    /* the dashboard's data connection goes to the live backend's
       /tether-io WebSocket → tplc-io → ctl.sock, so hub.params/signals
       are the runtime's real plc.* catalog, not the simulator's */
    await freshPlcProject(page, LIVE_CTL);
    await connectDashboard(page, 'operator', 'ws://127.0.0.1:8090/tether-io');
    await openPlcIde(page);
    await act(page, 'Debug'); await pane(page, 'Watch');

    // the active program's DINT counter (LiveDemo.cnt, or POU1.cnt when
    // an earlier test's restart swapped the program) increments
    // every scan — the row must appear and its value must keep changing
    const row = page.locator('tr', { hasText: /plc\.\w+\.cnt/ });
    await expect(row).toHaveCount(1, { timeout: 30_000 });
    const val = row.locator('td').nth(2);
    await expect(val).not.toHaveText('—', { timeout: 15_000 });
    const v1 = await val.textContent();
    await expect
      .poll(() => val.textContent(), { timeout: 15_000, intervals: [400, 800] })
      .not.toBe(v1);
  });

  test('deploy rebuilds the live catalog: new program vars appear in watch', async ({
    page,
  }) => {
    await freshPlcProject(page, LIVE_CTL);
    await connectDashboard(page, 'operator', 'ws://127.0.0.1:8090/tether-io');
    await openPlcIde(page);

    // ship POU1 (cnt counter) to the runtime — the epoch bump makes
    // tplc-io rebuild its registry, dropping the WS bridge's TCP leg;
    // the dashboard reconnects and re-lists the catalog
    await newPou(page, 'program');
    await edKind(page, 'ST');
    await setStSource(
      page,
      'PROGRAM POU1\nVAR\n    cnt : DINT := 0;\nEND_VAR\ncnt := cnt + 1;\nEND_PROGRAM',
    );
    await act(page, 'Debug'); await pane(page, 'Run');
    await clickAndConfirm(page, progOps(page, 'restart'));
    await expect(page.locator('.plc-status')).toContainText('deployed', {
      timeout: 60_000,
    });

    await act(page, 'Debug'); await pane(page, 'Watch');
    const row = page.locator('tr', { hasText: 'plc.POU1.cnt' });
    await expect(row).toHaveCount(1, { timeout: 45_000 });
    await expect(row.locator('td').nth(2)).not.toHaveText('—', {
      timeout: 20_000,
    });
  });

  test('catalog write: watch-pane set drives live program memory', async ({
    page,
  }) => {
    /* setpoint is never assigned by the program, so a catalog write
       must persist and read back — exercises setParameter → tplc-io
       ParamEntry.writeFn → TPLC_OP_DBG_WRITE end to end. */
    await freshPlcProject(page, LIVE_CTL);
    await connectDashboard(page, 'operator', 'ws://127.0.0.1:8090/tether-io');
    await openPlcIde(page);

    await newPou(page, 'program');
    await edKind(page, 'ST');
    await setStSource(
      page,
      'PROGRAM POU1\nVAR\n    cnt : DINT := 0;\n    setpoint : DINT := 21;\nEND_VAR\ncnt := cnt + 1;\nEND_PROGRAM',
    );
    await act(page, 'Debug'); await pane(page, 'Run');
    await clickAndConfirm(page, progOps(page, 'restart'));
    await expect(page.locator('.plc-status')).toContainText('deployed', {
      timeout: 60_000,
    });

    await act(page, 'Debug'); await pane(page, 'Watch');
    const row = page.locator('tr', { hasText: 'plc.POU1.setpoint' });
    await expect(row).toHaveCount(1, { timeout: 45_000 });
    const val = row.locator('td').nth(2);
    await expect(val).toHaveText('21', { timeout: 20_000 });

    await row.locator('.plc-force-in').fill('77');
    await row.locator('button', { hasText: 'set' }).click();
    await expect(val).toHaveText('77', { timeout: 15_000 });
    // still 77 on the next polls — the program never rewrites it
    await page.waitForTimeout(1200);
    await expect(val).toHaveText('77');
  });

  test('live FBD pins: deployed TON member values stream onto the canvas', async ({
    page,
  }) => {
    /* tplc-io expands FB instance members into plc.<prog>.<inst>.<mem>
       catalog entries; the canvas resolves pinKeys against them, so a
       deployed TON's ET/Q pins must show live, changing values. */
    await freshPlcProject(page, LIVE_CTL);
    await connectDashboard(page, 'operator', 'ws://127.0.0.1:8090/tether-io');
    await openPlcIde(page);
    await newPou(page, 'program');
    await edKind(page, 'FBD');
    await page.waitForSelector('fbd-canvas svg');

    await openBlockLibrary(page);
    await paletteItem(page, 'TON').first().click();
    const ton = block(page, 'TON');
    await expect(ton).toHaveCount(1);

    // select the block → pin params: IN=TRUE, PT=T#60s so ET accumulates
    await ton.locator('.fbd-rect').click();
    const pinRow = (name: string) =>
      page
        .locator('.fbd-pinparams tr')
        .filter({ has: page.locator('.fbd-pname', { hasText: new RegExp(`^${name}$`) }) });
    await pinRow('IN').locator('input[type=checkbox]').check();
    const pt = pinRow('PT').locator('input');
    await pt.fill('T#60s');
    await pt.blur(); // param commits on `change`, not `input`

    // second TON: t1.ET → t2.PT — ET counts up every scan, so the probed
    // wire's live value must keep changing after deploy
    await openBlockLibrary(page);
    await paletteItem(page, 'TON').first().click();
    const tons = block(page, 'TON');
    await expect(tons).toHaveCount(2);
    const t1 = tons.nth(0);
    const t2 = tons.nth(1);
    await dragWire(page, pin(t1, 'out', 1), pin(t2, 'in', 1)); // ET → PT
    await expect(page.locator('fbd-canvas .fbd-wire')).toHaveCount(1);

    // t2.IN literal TRUE — its PT is driven by the wire
    await t2.locator('.fbd-rect').click();
    await expect(t2).toHaveClass(/sel/); // pinparams now shows t2
    await pinRow('IN').locator('input[type=checkbox]').check();

    // select the wire, press P → live probe flag (lowerer emits __probe_<id>)
    await page
      .locator('fbd-canvas .fbd-wire')
      .dispatchEvent('pointerdown', { bubbles: true });
    await page.locator('fbd-canvas').dispatchEvent('keydown', { key: 'p' });
    await expect(page.locator('fbd-canvas .fbd-wire.probe')).toHaveCount(1);
    await expect
      .poll(
        async () =>
          (await projectJson(page)).fbd.pous[0].networks[0].wires[0].probe,
      )
      .toBe(true);

    // ship it to the real runtime
    await act(page, 'Debug'); await pane(page, 'Run');
    await clickAndConfirm(page, progOps(page, 'restart'));
    await expect(page.locator('.plc-status')).toContainText('deployed', {
      timeout: 60_000,
    });

    // canvas live overlays: TON's out pins resolve plc.<prog>.i1.Q/ET
    await act(page, 'Program'); await edKind(page, 'FBD');
    const lives = ton.locator('.fbd-pin-live');
    await expect(lives.first()).toBeVisible({ timeout: 45_000 });
    // ET accumulates every scan — at least one live text must change
    const texts = () => lives.allTextContents();
    const before = await texts();
    await expect
      .poll(texts, { timeout: 20_000, intervals: [500, 900, 1500] })
      .not.toEqual(before);

    // probed wire: the __probe_<id> field streams the wire's value (t1.ET,
    // which counts every scan) beside the wire itself
    const wireLive = page.locator('fbd-canvas .fbd-wire.probe .fbd-live');
    await expect(wireLive).toBeVisible({ timeout: 45_000 });
    const wireTexts = () => wireLive.allTextContents();
    const wBefore = await wireTexts();
    await expect
      .poll(wireTexts, { timeout: 20_000, intervals: [500, 900, 1500] })
      .not.toEqual(wBefore);
  });

  test('shadow run: upload candidate, watch it scan, promote atomically', async ({
    page,
  }) => {
    /* live-stack.sh builds ShadowDemo.tplc --change-against LiveDemo,
       so the migration predecessor must be the boot program — earlier
       tests may have left POU1 active. Re-deploy LiveDemo first. */
    await openDeploy(page);
    await page.locator('#plc-pkg').setInputFiles({
      name: 'livedemo.tplc',
      mimeType: 'application/octet-stream',
      buffer: readFileSync('/tmp/tplc-live-demo.tplc'),
    });
    /* a program is already running here, so the deploy confirm modal
       always appears — accept it or the upload never deploys */
    await acceptConfirmIfShown(page, 10_000);
    await expect(progHead(page)).toContainText('LiveDemo', {
      timeout: 60_000,
    });
    await expect(progHead(page)).toContainText('running', { timeout: 15_000 });

    await page.locator('#plc-shpkg').setInputFiles({
      name: 'shadowcand.tplc',
      mimeType: 'application/octet-stream',
      buffer: readFileSync('/tmp/tplc-live-shadow-cand.tplc'),
    });

    // candidate shows loaded + running with advancing cycles
    const sh = page.locator('h4', { hasText: 'shadow run' });
    await expect(sh).toContainText('ShadowDemo', { timeout: 60_000 });
    await expect(sh).toContainText('running');

    // promote asks for confirmation (auto-accepted in beforeEach),
    // then the active program swaps
    await clickAndConfirm(page, page.locator('.plc-ops button', { hasText: 'promote' }));
    await expect(progHead(page)).toContainText('ShadowDemo', {
      timeout: 30_000,
    });
    // the new epoch is visible in the program card header
    await expect(progHead(page).locator('.plc-dim')).toContainText('epoch');
  });

  test('temperature loop: AtcProfile+AtcPid run live; catalog shows the ramp', async ({
    page,
  }) => {
    /* headline path end-to-end: atc_tempctrl.st attaches as project
       source, an ST program runs FB_AtcProfile (RAMPT+DWELL) into
       FB_AtcPid against a simulated PT1 plant, and every value —
       program vars AND FB member pins — streams through plc.* catalog
       entries into the watch pane against the real scan loop. */
    await freshPlcProject(page, LIVE_CTL);
    await connectDashboard(page, 'operator', 'ws://127.0.0.1:8090/tether-io');
    await openPlcIde(page);
    await newPou(page, 'program');

    // restart auto-attaches library sources for every FB_*/F_*
    // type the ST body references (ensureLibSources → tempctrl catalog)
    await edKind(page, 'ST');
    await setStSource(
      page,
      [
        'PROGRAM POU1',
        'VAR',
        '    pid : FB_AtcPid;',
        '    prof : FB_AtcProfile;',
        '    pv : LREAL := 20.0;',
        '    u : LREAL;',
        '    sp : LREAL;',
        '    flags : DINT := 0;',
        'END_VAR',
        '    prof.SEG[1].KIND := 3;', // RAMPT: reach 80 in 500 s
        '    prof.SEG[1].TGT := 80.0;',
        '    prof.SEG[1].P1 := 500.0;',
        '    prof.SEG[2].KIND := 1;', // DWELL 400 s at 80
        '    prof.SEG[2].TGT := 80.0;',
        '    prof.SEG[2].P1 := 400.0;',
        '    prof.SEG[3].KIND := 0;', // END
        '    prof(NUM_SEG := 3, RUN := TRUE, HOLD := FALSE, RESET := FALSE,',
        '         PvStart := TRUE, PV := pv, CycleTime := 0.5);',
        '    pid(Execute := TRUE, Setpoint := prof.SP, Actual := pv,',
        '        Kp := 2.0, Tn := 20.0, Tv := 0.0,',
        '        OutMin := 0.0, OutMax := 100.0,',
        '        ManEn := FALSE, ManOut := 0.0, CycleTime := 0.5,',
        '        Reset := FALSE);',
        '    u := pid.Out;',
        '    sp := prof.SP;',
        '    pv := pv + (1.5 * u - pv) * (0.5 / (20.0 + 0.5));',
        '    flags := 0;',
        '    IF pv > 75.0 AND pv < 85.0 THEN flags := flags + 1; END_IF;',
        '    IF prof.Done THEN flags := flags + 2; END_IF;',
        '    IF NOT prof.Err AND NOT pid.Err THEN flags := flags + 4; END_IF;',
        'END_PROGRAM',
      ].join('\n'),
    );

    await act(page, 'Debug'); await pane(page, 'Run');
    await clickAndConfirm(page, progOps(page, 'restart'));
    await expect(page.locator('.plc-status')).toContainText('deployed', {
      timeout: 60_000,
    });

    await act(page, 'Debug'); await pane(page, 'Watch');
    const consoleLog: string[] = [];
    page.on('console', (m) => consoleLog.push(`${m.type()}: ${m.text()}`));
    page.on('pageerror', (e) => consoleLog.push(`pageerror: ${e.message}`));
    const dumpHub = () =>
      page.evaluate(() => {
        const sh = document.querySelector('tether-shell') as any;
        const hub = sh?.hub;
        if (!hub) return { err: 'no hub' };
        const cat = hub.client.verifiedCatalog;
        const entries = [...hub.params, ...hub.signals].filter((e: any) =>
          e.name.startsWith('plc.POU1'),
        );
        return {
          state: hub.client.state,
          catEpoch: cat ? String(cat.epoch) : null,
          entryEpochs: [...new Set(entries.map((e: any) => String(e.schemaEpoch)))],
          sample: entries.slice(0, 3).map((e: any) => ({
            name: e.name,
            kind: e.kind,
            id: String(e.id),
            epoch: String(e.schemaEpoch),
            schema: e.metadata?.['schema.name'],
          })),
          boundCount: (hub as any).boundKeys?.size,
          valSp: hub.values.get('plc.POU1.sp'),
          valFlags: hub.values.get('plc.POU1.flags'),
        };
      });
    /* exact name-cell match — 'plc.POU1.pid.Out' must not also hit
       '…pid.OutMin'/'…pid.OutMax' rows */
    const val = (name: string) => {
      const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return page
        .locator('.plc-entry-name', { hasText: new RegExp(`^${esc}$`) })
        .locator('xpath=../following-sibling::td[2]');
    };
    const num = async (name: string) => Number(await val(name).textContent());
    try {
      for (const n of [
        'plc.POU1.sp',
        'plc.POU1.pv',
        'plc.POU1.u',
        'plc.POU1.flags',
        'plc.POU1.prof.Done',
        'plc.POU1.prof.SegIdx',
        'plc.POU1.pid.Out',
      ]) {
        await expect(val(n)).not.toHaveText('—', { timeout: 45_000 });
      }
    } catch (e) {
      console.log('HUBDUMP', JSON.stringify(await dumpHub(), null, 1));
      console.log('CONSOLE', consoleLog.slice(-40).join('\n'));
      throw e;
    }

    /* 10 ms scans × CycleTime 0.5 → ~50 process-s per wall-s: the 900 s
       profile spans ~18 s wall — long enough to watch the ramp. */
    const sp1 = await num('plc.POU1.sp');
    await expect
      .poll(() => num('plc.POU1.sp'), { timeout: 20_000, intervals: [800, 1500] })
      .not.toBe(sp1);

    // the plant heats toward the rising setpoint
    const pv1 = await num('plc.POU1.pv');
    await expect
      .poll(() => num('plc.POU1.pv'), { timeout: 20_000, intervals: [800, 1500] })
      .toBeGreaterThan(pv1);

    // profile runs RAMPT→DWELL→END; Done latches and the self-check
    // bits (pv in band, no faults) accumulate in flags
    await expect
      .poll(() => num('plc.POU1.prof.Done'), { timeout: 45_000, intervals: [2000] })
      .toBe(1);
    await expect
      .poll(() => num('plc.POU1.flags'), { timeout: 20_000, intervals: [2000] })
      .toBeGreaterThan(0);

    /* profile tile: mount an operator panel bound to the same
       FB_AtcProfile instance (plc.POU1.prof.*) — Done has latched, so
       the state lamp must read DONE and member values must stream */
    await page.evaluate(() => {
      localStorage.setItem(
        'tether.boards.v1',
        JSON.stringify([
          {
            format: 'tether.dashboard.v1',
            id: 'prof-e2e',
            title: 'Profile E2E',
            source: 'user',
            tiles: [
              {
                id: 't-prof1',
                type: 'profile',
                x: 0, y: 0, w: 4, h: 3,
                options: {
                  prefix: 'plc.POU1.prof',
                  title: 'Reflow',
                  unit: '°C',
                },
              },
              {
                id: 't-trend1',
                type: 'trend',
                x: 4, y: 0, w: 8, h: 3,
                bindings: [
                  { entry: 'plc.POU1.pv' },
                  { entry: 'plc.POU1.sp' },
                  { entry: 'plc.POU1.u' },
                ],
                options: {
                  labels: '["PV","SP","U"]',
                  windowSec: 60,
                  min: 0,
                  max: 100,
                },
              },
              {
                id: 't-hmi-dig',
                type: 'hmi-digital',
                x: 0, y: 3, w: 3, h: 2,
                bindings: [{ entry: 'plc.POU1.pv' }],
                options: {
                  label: 'PV', unit: '°C', min: 0, max: 100,
                  warn: 75, crit: 90, decimals: 1, window: '1',
                },
              },
              {
                id: 't-hmi-bar',
                type: 'hmi-bar',
                x: 3, y: 3, w: 5, h: 2,
                bindings: [{ entry: 'plc.POU1.u' }],
                options: {
                  label: 'U', unit: '%', min: 0, max: 100,
                  warn: 90, decimals: 1,
                },
              },
              {
                id: 't-hmi-gauge',
                type: 'hmi-gauge',
                x: 8, y: 3, w: 4, h: 3,
                bindings: [{ entry: 'plc.POU1.sp' }],
                options: {
                  label: 'SP', unit: '°C', min: 0, max: 100,
                  warn: 80, crit: 95, decimals: 1,
                },
              },
              {
                id: 't-hmi-lamp',
                type: 'hmi-lamp',
                x: 0, y: 5, w: 2, h: 3,
                bindings: [
                  { entry: 'plc.POU1.prof.Done' },
                  { entry: 'plc.POU1.prof.Err' },
                  { entry: 'plc.POU1.flags' },
                ],
                options: {
                  labels: '{"run":"DONE","alarm":"ERR","fault":"FLAGS"}',
                },
              },
              {
                id: 't-hmi-alarms',
                type: 'hmi-alarms',
                x: 2, y: 5, w: 5, h: 3,
                options: { title: 'ALARMS', maxRows: 6 },
              },
            ],
          },
        ]),
      );
    });
    await page.reload();
    await expect(page.locator('.status-strip')).toContainText('connected', {
      timeout: 60_000,
    });
    await act(page, 'Operate');
    await page.locator('.board-tab', { hasText: 'Profile E2E' }).click();

    const pt = page.locator('tile-profile');
    await expect(pt.locator('.fp-title')).toHaveText('Reflow');
    await expect(pt.locator('.fp-state')).toHaveText('DONE', { timeout: 60_000 });
    /* SP output holds the final setpoint; member telemetry streams */
    await expect(pt.locator('.fp-pv-val')).not.toHaveText('—');
    await expect(pt.locator('.fp-detail')).toContainText('seg');
    await expect(pt.locator('.fp-pv-inline b')).not.toHaveText('—');

    /* trend tile: three pens bound to live program vars — legend shows
       numeric values and at least one pen has enough samples to draw */
    const tr = page.locator('tile-trend');
    await expect(tr.locator('.trend-pen')).toHaveCount(3, { timeout: 60_000 });
    await expect(tr.locator('.trend-pen b').first()).not.toHaveText('—', {
      timeout: 60_000,
    });
    await expect(tr.locator('svg path')).not.toHaveCount(0, { timeout: 60_000 });

    /* scene-native HMI widgets: each renders the shared scene IR as
       SVG — digital/bar/gauge show live plc.POU1 values, lamp stack
       shows DONE lit, alarm board renders its header */
    const dig = page.locator('tile-hmi-digital');
    await expect(dig.locator('svg text').first()).toBeVisible({
      timeout: 60_000,
    });
    await expect(dig.locator('svg text').first()).not.toHaveText('———', {
      timeout: 60_000,
    });
    await expect(page.locator('tile-hmi-bar svg')).toBeVisible();
    await expect(page.locator('tile-hmi-gauge svg path').first()).toBeVisible();
    const lamp = page.locator('tile-hmi-lamp');
    await expect(lamp.locator('svg')).toBeVisible({ timeout: 60_000 });
    /* DONE latched → first lamp lit: its label text renders */
    await expect(lamp.locator('svg text', { hasText: 'DONE' })).toBeVisible();
    const alm = page.locator('tile-hmi-alarms');
    await expect(
      alm.locator('svg text', { hasText: 'active' }).first(),
    ).toBeVisible();

    /* auto board: catalog-driven generation — every plc.* entry becomes
       a bound widget with no manual wiring (same rules as the native
       hmi_remote client) */
    await page.locator('.board-tab.add').click();
    await page
      .locator('.bp-card', { hasText: 'Auto (PLC)' })
      .click();
    await expect(
      page.locator('.board-tab', { hasText: 'PLC auto' }),
    ).toBeVisible();
    await expect(page.locator('tile-hmi-digital').first()).toBeVisible({
      timeout: 60_000,
    });
    /* FB_AtcProfile instance members → auto profile tile; pid/scalar
       members → digital readouts; alarm board always appended */
    await expect(page.locator('tile-profile').first()).toBeVisible({
      timeout: 60_000,
    });
    await expect(page.locator('tile-hmi-alarms').first()).toBeVisible();
  });

  test('faceplate tile: loop panel binds plc.* roles; SP write drives PV', async ({
    page,
  }) => {
    /* HMI faceplate end-to-end: deploy a program whose vars follow the
       loop-role naming convention (pv/sp/out/auto/man/rem/fault), then
       mount a faceplate tile on a user board. The panel must resolve
       roles against the live plc.* catalog, show PV, and an SP write
       must round-trip through setParameter into program memory. */
    await freshPlcProject(page, LIVE_CTL);
    await connectDashboard(page, 'operator', 'ws://127.0.0.1:8090/tether-io');
    await openPlcIde(page);
    await newPou(page, 'program');
    await edKind(page, 'ST');
    await setStSource(
      page,
      [
        'PROGRAM POU1',
        'VAR',
        '    pv : LREAL := 0.0;',
        '    sp : LREAL := 21.5;',
        '    out : LREAL := 0.0;',
        '    auto : BOOL := FALSE;',
        '    man : BOOL := FALSE;',
        '    rem : BOOL := FALSE;',
        '    fault : BOOL := FALSE;',
        'END_VAR',
        '    pv := sp * 2.0;',   // echo: SP writes are observable via PV
        '    out := 55.0;',
        'END_PROGRAM',
      ].join('\n'),
    );
    await act(page, 'Debug'); await pane(page, 'Run');
    await clickAndConfirm(page, progOps(page, 'restart'));
    await expect(page.locator('.plc-status')).toContainText('deployed', {
      timeout: 60_000,
    });
    await expect(progHead(page)).toContainText('running', { timeout: 15_000 });

    /* inject a user board carrying the faceplate, then reload so the
       shell picks it up (boards load once at app boot) */
    await page.evaluate(() => {
      localStorage.setItem(
        'tether.boards.v1',
        JSON.stringify([
          {
            format: 'tether.dashboard.v1',
            id: 'fp-e2e',
            title: 'Faceplate E2E',
            source: 'user',
            tiles: [
              {
                id: 't-fp1',
                type: 'faceplate',
                x: 0, y: 0, w: 6, h: 4,
                options: {
                  kind: 'loop',
                  prefix: 'plc.POU1',
                  title: 'Test Loop',
                  min: 0,
                  max: 200,
                },
              },
              {
                id: 't-btn1',
                type: 'bitbutton',
                x: 6, y: 0, w: 2, h: 2,
                bindings: [{ entry: 'plc.POU1.auto' }],
                options: { label: 'AUTO', mode: 'toggle' },
              },
            ],
          },
        ]),
      );
    });
    await page.reload();
    /* auto-connect renegotiates V6 + reloads catalogs before bound
       polling starts — on the live backend that chain can take tens of
       seconds, so wait for 'connected' then give values a live-sized
       window (same scale as the deploy/profile waits above) */
    await expect(page.locator('.status-strip')).toContainText('connected', {
      timeout: 60_000,
    });
    await act(page, 'Operate');
    await page.locator('.board-tab', { hasText: 'Faceplate E2E' }).click();

    const fp = page.locator('tile-faceplate');
    await expect(fp.locator('.fp-title')).toHaveText('Test Loop');
    /* sp=21.5 → pv=43.0 once the first scans land */
    await expect(fp.locator('.fp-pv-val')).toHaveText('43.0', { timeout: 60_000 });
    /* mode lamps resolved (all read FALSE → unlit but present) */
    await expect(fp.locator('.fp-lamp', { hasText: 'AUTO' })).toBeVisible();
    await expect(fp.locator('.fp-lamp', { hasText: 'FAULT' })).toBeVisible();
    /* command buttons enabled only for writable params — program vars
       are rw params, so AUTO/MAN/REM/RUN are clickable */
    await expect(fp.locator('.fp-btn', { hasText: 'AUTO' })).toBeEnabled();

    /* SP write round-trip: type 50, Enter → pv := 100 next scan */
    const spInput = fp.locator('.fp-input');
    await spInput.fill('50');
    await spInput.press('Enter');
    await expect(fp.locator('.fp-pv-val')).toHaveText('100.0', {
      timeout: 60_000,
    });
    await expect(fp.locator('.fp-msg')).toContainText('SP');

    /* bitbutton: toggle write to plc.POU1.auto (program never assigns
       it, so the written 1 persists and the button shows ON) */
    const btn = page.locator('tile-bitbutton .bitbtn');
    await expect(btn).toBeEnabled({ timeout: 60_000 });
    await btn.click();
    await expect(btn).toHaveClass(/on/, { timeout: 30_000 });
  });
});
