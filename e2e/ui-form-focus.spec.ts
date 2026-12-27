/**
 * A form field on the page while a paragraph change rewrites the document under it: the field keeps the
 * focus, the caret and every letter, and no letter runs as a shortcut.
 */

import type { Locator, Page } from 'playwright/test';
import { expect, test } from './test';
import { assemble } from './ui-form-panel-helpers';
import { field, openForText, paragraph } from './ui-textedit-helpers';

test.use({ viewport: { width: 1440, height: 900 }, locale: 'en-US' });
test.describe.configure({ timeout: 120_000 });

/** Three pages: words, a text field, a box and a list on the first, a text field on the second and the third. */
function formPdf(): Uint8Array {
  const stream = (text: string) => {
    const content = `BT /F1 18 Tf 72 700 Td (${text}) Tj ET`;
    return `<< /Length ${content.length} >>\nstream\n${content}\nendstream`;
  };
  const font = '<< /Font << /F1 9 0 R >> >>';
  const sheet = (contents: number, annotations: string) =>
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources ${font} /Contents ${contents} 0 R /Annots [${annotations}] >>`;
  const widget = (page: number, y: number, rest: string) =>
    `<< /Type /Annot /Subtype /Widget /Rect [72 ${y} 300 ${y + 25}] /F 4 /P ${page} 0 R /DA (/F1 12 Tf 0 g) ${rest} >>`;
  const box = '<< /Type /XObject /Subtype /Form /BBox [0 0 25 25] /Length 0 >>\nstream\n\nendstream';
  return assemble([
    `<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [10 0 R 11 0 R 12 0 R 13 0 R 14 0 R] /DR ${font} /DA (/F1 12 Tf 0 g) >> >>`,
    '<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R] /Count 3 >>',
    sheet(6, '10 0 R 11 0 R 12 0 R'),
    sheet(7, '13 0 R'),
    sheet(8, '14 0 R'),
    stream('First words'),
    stream('Second page'),
    stream('Third page'),
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    widget(3, 600, '/FT /Tx /T (applicant)'),
    widget(3, 550, '/FT /Btn /T (agree) /AS /Off /V /Off /AP << /N << /Yes 15 0 R /Off 15 0 R >> >>'),
    widget(3, 500, '/FT /Ch /Ff 131072 /T (city) /V (Ankara) /Opt [(Ankara) (Bursa) (Izmir)]'),
    widget(4, 750, '/FT /Tx /T (second)'),
    widget(5, 600, '/FT /Tx /T (third)'),
    box,
  ]);
}

const pages = (page: Page): Locator => page.locator('.pdfViewer[data-active-viewer]');
const control = (page: Page, name: string): Locator => pages(page).locator(`[name="${name}"]`);

/** Change the paragraph, and leave it for `next`, which starts its write. */
async function changeAndGoTo(page: Page, next: Locator): Promise<void> {
  await paragraph(page, 'First words').click();
  await field(page).fill('Typed');
  await pages(page)
    .locator('.page')
    .evaluateAll((drawn) => {
      for (const each of drawn) each.setAttribute('data-replaced', '');
    });
  await next.click();
}

/** The pages of the rewritten document are the ones on screen: those marked before are gone. */
async function rewritten(page: Page): Promise<void> {
  await expect(page.locator('.page[data-replaced]')).toHaveCount(0, { timeout: 60_000 });
}

/** No letter ran as a shortcut: the tool is the one that was chosen, and the first page is on screen. */
async function nothingElseHappened(page: Page): Promise<void> {
  await expect(page.getByRole('button', { name: 'Edit text', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.getByRole('textbox', { name: 'Page number' })).toHaveValue('1');
}

test('a name typed after a pause is in the field that was clicked', async ({ page }) => {
  await openForText(page, formPdf());
  await changeAndGoTo(page, control(page, 'applicant'));
  await rewritten(page);
  await expect(control(page, 'applicant')).toBeFocused();
  await page.keyboard.type('Ada Byron');
  await expect(control(page, 'applicant')).toHaveValue('Ada Byron');
  await nothingElseHappened(page);
});

test('a name typed with a pause in it is whole', async ({ page }) => {
  await openForText(page, formPdf());
  await changeAndGoTo(page, control(page, 'applicant'));
  await page.keyboard.type('Ada');
  await rewritten(page);
  await page.keyboard.type(' Byron');
  await expect(control(page, 'applicant')).toHaveValue('Ada Byron');
  await nothingElseHappened(page);
});

for (const pause of [0, 300, 500, 800]) {
  test(`a name typed through the rewrite, ${pause} ms after the click, is whole`, async ({ page }) => {
    await openForText(page, formPdf());
    await changeAndGoTo(page, control(page, 'applicant'));
    if (pause > 0) await page.waitForTimeout(pause);
    await page.keyboard.type('Ada Augusta Byron, Countess of Lovelace', { delay: 60 });
    await rewritten(page);
    await expect(control(page, 'applicant')).toHaveValue('Ada Augusta Byron, Countess of Lovelace');
    await nothingElseHappened(page);
  });
}

test('letters typed in the middle of a value stay there', async ({ page }) => {
  await openForText(page, formPdf());
  await control(page, 'applicant').fill('Ada Lovelace');
  await changeAndGoTo(page, control(page, 'applicant'));
  await page.keyboard.press('End');
  for (let step = 0; step < 8; step += 1) await page.keyboard.press('ArrowLeft');
  await rewritten(page);
  await page.keyboard.type('Byron ');
  await expect(control(page, 'applicant')).toHaveValue('Ada Byron Lovelace');
  await nothingElseHappened(page);
});

test('a field on another page keeps the focus', async ({ page }) => {
  await openForText(page, formPdf());
  await changeAndGoTo(page, control(page, 'second'));
  await rewritten(page);
  await expect(control(page, 'second')).toBeFocused();
  await page.keyboard.type('Ada Byron');
  await expect(control(page, 'second')).toHaveValue('Ada Byron');
});

test('a field that is scrolled out of view gets the letters and comes back into view', async ({ page }) => {
  await openForText(page, formPdf());
  await changeAndGoTo(page, control(page, 'applicant'));
  await page.locator('[data-page-scroller]').evaluate((pane) => pane.scrollTo(0, pane.scrollHeight));
  await rewritten(page);
  await page.keyboard.type('Ada Byron', { delay: 40 });
  await expect(control(page, 'applicant')).toHaveValue('Ada Byron', { timeout: 30_000 });
  await expect(control(page, 'applicant')).toBeFocused();
  await expect(control(page, 'applicant')).toBeInViewport();
  await expect(page.getByRole('button', { name: 'Edit text', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
});

test('a box that is ticked stays ticked, and takes the space bar after the rewrite', async ({ page }) => {
  await openForText(page, formPdf());
  await changeAndGoTo(page, control(page, 'agree'));
  await rewritten(page);
  await expect(control(page, 'agree')).toBeFocused();
  await expect(control(page, 'agree')).toBeChecked();
  await page.keyboard.press('Space');
  await expect(control(page, 'agree')).not.toBeChecked();
  await nothingElseHappened(page);
});

test('a list keeps the focus and takes the letters after the rewrite', async ({ page }) => {
  await openForText(page, formPdf());
  await changeAndGoTo(page, pages(page).locator('.page').first());
  await control(page, 'city').focus();
  await rewritten(page);
  await expect(control(page, 'city')).toBeFocused();
  await page.keyboard.press('b');
  await expect(control(page, 'city')).toHaveValue('Bursa');
  await nothingElseHappened(page);
});
