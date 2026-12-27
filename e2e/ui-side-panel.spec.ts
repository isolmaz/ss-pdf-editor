/**
 * The selected object on real pages: its frame and handles lie where the page shows the mark, also on
 * turned and cropped pages and at another zoom, and moving, resizing, nudging and deleting it follow
 * the screen. And the way of an area from marked to erased, with every way out held back until then.
 */

import type { Locator, Page } from 'playwright/test';
import { expect, test } from './test';
import { type TurnedPage, turnedPdf } from './ui-side-panel-fixture';

test.use({ locale: 'en-US' });

async function openPages(page: Page, pages: readonly TurnedPage[]): Promise<Locator> {
  await page.goto('/editor/');
  await page
    .locator('input[type="file"][accept*="pdf"]')
    .first()
    .setInputFiles({
      name: 'turned.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from(turnedPdf(pages)),
    });
  const sheet = page.locator('.pdfViewer[data-active-viewer] .page').first();
  await expect(sheet.locator('canvas').first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('toolbar').first()).toBeVisible();
  return sheet;
}

async function arm(page: Page, tool: string): Promise<void> {
  await page.keyboard.press('Control+k');
  await page.getByRole('dialog').getByRole('combobox').fill(tool);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toHaveCount(0);
}

async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  if (box === null) throw new Error('nothing on screen');
  return box;
}

async function drag(page: Page, from: readonly [number, number], to: readonly [number, number]) {
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move((from[0] + to[0]) / 2, (from[1] + to[1]) / 2, { steps: 4 });
  await page.mouse.move(...to, { steps: 4 });
  await page.mouse.up();
}

/** The frame, once it has come to rest, less the gap it keeps from the mark. */
async function markBox(page: Page) {
  const frame = page.locator('[data-mark-selection]');
  await expect(frame).toHaveCount(1);
  const { x, y, width, height } = await boxOf(frame);
  return { left: x + 5, top: y + 5, right: x + width - 5, bottom: y + height - 5 };
}

async function expectBox(page: Page, wanted: { left: number; top: number; right: number; bottom: number }) {
  await expect(async () => {
    const box = await markBox(page);
    for (const side of ['left', 'top', 'right', 'bottom'] as const) {
      expect(Math.abs(box[side] - wanted[side]), side).toBeLessThanOrEqual(2.5);
    }
  }).toPass({ timeout: 5000 });
}

const PAGES: readonly TurnedPage[] = [
  { rotate: 0 },
  { rotate: 0, crop: [50, 80, 500, 700] },
  { rotate: 90, crop: [50, 80, 500, 700] },
  { rotate: 180, crop: [50, 80, 500, 700] },
  { rotate: 270, crop: [50, 80, 500, 700] },
];

