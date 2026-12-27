/**
 * Print dialog behaviours the main print spec leaves out: Escape and the backdrop are
 * refused while pages are being prepared, and an emptied margin field means no margin.
 */

import type { Locator, Page } from 'playwright/test';
import { expect, test } from './test';
import { labelledPdf } from './tool-fixture';
import {
  heldSheetDropped,
  holdPrintRaster,
  printedJobs,
  printRasterHeld,
  releasePrintRaster,
  spyOnPrint,
} from './ui-document-helpers';
import { openPdf } from './ui-helpers';

test.use({ viewport: { width: 1440, height: 900 } });
test.describe.configure({ timeout: 180_000 });

const dialog = (page: Page): Locator => page.getByRole('dialog', { name: 'Print' });

async function openPrint(page: Page): Promise<Locator> {
  await page.keyboard.press('Control+p');
  await expect(dialog(page)).toBeVisible({ timeout: 30_000 });
  return dialog(page);
}

test('Escape does not close the dialog while the pages are being prepared; Cancel then stops the job', async ({
  page,
}) => {
  await spyOnPrint(page);
  // The job is held at its first rasterised sheet: half-prepared on purpose, not by a race.
  await holdPrintRaster(page);
  await openPdf(page, 'one.pdf', labelledPdf('One', 1));
  const panel = await openPrint(page);
  await panel.getByRole('button', { name: 'Print', exact: true }).click();
  await expect(panel.getByRole('status')).toContainText(/^Preparing pages: \d+\/1$/);
  await expect.poll(() => printRasterHeld(page)).toBe(true);
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toBeVisible();
  await expect(panel.getByRole('status')).toContainText(/^Preparing pages: \d+\/1$/);
  await panel.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(dialog(page)).toBeHidden();

  // The held sheet now comes back to a job that is gone. A job cancelled while its image was being
  // made revokes that image's URL and returns, before it would append the sheet or print: the
  // revocation is the signal that it has seen the cancellation.
  await releasePrintRaster(page);
  await expect.poll(() => heldSheetDropped(page)).toBe(true);
  expect(await printedJobs(page)).toEqual([]);
});

test('emptying the margin field leaves a margin of 0 in it', async ({ page }) => {
  await openPdf(page, 'print.pdf', labelledPdf('Print', 2));
  const panel = await openPrint(page);
  const margin = panel.getByRole('spinbutton', { name: 'Margins (mm)' });
  await margin.fill('12');
  await expect(margin).toHaveValue('12');
  await margin.fill('');
  await expect(margin).toHaveValue('0');
});
