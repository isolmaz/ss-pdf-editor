import type { Page } from 'playwright/test';
import { notice, rotateButton } from './app-helpers';
import { expect, test } from './test';
import {
  labelledPdf,
  readProducedPageTexts,
  readProducedPdf,
  textNotePdf,
  toolFixturePdf,
} from './tool-fixture';
import {
  CANVAS,
  chooseTool,
  exportBytes,
  leftPanel,
  openHistory,
  openPdf,
  openTask,
  rightPanel,
  runCommand,
} from './ui-helpers';

/**
 * Editor flows end to end: errors, navigation, page operations, search, forms,
 * redaction, closing and the recent list.
 *
 * Each test is one flow and reads the produced file where there is one, with the same
 * independent readers the other specs use (`tool-fixture.ts`). The marks, text tool,
 * password, properties, attachments, outline and watermark flows live in
 * `editor-stability.spec.ts` and `tool-interaction.spec.ts`; they are not repeated here.
 */

test.use({ viewport: { width: 1440, height: 900 } });

/** The page list beside the page. */
const thumbs = (page: Page) => leftPanel(page).getByRole('option');

test('a file that is not a PDF is refused with a message and a valid file opens afterwards', async ({
  page,
}) => {
  await page.goto('/editor/');
  const input = page.locator('input[type="file"][accept*="application/pdf"]').first();
  const refusal = page.getByRole('main').getByRole('alert');
  await input.setInputFiles({
    name: 'bad.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('this is not a pdf at all'),
  });
  await expect(refusal).toContainText('bad.pdf could not be opened', { timeout: 30_000 });
  await expect(refusal).toContainText('This is not a PDF file.');
  await expect(page.locator('.pdfViewer')).toHaveCount(0);

  await input.setInputFiles({ name: 'empty.pdf', mimeType: 'application/pdf', buffer: Buffer.alloc(0) });
  await expect(refusal).toContainText('This file is empty.', { timeout: 30_000 });

  await input.setInputFiles({
    name: 'good.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from(toolFixturePdf()),
  });
  await expect(page.locator(CANVAS).first()).toBeVisible({ timeout: 30_000 });
});

test('page stepper, page field and zoom move the view', async ({ page }) => {
  await openPdf(page, 'nav.pdf', toolFixturePdf());
  const field = page.getByLabel('Page number');
  await expect(field).toHaveValue('1');
  await page.getByRole('button', { name: 'Next page' }).click();
  await expect(field).toHaveValue('2');
  await field.fill('1');
  await field.press('Enter');
  await expect(field).toHaveValue('1');

  const level = page.getByRole('button', { name: /^Zoom level \(\d+%\)$/ });
  const percent = async () => Number.parseInt((await level.textContent()) ?? '0', 10);
  const before = await percent();
  await page.getByRole('button', { name: 'Zoom in', exact: true }).click();
  await expect.poll(percent).toBeGreaterThan(before);
  const zoomedIn = await percent();
  // The steps land on the standard stops (90, 100, 110 …), so out from the stop is the stop below it.
  await page.getByRole('button', { name: 'Zoom out', exact: true }).click();
  await expect.poll(percent).toBeLessThan(zoomedIn);
});

