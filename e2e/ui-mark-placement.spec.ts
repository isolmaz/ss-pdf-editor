/**
 * Marks where the reader puts them: links and notes on pages the file turns, seen again in the
 * exported file; the same tools without a drag (two clicks) and without a pointer (Enter); and a
 * distance finished with a double click, which the export carries.
 */

import type { Page } from 'playwright/test';
import { marksListed } from './app-helpers';
import { expect, test } from './test';
import { labelledPdf } from './tool-fixture';
import { applyForm, chooseTool, exportBytes, openPdf, rightPanel, runCommand } from './ui-helpers';
import { ofSubtype, readAnnotations } from './ui-layers-helpers';

test.use({ viewport: { width: 1440, height: 1000 } });
test.describe.configure({ timeout: 120_000 });

const PAGE = '.pdfViewer[data-active-viewer] .page';

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** The first page's painted area in client pixels, without pdf.js's transparent border. */
function sheet(page: Page): Promise<Box> {
  return page
    .locator(PAGE)
    .first()
    .evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      return {
        x: bounds.x + element.clientLeft,
        y: bounds.y + element.clientTop,
        width: element.clientWidth,
        height: element.clientHeight,
      };
    });
}

/** Each side of the two boxes is within two pixels of the other's. */
function expectSamePlace(actual: Box | null, expected: Box): void {
  if (actual === null) throw new Error('the mark has no box');
  for (const side of ['x', 'y', 'width', 'height'] as const) {
    expect(Math.abs(actual[side] - expected[side]), side).toBeLessThanOrEqual(2);
  }
}

for (const rotation of [90, 180, 270]) {
  test(`a note on a page turned ${rotation} degrees is drawn and selected where it was clicked, in the saved file too`, async ({
    page,
  }) => {
    await openPdf(page, 'turned.pdf', labelledPdf('Turned', 1, { rotations: [rotation] }));
    await chooseTool(page, 'Annotate', 'Add note');
    await expect(rightPanel(page, 'Note')).toBeVisible();
    const before = await sheet(page);
    await page.mouse.click(before.x + before.width / 2, before.y + before.height / 2);
    const drawn = await page.locator('[data-ann] > *').boundingBox();
    if (drawn === null) throw new Error('the note is not drawn');
    const bytes = await exportBytes(page, `note-${rotation}.pdf`);

    await openPdf(page, `note-${rotation}.pdf`, bytes);
    await marksListed(page);
    const after = await sheet(page);
    const scale = after.width / before.width;
    const expected = {
      x: after.x + (drawn.x - before.x) * scale,
      y: after.y + (drawn.y - before.y) * scale,
      width: drawn.width * scale,
      height: drawn.height * scale,
    };
    const icon = page.locator('.annotationLayer .textAnnotation').first();
    await expect(icon).toBeVisible();
    expectSamePlace(await icon.boundingBox(), expected);
    await page.mouse.click(expected.x + expected.width / 2, expected.y + expected.height / 2);
    await expect(page.locator('[data-mark-selection="existing"]')).toHaveCount(1);
  });

  test(`a link area on a page turned ${rotation} degrees covers what was dragged`, async ({ page }) => {
    await openPdf(page, 'turned.pdf', labelledPdf('Turned', 1, { rotations: [rotation] }));
    await runCommand(page, 'Add link');
    const box = await sheet(page);
    const area = { x: box.x + 60, y: box.y + 90, width: 200, height: 40 };
    await page.mouse.move(area.x, area.y);
    await page.mouse.down();
    await page.mouse.move(area.x + area.width, area.y + area.height, { steps: 6 });
    await page.mouse.up();
    const form = page.getByRole('region', { name: 'Add link' });
    await form.getByRole('textbox', { name: 'Address' }).fill('https://example.com/docs');
    await applyForm(form);
    const link = page.locator('.annotationLayer .linkAnnotation').first();
    await expect(link).toBeVisible({ timeout: 30_000 });
    const now = await sheet(page);
    expectSamePlace(await link.boundingBox(), {
      ...area,
      x: area.x - box.x + now.x,
      y: area.y - box.y + now.y,
    });
  });
}

test('Enter places a text box in the middle of the visible page with the caret in it', async ({ page }) => {
  await openPdf(page, 'keys.pdf', labelledPdf('Keys', 1));
  await page.locator(`${PAGE} .textLayer`).first().focus();
  await page.keyboard.press('t');
  await page.keyboard.press('Enter');
  const editor = page.getByRole('textbox', { name: 'Text to add to the page', exact: true });
  await expect(editor).toBeFocused();
  const visible = await page
    .locator('[data-viewer-overlay]')
    .evaluate((overlay) => (overlay.parentElement as HTMLElement).getBoundingClientRect().toJSON() as Box);
  const box = await sheet(page);
  const top = Math.max(box.y, visible.y);
  const bottom = Math.min(box.y + box.height, visible.y + visible.height);
  const field = await editor.boundingBox();
  if (field === null) throw new Error('no text box');
  expect(Math.abs(field.x + field.width / 2 - (box.x + box.width / 2))).toBeLessThanOrEqual(10);
  expect(Math.abs(field.y + field.height / 2 - (top + bottom) / 2)).toBeLessThanOrEqual(10);
  await page.keyboard.type('Typed without a pointer');
  await page.keyboard.press('Control+Enter');
  await expect(page.locator('[data-ann]')).toContainText('Typed without a pointer');
});

