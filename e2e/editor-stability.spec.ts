import type { Page } from 'playwright/test';
import { notice, rotateButton } from './app-helpers';
import { expect, test } from './test';
import { encryptedPdf, encryptedToolFixturePdf, readProducedPdf, toolFixturePdf } from './tool-fixture';
import { cmsBy, fromNow, signedDocument, signingPki } from './ui-document-helpers';
import {
  applyForm,
  chooseTool,
  closeEmptyReview,
  exportBytes,
  openTask,
  reviewHeading,
  rightPanel,
  runForm,
  toolButton,
} from './ui-helpers';

/**
 * The document stays where the reader put it.
 *
 * Each case guards a behaviour of the built application:
 *
 *  - a mark drawn on the page must scroll with the page instead of staying where it was
 *    on screen (the overlays live inside the scroll container);
 *  - arming a tool must not move the document, and an operation's notice and progress
 *    must not push it (they float instead of being rows in the page's flow);
 *  - the left panel's rotate must act on the page on screen when no page is
 *    selected, not answer with a sentence carrying a raw `{count}`;
 *  - text can be typed onto a page, and a protected PDF opens (the shell supplies a
 *    password).
 */

test.use({ viewport: { width: 1440, height: 900 } });

async function open(page: Page, name: string, bytes: Uint8Array): Promise<void> {
  await page.goto('/editor/');
  await page
    .locator('input[type="file"][accept*="application/pdf"]')
    .first()
    .setInputFiles({ name, mimeType: 'application/pdf', buffer: Buffer.from(bytes) });
  await expect(page.locator('.pdfViewer[data-active-viewer] .page canvas').first()).toBeVisible({
    timeout: 30_000,
  });
  // The overlays are revealed with the first painted page; until then nothing is placed.
  await expect(page.locator('[data-viewer-overlay]')).not.toHaveAttribute('style', /hidden/);
}

/** The scroll container's top edge in the viewport, and its scroll offset. */
function viewerBox(page: Page) {
  return page.evaluate(() => {
    const scroller = document.querySelector('.pdfViewer[data-active-viewer]')?.parentElement;
    if (scroller === null || scroller === undefined) throw new Error('no viewer');
    return { top: scroller.getBoundingClientRect().top, scrollTop: scroller.scrollTop };
  });
}

/** Where a mark's first visual sits relative to its page, in CSS pixels. */
function markOffset(page: Page) {
  return page.evaluate(() => {
    const mark = document.querySelector('[data-ann] > *');
    const sheet = document.querySelector('.pdfViewer[data-active-viewer] .page');
    if (mark === null || sheet === null) return null;
    const a = mark.getBoundingClientRect();
    const b = sheet.getBoundingClientRect();
    return { dx: Math.round(a.x - b.x), dy: Math.round(a.y - b.y) };
  });
}

test('a mark moves with its page when the document scrolls', async ({ page }) => {
  await open(page, 'scroll.pdf', toolFixturePdf());
  await chooseTool(page, 'Annotate', 'Draw shape');
  await expect(rightPanel(page, 'Shape')).toBeVisible();
  const sheet = await page.locator('.pdfViewer[data-active-viewer] .page').first().boundingBox();
  if (sheet === null) throw new Error('no page box');
  await page.mouse.move(sheet.x + 200, sheet.y + 300);
  await page.mouse.down();
  await page.mouse.move(sheet.x + 320, sheet.y + 380, { steps: 8 });
  await page.mouse.up();
  const before = await markOffset(page);
  expect(before).not.toBeNull();

  await page.mouse.move(sheet.x + 400, sheet.y + 400);
  await page.mouse.wheel(0, 300);
  await expect.poll(async () => (await viewerBox(page)).scrollTop).toBeGreaterThan(100);
  expect(await markOffset(page)).toEqual(before);
});

