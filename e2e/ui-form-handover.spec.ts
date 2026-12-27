/**
 * Values typed into the form fields of the page while a rewritten document takes the place of the one on
 * screen. Most rewrites give the fields other numbers, and one field the number another one had: each value
 * has to be in the field it was typed in, on the page and in the file, whatever is drawn when.
 */

import { readFileSync } from 'node:fs';
import type { Page } from 'playwright/test';
import { openApp } from './app-helpers';
import { expect, test } from './test';
import { assemble, formValues } from './ui-form-panel-helpers';
import {
  applyForm,
  exportBytes,
  leftPanel,
  openTask,
  pageOptions,
  rightPanel,
  runCommand,
} from './ui-helpers';

test.use({ viewport: { width: 1440, height: 900 }, locale: 'en-US' });
test.describe.configure({ timeout: 120_000 });

type Values = Record<string, string>;
const NUMBERS = [1, 2, 3, 4, 5, 6] as const;

/** Six pages with the text field `p1` to `p6` on each, and an object that nothing uses before the fields. */
function sixFieldsPdf(): Uint8Array {
  const font = '<< /Font << /F1 15 0 R >> >>';
  const words = (text: string) => {
    const content = `BT /F1 18 Tf 72 780 Td (${text}) Tj ET`;
    return `<< /Length ${content.length} >>\nstream\n${content}\nendstream`;
  };
  const refs = (first: number) => NUMBERS.map((number) => `${first + number} 0 R`).join(' ');
  return assemble([
    `<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [${refs(16)}] /DR ${font} /DA (/F1 12 Tf 0 g) >> >>`,
    `<< /Type /Pages /Kids [${refs(2)}] /Count 6 >>`,
    ...NUMBERS.map(
      (number) =>
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources ${font} /Contents ${8 + number} 0 R /Annots [${16 + number} 0 R] >>`,
    ),
    ...NUMBERS.map((number) => words(`Page ${number}`)),
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '(nothing uses this)',
    ...NUMBERS.map(
      (number) =>
        `<< /Type /Annot /Subtype /Widget /FT /Tx /T (p${number}) /Rect [72 700 300 725] /F 4 /P ${2 + number} 0 R /DA (/F1 12 Tf 0 g) >>`,
    ),
  ]);
}

const drawn = (page: Page, name: string) =>
  page.locator(`.pdfViewer[data-active-viewer] input[name="${name}"]`).first();

async function goTo(page: Page, number: number): Promise<void> {
  const box = page.getByRole('textbox', { name: 'Page number' });
  await box.fill(String(number));
  await box.press('Enter');
}

/** The value each field shows, page by page as the reader comes to it. */
async function valuesOnPages(page: Page): Promise<Values> {
  const values: Values = {};
  const count = await pageOptions(page).count();
  for (let number = 1; number <= count; number += 1) {
    await goTo(page, number);
    const sheet = page.locator(`.pdfViewer[data-active-viewer] .page[data-page-number="${number}"]`);
    await expect(sheet.locator('.annotationLayer')).toBeAttached({ timeout: 30_000 });
    for (const input of await sheet.locator('.annotationLayer input').all())
      values[(await input.getAttribute('name')) ?? ''] = await input.inputValue();
  }
  return values;
}

type Where = 'in the field' | 'elsewhere';

/**
 * Has `text` typed into `name` in the moment the document on screen is replaced: its pages stay up, and the
 * new ones are not painted. Resolves with the number the field had.
 */
async function typeDuringTheChange(page: Page, name: string, text: string, where: Where): Promise<string> {
  await expect(drawn(page, name)).toBeAttached({ timeout: 30_000 });
  return page.evaluate(
    ([field, value, focus]) => {
      const old = document.querySelector<HTMLElement>('.pdfViewer[data-active-viewer]');
      const input = old?.querySelector<HTMLInputElement>(`input[name="${field}"]`);
      if (!old || !input) throw new Error(`no field ${field}`);
      for (const { dataset } of document.querySelectorAll<HTMLElement>('.pdfViewer')) delete dataset.replaced;
      old.dataset.replaced = '';
      const type = () => {
        input.focus();
        // A field that something lies over takes no keys yet.
        if (document.activeElement !== input) {
          if (input.isConnected) setTimeout(type, 5);
          return;
        }
        document.execCommand('insertText', false, value);
        if (focus === 'elsewhere') document.querySelector<HTMLElement>('[role="toolbar"] button')?.focus();
        document.body.dataset.typed = input.value;
      };
      // The old pages are taken out of the flow in the step that starts to draw the new ones.
      const watch = new MutationObserver(() => {
        if (old.style.position !== 'absolute') return;
        watch.disconnect();
        type();
      });
      watch.observe(old, { attributes: true, attributeFilter: ['style'] });
      return input.dataset.elementId ?? '';
    },
    [name, text, where] as const,
  );
}

const typed = (page: Page) =>
  expect(page.locator('body[data-typed="Ada"]')).toHaveCount(1, { timeout: 30_000 });

/** Back from the organiser, which lies over the page, while the change it started runs. */
async function toThePages(page: Page): Promise<void> {
  if ((await page.getByRole('tab', { name: 'Pages', exact: true }).getAttribute('aria-selected')) === 'true')
    await page.getByRole('tab', { name: 'Edit', exact: true }).click();
}

/** The document as a file, asked for again for as long as the change that still runs refuses it. */
async function exportSoon(page: Page): Promise<Uint8Array> {
  const file = page.waitForEvent('download', { timeout: 90_000 });
  let came = false;
  void file.then(() => {
    came = true;
  });
  await expect
    .poll(
      async () => {
        if (!came) await page.getByRole('button', { name: 'Download', exact: true }).click();
        await page.waitForTimeout(300);
        return came;
      },
      { timeout: 80_000 },
    )
    .toBe(true);
  return new Uint8Array(readFileSync(await (await file).path()));
}

/** The new pages took over from the ones that were typed on. */
const replaced = (page: Page) =>
  expect(page.locator('.pdfViewer[data-replaced] .page')).toHaveCount(0, { timeout: 60_000 });

async function select(page: Page, number: number): Promise<void> {
  await pageOptions(page)
    .nth(number - 1)
    .click();
}
const deletePages = (page: Page) => leftPanel(page).getByRole('button', { name: 'Delete pages' }).click();

async function runWithForm(
  page: Page,
  command: string,
  title: string,
  fill?: string,
): Promise<() => Promise<void>> {
  await runCommand(page, command);
  const form = rightPanel(page, title);
  await expect(form).toBeVisible({ timeout: 30_000 });
  if (fill !== undefined) await form.getByRole('textbox', { name: 'Text', exact: true }).fill(fill);
  return async () => {
    await applyForm(form);
  };
}
async function moveSecond(page: Page): Promise<() => Promise<void>> {
  await openTask(page, 'Pages');
  await page.getByRole('spinbutton', { name: 'Move to position' }).fill('6');
  return () => page.getByRole('button', { name: 'Move', exact: true }).click();
}

interface Action {
  readonly name: string;
  /** The field that is typed in, and the one that has its old number afterwards. */
  readonly field: string;
  readonly taken: string | null;
  /** Leaves the document as it is when the action starts. */
  readonly before?: (page: Page) => Promise<void>;
  /** Opens what the action needs, and resolves with what starts it. */
  readonly open: (page: Page) => Promise<() => Promise<void>>;
  readonly pages: readonly number[];
}

const undo = async (page: Page) => () => page.keyboard.press('Control+z');
const all = [1, 2, 3, 4, 5, 6];
/** Runs `open`, and waits until its result is the document on screen. */
const done =
  (open: Action['open'], count: number): ((page: Page) => Promise<void>) =>
  async (page) => {
    const start = await open(page);
    await page.evaluate(() => {
      const viewer = document.querySelector<HTMLElement>('.pdfViewer[data-active-viewer]');
      if (viewer) viewer.dataset.replaced = '';
    });
    await start();
    await toThePages(page);
    await replaced(page);
    await expect(pageOptions(page)).toHaveCount(count);
  };

const remove: Action['open'] = async (page) => () => deletePages(page);
const duplicate: Action['open'] = async (page) => () => runCommand(page, 'Duplicate');
const insert: Action['open'] = async (page) => {
  await runCommand(page, 'Insert page');
  const apply = rightPanel(page, 'Insert pages').getByRole('button', { name: 'Apply', exact: true });
  await expect(apply).toBeEnabled({ timeout: 30_000 });
  return () => apply.click();
};

const ACTIONS: readonly Action[] = [
  { name: 'Delete pages', field: 'p3', taken: 'p5', open: remove, pages: [1, 3, 4, 5, 6] },
  { name: 'Duplicate', field: 'p4', taken: 'p3', open: duplicate, pages: all },
  { name: 'Insert pages', field: 'p3', taken: null, open: insert, pages: all },
  { name: 'Move', field: 'p3', taken: null, open: moveSecond, pages: all },
  {
    name: 'Reduce file size',
    field: 'p1',
    taken: 'p2',
    open: (page) => runWithForm(page, 'Reduce file size', 'Reduce file size'),
    pages: all,
  },
  {
    name: 'Add watermark',
    field: 'p3',
    taken: null,
    open: (page) => runWithForm(page, 'Add watermark', 'Add watermark', 'MARK'),
    pages: all,
  },
  {
    name: 'the undo of Delete pages',
    field: 'p5',
    taken: 'p3',
    before: done(remove, 5),
    open: undo,
    pages: all,
  },
  {
    name: 'the undo of Duplicate',
    field: 'p3',
    taken: 'p4',
    before: done(duplicate, 7),
    open: undo,
    pages: all,
  },
  {
    name: 'the undo of Insert pages',
    field: 'p3',
    taken: null,
    before: done(insert, 7),
    open: undo,
    pages: all,
  },
  { name: 'the undo of Move', field: 'p3', taken: null, before: done(moveSecond, 6), open: undo, pages: all },
];

/** The page `name` is on, going through them. */
async function show(page: Page, name: string): Promise<void> {
  const count = await pageOptions(page).count();
  for (let number = 1; number <= count; number += 1) {
    await goTo(page, number);
    const input = page.locator(
      `.pdfViewer[data-active-viewer] .page[data-page-number="${number}"] input[name="${name}"]`,
    );
    const layer = page.locator(
      `.pdfViewer[data-active-viewer] .page[data-page-number="${number}"] .annotationLayer`,
    );
    await expect(layer).toBeAttached({ timeout: 30_000 });
    if ((await input.count()) > 0) return;
  }
  throw new Error(`no field ${name}`);
}

for (const { name, field, taken, before, open, pages } of ACTIONS)
  for (const where of ['in the field', 'elsewhere'] as const)
    test(`${name}: a value typed meanwhile stays in its field, with the focus ${where}`, async ({ page }) => {
      await openApp(page, 'six.pdf', sixFieldsPdf());
      await select(page, 2);
      await before?.(page);
      await show(page, field);
      const start = await open(page);
      const was = await typeDuringTheChange(page, field, 'Ada', where);
      if (name.startsWith('the undo')) await page.locator('[data-page-scroller]').focus();
      await start();
      await toThePages(page);
      await typed(page);
      if (where === 'in the field') await page.keyboard.type(' Lovelace');
      const wanted: Values = Object.fromEntries(pages.map((number) => [`p${number}`, '']));
      wanted[field] = where === 'in the field' ? 'Ada Lovelace' : 'Ada';
      const only = (values: Values) =>
        Object.fromEntries(Object.entries(values).filter(([key]) => key in wanted));
      expect(only(await formValues(await exportSoon(page)))).toEqual(wanted);
      await replaced(page);
      expect(only(await valuesOnPages(page))).toEqual(wanted);
      expect(only(await formValues(await exportBytes(page, 'later.pdf')))).toEqual(wanted);
      if (taken !== null) {
        await show(page, taken);
        expect(await drawn(page, taken).getAttribute('data-element-id')).toBe(was);
      }
    });

test('a value typed in a field whose page goes is in no other field', async ({ page }) => {
  await openApp(page, 'six.pdf', sixFieldsPdf());
  await select(page, 3);
  await show(page, 'p3');
  await typeDuringTheChange(page, 'p3', 'Ada', 'in the field');
  await deletePages(page);
  await typed(page);
  await replaced(page);
  const empty = { p1: '', p2: '', p4: '', p5: '', p6: '' };
  expect(await formValues(await exportBytes(page, 'gone.pdf'))).toEqual(empty);
  expect(await valuesOnPages(page)).toEqual(empty);
});

test('a value typed on a slow device, on a page that is scrolled away, is in the file at once', async ({
  page,
}) => {
  await openApp(page, 'six.pdf', sixFieldsPdf());
  await select(page, 2);
  await show(page, 'p3');
  const session = await page.context().newCDPSession(page);
  await session.send('Emulation.setCPUThrottlingRate', { rate: 6 });
  await typeDuringTheChange(page, 'p3', 'Ada', 'in the field');
  await deletePages(page);
  await typed(page);
  await page.evaluate(() => {
    const pages = document.querySelector('[data-page-scroller]') as HTMLElement;
    pages.scrollTop = pages.scrollHeight;
  });
  const wanted = { p1: '', p3: 'Ada', p4: '', p5: '', p6: '' };
  expect(await formValues(await exportSoon(page))).toEqual(wanted);
  await session.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  await replaced(page);
  expect(await valuesOnPages(page)).toEqual(wanted);
});

test('a value typed during a change is a step of its own, and in the draft', async ({ page }) => {
  await openApp(page, 'six.pdf', sixFieldsPdf());
  await select(page, 2);
  await show(page, 'p3');
  await typeDuringTheChange(page, 'p3', 'Ada', 'elsewhere');
  await deletePages(page);
  await typed(page);
  await replaced(page);
  const values = async () => formValues(await exportBytes(page, 'now.pdf'));
  const without = { p1: '', p3: '', p4: '', p5: '', p6: '' };
  await page.locator('[data-page-scroller]').focus();
  await page.keyboard.press('Control+z');
  await expect.poll(values).toEqual(without);
  await page.keyboard.press('Control+y');
  await expect.poll(values).toEqual({ ...without, p3: 'Ada' });
  // The draft is written a moment after the last change.
  await page.waitForTimeout(4000);
  await page.reload();
  await expect(pageOptions(page)).toHaveCount(5, { timeout: 60_000 });
  await show(page, 'p3');
  await expect(drawn(page, 'p3')).toHaveValue('Ada');
  expect(await values()).toEqual({ ...without, p3: 'Ada' });
});

test('Enter in a field of one line whose page is out of view adds no line break', async ({ page }) => {
  await openApp(page, 'six.pdf', sixFieldsPdf());
  await select(page, 2);
  await show(page, 'p3');
  await typeDuringTheChange(page, 'p3', 'Ada', 'in the field');
  await deletePages(page);
  await typed(page);
  await page.evaluate(() => {
    const pages = document.querySelector('[data-page-scroller]') as HTMLElement;
    pages.scrollTop = pages.scrollHeight;
  });
  await replaced(page);
  await expect(page.locator('[data-field-keys]')).toBeFocused();
  await page.keyboard.press('Enter');
  expect(await formValues(await exportSoon(page))).toMatchObject({ p3: 'Ada' });
});
