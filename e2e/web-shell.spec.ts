import type { Page } from 'playwright/test';
import { formatBytes } from '../packages/shared/src/format';
import { documentButton, openApp, showStartScreen, startScreen } from './app-helpers';
import { expect, test } from './test';
import { labelledPdf, toolFixturePdf } from './tool-fixture';
import {
  detailsButton,
  exportBytes,
  leftPanel,
  menuButton,
  menuEntry,
  openPdf,
  openTask,
  rightPanel,
  toolButton,
} from './ui-helpers';
import { deployableOrigin } from './web-shell-helpers';

/**
 * The shell around the editor: the update banner a new release raises, and the start screen's
 * recent list as it reads entries of every age and size.
 */

test.use({ viewport: { width: 1440, height: 900 } });

const RECENT_KEY = 'pdf_editor_recent_docs_v1';

/** A service worker controls the page and a banner can be asked for. */
async function controlledPage(page: Page, origin: string): Promise<void> {
  await page.goto(`${origin}/editor/`);
  await page.waitForFunction(() => navigator.serviceWorker?.controller !== null, undefined, {
    timeout: 30_000,
  });
}

/**
 * Retires the test's page before its origin. The page idle-warms its lazy chunks on its own
 * schedule (`main.tsx`) and the origin's `close()` can take seconds to drain, so a page left
 * alive meanwhile asks a refusing server for chunks: the worker answers 503 "Offline Missing"
 * and the console-error referee fails a test whose assertions all held.
 */
async function closeSite(page: Page, site: { readonly close: () => Promise<void> }): Promise<void> {
  await page.close();
  await site.close();
}

const checkForUpdate = (page: Page) =>
  page.evaluate(async () => {
    await (await navigator.serviceWorker.getRegistration('/editor/'))?.update();
  });

test('a new release raises the update banner, which can be dismissed while the new worker keeps waiting', {
  tag: '@service-worker',
}, async ({ page, baseURL }) => {
  const site = await deployableOrigin(baseURL ?? 'http://localhost:4178');
  try {
    await controlledPage(page, site.origin);
    const banner = page.getByRole('status').filter({ hasText: 'A new update is available' });
    await expect(banner).toBeHidden();

    site.release();
    await checkForUpdate(page);
    await expect(banner).toBeVisible({ timeout: 30_000 });
    await expect(banner.getByRole('button', { name: 'Refresh' })).toBeVisible();

    await banner.getByRole('button', { name: 'Close' }).click();
    await expect(banner).toBeHidden();
    // The worker is still waiting: dismissing the banner did not activate it.
    expect(
      await page.evaluate(async () => {
        const registration = await navigator.serviceWorker.getRegistration('/editor/');
        return registration?.waiting?.state;
      }),
    ).toBe('installed');
  } finally {
    await closeSite(page, site);
  }
});

test('Refresh on the update banner hands over to the waiting worker and reloads onto it', {
  tag: '@service-worker',
}, async ({ page, baseURL }) => {
  const site = await deployableOrigin(baseURL ?? 'http://localhost:4178');
  try {
    await controlledPage(page, site.origin);
    await page.evaluate(() => {
      Reflect.set(window, 'loadedBeforeUpdate', true);
    });
    site.release();
    await checkForUpdate(page);
    const banner = page.getByRole('status').filter({ hasText: 'A new update is available' });
    await expect(banner).toBeVisible({ timeout: 30_000 });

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

    // The reloaded page warms its lazy chunks once the browser is idle. Through the new
    // worker they load: the swap left a working cache and network path behind.
    await page.waitForFunction(
      () =>
        performance
          .getEntriesByType('resource')
          .some(
            (entry) =>
              entry.name.includes('/editor/assets/LibrarySurface-') &&
              (entry as PerformanceResourceTiming).responseStatus === 200,
          ),
      undefined,
      { timeout: 30_000 },
    );
  } finally {
    await closeSite(page, site);
  }
});

