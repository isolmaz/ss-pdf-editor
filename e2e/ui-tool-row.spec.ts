/**
 * The tool row and the left panel: each task shows its own tools with the rest under "More", every
 * panel tool opens its own form beside the page, the page tools act on the document, and the views
 * of the left panel are chosen with the keys of its title menu.
 */

import type { Page } from 'playwright/test';
import { expect, test } from './test';
import { encryptedToolFixturePdf } from './tool-fixture';
import {
  chooseTool,
  leftPanelTitle,
  menuItem,
  openLeftView,
  openPdf,
  openTask,
  rightPanel,
  type TaskName,
  toolButton,
  toolRow,
} from './ui-helpers';

test.use({ viewport: { width: 1440, height: 900 } });

test('the row shows the tools of its task only, and More lists the others until it is closed', async ({
  page,
}) => {
  await openPdf(page);
  await expect(toolButton(page, 'Add text')).toBeVisible();
  await expect(toolButton(page, 'Add password')).toHaveCount(0);

  await openTask(page, 'Redact and protect');
  for (const name of ['Redact', 'Redaction check', 'Add password', 'Remove password', 'Clean document']) {
    await expect(toolButton(page, name)).toBeVisible();
  }
  await expect(toolButton(page, 'Add text')).toHaveCount(0);

  const more = toolButton(page, 'More');
  const entry = page.getByRole('menuitem', { name: 'Delete stored copies', exact: true });
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  await more.click();
  await expect(more).toHaveAttribute('aria-expanded', 'true');
  await expect(entry).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(entry).toHaveCount(0);
  await expect(more).toBeFocused();

  await openTask(page, 'Edit');
  await expect(toolRow(page).getByRole('button', { name: 'Redact', exact: true })).toHaveCount(0);
});

const TOOLS: readonly { readonly task: TaskName; readonly tool: string; readonly panel: string }[] = [
  { task: 'Pages', tool: 'Extract', panel: 'Extract' },
  { task: 'Pages', tool: 'Split document', panel: 'Split document' },
  { task: 'Pages', tool: 'Add document', panel: 'Add document' },
  { task: 'Pages', tool: 'Page numbers, headers, footers', panel: 'Page numbers, headers, footers' },
  { task: 'Edit', tool: 'Add watermark', panel: 'Add watermark' },
  { task: 'Document tools', tool: 'Reduce file size', panel: 'Reduce file size' },
  { task: 'Document tools', tool: 'Save as PDF/A', panel: 'Save as PDF/A' },
  { task: 'Fill and sign', tool: 'Sign with certificate', panel: 'Sign with certificate' },
  { task: 'Fill and sign', tool: 'Fill form', panel: 'Fill form' },
  { task: 'Fill and sign', tool: 'Add form field', panel: 'Add form field' },
  { task: 'Redact and protect', tool: 'Add password', panel: 'Add password' },
  { task: 'Redact and protect', tool: 'Clean document', panel: 'Clean document' },
  { task: 'Redact and protect', tool: 'Redact', panel: 'Redact' },
];

/** Close the panel beside the page: nothing of it stays, and the tools are still there. */
async function closePanel(page: Page, name: string): Promise<void> {
  const panel = rightPanel(page, name);
  await expect(panel).toBeVisible();
  await panel.getByRole('button', { name: 'Close panel', exact: true }).click();
  await expect(panel).toHaveCount(0);
  await expect(toolRow(page)).toBeVisible();
}

for (const { task, tool, panel } of TOOLS) {
  test(`"${tool}" of the ${task} task opens the "${panel}" panel, and its close button puts it away`, async ({
    page,
  }) => {
    await openPdf(page);
    await chooseTool(page, task, tool);
    await closePanel(page, panel);
  });
}

test('"Remove password" is held back with the reason until the document has a password', async ({ page }) => {
  await openPdf(page);
  await openTask(page, 'Redact and protect');
  const tool = toolButton(page, 'Remove password');
  await expect(tool).toBeDisabled();
  await expect(tool).toHaveAccessibleDescription('This document is not protected.');

  await openPdf(page, 'owned.pdf', await encryptedToolFixturePdf('own3r', ''));
  await chooseTool(page, 'Redact and protect', 'Remove password');
  await closePanel(page, 'Remove password');
});

const EXPORTS: readonly { readonly entry: RegExp; readonly panel: string }[] = [
  { entry: /^As images…/, panel: 'Download as images' },
  { entry: /^As text…/, panel: 'Download as text' },
  { entry: /^As Word, Excel or CSV…/, panel: 'Word, Excel or CSV' },
];

for (const { entry, panel } of EXPORTS) {
  test(`the download menu opens the "${panel}" panel, and its close button puts it away`, async ({
    page,
  }) => {
    await openPdf(page);
    await menuItem(page, 'Download', entry);
    await closePanel(page, panel);
  });
}

test('the All tools button opens the library', async ({ page }) => {
  await openPdf(page);
  await page.getByRole('button', { name: 'All tools', exact: true }).click();
  await expect(page.getByRole('dialog').getByRole('combobox')).toBeVisible();
});

test('Rotate right turns the page on screen and Delete removes it', async ({ page }) => {
  await openPdf(page);
  const pages = page.locator('.pdfViewer[data-active-viewer] .page');
  await expect(pages).toHaveCount(2);
  const shape = async () => pages.first().evaluate((element) => element.clientWidth / element.clientHeight);
  expect(await shape()).toBeLessThan(1);

  await chooseTool(page, 'Pages', 'Rotate right');
  // The organiser stands over the viewer in this task; the page itself is looked at in another.
  await openTask(page, 'Edit');
  await expect.poll(shape).toBeGreaterThan(1);

  await chooseTool(page, 'Pages', 'Delete');
  await openTask(page, 'Edit');
  await expect(pages).toHaveCount(1);
});

test('the title menu of the left panel moves between its views with the keys', async ({ page }) => {
  await openPdf(page);
  await openLeftView(page, 'Pages');
  const title = leftPanelTitle(page);
  const views = page.getByRole('menuitemradio');

  await title.focus();
  await page.keyboard.press('Enter');
  await expect(views).toHaveText(['Pages', 'Outline', 'Layers', 'Attachments', 'Signatures']);
  await expect(views.nth(0)).toBeFocused();
  await expect(views.nth(0)).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('ArrowDown');
  await expect(views.nth(1)).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  // Past the first view the last one follows.
  await expect(views.nth(4)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(title).toHaveText('Signatures');
  await expect(page.getByText('This document has no signature fields.')).toBeVisible();

  // A key that is no view's first letter leaves the view where it is.
  await openLeftView(page, 'Layers');
  await title.focus();
  await page.keyboard.press('x');
  await expect(title).toHaveText('Layers');
});

// The page shortcuts (Home and End jump to the first and last page) leave the keys to the task
// tabs and to a menu, as they do for the thumbnail list.
test('Home and End on a task tab or in a menu stay there and leave the viewer on its page', async ({
  page,
}) => {
  await openPdf(page);
  const tab = (name: string) => page.getByRole('tab', { name, exact: true });
  await openTask(page, 'Annotate');
  await page.keyboard.press('Home');
  await expect(tab('Edit')).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('End');
  await expect(tab('Document tools')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByLabel('Page number')).toHaveValue('1');

  await leftPanelTitle(page).click();
  // The menu is drawn and takes the focus after the click returns; a key before that goes elsewhere.
  await expect(page.getByRole('menu')).toBeFocused();
  await page.keyboard.press('End');
  await expect(page.getByRole('menuitemradio', { name: 'Signatures' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByLabel('Page number')).toHaveValue('1');
});
