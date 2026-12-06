import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  act,
  block,
  blockByType,
  dismissTplPicker,
  dragWire,
  edKind,
  newPou,
  openFreshIde,
  openPlcIde,
  openPou,
  pane,
  projectJson,
} from './plc-helpers';

/**
 * GUI regression tests for compact pin rendering and the unified pins
 * editor — the browser-layout aspects unit tests cannot see: horizontal
 * overflow, inflated checkboxes, column visibility, wire-to-pin
 * alignment on the real canvas.
 *
 * Every test starts from the exact user flow that motivated the work:
 * "new input from Home Assistant" inserts a wired FB_HaEntity (44+
 * interface pins, exactly one of them wired).
 */

/** Insert an HA switch input and land on POU1's FBD canvas. The block
    arrives BARE — no pre-connected variables — presenting only its
    OutBVal output pin. */
async function insertHaInput(page: Page): Promise<void> {
  await openFreshIde(page);
  await newPou(page, 'program');
  await act(page, 'Configure');
  await dismissTplPicker(page);
  await pane(page, 'Home Assistant');

  await page.locator('.plc-ha-add input').fill('Home');
  await page.locator('.plc-ha-add button', { hasText: '+ add instance' }).click();
  await page.locator('input[placeholder*="Kitchen switch"]').fill('Kitchen switch');
  await page.locator('.plc-ha-pane input[type="checkbox"]').first().uncheck();
  await page.locator('button', { hasText: '+ create input' }).click();
  await expect(page.locator('.plc-ha-table').first()).toContainText('kitchen_switch');
  await page.locator('button', { hasText: '+ FBD' }).first().click();

  await act(page, 'Program');
  await openPlcIde(page);
  await openPou(page, 'POU1');
  await edKind(page, 'FBD');
}

function varBlock(page: Page): Locator {
  return page
    .locator('fbd-canvas .fbd-block')
    .filter({ has: page.locator('.fbd-title', { hasText: /^v\d+$/ }) });
}

/** Insert the input and wire its output pin to a fresh output variable,
    exactly like a user would — ending with a wired FB_HaEntity. */
async function addWiredHaInput(page: Page): Promise<void> {
  await insertHaInput(page);
  const fb = blockByType(page, 'FB_HaEntity');
  await expect(fb.locator('.fbd-pin.out')).toHaveCount(1, { timeout: 15_000 });
  await page.locator('fbd-canvas .fbd-palette button[title*="variable output"]').click();
  await expect(varBlock(page).locator('.fbd-pin.in')).toHaveCount(1);
  await dragWire(page, fb.locator('.fbd-pin.out').first(), varBlock(page).locator('.fbd-pin.in').first());
}

async function box(loc: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
  const b = await loc.boundingBox();
  if (!b) throw new Error('element not visible — no bounding box');
  return b;
}

/** Open the block settings dialog for the FB_HaEntity and wait until the
    library interface has resolved (the pins table lists every pin). */
async function openHaEditor(page: Page): Promise<Locator> {
  const fb = blockByType(page, 'FB_HaEntity');
  await fb.locator('.fbd-rect').dblclick();
  const dlg = page.locator('fbd-canvas .fbd-settingsbox');
  await expect(dlg).toBeVisible();
  /* ha_entity.st attaches asynchronously after insertion — the pins
     table only appears once the interface resolves */
  const tbl = dlg.locator('table.fbd-pintbl');
  await expect(tbl).toBeVisible({ timeout: 15_000 });
  expect(await tbl.locator('tr').count()).toBeGreaterThan(40);
  return dlg;
}

function pinRow(dlg: Locator, page: Page, name: string): Locator {
  return dlg.locator('tr', { has: page.locator('.fbd-pname', { hasText: new RegExp(`^${name}$`) }) });
}

async function closeEditor(dlg: Locator): Promise<void> {
  await dlg.locator('.fbd-devdlg-btns .chip-btn').click();
  await expect(dlg).toHaveCount(0);
}

