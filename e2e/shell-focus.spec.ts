/**
 * Where the keyboard focus is after an operation, a closed form and the tool library, and that
 * a message in the status bar moves no button under the pointer.
 */

import type { Locator, Page } from 'playwright/test';
import { CANVAS, notice, openApp, rotateButton, rotateCurrentPage, runTool } from './app-helpers';
import { expect, test } from './test';
import { labelledPdf } from './tool-fixture';
import { chooseTool, openHistory, openPdf, toolButton } from './ui-helpers';
import { framed } from './ui-layers-helpers';
import { placePicture } from './ui-marks-helpers';

/** Presses the focused control and waits for the operation it starts to be over. */
async function pressAndSettle(page: Page, control: Locator, done: string | RegExp): Promise<void> {
  await control.focus();
  await page.keyboard.press('Enter');
  await expect(notice(page, done)).toBeVisible({ timeout: 30_000 });
  await expect(control).toBeEnabled({ timeout: 30_000 });
}

test('rotate keeps the focus, so a second press turns the page again', async ({ page }) => {
  await openApp(page, 'turn.pdf', labelledPdf('Turn', 2));
  await pressAndSettle(page, rotateButton(page), 'rotated.');
  await expect(rotateButton(page)).toBeFocused();
});

test('undo and redo keep the focus when they take the last step', async ({ page }) => {
  await openApp(page, 'steps.pdf', labelledPdf('Steps', 2));
  await rotateCurrentPage(page);
  const history = await openHistory(page);
  const undo = history.getByRole('button', { name: 'Undo', exact: true });
  const redo = history.getByRole('button', { name: 'Redo', exact: true });
  await undo.focus();
  await page.keyboard.press('Enter');
  await expect(notice(page, 'Undone:')).toBeVisible({ timeout: 30_000 });
  await expect(undo).toBeDisabled();
  await expect(undo).toBeFocused();
  await redo.focus();
  await page.keyboard.press('Enter');
  await expect(notice(page, 'Redone:')).toBeVisible({ timeout: 30_000 });
  await expect(redo).toBeDisabled();
  await expect(redo).toBeFocused();
});

test("'Move right' keeps the focus, so a second press moves the selected mark again", async ({ page }) => {
  // The place of the picture lies above the status bar.
  await page.setViewportSize({ width: 1440, height: 900 });
  await openPdf(page);
  await framed(page);
  await placePicture(page, 400, 200, 300, 400);
  const mark = page.locator('[data-mark-selection="existing"]');
  await expect(mark).toHaveCount(1);
  const left = async () => (await mark.boundingBox())?.x ?? 0;
  const moveRight = page.getByRole('button', { name: 'Move right (5 pt)', exact: true });
  await moveRight.focus();
  for (const press of ['first', 'second']) {
    const before = await left();
    await page.keyboard.press('Enter');
    await expect.poll(left, { message: `the ${press} press moves the mark` }).toBeGreaterThan(before + 1);
    await expect(moveRight).toBeEnabled({ timeout: 30_000 });
    await expect(moveRight).toBeFocused();
  }
});

test('a form opened from the library takes the focus; cancelling it gives the focus back to where the user was', async ({
  page,
}) => {
  await openApp(page, 'form.pdf', labelledPdf('Form', 2));
  const thumbnail = page.getByRole('option', { name: 'Go to page 1' });
  // The form belongs to the task on screen, so the thumbnails stay where they are.
  await thumbnail.focus();
  await runTool(page, 'Add watermark');
  const form = page.getByRole('region', { name: 'Add watermark' });
  await expect(form.locator(':focus')).toHaveCount(1, { timeout: 30_000 });
  await form.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(form).toBeHidden();
  await expect(thumbnail).toBeFocused();
});

test('a dialog opened from the library returns the focus to where the user was', async ({ page }) => {
  await openApp(page, 'back.pdf', labelledPdf('Back', 2));
  const thumbnail = page.getByRole('option', { name: 'Go to page 1' });
  for (const [command, dialog] of [
    ['Keyboard shortcuts', /Keyboard shortcuts/],
    ['Settings', /Settings/],
  ] as const) {
    await thumbnail.focus();
    await runTool(page, command);
    await expect(page.getByRole('dialog', { name: dialog })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: dialog })).toBeHidden();
    await expect(thumbnail).toBeFocused();
  }
});

test('after a refused page number the first click on Zoom in still lands', async ({ page }) => {
  await openApp(page, 'zoom.pdf', labelledPdf('Zoom', 2));
  await expect(page.locator(CANVAS).first()).toBeVisible();
  const field = page.getByRole('textbox', { name: 'Page number' });
  const zoomIn = page
    .getByRole('group', { name: 'Page and view controls' })
    .getByRole('button', { name: 'Zoom in' });
  const level = page.getByRole('button', { name: /^Zoom level/ });
  const before = await level.getAttribute('aria-label');
  const at = await zoomIn.boundingBox();
  await field.fill('99');
  await field.press('Enter');
  await expect(page.getByRole('alert').filter({ hasText: 'Enter 1–2' })).toBeInViewport({ ratio: 1 });
  // The message stands over the bar and pushes nothing aside.
  expect(await zoomIn.boundingBox()).toEqual(at);
  if (at === null) throw new Error('the zoom button is not on screen');
  await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
  await page.mouse.down();
  await expect(page.getByRole('alert').filter({ hasText: 'Enter 1–2' })).toBeHidden();
  await page.mouse.up();
  await expect(level).not.toHaveAttribute('aria-label', before ?? '');
});

test('Escape puts the armed tool away and leaves the focus in the page list', async ({ page }) => {
  await openApp(page, 'list.pdf', labelledPdf('List', 2));
  await chooseTool(page, 'Edit', 'Edit text');
  const second = page.getByRole('option', { name: 'Go to page 2' });
  await second.focus();
  await page.keyboard.press('Escape');
  await expect(toolButton(page, 'Select')).toHaveAttribute('aria-pressed', 'true');
  await expect(second).toBeFocused();
});

test('Escape in the settings of a tool puts both away and gives the focus to the pages', async ({ page }) => {
  await openApp(page, 'settings.pdf', labelledPdf('Settings', 2));
  await chooseTool(page, 'Annotate', 'Freehand');
  const settings = page.getByRole('spinbutton', { name: 'Thickness' });
  await settings.focus();
  await page.keyboard.press('Escape');
  await expect(settings).toHaveCount(0);
  await expect(page.locator('[data-page-scroller]')).toBeFocused();
});
