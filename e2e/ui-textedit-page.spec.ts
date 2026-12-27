/**
 * Typing in a paragraph on the page itself: where the field lies, what the keyboard does in it, and
 * the ways out of it. pdf.js's own text layer is the referee for where the words are drawn.
 */

import type { Locator, Page } from 'playwright/test';
import { expect, test } from './test';
import { labelledPdf, readProducedPageTexts } from './tool-fixture';
import { turnedPdf } from './ui-side-panel-fixture';
import { runsPdf } from './ui-text-runs-helpers';
import { downloaded, field, openForText, paragraph, savedFont, settings } from './ui-textedit-helpers';

test.use({ viewport: { width: 1440, height: 900 }, locale: 'en-US' });
test.describe.configure({ timeout: 150_000 });

const TURKISH = 'Ağaç, şişe ve ılık İzmir: öğün, üzüm, çay';
const lines = (...texts: string[]) => runsPdf(texts.map((text, at) => ({ text, x: 72, y: 700 - at * 60 })));
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const boxOf = async (locator: Locator) => {
  const box = await locator.boundingBox();
  if (box === null) throw new Error('not on screen');
  return box;
};

test('without a mouse: a paragraph is reached, rewritten in Turkish, undone, redone and found in the file', async ({
  page,
}) => {
  await openForText(page, lines('First words', 'Second words'));
  await page.locator('[data-page-scroller]').focus();
  const second = paragraph(page, 'Second words');
  for (let presses = 0; presses < 20; presses += 1) {
    if (await second.evaluate((element) => element === document.activeElement)) break;
    await page.keyboard.press('Tab');
  }
  await expect(second).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(field(page)).toBeFocused();
  await page.keyboard.press('Control+a');
  await page.keyboard.type(TURKISH);
  await expect(field(page)).toHaveValue(TURKISH);
  await page.keyboard.press('Control+Enter');
  await expect(paragraph(page, TURKISH)).toBeVisible({ timeout: 60_000 });
  await expect(paragraph(page, 'First words')).toBeVisible();

  await button(page, 'Undo').first().click();
  await expect(second).toBeVisible({ timeout: 60_000 });
  // One step: nothing is left to undo.
  await expect(button(page, 'Undo').first()).toBeDisabled();
  await button(page, 'Redo').click();
  await expect(paragraph(page, TURKISH)).toBeVisible({ timeout: 60_000 });

  const bytes = await downloaded(page);
  expect((await readProducedPageTexts(bytes))[0]?.replace(/\s+/g, ' ')).toContain(TURKISH);
  await openForText(page, bytes);
  await paragraph(page, TURKISH).click();
  await expect(field(page)).toBeFocused();
  expect((await field(page).inputValue()).replace(/\s+/g, ' ')).toBe(TURKISH);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+f');
  await page.keyboard.type('İzmir');
  await expect(page.locator('.textLayer .highlight').first()).toHaveText('İzmir');
});

const UPRIGHT_AFTER = 'This paragraph is in italics; applying the change writes it upright.';

/** The look on screen of each face the writer embeds, by the name it has in a file. */
const FACES = [
  { name: /^[A-Z]{6}\+noto-sans$/, weight: '400' },
  { name: /^[A-Z]{6}\+noto-sans-semibold$/, weight: '600' },
] as const;

for (const { font, italic } of [
  { font: 'Helvetica', italic: false },
  { font: 'Helvetica-Oblique', italic: true },
  { font: 'Helvetica-Bold', italic: false },
  { font: 'Times-BoldItalic', italic: true },
]) {
  test(`words in ${font} are typed in the face they are saved in`, async ({ page }) => {
    await openForText(page, runsPdf([{ text: 'Some words to change', x: 72, y: 700 }], font));
    await paragraph(page, 'Some words to change').click();
    await expect(settings(page).getByText(UPRIGHT_AFTER)).toHaveCount(italic ? 1 : 0);
    await field(page).fill('Words that are saved');
    const typed = await field(page).evaluate((element) => {
      const { fontFamily, fontStyle, fontWeight } = getComputedStyle(element);
      return { fontFamily, fontStyle, fontWeight };
    });
    await page.keyboard.press('Control+Enter');
    await expect(paragraph(page, 'Words that are saved')).toBeVisible({ timeout: 60_000 });

    const saved = await savedFont(await downloaded(page), 'Words that are saved');
    const face = FACES.find(({ name }) => name.test(saved.name));
    expect(face, saved.name).toBeDefined();
    expect(typed.fontFamily).toMatch(/^"Pdf Noto Sans"/);
    expect(typed.fontWeight).toBe(face?.weight);
    expect(typed.fontStyle).toBe(saved.style);
  });
}