test('arming any tool and posting a notice leave the document where it is', async ({ page }) => {
  await open(page, 'still.pdf', toolFixturePdf());
  const start = await viewerBox(page);
  const tools = [
    ['Edit', ['Select', 'Pan', 'Edit text', 'Add text', 'Add link']],
    [
      'Annotate',
      [
        'Highlight',
        'Underline',
        'Strike out',
        'Squiggly',
        'Add note',
        'Freehand',
        'Draw shape',
        'Measure distance',
        'Measure perimeter',
        'Measure area',
      ],
    ],
    ['Redact and protect', ['Redact']],
  ] as const;
  for (const [task, names] of tools) {
    for (const name of names) {
      await chooseTool(page, task, name);
      await expect(toolButton(page, name), name).toHaveAttribute('aria-pressed', 'true');
      expect((await viewerBox(page)).top).toBe(start.top);
    }
  }
  await page.keyboard.press('Escape');
  await expect(toolButton(page, 'Select')).toHaveAttribute('aria-pressed', 'true');

  // A page operation raises progress and a notice: both float, neither moves the page.
  await rotateButton(page).click();
  await expect(page.locator('[role="status"]').filter({ hasText: 'rotated' })).toBeVisible();
  expect((await viewerBox(page)).top).toBe(start.top);
});

test('the rotate button over the thumbnails turns the page on screen when no page is selected', async ({
  page,
}) => {
  await open(page, 'rotate.pdf', toolFixturePdf());
  const sheet = page.locator('.pdfViewer[data-active-viewer] .page').first();
  const portrait = await sheet.boundingBox();
  if (portrait === null) throw new Error('no page box');
  expect(portrait.height).toBeGreaterThan(portrait.width);

  await rotateButton(page).click();
  await expect(page.locator('[role="status"]').filter({ hasText: '1 page(s) rotated' })).toBeVisible();
  await expect
    .poll(async () => {
      const box = await page.locator('.pdfViewer[data-active-viewer] .page').first().boundingBox();
      return box === null ? 0 : box.width - box.height;
    })
    .toBeGreaterThan(0);
  await expect(page.getByText('{count}')).toHaveCount(0);
});

test('typed text reaches the file as a /FreeText with the words the user typed', async ({ page }) => {
  await open(page, 'typed.pdf', toolFixturePdf());
  await chooseTool(page, 'Edit', 'Add text');
  const sheet = await page.locator('.pdfViewer[data-active-viewer] .page').first().boundingBox();
  if (sheet === null) throw new Error('no page box');
  await page.mouse.click(sheet.x + 150, sheet.y + 520);
  const field = page.getByRole('textbox', { name: 'Text to add to the page' });
  await expect(field).toBeFocused();
  await page.keyboard.type('Şişli’de ığdır — İĞÜŞÖÇ');
  await page.keyboard.press('Control+Enter');
  await expect(page.locator('[data-ann]').filter({ hasText: 'Şişli’de ığdır — İĞÜŞÖÇ' })).toBeVisible();

  const written = await exportBytes(page, 'typed-out.pdf');
  const produced = await readProducedPdf(written);
  const typed = produced.annotations.filter((annotation) => annotation.subtype === 'FreeText');
  expect(typed.some((annotation) => annotation.contents.includes('Şişli’de ığdır — İĞÜŞÖÇ'))).toBe(true);
});

test('a protected PDF asks for its password, refuses a wrong one and opens read-only', async ({ page }) => {
  await page.goto('/editor/');
  await page
    .locator('input[type="file"][accept*="application/pdf"]')
    .first()
    .setInputFiles({
      name: 'locked.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from(await encryptedToolFixturePdf('parola')),
    });
  const prompt = page.getByRole('dialog', { name: /locked\.pdf/ });
  await expect(prompt).toBeVisible({ timeout: 30_000 });

  await prompt.getByLabel('Document open password').fill('yanlis');
  await prompt.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.getByRole('dialog', { name: /locked\.pdf/ }).getByRole('alert')).toBeVisible();

  const retry = page.getByRole('dialog', { name: /locked\.pdf/ });
  await retry.getByLabel('Document open password').fill('parola');
  await retry.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.locator('.pdfViewer[data-active-viewer] .page canvas').first()).toBeVisible({
    timeout: 30_000,
  });
  // Read-only until the user makes an unlocked copy: the writing tools are off and the
  // notice row offers the copy.
  await expect(toolButton(page, 'Add text')).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Create unlocked copy' })).toBeVisible();

  // Permanent redaction is refused through every door, not only the tool row. Nothing is
  // written to a protected tab, so neither its form nor its drawing layer may appear.
  const redactForm = page.getByRole('region', { name: 'Redact', exact: true });
  const redactLayer = page.locator('[data-redaction-layer]');
  // The form is a lazy chunk behind an operation that holds the notice's button off while it
  // runs (opening the form is one). Selected by text, not role: the modal library hides the
  // notice from the accessibility tree. Enabled again means that whatever an attempt started
  // has ended, with its form up or its failure shown, so an absence asserted after it is
  // conclusive without a guessed delay.
  const unlockCopy = page.locator('button', { hasText: 'Create unlocked copy' });

  // (a) The tool library lists the tool as unavailable; choosing it opens nothing.
  await page.keyboard.press('Control+k');
  await page.getByRole('dialog').getByRole('combobox').fill('Redact');
  await expect.soft(page.getByRole('option', { name: 'Redact', exact: true })).toBeDisabled();
  await page.keyboard.press('Enter');
  await expect(unlockCopy).toBeEnabled();
  await expect.soft(redactForm).toHaveCount(0);
  await page.keyboard.press('Escape');

  // (b) The tool row: the button of the task is off, and says why.
  await openTask(page, 'Redact and protect');
  await expect(toolButton(page, 'Redact')).toBeDisabled();
  await expect(toolButton(page, 'Redact')).toHaveAccessibleDescription(
    'This document cannot be edited right now.',
  );

  // (c) The tool's letter.
  await page.keyboard.press('x');
  await expect(unlockCopy).toBeEnabled();
  await expect(redactForm).toHaveCount(0);
  await expect(redactLayer).toHaveCount(0);
});

