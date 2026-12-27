/**
 * Edit Text: the paragraphs outlined over the page. A click opens one in its place, and the edit is
 * what the file says afterwards.
 */

import { expect, test } from './test';
import { labelledPdf, readProducedPageTexts } from './tool-fixture';
import { downloaded, field, openForText, paragraph } from './ui-textedit-helpers';

test.use({ viewport: { width: 1440, height: 900 }, locale: 'en-US' });
test.describe.configure({ timeout: 120_000 });

test('clicking a paragraph opens its text; the rewritten line is what the file says', async ({ page }) => {
  await openForText(page, labelledPdf('Original', 1));
  await paragraph(page, 'Original 1').click();
  await expect(field(page)).toHaveValue('Original 1');
  await field(page).fill('Rewritten line');
  await page.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(paragraph(page, 'Rewritten line')).toBeVisible({ timeout: 60_000 });
  const texts = await readProducedPageTexts(await downloaded(page));
  expect(texts[0]?.replace(/\s+/g, ' ')).toContain('Rewritten line');
  expect(texts[0]).not.toContain('Original 1');
});
