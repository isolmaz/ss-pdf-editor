/**
 * The annotation creation layer: typed text, notes, shapes, freehand strokes and the text
 * markups, each driven with the pointer and read back from the exported file in page
 * points (origin bottom-left).
 */

import { useDarkTheme } from './settings';
import { expect, test } from './test';
import { PAGE_ONE_LINES } from './tool-fixture';
import { chooseTool, drag, exportBytes, openPdf, pageFrame, toClient, toolButton } from './ui-helpers';
import { clickAt, expectNear, ofSubtype, readAnnotations } from './ui-layers-helpers';

test.use({ viewport: { width: 1440, height: 1000 } });

const FREETEXT_TOOL = 'Add text';
const SHAPE_TOOL = 'Draw shape';
const INK_TOOL = 'Freehand';

test('typed text is committed by Ctrl+Enter or by a press elsewhere; Escape and an empty box add nothing', async ({
  page,
}) => {
  await openPdf(page);
  const editor = page.getByRole('textbox', { name: 'Text to add to the page', exact: true });

  // Ctrl+Enter commits, the keyboard goes on from the pages, and the tool is armed for the next box.
  await chooseTool(page, 'Edit', FREETEXT_TOOL);
  await clickAt(page, 100, 450);
  await expect(editor).toBeFocused();
  await page.keyboard.type('Hello layers');
  await page.keyboard.press('Control+Enter');
  await expect(editor).toHaveCount(0);
  await expect(page.locator('[data-page-scroller]')).toBeFocused();
  await expect(page.locator('[data-ann]')).toHaveCount(1);
  await expect(toolButton(page, FREETEXT_TOOL)).toHaveAttribute('aria-pressed', 'true');

  // A press elsewhere blurs the box, which commits it; that press starts no second box.
  await clickAt(page, 100, 400);
  await page.keyboard.type('Second box');
  await clickAt(page, 450, 520);
  await expect(editor).toHaveCount(0);
  await expect(page.locator('[data-ann]')).toHaveCount(2);

  // Escape drops the box with what was typed in it.
  await clickAt(page, 100, 350);
  await page.keyboard.type('Never kept');
  await page.keyboard.press('Escape');
  await expect(editor).toHaveCount(0);
  await expect(page.locator('[data-ann]')).toHaveCount(2);

  // A box with only blanks is no mark.
  await clickAt(page, 100, 320);
  await page.keyboard.type('   ');
  await page.keyboard.press('Control+Enter');
  await expect(editor).toHaveCount(0);
  await expect(page.locator('[data-ann]')).toHaveCount(2);
  // Nothing was made, so the tool is still armed for the next box.
  await expect(toolButton(page, FREETEXT_TOOL)).toHaveAttribute('aria-pressed', 'true');

  // Disarming the tool with a box open drops the box.
  await clickAt(page, 100, 300);
  await expect(editor).toBeVisible();
  await toolButton(page, 'Select').click();
  await expect(editor).toHaveCount(0);

  const texts = ofSubtype(await readAnnotations(await exportBytes(page, 'text.pdf')), 'FreeText').filter(
    (annotation) => annotation.contents !== 'Saved source note body',
  );
  expect(texts.map((annotation) => annotation.contents).sort()).toEqual(['Hello layers', 'Second box']);
  const hello = texts.find((annotation) => annotation.contents === 'Hello layers');
  // The box's top-left corner is where the press was.
  expectNear(hello?.rect[0], 100, 2);
  expectNear(hello?.rect[3], 450, 2);
  expect((hello?.rect[2] ?? 0) - (hello?.rect[0] ?? 0)).toBeGreaterThanOrEqual(40);
});

test('a note is placed at the press and kept inside the page near an edge', async ({ page }) => {
  await openPdf(page);
  await chooseTool(page, 'Annotate', 'Add note');
  await clickAt(page, 594, 300);
  await expect(toolButton(page, 'Add note')).toHaveAttribute('aria-pressed', 'false');
  const notes = ofSubtype(await readAnnotations(await exportBytes(page, 'note.pdf')), 'Text');
  expect(notes).toHaveLength(1);
  const [note] = notes;
  expect(note?.rect[2]).toBeLessThanOrEqual(595.5);
  expect(note?.rect[0]).toBeGreaterThan(560);
  expectNear(((note?.rect[1] ?? 0) + (note?.rect[3] ?? 0)) / 2, 300, 2);
});

