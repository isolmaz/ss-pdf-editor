import { readFileSync } from 'node:fs';
import type { Download, Locator, Page } from 'playwright/test';
import { notDownloaded } from './app-helpers';
import { useLanguage } from './settings';
import { expect, test } from './test';
import { authoredToolFixturePdf, readProducedEntry, readProducedPdf, toolFixturePdf } from './tool-fixture';
import {
  applyForm,
  chooseTool,
  exportBytes,
  leftPanel,
  openComments,
  openLastReport,
  openPdf,
  reviewHeading,
  rightPanel,
  runCommand,
} from './ui-helpers';

/**
 * Flows driven in the built app: the tool library's empty
 * state, comment threads and XFDF, form-field detection, sanitising, PDF/A, the PDF/UA and
 * tags views, the start screen, a missing-input error, and the language and direction
 * switches. Fixtures are made in the test (Chromium's own `page.pdf()` for flat and
 * tagged documents) and every test fails on a console error or an uncaught exception.
 */

test.use({ viewport: { width: 1440, height: 900 } });

/** The library's search field (the only combobox on the page while it is open). */
const libraryField = (page: Page) => page.getByRole('combobox');

test('library: a word that names no tool runs nothing on Enter, and goes to the document search from its button', async ({
  page,
}) => {
  await openPdf(page, 'library.pdf', toolFixturePdf());
  await page.keyboard.press('Control+k');
  await libraryField(page).fill('zzzqqq');
  const none = page.getByText('There is no tool called “zzzqqq”.');
  await expect(none).toBeVisible();
  await page.keyboard.press('Enter');
  // Nothing ran: the library is still open and no dialog came up over it.
  await expect(none).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(1);

  await page.getByRole('button', { name: 'Find this word in the document' }).click();
  await expect(libraryField(page)).toHaveCount(0);
  const find = page.getByRole('textbox', { name: 'Find in document' });
  await expect(find).toHaveValue('zzzqqq');
  await expect(find).toBeFocused();
});

async function saveDownload(download: Download, name: string): Promise<string> {
  const path = test.info().outputPath(name);
  await download.saveAs(path);
  return path;
}

test('comments: a note with a reply and a status leaves as XFDF and comes back as the same thread', async ({
  page,
}) => {
  await openPdf(page, 'review.pdf', toolFixturePdf());
  await openComments(page);

  // An empty spot on the page (the fixture's marks sit in other bands).
  await chooseTool(page, 'Annotate', 'Add note');
  const sheet = await page.locator('.pdfViewer[data-active-viewer] .page').first().boundingBox();
  if (sheet === null) throw new Error('no page box');
  await page.mouse.click(sheet.x + 300, sheet.y + 400);

  const rows = page.locator('ul[aria-label="Comments"] > li');
  const row = rows.filter({ hasText: 'unsaved' }).first();
  await expect(row).toBeVisible();
  // The tool goes on to the note's text.
  const body = page.getByLabel('Comment text').first();
  await expect(body).toBeFocused();
  await body.fill('Check this figure');
  await body.blur();
  await expect(row).toContainText('Check this figure');

  await row.getByRole('button', { name: 'Reply', exact: true }).click();
  await page.getByLabel('Your reply').fill('Figure is correct');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(row.getByRole('list', { name: '1 replies' })).toContainText('Figure is correct');
  await row.getByLabel('Review status').selectOption('Accepted');
  await expect(row.getByLabel('Review status')).toHaveValue('Accepted');

  const downloaded = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export comments as XFDF', exact: true }).click();
  const xfdfPath = await saveDownload(await downloaded, 'review.xfdf');
  const xfdf = readFileSync(xfdfPath, 'utf8');
  // The file is XML, and the reply points at the comment it answers.
  const parsed = await page.evaluate((text) => {
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    const annots = [...doc.querySelectorAll('annots > *')];
    return {
      failed: doc.querySelector('parsererror') !== null,
      root: doc.documentElement.localName,
      replies: annots.filter((node) => node.hasAttribute('inreplyto')).length,
      total: annots.length,
    };
  }, xfdf);
  expect(parsed.failed).toBe(false);
  expect(parsed.root).toBe('xfdf');
  expect(parsed.replies).toBeGreaterThanOrEqual(1);
  expect(xfdf).toContain('Check this figure');
  expect(xfdf).toContain('Figure is correct');
  expect(xfdf).toContain('Accepted');

  // A fresh copy of the document knows nothing of the thread until the file is imported.
  await openPdf(page, 'review-copy.pdf', toolFixturePdf());
  await openComments(page);
  await expect(page.getByText('Check this figure')).toHaveCount(0);
  await page.locator('input[type="file"][accept*=".xfdf"]').setInputFiles(xfdfPath);
  const imported = rows.filter({ hasText: 'Check this figure' }).first();
  await expect(imported).toBeVisible({ timeout: 30_000 });
  await expect(imported.getByRole('list', { name: '1 replies' })).toContainText('Figure is correct');
  await expect(imported.getByLabel('Review status')).toHaveValue('Accepted');
});