test("the recent list words each entry's age and size the way a person would read them", async ({ page }) => {
  // Noon: five minutes and three hours earlier are the same day, and a day earlier is yesterday.
  const now = new Date(2026, 4, 20, 12);
  await page.clock.setFixedTime(now);
  const entries = [
    { id: 'a', name: 'minutes.pdf', sizeBytes: 900, openedAt: now.getTime() - 5 * 60_000, pageCount: 2 },
    { id: 'b', name: 'hours.pdf', sizeBytes: 2048, openedAt: now.getTime() - 3 * 3_600_000 },
    { id: 'c', name: 'yesterday.pdf', sizeBytes: 3 * 1024 * 1024, openedAt: now.getTime() - 86_400_000 },
    { id: 'd', name: 'days.pdf', sizeBytes: 1536, openedAt: now.getTime() - 2 * 86_400_000 },
    { id: 'e', name: 'long-ago.pdf', sizeBytes: 10, openedAt: Date.UTC(2020, 5, 15, 12) },
    { id: 'f', name: 'oldest.pdf', sizeBytes: 20, openedAt: Date.UTC(2019, 5, 15, 12) },
  ];
  await page.addInitScript(
    ([key, value]) => {
      if (localStorage.getItem(key) === null) localStorage.setItem(key, value);
    },
    [RECENT_KEY, JSON.stringify(entries)] as const,
  );
  await page.goto('/editor/');

  const row = (name: string) => page.getByRole('listitem').filter({ hasText: name });
  const opened = (name: string) => row(name).locator('time');
  await expect(opened('minutes.pdf')).toHaveText('Today 11:55 AM');
  await expect(row('minutes.pdf')).toContainText('2 page(s) · 900 B');
  await expect(opened('hours.pdf')).toHaveText('Today 09:00 AM');
  await expect(row('hours.pdf')).toContainText('2.0 KB');
  // An entry written before page counts were stored shows none, not a zero.
  await expect(row('hours.pdf')).not.toContainText('page(s)');
  await expect(opened('yesterday.pdf')).toHaveText('Yesterday');
  await expect(row('yesterday.pdf')).toContainText('3.0 MB');
  await expect(opened('days.pdf')).toHaveText('May 18');
  await expect(row('days.pdf')).toContainText('1.5 KB');
  await expect(opened('long-ago.pdf')).toHaveText('June 15, 2020');
  await expect(opened('long-ago.pdf')).toHaveAttribute('datetime', /^2020-06-15T/);

  // Size sort orders by bytes, largest first. The whole list has the choice, the five on top do not.
  await page.getByRole('button', { name: 'Show all (6)', exact: true }).click();
  await page.getByRole('combobox', { name: 'Sort' }).selectOption('size');
  await expect(page.getByRole('listitem').locator('span.truncate')).toHaveText([
    'yesterday.pdf',
    'hours.pdf',
    'days.pdf',
    'minutes.pdf',
    'oldest.pdf',
    'long-ago.pdf',
  ]);
});

test('the other ways to start, for images, merging, converting, scanning and batches each open their own workflow', async ({
  page,
}) => {
  await page.goto('/editor/');
  const cards: readonly (readonly [string, RegExp])[] = [
    ['PDF from images', /Images/i],
    ['Merge PDFs', /Merge/i],
    ['Convert to PDF', /Convert/i],
    ['Scan with camera', /Scan/i],
    ['Batch processing', /Batch/i],
  ];
  for (const [card, heading] of cards) {
    await page.getByRole('button', { name: new RegExp(`^${card}`) }).click();
    const surface = page.getByRole('dialog').or(page.getByRole('region', { name: heading }));
    await expect(surface.first()).toBeVisible({ timeout: 30_000 });
    await expect(surface.first()).toContainText(heading);
    await page.keyboard.press('Escape');
    await expect(surface.first()).toBeHidden();
  }
});

test('a document opened and then listed shows its page count and size on the start screen', async ({
  page,
}) => {
  await openApp(page, 'counted.pdf', labelledPdf('Counted', 3));
  await showStartScreen(page);
  await expect(page.getByRole('listitem').filter({ hasText: 'counted.pdf' })).toContainText(
    /3 page\(s\) · \d+(\.\d)? KB/,
  );
});

