import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Page } from 'playwright/test';
import { notice, rotateButton } from './app-helpers';
import { makeSignerContainer, readSignature, SIGNER } from './signer-fixture';
import { expect, test } from './test';
import { readProducedPageTexts, readProducedPdf, toolFixturePdf } from './tool-fixture';
import {
  applyForm,
  chooseTool,
  exportBytes,
  leftPanel,
  menuButton,
  menuEntry,
  menuItem,
  openPdf,
  openTask,
  runCommand,
  toolButton,
} from './ui-helpers';

/**
 * Keyboard history, the status bar without a document, reading mode, presentation mode, the update
 * notice, certificate signatures, and the view and settings commands with their reasons.
 */

test.use({ viewport: { width: 1440, height: 900 } });

/** The page list beside the page. */
const thumbs = (page: Page) => leftPanel(page).getByRole('option');

test('two Ctrl+Z presses sent back to back undo two steps', async ({ page }) => {
  await openPdf(page, 'undo.pdf', toolFixturePdf());
  for (const count of [3, 4]) {
    await thumbs(page).first().click();
    await runCommand(page, 'Duplicate');
    await expect(thumbs(page)).toHaveCount(count);
    // The tool belongs to the Pages task, whose cards lie over the page list.
    await openTask(page, 'Edit');
  }
  await expect(notice(page, 'duplicated')).toBeVisible();

  // No wait for the first undo's notice: the second press lands while it is in flight.
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  await expect(thumbs(page)).toHaveCount(2);
});

test('the status bar shows no zoom once the document is closed', async ({ page }) => {
  await openPdf(page, 'close.pdf', toolFixturePdf());
  const bar = page.getByRole('region', { name: 'Status bar' });
  await expect(bar.getByText(/\d+%/).first()).toBeVisible();
  await runCommand(page, 'Close document');
  // The start screen is back, with no document open.
  await expect(page.getByRole('heading', { name: 'Recent files' })).toBeVisible();
  await expect(bar).toHaveCount(0);
  await expect(page.getByText(/\d+%/)).toHaveCount(0);
});

test('reading mode shows the page text, pages with the keyboard and closes with Escape', async ({ page }) => {
  await openPdf(page, 'read.pdf', toolFixturePdf());
  await page.keyboard.press('F9');
  const pane = page.getByRole('region', { name: 'Reading mode' });
  await expect(pane).toBeVisible();
  await expect(pane.getByText('Page 1', { exact: true })).toBeVisible();
  await expect(pane.getByText('Fixture line one reads clearly')).toBeVisible();

  await page.keyboard.press('ArrowRight');
  await expect(pane.getByText('Page 2', { exact: true })).toBeVisible();
  await expect(pane.getByText('Second page anchor line')).toBeVisible();
  await expect(pane.getByText('Fixture line one')).toBeHidden();
  await page.keyboard.press('PageUp');
  await expect(pane.getByText('Page 1', { exact: true })).toBeVisible();
  await pane.getByRole('button', { name: 'Go to page 2' }).click();
  await expect(pane.getByText('Page 2', { exact: true })).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(pane).toBeHidden();
  // The viewer behind the pane followed the reader to page 2.
  await expect(page.getByLabel('Page number')).toHaveValue('2');
});

test('presentation mode shows one page full screen, pages with the keyboard and leaves with Escape', async ({
  page,
}) => {
  await openPdf(page, 'present.pdf', toolFixturePdf());
  const fullscreen = () => page.evaluate(() => document.fullscreenElement !== null);
  const topPage = () =>
    page.evaluate(() => {
      const container = document.querySelector('.pdfViewer[data-active-viewer]')?.parentElement;
      const pages = [...document.querySelectorAll('.pdfViewer[data-active-viewer] .page')];
      if (!container) return -1;
      const top = container.getBoundingClientRect().top;
      return pages.findIndex((p) => Math.abs(p.getBoundingClientRect().top - top) < 40);
    });
  await menuItem(page, 'View', 'Full screen');
  await expect.poll(fullscreen).toBe(true);
  await expect(page.locator('.pdfPresentationMode')).toHaveCount(1);
  await expect.poll(topPage).toBe(0);

  await page.keyboard.press('ArrowRight');
  await expect.poll(topPage).toBe(1);
  await page.keyboard.press('Home');
  await expect.poll(topPage).toBe(0);
  await page.keyboard.press('End');
  await expect.poll(topPage).toBe(1);

  await page.keyboard.press('Escape');
  await expect.poll(fullscreen).toBe(false);
  await expect(page.locator('.pdfPresentationMode')).toHaveCount(0);
});

