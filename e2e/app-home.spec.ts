import type { Page } from 'playwright/test';
import {
  CANVAS,
  installPickers,
  notice,
  openApp,
  readDraftManifests,
  rotateCurrentPage,
  runTool,
  settled,
  stageFile,
} from './app-helpers';
import { expect, test } from './test';
import { labelledPdf } from './tool-fixture';

/**
 * The home screen (`HomeScreen`) and what it starts: the recent list with its
 * star, search, sort, remove and clear controls; reopening an entry from its stored file
 * handle, from the browser's own copy, or through the picker; and picking a tool first.
 */

test.use({ viewport: { width: 1440, height: 900 } });

const rows = (page: Page) => page.getByRole('table').getByRole('row');
const names = async (page: Page) =>
  (await page.getByRole('table').locator('tbody tr td:nth-child(2) span.truncate').allTextContents()).map(
    (text) => text.trim(),
  );

async function openThree(page: Page): Promise<void> {
  await openApp(page, 'alpha.pdf', labelledPdf('Alpha', 1), { advanced: false });
  await openApp(page, 'bravo.pdf', labelledPdf('Bravo', 3), { advanced: false, navigate: false });
  await openApp(page, 'charlie.pdf', labelledPdf('Charlie', 2), { advanced: false, navigate: false });
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  await expect(page.getByRole('tab', { name: 'Recent' })).toHaveAttribute('aria-selected', 'true');
}

test('the recent list: open badges, star, starred tab, search, sort, remove and clear', async ({ page }) => {
  await openThree(page);
  await expect(rows(page)).toHaveCount(4);
  expect(await names(page)).toEqual(['charlie.pdf', 'bravo.pdf', 'alpha.pdf']);
  // All three are open in tabs.
  await expect(page.getByRole('table').getByText('Open', { exact: true })).toHaveCount(3);

  await page.getByRole('button', { name: 'Star', exact: true }).nth(1).click();
  await expect(page.getByRole('button', { name: 'Unstar', exact: true })).toHaveCount(1);
  await page.getByRole('tab', { name: 'Starred' }).click();
  expect(await names(page)).toEqual(['bravo.pdf']);
  await page.getByRole('tab', { name: 'Recent' }).click();

  await page.getByRole('searchbox', { name: 'Search recent documents…' }).fill('ALPH');
  expect(await names(page)).toEqual(['alpha.pdf']);
  await page.getByRole('searchbox', { name: 'Search recent documents…' }).fill('nothing like it');
  await expect(page.getByText('No document matches your search.')).toBeVisible();
  await page.getByRole('searchbox', { name: 'Search recent documents…' }).fill('');

  const sort = page.getByRole('combobox', { name: 'Sort' });
  await sort.selectOption('name');
  expect(await names(page)).toEqual(['alpha.pdf', 'bravo.pdf', 'charlie.pdf']);
  await sort.selectOption('size');
  expect(await names(page)).toEqual(['bravo.pdf', 'charlie.pdf', 'alpha.pdf']);
  await sort.selectOption('date');
  expect(await names(page)).toEqual(['charlie.pdf', 'bravo.pdf', 'alpha.pdf']);

  await page.getByRole('button', { name: 'Remove from list: alpha.pdf' }).click();
  expect(await names(page)).toEqual(['charlie.pdf', 'bravo.pdf']);

  // Clearing asks first; "Cancel" keeps the list.
  await page.getByRole('button', { name: 'Clear list' }).click();
  await expect(page.getByRole('alert')).toContainText('Your files are not deleted.');
  await page.getByRole('alert').getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(await names(page)).toHaveLength(2);
  await page.getByRole('button', { name: 'Clear list' }).click();
  await page.getByRole('alert').getByRole('button', { name: 'Clear', exact: true }).click();
  await expect(page.getByText('No recent documents.')).toBeVisible();

  // Starred with nothing starred says so.
  await page.getByRole('tab', { name: 'Starred' }).click();
  await expect(page.getByText('No starred documents yet.')).toBeVisible();
});

