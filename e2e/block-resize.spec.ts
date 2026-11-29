import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  connectDashboard,
  edKind,
  freshPlcProject,
  newPou,
  openFreshIde,
  openPlcIde,
  openPou,
} from './plc-helpers';

const BLOCK_IDS = [1, 2, 3, 4, 5, 6, 7];
const LABELS: Record<number, string> = {
  1: 'vA',
  2: 'AND',
  3: 'TON',
  4: 'F_TEST',
  5: 'ST',
  6: 'DEV1',
  7: 'jump_target',
};

function fixture() {
  const blocks: any[] = [
    { id: 1, kind: 'variable', type_ref: '', role: 'in', name: 'vA', pos: { x: 2, y: 2 } },
    { id: 2, kind: 'operator', type_ref: 'AND', pos: { x: 12, y: 2 } },
    { id: 3, kind: 'fb', type_ref: 'TON', instance: 'i1', pos: { x: 22, y: 2 } },
    { id: 4, kind: 'function', type_ref: 'F_TEST', pos: { x: 32, y: 2 } },
    {
      id: 5,
      kind: 'st',
      type_ref: 'ST',
      pos: { x: 42, y: 2 },
      params: { CODE: 'OUT := IN;' },
      pins: [
        { name: 'IN', kind: 'var_input', type: 'REAL' },
        { name: 'OUT', kind: 'var_output', type: 'REAL' },
      ],
    },
    {
      id: 6,
      kind: 'device',
      type_ref: 'DEV1',
      pos: { x: 52, y: 2 },
      endpoint: 'dev.c1',
      pins: [{ name: 'DO0', kind: 'var_input', type: 'BOOL' }],
    },
    { id: 7, kind: 'jump_target', type_ref: '', pos: { x: 62, y: 2 } },
  ].map((b) => ({
    params: {},
    exec_order: 0,
    negated: [],
    comment: '',
    ...b,
  }));
  return {
    fbd: {
      schema: 'fbd.v1',
      project: 'kinds',
      data_types: [],
      global_vars: [],
      tasks: [],
      pous: [
        {
          id: 'P1',
          name: 'POU1',
          kind: 'program',
          en_eno: 'off',
          interface: [],
          networks: [
            {
              id: 'net1',
              kind: 'fbd',
              label: '',
              comments: [],
              assocs: [],
              labels: [],
              jumps: [],
              returns: [],
              blocks,
              wires: [{ id: 10, src: { block: 1, port: '' }, dsts: [{ block: 2, port: 0 }] }],
            },
          ],
        },
      ],
    },
    stSources: {},
  };
}

function exactBlock(page: Page, title: string): Locator {
  return page
    .locator('fbd-canvas .fbd-block')
    .filter({ has: page.locator('.fbd-title', { hasText: new RegExp(`^${title}(?:\\s|\\(|$)`) }) });
}

async function openFixture(page: Page): Promise<void> {
  await freshPlcProject(page);
  await page.addInitScript((doc) => {
    if (sessionStorage.getItem('__fixtureLoaded')) return;
    sessionStorage.setItem('__fixtureLoaded', '1');
    localStorage.setItem('tether.plc.project.v1', JSON.stringify(doc));
  }, fixture());
  await connectDashboard(page);
  await openPlcIde(page);
  await openPou(page, 'POU1');
  await expect(page.locator('fbd-canvas .fbd-block')).toHaveCount(7);
}

async function project(page: Page): Promise<any> {
  return page.evaluate(() => {
    const el = document.querySelector('tether-plc-ide') as any;
    return JSON.parse(JSON.stringify(el.project));
  });
}

function net(p: any): any {
  return p.fbd.pous[0].networks[0];
}

async function resize(page: Page, block: Locator, dx: number, dy: number): Promise<void> {
  await block.locator('.fbd-rect').click();
  const handle = page.locator('fbd-canvas .fbd-resize');
  await expect(handle).toBeVisible();
  const b = await handle.boundingBox();
  await page.mouse.move(b!.x + b!.width / 2, b!.y + b!.height / 2);
  await page.mouse.down();
  await page.mouse.move(b!.x + b!.width / 2 + dx, b!.y + b!.height / 2 + dy, { steps: 8 });
  await page.mouse.up();
}