/** A PDF printed by Chromium from HTML: a real producer's output, with real text and drawn lines. */
async function printedPdf(
  page: Page,
  html: string,
  options: { readonly tagged?: boolean } = {},
): Promise<Uint8Array> {
  const printer = await page.context().newPage();
  try {
    await printer.setContent(html);
    return new Uint8Array(
      await printer.pdf({
        format: 'A4',
        printBackground: true,
        tagged: options.tagged === true,
        outline: false,
      }),
    );
  } finally {
    await printer.close();
  }
}

/** A flat form: captions followed by drawn blanks and two tick squares, no form fields at all. */
const FLAT_FORM = `<!doctype html><html lang="en"><head><title>Flat form</title></head>
<body style="font: 14pt sans-serif; margin: 40pt">
<h1>Registration</h1>
${['Full name', 'Street address', 'City', 'Phone number']
  .map(
    (label) =>
      `<p>${label}: <span style="display:inline-block;width:320px;border-bottom:1px solid #000">&nbsp;</span></p>`,
  )
  .join('\n')}
<p><span style="display:inline-block;width:14px;height:14px;border:1px solid #000"></span> I agree
&nbsp;&nbsp; <span style="display:inline-block;width:14px;height:14px;border:1px solid #000"></span> I decline</p>
</body></html>`;

test('detect form fields: candidates appear, one is removed, the rest become fields, and Ctrl+Z takes them all back', async ({
  page,
}) => {
  await openPdf(page, 'flat-form.pdf', await printedPdf(page, FLAT_FORM));
  await chooseTool(page, 'Fill and sign', 'Fill form');
  await expect(page.getByText('No form fields in this document.')).toBeVisible();

  await chooseTool(page, 'Fill and sign', 'Detect fields');
  const summary = page.locator('[data-form-detect-summary]');
  // Four blanks and two tick squares, each beside its caption.
  await expect(summary).toHaveText('6 fields found: 6 labelled, 0 guessed.', { timeout: 60_000 });
  const candidates = page.getByRole('list', { name: 'Detected fields' }).getByRole('listitem');
  await expect(candidates).toHaveCount(6);

  // Every candidate has a frame on the page; its ✕ takes the candidate out of the review.
  const frames = page.locator('[data-field-candidate-remove]');
  await expect(frames).toHaveCount(6);
  await frames.and(page.getByLabel('Remove the field City')).click();
  await expect(frames).toHaveCount(5);
  await expect(candidates).toHaveCount(5);
  await expect(summary).toHaveText('5 fields found: 5 labelled, 0 guessed.');

  await page.getByRole('button', { name: 'Add 5 fields', exact: true }).click();
  const fieldRows = page.locator('[data-field-row]');
  await expect(fieldRows).toHaveCount(5, { timeout: 60_000 });
  const names = (await fieldRows.allInnerTexts()).join('\n');
  for (const name of ['Full name', 'Street address', 'Phone number', 'I agree', 'I decline']) {
    expect(names).toContain(name);
  }
  expect(names).not.toContain('City');

  // One undo step removes everything the detection added.
  await page.locator('body').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('Control+z');
  await expect(fieldRows).toHaveCount(0, { timeout: 30_000 });
  await expect(page.getByText('No form fields in this document.')).toBeVisible();
});

/** Open an operation's form from the tool library. */
async function openForm(page: Page, command: string, region: string) {
  await runCommand(page, command);
  const form = rightPanel(page, region);
  await expect(form).toBeVisible({ timeout: 30_000 });
  return form;
}

