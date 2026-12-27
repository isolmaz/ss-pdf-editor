/**
 * The task row, the tool row and the panels beside the page, where one of them is used on top of
 * another: a second form of an operation, a setting among the tools, keys after a click on a task,
 * a search or reading mode asked for in the page organiser, and where the focus is afterwards.
 */

import { readFileSync } from 'node:fs';
import { showStartScreen } from './app-helpers';
import { expect, test } from './test';
import { labelledPdf, readProducedPageTexts, readProducedPdf } from './tool-fixture';
import {
  applyForm,
  chooseTool,
  menuButton,
  menuItem,
  openComments,
  openPdf,
  openTask,
  pageFrame,
  rightPanel,
  runCommand,
  toClient,
  toolButton,
  toolRow,
} from './ui-helpers';

test.use({ viewport: { width: 1440, height: 900 } });

test('the smaller copy runs the settings it shows, also over the open form that reduces the file', async ({
  page,
}) => {
  await openPdf(page);
  await runCommand(page, 'Reduce file size');
  const reduce = rightPanel(page, 'Reduce file size');
  await reduce.getByRole('radio', { name: /Convert pages to image/ }).check();
  await menuItem(page, 'Download', 'Smaller PDF…');
  const copy = rightPanel(page, 'Smaller PDF');
  await expect(copy.getByRole('radio', { name: 'Balanced' })).toBeChecked();
  const download = page.waitForEvent('download', { timeout: 120_000 });
  await applyForm(copy, 'Download');
  const path = test.info().outputPath('balanced.pdf');
  await (await download).saveAs(path);
  const bytes = new Uint8Array(readFileSync(path));
  expect((await readProducedPageTexts(bytes))[0]).toContain('Third line');
  expect((await readProducedPdf(bytes)).title).toBeNull();
});

test('a sensitive session is switched on and off where it lives, and is no active tool', async ({ page }) => {
  await openPdf(page);
  await openTask(page, 'Redact and protect');
  const setting = page.getByRole('menuitemcheckbox', { name: 'Sensitive session', exact: true });
  for (const before of ['false', 'true']) {
    await toolButton(page, 'More').click();
    await expect(setting).toHaveAttribute('aria-checked', before);
    await setting.click();
    await expect(setting).toBeHidden();
    await expect(toolButton(page, 'Select')).toHaveAttribute('aria-pressed', 'true');
    await expect(toolButton(page, 'Sensitive session')).toHaveCount(0);
  }
  await toolButton(page, 'More').click();
  await expect(setting).toHaveAttribute('aria-checked', 'false');
});

test('"Add link" stays marked while its form is open, and a second press closes the form', async ({
  page,
}) => {
  await openPdf(page);
  await chooseTool(page, 'Edit', 'Add link');
  const button = toolButton(page, 'Add link');
  await expect(toolRow(page)).toContainText('Drag to draw the link area');
  const frame = await pageFrame(page);
  const [from, to] = [toClient(frame, 100, 420), toClient(frame, 260, 380)];
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 6 });
  await page.mouse.up();
  const form = rightPanel(page, 'Add link');
  await expect(form).toBeVisible({ timeout: 30_000 });
  await expect(button).toHaveAttribute('aria-pressed', 'true');
  await expect(toolButton(page, 'Select')).toHaveAttribute('aria-pressed', 'false');
  await expect(toolRow(page)).not.toContainText('Click an item on the page to select it');
  await button.click();
  await expect(form).toBeHidden();
  await expect(toolButton(page, 'Select')).toHaveAttribute('aria-pressed', 'true');
});

test('tool letters and page keys answer after a click on a task', async ({ page }) => {
  await openPdf(page, 'keys.pdf', labelledPdf('Keys', 3));
  await openTask(page, 'Annotate');
  await page.keyboard.press('PageDown');
  await expect(page.getByRole('textbox', { name: 'Page number' })).toHaveValue('2');
  await page.keyboard.press('d');
  await expect(toolButton(page, 'Freehand')).toHaveAttribute('aria-pressed', 'true');
  // The tabs keep the keys they walk with.
  await page.getByRole('tab', { name: 'Annotate', exact: true }).focus();
  await page.keyboard.press('Home');
  await expect(page.getByRole('tab', { name: 'Edit', exact: true })).toBeFocused();
  await expect(page.getByRole('textbox', { name: 'Page number' })).toHaveValue('2');
});

