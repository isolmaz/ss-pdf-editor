/**
 * The operation form of the right panel: the review of a result that has to be read first, a run that
 * is stopped from its panel or, with the panel closed, from the status bar, and the smaller copy of the
 * document that the download menu offers.
 */

import type { Locator, Page } from 'playwright/test';
import { notice } from './app-helpers';
import { expect, test } from './test';
import { readProducedPageTexts } from './tool-fixture';
import {
  closeEmptyReview,
  exportBytes,
  menuItem,
  openHistory,
  openPdf,
  reviewHeading,
  runCommand,
  runForm,
} from './ui-helpers';
import { viewingOnlyFixture } from './ui-tags-helpers';

/** Start the export of every page as an image: long enough to be stopped on a big document. */
async function startImages(page: Page): Promise<Locator> {
  await menuItem(page, 'Download', /^As images/);
  const form = page.getByRole('region', { name: 'Download as images', exact: true });
  await expect(form).toBeVisible();
  await form.getByRole('button', { name: 'Download', exact: true }).click();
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

test('Stop while an operation runs stops it, says so, and leaves the settings to run again', async ({
  page,
}) => {
  await openPdf(page, 'long.pdf', await viewingOnlyFixture());
  const form = await startImages(page);
  // While it runs the panel holds one Stop button, and it stops the run.
  await expect(form.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(1);
  await form.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(form.getByText('Stopped. The document was not changed.')).toBeVisible();
  await expect(reviewHeading(form)).toHaveCount(0);
  // The run is over: Cancel leaves the form now, and the settings can run again.
  await expect(form.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0);
  await expect(form.getByRole('button', { name: 'Cancel', exact: true })).toHaveCount(1);
  await expect(form.getByRole('button', { name: 'Download', exact: true })).toBeEnabled();
});

test('a run left for another panel goes on, and the status bar stops it', async ({ page }) => {
  await openPdf(page, 'long.pdf', await viewingOnlyFixture());
  const form = await startImages(page);
  await expect(form.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
  await openHistory(page);
  await expect(form).toBeHidden();
  const bar = page.getByRole('region', { name: 'Status bar' });
  await expect(bar.getByRole('progressbar')).toBeVisible();
  await bar.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(notice(page, 'Stopped. The document was not changed.')).toBeVisible();
  await expect(bar.getByRole('progressbar')).toHaveCount(0);
});

for (const [level, outcome] of [
  ['Higher quality', 'closed'],
  ['Smaller file', 'review'],
] as const) {
  test(`Smaller PDF at the ${level} level downloads a copy and leaves the open document as it is`, async ({
    page,
  }) => {
    await openPdf(page, 'report.pdf');
    const before = await readProducedPageTexts(await exportBytes(page, 'before.pdf'));

    await menuItem(page, 'Download', /^Smaller PDF/);
    const form = page.getByRole('region', { name: 'Smaller PDF', exact: true });
    await expect(form).toBeVisible({ timeout: 30_000 });
    await form.getByRole('radio', { name: new RegExp(`^${level}`) }).check();
    const download = page.waitForEvent('download', { timeout: 120_000 });
    // A copy costs the open document nothing: no question before it, and a review only for what the
    // copy itself loses.
    expect(await runForm(form, 'Download')).toBe(outcome);
    if (outcome === 'review') await form.getByRole('button', { name: 'Download', exact: true }).click();
    expect((await download).suggestedFilename()).toBe('report-compressed.pdf');
    await expect(
      page.locator('[role="status"]').filter({ hasText: 'The open document is unchanged.' }),
    ).toBeVisible();

    const after = await readProducedPageTexts(await exportBytes(page, 'after.pdf'));
    expect(after).toEqual(before);
    await expect(page.getByRole('button', { name: /^Undo/ })).toBeDisabled();
  });
}