test.describe('FBD compact pins and the pins editor GUI', () => {
  test('inserts as JUST the block — no pre-connected variables, output pin only', async ({
    page,
  }) => {
    await insertHaInput(page);
    const fb = blockByType(page, 'FB_HaEntity');
    await expect(fb).toBeVisible();
    /* the block names the entity on line 1, the block type on line 2 */
    await expect(fb.locator('.fbd-title')).toHaveText(/Kitchen switch/);
    await expect(fb.locator('.fbd-subtitle')).toHaveText('FB_HaEntity');
    /* the user-facing shape of an HA input: one output pin, nothing else
       — no input pin, no pre-connected variable blocks, no wires */
    await expect(fb.locator('.fbd-pin.out')).toHaveCount(1, { timeout: 15_000 });
    await expect(fb.locator('.fbd-pin.in')).toHaveCount(0);
    expect(await page.locator('fbd-canvas polyline.fbd-line').count()).toBe(0);
    const proj = await projectJson(page);
    const net = proj.fbd.pous[0].networks[0];
    expect(net.blocks).toHaveLength(1);
    expect(net.wires).toHaveLength(0);
    expect(net.blocks[0].pins_show).toEqual(['OutBVal']);
    // and it is small even though nothing is wired yet — pins_show, not
    // the fresh-block exception, decides what renders
    const rect = await box(fb.locator('.fbd-rect'));
    expect(rect.height).toBeLessThan(120);
    await expect(fb.locator('.fbd-pinmore')).toBeVisible();
  });

  test('a wired FB_HaEntity renders only its wired pin, with badge and aligned wire', async ({
    page,
  }) => {
    await addWiredHaInput(page);
    const fb = blockByType(page, 'FB_HaEntity');
    await expect(fb).toBeVisible();

    /* compact rendering kicks in once ha_entity.st attaches — a
       read-only input wires exactly one pin (OutBVal out); the other
       ~58 unwired pins hide */
    await expect(fb.locator('.fbd-pin.out')).toHaveCount(1, { timeout: 15_000 });
    await expect(fb.locator('.fbd-pin.in')).toHaveCount(0);

    // the +N pins badge advertises the hidden unwired pins
    const badge = fb.locator('.fbd-pinmore');
    await expect(badge).toBeVisible();
    const n = parseInt((await badge.textContent())!.match(/\+(\d+) pins/)![1]!, 10);
    expect(n).toBeGreaterThan(40);

    // the block is small — uncompact it would be ~50 rows tall
    const rect = await box(fb.locator('.fbd-rect'));
    expect(rect.height).toBeLessThan(120);

    /* wires land on the VISIBLE pin rows, not the signature-index rows
       (BVal is input #2 of 44, OutBVal output #8 of 15 — a full-index
       layout would put the endpoints rows lower). Every visible pin is
       wired, so every pin circle must have a wire endpoint at it. */
    const geom = await page.evaluate(() => {
      const cv = document.querySelector('fbd-canvas')!;
      const grp = cv.querySelector('g.fbd-block[data-type="FB_HaEntity"]')!;
      const tx = /translate\(([-\d.]+)[ ,]+([-\d.]+)\)/.exec(grp.getAttribute('transform')!)!;
      const ox = parseFloat(tx[1]!);
      const oy = parseFloat(tx[2]!);
      const pins = [...grp.querySelectorAll('.fbd-pin')].map((p) => ({
        x: parseFloat(p.getAttribute('cx')!) + ox,
        y: parseFloat(p.getAttribute('cy')!) + oy,
      }));
      const ends = [...cv.querySelectorAll('polyline.fbd-line')].flatMap((pl) => {
        const pts = pl
          .getAttribute('points')!
          .trim()
          .split(/\s+/)
          .map((s2) => {
            const [x, y] = s2.split(',').map(Number);
            return { x: x!, y: y! };
          });
        return [pts[0]!, pts[pts.length - 1]!];
      });
      return { pins, ends };
    });
    expect(geom.pins).toHaveLength(1);
    for (const p of geom.pins)
      expect(
        geom.ends.some((e) => Math.abs(e.x - p.x) < 8 && Math.abs(e.y - p.y) < 8),
        `wire endpoint at pin ${p.x},${p.y}`,
      ).toBe(true);
  });

  test('pins editor table lays out without overflow and checkbox-sized checkboxes', async ({
    page,
  }) => {
    await addWiredHaInput(page);
    const dlg = await openHaEditor(page);
    const tbl = dlg.locator('table.fbd-pintbl');
    const db = await box(dlg);

    /* horizontal fit — regression: the description column's width:100%
       corrupted the table layout algorithm and the table rendered 360px
       wider than the dialog, pushing descriptions off-screen */
    const tb = await box(tbl);
    expect(tb.width).toBeLessThanOrEqual(db.width + 2);
    expect(tb.x + tb.width).toBeLessThanOrEqual(db.x + db.width + 2);
    const scrollOverflow = await tbl.evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(scrollOverflow).toBeLessThanOrEqual(2);

    /* visibility checkboxes are checkbox-sized — regression: the global
       input style (min-width 18rem) inflated them to 288px */
    const cbs = tbl.locator('.fbd-pinvis-cb');
    expect(await cbs.count()).toBeGreaterThan(40);
    const cbBox = await box(cbs.first());
    expect(cbBox.width).toBeLessThan(30);
    expect(cbBox.height).toBeLessThan(30);

    /* the show-all-pins label is compact — regression: justify-content
       space-between tore checkbox and text ~300px apart */
    const visall = dlg.locator('.fbd-pinvisall');
    await expect(visall).toBeVisible();
    const vaCb = await box(visall.locator('input'));
    const vaTxt = await box(visall.locator('span'));
    expect(vaTxt.x - (vaCb.x + vaCb.width)).toBeLessThan(24);
    expect(vaCb.width).toBeLessThan(30);

    // the description column is inside the dialog and wide enough to read
    const desc = pinRow(dlg, page, 'BVal').locator('.fbd-pdesc');
    const descBox = await box(desc);
    expect(descBox.x).toBeGreaterThanOrEqual(db.x);
    expect(descBox.x + descBox.width).toBeLessThanOrEqual(db.x + db.width + 2);
    expect(descBox.width).toBeGreaterThan(100);
  });

  test('pin rows carry descriptions, resolved types and wired-pin state', async ({ page }) => {
    await addWiredHaInput(page);
    const dlg = await openHaEditor(page);

    /* the exact BVal/OutBVal confusion this work answered: the pins say
       what they are — desired state PLC→HA vs actual state as HA knows it */
    const bval = pinRow(dlg, page, 'BVal');
    await expect(bval.locator('.fbd-pdesc')).toContainText('DESIRED bool state');
    const outbval = pinRow(dlg, page, 'OutBVal');
    await expect(outbval.locator('.fbd-pdesc')).toContainText('ACTUAL bool state');

    // direction column — BVal is an input, OutBVal an output
    await expect(bval.locator('.fbd-pdir')).toHaveText('in');
    await expect(outbval.locator('.fbd-pdir')).toHaveText('out');

    // the wired OutBVal pin is checked and locked; unwired BVal is neither
    await expect(outbval.locator('.fbd-pinvis-cb')).toBeChecked();
    await expect(outbval.locator('.fbd-pinvis-cb')).toBeDisabled();
    await expect(bval.locator('.fbd-pinvis-cb')).not.toBeChecked();
    await expect(bval.locator('.fbd-pinvis-cb')).toBeEnabled();

    /* types resolve through inference — regression: the IEC STRING[31]
       bracket form parsed as unknown and every string pin printed `?` */
    await expect(pinRow(dlg, page, 'Host').locator('.fbd-pty')).toContainText('STRING', {
      timeout: 15_000,
    });
    await expect(pinRow(dlg, page, 'BVal').locator('.fbd-pty')).toHaveText('BOOL');
    await expect(pinRow(dlg, page, 'Value').locator('.fbd-pty')).toHaveText('LREAL');
    const types = await dlg.locator('.fbd-pty').allTextContents();
    expect(types.filter((t) => t.trim() === '?')).toHaveLength(0);
  });

  test('canvas pin tooltips carry the pin type and description', async ({ page }) => {
    await addWiredHaInput(page);
    const fb = blockByType(page, 'FB_HaEntity');
    await expect(fb.locator('.fbd-pin.out')).toHaveCount(1, { timeout: 15_000 });
    const tip = await page.evaluate(() => {
      const el = [...document.querySelectorAll('fbd-canvas .fbd-pin-name')].find((t) =>
        t.querySelector('title')?.textContent?.startsWith('OutBVal'),
      );
      return el?.querySelector('title')?.textContent ?? '';
    });
    expect(tip).toContain('OutBVal');
    expect(tip).toContain('BOOL');
    expect(tip).toContain('ACTUAL bool state');
  });

  test('enabling pins in the editor unhides them on the canvas', async ({ page }) => {
    await addWiredHaInput(page);
    const fb = blockByType(page, 'FB_HaEntity');
    await expect(fb.locator('.fbd-pin.out')).toHaveCount(1, { timeout: 15_000 });

    const dlg = await openHaEditor(page);
    await pinRow(dlg, page, 'Value').locator('.fbd-pinvis-cb').check();
    await closeEditor(dlg);

    // the enabled unwired input now renders next to the wired output
    await expect(fb.locator('.fbd-pin.in')).toHaveCount(1);
    await expect(fb.locator('.fbd-pin.out')).toHaveCount(1);
    const proj = await projectJson(page);
    const ha = proj.fbd.pous[0].networks[0].blocks.find((b: any) => b.type_ref === 'FB_HaEntity');
    expect(ha.pins_show).toContain('Value');

    // and unchecking hides it again
    const dlg2 = await openHaEditor(page);
    await pinRow(dlg2, page, 'Value').locator('.fbd-pinvis-cb').uncheck();
    await closeEditor(dlg2);
    await expect(fb.locator('.fbd-pin.in')).toHaveCount(0);
  });

  test('show-all-pins opt-out renders every interface pin', async ({ page }) => {
    await addWiredHaInput(page);
    const fb = blockByType(page, 'FB_HaEntity');
    await expect(fb.locator('.fbd-pin.out')).toHaveCount(1, { timeout: 15_000 });

    const dlg = await openHaEditor(page);
    const totalPins = await dlg.locator('table.fbd-pintbl tr').count();
    await dlg.locator('.fbd-pinvisall input').check();
    await closeEditor(dlg);

    // every table row now has a pin circle on the canvas; the badge is gone
    await expect(fb.locator('.fbd-pin')).toHaveCount(totalPins);
    await expect(fb.locator('.fbd-pinmore')).toHaveCount(0);
    const proj = await projectJson(page);
    const ha = proj.fbd.pous[0].networks[0].blocks.find((b: any) => b.type_ref === 'FB_HaEntity');
    expect(ha.fullpins).toBe(true);

    // the block is tall again — sanity that this test measures the expansion
    const rect = await box(fb.locator('.fbd-rect'));
    expect(rect.height).toBeGreaterThan(400);
  });

  test('the toolbar pins toggle switches compact rendering canvas-wide and persists', async ({
    page,
  }) => {
    await addWiredHaInput(page);
    const fb = blockByType(page, 'FB_HaEntity');
    await expect(fb.locator('.fbd-pin.out')).toHaveCount(1, { timeout: 15_000 });

    const toggle = page.locator('fbd-canvas .chip-btn', { hasText: /^pins$/ });
    await expect(toggle).toHaveClass(/active/);
    await toggle.click();
    // compact off: every pin renders, no badge
    expect(await fb.locator('.fbd-pin').count()).toBeGreaterThan(40);
    await expect(fb.locator('.fbd-pinmore')).toHaveCount(0);
    await expect(toggle).not.toHaveClass(/active/);
    expect(await page.evaluate(() => localStorage.getItem('plc.fbd.compactpins'))).toBe('0');

    await toggle.click();
    await expect(fb.locator('.fbd-pin.out')).toHaveCount(1);
    await expect(fb.locator('.fbd-pin.in')).toHaveCount(0);
    expect(await page.evaluate(() => localStorage.getItem('plc.fbd.compactpins'))).not.toBe('0');
  });

  test('the block context menu toggles per-block compact rendering', async ({ page }) => {
    await addWiredHaInput(page);
    const fb = blockByType(page, 'FB_HaEntity');
    await expect(fb.locator('.fbd-pin.out')).toHaveCount(1, { timeout: 15_000 });

    await fb.locator('.fbd-rect').click({ button: 'right' });
    const menu = page.locator('.ctxmenu');
    await expect(menu).toBeVisible();
    await expect(menu.locator('.ctx-item', { hasText: 'Show all pins' })).toBeVisible();
    await expect(menu.locator('.ctx-item', { hasText: 'Enable pins…' })).toBeVisible();
    await menu.locator('.ctx-item', { hasText: 'Show all pins' }).click();
    expect(await fb.locator('.fbd-pin').count()).toBeGreaterThan(40);

    await fb.locator('.fbd-rect').click({ button: 'right' });
    await page.locator('.ctxmenu .ctx-item', { hasText: 'Use compact pins' }).click();
    await expect(fb.locator('.fbd-pin.out')).toHaveCount(1);
    await expect(fb.locator('.fbd-pin.in')).toHaveCount(0);
  });

  test('the badge click opens the pins editor', async ({ page }) => {
    await addWiredHaInput(page);
    const fb = blockByType(page, 'FB_HaEntity');
    await expect(fb.locator('.fbd-pinmore')).toBeVisible({ timeout: 15_000 });
    /* SVG text elements need a real mouse click at their position —
       locator.click() works but the +N text is tiny; click its center */
    await fb.locator('.fbd-pinmore').click({ force: true });
    await expect(page.locator('fbd-canvas .fbd-settingsbox')).toBeVisible();
  });
});
