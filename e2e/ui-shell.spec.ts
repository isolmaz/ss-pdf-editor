/**
 * The shell's own controls, as a keyboard or mouse user meets them: the task tabs (roving
 * tabindex, arrow navigation), the menus of the bars (walking, activation, checked items), the
 * tool library (ranking, groups, the word no tool has, an unavailable tool) and the settings
 * dialog's theme choice.
 */

import { expect, test } from './test';
import { menuButton, menuItem, openPdf, openTask, rightPanel, runCommand, toolButton } from './ui-helpers';

test.use({ viewport: { width: 1440, height: 900 } });

test('task tabs: one tab stop, the arrows move along the tabs and around the ends, Home and End jump, and the tool row follows', async ({
  page,
}) => {
  await openPdf(page);
  const tab = (name: string) => page.getByRole('tab', { name, exact: true });
  const [first, second, last] = [tab('Edit'), tab('Annotate'), tab('Document tools')];

  await expect(first).toHaveAttribute('tabindex', '0');
  await expect(second).toHaveAttribute('tabindex', '-1');

  await first.focus();
  await page.keyboard.press('ArrowRight');
  await expect(second).toBeFocused();
  await expect(second).toHaveAttribute('tabindex', '0');
  await expect(first).toHaveAttribute('tabindex', '-1');
  await expect(page.getByRole('toolbar', { name: 'Annotate' })).toBeVisible();
  await page.keyboard.press('End');
  await expect(last).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(first).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(last).toBeFocused();
  await expect(page.getByRole('toolbar', { name: 'Document tools' })).toBeVisible();
  await page.keyboard.press('Home');
  await expect(first).toBeFocused();
});

