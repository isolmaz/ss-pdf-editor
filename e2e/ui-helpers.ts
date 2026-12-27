/**
 * Shared driving code of the `ui-*.spec.ts` component specs: open a document, export it
 * and read the bytes back, reach a tool, a panel or a menu, and turn page points into
 * client points. Everything here goes through the controls a user touches.
 */

import { readFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import type { Locator, Page } from 'playwright/test';
import { settled } from './app-helpers';
import { expect, test } from './test';
import { FIXTURE_PAGE, toolFixturePdf } from './tool-fixture';

export const CANVAS = '.pdfViewer[data-active-viewer] .page canvas';

export const pdfFile = (name: string, bytes: Uint8Array) => ({
  name,
  mimeType: 'application/pdf',
  buffer: Buffer.from(bytes),
});

/** Open bytes through the start screen's input and wait until the shell finished opening them. */
export async function openPdf(
  page: Page,
  name = 'doc.pdf',
  bytes: Uint8Array = toolFixturePdf(),
  options: { readonly navigate?: boolean } = {},
): Promise<void> {
  if (options.navigate !== false) await page.goto('/editor/');
  await page
    .locator('input[type="file"][accept*="application/pdf"]')
    .first()
    .setInputFiles(pdfFile(name, bytes));
  await settled(page);
}

/**
 * Press Download in the top bar and read the downloaded bytes back. On the phone the button opens the
 * menu, whose first entry is the download.
 */
export async function exportBytes(page: Page, name: string): Promise<Uint8Array> {
  const download = page.waitForEvent('download', { timeout: 120_000 });
  const button = page.getByRole('button', { name: 'Download', exact: true });
  // Asked first: the menu is a sheet, and the button behind it is hidden from a screen reader.
  const opensMenu = (await button.getAttribute('aria-haspopup')) === 'menu';
  await button.click();
  if (opensMenu) await page.getByRole('menuitem', { name: 'Download as PDF', exact: true }).click();
  const path = test.info().outputPath(name);
  await (await download).saveAs(path);
  return new Uint8Array(readFileSync(path));
}

/**
 * Press Enter in the open tool library once the row it would run is highlighted and can be
 * used: the library drops an Enter on an unavailable row (a shell that is still opening a
 * document disables most of them), without a word.
 */
export async function runHighlightedCommand(page: Page): Promise<void> {
  const rows = page.getByRole('dialog').getByRole('option', { selected: true });
  await expect(rows).toHaveCount(1);
  await expect(rows).not.toHaveAttribute('aria-disabled', 'true');
  await page.keyboard.press('Enter');
}

/** Run a command by name from the tool library (Ctrl+K). */
export async function runCommand(page: Page, command: string): Promise<void> {
  await page.keyboard.press('Control+k');
  await page.getByRole('dialog').getByRole('combobox').fill(command);
  await runHighlightedCommand(page);
}

/** The heading of the review step: only a result that lost, warned about or approximated something shows it. */
export const reviewHeading = (form: Locator): Locator =>
  form.getByRole('heading', { name: 'Review the result' });

/** The review step's one action, whatever the result becomes. */
const REVIEW_ACTION = /^(Apply to document|Open in new tab|Download)$/;

/**
 * Press an operation form's run button, answer a destructive form's question, and wait for the
 * outcome. A clean result is delivered at once and the form closes; one that lost, warned about
 * or approximated something shows its review instead. Returns which of the two happened.
 */
export async function runForm(form: Locator, run: string | RegExp = 'Apply'): Promise<'closed' | 'review'> {
  await form.getByRole('button', { name: run, exact: typeof run === 'string' }).click();
  const goOn = form.getByRole('button', { name: 'Continue', exact: true });
  const review = reviewHeading(form);
  const seen: { outcome: 'closed' | 'review' | null } = { outcome: null };
  await expect
    .poll(
      async () => {
        if (await goOn.isVisible()) await goOn.click();
        else if (await review.isVisible()) seen.outcome = 'review';
        else if (!(await form.isVisible())) seen.outcome = 'closed';
        return seen.outcome;
      },
      { timeout: 120_000 },
    )
    .not.toBeNull();
  return seen.outcome as 'closed' | 'review';
}

/**
 * Run an operation form and, if the result asks to be read first, apply it; wait for the form to
 * close. Returns which way it went, so a spec whose result must be read (it lost or warned about
 * something) or must not be can say so: `expect(await applyForm(form)).toBe('review')`.
 */
export async function applyForm(form: Locator, run: string | RegExp = 'Apply'): Promise<'closed' | 'review'> {
  const outcome = await runForm(form, run);
  if (outcome === 'review') await form.getByRole('button', { name: REVIEW_ACTION }).click();
  await expect(form).toBeHidden({ timeout: 90_000 });
  return outcome;
}

/**
 * Leave the review of a result that has no file. Nothing was written, so it offers no way to
 * apply anything: Close is the one button under the report, and pressing it warns of no lost work.
 */
export async function closeEmptyReview(form: Locator): Promise<void> {
  const page = form.page();
  await expect(reviewHeading(form)).toBeVisible();
  await expect(form.getByRole('button', { name: REVIEW_ACTION })).toHaveCount(0);
  await form.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(form).toBeHidden();
  await expect(page.getByText('The operation was not applied')).toHaveCount(0);
}

/** Pick an option of the page-scope select of an operation form, in either interface language. */
export async function chooseScope(form: Locator, option: string | RegExp): Promise<void> {
  await form.getByRole('combobox', { name: /^(Page range|Sayfa aralığı)$/ }).click();
  await form.page().getByRole('option', { name: option }).click();
}

/** The "Details" button of the message a file written to a new tab or a download ends in, in either interface language. */
export const detailsButton = (page: Page): Locator =>
  page.getByRole('button', { name: /^(Ayrıntılar|Details)$/ });

/** The "Undo" of the message a change of the document ends in, in either interface language. */
const undoInMessage = (page: Page): Locator =>
  page.getByRole('status').getByRole('button', { name: /^(Geri al|Undo)$/ });

/**
 * Wait for the run of the operation form on the page to end and leave its result applied to the
 * document: a clean result is applied at once, one that asked to be read first is applied from its
 * review. The message it ends in then offers its Undo, and {@link openLastReport} shows
 * the report. Neutral about the interface language. Returns `'review'` when the result had to be
 * applied from its review, `'closed'` when it was applied at once.
 */
export async function finishRun(page: Page, timeout = 120_000): Promise<'closed' | 'review'> {
  const apply = page.getByRole('button', { name: /^(Belgeye uygula|Apply to document)$/ });
  const undo = undoInMessage(page);
  await expect(apply.or(undo)).toBeVisible({ timeout });
  const outcome = (await apply.isVisible()) ? 'review' : 'closed';
  if (outcome === 'review') await apply.click();
  await expect(undo).toBeVisible({ timeout: 30_000 });
  return outcome;
}

/** The six tasks, by the name of their tab. */
export type TaskName =
  | 'Edit'
  | 'Annotate'
  | 'Pages'
  | 'Fill and sign'
  | 'Redact and protect'
  | 'Document tools';

/** The row with the tools of the task on screen. */
export const toolRow = (page: Page): Locator => page.locator('#tool-row');

/** A button of the tool row: it is there while its task is on screen and the row has room for it. */
export const toolButton = (page: Page, name: string): Locator =>
  toolRow(page).getByRole('button', { name, exact: true });

/** Show the tools of a task. */
export async function openTask(page: Page, task: TaskName): Promise<void> {
  const tab = page.getByRole('tab', { name: task, exact: true });
  await tab.click();
  await expect(tab).toHaveAttribute('aria-selected', 'true');
  await expect(toolRow(page)).toHaveAccessibleName(task);
}

/** Go to a task and press one of its tools, in the row or in its "More" list. */
export async function chooseTool(page: Page, task: TaskName, tool: string): Promise<void> {
  await openTask(page, task);
  const button = toolButton(page, tool);
  if (await button.isVisible()) {
    await button.click();
    return;
  }
  await toolButton(page, 'More').click();
  await page.getByRole('menuitem', { name: tool, exact: true }).click();
}

/** The menus outside the tool row: three of the top bar and the one at the end of the status bar. */
export type MenuName = 'Document' | 'Download' | 'Settings and help' | 'View';

/** The button that opens a menu; the one of the document menu carries the document's name. */
export function menuButton(page: Page, menu: MenuName): Locator {
  if (menu === 'Document') return page.locator('header button[aria-haspopup="menu"]').first();
  const name = menu === 'Download' ? 'More download and save options' : menu;
  return page.getByRole('button', { name, exact: true });
}

/** An entry of the menu that is open, whether it acts, switches or chooses. */
export const menuEntry = (page: Page, name: string | RegExp): Locator =>
  page
    .getByRole('menuitem', { name })
    .or(page.getByRole('menuitemcheckbox', { name }))
    .or(page.getByRole('menuitemradio', { name }));

/** Open a menu and choose one of its entries. */
export async function menuItem(page: Page, menu: MenuName, item: string | RegExp): Promise<void> {
  await menuButton(page, menu).click();
  await menuEntry(page, item).first().click();
}

export interface PageFrame {
  readonly box: { readonly x: number; readonly y: number };
  readonly scale: number;
}

/**
 * The first page's painted box, once the tool settings are not locked. An operation swaps the
 * viewer for one with the new version: a page of the one that has just left measures as an empty
 * box at the window's corner, and a side panel that opens or closes moves the page and fits it to the
 * room that is left, so the box is measured until it has a width and has come to rest.
 */
export async function pageFrame(page: Page, size = FIXTURE_PAGE, index = 0): Promise<PageFrame> {
  await expect(page.locator(CANVAS).nth(index)).toBeVisible();
  const sheet = page.locator('.pdfViewer[data-active-viewer] .page').nth(index);
  let box = { x: 0, y: 0, width: 0 };
  await expect
    .poll(async () => {
      const last = box;
      box = await sheet.evaluate((element) => {
        const bounds = element.getBoundingClientRect();
        return {
          x: bounds.x + element.clientLeft,
          y: bounds.y + element.clientTop,
          width: element.clientWidth,
        };
      });
      return box.width > 0 && box.x === last.x && box.y === last.y && box.width === last.width;
    })
    .toBe(true);
  return { box, scale: box.width / size.width };
}

/** A page point (PDF user space, origin bottom-left) as a client point. */
export function toClient(
  frame: PageFrame,
  x: number,
  y: number,
  size: { readonly height: number } = FIXTURE_PAGE,
): { x: number; y: number } {
  return { x: frame.box.x + x * frame.scale, y: frame.box.y + (size.height - y) * frame.scale };
}

/** A press, a travel and a release. */
export async function drag(
  page: Page,
  from: { x: number; y: number },
  to: { x: number; y: number },
  steps = 12,
): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps });
  await page.mouse.up();
}