/**
 * The preview server, fronted by a second origin that can ship "a new release": once
 * `release()` is called it serves `/sw.js` with extra bytes, which is all a deploy is to the
 * browser. Playwright's own routing cannot stand in for this: a worker's script fetch (and its
 * periodic update check) never passes through `page.route`.
 */
async function deployableOrigin(upstream: string): Promise<{
  readonly origin: string;
  readonly release: () => void;
  readonly close: () => Promise<void>;
}> {
  let released = false;
  const server = createServer((request, response) => {
    void (async () => {
      const answer = await fetch(new URL(request.url ?? '/', upstream), {
        headers: { accept: request.headers.accept ?? '*/*' },
      });
      const headers = Object.fromEntries(
        [...answer.headers].filter(
          ([name]) => !['content-length', 'content-encoding', 'transfer-encoding'].includes(name),
        ),
      );
      let body = Buffer.from(await answer.arrayBuffer());
      if (released && new URL(request.url ?? '/', upstream).pathname === '/sw.js') {
        body = Buffer.concat([body, Buffer.from('\n// release 2\n')]);
      }
      response.writeHead(answer.status, headers);
      response.end(body);
    })();
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://localhost:${port}`,
    release: () => {
      released = true;
    },
    close: () => new Promise<void>((done) => server.close(() => done())),
  };
}

test('a new release raises the update banner; Refresh activates its worker and reloads the page', {
  tag: '@service-worker',
}, async ({ page, baseURL }) => {
  const site = await deployableOrigin(baseURL ?? 'http://localhost:4178');
  try {
    await page.goto(`${site.origin}/editor/`);
    await page.waitForFunction(() => navigator.serviceWorker?.controller !== null, undefined, {
      timeout: 30_000,
    });
    const banner = page.getByRole('status').filter({ hasText: 'A new update is available' });
    await expect(banner).toBeHidden();
    await page.evaluate(() => {
      (window as unknown as { loadedBeforeUpdate: boolean }).loadedBeforeUpdate = true;
    });

    site.release();
    await page.evaluate(async () => {
      await (await navigator.serviceWorker.getRegistration('/editor/'))?.update();
    });
    await expect(banner).toBeVisible({ timeout: 30_000 });

    // Accepting: the waiting worker takes over and the page reloads onto it, so the marker
    // set before the update is gone and nothing is left waiting.
    await banner.getByRole('button', { name: 'Refresh' }).click();
    await page.waitForFunction(() => !('loadedBeforeUpdate' in window), undefined, { timeout: 30_000 });
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
    await expect(banner).toBeHidden();
    expect(
      await page.evaluate(async () => {
        const registration = await navigator.serviceWorker.getRegistration('/editor/');
        return { waiting: registration?.waiting ?? null, active: registration?.active?.state };
      }),
    ).toEqual({ waiting: null, active: 'activated' });
  } finally {
    // The page goes first: left alive, it idle-warms lazy chunks from an origin that is
    // closing, and the worker answers those 503 (see `closeSite` in web-shell.spec.ts).
    await page.close();
    await site.close();
  }
});

/** Sign the open document with a fresh identity; the stamp goes bottom right. */
async function signOpenDocument(page: Page, dir: string): Promise<void> {
  const container = makeSignerContainer(dir);
  await chooseTool(page, 'Fill and sign', 'Sign with certificate');
  const form = page.getByRole('region', { name: 'Sign with certificate' });
  await form.locator('input[type="file"]').setInputFiles(container);
  await form.getByRole('textbox', { name: 'PKCS#12 password' }).fill(SIGNER.password);
  await applyForm(form, 'Sign');
  await expect(notice(page, `Signature applied (${SIGNER.commonName})`)).toBeVisible({ timeout: 60_000 });
}

/** How many pixels of the first page's canvas, inside a page-space box, are not white. */
const inkIn = (page: Page, box: readonly [number, number, number, number]) =>
  page.evaluate(([x0, y0, x1, y1]) => {
    const canvas = document.querySelector<HTMLCanvasElement>('.pdfViewer[data-active-viewer] .page canvas');
    const context = canvas?.getContext('2d');
    if (!canvas || !context) return -1;
    const [sx, sy] = [canvas.width / 595, canvas.height / 842];
    const { data } = context.getImageData(x0 * sx, (842 - y1) * sy, (x1 - x0) * sx, (y1 - y0) * sy);
    let ink = 0;
    for (let at = 0; at < data.length; at += 4) if ((data[at] ?? 255) < 200) ink += 1;
    return ink;
  }, box);

// The default stamp: 200 x 60 pt, 24 pt in from the bottom-right corner of the page box.
const STAMP_BOX = [371, 24, 571, 84] as const;

test('signing stamps the page and writes a signature that an independent verifier accepts', async ({
  page,
}) => {
  const dir = test.info().outputPath('signer');
  await openPdf(page, 'sign.pdf', toolFixturePdf());
  expect(await inkIn(page, STAMP_BOX)).toBe(0);
  await signOpenDocument(page, dir);

  // The stamp is on the page, and the status bar says the document carries a signature.
  await expect.poll(() => inkIn(page, STAMP_BOX)).toBeGreaterThan(0);
  await expect(page.getByRole('region', { name: 'Status bar' }).getByText('Signatures: 1')).toBeVisible();

  // Exporting the file the signing just wrote is not a change to it: no warning, and the
  // bytes are the signed ones.
  const bytes = await exportBytes(page, 'signed.pdf');
  const signature = readSignature(bytes, dir);
  expect(signature?.coversWholeFile).toBe(true);
  expect(signature?.verifies).toBe(true);
  const produced = await readProducedPdf(bytes);
  const widget = produced.annotations.find(
    (mark) =>
      mark.subtype === 'Widget' && mark.pageIndex === 0 && mark.rect.length === 4 && mark.rect[2] === 571,
  );
  expect(widget?.rect).toEqual([371, 24, 571, 84]);
  const texts = await readProducedPageTexts(bytes);
  expect(texts[0]).toContain('Fixture line one reads clearly');
});

test('editing after signing warns before the save, and saving anyway breaks the signature', async ({
  page,
}) => {
  const dir = test.info().outputPath('signer');
  await openPdf(page, 'resign.pdf', toolFixturePdf());
  await signOpenDocument(page, dir);
  await rotateButton(page).click();
  await expect(notice(page, '1 page(s) rotated')).toBeVisible();

  await page.getByRole('button', { name: 'Download', exact: true }).click();
  const warning = page.getByRole('dialog', { name: 'Saving will invalidate existing signature' });
  await expect(warning).toBeVisible();
  await expect(warning).toContainText(SIGNER.commonName);
  await warning.getByRole('button', { name: 'Cancel' }).click();
  await expect(warning).toBeHidden();

  const download = page.waitForEvent('download', { timeout: 120_000 });
  await page.getByRole('button', { name: 'Download', exact: true }).click();
  await page.getByRole('button', { name: 'Save anyway' }).click();
  const path = test.info().outputPath('broken.pdf');
  await (await download).saveAs(path);
  const signature = readSignature(new Uint8Array(readFileSync(path)), dir);
  expect(signature?.verifies).toBe(false);
});

test('view and settings commands act and are named in the interface language', async ({ page }) => {
  await openPdf(page, 'menus.pdf', toolFixturePdf());
  // The interface follows the browser's English, and so does the document's language.
  expect(await page.evaluate(() => document.documentElement.lang)).toBe('en');
  const pageWidth = () =>
    page.evaluate(
      () =>
        document.querySelector('.pdfViewer[data-active-viewer] .page')?.getBoundingClientRect().width ?? 0,
    );

  // Two-page spread puts both pages of the fixture side by side; single page undoes it.
  const tops = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('.pdfViewer[data-active-viewer] .page')].map((p) =>
        Math.round(p.getBoundingClientRect().top),
      ),
    );
  await menuItem(page, 'View', 'Two pages');
  await expect.poll(async () => new Set(await tops()).size).toBe(1);
  await menuItem(page, 'View', 'Single page');
  await expect.poll(async () => new Set(await tops()).size).toBe(2);

  // Fit page shrinks the page so the whole of it is in view.
  await page.getByRole('button', { name: 'Fit width', exact: true }).click();
  const wide = await pageWidth();
  await page.getByRole('button', { name: 'Fit page', exact: true }).click();
  await expect.poll(pageWidth).toBeLessThan(wide);

  // The magnifier's lens control is in the interface language.
  await menuItem(page, 'View', 'Magnifier');
  await expect(page.getByText('Magnifier', { exact: true })).toBeVisible();
  await menuItem(page, 'View', 'Magnifier');

  // The dark theme reaches the document element, then the light one takes it back.
  await menuItem(page, 'Settings and help', 'Dark theme');
  await expect(page.locator('html')).toHaveAttribute('data-mode', 'dark');
  await menuItem(page, 'Settings and help', 'Light theme');
  await expect(page.locator('html')).not.toHaveAttribute('data-mode', 'dark');

  // The batch dialog opens in the interface language.
  await runCommand(page, 'Batch processing');
  await expect(page.getByRole('dialog', { name: 'Batch operations' })).toBeVisible();
});

