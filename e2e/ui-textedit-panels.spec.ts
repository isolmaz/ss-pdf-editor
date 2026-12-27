/**
 * A paragraph that is being typed in while a panel changes the document: the text is written first, or
 * the panel's change is refused with the reason. A change that is on its way already leaves the text
 * in its field. Whatever happens, no word that was typed is lost.
 */

import type { Locator, Page } from 'playwright/test';
import { notice } from './app-helpers';
import { expect, test } from './test';
import { assemble } from './ui-form-panel-helpers';
import { chooseTool, clickPage, openComments, openLeftView } from './ui-helpers';
import { runsPdf } from './ui-text-runs-helpers';
import { field, openForText, paragraph } from './ui-textedit-helpers';

test.use({ viewport: { width: 1440, height: 900 }, locale: 'en-US' });
test.describe.configure({ timeout: 120_000 });

const drawn = (page: Page, text: string): Locator =>
  page.locator('.pdfViewer[data-active-viewer] .textLayer').getByText(text).first();
const attachments = (page: Page): Locator =>
  page.getByRole('list', { name: 'Attachments' }).getByRole('listitem');
const dropped = (page: Page): Locator => notice(page, /The operation was not applied/);

/** One page with two words of text and, under them, a text field without a value. */
function textAndFieldPdf(): Uint8Array {
  const content = 'BT /F1 18 Tf 72 700 Td (First words) Tj ET';
  const font = '<< /Font << /F1 5 0 R >> >>';
  return assemble([
    `<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [6 0 R] /DR ${font} /DA (/F1 12 Tf 0 g) >> >>`,
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources ${font} /Contents 4 0 R /Annots [6 0 R] >>`,
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Annot /Subtype /Widget /FT /Tx /T (applicant) /Rect [72 600 300 625] /F 4 /P 3 0 R /DA (/F1 12 Tf 0 g) >>',
  ]);
}

async function attach(page: Page, bytes = 5): Promise<void> {
  await page
    .locator('input[data-attachment-picker]')
    .setInputFiles({ name: 'a.txt', mimeType: 'text/plain', buffer: Buffer.alloc(bytes, 'a') });
}

async function openWithAttachments(page: Page): Promise<void> {
  await openForText(page, runsPdf([{ text: 'First words', x: 72, y: 700 }]));
  await openLeftView(page, 'Attachments');
}

test('a file attached beside an open paragraph is added after the typed text is written', async ({
  page,
}) => {
  await openWithAttachments(page);
  await paragraph(page, 'First words').click();
  await field(page).fill('Typed');
  await attach(page);
  await expect(attachments(page)).toHaveCount(1, { timeout: 60_000 });
  await expect(drawn(page, 'Typed')).toBeVisible({ timeout: 30_000 });
  await expect(dropped(page)).toHaveCount(0);

  // Two steps: the file goes first, and the text stays.
  const undo = page.getByRole('button', { name: 'Undo' }).first();
  await undo.click();
  await expect(attachments(page)).toHaveCount(0, { timeout: 60_000 });
  await expect(drawn(page, 'Typed')).toBeVisible();
  await undo.click();
  await expect(drawn(page, 'First words')).toBeVisible({ timeout: 60_000 });
});

test('a file is not attached while the typed text cannot be written, and the text stays in its field', async ({
  page,
}) => {
  await openWithAttachments(page);
  await paragraph(page, 'First words').click();
  await field(page).fill('日本 words');
  await attach(page);
  await expect(notice(page, '日')).toBeVisible({ timeout: 60_000 });
  await expect(field(page)).toHaveValue('日本 words');
  await expect(attachments(page)).toHaveCount(0);

  await field(page).press('Escape');
  await expect(field(page)).toHaveCount(0);
  await attach(page);
  await expect(attachments(page)).toHaveCount(1, { timeout: 60_000 });
});

test('text typed while a file is being attached stays in its field and can be applied', async ({ page }) => {
  await openWithAttachments(page);
  await attach(page, 40_000_000);
  await paragraph(page, 'First words').click();
  await field(page).fill('Typed');
  await expect(attachments(page)).toHaveCount(1, { timeout: 60_000 });
  await expect(field(page)).toHaveValue('Typed');
  await expect(dropped(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(field(page)).toHaveCount(0, { timeout: 60_000 });
  await expect(drawn(page, 'Typed')).toBeVisible({ timeout: 30_000 });
  await expect(attachments(page)).toHaveCount(1);
});

test('words typed in a paragraph and then a name typed in a form field are both in the document', async ({
  page,
}) => {
  await openForText(page, textAndFieldPdf());
  await paragraph(page, 'First words').click();
  await field(page).fill('Typed');
  const name = page.locator('.pdfViewer[data-active-viewer] input[name="applicant"]');
  await name.click();
  await page.keyboard.type('Ada');
  await expect(drawn(page, 'Typed')).toBeVisible({ timeout: 60_000 });
  await expect(name).toHaveValue('Ada');
  await expect(field(page)).toHaveCount(0);
  await expect(dropped(page)).toHaveCount(0);
});

test('a paragraph applied from the keyboard has the focus again once it is drawn', async ({ page }) => {
  await openForText(
    page,
    runsPdf([
      { text: 'First words', x: 72, y: 700 },
      { text: 'Second words', x: 72, y: 500 },
    ]),
  );
  await paragraph(page, 'Second words').focus();
  await page.keyboard.press('Enter');
  await field(page).fill('Typed');
  await page.keyboard.press('Control+Enter');
  await expect(paragraph(page, 'Typed')).toBeFocused({ timeout: 60_000 });
});

test('closing the window asks first while a paragraph has words the file does not', async ({ page }) => {
  await openForText(page, runsPdf([{ text: 'First words', x: 72, y: 700 }]));
  await paragraph(page, 'First words').click();
  await field(page).fill('Typed');
  const asked = page.waitForEvent('dialog');
  await page.close({ runBeforeUnload: true });
  const question = await asked;
  expect(question.type()).toBe('beforeunload');
  await question.dismiss();
  await expect(field(page)).toHaveValue('Typed');
});

test('opening the comments writes the typed words and keeps the note', async ({ page }) => {
  await openForText(page, runsPdf([{ text: 'First words', x: 72, y: 700 }]));
  await chooseTool(page, 'Annotate', 'Add note');
  await clickPage(page, 300, 400);
  await expect(page.getByLabel('Comment text')).toBeFocused();
  await page.keyboard.type('A note');
  await chooseTool(page, 'Edit', 'Edit text');
  await paragraph(page, 'First words').click();
  await field(page).fill('Typed');
  const comments = await openComments(page);
  await expect(drawn(page, 'Typed')).toBeVisible({ timeout: 60_000 });
  await expect(field(page)).toHaveCount(0);
  await expect(comments.getByText('A note')).toBeVisible();
  await expect(dropped(page)).toHaveCount(0);
});