/** Drag between two page points of the first page. */
export async function dragPage(
  page: Page,
  from: readonly [number, number],
  to: readonly [number, number],
  steps = 12,
): Promise<void> {
  const frame = await pageFrame(page);
  await drag(page, toClient(frame, from[0], from[1]), toClient(frame, to[0], to[1]), steps);
}

/** Click one page point of the first page. */
export async function clickPage(page: Page, x: number, y: number): Promise<void> {
  const frame = await pageFrame(page);
  const point = toClient(frame, x, y);
  await page.mouse.click(point.x, point.y);
}

/** The views of the left panel, by the name its title menu gives them. */
export type LeftView = 'Pages' | 'Outline' | 'Layers' | 'Attachments' | 'Signatures';

/** The left panel, beside the page. */
export const leftPanel = (page: Page): Locator =>
  page.getByRole('region', { name: 'Left panel', exact: true });

/**
 * The pages a user can act on: the list of the left panel or, in the Pages task, the organiser over
 * it. The list under the organiser is out of reach and does not count.
 */
export const pageOptions = (page: Page): Locator =>
  page.locator('[role="listbox"] [data-page-option]:not([inert] *)');

/** The title of the left panel: it names the view and opens the menu with the others. */
export const leftPanelTitle = (page: Page): Locator =>
  leftPanel(page).getByRole('heading', { level: 2 }).getByRole('button');