test('sanitize: the preview report comes first, and applying it takes the author out of the file', async ({
  page,
}) => {
  await openPdf(page, 'authored.pdf', await authoredToolFixturePdf('Ada Lovelace', 'Private subject'));
  // The app shows no document author anywhere, so the file is read back by MuPDF: first
  // as it stands (the author is really there), then after the sanitize.
  const before = await exportBytes(page, 'before.pdf');
  expect(await readProducedEntry(before, 'trailer', 'Info', 'Author')).toContain('Ada Lovelace');

  const form = await openForm(page, 'Clean document', 'Clean document');
  await expect(form.getByRole('checkbox', { name: 'Document metadata' })).toBeChecked();
  expect(await applyForm(form)).toBe('closed');
  // The change history keeps the report of what was applied.
  const report = await openLastReport(page);
  await expect(report).toContainText(/Metadata: \d+ items found, \d+ removed\./);
  await report.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(report).toBeHidden();

  const after = await exportBytes(page, 'after.pdf');
  expect(await readProducedEntry(after, 'trailer', 'Info', 'Author')).toBe('');
  expect(await readProducedEntry(after, 'trailer', 'Info', 'Subject')).toBe('');
  expect(Buffer.from(after).includes('Ada Lovelace')).toBe(false);
  expect((await readProducedPdf(after)).pageCount).toBe(2);
});

test('PDF/A: saving as PDF/A-2b opens a new tab whose own check says PDF/A-2b with no violations', async ({
  page,
}) => {
  await openPdf(page, 'archive.pdf', toolFixturePdf());
  const form = await openForm(page, 'Save as PDF/A', 'Save as PDF/A');
  await expect(form.getByRole('radio', { name: 'PDF/A-2b (recommended)' })).toBeChecked();
  // The first press converts and reports; the second opens the result.
  await form.getByRole('button', { name: 'Open in new tab', exact: true }).click();
  await expect(reviewHeading(form)).toBeVisible({ timeout: 180_000 });
  await expect(form).toContainText('The document was converted to PDF/A-2b');
  await form.getByRole('button', { name: 'Open in new tab', exact: true }).click();

  // The result opens beside the source, which is left as it was.
  await expect(page.getByRole('button', { name: 'archive-pdfa-2b.pdf', exact: true })).toBeVisible({
    timeout: 60_000,
  });
  await expect(notDownloaded(page)).toBeVisible();
  // The converter's own sentence, not the generic "opened in a new tab".
  await expect(page.getByText('The PDF/A file is ready: archive-pdfa-2b.pdf')).toBeVisible();
  await chooseTool(page, 'Document tools', 'PDF/A check');
  await page.getByRole('button', { name: 'Check', exact: true }).click();
  await expect(
    page.getByText('The file says it is PDF/A-2b and breaks none of the rules checked.'),
  ).toBeVisible({
    timeout: 60_000,
  });
  await expect(page.getByText(/ 0 violation\(s\)/)).toBeVisible();
});

/** A short article as Chromium prints it with its tag tree: a heading, paragraphs, a list and a table. */
const TAGGED_DOCUMENT = `<!doctype html><html lang="en"><head><title>Tagged article</title></head>
<body style="font: 12pt sans-serif; margin: 40pt">
<h1>Annual report</h1>
<p>The first paragraph describes the year.</p>
<ul><li>Revenue grew</li><li>Costs fell</li></ul>
<table border="1"><thead><tr><th>Quarter</th><th>Result</th></tr></thead>
<tbody><tr><td>Q1</td><td>Good</td></tr></tbody></table>
</body></html>`;

