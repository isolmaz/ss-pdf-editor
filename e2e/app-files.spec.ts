import { createHash } from 'node:crypto';
import {
  CANVAS,
  closeDocument,
  documentButton,
  installPickers,
  notice,
  openApp,
  openStaged,
  readFile,
  rewriteFile,
  rotateCurrentPage,
  settled,
  stageFile,
  startScreen,
} from './app-helpers';
import { expect, test } from './test';
import { labelledPdf, readProducedEntry } from './tool-fixture';
import { menuButton, menuEntry, menuItem } from './ui-helpers';

/**
 * Opening, saving and closing through the shell: the file pickers (stood in for by real
 * origin-private file handles), the in-place save with its conflict check, the download
 * fallback, and the close prompt.
 */

test.use({ viewport: { width: 1440, height: 900 } });

const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

test('Ctrl+O opens the picked file and Ctrl+S writes the rotated page back over that same file', async ({
  page,
}) => {
  await installPickers(page);
  await page.goto('/editor/');
  const original = labelledPdf('Picked', 2);
  await stageFile(page, 'open', 'picked.pdf', original);
  await openStaged(page);

  await rotateCurrentPage(page);
  // Writing is possible once the inspection of the new version has finished.
  await expect(page.getByRole('button', { name: 'Download', exact: true })).toBeEnabled({ timeout: 30_000 });
  await page.keyboard.press('Control+s');
  await expect(notice(page, 'picked.pdf saved.')).toBeVisible({ timeout: 60_000 });

  const written = await readFile(page, 'picked.pdf');
  expect(sha(written)).not.toBe(sha(original));
  expect(await readProducedEntry(written, 0, 'Rotate')).toBe('90');
  expect(await readProducedEntry(written, 1, 'Rotate')).toMatch(/^0?$/);
});

test('Save stops with a conflict when the file changed after it was opened, and leaves it alone', async ({
  page,
}) => {
  await installPickers(page);
  await page.goto('/editor/');
  await stageFile(page, 'open', 'shared.pdf', labelledPdf('Shared', 2));
  await openStaged(page);

  // Another program replaces the file while the document is open.
  const elsewhere = labelledPdf('Elsewhere', 3);
  await rewriteFile(page, 'shared.pdf', elsewhere);

  await rotateCurrentPage(page);
  await expect(page.getByRole('button', { name: 'Download', exact: true })).toBeEnabled({ timeout: 30_000 });
  await menuItem(page, 'Download', 'Save over the original file');
  // A changed file is a question with three answers, not a dead end: nothing was written yet.
  const dialog = page.getByRole('dialog').filter({ hasText: 'The file changed after you opened it.' });
  await expect(dialog).toBeVisible({ timeout: 60_000 });
  expect(sha(await readFile(page, 'shared.pdf'))).toBe(sha(elsewhere));
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(dialog).toBeHidden();
  expect(sha(await readFile(page, 'shared.pdf'))).toBe(sha(elsewhere));
});

test('"Overwrite" in the file-changed dialog writes the document over the changed file, and later saves are not conflicts', async ({
  page,
}) => {
  await installPickers(page);
  await page.goto('/editor/');
  await stageFile(page, 'open', 'shared.pdf', labelledPdf('Shared', 2));
  await openStaged(page);
  const elsewhere = labelledPdf('Elsewhere', 3);
  await rewriteFile(page, 'shared.pdf', elsewhere);

  await rotateCurrentPage(page);
  await expect(page.getByRole('button', { name: 'Download', exact: true })).toBeEnabled({ timeout: 30_000 });
  await menuItem(page, 'Download', 'Save over the original file');
  const dialog = page.getByRole('dialog').filter({ hasText: 'The file changed after you opened it.' });
  await expect(dialog).toBeVisible({ timeout: 60_000 });

  await dialog.getByRole('button', { name: 'Overwrite', exact: true }).click();
  await expect(notice(page, 'shared.pdf saved.')).toBeVisible({ timeout: 60_000 });
  const written = await readFile(page, 'shared.pdf');
  expect(sha(written)).not.toBe(sha(elsewhere));
  expect(await readProducedEntry(written, 0, 'Rotate')).toBe('90');

  // The file is now what this editor wrote: the next in-place Save is a plain save again.
  await rotateCurrentPage(page);
  await expect(page.getByRole('button', { name: 'Download', exact: true })).toBeEnabled({ timeout: 30_000 });
  await page.keyboard.press('Control+s');
  await expect(dialog).toBeHidden();
  await expect
    .poll(async () => sha(await readFile(page, 'shared.pdf')), { timeout: 60_000 })
    .not.toBe(sha(written));
});

