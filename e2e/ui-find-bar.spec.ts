/**
 * The document search in the top bar, from its field and from the button a narrow window has, and
 * its hand-over to Find and replace.
 */

import { expect, test } from './test';
import { labelledPdf, readProducedPageTexts } from './tool-fixture';
import { applyForm, exportBytes, openPdf } from './ui-helpers';

test.use({ viewport: { width: 1440, height: 900 } });
test.describe.configure({ timeout: 120_000 });

test('the search button of a narrow window opens the search with its field focused; Replace… carries the query into Find and replace', async ({
  page,
}) => {
  await openPdf(page, 'find.pdf', labelledPdf('Alpha', 1));
  await page.setViewportSize({ width: 800, height: 900 });
  await page.getByRole('button', { name: 'Find in document', exact: true }).click();
  const bar = page.getByRole('search');
  const box = bar.getByRole('textbox', { name: 'Find in document' });
  await expect(box).toBeFocused();
  await box.fill('Alpha');
  await box.press('Enter');
  await expect(bar.getByRole('status')).toHaveText('1 / 1');

  // Asked for again with a query in it, the field is selected so typing replaces it.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.keyboard.press('Control+f');
  await expect(box).toBeFocused();
  expect(
    await box.evaluate((input: HTMLInputElement) =>
      input.value.slice(input.selectionStart ?? 0, input.selectionEnd ?? 0),
    ),
  ).toBe('Alpha');

  await bar.getByRole('button', { name: 'Replace…', exact: true }).click();
  const form = page.getByRole('region', { name: 'Find and replace' });
  await expect(form).toBeVisible({ timeout: 30_000 });
  await expect(form.getByRole('textbox', { name: 'Find', exact: true })).toHaveValue('Alpha');
  await form.getByRole('textbox', { name: 'Replace with' }).fill('Omega');
  await applyForm(form, 'Replace all');
  const texts = await readProducedPageTexts(await exportBytes(page, 'replaced.pdf'));
  expect(texts[0]).toContain('Omega 1');
  expect(texts[0]).not.toContain('Alpha');
});

test('the count and the marks belong to the document in front; Enter searches it for the query that stays', async ({
  page,
}) => {
  await openPdf(page, 'first.pdf', labelledPdf('Alpha', 3));
  const box = page.getByRole('search').getByRole('textbox', { name: 'Find in document' });
  const count = page.getByRole('search').getByRole('status');
  const marks = page.locator('.pdfViewer[data-active-viewer] .textLayer .highlight');
  await box.fill('Alpha');
  await box.press('Enter');
  await expect(count).toHaveText('1 / 3');
  await expect(marks.first()).toBeVisible();

  await page
    .locator('input[type="file"][accept*="pdf"]')
    .first()
    .setInputFiles({
      name: 'second.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from(labelledPdf('Alpha', 2)),
    });
  await expect(page.getByRole('button', { name: 'second.pdf' }).first()).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('.pdfViewer[data-active-viewer] .textLayer').first()).toContainText('Alpha 1');
  await expect(count).toHaveText('');
  await expect(marks).toHaveCount(0);
  await expect(box).toHaveValue('Alpha');
  await box.press('Enter');
  await expect(count).toHaveText('1 / 2');

  await page.getByRole('button', { name: 'second.pdf' }).first().click();
  await page.getByRole('menuitemradio', { name: 'first.pdf', exact: true }).click();
  await expect(page.getByRole('button', { name: 'first.pdf' }).first()).toBeVisible();
  await expect(count).toHaveText('');
  await box.press('Enter');
  await expect(count).toHaveText('1 / 3');
});