test('unlocking a signed protected PDF says its signature no longer validates', async ({ page }) => {
  const { root, leaf } = await signingPki();
  const signed = await signedDocument(cmsBy(leaf, [root], fromNow(-100)));
  await page.goto('/editor/');
  await page
    .locator('input[type="file"][accept*="application/pdf"]')
    .first()
    .setInputFiles({
      name: 'signed-locked.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from(await encryptedPdf(signed, 'parola')),
    });
  const prompt = page.getByRole('dialog', { name: /signed-locked\.pdf/ });
  await expect(prompt).toBeVisible({ timeout: 30_000 });
  await prompt.getByLabel('Document open password').fill('parola');
  await prompt.getByRole('button', { name: 'Open', exact: true }).click();
  await page.getByRole('button', { name: 'Create unlocked copy' }).click();

  // The copy opens, and the same notice says what unlocking cost the file.
  await expect(
    notice(
      page,
      /The unlocked copy opened in a new tab; the original file stays protected\. The document carries a digital signature\. Removing the password rewrites the file, so the signature is no longer valid\./,
    ),
  ).toBeVisible({ timeout: 60_000 });
});

test('a clean operation run from the right panel reaches the document at once and Ctrl+Z takes it back', async ({
  page,
}) => {
  // The panel's runner must not go "back" right after handing over its result: going
  // back cancels the operation in flight — the apply that has just started — and the result
  // would be dropped with no notice and the page left as it was.
  await open(page, 'watermark.pdf', toolFixturePdf());
  await page.keyboard.press('Control+k');
  await page.getByRole('dialog').getByRole('combobox').fill('Add watermark');
  await page.keyboard.press('Enter');
  const form = page.getByRole('region', { name: 'Add watermark' });
  await expect(form).toBeVisible({ timeout: 30_000 });
  await form.getByRole('textbox', { name: 'Text', exact: true }).fill('PANEL APPLY');
  // A watermark loses nothing and warns of nothing: no report stands in front of the document.
  expect(await runForm(form)).toBe('closed');
  await expect(page.getByRole('status').getByRole('button', { name: 'Undo', exact: true })).toBeVisible();
  const pageText = () =>
    page.evaluate(
      () => document.querySelector('.pdfViewer[data-active-viewer] .textLayer')?.textContent ?? '',
    );
  await expect.poll(pageText).toContain('PANEL APPLY');
  await page.keyboard.press('Control+z');
  await expect.poll(pageText).not.toContain('PANEL APPLY');
});

test('document properties written in the browser reach the exported file', async ({ page }) => {
  // Properties are written by MuPDF, which the editor loads from its runtime URL and
  // only a served build has; the unit suite cannot reach that path.
  await open(page, 'properties.pdf', toolFixturePdf());
  await page.keyboard.press('Control+k');
  await page.getByRole('dialog').getByRole('combobox').fill('Document properties');
  await page.keyboard.press('Enter');
  const form = page.getByRole('region', { name: 'Document properties' });
  await expect(form).toBeVisible({ timeout: 30_000 });
  await form.getByRole('textbox', { name: 'Title', exact: true }).fill('Şişli Şubesi — Yıllık Rapor');
  await form.getByRole('button', { name: 'Apply', exact: true }).click();
  // The form is done; what the document holds stays on the panel.
  await expect(form.getByRole('textbox', { name: 'Title', exact: true })).toBeHidden({ timeout: 90_000 });
  await expect(form.getByRole('region', { name: 'Document information' })).toBeVisible();

  const written = await exportBytes(page, 'properties-out.pdf');
  const produced = await readProducedPdf(written);
  expect(produced.title).toBe('Şişli Şubesi — Yıllık Rapor');
  expect(produced.producer).toBe('SsPdfEditor (MuPDF 1.28)');
});

