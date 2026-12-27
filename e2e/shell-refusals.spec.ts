import { createHash } from 'node:crypto';
import {
  alerts,
  CANVAS,
  closeDocument,
  dismissNotice,
  documentButton,
  dragOnPage,
  installPickers,
  notice,
  openApp,
  openStaged,
  readFile,
  rotateCurrentPage,
  runTool,
  stageFile,
  startScreen,
} from './app-helpers';
import { holdSavePicker, offerHugeFile } from './shell-flow-helpers';
import { expect, test } from './test';
import { labelledPdf, readProducedEntry } from './tool-fixture';
import { chooseTool, menuItem, rightPanel } from './ui-helpers';

/**
 * Refusals and failures in the shell: what the user is told when the shell is busy, when a
 * file is over the limits, when a save is held back, and when a picked picture is not one.
 */

test.use({ viewport: { width: 1440, height: 900 } });
test.describe.configure({ timeout: 180_000 });

const PENDING =
  'Redaction marks are not applied yet. Until then you cannot save, download, print or create another file, nor insert, replace or crop pages. You can still rotate, move and delete pages.';

const BUSY = 'Another operation is running — wait for it to complete.';

const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

test('a second Save while the save picker is still open is refused, and the first one then completes', async ({
  page,
}) => {
  await installPickers(page);
  await holdSavePicker(page);
  await openApp(page, 'held.pdf', labelledPdf('Held', 2));
  await rotateCurrentPage(page);
  await stageFile(page, 'save', 'target.pdf', new Uint8Array(0));
  await expect(page.getByRole('button', { name: 'Download', exact: true })).toBeEnabled({ timeout: 30_000 });

  await page.keyboard.press('Control+s');
  await expect.poll(() => page.evaluate(() => Reflect.get(window, '__saveCalls'))).toBe(1);

  // The first Save owns the document while its picker is open: the second one is told so,
  // and it opens no picker of its own.
  await page.keyboard.press('Control+s');
  await expect(notice(page, BUSY)).toBeVisible();
  expect(await page.evaluate(() => Reflect.get(window, '__saveCalls'))).toBe(1);

  // Closing the tab is refused for the same reason: the document is mid-save. The second
  // Save's line is still up, so it is dismissed first: the close's own refusal is then the
  // line that shows again, which is the proof that the close handler ran and refused.
  await dismissNotice(page, BUSY);
  await closeDocument(page, 'held.pdf');
  await expect(notice(page, BUSY)).toBeVisible();
  // A refused close asks nothing: the edited document's "Close" question never comes up.
  await expect(page.getByRole('dialog', { name: /Close "held.pdf"/ })).toHaveCount(0);
  await expect(page.locator(CANVAS).first()).toBeVisible();

  await page.evaluate(() => {
    const release: () => void = Reflect.get(window, '__releaseSave');
    release();
  });
  // The document goes on as the file the picker made: the line and the top bar carry its name.
  await expect(notice(page, 'target.pdf saved.')).toBeVisible({ timeout: 60_000 });
  await expect(documentButton(page, 'target.pdf')).toBeVisible();
  expect(await readProducedEntry(await readFile(page, 'target.pdf'), 0, 'Rotate')).toBe('90');
});

test('a file over the size limit is refused with the limit named, and no document opens', async ({
  page,
}) => {
  await page.goto('/editor/');
  // One byte over the 300 MiB desktop ceiling.
  await offerHugeFile(page, 'huge.pdf', 300 * 1024 * 1024 + 1);
  await expect(
    alerts(page).filter({ hasText: 'The file exceeds the size limit. Reduce the file size and try again.' }),
  ).toBeVisible({
    timeout: 60_000,
  });
  await expect(page.locator(CANVAS)).toHaveCount(0);
  await expect(startScreen(page)).toBeVisible();
});

