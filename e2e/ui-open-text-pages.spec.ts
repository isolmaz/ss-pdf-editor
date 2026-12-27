/**
 * The page list and the page organiser while words are being typed on the page: the first press on a
 * page both brings the words into the document and selects that page, so what comes next (a button, a
 * key, a drag) changes the page the user pointed at, and the words stay in the file.
 */

import type { Locator, Page } from 'playwright/test';
import { expect, test } from './test';
import { labelledPdf, readProducedEntry, readProducedPageTexts } from './tool-fixture';
import { withOutline } from './ui-document-helpers';
import {
  chooseTool,
  exportBytes,
  leftPanel,
  openLeftView,
  openPdf,
  openTask,
  pageOptions,
  toolButton,
} from './ui-helpers';
import { clickAt, ofSubtype, readAnnotations } from './ui-layers-helpers';
import { paragraph, field as paragraphField } from './ui-textedit-helpers';

test.use({ viewport: { width: 1440, height: 900 } });
test.describe.configure({ timeout: 180_000 });

const editor = (page: Page) => page.getByRole('textbox', { name: 'Text to add to the page', exact: true });
const card = (page: Page, number: number): Locator =>
  page
    .getByRole('listbox', { name: 'Organize pages' })
    .getByRole('option', { name: `Page ${number}`, exact: true });

/** Four pages, with words being typed in a new text box on page 1. */
async function typing(page: Page): Promise<void> {
  await openPdf(page, 'four.pdf', labelledPdf('Doc', 4));
  await chooseTool(page, 'Edit', 'Add text');
  await clickAt(page, 100, 450);
  await expect(editor(page)).toBeFocused();
  await page.keyboard.type('typed words');
}

/** The pages of the exported file in order, once there is a change to export; the words are on page 1. */
async function expectFile(page: Page, order: readonly string[]): Promise<Uint8Array> {
  const bytes = await exportBytes(page, 'out.pdf');
  const texts = await readProducedPageTexts(bytes);
  expect(texts.map((text) => /Doc \d/.exec(text)?.[0])).toEqual(order);
  const words = ofSubtype(await readAnnotations(bytes), 'FreeText');
  expect(words.map((mark) => [mark.pageIndex, mark.contents])).toEqual([
    [order.indexOf('Doc 1'), 'typed words'],
  ]);
  return bytes;
}

/** List every match of the search in the left panel. */
async function listAll(page: Page): Promise<void> {
  await page
    .getByRole('search')
    .getByRole('button', { name: /^\d+ \/ \d+/ })
    .click();
  await page.getByRole('menuitem', { name: 'List all', exact: true }).click();
}

const button = (page: Page, name: string) => leftPanel(page).getByRole('button', { name });
const quarterTurn = async (bytes: Uint8Array, index: number) => readProducedEntry(bytes, index, 'Rotate');

test('in the page list Rotate turns the page pressed while words are typed', async ({ page }) => {
  await typing(page);
  await pageOptions(page).nth(2).click();
  await expect(pageOptions(page).nth(2)).toHaveAttribute('aria-selected', 'true');
  await button(page, 'Rotate right').click();
  await expect(button(page, 'Rotate right')).toBeEnabled();
  const turned = await expectFile(page, ['Doc 1', 'Doc 2', 'Doc 3', 'Doc 4']);
  expect(await quarterTurn(turned, 2)).toBe('90');
  expect(await quarterTurn(turned, 0)).toMatch(/^0?$/);
});

const listActions: Readonly<Record<string, readonly [(page: Page) => Promise<void>, readonly string[]]>> = {
  'the Delete button': [
    async (page) => {
      await pageOptions(page).nth(2).click();
      await button(page, 'Delete pages').click();
    },
    ['Doc 1', 'Doc 2', 'Doc 4'],
  ],
  'the Delete key': [
    async (page) => {
      await pageOptions(page).nth(2).click();
      await page.keyboard.press('Delete');
    },
    ['Doc 1', 'Doc 2', 'Doc 4'],
  ],
  'Alt and an arrow': [
    async (page) => {
      await pageOptions(page).nth(2).click();
      await page.keyboard.press('Alt+ArrowUp');
    },
    ['Doc 1', 'Doc 3', 'Doc 2', 'Doc 4'],
  ],
  'a drag': [
    async (page) => {
      const target = pageOptions(page).nth(3);
      const box = await target.boundingBox();
      if (box === null) throw new Error('no thumbnail box');
      await pageOptions(page)
        .nth(1)
        .dragTo(target, { targetPosition: { x: box.width / 2, y: box.height - 4 } });
    },
    ['Doc 1', 'Doc 3', 'Doc 4', 'Doc 2'],
  ],
};

