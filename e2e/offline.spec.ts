import { readdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { Locator, Page } from 'playwright/test';
import { exportBytes, notice, openApp, rotateCurrentPage, runTool, startScreen } from './app-helpers';
import { openSettings } from './settings';
import { expect, test } from './test';
import {
  labelledPdf,
  readProducedEntry,
  readProducedPageTexts,
  scannedPdf,
  textNotePdf,
  toolFixturePdf,
} from './tool-fixture';
import { applyForm, chooseTool, finishRun, openLastReport } from './ui-helpers';
import { clickAt } from './ui-layers-helpers';
import { dynamicXfaPdf } from './ui-xfa-helpers';

/** Every script and style the build put under `/editor/assets/` — what the editor can load. */
const BUILT_CHUNKS = readdirSync(fileURLToPath(new URL('../dist/editor/assets/', import.meta.url)))
  .filter((name) => !name.endsWith('.map'))
  .map((name) => `/editor/assets/${name}`);

/** Wait for the worker to control the page, then open Settings → Offline use. */
async function openOfflineSettings(page: Page): Promise<Locator> {
  // Registration waits for an idle moment and the install fetches the shell: both stretch on a
  // busy machine, so the wait is generous and costs nothing when the worker is quick.
  await page.waitForFunction(() => navigator.serviceWorker?.controller !== null, undefined, {
    timeout: 120_000,
  });
  return await openSettings(page);
}

/** What the status check says once everything offline editing needs is on the device. */
const READY = /^The editor is ready for offline use\./;

/** Settings → Prepare, as a first-visit user does: the worker fetches, then says how many files. */
async function prepare(page: Page, settings: Locator, button = 'Prepare'): Promise<void> {
  await settings.getByRole('button', { name: button, exact: true }).click();
  await expect(notice(page, /^\d+ file\(s\) prepared for offline use\./)).toBeVisible({ timeout: 180_000 });
}

/**
 * What the page asks the service worker the way the shell does (`apps/web/src/offline.ts`): a message with a reply
 * port. `PREPARE_PACKAGE` names capabilities of the build's manifest; `CHECK_READINESS` asks what the cache holds.
 */
const askWorker = <Reply>(page: Page, message: Record<string, unknown>): Promise<Reply> =>
  page.evaluate(
    (payload) =>
      new Promise<Reply>((resolve, reject) => {
        const worker = navigator.serviceWorker.controller;
        if (worker === null) {
          reject(new Error('no service worker controls the page'));
          return;
        }
        const channel = new MessageChannel();
        channel.port1.onmessage = (event: MessageEvent<Reply>) => resolve(event.data);
        worker.postMessage(payload, [channel.port2]);
      }),
    message,
  );

/** The worker's answer to `CHECK_READINESS`: for each capability, whether the cache holds all of it. */
interface Readiness {
  readonly capabilities: Record<string, { readonly ready: boolean; readonly missing: string[] }>;
}

/** What the editor stores by itself after the first load. */
const AUTOMATIC = ['core', 'app', 'pdfjs', 'mupdf', 'fonts'];

/** Wait until the worker's cache holds all of the automatic copy. The user is told nothing about it. */
async function automaticCopy(page: Page): Promise<void> {
  await page.waitForFunction(() => navigator.serviceWorker?.controller !== null, undefined, {
    timeout: 120_000,
  });
  await expect
    .poll(
      async () => {
        const { capabilities } = await askWorker<Readiness>(page, { type: 'CHECK_READINESS' });
        return AUTOMATIC.filter((name) => capabilities[name]?.ready !== true);
      },
      { timeout: 180_000 },
    )
    .toEqual([]);
}

/** The lines of the scanned page OCR has to read back with the network off. */
const SCAN_LINES = ['Invoice 2041', 'Total 318.40', 'Payment due Friday'] as const;

/** The OCR form, opened through the tool library (the same steps `ocr.spec.ts` takes online). */
const ocrForm = (page: Page): Locator => page.getByRole('region', { name: /Metin tanıma|Text recognition/ });

async function openOcrForm(page: Page): Promise<void> {
  await page.keyboard.press('Control+k');
  const input = page.getByPlaceholder(/^Araç|^Find a tool/);
  await expect(input).toBeVisible({ timeout: 10_000 });
  await input.fill('OCR');
  await expect(page.getByRole('option', { name: /Metin tanıma|Text recognition/ }).first()).toBeVisible({
    timeout: 10_000,
  });
  await page.keyboard.press('Enter');
  await expect(ocrForm(page)).toBeVisible({ timeout: 15_000 });
}

/**
 * An origin of its own in front of the preview server, which a test can stop, break and deploy to.
 * A worker's own requests never pass through Playwright's routing.
 */
async function ownOrigin(upstream: string) {
  const requested: string[] = [];
  const givenUp: string[] = [];
  let afterWorker: (() => void) | null = null;
  let release: { readonly from: string; readonly to: string } | null = null;
  let stuck: RegExp | null = null;
  let broken: RegExp | null = null;
  const server = createServer((request, response) => {
    void (async () => {
      const { pathname } = new URL(request.url ?? '/', upstream);
      requested.push(pathname);
      response.once('close', () => {
        if (!response.writableFinished) givenUp.push(pathname);
      });
      if (stuck?.test(pathname)) return;
      if (broken?.test(pathname)) {
        response.destroy();
        return;
      }
      const answer = await fetch(new URL(request.url ?? '/', upstream));
      let body = Buffer.from(await answer.arrayBuffer());
      if (release !== null && ['/sw.js', '/offline-manifest.json'].includes(pathname))
        body = Buffer.from(body.toString('utf8').replaceAll(release.from, release.to));
      const headers = [...answer.headers].filter(
        ([name]) => !['content-length', 'content-encoding', 'transfer-encoding'].includes(name),
      );
      response.writeHead(answer.status, Object.fromEntries(headers));
      response.end(body);
      if (pathname === '/sw.js') {
        afterWorker?.();
        afterWorker = null;
      }
    })();
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('the origin has no port');
  return {
    url: `http://localhost:${address.port}/editor/`,
    requested,
    /** The files whose request ended before its answer had. */
    givenUp,
    /** Requests for these files never get an answer. */
    hang: (files: RegExp | null) => {
      stuck = files;
    },
    /** The connection is lost during requests for these files. */
    cut: (files: RegExp | null) => {
      broken = files;
    },
    /** Serve the same build as another release. */
    deploy: (from: string, to: string) => {
      release = { from, to };
    },
    /** The same, right after the worker of the first release was served. */
    deployAfterWorker: (from: string, to: string) => {
      afterWorker = () => {
        release = { from, to };
      };
    },
    stop: async () => {
      const closed = new Promise<void>((done) => server.close(() => done()));
      server.closeAllConnections();
      await closed;
    },
  };
}

/**
 * What each page of a produced file shows: its own words, then those drawn by its marks. A text the
 * user adds is a mark, and its words are read from its appearance, not from the note beside it.
 */
async function drawnWords(bytes: Uint8Array): Promise<string[]> {
  const core = createRequire(new URL('../packages/pdf-core/package.json', import.meta.url));
  const pdfjs = (await import(pathToFileURL(core.resolve('pdfjs-dist/legacy/build/pdf.mjs')).href)) as {
    getDocument(source: object): {
      readonly promise: Promise<{
        readonly numPages: number;
        getPage(number: number): Promise<{
          getAnnotations(): Promise<{ readonly textContent?: string[] }[]>;
        }>;
      }>;
      destroy(): Promise<void>;
    };
  };
  const own = await readProducedPageTexts(bytes);
  const task = pdfjs.getDocument({ data: new Uint8Array(bytes), verbosity: 0 });
  try {
    const document = await task.promise;
    const pages: string[] = [];
    for (let number = 1; number <= document.numPages; number += 1) {
      const marks = await (await document.getPage(number)).getAnnotations();
      const words = [own[number - 1] ?? '', ...marks.flatMap((mark) => mark.textContent ?? [])];
      pages.push(words.join(' ').normalize('NFC').replace(/\s+/g, ' ').trim());
    }
    return pages;
  } finally {
    await task.destroy();
  }
}

const cacheNames = (page: Page): Promise<string[]> => page.evaluate(() => caches.keys());

/** The pathnames the worker's cache holds. */
const cachedPaths = (page: Page): Promise<string[]> =>
  page.evaluate(async () => {
    const paths: string[] = [];
    for (const name of await caches.keys()) {
      for (const request of await (await caches.open(name)).keys()) paths.push(new URL(request.url).pathname);
    }
    return paths;
  });

/**
 * The offline contract against the built distribution.
 *
 * What is asserted is the real thing and not a plausibility check: the worker registers and
 * takes control, the build's own manifest names the release, the cache it opened carries
 * that release in its name, and a reload with the network switched off is served from it.
 * The manifest version and the cache name are produced together by `tools/assemble-dist.mjs`
 * from `tools/asset-pins.json`, so a drift between them is a real defect, not a test
 * detail. If the offline reload cannot be made reliable in an environment, that has to be
 * reported — not silenced by dropping the assertion.
 */
test.describe('offline shell', { tag: '@service-worker' }, () => {
  test('the worker controls the page and the versioned cache matches the manifest', async ({ page }) => {
    await page.goto('/editor/');
    await expect(page.getByText('SsPdfEditor')).toBeVisible();

    // Registration happens on idle, so this waits for install + activate + `clients.claim()`.
    await page.waitForFunction(
      async () => {
        const registration = await navigator.serviceWorker?.ready;
        return registration !== undefined && navigator.serviceWorker.controller !== null;
      },
      undefined,
      { timeout: 30_000 },
    );

    const manifest = await page.evaluate(async () => {
      const response = await fetch('/offline-manifest.json', { cache: 'no-store' });
      return (await response.json()) as { version: string; capabilities: Record<string, string[]> };
    });
    expect(manifest.version).toMatch(/^[\w.+-]+-[\da-f]{12}$/);
    expect(Object.keys(manifest.capabilities).length).toBeGreaterThan(0);

    const cacheKeys = await page.evaluate(() => caches.keys());
    expect(cacheKeys).toContain(`pdf-editor-static-${manifest.version}`);
  });

  test('a reload with the network off is served by the versioned cache', async ({ page, context }) => {
    await page.goto('/editor/');
    await page.waitForFunction(() => navigator.serviceWorker?.controller !== null, undefined, {
      timeout: 30_000,
    });

    await context.setOffline(true);
    try {
      await page.reload();
      // The shell's own bytes came out of the cache: the document still paints and the start
      // screen's controls are interactive.
      await expect(page.getByText('SsPdfEditor')).toBeVisible();
      await expect(startScreen(page)).toBeVisible();
      // And in its own type: the interface's fonts came out of the cache too. The first
      // visit fetched them before the worker controlled the page, so only the worker's
      // install can have cached them.
      const failedFaces = await page.evaluate(async () => {
        await document.fonts.ready;
        return [...document.fonts]
          .filter((face) => face.status === 'error')
          .map((face) => `${face.family} ${face.weight}`);
      });
      expect(failedFaces).toEqual([]);
      expect(await page.evaluate(() => navigator.serviceWorker.controller !== null)).toBe(true);
    } finally {
      await context.setOffline(false);
    }
  });

  // A first visit loads the editor's scripts before the worker controls the page, and a tool's
  // code only when the tool is opened, so using the editor does not fill the cache. Prepare does
  // it at once and says so, and "ready" is only true when every file is there.
  test('a first-visit user who prepared opens, rotates and exports a PDF with the network off', async ({
    page,
    context,
  }) => {
    await page.goto('/editor/');
    const settings = await openOfflineSettings(page);
    await prepare(page, settings);
    await settings.getByRole('button', { name: 'Check status', exact: true }).click();
    await expect(notice(page, READY)).toBeVisible({ timeout: 60_000 });
    await page.keyboard.press('Escape');
    await expect(settings).toBeHidden();

    const unserved: string[] = [];
    page.on('response', (response) => {
      if (response.status() === 503) unserved.push(new URL(response.url()).pathname);
    });
    await context.setOffline(true);
    try {
      await page.reload();
      await expect(startScreen(page)).toBeVisible({ timeout: 30_000 });
      await openApp(page, 'offline.pdf', toolFixturePdf(), { navigate: false });
      await rotateCurrentPage(page);
      const out = await exportBytes(page, 'offline-out.pdf');
      expect(await readProducedEntry(out, 0, 'Rotate')).toBe('90');
    } catch (error) {
      throw new Error(
        `offline job failed; the worker answered 503 for: ${unserved.join(', ') || 'nothing'}`,
        {
          cause: error,
        },
      );
    } finally {
      await context.setOffline(false);
    }
    expect(unserved).toEqual([]);
  });

  // Text recognition is fetched by its own Prepare button. Whether OCR then runs with the network off
  // is decided before the first page: the run starts by asking whether the language pack is there,
  // with a GET, the one kind of request the worker answers.
  test('a device that holds the OCR package recognises a scanned page with the network off', async ({
    page,
    context,
  }) => {
    test.setTimeout(900_000);
    await page.goto('/editor/');
    const settings = await openOfflineSettings(page);
    await prepare(page, settings, 'Prepare: Text recognition offline');
    const readiness = await askWorker<Readiness>(page, { type: 'CHECK_READINESS' });
    expect(readiness.capabilities.tesseract).toEqual({ ready: true, missing: [] });
    await page.keyboard.press('Escape');
    await expect(settings).toBeHidden();

    const unserved: string[] = [];
    page.on('response', (response) => {
      if (response.status() === 503) unserved.push(new URL(response.url()).pathname);
    });
    await context.setOffline(true);
    try {
      await page.reload();
      await expect(startScreen(page)).toBeVisible({ timeout: 30_000 });
      await openApp(page, 'scan.pdf', await scannedPdf([SCAN_LINES]), { navigate: false });
      await openOcrForm(page);
      const run = page.getByRole('button', { name: /^Uygula$|^Apply$/ }).first();
      await expect(run).toBeEnabled({ timeout: 120_000 });
      await run.click();

      // The run read the page: a refusal ("the language pack is missing") ends in no result at all.
      await finishRun(page, 300_000);
      await openLastReport(page);
      const report = page.getByRole('region', { name: /İşlem raporu|Operation report/ });
      await expect(report).toBeVisible();
      const layer = report.getByText(/Invisible text layer of \d+ word\(s\) added to \d+ page\(s\)/);
      await expect(layer).toBeVisible({ timeout: 30_000 });
      const counts = /of (\d+) word\(s\) added to (\d+) page\(s\)/.exec((await layer.textContent()) ?? '');
      expect(Number(counts?.[1] ?? 0)).toBeGreaterThan(4);
      expect(Number(counts?.[2] ?? 0)).toBe(1);
      await page
        .getByRole('dialog')
        .getByRole('button', { name: /^(Kapat|Close)$/ })
        .click();

      // The words are in the bytes the user takes away, in reading order: the scan had no text at all.
      const out = await exportBytes(page, 'offline-ocr-out.pdf');
      const [text] = await readProducedPageTexts(out, 1);
      expect((text ?? '').replace(/\s+/g, ' ')).toMatch(/Invoice 2041.*Total 318\.40.*Payment due Friday/);
    } catch (error) {
      throw new Error(
        `offline OCR failed; the worker answered 503 for: ${unserved.join(', ') || 'nothing'}`,
        { cause: error },
      );
    } finally {
      await context.setOffline(false);
    }
    expect(unserved).toEqual([]);
  });

  test('with the network off the status check names what a device that never prepared is missing', async ({
    page,
    context,
  }) => {
    // Where the user saves data nothing is fetched by itself.
    await page.addInitScript(() =>
      Object.defineProperty(navigator, 'connection', { value: { saveData: true } }),
    );
    await page.goto('/editor/');
    const settings = await openOfflineSettings(page);
    await context.setOffline(true);
    try {
      await settings.getByRole('button', { name: 'Check status', exact: true }).click();
      const missing = notice(page, /^Not on this device yet \(\d\): /);
      await expect(missing).toBeVisible({ timeout: 60_000 });
      await expect(missing).toContainText('text recognition, PDF/A conversion');
      await expect(notice(page, READY)).toBeHidden();
    } finally {
      await context.setOffline(false);
    }
  });

  test('PDF/A conversion runs with the network off once its own button prepared it', async ({
    page,
    context,
  }) => {
    test.setTimeout(600_000);
    await page.goto('/editor/');
    const settings = await openOfflineSettings(page);
    await prepare(page, settings, 'Prepare: PDF/A conversion offline');
    const readiness = await askWorker<Readiness>(page, { type: 'CHECK_READINESS' });
    expect(readiness.capabilities.pdfa).toEqual({ ready: true, missing: [] });
    await page.keyboard.press('Escape');
    await expect(settings).toBeHidden();
    await context.setOffline(true);
    try {
      await page.reload();
      await expect(startScreen(page)).toBeVisible({ timeout: 30_000 });
      await openApp(page, 'archive.pdf', toolFixturePdf(), { navigate: false });
      await runTool(page, 'Save as PDF/A');
      const form = page.getByRole('region', { name: 'Save as PDF/A' });
      await form.getByRole('button', { name: 'Open in new tab', exact: true }).click();
      await expect(form).toContainText('The document was converted to PDF/A-2b', { timeout: 180_000 });
    } finally {
      await context.setOffline(false);
    }
  });

  test('Prepare caches every chunk the build ships, and the readiness check names one the cache lost', async ({
    page,
  }) => {
    await page.goto('/editor/');
    const settings = await openOfflineSettings(page);
    await prepare(page, settings);
    expect(BUILT_CHUNKS.length).toBeGreaterThan(0);
    const held = new Set(await cachedPaths(page));
    expect(BUILT_CHUNKS.filter((path) => !held.has(path))).toEqual([]);

    // A chunk the cache lost (evicted storage, a half-finished earlier pass) is not "ready".
    const lost = BUILT_CHUNKS.find((path) => /\/pdf-[\w-]+\.js$/.test(path));
    if (lost === undefined) throw new Error('the build has no pdf chunk to lose');
    await page.evaluate(async (path) => {
      for (const name of await caches.keys()) await (await caches.open(name)).delete(path);
    }, lost);
    await settings.getByRole('button', { name: 'Check status', exact: true }).click();
    await expect(
      notice(page, /^Not on this device yet \(3\): editor tools, text recognition, PDF\/A conversion\.$/),
    ).toBeVisible({ timeout: 60_000 });

    // And Prepare puts it back, and says so in the place of the status.
    await prepare(page, settings);
    await settings.getByRole('button', { name: 'Check status', exact: true }).click();
    await expect(notice(page, READY)).toBeVisible({ timeout: 60_000 });
    expect(await cachedPaths(page)).toContain(lost);
  });

  // A release has a cache of its own, but a run-time load can still leave a chunk the manifest does
  // not list: what the build no longer ships must not pile up.
  test('Prepare deletes editor chunks the build no longer ships and keeps the ones it does', async ({
    page,
  }) => {
    await page.goto('/editor/');
    const settings = await openOfflineSettings(page);
    await prepare(page, settings);

    const stale = ['/editor/assets/superseded-0a1b2c3d.js', '/editor/assets/superseded-0a1b2c3d.css'];
    await page.evaluate(async (paths) => {
      const name = (await caches.keys()).find((key) => key.startsWith('pdf-editor-static-'));
      if (name === undefined) throw new Error('the worker has no static cache');
      const cache = await caches.open(name);
      for (const path of paths) await cache.put(path, new Response('/* from an older build */'));
    }, stale);
    expect(await cachedPaths(page)).toEqual(expect.arrayContaining(stale));

    // The first pass's "prepared" notice is still on screen, so the second pass is awaited
    // through the cache itself rather than through that notice.
    await settings.getByRole('button', { name: 'Prepare', exact: true }).click();
    await expect
      .poll(async () => (await cachedPaths(page)).filter((path) => stale.includes(path)), {
        timeout: 180_000,
      })
      .toEqual([]);
    const held = new Set(await cachedPaths(page));
    expect(BUILT_CHUNKS.filter((path) => !held.has(path))).toEqual([]);
    expect(held.has('/editor/index.html')).toBe(true);
  });
});

test.describe('the offline copy the editor makes by itself', { tag: '@service-worker' }, () => {
  test.use({ viewport: { width: 1440, height: 900 } });
  test.describe.configure({ timeout: 300_000 });

  test('after the first load alone, a PDF is opened, edited and downloaded with the server gone', async ({
    page,
    context,
    baseURL,
  }) => {
    const text = 'ğüşiöç ĞÜŞİÖÇ ı';
    const site = await ownOrigin(baseURL ?? 'http://localhost:4178');
    await page.goto(site.url);
    await automaticCopy(page);
    // The large packages wait for Prepare.
    const { capabilities } = await askWorker<Readiness>(page, { type: 'CHECK_READINESS' });
    expect(['convert', 'tesseract', 'pdfa'].filter((name) => capabilities[name]?.ready !== false)).toEqual(
      [],
    );

    await site.stop();
    await context.setOffline(true);
    await page.reload();
    await expect(startScreen(page)).toBeVisible({ timeout: 30_000 });
    await openApp(page, 'three.pdf', labelledPdf('Doc', 3), { navigate: false });

    await page.keyboard.press('t');
    await clickAt(page, 72, 450);
    const editor = page.getByRole('textbox', { name: 'Text to add to the page', exact: true });
    await expect(editor).toBeFocused();
    await page.keyboard.type(text);
    await page.keyboard.press('Control+Enter');
    await expect(editor).toBeHidden();

    /** The words of each page of the file the user downloads, in the file's page order. */
    const pages = async (name: string) => drawnWords(await exportBytes(page, name));
    const written = `Doc 1 ${text}`;
    expect(await pages('text.pdf')).toEqual([written, 'Doc 2', 'Doc 3']);

    await runTool(page, 'Organize pages');
    const card = (number: number) =>
      page
        .getByRole('listbox', { name: 'Organize pages' })
        .getByRole('option', { name: `Page ${number}`, exact: true });
    const box = await card(3).boundingBox();
    if (box === null) throw new Error('the organiser shows no third page');
    await card(1).dragTo(card(3), { targetPosition: { x: box.width - 6, y: box.height / 2 } });
    await expect(notice(page, '1 page(s) moved')).toBeVisible();
    const banner = page.getByRole('banner');
    await banner.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(notice(page, 'Undone:')).toBeVisible({ timeout: 30_000 });
    expect(await pages('undone.pdf')).toEqual([written, 'Doc 2', 'Doc 3']);
    await banner.getByRole('button', { name: 'Redo', exact: true }).click();
    await expect(notice(page, 'Redone:')).toBeVisible({ timeout: 30_000 });
    expect(await pages('redone.pdf')).toEqual(['Doc 2', 'Doc 3', written]);
  });

  test("a file's note is drawn with its icon and an XFA form is converted with the network off", async ({
    page,
    context,
  }) => {
    await page.goto('/editor/');
    await automaticCopy(page);
    const unserved: string[] = [];
    page.on('response', (response) => {
      if (response.status() === 503) unserved.push(new URL(response.url()).pathname);
    });
    await context.setOffline(true);
    await page.reload();
    await openApp(page, 'noted.pdf', await textNotePdf('A note the file already had'), { navigate: false });
    const icon = page.locator('.annotationLayer .textAnnotation img').first();
    await expect
      .poll(() => icon.evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0))
      .toBe(true);

    await page.reload();
    await openApp(page, 'xfa.pdf', dynamicXfaPdf(), { navigate: false });
    await chooseTool(page, 'Fill and sign', 'Convert XFA to normal PDF');
    const form = page.getByRole('region', { name: 'Convert XFA to normal PDF' });
    await form.getByRole('radio').first().check();
    await applyForm(form, 'Open in new tab');
    await expect(page).toHaveTitle('xfa-flat.pdf — Unsaved changes', { timeout: 60_000 });
    expect(unserved).toEqual([]);
  });

  test('deleting all local data ends a copy under way, and the next start makes a new one', async ({
    page,
    baseURL,
  }) => {
    const site = await ownOrigin(baseURL ?? 'http://localhost:4178');
    try {
      site.hang(/mupdf-wasm\.wasm$/);
      await page.goto(site.url);
      await expect
        .poll(() => site.requested.some((path) => path.endsWith('mupdf-wasm.wasm')), { timeout: 120_000 })
        .toBe(true);
      expect(await cacheNames(page)).toHaveLength(1);
      const settings = await openSettings(page);
      await settings.getByRole('button', { name: 'Delete everything…', exact: true }).click();
      await settings.getByRole('button', { name: 'Delete everything', exact: true }).click();
      await expect.poll(() => cacheNames(page)).toEqual([]);

      site.hang(null);
      await page.reload();
      await automaticCopy(page);
    } finally {
      await page.close();
      await site.stop();
    }
  });

  test('deleting all local data ends Prepare, which then neither goes on nor speaks', async ({
    page,
    baseURL,
  }) => {
    // Nothing is stored by itself, so every request for these files is Prepare's.
    await page.addInitScript(() =>
      Object.defineProperty(navigator, 'connection', { value: { saveData: true } }),
    );
    const site = await ownOrigin(baseURL ?? 'http://localhost:4178');
    try {
      const large = /mupdf-wasm\.wasm$/;
      site.hang(large);
      await page.goto(site.url);
      const settings = await openOfflineSettings(page);
      await settings.getByRole('button', { name: 'Prepare', exact: true }).click();
      await expect
        .poll(() => site.requested.some((path) => large.test(path)), { timeout: 120_000 })
        .toBe(true);
      await settings.getByRole('button', { name: 'Delete everything…', exact: true }).click();
      await settings.getByRole('button', { name: 'Delete everything', exact: true }).click();
      await expect.poll(() => site.givenUp.some((path) => large.test(path)), { timeout: 30_000 }).toBe(true);
      await expect(
        notice(page, 'Everything the editor had stored in this browser was deleted.'),
      ).toBeVisible();
      expect(await cacheNames(page)).toEqual([]);
      expect(site.requested.filter((path) => path.includes('/NotoSans-'))).toEqual([]);
      await expect(notice(page, /prepared/)).toHaveCount(0);
    } finally {
      await page.close();
      await site.stop();
    }
  });

  test('deleting all local data ends an install under way, and the next start installs anew', async ({
    page,
    baseURL,
  }) => {
    const site = await ownOrigin(baseURL ?? 'http://localhost:4178');
    try {
      const last = '/manifest.webmanifest';
      site.hang(/^\/manifest\.webmanifest$/);
      await page.goto(site.url);
      await expect.poll(() => site.requested.includes(last), { timeout: 60_000 }).toBe(true);
      const settings = await openSettings(page);
      await settings.getByRole('button', { name: 'Delete everything…', exact: true }).click();
      await settings.getByRole('button', { name: 'Delete everything', exact: true }).click();
      await expect.poll(() => site.givenUp.includes(last), { timeout: 30_000 }).toBe(true);
      await expect
        .poll(() => page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length))
        .toBe(0);
      expect(await cacheNames(page)).toEqual([]);

      site.hang(null);
      await page.reload();
      await automaticCopy(page);
    } finally {
      await page.close();
      await site.stop();
    }
  });

  test('a release that arrives during the first install is not mixed with the one being installed', async ({
    page,
    baseURL,
  }) => {
    const upstream = baseURL ?? 'http://localhost:4178';
    const { version } = (await (await fetch(new URL('/offline-manifest.json', upstream))).json()) as {
      version: string;
    };
    const next = `${version}-next`;
    const site = await ownOrigin(upstream);
    try {
      site.deployAfterWorker(version, next);
      await page.goto(site.url);
      await expect
        .poll(() => site.requested.includes('/offline-manifest.json'), { timeout: 60_000 })
        .toBe(true);
      // The first release's worker gives up, and leaves nothing of its own behind.
      await expect
        .poll(() => page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length))
        .toBe(0);
      expect(await cacheNames(page)).toEqual([]);

      await page.reload();
      await automaticCopy(page);
      expect(await cacheNames(page)).toEqual([`pdf-editor-static-${next}`]);
    } finally {
      await page.close();
      await site.stop();
    }
  });

  test.describe('without a tool that waits for Prepare', () => {
    test.use({ allowedErrors: [/503 \(Service Unavailable \(Offline Missing\)\)/] });

    test('a tool that is not on the device says how to get it', async ({ page, context }) => {
      await page.goto('/editor/');
      await automaticCopy(page);
      await context.setOffline(true);
      await page.reload();
      await openApp(page, 'one.pdf', labelledPdf('Doc', 1), { navigate: false });
      await runTool(page, 'Word, Excel or CSV');
      await expect(
        page
          .getByText(
            'Connect to the internet once and reload the page, or use Settings > Offline packages > Prepare.',
          )
          .first(),
      ).toBeVisible({ timeout: 30_000 });
    });
  });

  test('a copy that a lost connection left half filled is completed at the next start', async ({
    page,
    baseURL,
  }) => {
    const site = await ownOrigin(baseURL ?? 'http://localhost:4178');
    try {
      site.cut(/mupdf-wasm\.wasm$/);
      await page.goto(site.url);
      await expect
        .poll(() => site.requested.some((path) => path.endsWith('mupdf-wasm.wasm')), { timeout: 120_000 })
        .toBe(true);
      const partly = await askWorker<Readiness>(page, { type: 'CHECK_READINESS' });
      expect(partly.capabilities.app?.ready).toBe(true);
      expect(partly.capabilities.mupdf?.ready).toBe(false);

      site.cut(null);
      await page.reload();
      await automaticCopy(page);
    } finally {
      await page.close();
      await site.stop();
    }
  });

  test('an update is stored whole while it waits, is not held back by an unfinished copy, and replaces it', async ({
    page,
    context,
    baseURL,
  }) => {
    const site = await ownOrigin(baseURL ?? 'http://localhost:4178');
    // The running release never gets past the largest file of its copy.
    site.hang(/mupdf-wasm\.wasm$/);
    await page.goto(site.url);
    const { version } = await page.evaluate(async () => {
      const response = await fetch('/offline-manifest.json', { cache: 'no-store' });
      return (await response.json()) as { version: string };
    });
    const next = `${version}-next`;
    await expect
      .poll(() => site.requested.some((path) => path.endsWith('mupdf-wasm.wasm')), { timeout: 120_000 })
      .toBe(true);
    site.hang(null);
    site.deploy(version, next);
    await page.evaluate(async () => {
      Reflect.set(window, 'loadedBeforeUpdate', true);
      await (await navigator.serviceWorker.getRegistration('/editor/'))?.update();
    });
    const banner = page.getByRole('status').filter({ hasText: 'A new update is available' });
    await expect(banner).toBeVisible({ timeout: 60_000 });

    const wanted = await page.evaluate(async (names) => {
      const response = await fetch('/offline-manifest.json', { cache: 'no-store' });
      const { capabilities } = (await response.json()) as { capabilities: Record<string, string[]> };
      return names.flatMap((name) => capabilities[name] ?? []);
    }, AUTOMATIC);
    await expect
      .poll(
        () =>
          page.evaluate(
            async ([name, paths]) => {
              const cache = await caches.open(name);
              const held = await Promise.all(
                paths.map(async (path) => (await cache.match(path)) !== undefined),
              );
              return held.filter((there) => !there).length;
            },
            [`pdf-editor-static-${next}`, wanted] as const,
          ),
        { timeout: 180_000 },
      )
      .toBe(0);
    expect(await page.evaluate(() => Reflect.get(window, 'loadedBeforeUpdate'))).toBe(true);

    await banner.getByRole('button', { name: 'Refresh' }).click();
    await page.waitForFunction(() => !('loadedBeforeUpdate' in window), undefined, { timeout: 30_000 });
    await automaticCopy(page);

    await site.stop();
    await context.setOffline(true);
    await page.goto('about:blank');
    await page.goto(site.url);
    await openApp(page, 'one.pdf', labelledPdf('Doc', 1), { navigate: false });
    await expect.poll(() => cacheNames(page)).toEqual([`pdf-editor-static-${next}`]);
  });
});