test('rectangle, circle and line are drawn by a drag; a click, a tiny drag or a right-button drag draws nothing', async ({
  page,
}) => {
  await openPdf(page);
  const shapeKind = (name: string) =>
    page.getByRole('group', { name: 'Shape', exact: true }).getByRole('button', { name, exact: true });

  await chooseTool(page, 'Annotate', SHAPE_TOOL);
  const frame = await pageFrame(page);
  // None of these is a shape, and the tool stays armed.
  const start = toClient(frame, 120, 330);
  await page.mouse.click(start.x, start.y);
  await drag(page, start, { x: start.x + 2, y: start.y + 2 }, 2);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(start.x + 60, start.y + 60, { steps: 4 });
  await page.mouse.up({ button: 'right' });
  // The right button opens the page's menu, where it goes down or where it comes up, as the system
  // has it. Open, it lies over the place of the next press.
  const menu = page.getByRole('menu');
  await expect(menu).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(page.locator('[data-ann]')).toHaveCount(0);
  await expect(toolButton(page, SHAPE_TOOL)).toHaveAttribute('aria-pressed', 'true');

  // A window blur mid-drag discards the gesture: its release adds nothing.
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 80, start.y + 50, { steps: 4 });
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await page.mouse.up();
  await expect(page.locator('[data-ann]')).toHaveCount(0);

  // The live rectangle follows the drag.
  const end = toClient(frame, 220, 280);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 6 });
  const preview = page.locator('[data-shape-preview] rect');
  await expect(preview).toBeVisible();
  const live = await preview.boundingBox();
  // Without its stroke, which lies half outside the dragged area.
  const size = await preview.evaluate((node) => {
    const { width, height } = (node as unknown as SVGRectElement).getBBox();
    return { width, height };
  });
  expectNear(size.width, end.x - start.x, 2);
  expectNear(size.height, end.y - start.y, 2);
  await page.mouse.up();
  await expect(page.locator('[data-ann]')).toHaveCount(1);
  await expect(preview).toHaveCount(0);
  // What the drag showed is what stands.
  expect(await page.locator('[data-ann] rect').boundingBox()).toEqual(live);

  await shapeKind('Circle').click();
  await drag(page, toClient(frame, 300, 330), toClient(frame, 400, 270));
  await shapeKind('Line').click();
  await drag(page, toClient(frame, 120, 560), toClient(frame, 260, 500));
  await expect(page.locator('[data-ann]')).toHaveCount(3);
  await expect(page.locator('[data-ann] line')).toHaveCount(1);

  const marks = await readAnnotations(await exportBytes(page, 'shapes.pdf'));
  const square = ofSubtype(marks, 'Square')[0];
  expectNear(square?.rect[0], 120, 3);
  expectNear(square?.rect[1], 280, 3);
  expectNear(square?.rect[2], 220, 3);
  expectNear(square?.rect[3], 330, 3);
  const circle = ofSubtype(marks, 'Circle')[0];
  expectNear(circle?.rect[0], 300, 3);
  expectNear(circle?.rect[1], 270, 3);
  expectNear(circle?.rect[2], 400, 3);
  expectNear(circle?.rect[3], 330, 3);
  const line = ofSubtype(marks, 'Line')[0];
  expectNear(line?.line[0], 120, 3);
  expectNear(line?.line[1], 560, 3);
  expectNear(line?.line[2], 260, 3);
  expectNear(line?.line[3], 500, 3);
});