test('"Save as" in the file-changed dialog leaves the changed file alone and writes the chosen one', async ({
  page,
}) => {
  await installPickers(page);
  await page.goto('/editor/');
  await stageFile(page, 'open', 'shared.pdf', labelledPdf('Shared', 2));
  await openStaged(page);
  const elsewhere = labelledPdf('Elsewhere', 3);
  await rewriteFile(page, 'shared.pdf', elsewhere);

  await rotateCurrentPage(page);
  await expect(page.getByRole('button', { name: 'Download', exact: true })).toBeEnabled({ timeout: 30_000 });
  await menuItem(page, 'Download', 'Save over the original file');
  const dialog = page.getByRole('dialog').filter({ hasText: 'The file changed after you opened it.' });
  await expect(dialog).toBeVisible({ timeout: 60_000 });

  await stageFile(page, 'save', 'copy.pdf', new Uint8Array(0));
  await dialog.getByRole('button', { name: 'Save as…', exact: true }).click();
  // The document goes on as the file it was saved to.
  await expect(notice(page, 'copy.pdf saved.')).toBeVisible({ timeout: 60_000 });
  await expect(documentButton(page, 'copy.pdf')).toBeVisible();
  expect(await readProducedEntry(await readFile(page, 'copy.pdf'), 0, 'Rotate')).toBe('90');
  expect(sha(await readFile(page, 'shared.pdf'))).toBe(sha(elsewhere));
});

test('Save as: a cancelled picker writes nothing and says nothing; a chosen file receives the document', async ({
  page,
}) => {
  await installPickers(page);
  await openApp(page, 'fresh.pdf', labelledPdf('Fresh', 2));
  await rotateCurrentPage(page);
  await expect(page.getByRole('button', { name: 'Download', exact: true })).toBeEnabled({ timeout: 30_000 });

  // No destination chosen: the picker is dismissed.
  await menuItem(page, 'Download', 'Save as…');
  await settled(page);
  await expect(notice(page, ' saved.')).toHaveCount(0);

  await stageFile(page, 'save', 'destination.pdf', new Uint8Array(0));
  await page.keyboard.press('Control+s');
  await expect(notice(page, 'destination.pdf saved.')).toBeVisible({ timeout: 60_000 });
  const written = await readFile(page, 'destination.pdf');
  expect(await readProducedEntry(written, 0, 'Rotate')).toBe('90');

  // The destination is now the document's own file: the menu offers a plain Save.
  await menuButton(page, 'Download').click();
  await expect(menuEntry(page, 'Save over the original file')).toBeVisible();
});

test('without a save picker, Ctrl+S downloads the document and the menu offers no Save', async ({ page }) => {
  await installPickers(page, { savePicker: false });
  await openApp(page, 'plain.pdf', labelledPdf('Plain', 1));
  await menuButton(page, 'Download').click();
  await expect(menuEntry(page, 'Smaller PDF…')).toBeVisible();
  await expect(menuEntry(page, /^Save/)).toHaveCount(0);
  await page.keyboard.press('Escape');
  await rotateCurrentPage(page);
  await expect(page.getByRole('button', { name: 'Download', exact: true })).toBeEnabled({ timeout: 30_000 });
  const download = page.waitForEvent('download', { timeout: 60_000 });
  await page.keyboard.press('Control+s');
  const file = await download;
  expect(file.suggestedFilename()).toBe('plain.pdf');
  await expect(notice(page, 'plain.pdf downloaded.')).toBeVisible({ timeout: 60_000 });
});

