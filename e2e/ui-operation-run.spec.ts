/**
 * The operation form of the tools panel: the review of a result that has to be read first, the
 * cancel while an operation runs, and the export dialog's choice between the document and its
 * compressed copy.
 */

import type { Locator, Page } from 'playwright/test';
import { expect, test } from './test';
import { readProducedPageTexts } from './tool-fixture';
import {
  closeEmptyReview,
  exportBytes,
  openDockTab,
  openPdf,
  reviewHeading,
  runCommand,
  runForm,
} from './ui-helpers';
import { viewingOnlyFixture } from './ui-tags-helpers';

const panel = (page: Page): Locator => page.getByRole('tabpanel');
const tool = (page: Page, title: string): Locator =>
  panel(page).getByRole('button', { name: new RegExp(`^${title}`) });

async function openTool(page: Page, group: string, title: string, region: string): Promise<Locator> {
  await openDockTab(page, 'Tools');
  const header = panel(page).getByRole('button', { name: group, exact: true });
  if ((await header.getAttribute('aria-expanded')) === 'false') await header.click();
  await tool(page, title).click();
  const form = page.getByRole('region', { name: region, exact: true });
  await expect(form).toBeVisible();
  return form;
}

test('a result that has to be read first is called Review the result, with its technical details folded away and no step marker', async ({
  page,
}) => {
  await openPdf(page);
  // Nothing to write: the run has no file to apply, so its report is the answer and is read.
  await runCommand(page, 'Document properties');
  const form = page.getByRole('region', { name: 'Document properties', exact: true });
  await expect(form).toBeVisible();
  await expect(form.locator('[aria-current="step"]')).toHaveCount(0);

  await form.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(reviewHeading(form)).toBeVisible({ timeout: 60_000 });
  await expect(form.locator('[aria-current="step"]')).toHaveCount(0);

  const written = form.getByText('Written incrementally');
  await expect(written).toBeHidden();
  await form.getByText('Technical details', { exact: true }).click();
  await expect(written).toBeVisible();
  await closeEmptyReview(form);
});

test('Cancel while an operation runs stops it, says so, and leaves the settings to run again', async ({
  page,
}) => {
  await openPdf(page, 'long.pdf', await viewingOnlyFixture());
  const form = await openTool(page, 'Convert and export', 'Export pages as images', 'Export pages as images');
  await form.locator('button').last().click();
  // While it runs the footer holds one Cancel button, and it stops the run.
  await expect(form.getByRole('button', { name: 'Cancel', exact: true })).toHaveCount(1);
  await form.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(form.getByText('Operation cancelled.')).toBeVisible();
  await expect(reviewHeading(form)).toHaveCount(0);
  // The run is over: Cancel leaves the form now, and the settings can run again.
  await expect(form.getByRole('button', { name: 'Cancel', exact: true })).toHaveCount(1);
});

test('the export dialog offers the document or its compressed copy and the button follows the choice', async ({
  page,
}) => {
  await openPdf(page);
  await openDockTab(page, 'Tools');
  await tool(page, 'Export options').click();
  const dialog = page.getByRole('dialog', { name: /Export options/ });
  const pdf = dialog.getByRole('radio', { name: /This PDF/ });
  const compressed = dialog.getByRole('radio', { name: /Compressed PDF/ });
  await expect(pdf).toBeChecked();
  await expect(dialog.getByRole('button', { name: 'Download PDF', exact: true })).toBeVisible();

  await compressed.check();
  await expect(compressed).toBeChecked();
  await expect(dialog.getByRole('button', { name: 'Download compressed PDF', exact: true })).toBeVisible();

  await pdf.check();
  await expect(pdf).toBeChecked();
  await expect(compressed).not.toBeChecked();
  await expect(dialog.getByRole('button', { name: 'Download PDF', exact: true })).toBeVisible();
});

test('a run left for another panel is dropped with a notice', async ({ page }) => {
  await openPdf(page, 'long.pdf', await viewingOnlyFixture());
  const form = await openTool(page, 'Convert and export', 'Export pages as images', 'Export pages as images');
  await form.locator('button').last().click();
  await expect(form.getByRole('button', { name: 'Cancel', exact: true })).toBeVisible();
  await openDockTab(page, 'History');
  await expect(
    page.locator('[role="status"]').filter({ hasText: 'The operation was not applied' }),
  ).toBeVisible();
});

for (const [level, outcome] of [
  ['low', 'closed'],
  ['high', 'review'],
] as const) {
  test(`Download compressed PDF at the ${level} level downloads a copy and leaves the open document as it is`, async ({
    page,
  }) => {
    await openPdf(page, 'report.pdf');
    const before = await readProducedPageTexts(await exportBytes(page, 'before.pdf'));

    await openDockTab(page, 'Tools');
    await tool(page, 'Export options').click();
    const dialog = page.getByRole('dialog', { name: /Export options/ });
    await dialog.getByRole('radio', { name: /Compressed PDF/ }).check();
    await dialog.getByRole('combobox').first().selectOption(level);
    await dialog.getByRole('button', { name: 'Download compressed PDF', exact: true }).click();

    const form = page.getByRole('region', { name: 'Reduce file size', exact: true });
    await expect(form).toBeVisible({ timeout: 30_000 });
    const download = page.waitForEvent('download', { timeout: 120_000 });
    // A copy costs the open document nothing: no question before it, and a review only for what the
    // copy itself loses.
    expect(await runForm(form, 'Download compressed PDF')).toBe(outcome);
    if (outcome === 'review') await form.getByRole('button', { name: 'Download', exact: true }).click();
    expect((await download).suggestedFilename()).toBe('report-compressed.pdf');
    await expect(
      page.locator('[role="status"]').filter({ hasText: 'The open document is unchanged.' }),
    ).toBeVisible();

    const after = await readProducedPageTexts(await exportBytes(page, 'after.pdf'));
    expect(after).toEqual(before);
    await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
    await expect(page.getByRole('menuitem', { name: /^Undo/ })).toBeDisabled();
  });
}
