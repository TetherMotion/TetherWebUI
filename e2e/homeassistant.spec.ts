import { expect, test } from '@playwright/test';
import {
  act,
  block,
  blockByType,
  connectDashboard,
  dismissTplPicker,
  edKind,
  newPou,
  openFreshIde,
  openPlcIde,
  openPou,
  pane,
  projectJson,
} from './plc-helpers';

/** Home Assistant workspace: multi-instance tabs, catalog-or-FBD signal
    onboarding, and the explicit input/output split. */
test.describe('Home Assistant workspace', () => {
  test('creates a switch input catalog entry and inserts it into FBD on demand', async ({
    page,
  }, testInfo) => {
    await openFreshIde(page);
    await connectDashboard(page);
    await openPlcIde(page);
    await newPou(page, 'program');
    await act(page, 'Configure');
    await dismissTplPicker(page);
    await pane(page, 'Home Assistant');

    await expect(page.locator('.plc-ha-add')).toBeVisible();
    await page.locator('.plc-ha-add input').fill('Home');
    await page.locator('.plc-ha-add button', { hasText: '+ add instance' }).click();
    await expect(page.locator('.plc-ha-insttab', { hasText: 'Home' })).toBeVisible();
    await expect(page.locator('.plc-ha-subtab', { hasText: 'inputs' })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('ha-instance-inputs.png') });

    await page.locator('input[placeholder*="Kitchen switch"]').fill('Kitchen switch');
    await page.locator('.plc-ha-pane input[type="checkbox"]').first().uncheck();
    await page.locator('button', { hasText: '+ create input' }).click();
    await expect(page.locator('.plc-ha-table').first()).toContainText('kitchen_switch');
    let proj = await projectJson(page);
    expect(proj.haSignals).toHaveLength(1);
    expect(proj.haSignals[0]).toMatchObject({
      instance: 'home',
      role: 'input',
      binding: { kind: 2, objId: 'kitchen_switch', ty: 'BOOL' },
    });
    const blocksBefore = proj.fbd.pous.flatMap((p: any) =>
      p.networks.flatMap((n: any) => n.blocks),
    );
    expect(blocksBefore.some((b: any) => b.type_ref === 'FB_HaEntity')).toBe(false);
    await page.screenshot({ path: testInfo.outputPath('ha-input-catalog.png') });

    await page.locator('button', { hasText: '+ FBD' }).first().click();
    proj = await projectJson(page);
    expect(proj.haSignals).toHaveLength(1);
    const ha = proj.fbd.pous[0].networks[0].blocks.find((b: any) => b.type_ref === 'FB_HaEntity');
    expect(ha.params.Kind).toBe('2');
    expect(ha.params.ObjId).toBe("'kitchen_switch'");
    /* bare insertion: JUST the block — no pre-connected variables or
       wires — presenting exactly its state output pin */
    const wires = proj.fbd.pous[0].networks[0].wires;
    expect(wires).toHaveLength(0);
    expect(ha.pins_show).toEqual(['OutBVal']);
    await expect(page.locator('.plc-ha-table').first()).toContainText('switch');
    await page.screenshot({ path: testInfo.outputPath('ha-input-fbd.png') });
  });

  test('inputs wire read-only by default; the bidirectional opt-in wires both sides', async ({
    page,
  }) => {
    await openFreshIde(page);
    await connectDashboard(page);
    await openPlcIde(page);
    await newPou(page, 'program');
    await act(page, 'Configure');
    await dismissTplPicker(page);
    await pane(page, 'Home Assistant');

    await page.locator('.plc-ha-add input').fill('Home');
    await page.locator('.plc-ha-add button', { hasText: '+ add instance' }).click();

    // default: read-only — no bidirectional wiring for a switch input
    await page.locator('input[placeholder*="Kitchen switch"]').fill('Wall switch');
    await page.locator('.plc-ha-check', { hasText: 'add to FBD now' }).locator('input').uncheck();
    await page.locator('button', { hasText: '+ create input' }).click();
    await expect(page.locator('.plc-ha-table').first()).toContainText('wall_switch');
    await page.locator('button', { hasText: '+ FBD' }).first().click();
    let proj = await projectJson(page);
    expect(proj.fbd.pous[0].networks[0].wires).toHaveLength(0);
    const wallBlk = proj.fbd.pous[0].networks[0].blocks.find(
      (b: any) => b.params?.ObjId === "'wall_switch'",
    );
    expect(wallBlk.pins_show).toEqual(['OutBVal']);

    // opt-in: the bidirectional checkbox wires the control side too
    await page.locator('input[placeholder*="Kitchen switch"]').fill('Den light');
    await page
      .locator('.plc-ha-check', { hasText: 'bidirectional' })
      .locator('input')
      .check();
    await page.locator('button', { hasText: '+ create input' }).click();
    await expect(page.locator('.plc-ha-table').first()).toContainText('den_light');
    await page.locator('button', { hasText: '+ FBD' }).nth(1).click();
    proj = await projectJson(page);
    expect(proj.fbd.pous[0].networks[0].wires).toHaveLength(0);
    const denBlk = proj.fbd.pous[0].networks[0].blocks.find(
      (b: any) => b.params?.ObjId === "'den_light'",
    );
    /* bidirectional opt-in: still bare, but the block presents BOTH
       primary pins — control input and state output */
    expect(denBlk.pins_show).toEqual(['BVal', 'OutBVal']);
    expect(proj.haSignals[1].binding.direction).toBe('both');
    expect(proj.haSignals[0].binding.direction).toBe('ha_to_plc');
  });

  test('legacy catalog entries (stale direction both, no opt-in flag) insert output-pin-only', async ({
    page,
  }) => {
    /* reproduce the upgrade path: an entry created before read-only
       inputs carries direction 'both' with no explicit bidirectional
       flag — the user declared an INPUT, so insertion must still present
       exactly the state output pin */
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

    // mutate the stored entry into its legacy shape: direction 'both',
    // no explicit opt-in flag — what pre-upgrade projects carry
    await page.evaluate(() => {
      const d = JSON.parse(localStorage.getItem('tether.plc.project.v1')!);
      d.haSignals[0].binding.direction = 'both';
      delete d.haSignals[0].binding.bidirectional;
      localStorage.setItem('tether.plc.project.v1', JSON.stringify(d));
    });
    await page.reload();
    await openPlcIde(page);
    await act(page, 'Configure');
    await pane(page, 'Home Assistant');
    await expect(page.locator('.plc-ha-table').first()).toContainText('kitchen_switch');
    await page.locator('button', { hasText: '+ FBD' }).first().click();

    await act(page, 'Program');
    await openPlcIde(page);
    await openPou(page, 'POU1');
    await edKind(page, 'FBD');
    const fb = blockByType(page, 'FB_HaEntity');
    await expect(fb.locator('.fbd-pin.out')).toHaveCount(1, { timeout: 15_000 });
    await expect(fb.locator('.fbd-pin.in')).toHaveCount(0);
    const proj = await projectJson(page);
    expect(proj.fbd.pous[0].networks[0].blocks[0].pins_show).toEqual(['OutBVal']);
  });

  test('an entry created with the bidirectional opt-in keeps both primary pins', async ({
    page,
  }) => {
    await openFreshIde(page);
    await newPou(page, 'program');
    await act(page, 'Configure');
    await dismissTplPicker(page);
    await pane(page, 'Home Assistant');
    await page.locator('.plc-ha-add input').fill('Home');
    await page.locator('.plc-ha-add button', { hasText: '+ add instance' }).click();
    await page.locator('input[placeholder*="Kitchen switch"]').fill('Kitchen switch');
    // opt into bidirectional, do not add to FBD yet
    await page.locator('.plc-ha-pane input[type="checkbox"]').nth(1).check();
    await page.locator('.plc-ha-pane input[type="checkbox"]').first().uncheck();
    await page.locator('button', { hasText: '+ create input' }).click();
    await expect(page.locator('.plc-ha-table').first()).toContainText('kitchen_switch');
    await page.locator('button', { hasText: '+ FBD' }).first().click();

    await act(page, 'Program');
    await openPlcIde(page);
    await openPou(page, 'POU1');
    await edKind(page, 'FBD');
    const fb = blockByType(page, 'FB_HaEntity', 'Kitchen switch');
    await expect(fb.locator('.fbd-pin.out')).toHaveCount(1, { timeout: 15_000 });
    await expect(fb.locator('.fbd-pin.in')).toHaveCount(1);
    const proj = await projectJson(page);
    expect(proj.fbd.pous[0].networks[0].blocks[0].pins_show).toEqual(['BVal', 'OutBVal']);
  });

  test('supports independent named instances and both output kinds', async ({ page }, testInfo) => {
    await openFreshIde(page);
    await connectDashboard(page);
    await openPlcIde(page);
    await newPou(page, 'program');
    await act(page, 'Configure');
    await dismissTplPicker(page);
    await pane(page, 'Home Assistant');

    await page.locator('.plc-ha-add input').fill('Home');
    await page.locator('.plc-ha-add button', { hasText: '+ add instance' }).click();
    await page.locator('.plc-ha-newinst').fill('Cabin');
    await page.locator('.plc-ha-insttabs button', { hasText: '+ add' }).click();
    await expect(page.locator('.plc-ha-insttab')).toHaveCount(2);

    await page.locator('.plc-ha-subtab', { hasText: 'connection' }).click();
    await page.locator('.plc-ha-conn input').first().fill('http://cabin.local:8123');
    await page.locator('.plc-ha-conn input').first().blur();
    await page.locator('.plc-ha-insttab', { hasText: 'Home' }).click();
    await expect(page.locator('.plc-ha-conn input').first()).toHaveValue(
      'http://homeassistant.local:8123',
    );
    await page.locator('.plc-ha-insttab', { hasText: 'Cabin' }).click();
    await expect(page.locator('.plc-ha-conn input').first()).toHaveValue('http://cabin.local:8123');
    await page.screenshot({ path: testInfo.outputPath('ha-instance-connection.png') });

    await page.locator('.plc-ha-subtab', { hasText: 'outputs' }).click();
    await page.locator('input[placeholder*="Oven temperature"]').fill('Oven temperature');
    await page.locator('.plc-ha-pane input[type="checkbox"]').first().uncheck();
    await page.locator('button', { hasText: '+ create output' }).click();
    await page.locator('input[placeholder*="Oven temperature"]').fill('Pump running');
    await page.locator('.plc-ha-pane select').first().selectOption('1');
    await page.locator('button', { hasText: '+ create output' }).click();
    await expect(page.locator('.plc-ha-table').first()).toContainText('sensor');
    await expect(page.locator('.plc-ha-table').first()).toContainText('binary_sensor');
    const proj = await projectJson(page);
    const cabinSignals = proj.haSignals.filter((x: any) => x.instance === 'cabin');
    expect(cabinSignals.map((x: any) => x.binding.kind)).toEqual([0, 1]);
    await page.screenshot({ path: testInfo.outputPath('ha-outputs.png') });
  });
});
