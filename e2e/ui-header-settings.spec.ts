/**
 * The top bar, the task tabs and the tool row at every width, the settings dialog's language and
 * theme controls (the choice applies to the page and survives a reload) and the tool library's
 * search and mouse activation.
 */

import type { Locator, Page } from 'playwright/test';
import { openSettings, useDarkTheme, useLanguage } from './settings';
import { expect, test } from './test';
import { openPdf, toolButton, toolRow } from './ui-helpers';

const attr = (page: Page, name: string) =>
  page.evaluate((key) => document.documentElement.getAttribute(key), name);

test('the language chosen in Settings applies to the page and is still there after a reload', async ({
  page,
}) => {
  await page.goto('/editor/');
  await useLanguage(page, 'Türkçe');
  expect(await attr(page, 'lang')).toBe('tr');
  expect(await page.evaluate(() => localStorage.getItem('pdf-editor.locale'))).toBe('tr');
  await expect(page.getByRole('button', { name: 'Ayarlar', exact: true })).toBeVisible();

  await page.reload();
  expect(await attr(page, 'lang')).toBe('tr');
  await expect(page.getByRole('button', { name: 'Ayarlar', exact: true })).toBeVisible();

  await useLanguage(page, 'English');
  expect(await attr(page, 'lang')).toBe('en');
  await page.reload();
  expect(await attr(page, 'lang')).toBe('en');
  await expect(page.getByRole('button', { name: 'Settings', exact: true })).toBeVisible();
});

test('the dark theme chosen in Settings applies to the page and is still there after a reload', async ({
  page,
}) => {
  await page.goto('/editor/');
  await useDarkTheme(page);
  expect(await attr(page, 'data-mode')).toBe('dark');
  expect(await page.evaluate(() => localStorage.getItem('pdf-editor.theme'))).toBe('dark');

  await page.reload();
  expect(await attr(page, 'data-mode')).toBe('dark');

  const dialog = await openSettings(page);
  await expect(dialog.getByRole('button', { name: 'Dark theme' })).toHaveAttribute('aria-pressed', 'true');
  await dialog.getByRole('button', { name: 'Light theme' }).click();
  expect(await attr(page, 'data-mode')).toBe('light');
  await expect(dialog.getByRole('button', { name: 'Light theme' })).toHaveAttribute('aria-pressed', 'true');
  await expect(dialog.getByRole('button', { name: 'Dark theme' })).toHaveAttribute('aria-pressed', 'false');
  await dialog.getByRole('button', { name: 'System theme' }).click();
  expect(await page.evaluate(() => localStorage.getItem('pdf-editor.theme'))).toBeNull();
  await expect(dialog.getByRole('button', { name: 'System theme' })).toHaveAttribute('aria-pressed', 'true');
});

/** The top bar at `width`: nothing scrolls sideways, its buttons are on screen, the document's name keeps room. */
async function expectHeaderFits(
  page: Page,
  width: number,
  names: { readonly every: readonly string[]; readonly wide: readonly string[] },
): Promise<void> {
  await page.setViewportSize({ width, height: 800 });
  const header = page.locator('header');
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), {
      message: `the page scrolls sideways at ${width} px`,
    })
    .toBe(true);
  expect(await header.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  // On a phone the document menu and the Download menu hold what the wide bar has buttons for.
  for (const name of width < 600 ? names.every : [...names.every, ...names.wide]) {
    const button = header.getByRole('button', { name, exact: true });
    await expect(button, `${name} at ${width} px`).toBeVisible();
    const box = await button.boundingBox();
    expect((box?.x ?? -1) >= 0 && (box?.x ?? 0) + (box?.width ?? 0) <= width, `${name} at ${width} px`).toBe(
      true,
    );
  }
  const documentName = await header.getByRole('button', { name: /^a-long-document-name/ }).boundingBox();
  expect(documentName?.width ?? 0, `the document name at ${width} px`).toBeGreaterThanOrEqual(64);
}

test('the top bar fits every width from a phone to a wide screen and keeps the file actions on screen', async ({
  page,
}) => {
  await openPdf(page, 'a-long-document-name-that-has-to-be-cut-short.pdf');
  const english = {
    every: ['Undo', 'Redo', 'Download'],
    wide: ['Start screen', 'Settings and help', 'More download and save options'],
  };
  for (const width of [320, 375, 768, 900, 1024, 1280, 1366, 1439, 1440, 1536]) {
    await expectHeaderFits(page, width, english);
  }

  await page.setViewportSize({ width: 1440, height: 900 });
  await useLanguage(page, 'Türkçe');
  const turkish = {
    every: ['Geri al', 'Yinele', 'İndir'],
    wide: ['Başlangıç ekranı', 'Ayarlar ve yardım', 'Diğer indirme ve kaydetme seçenekleri'],
  };
  for (const width of [320, 768, 1024, 1280, 1366, 1439, 1440, 1536]) {
    await expectHeaderFits(page, width, turkish);
  }
});