test('duplicating, moving and deleting pages reach the file, and undo takes them back', async ({ page }) => {
  await openPdf(page, 'pages.pdf', toolFixturePdf());
  await expect(thumbs(page)).toHaveCount(2);

  // The page list's actions are named in the interface language.
  await expect(leftPanel(page).getByRole('button', { name: 'Rotate right' })).toBeVisible();

  await thumbs(page).first().click();
  await runCommand(page, 'Duplicate');
  await expect(thumbs(page)).toHaveCount(3);
  // The tool belongs to the Pages task, whose cards lie over the page list.
  await openTask(page, 'Edit');

  await thumbs(page).nth(2).dragTo(thumbs(page).first());
  await expect(notice(page, 'page(s) moved')).toBeVisible();
  const reordered = await readProducedPageTexts(await exportBytes(page, 'moved.pdf'));
  expect(reordered).toHaveLength(3);
  expect(reordered[0]).toContain('Second page anchor line');
  expect(reordered[1]).toContain('Fixture line one');

  await page.keyboard.press('Control+z');
  await expect(notice(page, 'Undone: 1 page(s) moved')).toBeVisible();
  await page.keyboard.press('Control+z');
  await expect(notice(page, 'Undone: 1 page(s) duplicated')).toBeVisible();
  await expect(thumbs(page)).toHaveCount(2);
  const restored = await readProducedPdf(await exportBytes(page, 'restored.pdf'));
  expect(restored.pageCount).toBe(2);

  await thumbs(page).nth(1).click();
  await leftPanel(page).getByRole('button', { name: 'Delete pages' }).click();
  await expect(thumbs(page)).toHaveCount(1);
  expect((await readProducedPdf(await exportBytes(page, 'deleted.pdf'))).pageCount).toBe(1);
});

test('search counts matches across pages and highlights them', async ({ page }) => {
  await openPdf(page, 'find.pdf', toolFixturePdf());
  await page.keyboard.press('Control+f');
  const box = page.getByRole('textbox', { name: 'Find in document' });
  await expect(box).toBeFocused();
  await box.fill('line');
  await box.press('Enter');
  // Four lines on page one and the anchor line on page two.
  await expect(page.getByRole('search').getByRole('status')).toHaveText('1 / 5');
  // "Highlights them": every match painted on the page is marked in the text layer, not
  // only the current one (page one holds four of the five).
  await expect(page.locator('.pdfViewer .page[data-page-number="1"] .textLayer .highlight')).toHaveCount(4);
  await expect(page.locator('.pdfViewer .textLayer .highlight.selected')).toHaveCount(1);
  await page.keyboard.press('Escape');
});

test('a form value typed in the panel reaches the exported file', async ({ page }) => {
  await openPdf(page, 'form.pdf', toolFixturePdf());
  await chooseTool(page, 'Fill and sign', 'Fill form');
  const row = rightPanel(page, 'Fill form').getByRole('listitem').first();
  await row.getByRole('button').first().click();
  const field = row.locator('input[type="text"]');
  await expect(field).toHaveValue('Grace Hopper');
  await field.fill('Ada Lovelace');
  await field.blur();
  const produced = await readProducedPdf(await exportBytes(page, 'form-out.pdf'));
  expect(produced.formValue).toBe('Ada Lovelace');
});

test('typing a value into a field on the page is one undo step, not one per keystroke', async ({ page }) => {
  await openPdf(page, 'typing.pdf', toolFixturePdf());
  const field = page.locator('.annotationLayer input[type="text"]').first();
  await expect(field).toHaveValue('Grace Hopper');
  await field.click();
  await field.press('Control+a');
  await field.pressSequentially('Ada', { delay: 80 });
  await field.press('Tab');
  await expect((await openHistory(page)).getByText('1 step(s) can be undone')).toBeVisible();
  await page.keyboard.press('Control+z');
  await expect(notice(page, 'Undone')).toBeVisible();
  await expect(page.locator('.annotationLayer input[type="text"]').first()).toHaveValue('Grace Hopper');
});

test('a redaction box removes the text under it from the exported file', async ({ page }) => {
  await openPdf(page, 'redact.pdf', toolFixturePdf());
  await chooseTool(page, 'Redact and protect', 'Redact');
  const sheet = await page.locator('.pdfViewer[data-active-viewer] .page').first().boundingBox();
  if (sheet === null) throw new Error('no page box');
  const scale = sheet.width / 595;
  // The fourth line sits on baseline 580.
  await page.mouse.move(sheet.x + 60 * scale, sheet.y + (842 - 592) * scale);
  await page.mouse.down();
  await page.mouse.move(sheet.x + 330 * scale, sheet.y + (842 - 575) * scale, { steps: 6 });
  await page.mouse.up();

  const panel = rightPanel(page, 'Redact');
  await expect(panel.getByText('1 area(s) marked')).toBeVisible();
  await panel.getByRole('button', { name: 'Apply redaction' }).click();
  await expect(notice(page, 'No text or image is left where you marked.')).toBeVisible({ timeout: 60_000 });

  const texts = await readProducedPageTexts(await exportBytes(page, 'redacted.pdf'));
  expect(texts[0]).toContain('Third line stays untouched');
  expect(texts[0]).not.toContain('Fourth line');
});