test('ink keeps the tool armed for the next stroke; a dot is not a stroke; the stroke is flat in the file', async ({
  page,
}) => {
  await openPdf(page);
  await chooseTool(page, 'Annotate', INK_TOOL);
  const frame = await pageFrame(page);

  const at = (x: number, y: number) => toClient(frame, x, y);
  await page.mouse.click(at(300, 300).x, at(300, 300).y);
  await expect(page.locator('[data-ann]')).toHaveCount(0);

  await page.mouse.move(at(100, 400).x, at(100, 400).y);
  await page.mouse.down();
  await page.mouse.move(at(150, 440).x, at(150, 440).y, { steps: 5 });
  await page.mouse.move(at(200, 400).x, at(200, 400).y, { steps: 5 });
  await expect(page.locator('svg polyline[stroke-linecap="round"]').first()).toBeVisible();
  await page.mouse.up();
  await expect(toolButton(page, INK_TOOL)).toHaveAttribute('aria-pressed', 'true');
  await drag(page, at(300, 400), at(400, 440), 6);
  await expect(page.locator('[data-ann]')).toHaveCount(2);

  const inks = ofSubtype(await readAnnotations(await exportBytes(page, 'ink.pdf')), 'Ink').filter(
    (annotation) => annotation.contents !== 'Saved ink left' && annotation.contents !== 'Saved ink right',
  );
  expect(inks).toHaveLength(2);
  const first = inks.find((annotation) => (annotation.inkLists[0]?.[0] ?? 0) < 250);
  // One continuous stroke, flat: x/y pairs from (100, 400) through (150, 440) to (200, 400).
  expect(first?.inkLists).toHaveLength(1);
  const run = first?.inkLists[0] ?? [];
  expect(run.length).toBeGreaterThan(10);
  expect(run.length % 2).toBe(0);
  expectNear(run[0], 100, 2);
  expectNear(run[1], 400, 2);
  expectNear(run[run.length - 2], 200, 2);
  expectNear(run[run.length - 1], 400, 2);
  expect(Math.max(...run.filter((_, index) => index % 2 === 1))).toBeGreaterThan(436);
});

test('the markup looks mark selected words as underline, strikeout and squiggly, and the marker draws freehand where there are no words', async ({
  page,
}) => {
  await openPdf(page);
  const select = async (text: string) => {
    await pageFrame(page);
    const box = await page.locator('.textLayer span').filter({ hasText: text }).first().boundingBox();
    if (box === null) throw new Error(`no text line ${text}`);
    await drag(
      page,
      { x: box.x + 2, y: box.y + box.height / 2 },
      { x: box.x + box.width - 2, y: box.y + box.height / 2 },
    );
  };

  // Armed first, then selected: the release commits the selection.
  await chooseTool(page, 'Annotate', 'Underline');
  await select(PAGE_ONE_LINES[2].text);
  await expect(page.locator('[data-ann]')).toHaveCount(1);

  // Selected first, then armed from the context menu: arming marks what is already selected.
  await toolButton(page, 'Select').click();
  await select(PAGE_ONE_LINES[3].text);
  const box = await page
    .locator('.textLayer span')
    .filter({ hasText: PAGE_ONE_LINES[3].text })
    .first()
    .boundingBox();
  if (box === null) throw new Error('no fourth line');
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: 'right' });
  await page.getByRole('menu').getByRole('menuitem', { name: 'Strikethrough' }).click();
  await expect(page.locator('[data-ann]')).toHaveCount(2);

  await chooseTool(page, 'Annotate', 'Squiggly');
  await select(PAGE_ONE_LINES[2].text);
  await expect(page.locator('[data-ann]')).toHaveCount(3);

  // Highlight over a blank area: no words, so the drag is a freehand marker stroke.
  await chooseTool(page, 'Annotate', 'Highlight');
  const blank = await pageFrame(page);
  await drag(page, toClient(blank, 120, 300), toClient(blank, 320, 320));
  await expect(page.locator('[data-ann]')).toHaveCount(4);

  const marks = await readAnnotations(await exportBytes(page, 'markups.pdf'));
  for (const [subtype, baseline] of [
    ['Underline', 640],
    ['StrikeOut', 580],
    ['Squiggly', 640],
  ] as const) {
    const found = ofSubtype(marks, subtype);
    expect(found, subtype).toHaveLength(1);
    expectNear(found[0]?.rect[0], 72, 3);
    expect(found[0]?.rect[1]).toBeLessThan(baseline);
    expect(found[0]?.rect[3]).toBeGreaterThan(baseline);
  }
  // The freehand stroke is written as a highlight band along its path (quads per segment),
  // so its rectangle spans the drag from (120, 300) to (320, 320).
  // The fixture's own highlight over line one has a comment; the stroke has none.
  const marker = ofSubtype(marks, 'Highlight').filter(
    (annotation) => annotation.pageIndex === 0 && annotation.contents === '',
  );
  expect(marker).toHaveLength(1);
  const [x0 = 0, y0 = 0, x1 = 0, y1 = 0] = marker[0]?.rect ?? [];
  expect([x0 < 121, y0 < 301, x1 > 319, y1 > 319]).toEqual([true, true, true, true]);
  expect([x0 > 100, y0 > 280, x1 < 340, y1 < 340]).toEqual([true, true, true, true]);
  expect(marker[0]?.quadPoints.length).toBeGreaterThanOrEqual(8);
});

