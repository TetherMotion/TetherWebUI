import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  connectDashboard,
  dragWire,
  edKind,
  freshPlcProject,
  newPou,
  openBlockLibrary,
  openFreshIde,
  openPlcIde,
  openPou,
  paletteItem,
  pin,
  projectJson,
} from './plc-helpers';

async function ideProject(page: Page): Promise<any> {
  return page.evaluate(() => {
    const el = document.querySelector('tether-plc-ide') as any;
    return JSON.parse(JSON.stringify(el.project));
  });
}

function firstNet(project: any): any {
  return project.fbd.pous[0].networks[0];
}

function idsUnique(net: any): void {
  const ids = [...net.blocks, ...net.wires].map((n: any) => n.id);
  expect(new Set(ids).size).toBe(ids.length);
}

function assertAutoconnect(net: any): void {
  const device = net.blocks.find((b: any) => b.kind === 'device');
  const vars = net.blocks.filter((b: any) => b.kind === 'variable');
  expect(device).toBeTruthy();
  expect(vars).toHaveLength(4);
  expect(net.wires).toHaveLength(4);
  const byId = new Map(net.blocks.map((b: any) => [b.id, b]));
  for (const w of net.wires) {
    expect(byId.get(w.src.block).kind).toBe('variable');
    expect(byId.get(w.dsts[0].block).kind).toBe('device');
  }
  const ys = vars.map((b: any) => b.pos.y).sort((a: number, b: number) => a - b);
  for (let i = 1; i < ys.length; i++) expect(ys[i] - ys[i - 1]).toBeGreaterThanOrEqual(4);
}

async function selectWireNearSource(page: Page, src: Locator): Promise<void> {
  const p = await pin(src, 'out').boundingBox();
  if (!p) throw new Error('source pin not visible');
  await page.mouse.click(p.x + 12, p.y + p.height / 2);
}

async function dragBlock(page: Page, loc: Locator, dx: number, dy: number): Promise<void> {
  const rect = loc.locator('.fbd-rect');
  const box = await rect.boundingBox();
  if (!box) throw new Error('block not visible');
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 12 });
  await page.mouse.up();
}

function outBlocks(page: Page): Locator {
  return page.locator('fbd-canvas .fbd-block').filter({ has: page.locator('.fbd-pin.out') });
}

function exactBlock(page: Page, title: string): Locator {
  return page
    .locator('fbd-canvas .fbd-block')
    .filter({ has: page.locator('.fbd-title', { hasText: new RegExp(`^${title}(?:\\s|\\(|$)`) }) });
}

async function addWiredEl2004(page: Page): Promise<void> {
  await openFreshIde(page);
  await newPou(page, 'program');
  await page.locator('.rail-act', { hasText: 'Devices' }).click();
  await expect(page.locator('.plc-dev-doc')).toBeVisible();
  const term = page.locator('.plc-dev-term').filter({ hasText: 'EL2004' });
  await term.locator('.plc-dev-zap').click();
  await openPou(page, 'POU1');
  await expect(page.locator('fbd-canvas .fbd-block')).toHaveCount(5);
}

