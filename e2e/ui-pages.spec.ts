/**
 * The page list of the left panel and the Pages task: selection by click, Ctrl/Shift click, keyboard
 * and the list's own space; the tools that act on the selection (rotate, duplicate, delete, extract,
 * move one place, move to a position); drag and drop; page labels; and the marks a thumbnail shows.
 * Every action is checked on the file it produces, read back page by page.
 */

import type { Locator, Page } from 'playwright/test';
import { notice } from './app-helpers';
import { expect, test } from './test';
import { labelledPdf, readProducedEntry, readProducedPageTexts } from './tool-fixture';
import { withPageLabels } from './ui-document-helpers';
import {
  chooseTool,
  clickPage,
  exportBytes,
  leftPanel,
  openLeftView,
  openPdf,
  openTask,
  pageOptions,
  rightPanel,
  toolButton,
} from './ui-helpers';
import { viewingOnlyFixture } from './ui-tags-helpers';
import { paragraph, field as paragraphField } from './ui-textedit-helpers';

test.use({ viewport: { width: 1440, height: 900 } });
test.describe.configure({ timeout: 180_000 });

const list = (page: Page): Locator => page.getByRole('listbox', { name: 'Pages' });
/** How many pages are selected, as the list says it. */
const selectionCount = (page: Page, count: number): Locator => page.getByText(`${count} page(s) selected`);
const pageNumber = (page: Page): Locator => page.getByRole('textbox', { name: 'Page number' });

/** The text of every page of the exported file, trimmed: the order the user would read. */
async function order(page: Page, name: string): Promise<readonly string[]> {
  return (await readProducedPageTexts(await exportBytes(page, name))).map((text) => text.trim());
}

/** The pages the list shows as selected, by number. */
async function selectedPages(page: Page): Promise<readonly number[]> {
  const flags = await pageOptions(page).evaluateAll((items) =>
    items.map((item) => item.getAttribute('aria-selected') === 'true'),
  );
  return flags.flatMap((flag, index) => (flag ? [index + 1] : []));
}

test('clicks select: a click one page, Ctrl toggles, Shift takes a range, the list’s own space clears', async ({
  page,
}) => {
  await openPdf(page, 'six.pdf', labelledPdf('Doc', 6));
  await expect(pageOptions(page)).toHaveCount(6);
  await expect(selectionCount(page, 0)).toBeAttached();

  await pageOptions(page).nth(1).click();
  expect(await selectedPages(page)).toEqual([2]);
  await expect(pageNumber(page)).toHaveValue('2');
  await expect(selectionCount(page, 1)).toBeAttached();

  await pageOptions(page)
    .nth(4)
    .click({ modifiers: ['Control'] });
  expect(await selectedPages(page)).toEqual([2, 5]);
  await expect(selectionCount(page, 2)).toBeAttached();
  // Ctrl on a selected page takes it out; the page the viewer shows does not change.
  await pageOptions(page)
    .nth(1)
    .click({ modifiers: ['Control'] });
  expect(await selectedPages(page)).toEqual([5]);
  await expect(pageNumber(page)).toHaveValue('2');

  // Shift takes everything between the last page clicked and this one.
  await pageOptions(page)
    .nth(2)
    .click({ modifiers: ['Shift'] });
  // The anchor is the page Ctrl last toggled (2): the range runs from there.
  expect(await selectedPages(page)).toEqual([2, 3]);
  // Shift with no anchor is a plain click.
  await list(page).click({ position: { x: 3, y: 3 } });
  expect(await selectedPages(page)).toEqual([]);
  await expect(selectionCount(page, 0)).toBeAttached();
  await pageOptions(page)
    .nth(5)
    .click({ modifiers: ['Shift'] });
  expect(await selectedPages(page)).toEqual([6]);
});