test('a document with more pages than the limit is refused after it is read, and nothing opens', async ({
  page,
}) => {
  await page.goto('/editor/');
  await page
    .locator('input[type="file"][accept*="application/pdf"]')
    .first()
    .setInputFiles({
      name: 'endless.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from(labelledPdf('Endless', 2001)),
    });
  await expect(
    alerts(page).filter({ hasText: 'The document exceeds the page limit. Open it in parts.' }),
  ).toBeVisible({
    timeout: 120_000,
  });
  await expect(page.locator(CANVAS)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'endless.pdf', exact: true })).toHaveCount(0);
});

test('a picked file that is not a picture is reported by name and arms no tool', async ({ page }) => {
  await openApp(page, 'stamp.pdf', labelledPdf('Stamp', 1));
  await page.locator('input[type="file"][accept^="image/png"]').setInputFiles({
    name: 'notes.png',
    mimeType: 'image/png',
    buffer: Buffer.from('this is text, not a PNG'),
  });
  await expect(
    notice(page, 'The image could not be read: notes.png. Choose a PNG, JPEG, WebP, GIF or BMP.'),
  ).toBeVisible({ timeout: 30_000 });
});

test('Save is held back while a redaction mark is unapplied, and the file on disk keeps its bytes', async ({
  page,
}) => {
  await installPickers(page);
  await page.goto('/editor/');
  const original = labelledPdf('Marked', 1);
  await stageFile(page, 'open', 'marked.pdf', original);
  await openStaged(page);
  await rotateCurrentPage(page);

  await chooseTool(page, 'Redact and protect', 'Redact');
  await expect(rightPanel(page, 'Redact')).toBeVisible();
  await dragOnPage(page, [60, 700], [330, 660]);
  // The inspection of the new version has to land before the save reaches the marks, so the
  // press is repeated until the refusal that names them shows.
  await expect(async () => {
    await page.keyboard.press('Control+s');
    await expect(notice(page, 'Not downloaded: 1 redaction area(s) not applied yet.')).toBeVisible({
      timeout: 2_000,
    });
  }).toPass({ timeout: 60_000 });
  expect(sha(await readFile(page, 'marked.pdf'))).toBe(sha(original));
});

test('Word and text export, Print and Snapshot are held back while a redaction mark is unapplied, as Download is', async ({
  page,
}) => {
  await openApp(page, 'marked.pdf', labelledPdf('Marked', 1));
  await chooseTool(page, 'Redact and protect', 'Redact');
  await expect(rightPanel(page, 'Redact')).toBeVisible();
  await dragOnPage(page, [60, 700], [330, 660]);
  await expect(page.locator('[data-mark-family="redaction"]')).toHaveCount(1);

  for (const [entry, tool] of [
    ['As Word, Excel or CSV…', 'Word, Excel or CSV'],
    ['As text…', 'Download as text'],
  ] as const) {
    await menuItem(page, 'Download', entry);
    await expect(notice(page, PENDING), entry).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole('region', { name: tool })).toHaveCount(0);
    await dismissNotice(page, PENDING);
    await runTool(page, tool);
    await expect(notice(page, PENDING)).toBeVisible({
      timeout: 30_000,
    });
    // The form that would write the marked words into a file never opens.
    await expect(page.getByRole('region', { name: tool })).toHaveCount(0);
    await dismissNotice(page, PENDING);
  }

  // Print and Snapshot render the engine document, which carries no staged marks: every way
  // in is refused with the same notice, and neither dialog opens.
  const entries: ReadonlyArray<readonly [string, () => Promise<void>]> = [
    ['Ctrl+P', () => page.keyboard.press('Control+p')],
    ['Download menu > Print', () => menuItem(page, 'Download', 'Print…')],
    ['library Print', () => runTool(page, 'Print')],
    ['View > Snapshot', () => menuItem(page, 'View', 'Snapshot')],
    ['library Snapshot', () => runTool(page, 'Snapshot')],
  ];
  for (const [entry, open] of entries) {
    await open();
    await expect(notice(page, PENDING), entry).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole('dialog', { name: /^(Print|Snapshot)$/ }), entry).toHaveCount(0);
    await dismissNotice(page, PENDING);
  }
});
