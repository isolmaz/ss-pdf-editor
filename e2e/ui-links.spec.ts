/**
 * The links of a document with the Select and the Hand tool, in a wide and in a narrow window: what
 * is shown, what opens, and that nothing leaves the page before the user asks for it.
 */

import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Page } from 'playwright/test';
import { expect, test } from './test';
import { openPdf } from './ui-helpers';

const WEB_PATH = '/a/long/path/that/goes/on/and/on/and/on/to/the/very/end?with=a&query=1';
const SCRIPT = 'javascript:alert(document.domain)';

/** Two A4 pages; the first carries a page link, a web link and a script link. */
function linksPdf(web: string): Uint8Array {
  const link = (y: number, action: string) =>
    `<< /Type /Annot /Subtype /Link /Rect [100 ${y} 300 ${y + 24}] /Border [0 0 1] ${action} >>`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Annots [5 0 R 6 0 R 7 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] >>',
    link(740, '/Dest [4 0 R /Fit]'),
    link(690, `/A << /S /URI /URI (${web}) >>`),
    link(640, `/A << /S /URI /URI (${SCRIPT.replaceAll(/[()]/g, '\\$&')}) >>`),
  ];
  let body = '%PDF-1.7\n';
  const offsets = objects.map((object, index) => {
    const at = body.length;
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return at;
  });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const at of offsets) body += `${String(at).padStart(10, '0')} 00000 n \n`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(body);
}

const link = (page: Page, id: number) =>
  page.locator(`.pdfViewer[data-active-viewer] [data-annotation-id="${id}R"]`);
const PAGE_LINK = 5;
const WEB_LINK = 6;
const SCRIPT_LINK = 7;

/** The top edge of the second page, relative to the window. */
const secondPageTop = (page: Page) =>
  page
    .locator('.pdfViewer[data-active-viewer] .page')
    .nth(1)
    .evaluate((element) => element.getBoundingClientRect().top);

for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const) {
  test.describe(`at ${width} px`, () => {
    test.use({ viewport: { width, height } });

    test('links are offered by the Select tool and followed by the Hand tool', async ({ page, context }) => {
      // A real server: a tab opened by Ctrl+click is out of reach of a routed request.
      const requests: string[] = [];
      const server = createServer((request, response) => {
        if (request.url === WEB_PATH) requests.push(request.headers.referer ?? 'no referrer');
        response.setHeader('content-type', 'text/html');
        response.end('<link rel="icon" href="data:,"><title>there</title>');
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const web = `http://127.0.0.1:${(server.address() as AddressInfo).port}${WEB_PATH}`;
      await openPdf(page, 'links.pdf', linksPdf(web));
      const shot = (name: string) =>
        process.env.UI_SHOTS === undefined
          ? undefined
          : page.screenshot({ path: `${process.env.UI_SHOTS}/${name}-${width}.png` });
      // The panel or the strip; the section of the selected mark is inside the panel.
      const actions = page.getByRole('region').filter({ hasText: 'Selected object' }).first();

      // Select: a click shows the target and opens nothing.
      const anchor = link(page, WEB_LINK).locator('a');
      await expect(anchor).toHaveAttribute('title', `Click to select. Ctrl+click: ${web}`);
      expect(await anchor.evaluate((element) => getComputedStyle(element).cursor)).toBe('default');
      await link(page, WEB_LINK).click();
      const address = page.getByText(web, { exact: true });
      await expect(address).toBeVisible();
      const open = actions.getByRole('link', { name: 'Open in new tab' });
      await expect(open).toBeVisible();
      await shot('web');
      expect(requests).toEqual([]);

      const opened = context.waitForEvent('page');
      await open.click();
      const tab = await opened;
      await tab.waitForLoadState();
      expect(tab.url()).toBe(web);
      expect(await tab.evaluate(() => window.opener)).toBeNull();
      expect(requests).toEqual(['no referrer']);
      await tab.close();

      // The script link says why it stays shut.
      await link(page, SCRIPT_LINK).click();
      await expect(actions.getByText(SCRIPT, { exact: true })).toBeVisible();
      await expect(actions.getByText(/^This link does not open/)).toBeVisible();
      await expect(actions.getByRole('link', { name: 'Open in new tab' })).toHaveCount(0);
      await shot('script');

      // The page link: the button goes there, and so does a click with Ctrl.
      const start = await secondPageTop(page);
      await link(page, PAGE_LINK).click();
      const go = actions.getByRole('button', { name: 'Go to page 2' });
      await expect(go).toBeVisible();
      await shot('page');
      await go.click();
      await expect.poll(() => secondPageTop(page)).toBeLessThan(start - 200);
      await link(page, PAGE_LINK).scrollIntoViewIfNeeded();
      const back = await secondPageTop(page);
      await link(page, PAGE_LINK).click({ modifiers: ['Control'] });
      await expect.poll(() => secondPageTop(page)).toBeLessThan(back - 200);

      // Ctrl+click opens the address at once.
      await link(page, WEB_LINK).scrollIntoViewIfNeeded();
      const followed = context.waitForEvent('page');
      await link(page, WEB_LINK).click({ modifiers: ['Control'] });
      const second = await followed;
      await second.waitForLoadState();
      expect(second.url()).toBe(web);
      await second.close();
      await page.bringToFront();
      expect(requests).toEqual(['no referrer', 'no referrer']);

      // The keyboard: Tab reaches each link, Enter leads to its action.
      await page.keyboard.press('Escape');
      await link(page, PAGE_LINK).locator('a').focus();
      await page.keyboard.press('Tab');
      await expect(anchor).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(link(page, SCRIPT_LINK)).toBeFocused();
      await page.keyboard.press('Shift+Tab');
      await page.keyboard.press('Enter');
      await expect(open).toBeFocused();
      expect(requests).toHaveLength(2);
      await page.keyboard.press('Escape');

      // Hand: a plain click follows, and the script still does nothing.
      await page.keyboard.press('h');
      await expect(anchor).toHaveAttribute('title', web);
      expect(await anchor.evaluate((element) => getComputedStyle(element).cursor)).toBe('pointer');
      await link(page, SCRIPT_LINK).click();
      const third = context.waitForEvent('page');
      await link(page, WEB_LINK).click();
      const handTab = await third;
      await handTab.waitForLoadState();
      expect(handTab.url()).toBe(web);
      await handTab.close();
      await page.bringToFront();
      const before = await secondPageTop(page);
      await link(page, PAGE_LINK).click();
      await expect.poll(() => secondPageTop(page)).toBeLessThan(before - 200);
      expect(requests).toHaveLength(3);
      expect(context.pages()).toHaveLength(1);
      server.close();
    });
  });
}