test('the task tabs carry their full names from 768 px and short ones below', async ({ page }) => {
  await openPdf(page);
  const tabs = page.getByRole('tablist', { name: 'Tasks' }).getByRole('tab');
  const full = ['Edit', 'Annotate', 'Pages', 'Fill and sign', 'Redact and protect', 'Document tools'];
  const short = ['Edit', 'Annotate', 'Pages', 'Sign', 'Privacy', 'Doc'];
  for (const [width, names] of [
    [320, short],
    [767, short],
    [768, full],
    [1440, full],
  ] as const) {
    await page.setViewportSize({ width, height: 800 });
    await expect(tabs, `${width} px`).toHaveCount(names.length);
    for (const [index, name] of names.entries()) {
      await expect(tabs.nth(index)).toHaveAccessibleName(name);
      await expect(
        tabs.nth(index).getByText(name, { exact: true }).filter({ visible: true }),
        `${name} at ${width} px`,
      ).toHaveCount(1);
    }
  }
});

test('the status bar says nothing of the limit profile and the memory, which the settings show', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/editor/');
  await expect(page.getByText('Your files never leave your device')).toBeVisible();
  await openPdf(page, 'doc.pdf', undefined, { navigate: false });
  const bar = page.getByRole('region', { name: 'Status bar', exact: true });
  await expect(bar.getByRole('textbox', { name: 'Page number' })).toBeVisible();
  await expect(bar.getByText('Desktop limits')).toHaveCount(0);
  await expect(bar.getByText('Memory')).toHaveCount(0);
  await expect(bar.locator('[title^="Memory"]')).toHaveCount(0);
  const dialog = await openSettings(page);
  await expect(dialog.getByText('Desktop limits', { exact: true })).toBeVisible();
});

/** The boxes of the buttons `buttons` finds. */
const boxesOf = (buttons: Locator) =>
  buttons.evaluateAll((elements) =>
    elements.map((element) => {
      const { x, width, height } = element.getBoundingClientRect();
      return { name: element.getAttribute('aria-label') ?? element.textContent, x, width, height };
    }),
  );

test('on a phone the tools and the tasks are at the bottom, under the document, and every tool is in the sheet', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 700 });
  await openPdf(page);
  const row = await toolRow(page).boundingBox();
  const tab = await page.getByRole('tab', { name: 'Edit', exact: true }).boundingBox();
  const header = await page.locator('header').boundingBox();
  expect(row?.x).toBe(0);
  expect(row?.width).toBe(375);
  expect(row?.y ?? 0).toBeGreaterThan((header?.y ?? 0) + (header?.height ?? 0) + 100);
  expect(tab?.y ?? 0).toBeGreaterThanOrEqual((row?.y ?? 0) + (row?.height ?? 0));
  expect((tab?.y ?? 0) + (tab?.height ?? 0)).toBeCloseTo(700, 0);
  expect(await toolRow(page).evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  // The document has the whole width, and a tool the row has no room for is one press away.
  const pageBox = await page.locator('.pdfViewer[data-active-viewer] .page').first().boundingBox();
  expect(pageBox?.width ?? 0).toBeGreaterThan(375 * 0.85);
  await page.getByRole('tab', { name: 'Annotate', exact: true }).click();
  await expect(toolButton(page, 'Squiggly')).toHaveCount(0);
  await toolRow(page)
    .getByRole('button', { name: /^\+\d+ tools$/ })
    .click();
  const tools = page.getByRole('menu').getByRole('menuitem');
  for (const name of [
    'Highlight',
    'Underline',
    'Strike out',
    'Add note',
    'Freehand',
    'Draw shape',
    'Comments',
    'Squiggly',
    'Select all marks',
    'Measure distance',
    'Measure perimeter',
    'Measure area',
    'Pan',
  ]) {
    await expect(tools.and(page.getByRole('menuitem', { name, exact: true }))).toBeInViewport({ ratio: 1 });
  }
  await page.getByRole('menuitem', { name: 'Squiggly', exact: true }).click();
  await expect(toolButton(page, 'Squiggly')).toHaveAttribute('aria-pressed', 'true');
});

test('from 600 px the tool row is above the document, with buttons a mouse can hit', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openPdf(page);
  const row = await toolRow(page).boundingBox();
  const tab = await page.getByRole('tab', { name: 'Edit', exact: true }).boundingBox();
  expect(row?.height).toBe(38);
  expect(row?.width).toBe(1280);
  expect(row?.y ?? 0).toBeGreaterThanOrEqual((tab?.y ?? 0) + (tab?.height ?? 0));
  const sheet = await page.locator('.pdfViewer[data-active-viewer] .page').first().boundingBox();
  expect(sheet?.y ?? 0).toBeGreaterThanOrEqual((row?.y ?? 0) + (row?.height ?? 0));
  expect((await toolButton(page, 'Select').boundingBox())?.height).toBe(30);

  await page.setViewportSize({ width: 600, height: 800 });
  expect((await toolRow(page).boundingBox())?.y ?? 800).toBeLessThan(100);
});