test('a text mark dragged from a link marks the words under it, and a click on the link still follows it', async ({
  page,
}) => {
  await openPdf(page);
  await chooseTool(page, 'Annotate', 'Highlight');
  // The settings of the tool take their place beside the page, and the page moves over for them.
  await expect(page.getByRole('group', { name: 'Style', exact: true })).toBeVisible();
  await pageFrame(page);
  // The whole first line lies under a link to page 2.
  const line = await page
    .locator('.textLayer span')
    .filter({ hasText: PAGE_ONE_LINES[0].text })
    .first()
    .boundingBox();
  if (line === null) throw new Error('no first line');
  const middle = line.y + line.height / 2;
  const start = { x: line.x + 1, y: middle };
  const end = { x: line.x + line.width - 1, y: middle };
  const looks = [
    ['Highlight', 'Highlight'],
    ['Underline', 'Underline'],
    ['Strikethrough', 'StrikeOut'],
    ['Squiggly', 'Squiggly'],
  ] as const;
  for (const [index, [look]] of looks.entries()) {
    await page
      .getByRole('group', { name: 'Style', exact: true })
      .getByRole('button', { name: look, exact: true })
      .click();
    // Forwards and backwards in turn.
    await (index % 2 === 0 ? drag(page, start, end) : drag(page, end, start));
    await expect(page.locator('[data-ann]')).toHaveCount(index + 1);
  }
  const pageNumber = page.getByRole('textbox', { name: 'Page number' });
  await expect(pageNumber).toHaveValue('1');

  const marks = await readAnnotations(await exportBytes(page, 'over-link.pdf'));
  for (const [look, subtype] of looks) {
    // The fixture's own highlight over this line has a comment; the new one has none.
    const found = ofSubtype(marks, subtype).filter(
      (annotation) => annotation.pageIndex === 0 && annotation.contents === '',
    );
    expect(found, look).toHaveLength(1);
    // One band over the words from end to end, not a stroke along the pointer's path.
    expect(found[0]?.quadPoints, look).toHaveLength(8);
    expectNear(found[0]?.rect[0], 72, 3);
    expectNear(found[0]?.rect[2], 72 + line.width / (await pageFrame(page)).scale, 3);
    expect(found[0]?.rect[1]).toBeLessThan(770);
    expect(found[0]?.rect[3]).toBeGreaterThan(770);
  }

  await page.mouse.click(line.x + line.width / 2, middle);
  await expect(pageNumber).toHaveValue('2');
  await expect(page.locator('[data-ann]')).toHaveCount(4);
});

test('the text box is black on white over the page in the dark theme too', async ({ page }) => {
  await openPdf(page);
  await useDarkTheme(page);
  await chooseTool(page, 'Edit', FREETEXT_TOOL);
  const place = toClient(await pageFrame(page), 120, 330);
  await page.mouse.click(place.x, place.y);
  const field = page.getByRole('textbox', { name: 'Text to add to the page' });
  await expect(field).toBeFocused();
  // The colour of the field as the browser paints it, over the white page.
  const lightness = await field.evaluate((node) => {
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    const paint = canvas.getContext('2d');
    if (paint === null) throw new Error('no canvas');
    paint.fillStyle = '#ffffff';
    paint.fillRect(0, 0, 1, 1);
    paint.fillStyle = getComputedStyle(node).backgroundColor;
    paint.fillRect(0, 0, 1, 1);
    return Math.min(...paint.getImageData(0, 0, 1, 1).data.slice(0, 3));
  });
  expect(lightness).toBeGreaterThan(240);
});

