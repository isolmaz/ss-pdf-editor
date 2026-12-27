/**
 * The viewer's right-click menu and the redaction marking layer, as a user meets them:
 * the menu is placed inside the window, closes on Escape or a press outside, and each
 * entry does what its label says (checked on the page and on the exported file); the
 * redaction tool draws a box, keeps the rectangle in page points, and ignores a click.
 */

import type { Page } from 'playwright/test';
import { notice } from './app-helpers';
import { expect, test } from './test';
import { labelledPdf, PAGE_ONE_LINES, readProducedEntry, readProducedPageTexts } from './tool-fixture';
import { drag, exportBytes, openPdf, pageFrame, pageOptions, toClient, toolButton } from './ui-helpers';
import { clickAt, expectNear, ofSubtype, readAnnotations } from './ui-layers-helpers';

test.use({ viewport: { width: 1440, height: 1000 } });

async function rightClick(page: Page, x: number, y: number) {
  await clickAt(page, x, y, { button: 'right' });
  await expect(page.getByRole('menu')).toBeVisible();
}

test('the menu without a selection offers the page actions, stays inside the window and closes on Escape or an outside press', async ({
  page,
}) => {
  await openPdf(page);
  await rightClick(page, 300, 300);
  const menu = page.getByRole('menu');
  await expect(menu.getByText('Page and edit', { exact: true })).toBeVisible();
  await expect(menu.getByText('Text selection actions')).toHaveCount(0);
  await expect(menu.getByRole('menuitem')).toHaveText([
    'Rotate right',
    'Rotate left',
    'Delete this page',
    'Add text',
    'Edit text',
    'Freehand drawing',
    'Fit width',
  ]);
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);

  // A press near the bottom of the page area: the menu is moved up by its own measured size.
  await page.mouse.click(900, 960, { button: 'right' });
  await expect(menu).toBeVisible();
  const box = await menu.boundingBox();
  expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(1000 - 8 + 0.5);
  expect(box?.y).toBeLessThan(960);
  expect(box?.x).toBeCloseTo(900, 0);

  // A press anywhere else closes it without running anything.
  await page.mouse.click(600, 500);
  await expect(menu).toHaveCount(0);
  await expect(toolButton(page, 'Select')).toHaveAttribute('aria-pressed', 'true');
});

test('the menu takes focus as it opens, walks with the arrow keys and closes on Escape or Tab', async ({
  page,
}) => {
  await openPdf(page);
  await rightClick(page, 300, 300);
  const menu = page.getByRole('menu');
  const items = menu.getByRole('menuitem');
  await expect(items.first()).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(items.nth(1)).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  // Up from the first entry wraps to the last, Down from the last to the first.
  await expect(items.last()).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(items.first()).toBeFocused();
  await page.keyboard.press('End');
  await expect(items.last()).toBeFocused();
  await page.keyboard.press('Home');
  await expect(items.first()).toBeFocused();

  // Enter runs the focused entry (Add Text, the fourth) and the menu goes.
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect(items.nth(3)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(menu).toHaveCount(0);
  await expect(toolButton(page, 'Add text')).toHaveAttribute('aria-pressed', 'true');

  await rightClick(page, 300, 300);
  await page.keyboard.press('Tab');
  await expect(menu).toHaveCount(0);
});

test('a menu asked for with the keyboard opens beside the focused element, and gives focus back to it', async ({
  page,
}) => {
  await openPdf(page);
  await page.keyboard.press('Control+f');
  const search = page.getByRole('search');
  await search.getByRole('textbox', { name: 'Find in document' }).fill('line');
  const link = page.locator('.pdfViewer[data-active-viewer] .page').first().getByRole('link').first();
  await link.focus();
  await expect(link).toBeFocused();
  await pageFrame(page);
  const field = await link.boundingBox();
  if (field === null) throw new Error('the link has no box');

  // What the Menu key sends: a context menu event with no pointer position.
  await link.evaluate((element) => {
    element.dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 0, clientY: 0 }),
    );
  });
  const menu = page.getByRole('menu');
  await expect(menu).toBeVisible();
  const shown = await menu.boundingBox();
  expect(shown?.x).toBeCloseTo(field.x, 0);
  expect(shown?.y).toBeCloseTo(field.y + field.height, 0);
  await expect(menu.getByRole('menuitem').first()).toBeFocused();

  // Escape belongs to the menu: it closes, the search stays, and the link has focus again.
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(search.getByRole('button', { name: 'Close find' })).toBeVisible();
  await expect(link).toBeFocused();
});

