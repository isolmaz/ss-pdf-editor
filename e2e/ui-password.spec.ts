import type { Locator, Page } from 'playwright/test';
import {
  documentButton,
  installPickers,
  notice,
  runTool,
  settled,
  showStartScreen,
  stageFile,
} from './app-helpers';
import { expect, test } from './test';
import { encryptedPdf, encryptedToolFixturePdf, PAGE_ONE_LINES } from './tool-fixture';
import { formFixturePdf } from './ui-form-panel-helpers';
import { CANVAS, chooseTool, pdfFile } from './ui-helpers';

/**
 * Opening a password-protected PDF: the shell asks for the open password in a dialog,
 * keeps it open on a wrong one, opens the document on the right one and opens nothing
 * when the reader cancels or presses Escape.
 */

const NAME = 'locked.pdf';
const PASSWORD = 'parola';

async function offerLockedFile(page: Page): Promise<Locator> {
  await page.goto('/editor/');
  await page
    .locator('input[type="file"][accept*="application/pdf"]')
    .first()
    .setInputFiles(pdfFile(NAME, await encryptedToolFixturePdf(PASSWORD)));
  const prompt = page.getByRole('dialog', { name: `Password required — ${NAME}` });
  await expect(prompt).toBeVisible({ timeout: 30_000 });
  return prompt;
}

async function submit(page: Page, password: string): Promise<void> {
  const prompt = page.getByRole('dialog', { name: `Password required — ${NAME}` });
  await prompt.getByLabel('Document open password').fill(password);
  await prompt.getByRole('button', { name: 'Open', exact: true }).click();
}

test('the dialog names the file and keeps the field focused and masked', async ({ page }) => {
  const prompt = await offerLockedFile(page);
  await expect(prompt.getByText('This document is password-protected.', { exact: false })).toBeVisible();
  const field = prompt.getByLabel('Document open password');
  await expect(field).toBeFocused();
  await expect(field).toHaveAttribute('type', 'password');
  await expect(field).toHaveAttribute('aria-invalid', 'false');
  await expect(prompt.getByRole('alert')).toHaveCount(0);
});

test('a wrong password says so, keeps the dialog, and the right one opens the document', async ({ page }) => {
  const prompt = await offerLockedFile(page);
  await submit(page, 'yanlis');
  const again = page.getByRole('dialog', { name: `Password required — ${NAME}` });
  await expect(again.getByRole('alert')).toHaveText('Wrong password.');
  await expect(again.getByLabel('Document open password')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.locator(CANVAS)).toHaveCount(0);
  await expect(prompt).toBeVisible();

  await submit(page, PASSWORD);
  await expect(page.getByRole('dialog', { name: /Password required/ })).toHaveCount(0);
  await expect(page.locator(CANVAS).first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('/ 2', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: NAME, exact: true })).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(
        () => document.querySelector('.pdfViewer[data-active-viewer] .textLayer')?.textContent ?? '',
      ),
    )
    .toContain(PAGE_ONE_LINES[0].text);
});

test('pressing Enter in the field submits the password', async ({ page }) => {
  const prompt = await offerLockedFile(page);
  await prompt.getByLabel('Document open password').fill(PASSWORD);
  await page.keyboard.press('Enter');
  await expect(page.locator(CANVAS).first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('dialog', { name: /Password required/ })).toHaveCount(0);
});

test('the properties of a document opened with its password list its fonts', async ({ page }) => {
  await offerLockedFile(page);
  await submit(page, PASSWORD);
  await expect(page.locator(CANVAS).first()).toBeVisible({ timeout: 30_000 });
  await chooseTool(page, 'Document tools', 'Document properties');
  const panel = page.getByRole('region', { name: 'Document information' });
  const fonts = panel.getByRole('list', { name: 'Fonts' }).getByRole('listitem');
  await expect(fonts).toHaveCount(1);
  await expect(fonts).toContainText('Helvetica');
  await expect(fonts).toContainText('2 page(s)');
  await expect(panel.getByText('The fonts of this document could not be read')).toHaveCount(0);
});

const LOCKED = 'Create an unlocked copy to edit or download it.';

test('a download picked before the file was says why a protected one cannot have it, and leaves the next file alone', async ({
  page,
}) => {
  const downloads: string[] = [];
  page.on('download', (download) => downloads.push(download.suggestedFilename()));
  await installPickers(page);
  await page.goto('/editor/');
  await expect(page.getByRole('button', { name: 'All tools' })).toBeVisible();
  await stageFile(page, 'open', NAME, await encryptedPdf(formFixturePdf(), PASSWORD));
  await runTool(page, 'Download as PDF');
  await submit(page, PASSWORD);
  await expect(page.locator(CANVAS).first()).toBeVisible({ timeout: 30_000 });
  await expect(notice(page, LOCKED)).toBeVisible();

  await showStartScreen(page);
  await page
    .locator('input[type="file"][accept*="application/pdf"]')
    .first()
    .setInputFiles(pdfFile('next.pdf', formFixturePdf()));
  await expect(documentButton(page, 'next.pdf')).toBeVisible({ timeout: 30_000 });
  await settled(page);
  expect(downloads).toEqual([]);
});

test('Ctrl+S on a protected document says why nothing is saved and asks for no file', async ({ page }) => {
  await installPickers(page);
  await offerLockedFile(page);
  await submit(page, PASSWORD);
  await expect(page.locator(CANVAS).first()).toBeVisible({ timeout: 30_000 });
  await stageFile(page, 'save', 'target.pdf', new Uint8Array([1]));
  await page.keyboard.press('Control+s');
  await expect(notice(page, LOCKED)).toBeVisible({ timeout: 30_000 });
  // The destination the picker would have given is still in the queue.
  expect(await page.evaluate(() => Reflect.get(window, '__picks').save.length)).toBe(1);
});

test('Cancel closes the dialog and opens nothing', async ({ page }) => {
  const prompt = await offerLockedFile(page);
  await prompt.getByLabel('Document open password').fill(PASSWORD);
  await prompt.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByRole('dialog', { name: /Password required/ })).toHaveCount(0);
  await expect(page.locator(CANVAS)).toHaveCount(0);
  await expect(page.getByRole('button', { name: NAME, exact: true })).toHaveCount(0);
});

test('Escape closes the dialog and opens nothing', async ({ page }) => {
  await offerLockedFile(page);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: /Password required/ })).toHaveCount(0);
  await expect(page.locator(CANVAS)).toHaveCount(0);
  await expect(page.getByRole('button', { name: NAME, exact: true })).toHaveCount(0);
});
