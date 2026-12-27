/**
 * A paragraph that is still being typed when another document comes to the front: the text goes into
 * the document it was typed in, whichever way that one is left, and text it cannot take waits there.
 */

import type { Page } from 'playwright/test';
import { expect, test } from './test';
import { labelledPdf } from './tool-fixture';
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

test('text that is brought back is on screen, wherever its page is', async ({ page }) => {
  await openForText(page, labelledPdf('Sheet', 6));
  const goTo = async (number: string) => {
    await page.getByRole('textbox', { name: 'Page number' }).fill(number);
    await page.getByRole('textbox', { name: 'Page number' }).press('Enter');
  };
  await goTo('5');
  await paragraph(page, 'Sheet 5').click();
  await field(page).fill('Kept');
  await field(page).press('Escape');
  await goTo('1');
  await expect(drawn(page, 'Sheet 1')).toBeInViewport();
  await page.getByRole('button', { name: 'Restore', exact: true }).click();
  await expect(field(page)).toHaveValue('Kept');
  await expect(field(page)).toBeInViewport();

  // Refused, it waits; its document shows it again from the first page on.
  await field(page).fill('日本');
  await openAnother(page);
  await expect(page.getByText(/The text you typed in text\.pdf was not applied/)).toBeVisible({
    timeout: 60_000,
  });
  await show(page, 'other.pdf', 'text.pdf');
  await expect(field(page)).toHaveValue('日本', { timeout: 30_000 });
  await expect(field(page)).toBeInViewport();
});

/** Leave `kept` typed in a paragraph that the document in front does not have any more. */
async function keepWithoutParagraph(page: Page, words: string, kept: string): Promise<void> {
  await paragraph(page, words).click();
  await field(page).fill('Applied');
  await field(page).press('Control+Enter');
  await expect(drawn(page, 'Applied')).toBeVisible({ timeout: 60_000 });
  await paragraph(page, 'Applied').click();
  await field(page).fill(kept);
  await field(page).press('Escape');
  await expect(field(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo', exact: true }).first().click();
  await expect(drawn(page, words)).toBeVisible({ timeout: 60_000 });
  await paragraph(page, words).click();
  await page
    .getByRole('region', { name: 'Paragraph', exact: true })
    .getByRole('button', { name: 'Restore', exact: true })
    .click();
}

test('each document keeps its own text without a paragraph, says so until it is copied, and copies its own', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
  const says = (name: string) =>
    page.getByText(new RegExp(`The paragraph you typed in is not in this version of ${name}`));
  await openForText(page, runsPdf([{ text: 'First words', x: 72, y: 700 }]));
  await keepWithoutParagraph(page, 'First words', 'Alpha kept');
  await expect(says('text\\.pdf').first()).toBeVisible({ timeout: 30_000 });

  await openAnother(page);
  await page.getByRole('toolbar').first().getByRole('button', { name: 'Edit text', exact: true }).click();
  await keepWithoutParagraph(page, 'Other words', 'Beta kept');
  await expect(says('other\\.pdf').first()).toBeVisible({ timeout: 30_000 });

  // A download does not have the text: the question that follows it says so.
  await documentName(page, 'other.pdf').click();
  await page.getByRole('menuitem', { name: 'Close document' }).click();
  const question = page.getByRole('dialog').or(page.getByRole('alertdialog')).first();
  await Promise.all([
    page.waitForEvent('download', { timeout: 60_000 }),
    question.getByRole('button', { name: /^Download/ }).click(),
  ]);
  await expect(
    question.getByText(/The paragraph you typed in is not in this version of other\.pdf/),
  ).toBeVisible();
  await question.getByRole('button', { name: 'Cancel', exact: true }).click();

  await page.getByRole('button', { name: 'Copy text', exact: true }).click();
  await expect.poll(clipboard).toBe('Beta kept');
  // The text of the other document is still there, and so is its message.
  await expect(says('text\\.pdf').first()).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: 'Copy text', exact: true }).click();
  await expect.poll(clipboard).toBe('Alpha kept');
});

test('refused text in one document does not stop another from closing', async ({ page }) => {
  await openForText(page, runsPdf([{ text: 'First words', x: 72, y: 700 }]));
  await openAnother(page);
  await show(page, 'other.pdf', 'text.pdf');
  await page.getByRole('toolbar').first().getByRole('button', { name: 'Edit text', exact: true }).click();
  await paragraph(page, 'First words').click();
  await field(page).fill('日本 words');
  await field(page).press('Control+Enter');
  await expect(page.getByText(/日/).last()).toBeVisible({ timeout: 60_000 });
  await documentName(page, 'text.pdf').click();
  await page
    .getByRole('button', { name: 'Close other.pdf' })
    .or(page.getByRole('menuitem', { name: 'Close other.pdf' }))
    .click();
  await expect(field(page)).toHaveValue('日本 words');
  await documentName(page, 'text.pdf').click();
  await expect(page.getByRole('menuitemradio', { name: 'text.pdf', exact: true })).toBeVisible();
  await expect(page.getByRole('menuitemradio', { name: 'other.pdf', exact: true })).toHaveCount(0);
});