const pageBox = (page: Page) => page.getByRole('textbox', { name: 'Page number' });

test('the page number box takes a valid page, and an unusable or out-of-range entry leaves the page where it was', async ({
  page,
}) => {
  await openApp(page, 'nav.pdf', labelledPdf('Nav', 3));
  await expect(page.getByText('/ 3', { exact: true })).toBeVisible();
  await expect(pageBox(page)).toHaveValue('1');

  for (const entry of ['99', '0', 'abc', '']) {
    await pageBox(page).fill(entry);
    await pageBox(page).press('Enter');
    // The box says so, and keeps what was typed until the focus leaves it.
    await expect(pageBox(page)).toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByRole('alert').filter({ hasText: 'Enter 1–3' })).toBeVisible();
    await expect(pageBox(page)).toHaveValue(entry);
    await pageBox(page).blur();
    await expect(pageBox(page)).toHaveValue('1');
    await expect(pageBox(page)).toHaveAttribute('aria-invalid', 'false');
    await expect(page.getByRole('alert').filter({ hasText: 'Enter 1–3' })).toHaveCount(0);
  }
  await pageBox(page).fill('3');
  await pageBox(page).press('Enter');
  await expect(pageBox(page)).toHaveValue('3');
  await expect(page.getByRole('button', { name: 'Next page' })).toBeDisabled();
});

test('Fit Width puts the zoom back to the page width after zooming out', async ({ page }) => {
  await openApp(page, 'zoom.pdf', labelledPdf('Zoom', 1, { size: [1190, 842] }));
  const level = page.getByRole('button', { name: /^Zoom level \(\d+%\)$/ });
  const fitted = await level.getAttribute('aria-label');
  await page.getByRole('button', { name: 'Zoom out', exact: true }).click();
  await page.getByRole('button', { name: 'Zoom out', exact: true }).click();
  await expect(level).not.toHaveAttribute('aria-label', fitted ?? '');
  await page.getByRole('button', { name: 'Fit width', exact: true }).click();
  await expect(level).toHaveAttribute('aria-label', fitted ?? '');
});

test('the top bar lists the open documents; Escape and a press outside close the list, and a choice switches document', async ({
  page,
}) => {
  await openApp(page, 'first.pdf', labelledPdf('First', 1));
  await openApp(page, 'second.pdf', labelledPdf('Second', 2), { navigate: false });
  const switcher = documentButton(page, 'second.pdf');
  const list = page.getByRole('group', { name: 'Open documents' }).getByRole('menuitemradio');

  await switcher.click();
  await expect(list).toHaveText(['first.pdf', 'second.pdf']);
  await page.keyboard.press('Escape');
  await expect(list).toHaveCount(0);
  await expect(switcher).toHaveAttribute('aria-expanded', 'false');

  await switcher.click();
  await expect(list).toHaveCount(2);
  await page.mouse.click(700, 600);
  await expect(list).toHaveCount(0);
  await expect(switcher).toHaveAttribute('aria-expanded', 'false');

  await switcher.click();
  await list.filter({ hasText: 'first.pdf' }).click();
  await expect(list).toHaveCount(0);
  await expect(documentButton(page, 'first.pdf')).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByText('/ 1', { exact: true })).toBeVisible();
});

test('pressing the armed tool in the tool row a second time puts the pointer back in select', async ({
  page,
}) => {
  await openApp(page, 'row.pdf', labelledPdf('Row', 1));
  await openTask(page, 'Annotate');
  const rectangle = toolButton(page, 'Draw shape');
  const select = toolButton(page, 'Select');
  await expect(select).toHaveAttribute('aria-pressed', 'true');
  await rectangle.click();
  await expect(rectangle).toHaveAttribute('aria-pressed', 'true');
  await expect(select).toHaveAttribute('aria-pressed', 'false');
  await rectangle.click();
  await expect(rectangle).toHaveAttribute('aria-pressed', 'false');
  await expect(select).toHaveAttribute('aria-pressed', 'true');
});

