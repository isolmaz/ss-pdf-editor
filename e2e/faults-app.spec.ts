/**
 * The shell's answers to an engine that fails where a real file would not make it fail: the
 * embedded-file writes and reads, the form-field write and the save-time form check, with the
 * failure injected into MuPDF or pdf.js (`engine-faults.ts`). What the user sees is a notice,
 * the document stays as it was in the exported file, and the same gesture works once the
 * engine does.
 */

import { readFileSync } from 'node:fs';
import type { Locator, Page } from 'playwright/test';
import { mutate } from '../packages/pdf-core/src/ops/tagged.fixtures';
import {
  dismissNotice,
  documentButton,
  installPickers,
  notice,
  runTool,
  settled,
  showStartScreen,
  stageFile,
} from './app-helpers';
import { failNext, firedCount, injectEngineFaults } from './engine-faults';
import { expect, test } from './test';
import { readProducedEntry, readProducedPdf, toolFixturePdf } from './tool-fixture';
import { utf8, withEmbedded } from './ui-document-helpers';
import { FORM_FIELDS, formFixturePdf, formValues } from './ui-form-panel-helpers';
import {
  CANVAS,
  chooseTool,
  detailsButton,
  exportBytes,
  openHistory,
  openLeftView,
  openPdf,
  pdfFile,
  rightPanel,
} from './ui-helpers';