test('the keyboard walks the list, selects with Space, goes to a page with Enter, and Ctrl+A and Escape take all and none', async ({
  page,
}) => {
  await openPdf(page, 'six.pdf', labelledPdf('Doc', 6));
  await expect(pageOptions(page)).toHaveCount(6);
  await pageOptions(page).first().focus();
  // One tab stop: the page in focus, the others are reached with the arrows.
  await expect(pageOptions(page).first()).toHaveAttribute('tabindex', '0');
  await expect(pageOptions(page).nth(1)).toHaveAttribute('tabindex', '-1');

  await page.keyboard.press('ArrowDown');
  await expect(pageOptions(page).nth(1)).toBeFocused();
  await expect(pageOptions(page).nth(1)).toHaveAttribute('tabindex', '0');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowUp');
  await expect(pageOptions(page).nth(1)).toBeFocused();
  await page.keyboard.press('End');
  await expect(pageOptions(page).nth(5)).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(pageOptions(page).nth(5)).toBeFocused();
  await page.keyboard.press('Home');
  await expect(pageOptions(page).nth(0)).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(pageOptions(page).nth(0)).toBeFocused();

  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Space');
  expect(await selectedPages(page)).toEqual([2]);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Space');
  expect(await selectedPages(page)).toEqual([2, 3]);
  await page.keyboard.press('Space');
  expect(await selectedPages(page)).toEqual([2]);

  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(pageNumber(page)).toHaveValue('4');

  await page.keyboard.press('Control+a');
  expect(await selectedPages(page)).toEqual([1, 2, 3, 4, 5, 6]);
  await page.keyboard.press('Escape');
  expect(await selectedPages(page)).toEqual([]);
  // Any other key is left alone.
  await page.keyboard.press('x');
  expect(await selectedPages(page)).toEqual([]);
});

test('Alt or Ctrl and an arrow move the selection one place, and stop at the ends', async ({ page }) => {
  await openPdf(page, 'four.pdf', labelledPdf('Doc', 4));
  await pageOptions(page).nth(1).click();

  await page.keyboard.press('Alt+ArrowDown');
  await expect(notice(page, '1 page(s) moved')).toBeVisible();
  // The highlight follows the page it was on.
  await expect.poll(() => selectedPages(page)).toEqual([3]);
  expect(await order(page, 'down.pdf')).toEqual(['Doc 1', 'Doc 3', 'Doc 2', 'Doc 4']);

  // The keys belong to the list, and the download took the focus.
  await pageOptions(page).nth(2).focus();
  await page.keyboard.press('Alt+ArrowDown');
  await expect.poll(() => selectedPages(page)).toEqual([4]);
  // At the end the keys do nothing: no step, no change of selection.
  await page.keyboard.press('Control+ArrowDown');
  expect(await selectedPages(page)).toEqual([4]);

  for (const place of [3, 2, 1]) {
    // A key that lands while the move before it is still being applied does nothing.
    await expect(leftPanel(page).getByRole('button', { name: 'Rotate right' })).toBeEnabled();
    await page.keyboard.press('Control+ArrowUp');
    await expect.poll(() => selectedPages(page)).toEqual([place]);
  }
  await page.keyboard.press('Alt+ArrowUp');
  expect(await selectedPages(page)).toEqual([1]);
  expect(await order(page, 'up.pdf')).toEqual(['Doc 2', 'Doc 1', 'Doc 3', 'Doc 4']);
});

test('Move to puts the selection at a position, clamped to the pages that remain', async ({ page }) => {
  await openPdf(page, 'five.pdf', labelledPdf('Doc', 5));
  await pageOptions(page).nth(0).click();
  await pageOptions(page)
    .nth(1)
    .click({ modifiers: ['Control'] });
  await openTask(page, 'Pages');
  const field = page.getByRole('spinbutton', { name: 'Move to position' });
  const go = page.getByRole('button', { name: 'Move', exact: true });
  await expect(go).toBeDisabled();
  await field.fill('3');
  await go.click();
  await expect(notice(page, '2 page(s) moved')).toBeVisible();
  await expect(field).toHaveValue('');
  await expect.poll(() => selectedPages(page)).toEqual([3, 4]);
  expect(await order(page, 'moved.pdf')).toEqual(['Doc 3', 'Doc 4', 'Doc 1', 'Doc 2', 'Doc 5']);

  // The field holds the position inside the pages that remain: a value outside it is refused
  // by the browser and nothing moves.
  await field.fill('99');
  await go.click();
  await expect(field).toHaveValue('99');
  await expect
    .poll(() => field.evaluate((input: HTMLInputElement) => input.validity.rangeOverflow))
    .toBe(true);
  expect(await selectedPages(page)).toEqual([3, 4]);
  await field.fill('4');
  await expect.poll(() => field.evaluate((input: HTMLInputElement) => input.validity.valid)).toBe(true);
  await field.press('Enter');
  await expect.poll(() => selectedPages(page)).toEqual([4, 5]);
  expect(await order(page, 'end.pdf')).toEqual(['Doc 3', 'Doc 4', 'Doc 5', 'Doc 1', 'Doc 2']);
  await field.fill('1');
  await go.click();
  await expect.poll(() => selectedPages(page)).toEqual([1, 2]);
  expect(await order(page, 'front.pdf')).toEqual(['Doc 1', 'Doc 2', 'Doc 3', 'Doc 4', 'Doc 5']);
});

