import { readFileSync } from 'node:fs';
import type { Download, Locator, Page } from 'playwright/test';
import { notice, rotateCurrentPage } from './app-helpers';
import { expect, test } from './test';
import { labelledPdf, readProducedEntry, toolFixturePdf } from './tool-fixture';
import { menuItem, openDockTab, openPdf, pdfFile, runCommand } from './ui-helpers';

/**
 * A chunk the browser cannot fetch (a release that replaced the hashed file, a 503 while the
 * origin is down) must never leave a white page, nor take the rest of the editor away. These specs
 * serve a 404 for one chunk of the built app and look at what the shell does: a sentence in the
 * place of a panel or of the tool list, a notice for a dialog, a message in the viewer pane. The
 * root recovery screen is for a crash of the shell itself.
 *
 * Playwright's routing does not see requests a service worker answers, so the worker is blocked.
 */

test.use({
  viewport: { width: 1440, height: 900 },
  serviceWorkers: 'block',
  allowedErrors: [/Failed to load resource|dynamically imported module|The above error occurred|scripted:/],
});

const notFound = { status: 404, contentType: 'text/plain', body: 'gone' };

/** The header's document switcher while `name` is the active document. */
const openDocument = (page: Page, name: string): Locator =>
  page.locator(`button[aria-haspopup="true"][title^="${name}"]`);

/** Whether the sheet on screen is wider than it is high: a turned portrait page. */
async function landscape(page: Page): Promise<boolean> {
  const box = await page.locator('.pdfViewer[data-active-viewer] .page').first().boundingBox();
  return box !== null && box.width > box.height;
}

test('a crash of the shell ends in the recovery screen: it saves the open documents, and Reload brings the drafts back', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await openPdf(page, 'kept.pdf', labelledPdf('Kept', 1));
  await rotateCurrentPage(page);
  await openPdf(page, 'sensitive.pdf', labelledPdf('Sensitive', 1), { navigate: false });
  await expect(openDocument(page, 'sensitive.pdf')).toBeVisible();
  await runCommand(page, 'Sensitive session');
  await expect(notice(page, 'Sensitive session: persistent draft disabled.')).toBeVisible();
  await expect.poll(() => landscape(page)).toBe(false);
  await rotateCurrentPage(page);
  await expect.poll(() => landscape(page)).toBe(true);

  // The home screen writes the age of each recent file while it renders, and no boundary narrower
  // than the root is around it. The fault lives in this page only: a reload is rid of it.
  await page.evaluate(() => {
    Object.defineProperty(Intl, 'RelativeTimeFormat', {
      value: class {
        constructor() {
          throw new Error('scripted: the shell cannot render');
        }
      },
    });
  });
  await page.getByRole('button', { name: 'Home', exact: true }).click();

  const alert = page.getByRole('alert');
  await expect(alert.getByRole('heading', { name: 'The editor stopped' })).toBeVisible();
  await expect(alert).toContainText(
    'Something unexpected went wrong. Try again; report it if it keeps happening.',
  );
  await expect(alert).toContainText('kept on this device as drafts');
  await expect(page.getByRole('tab', { name: 'Start', exact: true })).toHaveCount(0);

  const downloads: Download[] = [];
  page.on('download', (download) => downloads.push(download));
  await alert.getByRole('button', { name: 'Save the open documents' }).click();
  await expect(alert).toContainText('kept.pdf: a copy was downloaded.', { timeout: 60_000 });
  await expect(alert).toContainText('sensitive.pdf: a copy was downloaded.');
  await expect
    .poll(() => downloads.map((download) => download.suggestedFilename()))
    .toEqual(['kept.pdf', 'sensitive.pdf']);
  for (const download of downloads) {
    const bytes = new Uint8Array(readFileSync(await download.path()));
    expect(await readProducedEntry(bytes, 0, 'Rotate')).toBe('90');
  }

  await alert.getByRole('button', { name: 'Reload' }).click();
  // The sensitive document has no draft; the other one is back with its rotation.
  await expect(notice(page, '1 draft(s) restored')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(openDocument(page, 'kept.pdf')).toBeVisible();
  await expect.poll(() => landscape(page)).toBe(true);
});

test('a tool list whose chunk is gone says so in its tab, the Start tab still opens files, and a reload brings it back', async ({
  page,
}) => {
  const chunk = '**/assets/HomeToolGrid-*.js';
  await page.route(chunk, (route) => route.fulfill(notFound));
  await page.goto('/editor/');
  const tools = page.getByRole('tab', { name: 'All tools', exact: true });
  await tools.click();

  // Online, a chunk that cannot be fetched is a page that outlived its release.
  await expect(page.getByRole('tabpanel').getByRole('alert')).toContainText(
    'the app has probably been updated',
  );
  await expect(page.getByRole('heading', { name: 'The editor stopped' })).toHaveCount(0);
  await page.getByRole('tab', { name: 'Start', exact: true }).click();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.locator('input[type="file"][accept*="application/pdf"]').first()).toBeEnabled();

  await page.unroute(chunk);
  await page.reload();
  await tools.click();
  await expect(page.getByRole('tabpanel').getByRole('button').first()).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('a dock panel whose chunk is gone says so in its place, and the tabs and the document stay', async ({
  page,
}) => {
  await page.route('**/assets/DockPanels-*.js', (route) => route.fulfill(notFound));
  await openPdf(page, 'plain.pdf', toolFixturePdf());
  await openDockTab(page, 'Document information');

  await expect(page.getByRole('alert')).toContainText('the app has probably been updated');
  await expect(page.getByRole('heading', { name: 'The editor stopped' })).toHaveCount(0);
  // Another tab is a fresh start for the boundary, and the document is still painted.
  await openDockTab(page, 'History');
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.locator('.pdfViewer[data-active-viewer] .page canvas').first()).toBeVisible();
});

test('a dialog whose chunk is gone is a notice, and a sensitive document with an unsaved rotation stays open', async ({
  page,
}) => {
  await page.route('**/assets/ScanDialog-*.js', (route) => route.fulfill(notFound));
  await openPdf(page, 'sensitive.pdf', toolFixturePdf());
  await runCommand(page, 'Sensitive session');
  await expect(notice(page, 'Sensitive session: persistent draft disabled.')).toBeVisible();
  await rotateCurrentPage(page);
  await expect.poll(() => landscape(page)).toBe(true);

  await menuItem(page, 'File', 'Scan with camera');
  await expect(notice(page, 'the app has probably been updated')).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'The editor stopped' })).toHaveCount(0);

  // No draft holds this work: it is there because the document never went away, history included.
  await expect.poll(() => landscape(page)).toBe(true);
  await page.keyboard.press('Control+z');
  await expect(notice(page, 'Undone:')).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => landscape(page)).toBe(false);
});

test('a viewer engine chunk that is gone is a message in the pane, not "Preparing pages…" for ever', async ({
  page,
}) => {
  await page.route('**/assets/pdf_viewer-*.js', (route) => route.fulfill(notFound));
  await page.goto('/editor/');
  await page
    .locator('input[type="file"][accept*="application/pdf"]')
    .first()
    .setInputFiles(pdfFile('plain.pdf', toolFixturePdf()));

  const alert = page.getByRole('alert');
  await expect(alert).toContainText('the app has probably been updated', { timeout: 30_000 });
  await expect(alert.getByRole('button', { name: 'Reload' })).toBeVisible();
  await expect(page.getByText('Preparing pages…')).toHaveCount(0);
});