test('closing an edited document asks first, and the recent list names its controls in the interface language', async ({
  page,
}) => {
  await openPdf(page, 'recent.pdf', toolFixturePdf());
  await rotateButton(page).click();
  await expect(notice(page, '1 page(s) rotated')).toBeVisible();

  await runCommand(page, 'Close document');
  const dialog = page.getByRole('dialog', { name: /recent\.pdf/ });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Close without saving' }).click();

  // The start screen again: the document is listed, with controls named in the interface language.
  const row = page.getByRole('listitem').filter({ hasText: 'recent.pdf' });
  await expect(row).toBeVisible();
  await expect(row.getByRole('button', { name: 'Star: recent.pdf', exact: true })).toBeVisible();
  await row.getByRole('button', { name: 'Remove from list: recent.pdf' }).click();
  await expect(row).toBeHidden();
});

test("a file's own sticky note is drawn with its icon, not a broken image", async ({ page }) => {
  // pdf.js lays `annotation-<icon>.svg` over every /Text note from its image path; a path relative
  // to the page answers 404 with HTML, so the path is absolute.
  const icons: { url: string; status: number }[] = [];
  page.on('response', (response) => {
    if (/annotation-[a-z]+\.svg/.test(response.url()))
      icons.push({ url: response.url(), status: response.status() });
  });
  await openPdf(page, 'noted.pdf', await textNotePdf('A note the file already had'));
  const icon = page.locator('.annotationLayer .textAnnotation img').first();
  await expect(icon).toBeAttached({ timeout: 15_000 });
  await expect
    .poll(() => icon.evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0))
    .toBe(true);
  expect(icons.length).toBeGreaterThan(0);
  expect(icons.every((entry) => entry.status === 200)).toBe(true);
});

test('edit text: the paragraph boxes sit on the text of a page the file turns, at every quarter turn', async ({
  page,
}) => {
  await openPdf(page, 'turned-text.pdf', labelledPdf('Turned', 4, { rotations: [0, 90, 180, 270] }));
  for (const index of [0, 1, 2, 3]) {
    await thumbs(page).nth(index).click();
    await chooseTool(page, 'Edit', 'Edit text');
    await expect(page.locator(`[data-text-block][data-block-text="Turned ${index + 1}"]`)).toHaveCount(1, {
      timeout: 30_000,
    });
    // pdf.js's own text layer is the referee: its span is where the words are drawn.
    const words = page
      .locator(`.pdfViewer[data-active-viewer] .page[data-page-number="${index + 1}"] .textLayer span`)
      .filter({ hasText: `Turned ${index + 1}` })
      .first();
    await words.scrollIntoViewIfNeeded();
    const drawn = await words.boundingBox();
    const placed = await page
      .locator(`[data-text-block][data-block-text="Turned ${index + 1}"]`)
      .boundingBox();
    expect(drawn).not.toBeNull();
    expect(placed).not.toBeNull();
    if (drawn === null || placed === null) return;
    const centre = { x: drawn.x + drawn.width / 2, y: drawn.y + drawn.height / 2 };
    expect(centre.x, `page ${index + 1}: words inside the box horizontally`).toBeGreaterThan(placed.x);
    expect(centre.x).toBeLessThan(placed.x + placed.width);
    expect(centre.y, `page ${index + 1}: words inside the box vertically`).toBeGreaterThan(placed.y);
    expect(centre.y).toBeLessThan(placed.y + placed.height);
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-text-block]')).toHaveCount(0);
  }
});
