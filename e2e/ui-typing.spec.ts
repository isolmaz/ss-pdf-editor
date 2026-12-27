/**
 * Typing: every place that takes text is typed into key by key, as a person does. After the last key
 * the whole text is in the field, the same element still has the focus and the panel or dialog around
 * it is the one it was. A field that loses the focus after the first key hands the next ones to the
 * shell's shortcuts, which `fill` never shows. The texts hold letters that are shortcuts.
 */

import type { Locator, Page } from 'playwright/test';
import { expect, test } from './test';
import { encryptedToolFixturePdf } from './tool-fixture';
import { formFixturePdf } from './ui-form-panel-helpers';
import {
  chooseScope,
  chooseTool,
  clickPage,
  drag,
  menuItem,
  openComments,
  openPdf,
  pageFrame,
  pdfFile,
  rightPanel,
  runCommand,
  toClient,
} from './ui-helpers';
import { type FixtureImage, pdfWithImages } from './ui-image-helpers';
import { untaggedFixture } from './ui-tags-helpers';

test.use({ viewport: { width: 1440, height: 900 } });

const TEXT = 'vhtn mr 2';

/** The field, and the panel or dialog it is in, as they were when typing began. */
interface Started {
  field: HTMLInputElement | HTMLTextAreaElement;
  place: Element | null;
}

async function typeInto(page: Page, field: Locator, text = TEXT): Promise<void> {
  await field.click();
  await field.press('Control+a');
  await field.press('Delete');
  await field.evaluate((element) => {
    (window as unknown as { started: Started }).started = {
      field: element as HTMLInputElement,
      place: element.closest('[role="dialog"], [role="region"], section, header'),
    };
  });
  await page.keyboard.type(text);
  const after = await page.evaluate(() => {
    const { field, place } = (window as unknown as { started: Started }).started;
    return {
      value: field.value,
      focused: document.activeElement === field,
      sameField: field.isConnected,
      samePlace: place === null || (place.isConnected && place.contains(field)),
    };
  });
  expect(after).toEqual({ value: text, focused: true, sameField: true, samePlace: true });
}

const textFields = (panel: Locator): Locator =>
  panel.locator(
    'textarea:visible:enabled, input:is(:not([type]), [type="text"], [type="number"], [type="password"]):visible:enabled:not([readonly]):not([aria-hidden="true"])',
  );

/** Type into the first text field of the open form; one that shows none at first has it under "Advanced options". */
async function typeIntoFirst(page: Page, panel: Locator): Promise<void> {
  await expect(panel.getByRole('button', { name: 'Cancel', exact: true })).toBeVisible();
  if ((await textFields(panel).count()) === 0) await panel.getByText(/^Advanced options/).click();
  const field = textFields(panel).first();
  const numeric = await field.evaluate(
    (element) =>
      (element as HTMLInputElement).type === 'number' ||
      (element as HTMLInputElement).inputMode === 'numeric',
  );
  await typeInto(page, field, numeric ? '12' : TEXT);
}

/** An operation form, and what it asks for before it shows a text field. */
const FORMS: readonly (readonly [
  name: string,
  prepare?: (panel: Locator) => Promise<void>,
  document?: () => Uint8Array | Promise<Uint8Array>,
])[] = [
  ['Find and replace'],
  ['Split document'],
  ['Insert pages'],
  ['Crop and resize'],
  ['Page labels'],
  ['Page numbers, headers, footers'],
  ['Add watermark'],
  [
    'Reduce file size',
    (panel) => panel.getByRole('radio', { name: 'Convert pages to image (lossy)' }).check(),
  ],
  ['Sheet layout and booklet'],
  ['Text recognition (OCR)'],
  ['Add password'],
  ['Remove password'],
  ['Document properties'],
  ['Download as images'],
  ['Edit outline'],
  [
    'Replace image',
    (panel) => panel.getByRole('radio', { name: 'Crop (percent)' }).check(),
    () => pdfWithImages([PICTURE]),
  ],
  ['Sign with certificate'],
  ['Add form field'],
  // The forms whose one text field is the page range the reader writes.
  ['Extract', customRange],
  ['Split two-up scans', customRange],
  ['Replace pages', customRange],
  ['Straighten pages', customRange],
  ['Download as text', customRange],
  ['Word, Excel or CSV', customRange],
];

function customRange(panel: Locator): Promise<void> {
  return chooseScope(panel, 'Custom range');
}

const PICTURE: FixtureImage = {
  name: 'Photo',
  width: 8,
  height: 8,
  entries: '/ColorSpace /DeviceGray /BitsPerComponent 8',
  data: new Uint8Array(64).fill(0x80),
};

