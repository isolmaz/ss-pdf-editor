/**
 * A drawing gesture the system interrupts (a touch taken over by a scroll or a call): the
 * partial shape is discarded, a release afterwards adds nothing, and the next drag draws.
 */

import { expect, test } from './test';
import { chooseTool, drag, openPdf, pageFrame, toClient, toolButton } from './ui-helpers';

test.use({ viewport: { width: 1440, height: 1000 } });

const SHAPE_TOOL = 'Draw shape';

test('a pointercancel in the middle of a shape drag discards the shape; the next drag still draws one', async ({
  page,
}) => {
  await openPdf(page);
  await chooseTool(page, 'Annotate', SHAPE_TOOL);
  const frame = await pageFrame(page);
  await page.evaluate(() => {
    window.addEventListener('pointerdown', (event) => {
      Object.assign(window, { lastPointerId: event.pointerId });
    });
  });

  const start = toClient(frame, 120, 330);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 90, start.y + 60, { steps: 5 });
  const preview = page.locator('[data-shape-preview] svg');
  await expect(preview).toBeVisible();
  await page.evaluate(() => {
    const id: unknown = Reflect.get(window, 'lastPointerId');
    window.dispatchEvent(new PointerEvent('pointercancel', { pointerId: typeof id === 'number' ? id : 1 }));
  });
  await expect(preview).toHaveCount(0);
  await page.mouse.up();
  await expect(page.locator('[data-ann]')).toHaveCount(0);
  await expect(toolButton(page, SHAPE_TOOL)).toHaveAttribute('aria-pressed', 'true');

  await drag(page, start, toClient(frame, 220, 280), 6);
  await expect(page.locator('[data-ann]')).toHaveCount(1);
});

test('Escape gives up a drag and a corner drag, and keeps the mark selected', async ({ page }) => {
  await openPdf(page);
  await chooseTool(page, 'Annotate', SHAPE_TOOL);
  const frame = await pageFrame(page);
  await drag(page, toClient(frame, 120, 330), toClient(frame, 220, 280), 6);
  const mark = page.locator('[data-ann] rect');
  const frameLine = page.locator('[data-mark-selection]');
  const outline = page.locator('[data-viewer-overlay] span.border-dashed');
  await toolButton(page, 'Select').click();
  await page.mouse.click(toClient(frame, 170, 305).x, toClient(frame, 170, 305).y);
  await expect(frameLine).toHaveCount(1);
  const before = await mark.boundingBox();

  const giveUp = async (x: number, y: number) => {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 60, y + 40, { steps: 5 });
    await expect(outline).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(outline).toHaveCount(0);
    await page.mouse.move(x + 80, y + 60, { steps: 3 });
    await page.mouse.up();
    await expect(outline).toHaveCount(0);
    await expect(frameLine).toHaveCount(1);
    expect(await mark.boundingBox()).toEqual(before);
  };
  const middle = toClient(frame, 170, 305);
  await giveUp(middle.x, middle.y);
  const corner = await page.locator('[data-mark-resize="se"]').boundingBox();
  if (corner === null) throw new Error('no corner');
  await giveUp(corner.x + corner.width / 2, corner.y + corner.height / 2);

  // With no drag under way the key is the shell's again.
  await page.keyboard.press('Escape');
  await expect(frameLine).toHaveCount(0);
});

test('the arrows choose in a row of options and leave the selected mark where it is', async ({ page }) => {
  await openPdf(page);
  await chooseTool(page, 'Annotate', SHAPE_TOOL);
  const frame = await pageFrame(page);
  await drag(page, toClient(frame, 120, 330), toClient(frame, 220, 280), 6);
  await expect(page.locator('[data-mark-selection]')).toHaveCount(1);
  const mark = page.locator('[data-ann] rect');
  const before = await mark.boundingBox();
  const option = (name: string) =>
    page.getByRole('group', { name: 'Shape', exact: true }).getByRole('button', { name, exact: true });
  await option('Square').focus();
  await page.keyboard.press('ArrowRight');
  await expect(option('Circle')).toHaveAttribute('aria-pressed', 'true');
  await expect(option('Circle')).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(option('Line')).toBeFocused();
  expect(await mark.boundingBox()).toEqual(before);
});
