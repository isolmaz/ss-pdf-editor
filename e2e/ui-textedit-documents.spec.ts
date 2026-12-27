/**
 * A paragraph that is still being typed when another document comes to the front: the text goes into
 * the document it was typed in, whichever way that one is left, and text it cannot take waits there.
 */

import type { Page } from 'playwright/test';
import { expect, test } from './test';
import { runsPdf } from './ui-text-runs-helpers';
import { field, openForText, paragraph } from './ui-textedit-helpers';

test.use({ viewport: { width: 1440, height: 900 }, locale: 'en-US' });
test.describe.configure({ timeout: 120_000 });

const file = (name: string, text: string) => ({
  name,
  mimeType: 'application/pdf',
  buffer: Buffer.from(runsPdf([{ text, x: 72, y: 700 }])),
});
const documentName = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

async function openAnother(page: Page): Promise<void> {
  await page
    .locator('input[type="file"][accept*="pdf"]')
    .first()
    .setInputFiles(file('other.pdf', 'Other words'));
  await expect(documentName(page, 'other.pdf')).toBeVisible({ timeout: 30_000 });
}

async function dropAnother(page: Page): Promise<void> {
  const { name, mimeType, buffer } = file('other.pdf', 'Other words');
  const data = await page.evaluateHandle(
    ({ name, mimeType, bytes }) => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([new Uint8Array(bytes)], name, { type: mimeType }));
      return transfer;
    },
    { name, mimeType, bytes: [...buffer] },
  );
  const pages = page.locator('[data-page-scroller]');
  for (const type of ['dragenter', 'dragover', 'drop'])
    await pages.dispatchEvent(type, { dataTransfer: data });
  await expect(documentName(page, 'other.pdf')).toBeVisible({ timeout: 30_000 });
}

async function show(page: Page, from: string, to: string): Promise<void> {
  await page.getByRole('button', { name: from }).first().click();
  await page.getByRole('menuitemradio', { name: to, exact: true }).click();
  await expect(page.getByRole('button', { name: to }).first()).toBeVisible();
}

const drawn = (page: Page, text: string) =>
  page.locator('.pdfViewer[data-active-viewer] .textLayer').getByText(text).first();

for (const [way, leave] of [
  ['opening another file', openAnother],
  ['dropping another file', dropAnother],
] as const) {
  test(`text typed before ${way} is in the document it was typed in`, async ({ page }) => {
    await openForText(page, runsPdf([{ text: 'First words', x: 72, y: 700 }]));
    await paragraph(page, 'First words').click();
    await field(page).fill('Typed');
    await leave(page);
    await expect(drawn(page, 'Other words')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText('Text updated in text.pdf.')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByRole('button', { name: 'Undo' }).first()).toBeDisabled();
    await expect(field(page)).toHaveCount(0);

    await show(page, 'other.pdf', 'text.pdf');
    await expect(drawn(page, 'Typed')).toBeVisible({ timeout: 30_000 });
    await page.getByRole('button', { name: 'Undo' }).first().click();
    await expect(drawn(page, 'First words')).toBeVisible({ timeout: 60_000 });
  });
}

test('text typed before the document menu shows another document goes into its own; refused text waits there', async ({
  page,
}) => {
  await openForText(page, runsPdf([{ text: 'First words', x: 72, y: 700 }]));
  await openAnother(page);
  await show(page, 'other.pdf', 'text.pdf');
  const arm = () =>
    page.getByRole('toolbar').first().getByRole('button', { name: 'Edit text', exact: true }).click();
  await arm();
  await paragraph(page, 'First words').click();
  await field(page).fill('Typed');
  await show(page, 'text.pdf', 'other.pdf');
  await expect(page.getByText('Text updated in text.pdf.')).toBeVisible({ timeout: 60_000 });
  await show(page, 'other.pdf', 'text.pdf');
  await expect(drawn(page, 'Typed')).toBeVisible({ timeout: 30_000 });

  await arm();
  await paragraph(page, 'Typed').click();
  await field(page).fill('日本 words');
  await show(page, 'text.pdf', 'other.pdf');
  const refusal = page.getByRole('alert').filter({ hasText: 'text.pdf' });
  await expect(refusal).toBeVisible({ timeout: 60_000 });
  await expect(drawn(page, 'Other words')).toBeVisible();
  // The message is only one way back: its document has the text waiting in the field.
  await refusal.getByRole('button', { name: 'Close' }).click();
  await show(page, 'other.pdf', 'text.pdf');
  await expect(field(page)).toHaveValue('日本 words', { timeout: 30_000 });
});