for (const shape of PAGES) {
  const name = `${shape.rotate} degrees${shape.crop === undefined ? '' : ', cropped'}`;
  test(`a selected shape follows the screen on a page of ${name}`, async ({ page }) => {
    const sheet = await openPages(page, [shape]);
    for (const zoomed of [false, true]) {
      if (zoomed) {
        await page.keyboard.press('Control+-');
        await page.keyboard.press('Control+-');
        await page.waitForTimeout(600);
      }
      await arm(page, 'Draw shape');
      await page.waitForTimeout(400);
      const area = await boxOf(sheet);
      const left = Math.round(area.x + area.width * 0.3);
      const top = Math.round(Math.max(area.y, 120) + 120);
      const box = { left, top, right: left + 160, bottom: top + 90 };
      await drag(page, [box.left, box.top], [box.right, box.bottom]);
      await expectBox(page, box);

      // Moved by its inside.
      await drag(page, [left + 80, top + 45], [left + 110, top + 65]);
      const moved = { left: left + 30, top: top + 20, right: left + 190, bottom: top + 110 };
      await expectBox(page, moved);

      // The corner under the pointer follows it; the opposite one stays.
      const grips = page.locator('[data-mark-resize]');
      await expect(grips).toHaveCount(4);
      const centres = await grips.evaluateAll((nodes) =>
        nodes.map((node) => {
          const { x, y, width, height } = node.getBoundingClientRect();
          return { x: x + width / 2, y: y + height / 2, width, height };
        }),
      );
      for (const grip of centres) expect(Math.min(grip.width, grip.height)).toBeGreaterThanOrEqual(24);
      const corner = centres.reduce((far, grip) => (grip.x + grip.y > far.x + far.y ? grip : far));
      await drag(page, [corner.x, corner.y], [corner.x + 40, corner.y - 30]);
      const resized = { ...moved, right: moved.right + 40, bottom: moved.bottom - 30 };
      await expectBox(page, resized);

      // Five points to the right and up as the reader sees them.
      const pageWidth = shape.crop === undefined ? 595 : shape.rotate % 180 === 0 ? 450 : 620;
      const step = (5 * (await boxOf(sheet)).width) / pageWidth;
      for (const key of ['ArrowRight', 'ArrowRight', 'ArrowUp']) await page.keyboard.press(key);
      const nudged = {
        left: resized.left + 2 * step,
        right: resized.right + 2 * step,
        top: resized.top - step,
        bottom: resized.bottom - step,
      };
      await expectBox(page, nudged);

      // Undo brings it back to its place on the page. The panel is gone, so the page has another size.
      const before = await boxOf(sheet);
      await page.keyboard.press('Delete');
      await expect(page.locator('[data-mark-selection]')).toHaveCount(0);
      await page.waitForTimeout(500);
      await page.keyboard.press('Control+z');
      const wide = await boxOf(sheet);
      const x = wide.x + ((nudged.left - before.x) * wide.width) / before.width;
      const y = wide.y + (((nudged.top + nudged.bottom) / 2 - before.y) * wide.width) / before.width;
      await expect(async () => {
        await page.mouse.click(x, y);
        await expect(page.locator('[data-mark-selection]')).toHaveCount(1, { timeout: 500 });
      }).toPass({ timeout: 8000 });
      await page.waitForTimeout(500);
      const after = await boxOf(sheet);
      const place = (edge: number, start: number, end: number) =>
        end + ((edge - start) * after.width) / before.width;
      await expectBox(page, {
        left: place(nudged.left, before.x, after.x),
        right: place(nudged.right, before.x, after.x),
        top: place(nudged.top, before.y, after.y),
        bottom: place(nudged.bottom, before.y, after.y),
      });
      await page.keyboard.press('Delete');
      await expect(page.locator('[data-mark-selection]')).toHaveCount(0);
    }
  });
}

test('marked areas hold the download back until they are erased', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const sheet = await openPages(page, [{ rotate: 0 }]);
  await arm(page, 'Redact');
  await page.waitForTimeout(400);
  const area = await boxOf(sheet);
  const scale = area.width / 595;
  const line = area.y + (842 - 640) * scale;
  await drag(page, [area.x + 70 * scale, line - 20 * scale], [area.x + 200 * scale, line + 8 * scale]);
  // A second one with the same tool, and it is taken back.
  await drag(page, [area.x + 70 * scale, line + 60 * scale], [area.x + 200 * scale, line + 90 * scale]);
  const panel = page.getByRole('region', { name: 'Redact', exact: true });
  await expect(panel.getByRole('listitem')).toHaveCount(2);
  await expect(panel.getByRole('listitem').first()).toContainText('Confidential');
  await panel.getByRole('button', { name: /^Remove mark: Page 1$/ }).click();
  await expect(panel.getByRole('listitem')).toHaveCount(1);

  await page.keyboard.press('Escape');
  await expect(page.getByText('1 redaction area(s) not applied')).toBeVisible();
  let downloads = 0;
  page.on('download', () => {
    downloads += 1;
  });
  await page.getByRole('button', { name: 'Download', exact: true }).click();
  const refusal = page.getByRole('alert').filter({ hasText: 'not downloaded' });
  await expect(refusal.or(page.getByText(/Not downloaded/)).first()).toBeVisible();
  expect(downloads).toBe(0);

  await page.getByRole('button', { name: 'Review' }).first().click();
  await panel.getByRole('button', { name: 'Apply redaction' }).click();
  await expect(sheet.locator('.textLayer')).not.toContainText('Confidential', { timeout: 30_000 });
  await expect(sheet.locator('.textLayer')).toContainText('4711');
  const [file] = await Promise.all([
    page.waitForEvent('download', { timeout: 30_000 }),
    page.getByRole('button', { name: 'Download', exact: true }).click(),
  ]);
  expect(file.suggestedFilename()).toMatch(/\.pdf$/);
});

test('a sheet keeps the focus, and gives it back to what opened it', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openPages(page, [{ rotate: 0 }]);
  await arm(page, 'Highlight');
  const opener = page.getByRole('button', { name: 'Settings', exact: true }).last();
  await opener.click();
  const sheet = page.getByRole('dialog', { name: 'Highlight' });
  await expect(sheet).toBeVisible();
  for (let press = 0; press < 12; press += 1) {
    await page.keyboard.press('Tab');
    expect(await sheet.evaluate((node) => node.contains(document.activeElement))).toBe(true);
  }
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  await expect(opener).toBeFocused();
});