test('every task is on screen from the start, and a tool that cannot be used says why where it stands', async ({
  page,
}) => {
  await openPdf(page, 'sections.pdf', toolFixturePdf());
  // No mode hides a task: all six are there for a document that was just opened.
  const tabs = page.getByRole('tablist', { name: 'Tasks' }).getByRole('tab');
  await expect(tabs).toHaveCount(6);
  for (const [index, task] of [
    'Edit',
    'Annotate',
    'Pages',
    'Fill and sign',
    'Redact and protect',
    'Document tools',
  ].entries())
    await expect(tabs.nth(index)).toHaveAccessibleName(task);

  // A button of the top bar.
  const undo = page.getByRole('button', { name: 'Undo', exact: true });
  await expect(undo).toHaveAttribute('aria-disabled', 'true');
  await expect(undo).toHaveAttribute('title', 'Nothing to undo.');

  // A tool of the "More" list; one that can be used says what it does.
  await openTask(page, 'Fill and sign');
  await toolButton(page, 'More').click();
  const xfa = menuEntry(page, /^Remove XFA/);
  await expect(xfa).toBeDisabled();
  await expect(xfa).toHaveAttribute('aria-description', 'This document has no XFA form.');
  const data = menuEntry(page, /^Form data/);
  await expect(data).toBeEnabled();
  await expect(data).toHaveAttribute(
    'aria-description',
    'Save the answers to a file or load them into the form.',
  );
  await page.keyboard.press('Escape');

  // An entry of the document menu that can be used gives no reason.
  await menuButton(page, 'Document').click();
  const rename = menuEntry(page, /^Rename/);
  await expect(rename).toBeEnabled();
  await expect(rename).not.toHaveAttribute('aria-description');
  await page.keyboard.press('Escape');

  // A row of the library: nothing is selected, so deleting a mark says what to do first.
  await page.keyboard.press('Control+k');
  const library = page.getByRole('dialog');
  await library.getByRole('combobox').fill('Delete selected mark');
  await expect(library.getByRole('option', { name: /Delete selected mark/ })).toContainText(
    'Select a mark first.',
  );
  await page.keyboard.press('Escape');

  // The settings menu is ruled off into the settings, the theme and the help.
  await menuButton(page, 'Settings and help').click();
  await expect(page.getByRole('menu').getByRole('separator')).toHaveCount(2);
});
