import type { Page } from 'playwright/test';
import {
  CANVAS,
  closeDocument,
  documentButton,
  installPickers,
  notice,
  openApp,
  readDraftManifests,
  rotateCurrentPage,
  runTool,
  settled,
  showStartScreen,
  stageFile,
  startScreen,
} from './app-helpers';
import { openSettings } from './settings';
import { expect, test } from './test';
import { labelledPdf } from './tool-fixture';

/**
 * The start screen (`StartScreen`) and what it starts: the recent list with its
 * star, search, sort, remove and clear controls; reopening an entry from its stored file
 * handle, from the browser's own copy, or through the picker; and picking a tool first.
 */

test.use({ viewport: { width: 1440, height: 900 } });

const recent = (page: Page) => page.getByRole('region', { name: 'Recent files', exact: true });
const rows = (page: Page) => recent(page).getByRole('listitem');
const names = (page: Page) => rows(page).locator('span.truncate').allTextContents();

async function openThree(page: Page): Promise<void> {
  await openApp(page, 'alpha.pdf', labelledPdf('Alpha', 1));
  await openApp(page, 'bravo.pdf', labelledPdf('Bravo', 3), { navigate: false });
  await openApp(page, 'charlie.pdf', labelledPdf('Charlie', 2), { navigate: false });
  await showStartScreen(page);
}

test('the recent list: open badges, star, starred filter, search, sort, remove and clear', async ({
  page,
}) => {
  await page.goto('/editor/');
  // A list of more than five files is cut; the whole of it has the search and the sort.
  for (const [index, name] of ['xray', 'yankee', 'zulu'].entries())
    await openApp(page, `${name}.pdf`, labelledPdf(name, index + 4), { navigate: false });
  await openApp(page, 'alpha.pdf', labelledPdf('Alpha', 1), { navigate: false });
  await openApp(page, 'bravo.pdf', labelledPdf('Bravo', 3), { navigate: false });
  await openApp(page, 'charlie.pdf', labelledPdf('Charlie', 2), { navigate: false });
  await showStartScreen(page);
  const all = page.getByRole('button', { name: 'All', exact: true });
  await expect(all).toHaveAttribute('aria-pressed', 'true');
  await expect(rows(page)).toHaveCount(5);
  await page.getByRole('button', { name: 'Show all (6)', exact: true }).click();
  await expect(rows(page)).toHaveCount(6);
  expect(await names(page)).toEqual([
    'charlie.pdf',
    'bravo.pdf',
    'alpha.pdf',
    'zulu.pdf',
    'yankee.pdf',
    'xray.pdf',
  ]);
  // All six are open.
  await expect(recent(page).getByText('Open', { exact: true })).toHaveCount(6);

  const star = page.getByRole('button', { name: 'Star: bravo.pdf', exact: true });
  await star.click();
  await expect(recent(page).getByRole('button', { name: /^Star: /, pressed: true })).toHaveCount(1);
  await expect(star).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Starred', exact: true }).click();
  await expect(rows(page)).toHaveCount(1);
  expect(await names(page)).toEqual(['bravo.pdf']);
  await all.click();

  const search = page.getByRole('searchbox', { name: 'Search recent documents…' });
  await search.fill('ALPH');
  await expect(rows(page)).toHaveCount(1);
  expect(await names(page)).toEqual(['alpha.pdf']);
  await search.fill('nothing like it');
  await expect(page.getByText('No document matches your search.')).toBeVisible();
  await search.fill('');

  const sort = page.getByRole('combobox', { name: 'Sort' });
  await sort.selectOption('name');
  expect(await names(page)).toEqual([
    'alpha.pdf',
    'bravo.pdf',
    'charlie.pdf',
    'xray.pdf',
    'yankee.pdf',
    'zulu.pdf',
  ]);
  await sort.selectOption('size');
  expect(await names(page)).toEqual([
    'zulu.pdf',
    'yankee.pdf',
    'xray.pdf',
    'bravo.pdf',
    'charlie.pdf',
    'alpha.pdf',
  ]);
  await sort.selectOption('date');
  expect((await names(page)).slice(0, 3)).toEqual(['charlie.pdf', 'bravo.pdf', 'alpha.pdf']);

  await page.getByRole('button', { name: 'Remove from list: alpha.pdf' }).click();
  expect(await names(page)).toEqual(['charlie.pdf', 'bravo.pdf', 'zulu.pdf', 'yankee.pdf', 'xray.pdf']);

  // Clearing asks first; "Cancel" keeps the list.
  const question = recent(page).getByRole('alert');
  await page.getByRole('button', { name: 'Clear list' }).click();
  await expect(question).toContainText('Your files are not deleted.');
  await question.getByRole('button', { name: 'Cancel' }).click();
  await expect(question).toHaveCount(0);
  expect(await names(page)).toHaveLength(5);

  // Starred with nothing starred says so.
  await star.click();
  await page.getByRole('button', { name: 'Starred', exact: true }).click();
  await expect(page.getByText('No starred documents yet.')).toBeVisible();

  await page.getByRole('button', { name: 'Clear list' }).click();
  await question.getByRole('button', { name: 'Clear', exact: true }).click();
  await expect(page.getByText('You have not opened a file yet.')).toBeVisible();
  await expect(rows(page)).toHaveCount(0);
});