/** Show a view of the left panel, and the panel itself when it is closed. */
export async function openLeftView(page: Page, view: LeftView): Promise<void> {
  if (!(await leftPanel(page).isVisible()))
    await page.getByRole('button', { name: 'Show or hide left panel', exact: true }).click();
  await leftPanelTitle(page).click();
  await page.getByRole('menuitemradio', { name: view, exact: true }).click();
  await expect(leftPanelTitle(page)).toHaveText(view);
}

/** The right panel while it shows `title`: a tool's settings, a form or a view. */
export const rightPanel = (page: Page, title: string): Locator =>
  page.getByRole('region', { name: title, exact: true });

/** Open the comments beside the page. */
export async function openComments(page: Page): Promise<Locator> {
  await chooseTool(page, 'Annotate', 'Comments');
  const panel = rightPanel(page, 'Comments');
  await expect(panel).toBeVisible();
  return panel;
}

/** Open the change history of the document beside the page, in either interface language. */
export async function openHistory(page: Page): Promise<Locator> {
  await menuItem(page, 'Document', /^(Değişiklik geçmişi|Change history)$/);
  const panel = page.getByRole('region', { name: /^(Geçmiş|History)$/ });
  await expect(panel).toBeVisible();
  return panel;
}

/** Open the report of the operation applied last, from the history; neutral about the interface language. */
export async function openLastReport(page: Page): Promise<Locator> {
  const history = await openHistory(page);
  await history.getByRole('button', { name: /^(Son işlemin raporu|Report of the last operation)$/ }).click();
  const report = page.getByRole('dialog');
  await expect(report).toBeVisible();
  return report;
}