test('document properties with nothing changed say so and close, instead of staying on the report', async ({
  page,
}) => {
  await open(page, 'properties-unchanged.pdf', toolFixturePdf());
  await page.keyboard.press('Control+k');
  await page.getByRole('dialog').getByRole('combobox').fill('Document properties');
  await page.keyboard.press('Enter');
  const form = page.getByRole('region', { name: 'Document properties' });
  await expect(form).toBeVisible({ timeout: 30_000 });
  await form.getByRole('button', { name: 'Apply', exact: true }).click();
  // The run found nothing to write: the report says so and closing it is all there is to do.
  await expect(reviewHeading(form)).toBeVisible({ timeout: 60_000 });
  await expect(form.getByText('No changes to write; document untouched.').first()).toBeVisible();
  await closeEmptyReview(form);
});

test('an attachment added and removed in the panel is in, then out of, the exported file', async ({
  page,
}) => {
  // Attachments are written by MuPDF in the browser; the file is the evidence.
  await open(page, 'attach.pdf', toolFixturePdf());
  await chooseTool(page, 'Document tools', 'Document properties');
  const section = page.getByRole('region', { name: 'Attachments' });
  await section.locator('input[type="file"]').setInputFiles({
    name: 'şube-özeti.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('ığdır ÇÖŞ'),
  });
  const remove = page.getByRole('button', { name: 'Remove attachment şube-özeti.txt' });
  await expect(remove).toBeVisible({ timeout: 60_000 });

  const exported = async (name: string) => readProducedPdf(await exportBytes(page, name));
  expect((await exported('attached.pdf')).attachmentNames).toEqual(['şube-özeti.txt']);

  await remove.click();
  await expect(remove).toBeHidden({ timeout: 60_000 });
  expect((await exported('detached.pdf')).attachmentNames).toEqual([]);
});

test('bookmarks added and deleted in the outline form reach the exported file', async ({ page }) => {
  // Deleting a bookmark passes its own read-back: the removed item is not in the recount.
  await open(page, 'outline.pdf', toolFixturePdf());
  const form = page.getByRole('region', { name: 'Edit outline' });
  const run = async (fill: () => Promise<void>) => {
    await page.keyboard.press('Control+k');
    await page.getByRole('dialog').getByRole('combobox').fill('Edit outline');
    await page.keyboard.press('Enter');
    await expect(form).toBeVisible({ timeout: 30_000 });
    await fill();
    await applyForm(form);
  };
  await run(() => form.getByRole('textbox', { name: 'Title', exact: true }).fill('Birinci bölüm'));
  await run(() => form.getByRole('textbox', { name: 'Title', exact: true }).fill('İkinci — Şişli'));
  await run(async () => {
    await form.getByRole('combobox', { name: 'Action' }).click();
    await page.getByRole('option', { name: 'Delete', exact: true }).click();
    await form.getByRole('textbox', { name: 'Item path' }).fill('1');
  });

  const written = await exportBytes(page, 'outline-out.pdf');
  expect((await readProducedPdf(written)).outlineTitles).toEqual(['İkinci — Şişli']);
});

test('a tool chosen in the library with Enter runs exactly once', async ({ page }) => {
  // The key press that chooses a tool must not reach the button that gets the focus back. A
  // keyboard-chosen tool must run once, or a tool toggle arms and disarms itself and an
  // operation's second run is refused with "another operation is running".
  await open(page, 'library.pdf', toolFixturePdf());
  await page.keyboard.press('Control+k');
  await page.getByRole('dialog').getByRole('combobox').fill('Freehand');
  await page.keyboard.press('Enter');
  await expect(toolButton(page, 'Freehand')).toHaveAttribute('aria-pressed', 'true');
  await expect(
    page.locator('[role="status"]').filter({ hasText: 'Another operation is running' }),
  ).toHaveCount(0);
});