test('the search leaves the page organiser, which covers the matches', async ({ page }) => {
  await openPdf(page);
  await openTask(page, 'Pages');
  const organiser = page.locator('[data-organize-view]');
  await expect(organiser).toBeVisible();
  await page.keyboard.press('Control+f');
  await expect(organiser).toBeHidden();
  const field = page.getByRole('textbox', { name: 'Find in document' });
  await expect(field).toBeFocused();
  await field.fill('line');
  await expect(page.getByRole('search').getByRole('status')).toHaveText(/^1 \/ \d+$/);
});

test('a search field that holds no word counts nothing and shows no button without a name', async ({
  page,
}) => {
  await openPdf(page);
  await page.keyboard.press('Control+f');
  const search = page.getByRole('search');
  const field = search.getByRole('textbox', { name: 'Find in document' });
  for (const emptied of ['', '  ']) {
    await field.fill('line');
    await expect(search.getByRole('status')).toHaveText(/^1 \/ \d+$/);
    await field.fill(emptied);
    await expect(search.getByRole('status')).toHaveText('');
    for (const button of await search.getByRole('button').all()) {
      await expect(button).toHaveAccessibleName(/\S/);
    }
  }
});

test('reading mode leaves the page organiser, which would cover it', async ({ page }) => {
  await openPdf(page);
  await openTask(page, 'Pages');
  const organiser = page.locator('[data-organize-view]');
  await expect(organiser).toBeVisible();
  await page.keyboard.press('F9');
  await expect(organiser).toBeHidden();
  await expect(toolRow(page)).toHaveAccessibleName('Edit');
});

test.describe('a document opened for viewing only', () => {
  // The phone-class tier opens a document of more than 300 pages for viewing only.
  test.use({
    userAgent:
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36',
  });

  test('is exported as text from the library, as it is from the download menu', async ({ page }) => {
    await openPdf(page, 'long.pdf', labelledPdf('Long', 301));
    await expect(toolButton(page, 'Edit text')).toBeDisabled();
    await runCommand(page, 'Download as text');
    const form = rightPanel(page, 'Download as text');
    await expect(form).toBeVisible({ timeout: 30_000 });
    const download = page.waitForEvent('download', { timeout: 120_000 });
    await applyForm(form, 'Download');
    const path = test.info().outputPath('long.txt');
    await (await download).saveAs(path);
    expect(readFileSync(path, 'utf8')).toContain('Long');
  });
});

test('the shortcut list opened from the gear menu gives the focus back to its button', async ({ page }) => {
  await openPdf(page);
  await menuItem(page, 'Settings and help', 'Keyboard shortcuts');
  const list = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
  await expect(list).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(list).toBeHidden();
  await expect(menuButton(page, 'Settings and help')).toBeFocused();
});

test('the start screen takes the focus from the button that opened it', async ({ page }) => {
  await openPdf(page);
  await showStartScreen(page);
  await expect(page.locator('main button').first()).toBeFocused();
});

test('the panel keys answer from the control a panel puts the focus in', async ({ page }) => {
  await openPdf(page);
  const left = page.getByRole('region', { name: 'Left panel', exact: true });
  await expect(left).toBeVisible();
  const comments = await openComments(page);
  await expect(comments.getByRole('combobox', { name: 'Filter comment type' })).toBeFocused();
  await page.keyboard.press('F4');
  await expect(left).toBeHidden();
  await page.keyboard.press('F4');
  await expect(left).toBeVisible();
  await page.keyboard.press('Shift+F4');
  await expect(comments).toBeHidden();
});

test('a left panel the user closed beside the right one stays closed', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 800 });
  await openPdf(page);
  const left = page.getByRole('region', { name: 'Left panel', exact: true });
  if (!(await left.isVisible())) await page.keyboard.press('F4');
  await expect(left).toBeVisible();
  const comments = await openComments(page);
  await expect(left).toBeHidden();
  await page.keyboard.press('F4');
  await expect(left).toBeVisible();
  await page.keyboard.press('F4');
  await expect(left).toBeHidden();
  await comments.getByRole('button', { name: 'Close panel', exact: true }).click();
  await expect(comments).toBeHidden();
  await expect(left).toBeHidden();
});
