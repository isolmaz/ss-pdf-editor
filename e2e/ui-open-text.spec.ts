/**
 * A text box that is still being typed when a command writes the document: its words are in the
 * file, and text the page cannot take stops the command instead of being left out. The box belongs
 * to the document it is typed on: it is there again when that document is, and on no other one.
 */

import { readFileSync } from 'node:fs';
import type { Page } from 'playwright/test';
import {
  dismissNotice,
  documentButton,
  installPickers,
  notice,
  openApp,
  openStaged,
  readFile,
  showStartScreen,
  stageFile,
} from './app-helpers';
import { expect, test } from './test';
import { labelledPdf } from './tool-fixture';
import { layerTreePdf } from './ui-form-panel-helpers';
import { chooseTool, openLeftView, openPdf, reviewHeading } from './ui-helpers';
import { clickAt, ofSubtype, readAnnotations } from './ui-layers-helpers';
import { placePicture } from './ui-marks-helpers';
import { dynamicXfaPdf } from './ui-xfa-helpers';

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

const refusal = (page: Page) => page.getByRole('alert').filter({ hasText: '→' });
const marks = (page: Page) => page.locator('[data-ann]');

/**
 * Type a text the page cannot take, and leave the caret in its box with the message under it. The
 * font that says so is read once the tool is armed: text that is committed before becomes a mark,
 * which is taken off the page again.
 */
async function typeRefused(page: Page): Promise<void> {
  await expect(async () => {
    await type(page, '10 → 20');
    await page.keyboard.press('Control+Enter');
    await expect(refusal(page).or(marks(page)).first()).toBeVisible();
    if ((await marks(page).count()) > 0) {
      // The tool stays on after a mark, and its letter is what the next turn starts it with.
      await page.keyboard.press('Escape');
      await clickAt(page, 110, 455);
      await page.keyboard.press('Delete');
      await expect(marks(page)).toHaveCount(0);
    }
    await expect(refusal(page)).toBeVisible({ timeout: 1 });
  }).toPass({ timeout: 60_000 });
  await expect(editor(page)).toBeFocused();
}

/** The button of the document in front opens the menu with the open ones. */
async function switchTo(page: Page, from: string, to: string): Promise<void> {
  await documentButton(page, from).click();
  await page.getByRole('menuitemradio', { name: to, exact: true }).click();
  await inFront(page, to);
}

/** Wait until the document `name` is in front, and its pages are the ones on screen. */
async function inFront(page: Page, name: string): Promise<void> {
  await expect(documentButton(page, name)).toBeVisible({ timeout: 30_000 });
  const pages = page.locator('.pdfViewer[data-active-viewer] .textLayer');
  await expect(pages.getByText(`${name.replace('.pdf', '')} 1`).first()).toBeVisible({ timeout: 30_000 });
}

/** Two documents, `Second.pdf` behind `First.pdf`, both with a page 1. */
async function twoDocuments(page: Page): Promise<void> {
  await openApp(page, 'Second.pdf', labelledPdf('Second', 1));
  await page.locator('input[type="file"][accept*="application/pdf"]').first().setInputFiles(pdf('First'));
  await inFront(page, 'First.pdf');
}

const pdf = (label: string) => ({
  name: `${label}.pdf`,
  mimeType: 'application/pdf',
  buffer: Buffer.from(labelledPdf(label, 1)),
});