test.describe('block resize + full editors', () => {
  test('resizes every FBD block kind and persists w/h', async ({ page }) => {
    await openFixture(page);
    for (const id of BLOCK_IDS) {
      const block = page.locator(`fbd-canvas .fbd-block[data-block="${id}"]`);
      const before = net(await project(page)).blocks.find((b: any) => b.id === id);
      await resize(page, block, 14, 28);
      const after = net(await project(page)).blocks.find((b: any) => b.id === id);
      expect(after.w, `${LABELS[id]} width`).toBeGreaterThan(0);
      expect(after.h, `${LABELS[id]} height`).toBeGreaterThan(0);
      expect(after.w !== before.w || after.h !== before.h, `${LABELS[id]} changed`).toBe(true);
    }
  });

  test('resize handle is single-selection only, moves wire geometry and survives reload', async ({
    page,
  }) => {
    await openFixture(page);
    const vA = page.locator('fbd-canvas .fbd-block[data-block="1"]');
    await vA.locator('.fbd-rect').click();
    await expect(page.locator('fbd-canvas .fbd-resize')).toHaveCount(1);

    await page.locator('fbd-canvas .fbd-block[data-block="2"]').locator('.fbd-rect').click({ modifiers: ['Shift'] });
    await expect(page.locator('fbd-canvas .fbd-resize')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await vA.locator('.fbd-rect').click();
    await expect(page.locator('fbd-canvas .fbd-resize')).toHaveCount(1);

    const beforePin = await vA.locator('.fbd-pin.out').boundingBox();
    const beforeWire = await page.locator('fbd-canvas polyline.fbd-line').first().boundingBox();
    await resize(page, vA, 42, 28);
    const afterPin = await vA.locator('.fbd-pin.out').boundingBox();
    const afterWire = await page.locator('fbd-canvas polyline.fbd-line').first().boundingBox();
    expect(afterPin!.x).toBeGreaterThan(beforePin!.x);
    expect(afterWire!.x).toBeGreaterThan(beforeWire!.x);

    const saved = net(await project(page)).blocks.find((b: any) => b.id === 1);
    await page.reload();
    await connectDashboard(page);
    await openPlcIde(page);
    await openPou(page, 'POU1');
    const rect = await vA.locator('.fbd-rect').getAttribute('width');
    expect(Number(rect)).toBe(saved.w);
  });

  test('every FBD block kind opens the full settings editor', async ({ page }) => {
    await openFixture(page);
    const dlg = page.locator('fbd-canvas .fbd-settingsbox');
    for (const id of BLOCK_IDS) {
      const b = page.locator(`fbd-canvas .fbd-block[data-block="${id}"]`);
      if (id === 7) {
        await b.locator('.fbd-rect').click({ button: 'right' });
        await page.locator('.ctx-item', { hasText: 'Edit settings…' }).click();
      } else {
        await b.locator('.fbd-rect').dblclick();
      }
      await expect(dlg, `block ${id}`).toBeVisible();
      await expect(dlg).toContainText('comment');
      if (id === 6) await expect(dlg.locator('.fbd-devedit')).toBeVisible();
      if (id === 5) await expect(dlg.locator('.fbd-stcode')).toBeVisible();
      if (id === 3) await expect(dlg).toContainText('inst');
      if (id === 2) await expect(dlg).toContainText('params');
      await dlg.locator('.fbd-settings-h .chip-btn').click();
      await expect(dlg).toHaveCount(0);
    }
  });

  test('LD contacts, coils and boxes open the full settings editor', async ({ page }) => {
    await openFreshIde(page);
    await newPou(page, 'program');
    await edKind(page, 'FBD');
    await page.locator('button', { hasText: '+ ld' }).click();
    await expect(page.locator('ld-canvas')).toBeVisible();
    const svg = page.locator('ld-canvas .ld-svg');
    const box = await svg.boundingBox();
    await page.locator('ld-canvas .chip-btn', { hasText: 'NO | |' }).click();
    await page.mouse.click(box!.x + 120, box!.y + 120);
    await page.locator('ld-canvas .chip-btn', { hasText: 'coil -( )-' }).click();
    await page.mouse.click(box!.x + 300, box!.y + 120);
    await page.locator('ld-canvas .chip-btn', { hasText: 'box' }).click();
    await page.mouse.click(box!.x + 500, box!.y + 120);
    await expect(page.locator('ld-canvas .ld-sym')).toHaveCount(3);

    const dlg = page.locator('ld-canvas .fbd-settingsbox');
    for (const sym of await page.locator('ld-canvas .ld-sym').all()) {
      await sym.dispatchEvent('dblclick');
      await expect(dlg).toBeVisible();
      await expect(dlg).toContainText('comment');
      await dlg.locator('.fbd-settings-h .chip-btn').click();
      await expect(dlg).toHaveCount(0);
    }
  });
});
