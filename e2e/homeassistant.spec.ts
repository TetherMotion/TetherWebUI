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
    await expect(page.locator('.plc-ha-table').first()).toContainText('switch');
    await page.screenshot({ path: testInfo.outputPath('ha-input-fbd.png') });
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
