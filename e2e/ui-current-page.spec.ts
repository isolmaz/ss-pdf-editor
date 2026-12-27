/**
 * The page on screen belongs to the document in front: the page field, the page list and what acts on
 * "this page" agree with the pages the reader sees after a switch there and back, a shorter document,
 * the close of the document in front, documents opened together, and an undo or redo that changes how
 * many pages there are.
 */

import type { Page } from 'playwright/test';
import { closeDocument, documentButton, notice, settled } from './app-helpers';
import { expect, test } from './test';
import { labelledPdf, readProducedEntry, readProducedPageTexts } from './tool-fixture';
import { exportBytes, leftPanel, openPdf, openTask, pageOptions, pdfFile } from './ui-helpers';

test.use({ viewport: { width: 1440, height: 900 } });
test.describe.configure({ timeout: 180_000 });

const pageNumber = (page: Page) => page.getByRole('textbox', { name: 'Page number' });

/** The page that covers most of the viewer, 1-based. */
const pageOnScreen = (page: Page): Promise<number> =>
  page.evaluate(() => {
    const viewer = document.querySelector('.pdfViewer[data-active-viewer]');
    const bounds = viewer?.parentElement?.getBoundingClientRect();
    if (!viewer || !bounds) return 0;
    let best = { number: 0, height: 0 };
    for (const entry of viewer.querySelectorAll<HTMLElement>('.page')) {
      const box = entry.getBoundingClientRect();
      const height = Math.min(box.bottom, bounds.bottom) - Math.max(box.top, bounds.top);
      if (height > best.height) best = { number: Number(entry.dataset.pageNumber), height };
    }
    return best.number;
  });

/** The pages on screen, the field and the page list all say page `number`. */
async function expectOnPage(page: Page, number: number): Promise<void> {
  await expect.poll(() => pageOnScreen(page)).toBe(number);
  await expect(pageNumber(page)).toHaveValue(String(number));
  await expect(pageOptions(page).nth(number - 1)).toHaveAttribute('aria-current', 'page');
}

async function goTo(page: Page, number: number): Promise<void> {
  await pageNumber(page).fill(String(number));
  await pageNumber(page).press('Enter');
  await expectOnPage(page, number);
}

async function switchTo(page: Page, from: string, to: string): Promise<void> {
  await documentButton(page, from).click();
  await page.getByRole('menuitemradio', { name: to, exact: true }).click();
  await expect(documentButton(page, to)).toBeVisible();
}

const texts = async (page: Page, name: string) =>
  (await readProducedPageTexts(await exportBytes(page, name))).map((text) => text.trim());

/** `a.pdf` with six pages behind `b.pdf` with `pages` pages, which is in front. */
async function openTwo(page: Page, pages: number): Promise<void> {
  await openPdf(page, 'a.pdf', labelledPdf('A', 6));
  await openPdf(page, 'b.pdf', labelledPdf('B', pages), { navigate: false });
  await expect(documentButton(page, 'b.pdf')).toBeVisible();
  await expect(pageOptions(page)).toHaveCount(pages);
}

test('after a switch Rotate and Delete act on the page on screen, there and back', async ({ page }) => {
  await openTwo(page, 5);
  await switchTo(page, 'b.pdf', 'a.pdf');
  await goTo(page, 4);

  await switchTo(page, 'a.pdf', 'b.pdf');
  await expect(pageOptions(page)).toHaveCount(5);
  await expectOnPage(page, 1);
  await leftPanel(page).getByRole('button', { name: 'Rotate right' }).click();
  await expect(notice(page, '1 page(s) rotated')).toBeVisible();
  const turned = await exportBytes(page, 'turned.pdf');
  expect(await readProducedEntry(turned, 0, 'Rotate')).toBe('90');
  expect(await readProducedEntry(turned, 3, 'Rotate')).toMatch(/^0?$/);
  await leftPanel(page).getByRole('button', { name: 'Delete pages' }).click();
  await expect(pageOptions(page)).toHaveCount(4);
  expect(await texts(page, 'deleted.pdf')).toEqual(['B 2', 'B 3', 'B 4', 'B 5']);

  await goTo(page, 3);
  await switchTo(page, 'b.pdf', 'a.pdf');
  await expect(pageOptions(page)).toHaveCount(6);
  await expectOnPage(page, 1);
});