test.describe('with a touch screen', () => {
  test.use({ hasTouch: true });

  test('a finger drags a selected mark, and scrolls the page from beside it', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 780 });
    await openPdf(page);
    const arm = async (tool: string) => {
      await page.keyboard.press('Control+k');
      await page.getByRole('dialog').getByRole('combobox').fill(tool);
      await page.keyboard.press('Enter');
      await expect(page.getByRole('dialog')).toHaveCount(0);
    };
    await arm(SHAPE_TOOL);
    await pageFrame(page);
    const scroller = page.locator('[data-page-scroller]');
    const area = await scroller.boundingBox();
    if (area === null) throw new Error('no pages');
    const from = { x: area.x + 90, y: area.y + 150 };
    await drag(page, from, { x: from.x + 100, y: from.y + 80 });
    await expect(page.locator('[data-ann]')).toHaveCount(1);
    // With Select the page scrolls under a finger.
    await arm('Select');
    await expect(scroller).toHaveCSS('touch-action', 'auto');
    await page.touchscreen.tap(from.x + 50, from.y + 40);
    await expect(page.locator('[data-mark-selection]')).toHaveCount(1);

    const session = await page.context().newCDPSession(page);
    const swipe = async (x: number, y: number, dx: number, dy: number) => {
      const touch = (step: number) => [{ x: x + (dx * step) / 10, y: y + (dy * step) / 10, id: 1 }];
      await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: touch(0) });
      for (let step = 1; step <= 10; step += 1)
        await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: touch(step) });
      await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    };
    const scrolled = () => scroller.evaluate((node) => node.scrollTop);
    const mark = page.locator('[data-ann] rect');
    const before = await mark.boundingBox();
    const top = await scrolled();
    if (before === null) throw new Error('no mark');
    await swipe(before.x + before.width / 2, before.y + before.height / 2, 20, -70);
    await expect.poll(async () => (await mark.boundingBox())?.y ?? 0).toBeLessThan(before.y - 60);
    const after = await mark.boundingBox();
    expectNear((after?.x ?? 0) - before.x, 20, 3);
    expectNear((after?.y ?? 0) - before.y, -70, 3);
    expect(await scrolled()).toBe(top);

    await swipe(area.x + 30, area.y + 260, 0, -80);
    await expect.poll(scrolled).toBeGreaterThan(top + 30);
    await session.detach();
  });

  test('a finger that drags draws the stroke instead of scrolling the page while the pen is armed', async ({
    page,
  }) => {
    await openPdf(page);
    // The viewer's scroll container is the parent of the pdf.js stack.
    const container = page.locator('.pdfViewer[data-active-viewer]').locator('xpath=..');
    await expect(container).toHaveCSS('touch-action', 'auto');

    await chooseTool(page, 'Annotate', INK_TOOL);
    await expect(container).toHaveCSS('touch-action', 'none');
    const frame = await pageFrame(page);

    // A real touch gesture, through the browser's own gesture handling: with `touch-action: auto`
    // it would start a scroll and end the pointer with `pointercancel` a few pixels in.
    const session = await page.context().newCDPSession(page);
    const from = toClient(frame, 200, 500);
    const to = toClient(frame, 300, 380);
    const point = (x: number, y: number) => [{ x, y, id: 1 }];
    await session.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: point(from.x, from.y),
    });
    for (let step = 1; step <= 10; step += 1) {
      await session.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: point(from.x + ((to.x - from.x) * step) / 10, from.y + ((to.y - from.y) * step) / 10),
      });
    }
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });

    await expect(page.locator('[data-ann]')).toHaveCount(1);
    const inks = ofSubtype(await readAnnotations(await exportBytes(page, 'touch-ink.pdf')), 'Ink').filter(
      (annotation) => annotation.contents !== 'Saved ink left' && annotation.contents !== 'Saved ink right',
    );
    expect(inks).toHaveLength(1);
    const stroke = inks[0]?.inkLists[0] ?? [];
    expect(stroke.length).toBeGreaterThanOrEqual(4);
    expectNear(stroke[0], 200, 3);
    expectNear(stroke[stroke.length - 2], 300, 3);
    await session.detach();
  });
});