test('rotate, delete and the tool entries run the page action or arm the tool, and close the menu', async ({
  page,
}) => {
  await openPdf(page);
  const menu = page.getByRole('menu');

  await rightClick(page, 300, 300);
  await menu.getByRole('menuitem', { name: 'Freehand drawing' }).click();
  await expect(menu).toHaveCount(0);
  await expect(toolButton(page, 'Freehand')).toHaveAttribute('aria-pressed', 'true');

  await rightClick(page, 300, 300);
  await menu.getByRole('menuitem', { name: 'Add text' }).click();
  await expect(toolButton(page, 'Add text')).toHaveAttribute('aria-pressed', 'true');

  await rightClick(page, 300, 300);
  await menu.getByRole('menuitem', { name: 'Edit text' }).click();
  await expect(toolButton(page, 'Edit text')).toHaveAttribute('aria-pressed', 'true');

  await rightClick(page, 300, 300);
  await menu.getByRole('menuitem', { name: 'Fit width' }).click();
  await expect(page.getByRole('button', { name: /^Zoom level \(\d+%\)$/ })).toBeVisible();

  await rightClick(page, 300, 700);
  await menu.getByRole('menuitem', { name: 'Rotate right' }).click();
  await rightClick(page, 300, 700);
  await menu.getByRole('menuitem', { name: 'Rotate right' }).click();
  await rightClick(page, 300, 700);
  await menu.getByRole('menuitem', { name: 'Rotate left' }).click();
  await expect(menu).toHaveCount(0);

  const turned = await exportBytes(page, 'turned.pdf');
  // Two turns right and one left: a quarter turn clockwise on the page shown.
  expect(await readProducedEntry(turned, 0, 'Rotate')).toBe('90');
});

test('Delete Current Page removes the page on screen from the exported file', async ({ page }) => {
  await openPdf(page);
  await rightClick(page, 300, 300);
  await page.getByRole('menu').getByRole('menuitem', { name: 'Delete this page' }).click();
  const bytes = await exportBytes(page, 'deleted.pdf');
  expect(await readProducedEntry(bytes, null, 'Pages', 'Count')).toBe('1');
});

test('“this page” is the page under the pointer, whichever page the page list has selected', async ({
  page,
}) => {
  await openPdf(page, 'six.pdf', labelledPdf('Doc', 6));
  const number = page.getByRole('textbox', { name: 'Page number' });
  await pageOptions(page).nth(1).click();
  await expect(number).toHaveValue('2');
  await number.fill('5');
  await number.press('Enter');
  await expect(number).toHaveValue('5');

  const fifth = page.locator('.pdfViewer[data-active-viewer] .page[data-page-number="5"]');
  const menu = page.getByRole('menu');
  await expect(fifth.locator('canvas')).toBeVisible();
  await fifth.click({ button: 'right', position: { x: 200, y: 200 } });
  await menu.getByRole('menuitem', { name: 'Rotate right' }).click();
  await expect(notice(page, '1 page(s) rotated')).toBeVisible();
  const turned = await exportBytes(page, 'turned-five.pdf');
  expect(await readProducedEntry(turned, 4, 'Rotate')).toBe('90');
  expect(await readProducedEntry(turned, 1, 'Rotate')).toMatch(/^0?$/);

  await expect(fifth.locator('canvas')).toBeVisible();
  await fifth.click({ button: 'right', position: { x: 200, y: 200 } });
  await menu.getByRole('menuitem', { name: 'Delete this page' }).click();
  await expect(pageOptions(page)).toHaveCount(5);
  const texts = await readProducedPageTexts(await exportBytes(page, 'without-five.pdf'));
  expect(texts.map((text) => text.trim())).toEqual(['Doc 1', 'Doc 2', 'Doc 3', 'Doc 4', 'Doc 6']);
});

