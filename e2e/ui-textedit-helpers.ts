/** Driving Edit text the way a user does: open a file, arm the tool, point at a paragraph, download. */

import { readFileSync } from 'node:fs';
import type { Locator, Page } from 'playwright/test';
import { expect, test } from './test';

/** Open `bytes` with the tool armed, and wait until its paragraphs are outlined. */
export async function openForText(page: Page, bytes: Uint8Array): Promise<void> {
  await page.goto('/editor/');
  await page
    .locator('input[type="file"][accept*="pdf"]')
    .first()
    .setInputFiles({ name: 'text.pdf', mimeType: 'application/pdf', buffer: Buffer.from(bytes) });
  await expect(page.locator('.pdfViewer[data-active-viewer] .page canvas').first()).toBeVisible({
    timeout: 30_000,
  });
  await page.getByRole('toolbar').first().getByRole('button', { name: 'Edit text', exact: true }).click();
  await expect(page.locator('[data-text-block]').first()).toBeVisible({ timeout: 30_000 });
}

/** The outline of the paragraph with `text`, on however many lines it stands. */
export function paragraph(page: Page, text: string): Locator {
  const words = text.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&').replaceAll(' ', '\\s+');
  return page
    .locator('[data-text-block]')
    .and(page.getByRole('button', { name: new RegExp(`^${words} — `) }));
}

/** The field the open paragraph is typed in. */
export const field = (page: Page): Locator => page.getByRole('textbox', { name: 'Paragraph', exact: true });

export const settings = (page: Page): Locator => page.getByRole('region', { name: 'Paragraph', exact: true });

export async function downloaded(page: Page): Promise<Uint8Array> {
  const [file] = await Promise.all([
    page.waitForEvent('download', { timeout: 60_000 }),
    page.getByRole('button', { name: 'Download', exact: true }).click(),
  ]);
  const path = test.info().outputPath(file.suggestedFilename());
  await file.saveAs(path);
  return new Uint8Array(readFileSync(path));
}