/** An RGB PNG, deflated and checksummed here (the repository root has no image library). */
export function encodePng(
  width: number,
  height: number,
  pixel: (x: number, y: number) => readonly [number, number, number],
): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (bytes: Buffer) => {
    let c = 0xffffffff;
    for (const byte of bytes) c = (crcTable[(c ^ byte) & 0xff] ?? 0) ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([length, body, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const rows: Buffer[] = [];
  for (let y = 0; y < height; y += 1) {
    const row = Buffer.alloc(1 + width * 3);
    for (let x = 0; x < width; x += 1) row.set(pixel(x, y), 1 + x * 3);
    rows.push(row);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.concat(rows))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** A white field with a dark diagonal bar: the shape of a photographed signature. */
export function inkPng(
  width = 120,
  height = 40,
  ink: readonly [number, number, number] = [20, 20, 20],
): Buffer {
  return encodePng(width, height, (x, y) => {
    const onBar = x > 10 && x < width - 10 && Math.abs(y - ((x - 10) * (height - 10)) / (width - 20) - 5) < 2;
    return onBar ? ink : [255, 255, 255];
  });
}

/**
 * A photograph of a sheet of paper on a dark desk: a white page with text-like dark lines,
 * its corners at the given fractions of the picture (clockwise from the top-left).
 */
export function sheetPhotoPng(
  corners: readonly [
    readonly [number, number],
    readonly [number, number],
    readonly [number, number],
    readonly [number, number],
  ] = [
    [0.15, 0.1],
    [0.85, 0.12],
    [0.82, 0.9],
    [0.18, 0.88],
  ],
  width = 600,
  height = 800,
): Buffer {
  const quad = corners.map(([x, y]) => [x * width, y * height] as const);
  const inside = (px: number, py: number): boolean => {
    let sign = 0;
    for (let index = 0; index < 4; index += 1) {
      const a = quad[index] as readonly [number, number];
      const b = quad[(index + 1) % 4] as readonly [number, number];
      const cross = (b[0] - a[0]) * (py - a[1]) - (b[1] - a[1]) * (px - a[0]);
      if (cross !== 0) {
        if (sign === 0) sign = Math.sign(cross);
        else if (Math.sign(cross) !== sign) return false;
      }
    }
    return true;
  };
  return encodePng(width, height, (x, y) => {
    if (!inside(x, y)) return [38, 30, 26];
    // Lines of text on the paper.
    if (y % 40 < 6 && x % 90 < 70 && y > height * 0.2 && y < height * 0.8) return [30, 30, 30];
    return [244, 244, 240];
  });
}
