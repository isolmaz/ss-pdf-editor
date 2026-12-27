/**
 * The result list of the left panel, opened from the document search: every match of a query as a list of the pages it sits on,
 * the count and the "searching" state, the result a click jumps to (and the page it marks as
 * current), and the queries the panel remembers.
 */

import type { Locator, Page } from 'playwright/test';
import { expect, test } from './test';
import { leftPanel, leftPanelTitle, openPdf } from './ui-helpers';

test.use({ viewport: { width: 1440, height: 900 } });
test.describe.configure({ timeout: 180_000 });

const box = (page: Page): Locator => leftPanel(page).getByRole('textbox', { name: 'Find in document' });
const results = (page: Page): Locator => page.getByRole('list', { name: 'Results' }).getByRole('listitem');
const pageBox = (page: Page): Locator => page.getByRole('textbox', { name: 'Page number' });

/** Search for `word` in the top bar and open the list of its matches in the left panel. */
async function openResults(page: Page, word: string): Promise<void> {
  const search = page.getByRole('search');
  await search.getByRole('textbox', { name: 'Find in document' }).fill(word);
  await search.getByRole('button', { name: /^\d+ \/ \d+$/ }).click();
  await page.getByRole('menuitem', { name: 'List all', exact: true }).click();
  await expect(leftPanelTitle(page)).toHaveText('Results');
}

test('typing lists every match with its page and the count, and a query without a hit says so', async ({
  page,
}) => {
  await openPdf(page);
  await openResults(page, 'line');
  await expect(box(page)).toHaveValue('line');
  await expect(page.getByText('5 matches', { exact: true })).toBeVisible();
  await expect(results(page)).toHaveCount(5);
  // Each result shows its page and the matched word, set apart from the text around it.
  await expect(results(page).nth(0)).toContainText('1Fixture line one reads clearly');
  await expect(results(page).nth(0).locator('strong')).toHaveText('line');
  await expect(results(page).nth(4)).toContainText('2Second page anchor line');
  await expect(results(page).nth(4).getByRole('button')).toHaveAttribute('title', 'Go to page 2');

  await box(page).fill('zzzqx');
  await expect(page.getByText('0 matches', { exact: true })).toBeVisible();
  await expect(page.getByText('No matches.')).toBeVisible();
  await expect(results(page)).toHaveCount(0);

  // Clearing the box clears the count: nothing is claimed for text that is no longer there.
  await box(page).fill('');
  await expect(page.getByText(/\d+ matches/)).toHaveCount(0);
  await expect(page.getByText('Type the word you are looking for.')).toBeVisible();
});

test('a changed query shows no match of the last one while its own search has not run', async ({ page }) => {
  await openPdf(page);
  await openResults(page, 'line');
  await expect(results(page)).toHaveCount(5);
  // Read in the frame after the keystroke, before the typing pause is over.
  const left = await box(page).evaluate(async (input: HTMLInputElement) => {
    input.focus();
    input.select();
    document.execCommand('insertText', false, 'anchor');
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return document.querySelectorAll('ul[aria-label="Results"] li').length;
  });
  expect(left).toBe(0);
  await expect(results(page)).toHaveCount(1);
  await expect(results(page).locator('strong')).toHaveText('anchor');
});

test('Enter searches at once; a result takes the viewer to its page and marks the page it sits on', async ({
  page,
}) => {
  await openPdf(page);
  await openResults(page, 'line');
  await box(page).fill('anchor');
  await box(page).press('Enter');
  await expect(results(page)).toHaveCount(1);
  await expect(page.getByText('1 matches', { exact: true })).toBeVisible();
  await expect(pageBox(page)).toHaveValue('1');
  await expect(results(page).getByRole('button')).not.toHaveAttribute('aria-current', 'page');

  await results(page).getByRole('button').click();
  await expect(pageBox(page)).toHaveValue('2');
  await expect(results(page).getByRole('button')).toHaveAttribute('aria-current', 'page');
  // The viewer's own find layer marks the query on the page the click went to.
  const marked = page.locator('.pdfViewer[data-active-viewer] .textLayer .highlight').first();
  await expect(marked).toBeVisible();
  await expect(marked).toHaveText('anchor');
});

test('a query searched before is answered again, and a query typed over another replaces its answer', async ({
  page,
}) => {
  await openPdf(page);
  await openResults(page, 'line');
  await expect(results(page)).toHaveCount(5);
  await box(page).fill('second');
  await expect(results(page)).toHaveCount(2);
  await box(page).fill('line');
  await expect(page.getByText('5 matches', { exact: true })).toBeVisible();
  await expect(results(page)).toHaveCount(5);

  // More queries than the panel remembers: the oldest is read again, with the same answer.
  for (const query of ['third', 'fourth', 'fixture', 'untouched']) {
    await box(page).fill(query);
    await expect(results(page)).toHaveCount(1);
  }
  await box(page).fill('line');
  await expect(results(page)).toHaveCount(5);
});

test('a query typed and replaced before the scan ends leaves only the last answer', async ({ page }) => {
  await openPdf(page);
  await openResults(page, 'fixture');
  await box(page).fill('line');
  await box(page).press('Enter');
  await box(page).fill('anchor');
  await box(page).press('Enter');
  await expect(page.getByText('1 matches', { exact: true })).toBeVisible();
  await expect(results(page)).toHaveCount(1);
  await expect(results(page)).toContainText('Second page anchor line');
});
