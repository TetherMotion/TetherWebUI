import { test, expect } from '@playwright/test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  act,
  freshPlcProject,
  connectDashboard,
  openPlcIde,
  pane,
  CTL_URL,
} from './plc-helpers';
import { readFileSync } from 'node:fs';

/* FBD-pane selection coverage: blank project guidance, template
   adoption, and project_open → manifest.ui hydration onto the canvas. */

const TEMPLATE_FBD = JSON.parse(
  readFileSync(new URL('../src/plc/templates/temperature-cell.fbd.json', import.meta.url), 'utf8'),
);

let projDir = '';
test.beforeAll(() => {
  projDir = mkdtempSync(join(tmpdir(), 'tplc-e2e-proj-'));
  mkdirSync(join(projDir, '.tplc'), { recursive: true });
  writeFileSync(
    join(projDir, '.tplc', 'project.json'),
    JSON.stringify({
      version: 1,
      name: 'e2e-fbd',
      ui: { fbd: TEMPLATE_FBD, stSources: {} },
    }),
  );
});
test.afterAll(() => {
  if (projDir) rmSync(projDir, { recursive: true, force: true });
});

test('blank project: editor area guides to +PRG; new POU renders canvas', async ({ page }) => {
  await freshPlcProject(page, CTL_URL);
  await connectDashboard(page);
  const ide = await openPlcIde(page); // dismisses picker w/ Blank

  // no POU open → the workbench empty-state points at +PRG
  await expect(ide.locator('.plc-edempty')).toContainText('+PRG');

  // +PRG creates the POU and opens its FBD tab directly
  await ide.locator('.plc-tree-head button', { hasText: '+PRG' }).click();
  await expect(ide.locator('fbd-canvas')).toHaveCount(1, { timeout: 10_000 });
});

test('template picker: chosen template lands on its first network', async ({ page }) => {
  await freshPlcProject(page, CTL_URL);
  await connectDashboard(page);
  const ide = page.locator('tether-plc-ide');
  await expect(ide.locator('.plc-toolbar')).toBeVisible({ timeout: 15_000 });
  await ide.locator('button.plc-tpl-card').first().click();
  // apply loads the POUs but opens no tab — open the first one from
  // the explorer to land on its FBD canvas
  await ide.locator('.plc-tree-pou').first().click();
  await expect(ide.locator('fbd-canvas')).toHaveCount(1, { timeout: 10_000 });
});

test('project_open adopts manifest.ui; reload rehydrates it', async ({ page }) => {
  await freshPlcProject(page, CTL_URL);
  await connectDashboard(page);
  const ide = await openPlcIde(page);

  await act(page, 'Configure');
  await pane(page, 'Project');
  await ide.locator('input[placeholder="/path/to/project"]').fill(projDir);
  await ide.locator('button', { hasText: 'open' }).first().click();
  await expect(ide.locator('.plc-status')).toContainText('project opened', { timeout: 10_000 });

  // adoption selects the first POU but opens no tab — back to Program
  // and open it from the explorer to land on its FBD canvas
  await act(page, 'Program');
  const pou = ide.locator('.plc-tree-pou', { hasText: 'EK_PID' });
  await expect(pou).toBeVisible({ timeout: 10_000 });
  await pou.click();
  await expect(ide.locator('fbd-canvas')).toHaveCount(1, { timeout: 10_000 });
  await expect(ide.locator('.plc-fbd-head')).toContainText('EK_PID');

  // wipe the local copy, then reload: only remote hydrate can restore
  // the document (proves manifest.ui → canvas, not localStorage)
  await page.evaluate(() => localStorage.removeItem('tether.plc.project.v1'));
  await page.reload();
  const ide2 = page.locator('tether-plc-ide');
  await expect(ide2.locator('.plc-toolbar')).toBeVisible({ timeout: 15_000 });
  await act(page, 'Program');
  // remote hydrate is async — wait for the adopted POU before opening it
  const pou2 = ide2.locator('.plc-tree-pou', { hasText: 'EK_PID' });
  await expect(pou2).toBeVisible({ timeout: 15_000 });
  await pou2.click();
  await expect(ide2.locator('fbd-canvas')).toHaveCount(1, { timeout: 15_000 });
  await expect(ide2.locator('.plc-fbd-head')).toContainText('EK_PID');
});
