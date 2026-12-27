/**
 * Startup recovery brings the drafts of the last session back as tabs, while the user may
 * already be opening a document of their own. A restored tab must wait behind the document the
 * user opened: the one in front stays the one they chose, so what they place on it and export
 * is theirs and not a document from the session before. A file they are still picking when the
 * draft comes back opens too.
 *
 * The overlap is made certain by holding recovery on its read of the browser's file-handle
 * store (`recent-handles-gate.ts`) while the second document opens or is being picked.
 */

import type { Page } from 'playwright/test';
import { notice, openApp, readDraftManifests, rotateCurrentPage } from './app-helpers';
import { holdRecentHandlesOnNextLoad } from './recent-handles-gate';
import { expect, test } from './test';
import { labelledPdf, readProducedPdf } from './tool-fixture';
import { exportBytes, pdfFile } from './ui-helpers';

test.use({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
test.describe.configure({ timeout: 180_000 });

/** Leave a draft of `first.pdf` behind and reload; resolves once its recovery is held. */
async function restartWithDraftHeld(page: Page) {
  const gate = await holdRecentHandlesOnNextLoad(page);
  await openApp(page, 'first.pdf', labelledPdf('First', 2), { advanced: false });
  await rotateCurrentPage(page);
  // The draft is written after a short pause: wait for the manifest that records the rotation.
  await expect
    .poll(async () => (await readDraftManifests(page)).some((text) => text.includes('"dirty":true')))
    .toBe(true);

  await gate.arm();
  await page.reload();
  await gate.reached();
  return gate;
}

test('a draft restored while the user opens a document does not take the front from it', async ({ page }) => {
  const gate = await restartWithDraftHeld(page);

  // Recovery is waiting; the user opens a document now.
  await openApp(page, 'second.pdf', labelledPdf('Second', 1), { advanced: false, navigate: false });
  await gate.release();
  await expect(notice(page, 'draft(s) restored')).toBeVisible({ timeout: 30_000 });

  // Both are open, and the one in front is the one the user opened.
  await expect(page.getByRole('button', { name: /^second\.pdf/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /^first\.pdf/ })).toHaveCount(0);
  expect((await readProducedPdf(await exportBytes(page, 'second.pdf'))).pageCount).toBe(1);
});

test('a file being picked on the home screen when a draft comes back opens in front of it', async ({
  page,
}) => {
  const gate = await restartWithDraftHeld(page);

  const choosing = page.waitForEvent('filechooser');
  await page.getByText('Open a PDF or drop it here').click();
  const chooser = await choosing;
  await gate.release();
  // The restored document takes the place of the home screen the file dialog was opened from.
  await expect(page.getByRole('button', { name: /^first\.pdf/ })).toBeVisible({ timeout: 30_000 });

  await chooser.setFiles(pdfFile('second.pdf', labelledPdf('Second', 1)));
  await expect(page.getByRole('button', { name: /^second\.pdf/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /^first\.pdf/ })).toHaveCount(0);
  expect((await readProducedPdf(await exportBytes(page, 'second.pdf'))).pageCount).toBe(1);
});
