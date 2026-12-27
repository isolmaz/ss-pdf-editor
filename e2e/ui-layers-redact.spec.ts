/**
 * The redaction marking layer: a drag over the page becomes a pending area in page
 * points, a click or a right-button press is not a mark, and the tool stays for the next one.
 */

import { notice } from './app-helpers';
import { expect, test } from './test';
import { readProducedPdf, toolFixturePdf } from './tool-fixture';
import { chooseTool, drag, exportBytes, openPdf, pageFrame, rightPanel, toClient } from './ui-helpers';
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