test('an entry that is open in a tab is brought forward, with "Back to document" on the way back', async ({
  page,
}) => {
  await openThree(page);
  const back = page.getByRole('button', { name: 'Back to document', exact: true });
  await expect(back).toHaveAttribute('title', 'charlie.pdf');
  await page.getByRole('button', { name: 'Open alpha.pdf' }).click();
  await expect(page.locator(CANVAS).first()).toBeVisible();
  await expect(documentButton(page, 'alpha.pdf')).toBeVisible();
  // The one-page document: the page counter says so.
  await expect(page.getByRole('textbox', { name: 'Page number' })).toBeVisible();
  await expect(page.getByText('/ 1', { exact: true })).toBeVisible();

  await showStartScreen(page);
  await expect(back).toHaveAttribute('title', 'alpha.pdf');
  await back.click();
  await expect(page.locator(CANVAS).first()).toBeVisible();
});

test('an entry with no stored file handle reopens from the browser copy, or asks for the file', async ({
  page,
}) => {
  await installPickers(page);
  await openApp(page, 'drafted.pdf', labelledPdf('Drafted', 2));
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
  await showStartScreen(page);
  await expect(page.getByRole('button', { name: 'Open drafted.pdf' })).toBeVisible();
  await expect(recent(page).getByText('Open', { exact: true })).toBeVisible();

  // A document closed for good leaves no copy: the entry then asks for the file.
  await page.getByRole('button', { name: 'Back to document', exact: true }).click();
  await closeDocument(page, 'drafted.pdf');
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
  await openApp(page, 'grid.pdf', labelledPdf('Grid', 2));
  await showStartScreen(page);
  await runTool(page, 'properties');
  await expect(page.locator(CANVAS).first()).toBeVisible();
  await expect(page.getByRole('region', { name: /Document properties/ })).toBeVisible({ timeout: 30_000 });
});

test('the start screen makes the privacy claim once, under the button that asks for a file', async ({
  page,
}) => {
  await page.goto('/editor/');
  await expect(startScreen(page)).toBeVisible();
  const claim = page.getByText(/never leaves? (your|this) device/i);
  await expect(claim).toHaveCount(1);
  await expect(page.getByRole('main').getByText('Your files never leave your device')).toBeVisible();
  await page.getByRole('button', { name: 'What does this list keep?' }).click();
  await expect(page.getByText(/This list keeps only the file name/)).toBeVisible();
  await expect(claim).toHaveCount(1);
});

test('the start screen has one way to pick a file and one button for the tool library', async ({ page }) => {
  await page.goto('/editor/');
  await expect(page.getByRole('heading', { name: 'Drop the PDF you want to edit here' })).toBeVisible();
  await expect(page.getByRole('button', { name: /^(Choose|Open)/ })).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Choose file', exact: true })).toBeVisible();
  const library = page.getByRole('button', { name: 'All tools' });
  await expect(library).toHaveCount(1);
  await expect(library).toHaveAttribute('title', 'All tools (Ctrl+K)');
});

test('merge and batch start from the library on the start screen and leave it on screen', async ({
  page,
}) => {
  await openApp(page, 'grid.pdf', labelledPdf('Grid', 2));
  await showStartScreen(page);
  const start = startScreen(page);

  await runTool(page, 'Merge PDFs');
  const merge = page.getByRole('dialog', { name: 'Merge PDFs' });
  await expect(merge).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(merge).toBeHidden();
  await expect(start).toBeVisible();

  await runTool(page, 'Batch processing');
  await expect(page.getByRole('dialog', { name: 'Batch operations' })).toBeVisible();
});

test('the other ways to start: a blank document, a picked file and the tool library from the header', async ({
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

  await openSettings(page);
  await page.keyboard.press('Escape');

  await stageFile(page, 'open', 'card.pdf', labelledPdf('Card', 1));
  await page.getByRole('button', { name: 'Choose file', exact: true }).click();
  await settled(page);
  await expect(page.getByText('/ 1', { exact: true })).toBeVisible();
});