/** The refused text is on the page it was typed on, with its message and without the caret. */
async function backInItsBox(page: Page): Promise<void> {
  await expect(editor(page)).toHaveValue('10 → 20', { timeout: 30_000 });
  await expect(refusal(page)).toBeVisible();
  // It lies over the page's own words, so it stands off from them.
  await expect(refusal(page)).not.toHaveCSS('box-shadow', 'none');
  await expect(editor(page)).not.toBeFocused();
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
  await typeRefused(page);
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

test('refused text stays with its document while another one is in front, and holds nothing up there', async ({
  page,
}) => {
  await twoDocuments(page);
  await typeRefused(page);
  await switchTo(page, 'First.pdf', 'Second.pdf');
  await expect(editor(page)).toHaveCount(0);
  await expect(refusal(page)).toHaveCount(0);

  // A command on the other document runs, and its file has nothing of the text.
  const download = page.waitForEvent('download', { timeout: 60_000 });
  await page.keyboard.press('Control+Shift+s');
  const path = test.info().outputPath('second.pdf');
  await (await download).saveAs(path);
  expect(await texts(new Uint8Array(readFileSync(path)))).toEqual([]);

  await switchTo(page, 'Second.pdf', 'First.pdf');
  await backInItsBox(page);
  await editor(page).fill('10 to 20');
  await editor(page).press('Control+Enter');
  await expect(marks(page)).toContainText('10 to 20');
  await switchTo(page, 'First.pdf', 'Second.pdf');
  await expect(marks(page)).toHaveCount(0);
  await expect(editor(page)).toHaveCount(0);
});

test('refused text is there again after the start screen, and gone after Escape', async ({ page }) => {
  await twoDocuments(page);
  await typeRefused(page);
  await showStartScreen(page);
  await expect(page.locator('.textLayer')).toHaveCount(0);
  await page.getByRole('button', { name: 'Back to document', exact: true }).click();
  await inFront(page, 'First.pdf');
  await backInItsBox(page);
  await editor(page).press('Escape');
  await switchTo(page, 'First.pdf', 'Second.pdf');
  await switchTo(page, 'Second.pdf', 'First.pdf');
  await expect(editor(page)).toHaveCount(0);
});

for (const [way, open] of [
  ['Ctrl+O', (page: Page) => page.keyboard.press('Control+o')],
  ['a drop', (page: Page) => drop(page, 'Other')],
] as const) {
  for (const [kind, text] of [
    ['refused', '10 → 20'],
    ['accepted', 'plain words'],
  ] as const) {
    test(`${kind} text stays with its document when ${way} opens another file`, async ({ page }) => {
      await installPickers(page);
      await page.goto('/editor/');
      await stageFile(page, 'open', 'First.pdf', labelledPdf('First', 1));
      await openStaged(page);
      if (kind === 'refused') await typeRefused(page);
      else await type(page, text);
      await stageFile(page, 'open', 'Other.pdf', labelledPdf('Other', 1));
      await open(page);
      await inFront(page, 'Other.pdf');
      await expect(editor(page)).toHaveCount(0);
      await expect(marks(page)).toHaveCount(0);

      await switchTo(page, 'Other.pdf', 'First.pdf');
      await expect(editor(page)).toHaveValue(text, { timeout: 30_000 });
      await expect(refusal(page)).toHaveCount(kind === 'refused' ? 1 : 0);
      if (kind === 'accepted') {
        const download = page.waitForEvent('download', { timeout: 60_000 });
        await page.keyboard.press('Control+Shift+s');
        const path = test.info().outputPath('first.pdf');
        await (await download).saveAs(path);
        expect(await texts(new Uint8Array(readFileSync(path)))).toEqual(['plain words']);
      }
    });
  }
}

test('refused text stops what a side panel writes, says why and leaves everything as it is', async ({
  page,
}) => {
  await openApp(page, 'layers.pdf', layerTreePdf());
  await typeRefused(page);
  await openLeftView(page, 'Layers');
  const layers = page.getByRole('group', { name: 'Layers' });
  const gamma = layers.getByRole('checkbox', { name: 'Gamma' });
  const write = layers.getByRole('button', { name: 'Write layer state to the document' });
  const undo = page.getByRole('banner').getByRole('button', { name: 'Undo', exact: true });
  await gamma.uncheck();
  await write.click();
  await expect(notice(page, /The text you are typing is not on the page yet/)).toBeVisible();
  await expect(undo).toBeDisabled();
  await expect(gamma).not.toBeChecked();
  await expect(editor(page)).toHaveValue('10 → 20');
  await expect(refusal(page)).toBeVisible();

  await editor(page).press('Escape');
  await expect(editor(page)).toHaveCount(0);
  await write.click();
  // The step back out of the rewrite is there once the rewritten document is.
  await expect(undo).toBeEnabled({ timeout: 60_000 });
  await expect(gamma).not.toBeChecked();
});

test('the result of a form waits in its review while refused text is in a box', async ({ page }) => {
  await openApp(page, 'Alpha.pdf', labelledPdf('Alpha', 1));
  // Starting a tool closes the form, and starting the form from the tools puts the tool away. The
  // shortcut opens the form with the tool still on.
  await typeRefused(page);
  await editor(page).press('Escape');
  await expect(page.locator('[data-page-scroller]')).toBeFocused();
  await page.keyboard.press('Control+h');
  const form = page.getByRole('region', { name: 'Find and replace', exact: true });
  await form.getByRole('textbox', { name: 'Find', exact: true }).fill('Alpha');
  await form.getByRole('textbox', { name: 'Replace with' }).fill('Omega');
  await write(page, '10 → 20', 450);
  await page.keyboard.press('Control+Enter');
  await expect(refusal(page)).toBeVisible();
  await form.getByRole('button', { name: 'Replace all', exact: true }).click();
  await expect(reviewHeading(form)).toBeVisible({ timeout: 60_000 });
  await form.getByRole('button', { name: 'Apply to document', exact: true }).click();
  await expect(notice(page, /The text you are typing is not on the page yet/)).toBeVisible();
  await expect(reviewHeading(form)).toBeVisible();
  await expect(refusal(page)).toBeVisible();
  const words = page.locator('.pdfViewer[data-active-viewer] .textLayer');
  await expect(words).toContainText('Alpha 1');

  await editor(page).press('Escape');
  await form.getByRole('button', { name: 'Apply to document', exact: true }).click();
  await expect(form).toBeHidden({ timeout: 60_000 });
  await expect(words).toContainText('Omega 1', { timeout: 60_000 });
  await expect(editor(page)).toHaveCount(0);
});

test('Enter gives the caret to a text box that is back, and opens no empty one over it', async ({ page }) => {
  await openApp(page, 'First.pdf', labelledPdf('First', 1));
  await typeRefused(page);
  await showStartScreen(page);
  await page.getByRole('button', { name: 'Back to document', exact: true }).click();
  await inFront(page, 'First.pdf');
  await backInItsBox(page);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('Enter');
  await expect(editor(page)).toBeFocused();
  await expect(editor(page)).toHaveValue('10 → 20');
});

/** Drop a PDF on the shell. */
async function drop(page: Page, label: string): Promise<void> {
  await page.evaluate(
    ({ name, bytes }) => {
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(new File([new Uint8Array(bytes)], name, { type: 'application/pdf' }));
      const target = document.querySelector('#root > div') as Element;
      target.dispatchEvent(new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true }));
    },
    { name: `${label}.pdf`, bytes: [...labelledPdf(label, 1)] },
  );
}