test.describe('FBD interaction regressions', () => {
  test('wired device autoconnect uses unique ids, spaced vars and left-to-right wires', async ({
    page,
  }) => {
    await addWiredEl2004(page);

    const project = await ideProject(page);
    const net = firstNet(project);
    idsUnique(net);
    assertAutoconnect(net);

    const device = exactBlock(page, 'EL2004');
    const devRect = await device.locator('.fbd-rect').boundingBox();
    expect(devRect).toBeTruthy();
    const devIn = await device.locator('.fbd-pin.in').first().boundingBox();
    expect(devIn!.x).toBeLessThan(devRect!.x + devRect!.width * 0.2);

    const vars = outBlocks(page);
    await expect(vars).toHaveCount(4);
    const varRect = await vars.first().locator('.fbd-rect').boundingBox();
    const varOut = await vars.first().locator('.fbd-pin.out').first().boundingBox();
    expect(varOut!.x).toBeGreaterThan(varRect!.x + varRect!.width * 0.8);

    const wires = page.locator('fbd-canvas polyline.fbd-line');
    await expect(wires).toHaveCount(4);
    for (let i = 0; i < 4; i++) {
      const box = await wires.nth(i).boundingBox();
      expect(box).toBeTruthy();
      expect(box!.x).toBeLessThan(devRect!.x);
    }
  });

  test('clicking and dragging the bottom block selects and moves only that block', async ({ page }) => {
    await addWiredEl2004(page);

    const before = await ideProject(page);
    const netBefore = firstNet(before);
    const bottom = outBlocks(page).last();
    const title = (await bottom.locator('.fbd-title').textContent())!;
    await dragBlock(page, bottom, 90, 70);
    await expect(page.locator('fbd-canvas .fbd-block.sel')).toHaveCount(1);
    await expect(page.locator('fbd-canvas .fbd-block.sel .fbd-title')).toHaveText(title);

    const after = await ideProject(page);
    const netAfter = firstNet(after);
    const moved = netAfter.blocks.find((b: any) => b.name === title);
    const old = netBefore.blocks.find((b: any) => b.name === title);
    expect(moved.pos).not.toEqual(old.pos);
    for (const b of netBefore.blocks) {
      if (b.name === title) continue;
      expect(netAfter.blocks.find((x: any) => x.id === b.id).pos).toEqual(b.pos);
    }
  });

  test('mouse-drag creates a wire and reconnecting its dst moves it to another pin', async ({
    page,
  }) => {
    await openFreshIde(page);
    await newPou(page, 'program');
    await edKind(page, 'FBD');
    await page.waitForSelector('fbd-canvas svg');
    await page.locator('fbd-canvas .fbd-palette button[title*="variable input"]').click();
    await page.locator('fbd-canvas .fbd-palette button[title*="variable output"]').click();
    await page.locator('fbd-canvas .fbd-palette button[title*="variable output"]').click();
    await page.locator('fbd-canvas .fbd-palette button[title*="variable input"]').click();
    await expect(page.locator('fbd-canvas .fbd-block')).toHaveCount(4);

    const src = exactBlock(page, 'v0');
    const dst = exactBlock(page, 'v1');
    const other = exactBlock(page, 'v2');
    await dragWire(page, pin(src, 'out'), pin(dst, 'in'));
    await expect(page.locator('fbd-canvas .fbd-wire')).toHaveCount(1);

    const srcRect = await src.locator('.fbd-rect').boundingBox();
    const srcOut = await pin(src, 'out').boundingBox();
    const dstRect = await dst.locator('.fbd-rect').boundingBox();
    const dstIn = await pin(dst, 'in').boundingBox();
    expect(srcOut!.x).toBeGreaterThan(srcRect!.x + srcRect!.width * 0.8);
    expect(dstIn!.x).toBeLessThan(dstRect!.x + dstRect!.width * 0.2);

    await selectWireNearSource(page, src);
    await expect(page.locator('fbd-canvas .fbd-wire-end')).toHaveCount(2);
    await dragWire(page, page.locator('fbd-canvas .fbd-wire-end').last(), pin(other, 'in'));

    let project = await ideProject(page);
    let net = firstNet(project);
    expect(net.wires).toHaveLength(1);
    const otherId = net.blocks.find((b: any) => b.name === 'v2').id;
    expect(net.wires[0].dsts[0].block).toBe(otherId);
    await expect(page.locator('fbd-canvas .fbd-wire')).toHaveCount(1);

    const src2 = exactBlock(page, 'v3');
    await selectWireNearSource(page, src);
    await expect(page.locator('fbd-canvas .fbd-wire-end')).toHaveCount(2);
    await dragWire(page, page.locator('fbd-canvas .fbd-wire-end').first(), pin(src2, 'out'));

    project = await ideProject(page);
    net = firstNet(project);
    expect(net.wires).toHaveLength(1);
    const src2Id = net.blocks.find((b: any) => b.name === 'v3').id;
    expect(net.wires[0].src.block).toBe(src2Id);
  });

  test('the doc card closes the moment a wire drag starts and stays closed mid-drag', async ({
    page,
  }) => {
    await openFreshIde(page);
    await newPou(page, 'program');
    await edKind(page, 'FBD');
    await page.waitForSelector('fbd-canvas svg');
    await page.locator('fbd-canvas .fbd-palette button[title*="variable input"]').click();
    await page.locator('fbd-canvas .fbd-palette button[title*="variable output"]').click();
    await expect(page.locator('fbd-canvas .fbd-block')).toHaveCount(2);

    const src = exactBlock(page, 'v0');
    const dst = exactBlock(page, 'v1');
    // hover the source block — its documentation card opens
    const srcBox = await src.locator('.fbd-rect').boundingBox();
    await page.mouse.move(srcBox!.x + srcBox!.width / 2, srcBox!.y + 8, { steps: 4 });
    await expect(page.locator('.block-doc-tip')).toBeVisible();

    // press the out pin and start dragging — the card must close at once:
    // pointer capture retargets events, so without an explicit close the
    // card would float over the very pins the user is aiming at
    const out = await pin(src, 'out').boundingBox();
    await page.mouse.move(out!.x + out!.width / 2, out!.y + out!.height / 2, { steps: 3 });
    await page.mouse.down();
    await page.mouse.move(out!.x + out!.width / 2 + 30, out!.y + 40, { steps: 3 });
    await expect(page.locator('.block-doc-tip')).toHaveCount(0);

    // hovering the drop target mid-drag must not pop a new card either
    const inBox = await pin(dst, 'in').boundingBox();
    await page.mouse.move(inBox!.x + inBox!.width / 2, inBox!.y + inBox!.height / 2, { steps: 5 });
    await expect(page.locator('.block-doc-tip')).toHaveCount(0);
    await page.mouse.up();
    await expect(page.locator('fbd-canvas .fbd-wire')).toHaveCount(1);

    // and ordinary hover documentation still works afterwards
    const dstBox = await dst.locator('.fbd-rect').boundingBox();
    await page.mouse.move(dstBox!.x + dstBox!.width / 2, dstBox!.y + 8, { steps: 4 });
    await expect(page.locator('.block-doc-tip')).toBeVisible();
  });

  test('loading a duplicate-id project repairs ids, wire endpoints and overlapping vars', async ({
    page,
  }) => {
    const broken = {
      fbd: {
        schema: 'fbd.v1',
        project: 'broken',
        data_types: [],
        global_vars: [],
        tasks: [],
        pous: [
          {
            id: 'POU1',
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
                blocks: [
                  {
                    id: 1,
                    kind: 'device',
                    type_ref: 'EL2004',
                    pos: { x: 21, y: 6 },
                    params: {},
                    exec_order: 0,
                    negated: [],
                    comment: '',
                    endpoint: 'EtherCAT/el2004.c1',
                    pins: ['DO0', 'DO1', 'DO2', 'DO3'].map((name) => ({
                      name,
                      kind: 'var_input',
                      type: 'BOOL',
                    })),
                  },
                  ...['DO0', 'DO1', 'DO2', 'DO3'].map((name, i) => ({
                    id: 1,
                    kind: 'variable',
                    type_ref: '',
                    role: 'in',
                    name: `EtherCATel2004c1_${name}`,
                    pos: { x: 2, y: 2 + i },
                    params: {},
                    exec_order: 0,
                    negated: [],
                    comment: '',
                  })),
                ],
                wires: ['DO0', 'DO1', 'DO2', 'DO3'].map((port) => ({
                  id: 1,
                  src: { block: 1, port: '' },
                  dsts: [{ block: 1, port }],
                })),
              },
            ],
          },
        ],
      },
      stSources: {},
    };
    await freshPlcProject(page);
    await page.addInitScript((doc) => {
      localStorage.setItem('tether.plc.project.v1', JSON.stringify(doc));
    }, broken);
    await connectDashboard(page);
    await openPlcIde(page);
    await openPou(page, 'POU1');
    await expect(page.locator('fbd-canvas .fbd-block')).toHaveCount(5);

    const project = await ideProject(page);
    const net = firstNet(project);
    idsUnique(net);
    assertAutoconnect(net);

    const device = exactBlock(page, 'EL2004');
    const devRect = await device.locator('.fbd-rect').boundingBox();
    for (let i = 0; i < 4; i++) {
      const box = await page.locator('fbd-canvas polyline.fbd-line').nth(i).boundingBox();
      expect(box!.x).toBeLessThan(devRect!.x);
    }

    const before = firstNet(await ideProject(page));
    const bottom = outBlocks(page).last();
    const title = (await bottom.locator('.fbd-title').textContent())!;
    await dragBlock(page, bottom, 80, 60);
    await expect(page.locator('fbd-canvas .fbd-block.sel')).toHaveCount(1);
    await expect(page.locator('fbd-canvas .fbd-block.sel .fbd-title')).toHaveText(title);
    const after = firstNet(await ideProject(page));
    const moved = after.blocks.find((b: any) => b.name === title);
    const old = before.blocks.find((b: any) => b.name === title);
    expect(moved.pos).not.toEqual(old.pos);

    const saved = firstNet(await projectJson(page));
    idsUnique(saved);
    assertAutoconnect(saved);
  });

  test('adding two wired devices keeps every block and wire id unique', async ({ page }) => {
    await addWiredEl2004(page);
    await page.locator('.rail-act', { hasText: 'Devices' }).click();
    const term = page.locator('.plc-dev-term').filter({ hasText: 'EL2004' });
    await term.locator('.plc-dev-zap').click();
    await openPou(page, 'POU1');
    await expect(page.locator('fbd-canvas .fbd-block')).toHaveCount(10);

    const net = firstNet(await ideProject(page));
    idsUnique(net);
    const vars = net.blocks.filter((b: any) => b.kind === 'variable');
    expect(vars).toHaveLength(8);
    expect(net.wires).toHaveLength(8);
    const ys = vars.map((b: any) => b.pos.y).sort((a: number, b: number) => a - b);
    for (let i = 1; i < ys.length; i++) expect(ys[i] - ys[i - 1]).toBeGreaterThanOrEqual(4);
  });

  test('dragging the corner handle resizes the selected block and persists it', async ({ page }) => {
    await openFreshIde(page);
    await newPou(page, 'program');
    await edKind(page, 'FBD');
    await page.waitForSelector('fbd-canvas svg');
    await page.locator('fbd-canvas .fbd-palette button[title*="variable input"]').click();
    await exactBlock(page, 'v0').locator('.fbd-rect').click();
    const handle = page.locator('fbd-canvas .fbd-resize');
    await expect(handle).toBeVisible();
    const hb = await handle.boundingBox();
    await page.mouse.move(hb!.x + hb!.width / 2, hb!.y + hb!.height / 2);
    await page.mouse.down();
    await page.mouse.move(hb!.x + hb!.width / 2 + 110, hb!.y + hb!.height / 2 + 70, { steps: 10 });
    await page.mouse.up();

    const net = firstNet(await projectJson(page));
    const b = net.blocks[0];
    expect(b.w).toBeGreaterThan(7 * 14);
    expect(b.h).toBeGreaterThan(2 * 24);
    const rect = await page.locator('fbd-canvas .fbd-block .fbd-rect').first().getAttribute('width');
    expect(Number(rect)).toBe(b.w);
  });

  test('block drag and resize track the pointer at 100% zoom', async ({ page }) => {
    await openFreshIde(page);
    await newPou(page, 'program');
    await edKind(page, 'FBD');
    await page.waitForSelector('fbd-canvas svg');
    await page.locator('fbd-canvas .fbd-palette button[title*="variable input"]').click();
    const b = exactBlock(page, 'v0');
    const rect = b.locator('.fbd-rect');
    await rect.click();
    const before = await rect.boundingBox();
    await page.mouse.move(before!.x + before!.width / 2, before!.y + before!.height / 2);
    await page.mouse.down();
    await page.mouse.move(
      before!.x + before!.width / 2 + 120,
      before!.y + before!.height / 2 + 80,
      { steps: 10 },
    );
    await page.mouse.up();
    const moved = await rect.boundingBox();
    expect(Math.abs(moved!.x - before!.x - 120)).toBeLessThan(18);
    expect(Math.abs(moved!.y - before!.y - 80)).toBeLessThan(18);

    const preResize = await rect.boundingBox();
    const handle = await page.locator('fbd-canvas .fbd-resize').boundingBox();
    await page.mouse.move(handle!.x + handle!.width / 2, handle!.y + handle!.height / 2);
    await page.mouse.down();
    await page.mouse.move(
      handle!.x + handle!.width / 2 + 120,
      handle!.y + handle!.height / 2 + 70,
      { steps: 10 },
    );
    await page.mouse.up();
    const postResize = await rect.boundingBox();
    expect(Math.abs(postResize!.width - preResize!.width - 120)).toBeLessThan(18);
    expect(Math.abs(postResize!.height - preResize!.height - 70)).toBeLessThan(18);
  });

  test('double-click and context menu open the full block settings dialog', async ({ page }) => {
    await openFreshIde(page);
    await newPou(page, 'program');
    await edKind(page, 'FBD');
    await page.waitForSelector('fbd-canvas svg');
    await page.locator('fbd-canvas .fbd-palette button[title*="variable input"]').click();
    await openBlockLibrary(page);
    await paletteItem(page, 'TON').first().click();

    const v0 = exactBlock(page, 'v0');
    await v0.locator('.fbd-rect').dblclick();
    const dlg = page.locator('fbd-canvas .fbd-settingsbox');
    await expect(dlg).toBeVisible();
    await expect(dlg).toContainText('comment');
    await expect(dlg).toContainText('role');
    await dlg.locator('.fbd-settings-h .chip-btn').click();
    await expect(dlg).toHaveCount(0);

    const ton = exactBlock(page, 'TON');
    await ton.locator('.fbd-rect').click({ button: 'right' });
    await page.locator('.ctx-item', { hasText: 'Edit settings…' }).click();
    await expect(dlg).toBeVisible();
    await expect(dlg).toContainText('inst');
    await expect(dlg.locator('.fbd-pinparams')).toBeVisible();
    await dlg.locator('.fbd-settings-h .chip-btn').click();
  });

  test('device block settings expose endpoint and channel table', async ({ page }) => {
    await addWiredEl2004(page);
    const dev = exactBlock(page, 'EL2004');
    await dev.locator('.fbd-rect').dblclick();
    const dlg = page.locator('fbd-canvas .fbd-settingsbox');
    await expect(dlg).toBeVisible();
    await expect(dlg.locator('.fbd-devedit')).toBeVisible();
    await expect(dlg.locator('.fbd-devep input')).toHaveValue('el2004.c1');
    await expect(dlg.locator('.fbd-devtbl tbody tr:has(td)')).toHaveCount(4);
  });

  test('saved project after autoconnect has unique ids', async ({ page }) => {
    await addWiredEl2004(page);
    const bottom = outBlocks(page).last();
    await dragBlock(page, bottom, 50, 40);
    const saved = await projectJson(page);
    const net = firstNet(saved);
    idsUnique(net);
    assertAutoconnect(net);
  });
});