test('with words selected the menu marks, copies and redacts that selection', async ({ page, context }) => {
  const menu = page.getByRole('menu');
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await openPdf(page);
  const line: string = PAGE_ONE_LINES[2].text;
  const lineBox = async () => {
    const box = await page.locator('.textLayer span').filter({ hasText: line }).first().boundingBox();
    if (box === null) throw new Error('the fixture text layer produced no line to select');
    return box;
  };
  const word = async () => {
    const box = await lineBox();
    await drag(
      page,
      { x: box.x + 2, y: box.y + box.height / 2 },
      { x: box.x + box.width - 2, y: box.y + box.height / 2 },
    );
    await expect.poll(() => page.evaluate(() => window.getSelection()?.toString() ?? '')).toContain(line);
  };
  const rightClickLine = async () => {
    const box = await lineBox();
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: 'right' });
    await expect(menu).toBeVisible();
  };

  await word();
  await rightClickLine();
  await expect(menu.getByText('Text selection actions')).toBeVisible();
  await expect(menu.getByRole('menuitem')).toHaveText([
    'Highlight',
    'Underline',
    'Strikethrough',
    'Copy text',
    'Redact selection',
    'Add note',
    'Rotate right',
    'Rotate left',
    'Delete this page',
    'Add text',
    'Edit text',
    'Freehand drawing',
    'Fit width',
  ]);
  await menu.getByRole('menuitem', { name: 'Copy text' }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(line);

  // Redact Selection turns the words into a pending redaction area at once.
  await word();
  await rightClickLine();
  await menu.getByRole('menuitem', { name: 'Redact selection' }).click();
  const areas = page.locator('[data-mark-family="redaction"]');
  await expect(areas).toHaveCount(1);
  const frame = await pageFrame(page);
  const left = toClient(frame, 72, 640).x;
  const shown = await areas.first().boundingBox();
  expect(Math.abs((shown?.x ?? 0) - left)).toBeLessThan(4);
  expect(shown?.width).toBeGreaterThan(100 * frame.scale);
  expect(shown?.width).toBeLessThan(200 * frame.scale);
  await expect(toolButton(page, 'Redact')).toHaveAttribute('aria-pressed', 'true');
});

test('Highlight in the menu marks the selected line in the exported file', async ({ page }) => {
  const menu = page.getByRole('menu');
  await openPdf(page);
  const line: string = PAGE_ONE_LINES[3].text;
  await pageFrame(page);
  const box = await page.locator('.textLayer span').filter({ hasText: line }).first().boundingBox();
  if (box === null) throw new Error('the fixture text layer produced no line to select');
  await drag(
    page,
    { x: box.x + 2, y: box.y + box.height / 2 },
    { x: box.x + box.width - 2, y: box.y + box.height / 2 },
  );
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString() ?? '')).toContain(line);
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: 'right' });
  await expect(menu).toBeVisible();
  await menu.getByRole('menuitem', { name: 'Highlight' }).click();
  const highlights = ofSubtype(await readAnnotations(await exportBytes(page, 'selection.pdf')), 'Highlight');
  // The fixture's own saved highlight is on line one; the new one covers the fourth line.
  const mine = highlights.filter((annotation) => annotation.pageIndex === 0 && annotation.contents === '');
  expect(mine).toHaveLength(1);
  expectNear(mine[0]?.rect[0], 72, 3);
  expectNear(mine[0]?.rect[1], 576, 6);
});
