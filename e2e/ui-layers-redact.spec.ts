/**
 * The redaction marking layer: a drag over the page becomes a pending area in page
 * points, a click or a right-button press is not a mark, and the tool stays for the next one.
 */

import { notice } from './app-helpers';
import { holdNext, injectEngineFaults } from './engine-faults';
import { expect, test } from './test';
import {
  FIXTURE_PAGE,
  labelledPdf,
  readProducedPageTexts,
  readProducedPdf,
  toolFixturePdf,
} from './tool-fixture';
import {
  chooseTool,
  drag,
  exportBytes,
  leftPanel,
  openPdf,
  pageFrame,
  pageOptions,
  rightPanel,
  toClient,
} from './ui-helpers';
import { pdfWithImages } from './ui-image-helpers';
import { expectNear } from './ui-layers-helpers';

test.use({ viewport: { width: 1440, height: 1000 } });

test('a drag marks a pending area where it was drawn and the tool stays armed; a click or a right-button drag marks nothing', async ({
  page,
}) => {
  await openPdf(page);
  const layer = page.locator('[data-redaction-layer]');
  const areas = page.locator('[data-mark-family="redaction"]');

  await chooseTool(page, 'Redact and protect', 'Redact');
  await expect(layer).toBeVisible();
  const frame = await pageFrame(page);

  // A click is not a rectangle, and neither is a drag with the right button.
  const centre = toClient(frame, 300, 300);
  await page.mouse.click(centre.x, centre.y);
  await page.mouse.move(centre.x, centre.y);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(centre.x + 80, centre.y + 40, { steps: 6 });
  await page.mouse.up({ button: 'right' });
  await page.keyboard.press('Escape');
  await expect(areas).toHaveCount(0);
  await expect(layer).toBeVisible();

  // The preview follows the pointer while it is down.
  const from = toClient(frame, 72, 594);
  const to = toClient(frame, 320, 574);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 8 });
  const preview = layer.locator('span[aria-hidden="true"]');
  await expect(preview).toBeVisible();
  const drawing = await preview.boundingBox();
  expect(drawing?.width).toBeCloseTo(to.x - from.x, 0);
  expect(drawing?.height).toBeCloseTo(to.y - from.y, 0);
  await page.mouse.up();

  // One mark in page points, and the tool is armed for the next.
  await expect(areas).toHaveCount(1);
  await expect(layer).toBeVisible();
  const shown = await areas.first().boundingBox();
  expectNear(shown?.x, from.x, 2);
  expectNear(shown?.y, from.y, 2);
  expectNear(shown?.width, to.x - from.x, 2);
  expectNear(shown?.height, to.y - from.y, 2);

  // A drag that ends off every page is not a mark.
  await drag(page, toClient(frame, 300, 300), { x: 5, y: 300 });
  await expect(areas).toHaveCount(1);
});

test('Apply in the strip of a narrow window does what was chosen in the panel, and leaves the page free', async ({
  page,
}) => {
  const original = toolFixturePdf();
  expect((await readProducedPdf(original)).title).toBe('tool-interaction fixture');

  await openPdf(page, 'doc.pdf', original);
  await chooseTool(page, 'Redact and protect', 'Redact');
  const panel = rightPanel(page, 'Redact');
  await panel.getByRole('checkbox', { name: 'Clean the document information too' }).check();
  const frame = await pageFrame(page);
  await drag(page, toClient(frame, 72, 760), toClient(frame, 260, 700));
  await expect(page.locator('[data-mark-family="redaction"]')).toHaveCount(1);

  await page.setViewportSize({ width: 390, height: 780 });
  await expect(panel).toHaveCount(0);
  await page.getByRole('region', { name: 'Tool settings' }).getByRole('button', { name: 'Apply' }).click();
  await expect(page.locator('[data-mark-family="redaction"]')).toHaveCount(0, { timeout: 60_000 });
  await expect(notice(page, /1 area\(s\) removed/)).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  expect((await readProducedPdf(await exportBytes(page, 'redacted.pdf'))).title).toBeNull();
});

test('a mark is listed with the words it covers after the page before it is deleted', async ({ page }) => {
  await openPdf(page, 'secret.pdf', labelledPdf('Secret', 2));
  await chooseTool(page, 'Redact and protect', 'Redact');
  await pageOptions(page).nth(1).click();
  const second = await pageFrame(page, FIXTURE_PAGE, 1);
  await drag(page, toClient(second, 60, 730), toClient(second, 200, 690));
  const row = rightPanel(page, 'Redact').getByRole('listitem');
  await expect(row).toHaveText('Page 2, “Secret 2”');

  // Page 1 is on the screen, so its words can be read while the pages change.
  await pageOptions(page).nth(0).click();
  await pageFrame(page);
  await leftPanel(page).getByRole('button', { name: 'Delete pages' }).click();
  await expect(notice(page, /page\(s\) deleted/)).toBeVisible();
  await expect(row).toHaveText('Page 1, “Secret 2”');

  await rightPanel(page, 'Redact').getByRole('button', { name: 'Apply redaction' }).click();
  await expect(notice(page, /1 area\(s\) removed/)).toBeVisible({ timeout: 60_000 });
  const texts = await readProducedPageTexts(await exportBytes(page, 'left.pdf'));
  expect(texts.map((text) => text.trim())).toEqual(['']);
});

test('a drag while marked areas are being erased marks nothing, and the erasure is applied', async ({
  page,
}) => {
  await injectEngineFaults(page);
  await openPdf(page, 'secret.pdf', labelledPdf('Secret', 1));
  await chooseTool(page, 'Redact and protect', 'Redact');
  const areas = page.locator('[data-mark-family="redaction"]');
  const frame = await pageFrame(page);
  await drag(page, toClient(frame, 60, 730), toClient(frame, 200, 690));
  await expect(areas).toHaveCount(1);

  const release = await holdNext(page, 'pdfjs', 'GetDocRequest');
  await rightPanel(page, 'Redact').getByRole('button', { name: 'Apply redaction' }).click();
  await release.reached();
  await drag(page, toClient(frame, 60, 600), toClient(frame, 200, 560));
  await page.keyboard.press('Enter');
  await expect(areas).toHaveCount(1);
  await release();
  await expect(notice(page, /1 area\(s\) removed/)).toBeVisible({ timeout: 60_000 });
  await expect(areas).toHaveCount(0);

  // The document is free again, and takes the next mark.
  const after = await pageFrame(page);
  await drag(page, toClient(after, 60, 600), toClient(after, 200, 560));
  await expect(areas).toHaveCount(1);
});

test('a picture of one colour that is not to be touched is said to be still there', async ({ page }) => {
  const red = new Uint8Array(20 * 20 * 3).map((_, index) => (index % 3 === 0 ? 220 : 0));
  const entries = '/ColorSpace /DeviceRGB /BitsPerComponent 8';
  await openPdf(page, 'red.pdf', pdfWithImages([{ name: 'Red', width: 20, height: 20, entries, data: red }]));
  await chooseTool(page, 'Redact and protect', 'Redact');
  const panel = rightPanel(page, 'Redact');
  await panel.getByRole('combobox').selectOption('none');
  const frame = await pageFrame(page);
  await drag(page, toClient(frame, 60, 680), toClient(frame, 120, 630));
  await expect(panel.getByRole('listitem')).toHaveCount(1);
  await panel.getByRole('button', { name: 'Apply redaction' }).click();
  await expect(notice(page, /the images under the marks were left as they are/)).toBeVisible({
    timeout: 60_000,
  });
});