test('the tools of the Pages task rotate, duplicate and delete the selection', async ({ page }) => {
  await openPdf(page, 'four.pdf', labelledPdf('Doc', 4));
  await pageOptions(page).nth(1).click();
  await pageOptions(page)
    .nth(2)
    .click({ modifiers: ['Control'] });

  await chooseTool(page, 'Pages', 'Rotate right');
  await expect(notice(page, '2 page(s) rotated')).toBeVisible();
  const bytes = await exportBytes(page, 'rot-right.pdf');
  expect(await readProducedEntry(bytes, 1, 'Rotate')).toBe('90');
  expect(await readProducedEntry(bytes, 2, 'Rotate')).toBe('90');
  expect(await readProducedEntry(bytes, 0, 'Rotate')).toMatch(/^0?$/);
  expect(await readProducedEntry(bytes, 3, 'Rotate')).toMatch(/^0?$/);
  await chooseTool(page, 'Pages', 'Rotate left');
  await expect
    .poll(async () => readProducedEntry(await exportBytes(page, 'rot-left.pdf'), 1, 'Rotate'))
    .toMatch(/^0?$/);

  await chooseTool(page, 'Pages', 'Duplicate');
  await expect(pageOptions(page)).toHaveCount(6);
  expect(await order(page, 'dup.pdf')).toEqual(['Doc 1', 'Doc 2', 'Doc 2', 'Doc 3', 'Doc 3', 'Doc 4']);

  await pageOptions(page).nth(0).click();
  await pageOptions(page)
    .nth(0)
    .click({ modifiers: ['Shift'] });
  await chooseTool(page, 'Pages', 'Delete');
  await expect(pageOptions(page)).toHaveCount(5);

  // The last pages of a document are not offered for deletion.
  await pageOptions(page).nth(0).click();
  await pageOptions(page)
    .nth(4)
    .click({ modifiers: ['Shift'] });
  await expect(toolButton(page, 'Delete')).toBeDisabled();
});

test('a page dragged while a paragraph is open moves with the typed text kept, and stays the selected one', async ({
  page,
}) => {
  await openPdf(page, 'four.pdf', labelledPdf('Doc', 4));
  await chooseTool(page, 'Edit', 'Edit text');
  await paragraph(page, 'Doc 1').click();
  await paragraphField(page).fill('Typed');

  const target = pageOptions(page).nth(3);
  const box = await target.boundingBox();
  if (box === null) throw new Error('no thumbnail box');
  await pageOptions(page)
    .nth(1)
    .dragTo(target, { targetPosition: { x: box.width / 2, y: box.height - 4 } });
  await expect(notice(page, '1 page(s) moved')).toBeVisible();
  await expect.poll(() => selectedPages(page)).toEqual([4]);
  expect(await order(page, 'typed.pdf')).toEqual(['Typed', 'Doc 3', 'Doc 4', 'Doc 2']);
});