test('an XFA form that could not be saved beside refused text does not open, and the reason is said', async ({
  page,
}) => {
  await openApp(page, 'form.pdf', dynamicXfaPdf());
  await typeRefused(page);
  await chooseTool(page, 'Fill and sign', 'Fill XFA form');
  await expect(notice(page, /The text you are typing is not on the page yet/)).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(editor(page)).toHaveValue('10 → 20');
});

test('refused text says so at every step of a picture handle, and the steps go on once it is gone', async ({
  page,
}) => {
  await openPdf(page);
  await placePicture(page, 120, 120, 400, 500);
  await typeRefused(page);
  await chooseTool(page, 'Annotate', 'Select');
  await clickAt(page, 400, 500);
  const handle = page.locator('[data-mark-resize="se"]');
  for (let step = 0; step < 2; step += 1) {
    await handle.focus();
    await page.keyboard.press('ArrowRight');
    const told = 'The text you are typing is not on the page yet';
    await expect(notice(page, told), `step ${step + 1} says why`).toBeVisible();
    await dismissNotice(page, told);
  }
  await editor(page).fill('');
  const frame = page.locator('[data-mark-selection]');
  const width = (await frame.boundingBox())?.width ?? 0;
  await handle.focus();
  await page.keyboard.press('ArrowRight');
  await expect.poll(async () => (await frame.boundingBox())?.width ?? 0).toBeGreaterThan(width + 1);
});

test('closing a document behind goes to the page its refused text is on', async ({ page }) => {
  await openApp(page, 'Long.pdf', labelledPdf('Long', 4));
  const number = page.getByRole('textbox', { name: 'Page number' });
  await number.fill('3');
  await number.press('Enter');
  const third = page.locator('.pdfViewer[data-active-viewer] .page[data-page-number="3"]');
  await expect(third.locator('.textLayer')).toContainText('Long 3', { timeout: 30_000 });
  await page.locator('[data-page-scroller]').focus();
  await page.keyboard.press('t');
  await expect(async () => {
    await third.click({ position: { x: 150, y: 300 } });
    await expect(editor(page)).toBeFocused({ timeout: 2000 });
  }).toPass({ timeout: 30_000 });
  await page.keyboard.type('10 → 20');
  await page.keyboard.press('Control+Enter');
  await expect(refusal(page)).toBeVisible();
  await page.locator('input[type="file"][accept*="application/pdf"]').first().setInputFiles(pdf('First'));
  await inFront(page, 'First.pdf');
  await documentButton(page, 'First.pdf').click();
  await page.getByRole('menuitem', { name: 'Close Long.pdf', exact: true }).click();
  await expect(documentButton(page, 'Long.pdf')).toBeVisible();
  await expect(editor(page)).toHaveValue('10 → 20', { timeout: 30_000 });
  await expect(editor(page)).toBeInViewport();
  await expect(number).toHaveValue('3');
});