test('a shape and a redaction area are marked with two clicks', async ({ page }) => {
  await openPdf(page, 'clicks.pdf', labelledPdf('Clicks', 1));
  await chooseTool(page, 'Annotate', 'Draw shape');
  await expect(rightPanel(page, 'Shape')).toBeVisible();
  const box = await sheet(page);
  await page.mouse.click(box.x + 80, box.y + 120);
  await expect(page.locator('[data-ann]')).toHaveCount(0);
  await page.mouse.click(box.x + 220, box.y + 200);
  await expect(page.locator('[data-ann]')).toHaveCount(1);

  await chooseTool(page, 'Redact and protect', 'Redact');
  await expect(page.getByText('No marks yet. Draw a box on the page.')).toBeVisible();
  const now = await sheet(page);
  await page.mouse.click(now.x + 80, now.y + 260);
  await page.mouse.click(now.x + 220, now.y + 320);
  await expect(page.locator('[data-mark-family="redaction"]')).toHaveCount(1);
});

test('a drag after a stray click draws its own box, a click selects a drawn shape, and text is typed inside it', async ({
  page,
}) => {
  await openPdf(page, 'label.pdf', labelledPdf('Label', 1));
  await chooseTool(page, 'Annotate', 'Draw shape');
  await expect(rightPanel(page, 'Shape')).toBeVisible();
  const marks = page.locator('[data-ann]');
  const selection = page.locator('[data-mark-selection="annotation"]');
  const box = await sheet(page);
  await page.mouse.click(box.x + 400, box.y + 500);
  await page.mouse.move(box.x + 80, box.y + 220);
  await page.mouse.down();
  await page.mouse.move(box.x + 300, box.y + 340, { steps: 6 });
  await page.mouse.up();
  await expect(marks).toHaveCount(1);
  const drawn = await marks.locator('rect').boundingBox();
  if (drawn === null) throw new Error('the shape is not drawn');
  expect(Math.abs(drawn.x + drawn.width / 2 - (box.x + 190))).toBeLessThanOrEqual(2);
  expect(Math.abs(drawn.y + drawn.height / 2 - (box.y + 280))).toBeLessThanOrEqual(2);

  await page.keyboard.press('Escape');
  await chooseTool(page, 'Annotate', 'Draw shape');
  await expect(selection).toHaveCount(0);
  await page.mouse.click(box.x + 190, box.y + 280);
  await expect(selection).toHaveCount(1);
  // No first corner waits: the next click on empty paper places one, and draws nothing.
  await page.mouse.click(box.x + 400, box.y + 500);
  await expect(marks).toHaveCount(1);
  await page.keyboard.press('Escape');

  await page.mouse.click(box.x + 190, box.y + 280);
  // The shape is still selected when the text tool is armed; the click inside it is the text's.
  await page.keyboard.press('t');
  await expect(selection).toHaveCount(1);
  await page.mouse.click(box.x + 120, box.y + 260);
  const editor = page.getByRole('textbox', { name: 'Text to add to the page', exact: true });
  await expect(editor).toBeFocused();
  await page.keyboard.type('Label');
  await page.keyboard.press('Control+Enter');
  await expect(marks).toHaveCount(2);
  // An empty box elsewhere lets go of the text; the next click on the text selects it again.
  await page.mouse.click(box.x + 400, box.y + 600);
  await expect(selection).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(editor).toHaveCount(0);
  await page.mouse.click(box.x + 130, box.y + 270);
  await expect(selection).toHaveCount(1);
  await expect(editor).toHaveCount(0);
  await expect(marks).toHaveCount(2);
});

test('a distance finished with a double click is in the exported file', async ({ page }) => {
  await openPdf(page, 'measure.pdf', labelledPdf('Measure', 1));
  await chooseTool(page, 'Annotate', 'Measure distance');
  await expect(page.getByRole('application', { name: 'Measure', exact: true })).toBeVisible();
  await expect(rightPanel(page, 'Measure')).toBeVisible();
  const box = await sheet(page);
  await page.mouse.click(box.x + 80, box.y + 120);
  await page.mouse.dblclick(box.x + 260, box.y + 120);
  await expect(page.locator('button[data-measure]')).toHaveCount(1);
  const marks = await readAnnotations(await exportBytes(page, 'measured.pdf'));
  expect(ofSubtype(marks, 'Line')).toHaveLength(1);
});