test('accessibility: the PDF/UA view lists its rules with states, and the Tags view shows the tree of a tagged page', async ({
  page,
}) => {
  await openPdf(page, 'tagged.pdf', await printedPdf(page, TAGGED_DOCUMENT, { tagged: true }));
  await chooseTool(page, 'Document tools', 'Accessibility');

  await page.locator('[data-a11y-tab="ua"]').click();
  const rules = page.locator('[data-ua-rule]');
  await expect(rules.first()).toBeVisible({ timeout: 60_000 });
  const states = await rules.evaluateAll((rows) => rows.map((row) => row.getAttribute('data-ua-state')));
  expect(states.length).toBeGreaterThanOrEqual(8);
  for (const state of states) expect(['pass', 'fail', 'manual', 'na', 'unchecked']).toContain(state);
  // The summary counts what the rows show, independently of how they are grouped.
  const count = (state: string) => states.filter((entry) => entry === state).length;
  await expect(page.locator('[data-ua-summary]')).toHaveText(
    `${count('pass')} passed, ${count('fail')} failed, ${count('manual')} need a person, ${count('na')} not applicable, ${count('unchecked')} not checked.`,
  );
  // Chromium tags a print but never declares PDF/UA, and the view says so.
  await expect(page.getByText('The file does not declare PDF/UA conformance.')).toBeVisible();
  expect(count('pass')).toBeGreaterThan(0);

  await page.locator('[data-a11y-tab="tags"]').click();
  const tree = page.getByRole('tree', { name: 'Structure tree' });
  await expect(tree).toBeVisible({ timeout: 60_000 });
  const roles = await tree
    .locator('[role="treeitem"]')
    .evaluateAll((items) => items.map((item) => item.getAttribute('data-tag-role')));
  expect(roles[0]).toBe('Document');
  for (const role of ['H1', 'P', 'L', 'LI', 'Table', 'TR', 'TH', 'TD']) expect(roles).toContain(role);
});

test('start screen: the other ways to start stand in one even column beside the recent files, and the privacy claim is stated', async ({
  page,
}) => {
  await page.goto('/editor/');
  const ways = page.getByRole('region', { name: 'Start another way' }).getByRole('button');
  await expect(ways).toHaveText([
    /^Blank document/,
    /^Convert to PDF/,
    /^PDF from images/,
    /^Scan with camera/,
    /^Merge PDFs/,
    /^Batch processing/,
  ]);
  const boxes = await ways.evaluateAll((rows) =>
    rows.map((row) => {
      const box = row.getBoundingClientRect();
      return { left: Math.round(box.left), right: Math.round(box.right), top: box.top, bottom: box.bottom };
    }),
  );
  expect(new Set(boxes.map((box) => box.left)).size).toBe(1);
  expect(new Set(boxes.map((box) => box.right)).size).toBe(1);
  for (const [index, box] of boxes.slice(1).entries())
    expect(box.top).toBeGreaterThanOrEqual(boxes[index]?.bottom ?? Number.NaN);
  const recent = await page.getByRole('region', { name: 'Recent files' }).boundingBox();
  expect((recent?.x ?? Number.NaN) + (recent?.width ?? 0)).toBeLessThanOrEqual(boxes[0]?.left ?? 0);

  await expect(page.getByText('Your files never leave your device')).toBeVisible();
});

test('insert pages from a scan with nothing scanned says the input is missing, not "select pages"', async ({
  page,
}) => {
  await openPdf(page, 'insert.pdf', toolFixturePdf());
  const form = await openForm(page, 'Insert pages', 'Insert pages');
  await form.getByRole('radio', { name: 'Scan with camera', exact: true }).check();
  await form.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(form.getByText('This operation has nothing to work with yet.')).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.getByText('Select pages first.')).toHaveCount(0);
});

test('language: Turkish and back changes <html lang>, and a right-to-left page mirrors the panels', async ({
  page,
}) => {
  await openPdf(page, 'lang.pdf', toolFixturePdf());
  const lang = () => page.evaluate(() => document.documentElement.lang);
  const dir = () => page.evaluate(() => document.documentElement.dir);
  expect(await lang()).toBe('en');

  await useLanguage(page, 'Türkçe');
  await expect.poll(lang).toBe('tr');
  await expect(page.getByRole('tab', { name: 'Düzenle', exact: true })).toBeVisible();
  await useLanguage(page, 'English');
  await expect.poll(lang).toBe('en');
  await expect(page.getByRole('tab', { name: 'Edit', exact: true })).toBeVisible();

  // Left-to-right: the page list sits left of the comments.
  const comments = await openComments(page);
  const centre = async (panel: Locator) => {
    const box = await panel.boundingBox();
    if (box === null) throw new Error('a panel is not on screen');
    return box.x + box.width / 2;
  };
  expect(await dir()).toBe('ltr');
  expect(await centre(leftPanel(page))).toBeLessThan(await centre(comments));

  await page.evaluate(() => {
    document.documentElement.dir = 'rtl';
  });
  await expect.poll(async () => (await centre(leftPanel(page))) > (await centre(comments))).toBe(true);
});