test('a key that reaches the window from the document itself still runs its shortcut, and one typed into an editable field does not', async ({
  page,
}) => {
  await openApp(page, 'keys.pdf', labelledPdf('Keys', 2));
  const thumbnails = leftPanel(page).getByRole('option');
  await expect(thumbnails.first()).toBeVisible();

  // Fired at `document`, whose target is no element: the left panel still toggles.
  await page.evaluate(() => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'F4', bubbles: true }));
  });
  await expect(thumbnails).toHaveCount(0);
  await page.evaluate(() => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'F4', bubbles: true }));
  });
  await expect(thumbnails.first()).toBeVisible();

  // Typed into a contenteditable region, the same key belongs to the field, not the shell.
  await page.evaluate(() => {
    const field = document.createElement('div');
    field.id = 'scratch-editor';
    field.contentEditable = 'true';
    field.tabIndex = 0;
    document.body.append(field);
    field.focus();
  });
  await page.keyboard.press('F4');
  await expect(thumbnails.first()).toBeVisible();
  await page.evaluate(() => {
    document.getElementById('scratch-editor')?.remove();
  });
  await page.locator('.pdfViewer[data-active-viewer]').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('F4');
  await expect(thumbnails).toHaveCount(0);
});

test('the arrow beside Download opens the other ways to download, and Escape closes them', async ({
  page,
}) => {
  await openApp(page, 'export.pdf', labelledPdf('Export', 1));
  const arrow = menuButton(page, 'Download');
  await arrow.click();
  const menu = page.getByRole('menu', { name: 'Download' });
  await expect(menu).toBeVisible();
  for (const way of ['Smaller PDF…', 'As images…', 'As text…', 'As Word, Excel or CSV…', 'Print…'])
    await expect(menuEntry(page, way)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(arrow).toBeFocused();
});

test('without requestIdleCallback or a network the shell still starts, and warms its chunks once the network is back', async ({
  page,
}) => {
  await page.addInitScript(() => {
    Reflect.deleteProperty(window, 'requestIdleCallback');
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
  });
  const chunks: string[] = [];
  page.on('request', (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith('/editor/assets/') && pathname.endsWith('.js')) chunks.push(pathname);
  });
  await page.goto('/editor/');
  await expect(startScreen(page)).toBeVisible();
  // The idle fallback (a 2 s timer) has run: the worker registration it starts is the proof.
  await expect
    .poll(() =>
      page.evaluate(async () => (await navigator.serviceWorker.getRegistration('/editor/')) !== undefined),
    )
    .toBe(true);
  const before = chunks.length;
  await page.evaluate(() => {
    window.dispatchEvent(new Event('online'));
  });
  await expect.poll(() => chunks.length, { timeout: 30_000 }).toBeGreaterThan(before);
});

test('the download details give the size of the document as it stands, not of the file first opened', async ({
  page,
}) => {
  const original = toolFixturePdf();
  await openPdf(page, 'sized.pdf', original);
  /** The details of the download just made name the size of the opened and of the written file. */
  const expectSize = async (bytes: number): Promise<void> => {
    await detailsButton(page).click();
    const details = rightPanel(page, 'Download details');
    await expect(
      details.getByText(
        `Size: opened file ${formatBytes(original.byteLength, 'en')}, written file ${formatBytes(bytes, 'en')}`,
        { exact: true },
      ),
    ).toBeVisible();
    await details.getByRole('button', { name: 'Close panel', exact: true }).click();
    await expect(details).toBeHidden();
  };
  await expectSize((await exportBytes(page, 'whole.pdf')).byteLength);

  // Deleting the second page produces a new version of the document.
  const thumbs = leftPanel(page).getByRole('option');
  await thumbs.nth(1).click();
  await leftPanel(page).getByRole('button', { name: 'Delete pages', exact: true }).click();
  await expect(thumbs).toHaveCount(1);
  const exported = await exportBytes(page, 'one-page.pdf');
  expect(formatBytes(exported.byteLength, 'en')).not.toBe(formatBytes(original.byteLength, 'en'));
  await expectSize(exported.byteLength);
});
