/**
 * The keyboard model of the task tabs and of the menus: the tabs move with the arrow keys, Home and
 * End; a menu opens with Enter, Space, the down arrow (first entry) or the up arrow (last entry);
 * its entries walk with the arrows, Home and End, run with Enter, and Escape closes it
 * with the focus back on its button.
 */

import type { Locator, Page } from 'playwright/test';
import { expect, test } from './test';
import { menuButton, openPdf } from './ui-helpers';

const tabs = (page: Page): Locator =>
  page.getByRole('tablist', { name: 'Tasks', exact: true }).getByRole('tab');
const menu = (page: Page): Locator => page.getByRole('menu');
const entries = (page: Page): Locator =>
  menu(page).locator('[role^="menuitem"]:visible:not([aria-disabled="true"])');
/** The place of the entry that is highlighted among the entries that can be used. */
const highlighted = (page: Page) =>
  entries(page).evaluateAll((items) => items.findIndex((item) => item.hasAttribute('data-highlighted')));

test('the task tabs move with the arrow keys, Home and End and wrap around the row', async ({ page }) => {
  await openPdf(page);
  const count = await tabs(page).count();
  expect(count).toBeGreaterThan(3);
  const first = tabs(page).first();
  const second = tabs(page).nth(1);
  const last = tabs(page).last();

  await first.focus();
  await page.keyboard.press('ArrowRight');
  await expect(second).toBeFocused();
  await expect(second).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ArrowLeft');
  await expect(first).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(last).toBeFocused();
  await page.keyboard.press('Home');
  await expect(first).toBeFocused();
  await page.keyboard.press('End');
  await expect(last).toBeFocused();
  await expect(last).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('a');
  await expect(last).toBeFocused();
  await expect(menu(page)).toHaveCount(0);
});

test('a menu opens on its first entry with Enter, Space and the down arrow, and on its last with the up arrow', async ({
  page,
}) => {
  await openPdf(page);
  const button = menuButton(page, 'Document');
  await button.focus();
  for (const key of ['Enter', ' ', 'ArrowDown']) {
    await page.keyboard.press(key);
    await expect(menu(page)).toBeVisible();
    await expect(button).toHaveAttribute('aria-expanded', 'true');
    await expect.poll(() => highlighted(page)).toBe(0);
    await page.keyboard.press('Escape');
    await expect(menu(page)).toHaveCount(0);
    await expect(button).toBeFocused();
  }

  await page.keyboard.press('ArrowUp');
  await expect(menu(page)).toBeVisible();
  const last = (await entries(page).count()) - 1;
  await expect.poll(() => highlighted(page)).toBe(last);
});

test('inside an open menu the arrows, Home and End walk the entries, and Tab closes it', async ({ page }) => {
  await openPdf(page);
  await menuButton(page, 'Document').focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => highlighted(page)).toBe(0);
  const last = (await entries(page).count()) - 1;
  expect(last).toBeGreaterThan(1);

  for (const [key, place] of [
    ['ArrowDown', 1],
    ['ArrowUp', 0],
    ['ArrowUp', last],
    ['ArrowDown', 0],
    ['End', last],
    ['Home', 0],
    // No entry starts with this letter.
    ['x', 0],
  ] as const) {
    await page.keyboard.press(key);
    await expect.poll(() => highlighted(page), { message: key }).toBe(place);
  }

  // Tab leaves the menu closed.
  await page.keyboard.press('Tab');
  await expect(menu(page)).toHaveCount(0);
});

test('Enter on a highlighted entry runs its command and closes the menu', async ({ page }) => {
  await openPdf(page);
  const button = menuButton(page, 'View');
  const layouts = menu(page).getByRole('menuitemradio');
  await button.focus();
  await page.keyboard.press('Enter');
  await expect(layouts).toHaveCount(2);
  await expect(layouts.first()).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(menu(page)).toHaveCount(0);
  await expect(button).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(layouts.nth(1)).toHaveAttribute('aria-checked', 'true');
  await expect(layouts.first()).toHaveAttribute('aria-checked', 'false');
});

test('Escape and a click elsewhere both dismiss the menu', async ({ page }) => {
  await openPdf(page);
  await menuButton(page, 'Document').click();
  await expect(menu(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu(page)).toHaveCount(0);

  await menuButton(page, 'Document').click();
  await expect(menu(page)).toBeVisible();
  await page.mouse.click(5, 400);
  await expect(menu(page)).toHaveCount(0);
});
