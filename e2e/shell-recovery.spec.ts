import { readFileSync } from 'node:fs';
import type { Download, Page } from 'playwright/test';
import { alerts, dismissNotice, documentButton, notice, rotateCurrentPage, startScreen } from './app-helpers';
import { expect, test } from './test';
import { labelledPdf, readProducedEntry, toolFixturePdf } from './tool-fixture';
import { chooseTool, openHistory, openPdf, pdfFile, runCommand } from './ui-helpers';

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
  await expect(documentButton(page, 'sensitive.pdf')).toBeVisible();
  await runCommand(page, 'Sensitive session');
  await expect(notice(page, 'Sensitive session: persistent draft disabled.')).toBeVisible();
  await expect.poll(() => landscape(page)).toBe(false);
  await rotateCurrentPage(page);
  await expect.poll(() => landscape(page)).toBe(true);

  // The start screen writes the age of each recent file while it renders, and no boundary narrower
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
  await page.getByRole('button', { name: 'Start screen', exact: true }).click();

  const alert = alerts(page);
  await expect(alert.getByRole('heading', { name: 'The editor stopped' })).toBeVisible();
  await expect(alert).toContainText(
    'Something unexpected went wrong. Try again; report it if it keeps happening.',
  );
  await expect(alert).toContainText('kept on this device as drafts');
  await expect(startScreen(page)).toHaveCount(0);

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
  await expect(alerts(page)).toHaveCount(0);
  await expect(documentButton(page, 'kept.pdf')).toBeVisible();
  await expect.poll(() => landscape(page)).toBe(true);
});

test('a tool library whose chunk is gone says so, the start screen still opens files, and a reload brings it back', async ({
  page,
}) => {
  const chunk = '**/assets/LibrarySurface-*.js';
  await page.route(chunk, (route) => route.fulfill(notFound));
  await page.goto('/editor/');
  await expect(page.getByRole('button', { name: 'All tools' })).toBeVisible();
  await page.keyboard.press('Control+k');

  // Online, a chunk that cannot be fetched is a page that outlived its release.
  await expect(notice(page, 'the app has probably been updated')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'The editor stopped' })).toHaveCount(0);
  await expect(alerts(page)).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Choose file', exact: true })).toBeEnabled();

  await page.unroute(chunk);
  await page.reload();
  await expect(page.getByRole('button', { name: 'All tools' })).toBeVisible();
  await page.keyboard.press('Control+k');
  await expect(page.getByRole('dialog').getByRole('option').first()).toBeVisible();
});

test('a panel whose chunk is gone says so in its place, and the other panels and the document stay', async ({
  page,
}) => {
  await page.route('**/assets/DockPanels-*.js', (route) => route.fulfill(notFound));
  await openPdf(page, 'plain.pdf', toolFixturePdf());
  await chooseTool(page, 'Document tools', 'Document properties');

  await expect(alerts(page)).toContainText('the app has probably been updated');
  await expect(page.getByRole('heading', { name: 'The editor stopped' })).toHaveCount(0);
  // Another panel is a fresh start for the boundary, and the document is still painted.
  await openHistory(page);
  await expect(page.getByText('the app has probably been updated')).toHaveCount(0);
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

  await runCommand(page, 'Scan with camera');
  await expect(notice(page, 'the app has probably been updated')).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'The editor stopped' })).toHaveCount(0);

  // No draft holds this work: it is there because the document never went away, history included.
  await expect.poll(() => landscape(page)).toBe(true);
  await dismissNotice(page, 'the app has probably been updated');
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

  const alert = alerts(page);
  await expect(alert).toContainText('the app has probably been updated', { timeout: 30_000 });
  await expect(alert.getByRole('button', { name: 'Reload' })).toBeVisible();
  await expect(page.getByText('Preparing pages…')).toHaveCount(0);
});
