import type { Locator, Page } from 'playwright/test';
import {
  dragOnPage,
  notice,
  openApp,
  pdfFile,
  rotateCurrentPage,
  showStartScreen,
  startScreen,
} from './app-helpers';
import { expect, test } from './test';
import { labelledPdf } from './tool-fixture';
import { chooseTool, openPdf, rightPanel } from './ui-helpers';
import { openTagsView, rowOf, taggedFixture } from './ui-tags-helpers';

/** Where a message is while the screen under it changes, and which one is shown when several are said. */

// A held request has to be seen: the service worker would answer it.
test.use({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
// The engine reports the index it rebuilds.
test.use({
  allowedErrors: [
    /cannot (?:find startxref|recognize xref format)|trying to repair broken xref|repairing PDF document/,
  ],
});
test.describe.configure({ timeout: 180_000 });

const REFUSED = 'Not downloaded: 1 redaction area(s) not applied yet.';

/** How far the message ends above the bars under the page, or above the end of the window where there are none. */
async function roomBelow(page: Page, message: Locator): Promise<number> {
  const card = await message.locator('> div').boundingBox();
  const end = await page.evaluate(
    () => document.getElementById('document-canvas')?.getBoundingClientRect().bottom ?? window.innerHeight,
  );
  return card === null ? Number.NaN : end - card.y - card.height;
}
const standsInPlace = (page: Page, message: Locator, where: string) =>
  expect(async () => {
    const room = await roomBelow(page, message);
    expect(Math.abs(room - 16)).toBeLessThan(2);
  }, where).toPass({ timeout: 10_000 });

/** A document with an area marked for redaction, and the refusal to download it on screen. */
async function refuseDownload(page: Page): Promise<Locator> {
  await openApp(page, 'marked.pdf', labelledPdf('Marked', 2));
  await chooseTool(page, 'Redact and protect', 'Redact');
  await expect(rightPanel(page, 'Redact')).toBeVisible();
  await dragOnPage(page, [60, 700], [330, 660]);
  await expect(page.locator('[data-mark-family="redaction"]')).toHaveCount(1);
  await page.getByRole('button', { name: 'Download', exact: true }).click();
  const refused = notice(page, REFUSED);
  await expect(refused).toBeVisible({ timeout: 30_000 });
  return refused;
}

test('a message keeps its place over the start screen, back in the document and in a smaller window', async ({
  page,
}) => {
  const refused = await refuseDownload(page);
  await standsInPlace(page, refused, 'in the document');
  await showStartScreen(page);
  await standsInPlace(page, refused, 'on the start screen');
  await page.getByRole('button', { name: 'Back to document', exact: true }).click();
  await expect(startScreen(page)).toHaveCount(0);
  await standsInPlace(page, refused, 'back in the document');
  await rightPanel(page, 'Redact').getByRole('button', { name: 'Close panel', exact: true }).click();
  await page.setViewportSize({ width: 390, height: 700 });
  await standsInPlace(page, refused, 'over the bars of the phone');
  await page.setViewportSize({ width: 1440, height: 900 });
  await standsInPlace(page, refused, 'in the large window again');
});

test('a change is offered for undo while a problem is open, and the problem comes back after it', async ({
  page,
}) => {
  const refused = await refuseDownload(page);
  await rotateCurrentPage(page);
  const rotated = notice(page, 'page(s) rotated.');
  await standsInPlace(page, rotated, 'over the problem');
  await rotated.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(page.getByRole('button', { name: /^Redo/ }).first()).toBeEnabled();
  await expect(refused).toBeVisible({ timeout: 15_000 });
});

test('Undo is off the message of a change while a panel has edits to apply, and takes back that change after them', async ({
  page,
}) => {
  await openPdf(page, 'tagged.pdf', await taggedFixture());
  await openTagsView(page);
  await rotateCurrentPage(page);
  const rotated = notice(page, /^1 page\(s\) rotated\./);
  const undo = rotated.getByRole('button', { name: 'Undo', exact: true });
  await expect(undo).toBeVisible();

  await rowOf(page, 'P', 'Second paragraph').click();
  await page.getByTestId('tags-up').click();
  await expect(page.getByText('1 change(s) not yet applied.')).toBeVisible();
  // At once, not when the message has had its time.
  await expect(undo).toHaveCount(0, { timeout: 1000 });
  await expect(rotated).toBeVisible();

  // The top bar's Undo is the panel's; with the panel's edits gone the message offers its own step again.
  await page.getByRole('banner').getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(page.getByText('No changes yet.')).toBeVisible();
  await undo.click();
  await expect(notice(page, 'Undone: 1 page(s) rotated.')).toBeVisible({ timeout: 30_000 });
});

test('a message said before the editor is there stands above its bars once it is', async ({ page }) => {
  const arrives = Promise.withResolvers<void>();
  await page.route(/\/assets\/editor-[^/]*\.js$/, async (route) => {
    await arrives.promise;
    await route.continue();
  });
  await page.goto('/editor/');
  const damaged = Buffer.from(labelledPdf('Index', 1))
    .toString('latin1')
    .replace(/startxref\s+\d+/, 'startxref\n1');
  await page
    .locator('input[type=file][accept*=pdf]')
    .setInputFiles(pdfFile('index.pdf', Buffer.from(damaged, 'latin1')));
  const said = notice(page, 'This file opened, but it is damaged');
  await expect(said).toBeVisible({ timeout: 30_000 });
  await expect(startScreen(page)).toBeVisible();
  arrives.resolve();
  await expect(startScreen(page)).toHaveCount(0);
  await standsInPlace(page, said, 'over the document');
});

test.describe('on the phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  for (const [locale, task, rotate, undo, close] of [
    ['en-US', 'Pages', 'Rotate right', 'Undo', 'Close'],
    ['tr-TR', 'Sayfalar', 'Sağa döndür', 'Geri al', 'Kapat'],
  ] as const) {
    test.describe(locale, () => {
      test.use({ locale });

      test('a tool sheet opens above the message, and its Undo works from there', async ({ page }) => {
        await openApp(page, 'two.pdf', labelledPdf('Two', 2));
        await page.getByRole('tab', { name: task, exact: true }).click();
        const tools = page.locator('#tool-row').getByRole('button');
        await tools.and(page.getByRole('button', { name: rotate, exact: true })).click();
        const card = page.locator('[role="status"] > div').filter({ has: page.locator('p') });
        await expect(card.getByText(undo)).toBeVisible({ timeout: 30_000 });

        await tools.last().click();
        const sheet = page.getByRole('menu');
        await expect(sheet).toBeVisible();
        await expect(async () => {
          const [below, above] = [await card.boundingBox(), await sheet.boundingBox()];
          if (below === null || above === null) throw new Error('the message or the sheet is not there');
          expect(above.y).toBeGreaterThanOrEqual(0);
          expect(above.y + above.height).toBeLessThanOrEqual(below.y);
          expect(below.y + below.height).toBeLessThanOrEqual(844);
          expect(below.x).toBeGreaterThanOrEqual(0);
          expect(below.x + below.width).toBeLessThanOrEqual(390);
        }).toPass({ timeout: 10_000 });
        for (const button of [
          card.getByText(undo),
          card.locator('button').last(),
          sheet.getByRole('menuitem', { name: close, exact: true }),
        ]) {
          const box = await button.boundingBox();
          expect(Math.min(box?.width ?? 0, box?.height ?? 0)).toBeGreaterThanOrEqual(44);
        }

        // The step was taken back: the message says so, above the bars again once the sheet is gone.
        await card.getByText(undo).click();
        await expect(sheet).toHaveCount(0);
        await expect(card.getByText(undo, { exact: true })).toHaveCount(0);
        await standsInPlace(
          page,
          page.locator('[role="status"]').filter({ has: page.locator('p') }),
          'after the sheet',
        );
      });
    });
  }
});