test('Escape in the page list puts the tool away first and clears the selection after it', async ({
  page,
}) => {
  await openPdf(page, 'three.pdf', labelledPdf('Doc', 3));
  await chooseTool(page, 'Edit', 'Add text');
  await pageOptions(page).nth(1).click();
  await expect(toolButton(page, 'Add text')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await expect(toolButton(page, 'Select')).toHaveAttribute('aria-pressed', 'true');
  expect(await selectedPages(page)).toEqual([2]);
  await page.keyboard.press('Escape');
  expect(await selectedPages(page)).toEqual([]);
});

test('Extract in the Pages task opens the extract form', async ({ page }) => {
  await openPdf(page, 'two.pdf', labelledPdf('Doc', 2));
  await pageOptions(page).nth(1).click();
  await chooseTool(page, 'Pages', 'Extract');
  await expect(page.getByRole('region', { name: 'Extract', exact: true })).toBeVisible({ timeout: 30_000 });
});

test('dragging a page to a gap moves it; a drag that never lands changes nothing', async ({ page }) => {
  await openPdf(page, 'three.pdf', labelledPdf('Doc', 3));
  await pageOptions(page).nth(2).dragTo(pageOptions(page).nth(0));
  await expect(notice(page, '1 page(s) moved')).toBeVisible();
  expect(await order(page, 'drag.pdf')).toEqual(['Doc 3', 'Doc 1', 'Doc 2']);

  // The lower half of a row means "after it".
  const last = pageOptions(page).nth(2);
  const box = await last.boundingBox();
  if (box === null) throw new Error('no thumbnail box');
  await pageOptions(page)
    .nth(0)
    .dragTo(last, { targetPosition: { x: box.width / 2, y: box.height - 4 } });
  await expect.poll(() => order(page, 'tail.pdf')).toEqual(['Doc 1', 'Doc 2', 'Doc 3']);

  // Dropped on the list's own padding: after the last page.
  await pageOptions(page)
    .nth(0)
    .dragTo(list(page), { targetPosition: { x: 2, y: 2 } });
  await expect.poll(() => order(page, 'padding.pdf')).toEqual(['Doc 2', 'Doc 3', 'Doc 1']);

  // A drag that ends outside the list: the document stays as it was.
  await pageOptions(page).nth(1).dragTo(pageNumber(page));
  expect(await order(page, 'same.pdf')).toEqual(['Doc 2', 'Doc 3', 'Doc 1']);
});

test('the buttons over the list act on the selected page, and deleting the last page is not offered', async ({
  page,
}) => {
  await openPdf(page, 'two.pdf', labelledPdf('Doc', 2));
  await pageOptions(page).nth(1).click();
  await leftPanel(page).getByRole('button', { name: 'Rotate right' }).click();
  await expect(notice(page, '1 page(s) rotated')).toBeVisible();
  await expect(pageOptions(page).nth(1)).toHaveAttribute('aria-selected', 'true');
  expect(await readProducedEntry(await exportBytes(page, 'right.pdf'), 1, 'Rotate')).toBe('90');
  expect(await readProducedEntry(await exportBytes(page, 'right0.pdf'), 0, 'Rotate')).toMatch(/^0?$/);

  await leftPanel(page).getByRole('button', { name: 'Delete pages' }).click();
  await expect(pageOptions(page)).toHaveCount(1);
  await expect(leftPanel(page).getByRole('button', { name: 'Delete pages' })).toBeDisabled();
});

test('a page the file labels is captioned by its label, with its number beside it when they differ', async ({
  page,
}) => {
  await openPdf(
    page,
    'labelled.pdf',
    await withPageLabels(labelledPdf('Doc', 4), [
      { from: 0, style: 'r' },
      { from: 2, style: 'D', prefix: 'App-' },
    ]),
  );
  await expect(pageOptions(page)).toHaveCount(4);
  await expect(pageOptions(page).nth(0)).toContainText('i (1)');
  await expect(pageOptions(page).nth(1)).toContainText('ii (2)');
  await expect(pageOptions(page).nth(2)).toContainText('App-1 (3)');
  await expect(pageOptions(page).nth(3)).toContainText('App-2 (4)');

  // A label equal to the number, or none, shows the number alone.
  await openPdf(page, 'plain.pdf', labelledPdf('Doc', 2), { navigate: false });
  await expect(pageOptions(page).nth(0)).toHaveText('1');
  await expect(pageOptions(page).nth(1)).toHaveText('2');
});

test('a mark the file does not hold yet is drawn on its page’s thumbnail', async ({ page }) => {
  await openPdf(page, 'two.pdf', labelledPdf('Doc', 2));
  await expect(pageOptions(page).nth(0).locator('canvas')).toBeAttached();
  await expect(page.locator('[data-thumbnail-marks]')).toHaveCount(0);
  await chooseTool(page, 'Annotate', 'Add note');
  await expect(rightPanel(page, 'Note')).toBeVisible();
  await clickPage(page, 300, 400);
  await expect(pageOptions(page).nth(0).locator('[data-thumbnail-marks]')).toBeAttached();
  await expect(pageOptions(page).nth(1).locator('[data-thumbnail-marks]')).toHaveCount(0);
});

test.describe('a document that is only viewed', () => {
  test.use({
    userAgent:
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36',
  });

  test('still selects, but offers no action and no drag', async ({ page }) => {
    await openPdf(page, 'long.pdf', await viewingOnlyFixture());
    await openLeftView(page, 'Pages');
    await pageOptions(page).first().click();
    await expect(pageOptions(page).first()).toHaveAttribute('aria-selected', 'true');
    for (const name of ['Rotate right', 'Delete pages']) {
      await expect(leftPanel(page).getByRole('button', { name })).toBeDisabled();
    }
    await expect(pageOptions(page).first()).toHaveAttribute('draggable', 'false');
    // A drag that is refused starts nothing.
    await pageOptions(page).first().dragTo(pageOptions(page).nth(2));
    await expect(notice(page, 'moved')).toHaveCount(0);

    await openTask(page, 'Pages');
    for (const name of ['Rotate left', 'Rotate right', 'Duplicate', 'Delete', 'Extract']) {
      await expect(toolButton(page, name)).toBeDisabled();
    }
    await expect(page.getByRole('spinbutton', { name: 'Move to position' })).toBeDisabled();
  });
});