test('a shorter document never shows a page number it does not have', async ({ page }) => {
  await openTwo(page, 2);
  await switchTo(page, 'b.pdf', 'a.pdf');
  await goTo(page, 5);
  await switchTo(page, 'a.pdf', 'b.pdf');
  await expect(pageOptions(page)).toHaveCount(2);
  await expectOnPage(page, 1);
  await leftPanel(page).getByRole('button', { name: 'Rotate right' }).click();
  await expect(notice(page, '1 page(s) rotated')).toBeVisible();
});

test('closing the document in front leaves neither its page nor its selection to the next one', async ({
  page,
}) => {
  await openTwo(page, 6);
  await pageOptions(page).nth(3).click();
  await expectOnPage(page, 4);
  await closeDocument(page, 'b.pdf');
  await expect(documentButton(page, 'a.pdf')).toBeVisible();
  await expectOnPage(page, 1);
  await expect(pageOptions(page).and(page.locator('[aria-selected="true"]'))).toHaveCount(0);
  await leftPanel(page).getByRole('button', { name: 'Delete pages' }).click();
  await expect(pageOptions(page)).toHaveCount(5);
  expect(await texts(page, 'closed.pdf')).toEqual(['A 2', 'A 3', 'A 4', 'A 5', 'A 6']);
});

test('documents opened together each start at their first page', async ({ page }) => {
  await openPdf(page, 'a.pdf', labelledPdf('A', 6));
  await goTo(page, 5);
  await page
    .locator('input[type="file"][accept*="application/pdf"]')
    .first()
    .setInputFiles([pdfFile('b.pdf', labelledPdf('B', 3)), pdfFile('c.pdf', labelledPdf('C', 4))]);
  await expect(documentButton(page, 'c.pdf')).toBeVisible({ timeout: 30_000 });
  await settled(page);
  await expectOnPage(page, 1);
  await goTo(page, 4);
  await switchTo(page, 'c.pdf', 'b.pdf');
  await expect(pageOptions(page)).toHaveCount(3);
  await expectOnPage(page, 1);
});

test('undo and redo that change the page count keep the page inside the document', async ({ page }) => {
  await openPdf(page, 'a.pdf', labelledPdf('A', 4));
  await goTo(page, 4);
  await leftPanel(page).getByRole('button', { name: 'Delete pages' }).click();
  await expect(pageOptions(page)).toHaveCount(3);
  await expectOnPage(page, 3);
  await page.keyboard.press('Control+z');
  await expect(pageOptions(page)).toHaveCount(4);
  await expectOnPage(page, 3);
  await goTo(page, 4);
  await page.keyboard.press('Escape');
  await pageOptions(page).nth(3).focus();
  await page.keyboard.press('Control+y');
  await expect(pageOptions(page)).toHaveCount(3);
  await expectOnPage(page, 3);
});

for (const place of ['page list', 'organiser'] as const) {
  test(`after a switch the ${place} never shows a picture of the other document`, async ({ page }) => {
    await openTwo(page, 6);
    await switchTo(page, 'b.pdf', 'a.pdf');
    if (place === 'organiser') await openTask(page, 'Pages');
    const pictures = page.locator('[data-thumbnail-page] canvas');
    await expect(pictures.nth(2)).toBeVisible();
    // Every frame from the moment `b.pdf` is in front: is a picture drawn for `a.pdf` still there?
    await page.evaluate(() => {
      const drawn = '[data-thumbnail-page] canvas';
      const old = new Set(document.querySelectorAll(drawn));
      const seen = { frames: 0, stale: 0 };
      Object.assign(window, { seen });
      const look = () => {
        if (document.querySelector('header button[aria-haspopup="menu"]')?.textContent?.includes('b.pdf')) {
          seen.frames += 1;
          if ([...document.querySelectorAll(drawn)].some((canvas) => old.has(canvas))) seen.stale += 1;
        }
        requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    });
    await switchTo(page, 'a.pdf', 'b.pdf');
    await expect(pictures.nth(2)).toBeVisible();
    await settled(page);
    const seen = await page.evaluate(
      () => (window as unknown as { seen: { frames: number; stale: number } }).seen,
    );
    expect(seen.frames).toBeGreaterThan(0);
    expect(seen.stale).toBe(0);
  });
}