test('an entry that is open in a tab is brought forward, with "Back to document" on the way home', async ({
  page,
}) => {
  await openThree(page);
  await expect(page.getByRole('button', { name: 'Back to document (charlie.pdf)' })).toBeVisible();
  await page.getByRole('button', { name: 'Open alpha.pdf' }).click();
  await expect(page.locator(CANVAS).first()).toBeVisible();
  await expect(page.getByRole('button', { name: /^alpha\.pdf/ }).first()).toBeVisible();
  // The one-page document: the page counter says so.
  await expect(page.getByRole('textbox', { name: 'Page number' })).toBeVisible();
  await expect(page.getByText('/ 1', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Home', exact: true }).click();
  await page.getByRole('button', { name: 'Back to document (alpha.pdf)' }).click();
  await expect(page.locator(CANVAS).first()).toBeVisible();
});

test('an entry with no stored file handle reopens from the browser copy, or asks for the file', async ({
  page,
}) => {
  await installPickers(page);
  await openApp(page, 'drafted.pdf', labelledPdf('Drafted', 2), { advanced: false });
  await rotateCurrentPage(page);
  // The automatic save of the draft runs after a short pause; wait for the manifest that
  // records the rotation (a manifest of the untouched document exists before that).
  await expect
    .poll(async () => (await readDraftManifests(page)).some((text) => text.includes('"dirty":true')))
    .toBe(true);
  await page.reload();
  await expect(notice(page, 'draft(s) restored')).toBeVisible({ timeout: 30_000 });
  // The restored document is in front; the recent list is one click away.
  await expect(page.locator(CANVAS).first()).toBeVisible();
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Open drafted.pdf' })).toBeVisible();
  await expect(page.getByRole('table').getByText('Open', { exact: true })).toBeVisible();

  // A document closed for good leaves no copy: the entry then asks for the file.
  await page.getByRole('button', { name: 'Back to document (drafted.pdf)' }).click();
  await page
    .getByRole('button', { name: /^drafted\.pdf/ })
    .first()
    .click();
  await page.getByRole('button', { name: 'Close tab' }).click();
  await page.getByRole('button', { name: 'Close without saving' }).click();
  await expect(page.getByRole('button', { name: 'Open drafted.pdf' })).toBeVisible();
  await stageFile(page, 'open', 'drafted.pdf', labelledPdf('Drafted', 4));
  await page.getByRole('button', { name: 'Open drafted.pdf' }).click();
  await settled(page);
  await expect(page.getByText('/ 4', { exact: true })).toBeVisible();
});

test('a tool picked in the library with no document asks for the file first, then opens on it', async ({
  page,
}) => {
  await installPickers(page);
  await page.goto('/editor/');
  await expect(page.getByRole('button', { name: 'All tools' })).toBeVisible();
  // A dismissed picker opens nothing and drops the tool.
  await runTool(page, 'watermark');
  await expect(page.getByRole('combobox')).toHaveCount(0);
  await expect(page.locator(CANVAS)).toHaveCount(0);

  // The picker opens first; the chosen file arrives and the tool then opens on it.
  await stageFile(page, 'open', 'tool.pdf', labelledPdf('Tool', 2));
  await runTool(page, 'watermark');
  await settled(page);
  await expect(page.getByRole('region', { name: /watermark/i })).toBeVisible({ timeout: 30_000 });
});

test('a tool picked on the start screen with a document open runs on that document', async ({ page }) => {
  await openApp(page, 'grid.pdf', labelledPdf('Grid', 2), { advanced: false });
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  await runTool(page, 'properties');
  await expect(page.locator(CANVAS).first()).toBeVisible();
  await expect(page.getByRole('region', { name: /Document properties/ })).toBeVisible({ timeout: 30_000 });
});

test('the home screen makes the privacy claim once, in the status bar', async ({ page }) => {
  await page.goto('/editor/');
  await expect(page.getByRole('tab', { name: 'Recent' })).toHaveAttribute('aria-selected', 'true');
  const claim = page.getByText(/never leaves? (your|this) device/i);
  await expect(claim).toHaveCount(1);
  await expect(page.getByRole('contentinfo').getByText(/never leaves your device/)).toHaveCount(1);
  await page.getByRole('button', { name: 'What does this list keep?' }).click();
  await expect(page.getByText(/This list keeps only the file name/)).toBeVisible();
  await expect(claim).toHaveCount(1);
});

test('the home screen has one way to pick a file besides the header and one button for the tool library', async ({
  page,
}) => {
  await page.goto('/editor/');
  // The drop zone's input is the one control named after opening a PDF; the "Open a PDF" card is gone.
  await expect(page.getByRole('button', { name: /Open a PDF/ })).toHaveCount(1);
  await expect(page.locator('label', { hasText: 'Open a PDF or drop it here' })).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'All tools' })).toHaveCount(1);
  await expect(page.getByText('Ctrl+K', { exact: true })).toBeVisible();
});

test('merge and batch start from the library on the start screen and leave it on screen', async ({
  page,
}) => {
  await openApp(page, 'grid.pdf', labelledPdf('Grid', 2));
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  const start = page.getByRole('tab', { name: 'Recent' });

  await runTool(page, 'Merge PDFs');
  const merge = page.getByRole('dialog', { name: 'Merge PDFs' });
  await expect(merge).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(merge).toBeHidden();
  await expect(start).toBeVisible();

  await runTool(page, 'Batch processing');
  await expect(page.getByRole('dialog', { name: 'Batch operations' })).toBeVisible();
});

test('the start cards: a blank document, a picked file and the tool library from the home header', async ({
  page,
}) => {
  await installPickers(page);
  await page.goto('/editor/');
  await page.getByRole('button', { name: 'Blank document' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible({ timeout: 30_000 });
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  await page.getByRole('button', { name: 'All tools' }).click();
  await expect(page.getByRole('combobox')).toBeVisible();
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(page.getByRole('dialog', { name: /Settings/ })).toBeVisible();
  await page.keyboard.press('Escape');

  await stageFile(page, 'open', 'card.pdf', labelledPdf('Card', 1));
  await page.getByRole('button', { name: 'Open', exact: true }).click();
  await settled(page);
  await expect(page.getByText('/ 1', { exact: true })).toBeVisible();
});
