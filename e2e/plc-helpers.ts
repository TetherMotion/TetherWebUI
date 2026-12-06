import { expect, type Locator, type Page } from '@playwright/test';

export const WS_URL = 'ws://127.0.0.1:8099/tether-io';
/** `tplc serve` backend spawned by playwright.config.ts webServer. */
export const CTL_URL = `http://127.0.0.1:${process.env.TPLC_E2E_CTL_PORT ?? '18089'}`;

/**
 * Fresh PLC project + backend endpoint, installed before app scripts run.
 * Must be called before page.goto().
 */
export async function freshPlcProject(page: Page, ctl = CTL_URL): Promise<void> {
  await page.addInitScript(
    ({ ctl }) => {
      localStorage.setItem('tether.plc.ctlUrl', ctl);
      /* wipe the project once per tab — sessionStorage survives reloads,
         so the persistence test's page.reload() keeps its document */
      if (!sessionStorage.getItem('__plcFresh')) {
        sessionStorage.setItem('__plcFresh', '1');
        localStorage.removeItem('tether.plc.project.v1');
      }
    },
    { ctl },
  );
}

/** Connect the dashboard shell over a machine WebSocket (default: the
    simulated backend on :8099; live tests pass the tplc-io bridge). */
export async function connectDashboard(
  page: Page,
  role: 'observer' | 'operator' | 'technician' | 'admin' = 'operator',
  wsUrl = WS_URL,
): Promise<void> {
  await page.goto('/');
  await page.locator('button[title="Connection settings"]').click();
  await page.locator('#conn-url').fill(`${wsUrl}?role=${role}`);
  await page.locator('#conn-connect').click();
  await expect(page.locator('.status-strip')).toContainText('connected', { timeout: 20_000 });
}

/** (Re)connect if the strip doesn't already report connected. */
export async function ensureConnected(page: Page): Promise<void> {
  const strip = page.locator('.status-strip');
  if ((await strip.textContent())?.includes('connected')) return;
  await connectDashboard(page);
}

/** Switch the shell workflow activity (Configure/Program/Debug/Operate). */
export async function act(page: Page, name: string): Promise<void> {
  await page.locator('.rail-act', { hasText: name }).click();
}

/** Ensure the PLC IDE is visible (Program activity) and wait for it. */
export async function openPlcIde(page: Page): Promise<Locator> {
  await act(page, 'Program');
  const ide = page.locator('tether-plc-ide');
  await expect(ide).toBeVisible({ timeout: 30_000 });
  /* fresh projects auto-open the template picker — tests want the
     blank canvas, so dismiss it (session-scoped: reloads stay blank).
     Wait for the toolbar (first render) first: tplPicker is set in
     connectedCallback but Lit flushes it in the initial update. */
  await expect(ide.locator('.plc-toolbar')).toBeVisible({ timeout: 15_000 });
  const blank = ide.locator('.plc-tpl-foot button', { hasText: 'Blank project' });
  if (await blank.count()) await blank.click();
  return ide;
}

/** Dismiss the first-run template picker if it's covering the IDE —
    it re-appears on every engineering activity until dismissed. */
export async function dismissTplPicker(page: Page): Promise<void> {
  const blank = page.locator('.plc-tpl-foot button', { hasText: 'Blank project' });
  if (await blank.count()) await blank.click();
}

/** Full path: fresh project → connect → PLC IDE on the FBD-capable state. */
export async function openFreshIde(page: Page, ctl = CTL_URL): Promise<void> {
  await freshPlcProject(page, ctl);
  await connectDashboard(page);
  await openPlcIde(page);
}

/** Create a POU of the given kind via the explorer sidebar — also
    opens its FBD editor tab. */
export async function newPou(page: Page, kind: 'program' | 'function_block' | 'function'): Promise<void> {
  const label = { program: '+PRG', function_block: '+FB', function: '+FN' }[kind];
  await page.locator('.plc-tree-head button', { hasText: label }).click();
}

/** Open a POU's editor tab from the explorer sidebar. */
export async function openPou(page: Page, name: string): Promise<void> {
  await page.locator('.plc-tree-pou', { hasText: name }).first().click();
}

/** Switch the active POU tab's editor kind (FBD/ST/Curve/Tune). */
export async function edKind(page: Page, name: string): Promise<void> {
  await page.locator('.plc-edkind .chip-btn', { hasText: name }).click();
}

/** Switch IDE sections (Configure/Debug nav — Program has tabs, not
    panes; use openPou/edKind there). */
export async function pane(page: Page, name: string): Promise<void> {
  await page.locator('.plc-nav-btn', { hasText: name }).click();
}

/** Open the FBD block-library dialog if it isn't already open. */
export async function openBlockLibrary(page: Page): Promise<void> {
  const lib = page.locator('fbd-canvas .fbd-lib');
  if (!(await lib.count())) {
    await page.locator('fbd-canvas .fbd-libbtn').click();
  }
  await expect(lib).toBeVisible();
}

/** Block-library item by its visible label (library must be open —
    call openBlockLibrary first; a pick closes the dialog). */
export function paletteItem(page: Page, label: string): Locator {
  return page
    .locator('fbd-canvas .fbd-lib-item')
    .filter({ has: page.locator('.fbd-lib-label', { hasText: label }) });
}

/** Block group on the canvas identified by its title text. */
/** Locate a block by its TYPE (the block id) — independent of the
    display label, which HA entity blocks set to the entity name.
    `titleContains` optionally narrows when several share a type. */
export function blockByType(
  page: Page,
  typeRef: string,
  titleContains?: string,
): Locator {
  let loc = page.locator(`fbd-canvas .fbd-block[data-type="${typeRef}"]`);
  if (titleContains) {
    loc = loc.filter({ has: page.locator('.fbd-title', { hasText: titleContains }) });
  }
  return loc;
}

export function block(page: Page, title: string): Locator {
  return page
    .locator('fbd-canvas .fbd-block')
    .filter({ has: page.locator('.fbd-title', { hasText: title }) });
}

/** n-th pin circle of a block ('in' | 'out'). */
export function pin(blockLoc: Locator, dir: 'in' | 'out', index = 0): Locator {
  return blockLoc.locator(`.fbd-pin.${dir}`).nth(index);
}

/** Drag an FBD wire from an out-pin to an in-pin with real mouse events. */
export async function dragWire(
  page: Page,
  from: Locator,
  to: Locator,
): Promise<void> {
  const s = await from.boundingBox();
  const d = await to.boundingBox();
  if (!s || !d) throw new Error('pin not visible — cannot drag wire');
  await page.mouse.move(s.x + s.width / 2, s.y + s.height / 2);
  await page.mouse.down();
  await page.mouse.move(d.x + d.width / 2, d.y + d.height / 2, { steps: 12 });
  await page.mouse.up();
}

/** Toolbar "check" — runs tplcc check through the /ws compile meta-op. */
export async function runCheck(page: Page): Promise<void> {
  await page.locator('.plc-toolbar button', { hasText: 'check' }).click();
}

/** Read the project JSON persisted in localStorage. */
export async function projectJson(page: Page): Promise<any> {
  return page.evaluate(() => JSON.parse(localStorage.getItem('tether.plc.project.v1')!));
}

/** Replace the visible st-editor's document (CM dispatch emits `change`). */
export async function setStSource(page: Page, source: string): Promise<void> {
  await page.evaluate((src) => {
    const ed = document.querySelector('st-editor') as any;
    if (!ed?.view) throw new Error('st-editor not mounted');
    ed.view.dispatch({ changes: { from: 0, to: ed.view.state.doc.length, insert: src } });
  }, source);
}
