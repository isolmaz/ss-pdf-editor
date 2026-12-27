/**
 * The settings dialog, as a user reaches it: the gear, whose menu leads to it while a document is
 * on screen, then the control. Locators match both locales.
 */

import { expect, type Locator, type Page } from 'playwright/test';

/** Open the settings, from the start screen or beside a document. */
export async function openSettings(page: Page): Promise<Locator> {
  const start = page.getByRole('button', { name: /^(Ayarlar|Settings)$/ });
  const gear = page.getByRole('button', { name: /^(Ayarlar ve yardım|Settings and help)$/ });
  await expect(start.or(gear)).toBeVisible();
  if (await gear.isVisible()) {
    await gear.click();
    await page.getByRole('menuitem', { name: /^(Ayarlar…|Settings…)$/ }).click();
  } else await start.click();
  const dialog = page.getByRole('dialog', { name: /^(Ayarlar|Settings)$/ });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function closeSettings(page: Page): Promise<void> {
  const dialog = page.getByRole('dialog', { name: /^(Ayarlar|Settings)$/ });
  await dialog.getByRole('button', { name: /^(Kapat|Close)$/ }).click();
  await expect(dialog).toBeHidden();
}

/** Set the author that new marks and notes carry (one global setting). */
export async function useAuthor(page: Page, author: string): Promise<void> {
  const dialog = await openSettings(page);
  await dialog.getByRole('textbox', { name: /^(Yazar|Author)$/ }).fill(author);
  await closeSettings(page);
}

/** Choose the interface language; the dialog's own close button follows it. */
export async function useLanguage(page: Page, language: 'Türkçe' | 'English'): Promise<void> {
  const dialog = await openSettings(page);
  await dialog.getByRole('button', { name: language, exact: true }).click();
  await closeSettings(page);
}

/** Choose the dark theme. */
export async function useDarkTheme(page: Page): Promise<void> {
  const dialog = await openSettings(page);
  await dialog.getByRole('button', { name: /^(Koyu tema|Dark theme)$/ }).click();
  await closeSettings(page);
}