test.describe('on a touch screen', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 375, height: 812 } });

  test('every button of the top bar, the tabs, the tool row and the view sheet is at least 44 px and inside the window', async ({
    page,
  }) => {
    await openPdf(page);
    const expectReachable = async (buttons: Locator, least: number) => {
      const boxes = await boxesOf(buttons);
      expect(boxes.length).toBeGreaterThanOrEqual(least);
      expect(
        boxes.filter((box) => box.width < 44 || box.height < 44 || box.x < 0 || box.x + box.width > 375),
      ).toEqual([]);
    };
    await expectReachable(page.locator('header').getByRole('button'), 5);
    await expectReachable(page.getByRole('tab'), 6);
    await expectReachable(page.getByRole('button', { name: 'All', exact: true }), 1);
    await expectReachable(toolRow(page).getByRole('button'), 5);
    const pageButton = page.getByRole('button', { name: 'Page 1 of 2. View options' });
    await expectReachable(pageButton, 1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await pageButton.click();
    const view = page.getByRole('dialog', { name: 'View' });
    await expect(view).toBeVisible();
    await expectReachable(view.getByRole('button'), 12);
  });

  test('the start screen asks to choose a PDF, lists the other ways compactly and shows the recent list without scrolling', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    await page.goto('/editor/');
    await expect(page.getByText('Choose the PDF you want to edit', { exact: true })).toBeVisible();
    await expect(page.getByText('Drop the PDF you want to edit here')).toBeHidden();
    await expect(page.getByRole('button', { name: 'Choose file', exact: true })).toBeVisible();
    for (const way of ['Blank document', 'Merge PDFs']) {
      const box = await page.getByRole('button', { name: new RegExp(`^${way}`) }).boundingBox();
      expect(box, way).not.toBeNull();
      expect(box?.height ?? 0).toBeLessThanOrEqual(60);
    }
    const recent = await page.getByRole('heading', { name: 'Recent files' }).boundingBox();
    expect(recent, 'the recent list').not.toBeNull();
    expect((recent?.y ?? 0) + (recent?.height ?? 0)).toBeLessThanOrEqual(667 - 44);
  });
});

test('with a mouse the start screen says the file can be dropped', async ({ page }) => {
  await page.goto('/editor/');
  await expect(page.getByText('Drop the PDF you want to edit here')).toBeVisible();
  await expect(page.getByText('Choose the PDF you want to edit', { exact: true })).toBeHidden();
});

const library = (page: Page) => page.getByRole('dialog').filter({ has: page.getByRole('combobox') });

async function search(page: Page, text: string): Promise<void> {
  await page.keyboard.press('Control+k');
  await expect(library(page)).toBeVisible();
  await page.getByRole('combobox').fill(text);
}

test('a tool is found by its keyword whole or by its start, whatever the case', async ({ page }) => {
  await openPdf(page);
  for (const word of ['birlestir', 'birlest', 'BİRLEŞTİR']) {
    await search(page, word);
    await expect(library(page).getByRole('option').first()).toHaveAccessibleName('Merge PDFs');
    await page.keyboard.press('Escape');
    await expect(library(page)).toBeHidden();
  }
});

test('clicking a tool runs it once and leaves the order of the library as it was', async ({ page }) => {
  await openPdf(page);
  await page.keyboard.press('Control+k');
  const names = () =>
    library(page)
      .getByRole('option')
      .evaluateAll((rows) => rows.map((row) => row.getAttribute('aria-label')));
  await expect(library(page).getByRole('option').first()).toBeVisible();
  const order = await names();
  await library(page).getByRole('option', { name: 'Merge PDFs' }).click();
  await expect(library(page)).toBeHidden();
  await expect(page.getByRole('dialog', { name: 'Merge PDFs' })).toHaveCount(1);
  await page.keyboard.press('Escape');

  await page.keyboard.press('Control+k');
  await expect(library(page).getByRole('option').first()).toBeVisible();
  expect(await names()).toEqual(order);
});

test('a tool of another task is found and usable, and choosing it brings its task on screen', async ({
  page,
}) => {
  await openPdf(page);
  await expect(toolButton(page, 'Redaction check')).toHaveCount(0);
  await search(page, 'Redaction check');
  const row = library(page).getByRole('option', { name: 'Redaction check' });
  await expect(row).toBeEnabled();
  await row.click();
  await expect(page.getByRole('tab', { name: 'Redact and protect', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(toolButton(page, 'Redaction check')).toHaveAttribute('aria-pressed', 'true');
});