test('the field lies on the words at every zoom, and the words land where they were typed', async ({
  page,
}) => {
  await openForText(page, lines('Some words to change', 'Other words'));
  const words = page.locator('.pdfViewer[data-active-viewer] .textLayer span', {
    hasText: 'Some words to change',
  });
  for (const zoom of ['Control+0', 'Control+Minus', 'Control+Equal', 'Control+Equal', 'Control+Equal']) {
    await page.keyboard.press(zoom);
    await expect(async () => {
      await paragraph(page, 'Some words to change').click({ timeout: 2000 });
      const [drawn, typed] = [await boxOf(words), await boxOf(field(page))];
      expect(Math.abs(typed.x - drawn.x), zoom).toBeLessThan(3);
      expect(Math.abs(typed.y + typed.height / 2 - (drawn.y + drawn.height / 2)), zoom).toBeLessThan(4);
    }).toPass({ timeout: 15_000 });
    await page.keyboard.press('Escape');
  }

  await paragraph(page, 'Some words to change').click();
  await field(page).fill(
    'Some words that are longer than the ones before and take a second line of the page',
  );
  const typed = await boxOf(field(page));
  const shown = await field(page).evaluate((element) => getComputedStyle(element).lineHeight);
  const rows = Math.round(typed.height / Number.parseFloat(shown));
  expect(rows).toBeGreaterThan(1);
  await page.keyboard.press('Control+Enter');
  const written = page.locator('[data-text-block][data-block-text^="Some words that are longer"]');
  await expect(written).toBeVisible({ timeout: 60_000 });
  const text = (await written.getAttribute('data-block-text')) ?? '';
  expect(text.split('\n')).toHaveLength(rows);
  const placed = await boxOf(written);
  expect(Math.abs(placed.x - typed.x)).toBeLessThan(3);
  expect(Math.abs(placed.width - typed.width)).toBeLessThan(typed.width * 0.1);
});

for (const rotate of [90, 180, 270] as const) {
  test(`the field is turned with a cropped page turned by ${rotate}`, async ({ page }) => {
    await openForText(page, turnedPdf([{ rotate, crop: [50, 300, 500, 750] }]));
    const text = 'Confidential number 4711 on page 1';
    const drawn = await boxOf(page.locator('.pdfViewer[data-active-viewer] .textLayer span').first());
    await paragraph(page, text).click();
    await expect(field(page)).toBeFocused();
    await expect(async () => {
      const words = await boxOf(page.locator('.pdfViewer[data-active-viewer] .textLayer span').first());
      const typed = await boxOf(field(page));
      expect(typed.height > typed.width).toBe(rotate !== 180);
      expect(Math.abs(typed.x + typed.width / 2 - (words.x + words.width / 2))).toBeLessThan(25);
      expect(Math.abs(typed.y + typed.height / 2 - (words.y + words.height / 2))).toBeLessThan(25);
    }).toPass({ timeout: 10_000 });
    expect(drawn.height > drawn.width).toBe(rotate !== 180);
    await field(page).fill('Turned words');
    await page.keyboard.press('Control+Enter');
    await expect(paragraph(page, 'Turned words')).toBeVisible({ timeout: 60_000 });
    expect((await readProducedPageTexts(await downloaded(page)))[0]).toContain('Turned words');
  });
}

test('the caret stands where the paragraph was clicked, in a 2 px frame clear of the words', async ({
  page,
}) => {
  await openForText(page, labelledPdf('Original', 1));
  const box = await boxOf(paragraph(page, 'Original 1'));
  await page.mouse.click(box.x + box.width * 0.5, box.y + box.height / 2);
  const caret = await field(page).evaluate((element) => (element as HTMLTextAreaElement).selectionStart);
  expect(caret).toBeGreaterThan(3);
  expect(caret).toBeLessThan(7);
  await expect(field(page)).toHaveCSS('outline-width', '2px');
  await expect(field(page)).toHaveCSS('outline-offset', '4px');
});

test('Escape gives the paragraph back, and "Restore" the typed text; a click outside applies once', async ({
  page,
}) => {
  await openForText(page, lines('First words', 'Second words'));
  const undo = button(page, 'Undo').first();
  await paragraph(page, 'First words').click();
  await field(page).fill('Typed words');
  await page.keyboard.press('Escape');
  await expect(field(page)).toHaveCount(0);
  await expect(paragraph(page, 'First words')).toBeFocused();
  await expect(page.getByText('Text change discarded.')).toBeVisible();
  await button(page, 'Restore').click();
  await expect(field(page)).toHaveValue('Typed words');
  await expect(undo).toBeDisabled();

  const sheet = await boxOf(page.locator('.pdfViewer[data-active-viewer] .page').first());
  const beside = () => page.mouse.click(sheet.x + sheet.width / 2, sheet.y + 20);
  await beside();
  await expect(paragraph(page, 'Typed words')).toBeVisible({ timeout: 60_000 });
  await expect(field(page)).toHaveCount(0);
  await undo.click();
  await expect(paragraph(page, 'First words')).toBeVisible({ timeout: 60_000 });
  await expect(undo).toBeDisabled();

  // A paragraph that was only looked at leaves no step.
  await paragraph(page, 'First words').click();
  await expect(field(page)).toBeFocused();
  await beside();
  await expect(field(page)).toHaveCount(0);
  await expect(undo).toBeDisabled();
});