test.use({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
test.describe.configure({ timeout: 180_000 });

/** What the shell says for an engine failure it has no better words for. */
const UNEXPECTED = 'Something unexpected went wrong. Try again; report it if it keeps happening.';

const rowsOf = (page: Page): Locator => page.getByRole('list', { name: 'Attachments' }).getByRole('listitem');
const picker = (page: Page): Locator => page.locator('input[data-attachment-picker]');

test('the attachments panel: a file the engine cannot add is refused in words, leaves the file alone, and the same pick works afterwards', async ({
  page,
}) => {
  await injectEngineFaults(page);
  await openPdf(page, 'empty.pdf', toolFixturePdf());
  await openLeftView(page, 'Attachments');
  await expect(page.getByText('This document has no attachments.')).toBeVisible();

  await failNext(page, 'mupdf', 'PDFDocument.addEmbeddedFile', 'disk full');
  await picker(page).setInputFiles([
    { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('four') },
  ]);
  await expect(notice(page, UNEXPECTED)).toBeVisible();
  // The wrapper is what ran: the rule fired inside MuPDF, once.
  expect(await firedCount(page, 'mupdf', 'PDFDocument.addEmbeddedFile')).toBe(1);
  await expect(page.getByText('This document has no attachments.')).toBeVisible();
  await expect((await openHistory(page)).getByText('No operation history for this document.')).toBeVisible();
  expect((await readProducedPdf(await exportBytes(page, 'same.pdf'))).attachmentNames).toEqual([]);

  // A file the browser gave no type is embedded as a plain binary.
  await picker(page).setInputFiles([{ name: 'blob', mimeType: '', buffer: Buffer.from('four') }]);
  await expect(rowsOf(page)).toHaveCount(1, { timeout: 60_000 });
  await expect(notice(page, '1 attachment(s) added.')).toBeVisible();
  const added = await exportBytes(page, 'added.pdf');
  expect((await readProducedPdf(added)).attachmentNames).toEqual(['blob']);
  expect(
    await readProducedEntry(added, null, 'Names', 'EmbeddedFiles', 'Names', 1, 'EF', 'F', 'Subtype'),
  ).toBe('/application#2Foctet-stream');
});

test('the attachments panel: a removal the engine cannot save keeps the file listed and in the document, and works on the next try', async ({
  page,
}) => {
  await injectEngineFaults(page);
  await openPdf(page, 'files.pdf', await withEmbedded([{ name: 'a.txt', bytes: utf8('hello') }]));
  await openLeftView(page, 'Attachments');
  await expect(rowsOf(page)).toHaveCount(1);

  await failNext(page, 'mupdf', 'PDFDocument.saveToBuffer', 'disk full');
  await page.getByRole('button', { name: 'Remove attachment: a.txt' }).click();
  await expect(notice(page, UNEXPECTED)).toBeVisible();
  expect(await firedCount(page, 'mupdf', 'PDFDocument.saveToBuffer')).toBe(1);
  await expect(rowsOf(page)).toHaveCount(1);
  await expect((await openHistory(page)).getByText('No operation history for this document.')).toBeVisible();
  const kept = await readProducedPdf(await exportBytes(page, 'kept.pdf'));
  expect(kept.attachmentNames).toEqual(['a.txt']);

  await page.getByRole('button', { name: 'Remove attachment: a.txt' }).click();
  await expect(page.getByText('This document has no attachments.')).toBeVisible({ timeout: 60_000 });
  expect((await readProducedPdf(await exportBytes(page, 'gone.pdf'))).attachmentNames).toEqual([]);
});

/** The attachments of the document properties, once their panel is open. */
async function openProperties(page: Page): Promise<Locator> {
  await chooseTool(page, 'Document tools', 'Document properties');
  const panel = rightPanel(page, 'Document properties');
  await expect(panel).toBeVisible();
  return panel.getByRole('region', { name: 'Attachments' });
}

const propsRow = (section: Locator, name: string): Locator =>
  section.getByRole('listitem').filter({ hasText: name });

test('the properties panel: a file the engine cannot add is refused in words, and the same pick then embeds a typeless file as a plain binary', async ({
  page,
}) => {
  await injectEngineFaults(page);
  await openPdf(page, 'empty.pdf', toolFixturePdf());
  const section = await openProperties(page);
  await expect(section.getByText('No attachments in document.')).toBeVisible();
  const input = section.locator('input[type="file"]');

  await failNext(page, 'mupdf', 'PDFDocument.addEmbeddedFile', 'disk full');
  await input.setInputFiles([{ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('four') }]);
  await expect(notice(page, UNEXPECTED)).toBeVisible();
  expect(await firedCount(page, 'mupdf', 'PDFDocument.addEmbeddedFile')).toBe(1);
  await expect(section.getByText('No attachments in document.')).toBeVisible();
  expect((await readProducedPdf(await exportBytes(page, 'same.pdf'))).attachmentNames).toEqual([]);

  await input.setInputFiles([{ name: 'blob', mimeType: '', buffer: Buffer.from('four') }]);
  await expect(propsRow(section, 'blob')).toBeVisible({ timeout: 60_000 });
  await expect(notice(page, '1 attachment(s) added.')).toBeVisible();
  const added = await exportBytes(page, 'added.pdf');
  expect((await readProducedPdf(added)).attachmentNames).toEqual(['blob']);
  expect(
    await readProducedEntry(added, null, 'Names', 'EmbeddedFiles', 'Names', 1, 'EF', 'F', 'Subtype'),
  ).toBe('/application#2Foctet-stream');
});

test('the properties panel: a removal the engine cannot save keeps the file in the document, and works on the next try', async ({
  page,
}) => {
  await injectEngineFaults(page);
  await openPdf(page, 'files.pdf', await withEmbedded([{ name: 'a.txt', bytes: utf8('hello') }]));
  const section = await openProperties(page);
  await expect(propsRow(section, 'a.txt')).toBeVisible();

  await failNext(page, 'mupdf', 'PDFDocument.saveToBuffer', 'disk full');
  await propsRow(section, 'a.txt').getByRole('button', { name: 'Remove attachment a.txt' }).click();
  await expect(notice(page, UNEXPECTED)).toBeVisible();
  expect(await firedCount(page, 'mupdf', 'PDFDocument.saveToBuffer')).toBe(1);
  await expect(propsRow(section, 'a.txt')).toBeVisible();
  expect((await readProducedPdf(await exportBytes(page, 'kept.pdf'))).attachmentNames).toEqual(['a.txt']);

  await propsRow(section, 'a.txt').getByRole('button', { name: 'Remove attachment a.txt' }).click();
  await expect(propsRow(section, 'a.txt')).toHaveCount(0, { timeout: 60_000 });
  expect((await readProducedPdf(await exportBytes(page, 'gone.pdf'))).attachmentNames).toEqual([]);
});

test('the properties panel: a file the name tree holds under another key is removed by that key', async ({
  page,
}) => {
  // The panel lists the file specification's own name; removal looks the tree key up.
  const bytes = await mutate(toolFixturePdf(), (doc) => {
    const spec = doc.addEmbeddedFile('shown.txt', 'text/plain', utf8('hello'), new Date(0), new Date(0));
    const pairs = doc.newArray();
    pairs.push(doc.newString('keyed-differently.txt'));
    pairs.push(spec);
    const tree = doc.newDictionary();
    tree.put('Names', pairs);
    const names = doc.newDictionary();
    names.put('EmbeddedFiles', tree);
    doc.getTrailer().get('Root').resolve().put('Names', names);
  });
  await openPdf(page, 'keyed.pdf', bytes);
  const section = await openProperties(page);
  await expect(propsRow(section, 'shown.txt')).toBeVisible();

  await propsRow(section, 'shown.txt').getByRole('button', { name: 'Remove attachment shown.txt' }).click();
  await expect(propsRow(section, 'shown.txt')).toHaveCount(0, { timeout: 60_000 });
  expect((await readProducedPdf(await exportBytes(page, 'gone.pdf'))).attachmentNames).toEqual([]);
});

test('the properties panel: an attachment pdf.js cannot read back is reported and nothing is downloaded; the next try opens it', async ({
  page,
}) => {
  await injectEngineFaults(page);
  await openPdf(page, 'files.pdf', await withEmbedded([{ name: 'a.txt', bytes: utf8('hello') }]));
  const section = await openProperties(page);
  const open = propsRow(section, 'a.txt').getByRole('button', { name: 'Save attachment a.txt' });
  await expect(open).toBeVisible();

  const downloads: string[] = [];
  page.on('download', (download) => downloads.push(download.suggestedFilename()));
  // The list of embedded files cannot be fetched.
  await failNext(page, 'pdfjs', 'GetAttachments', 'worker lost the table');
  await open.click();
  await expect(notice(page, UNEXPECTED)).toBeVisible();
  expect(await firedCount(page, 'pdfjs', 'GetAttachments')).toBe(1);
  expect(downloads).toEqual([]);

  // The list arrives but the file's own stream cannot be read.
  await failNext(page, 'pdfjs', 'GetAttachmentContent', 'worker lost the stream');
  await open.click();
  await expect.poll(() => firedCount(page, 'pdfjs', 'GetAttachmentContent')).toBe(1);
  await expect(notice(page, UNEXPECTED)).toBeVisible();
  expect(downloads).toEqual([]);

  await dismissNotice(page, UNEXPECTED);
  const event = page.waitForEvent('download');
  await open.click();
  const file = await event;
  expect(file.suggestedFilename()).toBe('a.txt');
  const path = test.info().outputPath('a.txt');
  await file.saveAs(path);
  expect(readFileSync(path).toString()).toBe('hello');
  await expect(notice(page, 'Save attachment a.txt')).toBeVisible();
});

test('a form value the engine cannot write stays in its field, which says that the file does not have it, and Enter writes it', async ({
  page,
}) => {
  await injectEngineFaults(page);
  await openPdf(page, 'form.pdf', formFixturePdf());
  await chooseTool(page, 'Fill and sign', 'Fill form');
  const rows = page.locator('ul[aria-label="Form fields"] > li');
  await expect(rows).toHaveCount(FORM_FIELDS.length);
  const applicant = rows.filter({ hasText: 'applicant' }).first();

  await applicant.getByRole('button').first().click();
  const input = applicant.locator('input[type="text"]');
  await failNext(page, 'mupdf', 'PDFDocument.saveToBuffer', 'disk full');
  await input.fill('Grace Hopper');
  await input.press('Enter');
  await expect(notice(page, UNEXPECTED)).toBeVisible();
  expect(await firedCount(page, 'mupdf', 'PDFDocument.saveToBuffer')).toBe(1);
  await expect(notice(page, 'Applied to document')).toHaveCount(0);

  const untouched = await formValues(await exportBytes(page, 'untouched.pdf'));
  expect(untouched.applicant).toBe('Ada');

  // What was typed is still there, and is not passed off as the document's.
  await expect(input).toHaveValue('Grace Hopper');
  await expect(applicant).toContainText('Not in the document yet. Press Enter to write it.');
  await input.press('Enter');
  await expect(notice(page, 'Applied to document: Form fields')).toBeVisible();
  expect((await formValues(await exportBytes(page, 'filled.pdf'))).applicant).toBe('Grace Hopper');
});

test('a save whose form check the engine cannot answer says so, keeps every value, and checks nothing else less', async ({
  page,
}) => {
  await injectEngineFaults(page);
  await openPdf(page, 'form.pdf', formFixturePdf());
  await chooseTool(page, 'Fill and sign', 'Fill form');
  await expect(page.locator('ul[aria-label="Form fields"] > li')).toHaveCount(FORM_FIELDS.length);

  // The form reader is the one reader of the save that walks page objects by number.
  await failNext(page, 'mupdf', 'PDFObject.asIndirect', 'form reader broke');
  const saved = await exportBytes(page, 'checked.pdf');
  expect(await firedCount(page, 'mupdf', 'PDFObject.asIndirect')).toBe(1);

  await expect(notice(page, 'form.pdf downloaded.')).toBeVisible();
  await detailsButton(page).click();
  const report = rightPanel(page, 'Download details');
  const facts = (group: string): Locator =>
    report
      .locator('section')
      .filter({ has: page.getByRole('heading', { name: group, exact: true }) })
      .getByRole('listitem');
  await expect(facts('Compared, the same')).toHaveText([
    'page count',
    'page order',
    'page content',
    'text',
    'rotation',
    'crop box',
    'outline',
    'page labels',
  ]);
  await expect(facts('Could not be compared')).toHaveText([
    'form field countthe reader cannot answer this',
    'form field valuesthe reader cannot answer this',
    'annotationsthe pending annotation storage overlaps the reference',
    'signaturessignature validity needs the trust policy, which the save path checks separately',
  ]);
  const values = await formValues(saved);
  expect(values.applicant).toBe('Ada');
  expect(values.locked).toBe('Fixed text');
  expect(values.country).toBe('France');
});

test('a download picked before the file was says that the file could not be read, and is not made of the next file', async ({
  page,
}) => {
  const downloads: string[] = [];
  page.on('download', (download) => downloads.push(download.suggestedFilename()));
  await injectEngineFaults(page);
  await installPickers(page);
  await page.goto('/editor/');
  await expect(page.getByRole('button', { name: 'All tools' })).toBeVisible();
  await stageFile(page, 'open', 'broken.pdf', formFixturePdf());
  await failNext(page, 'mupdf', 'PDFObject.asIndirect', 'form reader broke');
  await runTool(page, 'Download as PDF');
  await expect(page.locator(CANVAS).first()).toBeVisible({ timeout: 30_000 });
  await expect(notice(page, 'Document details could not be read.')).toBeVisible();
  expect(await firedCount(page, 'mupdf', 'PDFObject.asIndirect')).toBe(1);

  await showStartScreen(page);
  await page
    .locator('input[type="file"][accept*="application/pdf"]')
    .first()
    .setInputFiles(pdfFile('next.pdf', formFixturePdf()));
  await expect(documentButton(page, 'next.pdf')).toBeVisible({ timeout: 30_000 });
  await settled(page);
  expect(downloads).toEqual([]);
});