for (const [name, [act, order]] of Object.entries(listActions)) {
  test(`in the page list ${name} changes the page pressed while words are typed`, async ({ page }) => {
    await typing(page);
    await act(page);
    await expect(leftPanel(page).getByRole('button', { name: 'Rotate right' })).toBeEnabled();
    await expect.poll(async () => (await pageOptions(page).count()) === order.length).toBe(true);
    await expectFile(page, order);
  });
}

const cardActions: Readonly<Record<string, readonly [(page: Page) => Promise<void>, readonly string[]]>> = {
  'the Delete button': [
    async (page) => {
      await card(page, 3).click();
      await toolButton(page, 'Delete').click();
    },
    ['Doc 1', 'Doc 2', 'Doc 4'],
  ],
  'the Delete key': [
    async (page) => {
      await card(page, 3).click();
      await page.keyboard.press('Delete');
    },
    ['Doc 1', 'Doc 2', 'Doc 4'],
  ],
  'Alt and an arrow': [
    async (page) => {
      await card(page, 3).click();
      await page.keyboard.press('Alt+ArrowLeft');
    },
    ['Doc 1', 'Doc 3', 'Doc 2', 'Doc 4'],
  ],
  'a drag': [
    async (page) => {
      const target = card(page, 4);
      const box = await target.boundingBox();
      if (box === null) throw new Error('no card box');
      await card(page, 2).dragTo(target, { targetPosition: { x: box.width - 6, y: box.height / 2 } });
    },
    ['Doc 1', 'Doc 3', 'Doc 4', 'Doc 2'],
  ],
};

for (const [name, [act, order]] of Object.entries(cardActions)) {
  test(`in the organiser ${name} changes the page pressed after words were typed`, async ({ page }) => {
    await typing(page);
    await openTask(page, 'Pages');
    await act(page);
    await expect(toolButton(page, 'Rotate right')).toBeEnabled();
    await expect.poll(async () => (await card(page, order.length).count()) === 1).toBe(true);
    await expectFile(page, order);
  });
}

test('in the organiser Rotate turns the page pressed after words were typed', async ({ page }) => {
  await typing(page);
  await openTask(page, 'Pages');
  await card(page, 3).click();
  await toolButton(page, 'Rotate right').click();
  await expect(toolButton(page, 'Rotate right')).toBeEnabled();
  const turned = await expectFile(page, ['Doc 1', 'Doc 2', 'Doc 3', 'Doc 4']);
  expect(await quarterTurn(turned, 2)).toBe('90');
  expect(await quarterTurn(turned, 0)).toMatch(/^0?$/);
});

test('in the outline and the search results the first press while words are typed goes to the page', async ({
  page,
}) => {
  await openPdf(
    page,
    'book.pdf',
    await withOutline(labelledPdf('Doc', 4), [
      { title: 'First', page: 1 },
      { title: 'Third', page: 3 },
    ]),
  );
  const number = page.getByRole('textbox', { name: 'Page number' });
  const type = async (y: number) => {
    await clickAt(page, 100, y);
    await expect(editor(page)).toBeFocused();
    await page.keyboard.type('typed words');
  };
  await openLeftView(page, 'Outline');
  await chooseTool(page, 'Edit', 'Add text');
  await type(450);
  await leftPanel(page).getByRole('button', { name: 'Third' }).click();
  await expect(number).toHaveValue('3');
  await expect(editor(page)).toHaveCount(0);

  await number.fill('1');
  await number.press('Enter');
  await page.keyboard.press('Control+f');
  await page.getByRole('search').getByRole('textbox', { name: 'Find in document' }).fill('Doc');
  await listAll(page);
  const results = page.getByRole('list', { name: 'Results' }).getByRole('button');
  await expect(results).toHaveCount(4);
  // The tool is still chosen; the place is beside the words typed before, not on them.
  await type(600);
  await results.nth(3).click();
  await expect(number).toHaveValue('4');
  await expect(editor(page)).toHaveCount(0);
});

test('with a paragraph open the page pressed is the one deleted, and the paragraph keeps its words', async ({
  page,
}) => {
  await openPdf(page, 'four.pdf', labelledPdf('Doc', 4));
  await chooseTool(page, 'Edit', 'Edit text');
  await paragraph(page, 'Doc 1').click();
  await paragraphField(page).fill('Typed');
  await pageOptions(page).nth(2).click();
  await button(page, 'Delete pages').click();
  await expect(pageOptions(page)).toHaveCount(3);
  const texts = await readProducedPageTexts(await exportBytes(page, 'paragraph.pdf'));
  expect(texts.map((text) => text.trim())).toEqual(['Typed', 'Doc 2', 'Doc 4']);
});
