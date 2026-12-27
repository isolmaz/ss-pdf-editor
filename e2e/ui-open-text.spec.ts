/**
 * A text box that is still being typed when a command writes the document: its words are in the
 * file, and text the page cannot take stops the command instead of being left out.
 */

import { readFileSync } from 'node:fs';
import type { Page } from 'playwright/test';
import { installPickers, notice, openApp, openStaged, readFile, stageFile } from './app-helpers';
import { expect, test } from './test';
import { labelledPdf } from './tool-fixture';
import { clickAt, ofSubtype, readAnnotations } from './ui-layers-helpers';

test.use({ viewport: { width: 1440, height: 900 } });
test.describe.configure({ timeout: 120_000 });

const editor = (page: Page) => page.getByRole('textbox', { name: 'Text to add to the page', exact: true });

/** Type into a text box on the page and leave the caret in it. */
async function type(page: Page, text: string): Promise<void> {
  await expect(page.getByRole('button', { name: 'Download', exact: true })).toBeEnabled({ timeout: 30_000 });
  await page.keyboard.press('t');
  await write(page, text, 450);
}

/** The same with the text tool armed, which it still is after a box is on the page. */
async function write(page: Page, text: string, y: number): Promise<void> {
  await clickAt(page, 100, y);
  await expect(editor(page)).toBeFocused();
  await page.keyboard.type(text);
}

const texts = async (bytes: Uint8Array) =>
  ofSubtype(await readAnnotations(bytes), 'FreeText').map((annotation) => annotation.contents);

test('Ctrl+S writes the text that is being typed into the file', async ({ page }) => {
  await installPickers(page);
  await page.goto('/editor/');
  await stageFile(page, 'open', 'typed.pdf', labelledPdf('Typed', 1));
  await openStaged(page);
  await type(page, 'plain words');
  await page.keyboard.press('Control+s');
  await expect(notice(page, 'typed.pdf saved.')).toBeVisible({ timeout: 60_000 });
  expect(await texts(await readFile(page, 'typed.pdf'))).toEqual(['plain words']);
});

test('a dismissed file picker loses nothing that was typed', async ({ page }) => {
  await installPickers(page);
  await openApp(page, 'typed.pdf', labelledPdf('Typed', 1));
  // No file is staged, so the stand-in picker answers as the browser does when it is dismissed.
  await page.evaluate(() => {
    const ask = Reflect.get(window, 'showSaveFilePicker') as () => Promise<unknown>;
    Object.assign(window, {
      showSaveFilePicker: () => {
        document.documentElement.dataset.pickerAsked = '';
        return ask();
      },
    });
  });
  await type(page, 'plain words');
  await page.keyboard.press('Control+s');
  await expect(page.locator('html[data-picker-asked]')).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Download', exact: true })).toBeEnabled();
  await expect(page.locator('[data-ann]')).toContainText('plain words');
});

test('Ctrl+Shift+S downloads, and Ctrl+P prints, the text that is being typed', async ({ page }) => {
  await openApp(page, 'typed.pdf', labelledPdf('Typed', 1));
  await type(page, 'plain words');
  const download = page.waitForEvent('download', { timeout: 60_000 });
  await page.keyboard.press('Control+Shift+s');
  const path = test.info().outputPath('typed.pdf');
  await (await download).saveAs(path);
  expect(await texts(new Uint8Array(readFileSync(path)))).toEqual(['plain words']);

  await write(page, 'more words', 300);
  await page.keyboard.press('Control+p');
  await expect(page.getByRole('dialog', { name: 'Print' })).toBeVisible();
  await expect(page.locator('[data-ann]')).toContainText(['plain words', 'more words']);
});

test('Ctrl+S writes nothing while the typed text is refused, and says why', async ({ page }) => {
  await installPickers(page);
  await page.goto('/editor/');
  const original = labelledPdf('Refused', 1);
  await stageFile(page, 'open', 'refused.pdf', original);
  await openStaged(page);
  await type(page, '10 → 20');
  // The check needs the font, which is read once the tool is armed.
  await page.waitForFunction(() =>
    performance.getEntriesByType('resource').some((entry) => /NotoSans.*\.ttf/i.test(entry.name)),
  );
  await page.waitForTimeout(1_000);
  await page.keyboard.press('Control+s');
  await expect(notice(page, /The text you are typing is not on the page yet/)).toBeVisible();
  await expect(editor(page)).toBeFocused();
  await expect(editor(page)).toHaveValue('10 → 20');
  expect(await readFile(page, 'refused.pdf')).toEqual(new Uint8Array(original));

  await editor(page).fill('10 to 20');
  await page.keyboard.press('Control+s');
  await expect(notice(page, 'refused.pdf saved.')).toBeVisible({ timeout: 60_000 });
  expect(await texts(await readFile(page, 'refused.pdf'))).toEqual(['10 to 20']);
});