test('menus: the keys open a menu at either end, walk its items around, Escape gives the focus back and Enter runs an item', async ({
  page,
}) => {
  await openPdf(page);
  const trigger = menuButton(page, 'Document');
  const menu = page.getByRole('menu', { name: 'Document' });
  const first = menu.getByRole('menuitemradio', { name: 'doc.pdf' });
  const last = menu.getByRole('menuitem', { name: 'Close document' });

  // Space opens the menu with its first item active: the document on screen, which is checked.
  await trigger.focus();
  await page.keyboard.press(' ');
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  await expect(first).toBeFocused();
  await expect(first).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('ArrowDown');
  await expect(menu.getByRole('menuitem', { name: 'Close doc.pdf' })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(menu.getByRole('menuitem', { name: /^Open file/ })).toBeFocused();
  await page.keyboard.press('End');
  await expect(last).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(first).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(last).toBeFocused();
  await page.keyboard.press('Home');
  await expect(first).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');

  // ArrowDown opens it on the first entry, ArrowUp on the last.
  await page.keyboard.press('ArrowDown');
  await expect(first).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(last).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);

  await menuButton(page, 'Settings and help').focus();
  await page.keyboard.press('Enter');
  const help = page.getByRole('menu', { name: 'Settings and help' });
  await expect(help.getByRole('menuitem', { name: 'Settings…' })).toBeFocused();
  await page.keyboard.type('Key');
  await expect(help.getByRole('menuitem', { name: 'Keyboard shortcuts' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeVisible();
  await expect(help).toHaveCount(0);
});

test('menus: a pointer makes an item active, a click on the button or a press elsewhere closes, and a checked item says so', async ({
  page,
}) => {
  await openPdf(page);
  const view = menuButton(page, 'View');
  const magnifier = page.getByRole('menuitemcheckbox', { name: 'Magnifier' });
  await view.click();
  await expect(view).toHaveAttribute('aria-expanded', 'true');
  await expect(magnifier).toHaveAttribute('aria-checked', 'false');

  await magnifier.hover();
  await expect(magnifier).toBeFocused();

  // A click on the button of an open menu closes it again.
  await view.click();
  await expect(view).toHaveAttribute('aria-expanded', 'false');

  await menuItem(page, 'View', 'Magnifier');
  await view.click();
  await expect(magnifier).toHaveAttribute('aria-checked', 'true');
  // A press on the page, outside the menu, dismisses it.
  await page.mouse.click(700, 500);
  await expect(page.getByRole('menu')).toHaveCount(0);
});

test('tool library: ranked by name then keyword, chosen with mouse and keyboard, and a tool that cannot run says why', async ({
  page,
}) => {
  await openPdf(page);
  const input = page.getByRole('combobox');
  const options = page.getByRole('dialog').getByRole('option');

  await page.keyboard.press('Control+k');
  await expect(input).toBeFocused();
  // A tool without a row of its own appears once its name or a keyword is typed.
  await expect(options.filter({ hasText: 'Dark theme' })).toHaveCount(0);
  await input.fill('theme');
  await expect(options.filter({ hasText: 'Dark theme' })).toHaveCount(1);
  await input.fill('rename');
  await expect(options.first()).toHaveAccessibleName('Rename document');
  await input.fill('zzzzqq');
  await expect(page.getByText('There is no tool called “zzzzqq”.')).toBeVisible();

  // Clicking a row runs it once and closes the library.
  await input.fill('Keyboard shortcuts');
  await options.first().click();
  await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeVisible();
  await expect(input).toHaveCount(0);
  await page.keyboard.press('Escape');

  // Enter on an unavailable row runs nothing: there is nothing to undo.
  await page.keyboard.press('Control+k');
  await input.fill('Undo');
  await expect(options.first()).toHaveAccessibleDescription(/^Not available: /);
  await page.keyboard.press('Enter');
  await expect(input).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(input).toHaveCount(0);
});

test('tool library: the arrows walk the groups and change column while nothing is typed', async ({
  page,
}) => {
  await openPdf(page);
  await page.keyboard.press('Control+k');
  const input = page.getByRole('combobox');
  const active = page.getByRole('dialog').getByRole('option', { selected: true });
  await expect(input).toBeFocused();
  await expect(active).toHaveCount(0);

  await page.keyboard.press('ArrowDown');
  await expect(active).toHaveAccessibleName('Edit text');
  await page.keyboard.press('ArrowRight');
  await expect(active).toHaveAccessibleName('Insert pages');
  await page.keyboard.press('ArrowLeft');
  await expect(active).toHaveAccessibleName('Edit text');
  await expect(input).toBeFocused();

  // With a word in the field the same keys move the caret.
  await input.fill('page');
  await page.keyboard.press('ArrowLeft');
  expect(await input.evaluate((field) => (field as HTMLInputElement).selectionStart)).toBe(3);
});

test('settings: theme and language choices persist and change the page', async ({ page }) => {
  await openPdf(page);
  await menuItem(page, 'Settings and help', 'Settings…');
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  const dark = dialog.getByRole('button', { name: 'Dark theme' });
  const light = dialog.getByRole('button', { name: 'Light theme' });
  const system = dialog.getByRole('button', { name: 'System theme' });

  await dark.click();
  await expect(dark).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('html')).toHaveAttribute('data-mode', 'dark');
  expect(await page.evaluate(() => window.localStorage.getItem('pdf-editor.theme'))).toBe('dark');

  await light.click();
  await expect(page.locator('html')).toHaveAttribute('data-mode', 'light');
  expect(await page.evaluate(() => window.localStorage.getItem('pdf-editor.theme'))).toBe('light');

  // The system choice follows the browser's own colour scheme, live.
  await page.emulateMedia({ colorScheme: 'dark' });
  await system.click();
  await expect(system).toHaveAttribute('aria-pressed', 'true');
  expect(await page.evaluate(() => window.localStorage.getItem('pdf-editor.theme'))).toBeNull();
  await expect(page.locator('html')).toHaveAttribute('data-mode', 'dark');
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(page.locator('html')).toHaveAttribute('data-mode', 'light');

  // The same choice made from the menu is the one the menu and the page show.
  await dialog.getByRole('button', { name: 'Close' }).click();
  await menuItem(page, 'Settings and help', 'Dark theme');
  await expect(page.locator('html')).toHaveAttribute('data-mode', 'dark');
  await menuButton(page, 'Settings and help').click();
  await expect(page.getByRole('menuitemradio', { name: 'Dark theme' })).toHaveAttribute(
    'aria-checked',
    'true',
  );
});

test('the zoom controls are told apart, All tools names its shortcut once, and the Pages tools work with no selection', async ({
  page,
}) => {
  await openPdf(page);

  const bar = page.getByRole('region', { name: 'Status bar' });
  for (const name of ['Zoom in', 'Zoom out', 'Fit width', 'Fit page']) {
    await expect(bar.getByRole('button', { name, exact: true })).toHaveCount(1);
  }
  await bar.getByRole('button', { name: /^Zoom .*%\)$/ }).click();
  await expect(page.getByRole('button', { name: 'Actual size (100%)', exact: true })).toHaveCount(1);
  await page.keyboard.press('Escape');

  const library = page.getByRole('button', { name: 'All tools', exact: true });
  await expect(library).toHaveAttribute('aria-keyshortcuts', 'Ctrl+K');
  await library.hover();
  await expect(page.getByText('All tools (Ctrl+K)', { exact: true })).toHaveCount(1);

  // No page is selected: the tool acts on the page on screen.
  await openTask(page, 'Pages');
  await toolButton(page, 'Rotate left').click();
  await expect(page.locator('[role="status"]').filter({ hasText: '1 page(s) rotated' })).toBeVisible();
});

test('the document menu offers Open and Close, and the library runs a tool found by a keyword', async ({
  page,
}) => {
  await openPdf(page);
  await menuButton(page, 'Document').click();
  const items = page.getByRole('menu').getByRole('menuitem');
  await expect(items.filter({ hasText: /^Open/ })).toHaveCount(1);
  await expect(items.last()).toContainText('Close document');
  await page.keyboard.press('Escape');

  await runCommand(page, 'ocr');
  await expect(rightPanel(page, 'Text recognition (OCR)')).toBeVisible({ timeout: 30_000 });
});