test('a file whose write permission is refused is reported, and nothing is written', async ({ page }) => {
  await installPickers(page);
  await page.goto('/editor/');
  const original = labelledPdf('Locked', 1);
  await stageFile(page, 'open', 'refused.pdf', original);
  // The handle answers as a handle restored from storage does: access has to be granted again.
  await page.evaluate(() => {
    const picks: { open: FileSystemFileHandle[] } = Reflect.get(window, '__picks');
    const real = picks.open.shift();
    if (real === undefined) throw new Error('no staged handle');
    const refusing = new Proxy(real, {
      get(target, property) {
        if (property === 'queryPermission') return async () => 'prompt';
        if (property === 'requestPermission') return async () => 'denied';
        const value = Reflect.get(target, property, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    picks.open.push(refusing);
  });
  await openStaged(page);
  await rotateCurrentPage(page);
  await expect(page.getByRole('button', { name: 'Download', exact: true })).toBeEnabled({ timeout: 30_000 });
  await menuItem(page, 'Download', 'Save over the original file');
  await expect(notice(page, 'File access was denied.')).toBeVisible({ timeout: 30_000 });
  expect(sha(await readFile(page, 'refused.pdf'))).toBe(sha(original));
});

test('Ctrl+Shift+S downloads the edited document, as the Download button that shows it does', async ({
  page,
}) => {
  await openApp(page, 'exp.pdf', labelledPdf('Exp', 2));
  await rotateCurrentPage(page);
  await expect(page.getByRole('button', { name: 'Download', exact: true })).toBeEnabled({ timeout: 30_000 });
  for (const start of [
    () => page.keyboard.press('Control+Shift+S'),
    () => page.getByRole('button', { name: 'Download', exact: true }).click(),
  ]) {
    const download = page.waitForEvent('download', { timeout: 60_000 });
    await start();
    expect((await download).suggestedFilename()).toBe('exp.pdf');
    await expect(page.getByRole('dialog')).toHaveCount(0);
  }
  await expect(notice(page, 'exp.pdf downloaded.')).toBeVisible({ timeout: 60_000 });
});

test('closing an edited document: cancel keeps it, Download saves a copy, discard closes it', async ({
  page,
}) => {
  await openApp(page, 'close.pdf', labelledPdf('Close', 2));
  await rotateCurrentPage(page);
  await closeDocument(page, 'close.pdf');
  const dialog = page.getByRole('dialog', { name: /Close "close.pdf"/ });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText(/cannot confirm that a download reached the disk/)).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(page.locator(CANVAS).first()).toBeVisible();

  await closeDocument(page, 'close.pdf');
  await expect(dialog).toBeVisible();
  const download = page.waitForEvent('download', { timeout: 60_000 });
  await dialog.getByRole('button', { name: 'Download', exact: true }).click();
  expect((await download).suggestedFilename()).toBe('close.pdf');
  // A download does not close the document: the prompt stays until a decision is made.
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Close without saving' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator(CANVAS)).toHaveCount(0);
  // With no document the start screen is back.
  await expect(startScreen(page)).toBeVisible();
});

test('closing a document that has its own file offers Save and close, which writes it first', async ({
  page,
}) => {
  await installPickers(page);
  await page.goto('/editor/');
  await stageFile(page, 'open', 'inplace.pdf', labelledPdf('Inplace', 2));
  await openStaged(page);
  await rotateCurrentPage(page);
  await expect(page.getByRole('button', { name: 'Download', exact: true })).toBeEnabled({ timeout: 30_000 });
  await closeDocument(page, 'inplace.pdf');
  const dialog = page.getByRole('dialog', { name: /Close "inplace.pdf"/ });
  await dialog.getByRole('button', { name: 'Save and close' }).click();
  await expect(dialog).toBeHidden({ timeout: 60_000 });
  expect(await readProducedEntry(await readFile(page, 'inplace.pdf'), 0, 'Rotate')).toBe('90');
  await expect(page.locator(CANVAS)).toHaveCount(0);
});
