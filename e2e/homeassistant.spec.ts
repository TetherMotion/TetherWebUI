import { expect, test } from '@playwright/test';
import {
  act,
  connectDashboard,
  dismissTplPicker,
  freshPlcProject,
  newPou,
  openPlcIde,
  pane,
  projectJson,
} from './plc-helpers';

/** Home Assistant workspace: multi-instance tabs, catalog-or-FBD signal
    onboarding, and the explicit input/output split. */
test.describe('Home Assistant workspace', () => {
  test('creates a switch input catalog entry and inserts it into FBD on demand', async ({
    page,
  }, testInfo) => {
    await freshPlcProject(page);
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
    /* an input wires read-only: exactly one wire, OutBVal → variable —
       nothing feeds the BVal control side, so PLC logic can never
       command the entity back */
    const wires = proj.fbd.pous[0].networks[0].wires;
    expect(wires).toHaveLength(1);
    expect(wires[0].src).toMatchObject({ block: ha.id, port: 'OutBVal' });
    await expect(page.locator('.plc-ha-table').first()).toContainText('switch');
    await page.screenshot({ path: testInfo.outputPath('ha-input-fbd.png') });
  });

  test('inputs wire read-only by default; the bidirectional opt-in wires both sides', async ({
    page,
  }) => {
    await freshPlcProject(page);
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
    let wires = proj.fbd.pous[0].networks[0].wires;
    expect(wires).toHaveLength(1);
    expect(wires[0].src.port).toBe('OutBVal');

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
    wires = proj.fbd.pous[0].networks[0].wires;
    expect(wires).toHaveLength(3);
    const denBlk = proj.fbd.pous[0].networks[0].blocks.find(
      (b: any) => b.params?.ObjId === "'den_light'",
    );
    const denWires = wires.filter(
      (w: any) => w.src.block === denBlk.id || w.dsts.some((d: any) => d.block === denBlk.id),
    );
    expect(denWires).toHaveLength(2);
    expect(denWires.some((w: any) => w.src.port === 'OutBVal')).toBe(true);
    expect(denWires.some((w: any) => w.dsts.some((d: any) => d.port === 'BVal'))).toBe(true);
  });

  test('supports independent named instances and both output kinds', async ({ page }, testInfo) => {
    await freshPlcProject(page);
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