test('text that is still in its field is in the file that is downloaded', async ({ page }) => {
  await openForText(page, lines('First words'));
  await paragraph(page, 'First words').click();
  await field(page).fill('Typed and not applied');
  const [text] = await readProducedPageTexts(await downloaded(page));
  expect(text?.replace(/\s+/g, ' ')).toContain('Typed and not applied');
});

test('what an input method composes is typed into the paragraph', async ({ page }) => {
  await openForText(page, lines('First words'));
  await paragraph(page, 'First words').click();
  await expect(field(page)).toBeFocused();
  await page.keyboard.press('Control+a');
  const input = await page.context().newCDPSession(page);
  await input.send('Input.imeSetComposition', { text: 'に', selectionStart: 1, selectionEnd: 1 });
  await input.send('Input.imeSetComposition', { text: 'ğü', selectionStart: 2, selectionEnd: 2 });
  await input.send('Input.insertText', { text: 'ğün' });
  await expect(field(page)).toHaveValue('ğün');
  await page.keyboard.press('Control+Enter');
  await expect(paragraph(page, 'ğün')).toBeVisible({ timeout: 60_000 });
});

test('a paragraph is deleted from its settings, and comes back with one undo', async ({ page }) => {
  await openForText(page, lines('First words', 'Second words'));
  await paragraph(page, 'First words').click();
  await settings(page).getByRole('button', { name: 'Delete paragraph' }).click();
  await expect(page.getByText('Paragraph deleted.')).toBeVisible({ timeout: 60_000 });
  await expect(paragraph(page, 'Second words')).toBeVisible({ timeout: 60_000 });
  await expect(paragraph(page, 'First words')).toHaveCount(0);
  await button(page, 'Undo').first().click();
  await expect(paragraph(page, 'First words')).toBeVisible({ timeout: 60_000 });
});

test('text with letters the face lacks stays in its field, with what to do about it', async ({ page }) => {
  await openForText(page, lines('First words'));
  await paragraph(page, 'First words').click();
  await field(page).fill('日本 words');
  await page.keyboard.press('Control+Enter');
  await expect(page.getByRole('alert').filter({ hasText: '日' })).toBeVisible({ timeout: 60_000 });
  await expect(field(page)).toHaveValue('日本 words');
  await expect(button(page, 'Undo').first()).toBeDisabled();
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test('the sheet says that slanted words are written upright', async ({ page }) => {
    await openForText(page, runsPdf([{ text: 'Slanted words', x: 72, y: 700 }], 'Helvetica-Oblique'));
    await paragraph(page, 'Slanted words').click();
    const strip = page.getByRole('region', { name: 'Tool settings' });
    await strip.getByRole('button', { name: 'Settings' }).click();
    await expect(page.getByRole('dialog', { name: 'Paragraph' }).getByText(UPRIGHT_AFTER)).toBeVisible();
  });

  test('the strip holds the ways out, the sheet the settings, and the keyboard does not cover the text', async ({
    page,
  }) => {
    await openForText(page, lines('First words', '', '', '', '', '', '', '', '', 'Last words'));
    await paragraph(page, 'Last words').click();
    await expect(field(page)).toBeFocused();
    const strip = page.getByRole('region', { name: 'Tool settings' });
    await expect(strip.getByText('Paragraph')).toBeVisible();

    // The part of the window a keyboard leaves, as a phone's browser reports it.
    await page.evaluate(() => {
      const view = window.visualViewport as VisualViewport;
      Object.defineProperty(view, 'height', { configurable: true, value: 504 });
      view.dispatchEvent(new Event('resize'));
    });
    await expect(async () => {
      const [text, bar] = [await boxOf(field(page)), await boxOf(strip)];
      expect(bar.y + bar.height).toBeLessThanOrEqual(504);
      expect(text.y + text.height).toBeLessThanOrEqual(bar.y);
    }).toPass({ timeout: 5000 });

    await field(page).fill('Typed words');
    await strip.getByRole('button', { name: 'Settings' }).click();
    const sheet = page.getByRole('dialog', { name: 'Paragraph' });
    await sheet.getByRole('button', { name: 'Center' }).click();
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
    await expect(field(page)).toHaveValue('Typed words');
    await expect(field(page)).toHaveCSS('text-align', 'center');
    await strip.getByRole('button', { name: 'Apply' }).click();
    await expect(paragraph(page, 'Typed words')).toBeVisible({ timeout: 60_000 });
    await expect(paragraph(page, 'Last words')).toHaveCount(0);
  });
});