for (const [name, prepare, document] of FORMS) {
  test(`the form "${name}" takes every key`, async ({ page }) => {
    // The one form for a file that a password restricts, which opens without it.
    const bytes = name === 'Remove password' ? encryptedToolFixturePdf('own3r-owner', '') : document?.();
    await openPdf(page, 'doc.pdf', await bytes);
    await runCommand(page, name);
    const panel = rightPanel(page, name);
    await prepare?.(panel);
    await typeIntoFirst(page, panel);
  });
}

test('the form of a link drawn on the page takes every key', async ({ page }) => {
  await openPdf(page);
  await chooseTool(page, 'Edit', 'Add link');
  const frame = await pageFrame(page);
  await drag(page, toClient(frame, 72, 300), toClient(frame, 260, 260));
  await typeIntoFirst(page, rightPanel(page, 'Add link'));
});

test('the form that fills fields in one go takes every key', async ({ page }) => {
  await openPdf(page, 'form.pdf', formFixturePdf());
  await chooseTool(page, 'Fill and sign', 'Fill form');
  await page.getByRole('button', { name: 'Fill form fields', exact: true }).click();
  await typeIntoFirst(page, rightPanel(page, 'Fill form fields'));
});

for (const command of ['Blank document', 'PDF from images', 'Convert to PDF']) {
  test(`the form of "${command}", which starts a document, takes every key`, async ({ page }) => {
    await openPdf(page);
    await runCommand(page, command);
    const form = page.getByRole('dialog').filter({ has: page.getByRole('button', { name: 'Cancel' }) });
    await typeIntoFirst(page, form);
  });
}

test('comments: a new note, a reply and an edited comment take every key', async ({ page }) => {
  await openPdf(page);
  const panel = await openComments(page);
  const file = panel.locator('ul[aria-label="Comments"] > li').filter({ hasText: 'in file' }).first();
  await file.getByRole('button', { name: 'Reply', exact: true }).click();
  await typeInto(page, panel.getByLabel('Your reply'));

  await chooseTool(page, 'Annotate', 'Add note');
  await clickPage(page, 300, 400);
  await typeInto(page, panel.getByLabel('Comment text'));
  await panel.getByLabel('Comment text').blur();
  await panel.getByRole('button', { name: 'Edit comment' }).first().click();
  await typeInto(page, panel.getByLabel('Comment text'));
});

test('form values: a field of the list takes every key', async ({ page }) => {
  await openPdf(page, 'form.pdf', formFixturePdf());
  await chooseTool(page, 'Fill and sign', 'Fill form');
  const row = page.locator('ul[aria-label="Form fields"] > li').filter({ hasText: 'applicant' }).first();
  await row.getByRole('button').first().click();
  await typeInto(page, row.locator('input[type="text"]'));
});

test.describe('a file with a content stream MuPDF complains about', () => {
  test.use({ allowedErrors: [/syntax error|encountered syntax/] });

  test('accessibility: an alternative text and a document title take every key', async ({ page }) => {
    await openPdf(page, 'untagged.pdf', await untaggedFixture());
    await chooseTool(page, 'Document tools', 'Accessibility');
    await page.locator('[data-a11y-tab="report"]').click();
    await page.getByRole('button', { name: 'Audit', exact: true }).click();
    await typeInto(page, page.getByRole('textbox', { name: /^Alt text for figure/ }));

    await page.locator('[data-a11y-tab="ua"]').click();
    await typeInto(
      page,
      page.locator('[data-ua-rule="title"]').getByRole('textbox', { name: 'Document title' }),
    );
  });
});

test('the document search, the tool library, the settings and the password question take every key', async ({
  page,
}) => {
  await openPdf(page);
  await page.keyboard.press('Control+f');
  await typeInto(page, page.getByRole('search').getByRole('textbox', { name: 'Find in document' }));

  await page.keyboard.press('Control+k');
  await typeInto(page, page.getByRole('dialog').getByRole('combobox'));
  await page.keyboard.press('Escape');

  await menuItem(page, 'Settings and help', 'Settings…');
  const settings = page.getByRole('dialog', { name: 'Settings' });
  await typeInto(page, settings.getByRole('textbox', { name: 'Author' }));
  await page.keyboard.press('Escape');

  await page
    .locator('input[type="file"][accept*="application/pdf"]')
    .first()
    .setInputFiles(pdfFile('locked.pdf', await encryptedToolFixturePdf('s3cret-pw')));
  await typeInto(page, page.getByRole('dialog').locator('input[type="password"]'));
});
