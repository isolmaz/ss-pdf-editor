/**
 * The page as pdf.js draws it, where the shell depends on it: form fields that are only looked at
 * change nothing, their edits undo, a protected document takes none, and a search result is the
 * match that is marked on the page.
 */

import type { Page } from 'playwright/test';
import { pdfFile } from './app-helpers';
import { expect, test } from './test';
import { encryptedPdf } from './tool-fixture';
import { assemble } from './ui-form-panel-helpers';
import { openHistory, openPdf } from './ui-helpers';

test.use({ viewport: { width: 1440, height: 900 } });
test.describe.configure({ timeout: 180_000 });

/** One page: the radio group `plan` with its second button selected, and the text field `city`. */
function radioForm(): Uint8Array {
  const button = (row: number, option: string, on: boolean) =>
    `<< /Type /Annot /Subtype /Widget /Parent 7 0 R /Rect [72 ${row} 92 ${row + 20}] /F 4 /P 3 0 R ` +
    `/AS /${on ? option : 'Off'} /AP << /N << /${option} 11 0 R /Off 11 0 R >> >> >>`;
  return assemble([
    '<< /Type /Catalog /Pages 2 0 R /AcroForm 6 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Annots [8 0 R 9 0 R 10 0 R] ' +
      '/Resources << /Font << /F1 5 0 R >> >> >>',
    '<< /Length 0 >>\nstream\n\nendstream',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Fields [7 0 R 10 0 R] /DR << /Font << /F1 5 0 R >> >> /DA (/F1 12 Tf 0 g) >>',
    '<< /FT /Btn /Ff 32768 /T (plan) /V /Pro /Kids [8 0 R 9 0 R] >>',
    button(700, 'Free', false),
    button(660, 'Pro', true),
    '<< /Type /Annot /Subtype /Widget /FT /Tx /T (city) /TU (Home city) /DA (/F1 12 Tf 0 g) ' +
      '/Rect [72 600 300 624] /F 4 /P 3 0 R >>',
    '<< /Type /XObject /Subtype /Form /BBox [0 0 20 20] /Length 0 >>\nstream\n\nendstream',
  ]);
}

const city = (page: Page) => page.getByRole('textbox', { name: 'Home city' });

test('a form with a selected radio button opens unedited, and a typed value undoes for good', async ({
  page,
}) => {
  await openPdf(page, 'form.pdf', radioForm());
  await expect(page.locator('.annotationLayer input[type="radio"]').nth(1)).toBeChecked();
  await openHistory(page);
  const steps = page.getByRole('list', { name: 'History' }).getByRole('listitem');
  await expect(steps).toHaveCount(0);

  await city(page).fill('Izmir');
  await expect(steps).toHaveCount(1);
  await page.getByRole('banner').getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(city(page)).toHaveValue('');
  // The document is drawn again after an undo; what that writes into the engine is not an edit.
  await page.waitForTimeout(1000);
  await expect(page.getByText(/step\(s\) can be undone/)).toHaveText(
    '0 step(s) can be undone · 1 step(s) can be redone',
  );
});

test('the fields of a protected document have their names and take no input', async ({ page }) => {
  await page.goto('/editor/');
  await page
    .locator('input[type="file"][accept*="application/pdf"]')
    .first()
    .setInputFiles(pdfFile('sealed.pdf', await encryptedPdf(radioForm(), 'parola')));
  const prompt = page.getByRole('dialog', { name: /Password required/ });
  await prompt.getByLabel('Document open password').fill('parola');
  await prompt.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(city(page)).toBeDisabled({ timeout: 30_000 });
});

test('a click on a later result of a page marks that match, not the first one', async ({ page }) => {
  await openPdf(page);
  const search = page.getByRole('search');
  await search.getByRole('textbox', { name: 'Find in document' }).fill('line');
  await search.getByRole('button', { name: /^\d+ \/ \d+$/ }).click();
  await page.getByRole('menuitem', { name: 'List all', exact: true }).click();
  const results = page.getByRole('list', { name: 'Results' }).getByRole('listitem');
  await expect(results).toHaveCount(5);
  await results.nth(2).getByRole('button').click();

  const marked = () =>
    page.evaluate(() => {
      const first = document.querySelector('.pdfViewer[data-active-viewer] .page[data-page-number="1"]');
      const all = [...(first?.querySelectorAll('.textLayer .highlight') ?? [])];
      return all.findIndex((mark) => mark.classList.contains('selected'));
    });
  await expect.poll(marked).toBe(2);
});
