import type { Page } from 'playwright/test';
import { clickOnPage, dragOnPage, notice, openApp, rotateCurrentPage } from './app-helpers';
import { expect, test } from './test';
import { labelledPdf } from './tool-fixture';
import {
  chooseTool,
  leftPanel,
  menuButton,
  menuEntry,
  openHistory,
  openTask,
  rightPanel,
  toolButton,
} from './ui-helpers';

/**
 * The keyboard layer (`useShortcuts.ts`), driven with real key presses: what each chord does,
 * that a text field keeps its keys (except the five that work from anywhere), that Delete and
 * select-all decline when there is nothing to act on, and that composite widgets keep the
 * navigation keys.
 */

test.use({ viewport: { width: 1440, height: 900 } });

const pageField = (page: Page) => page.getByRole('textbox', { name: 'Page number' });

test('PageDown, PageUp, End and Home move through the pages and the page field follows', async ({ page }) => {
  await openApp(page, 'keys.pdf', labelledPdf('Key', 4));
  await expect(pageField(page)).toHaveValue('1');
  await page.keyboard.press('PageDown');
  await expect(pageField(page)).toHaveValue('2');
  await page.keyboard.press('End');
  await expect(pageField(page)).toHaveValue('4');
  await page.keyboard.press('PageUp');
  await expect(pageField(page)).toHaveValue('3');
  await page.keyboard.press('Home');
  await expect(pageField(page)).toHaveValue('1');
});

test('Ctrl+= , Ctrl+-, Ctrl+1 and Ctrl+0 step the zoom through the standard stops the status bar reports', async ({
  page,
}) => {
  await openApp(page, 'zoom.pdf', labelledPdf('Zoom', 1, { size: [1190, 842] }));
  const zoom = (value: RegExp) => page.getByRole('button', { name: value });
  // The scale pdf.js draws the pages at (its `--scale-factor` is in CSS pixels per point).
  const drawn = () =>
    page.evaluate(() => {
      const viewer = document.querySelector('.pdfViewer[data-active-viewer]');
      if (viewer === null) return Number.NaN;
      const factor = Number.parseFloat(getComputedStyle(viewer).getPropertyValue('--scale-factor'));
      return Math.round(((factor * 72) / 96) * 100);
    });
  // A document wider than the window opens at fit width, and the status bar reports the scale it
  // is drawn at: an open must not reset the report to 100% after the viewer has applied fit width.
  const fit = await drawn();
  expect(fit).not.toBe(100);
  await expect(zoom(new RegExp(`^Zoom level \\(${fit}%\\)$`))).toBeVisible();
  await page.keyboard.press('Control+1');
  await expect(zoom(/^Zoom level \(100%\)$/)).toBeVisible();
  expect(await drawn()).toBe(100);
  await page.keyboard.press('Control+=');
  await expect(zoom(/^Zoom level \(110%\)$/)).toBeVisible();
  await page.keyboard.press('Control+-');
  await page.keyboard.press('Control+-');
  await expect(zoom(/^Zoom level \(90%\)$/)).toBeVisible();
  expect(await drawn()).toBe(90);
  await page.keyboard.press('Control+0');
  await expect(zoom(new RegExp(`^Zoom level \\(${fit}%\\)$`))).toBeVisible();
  expect(await drawn()).toBe(fit);
});

test('the zoom button opens a menu of the standard stops and a typed value, and Fit page and Fit width stand beside it', async ({
  page,
}) => {
  await openApp(page, 'menu.pdf', labelledPdf('Menu', 1, { size: [1190, 842] }));
  const button = page.getByRole('button', { name: /^Zoom level \(\d+%\)$/ });
  const fitWidth = (await button.textContent()) ?? '';
  const panel = page.getByRole('dialog', { name: 'Zoom level' });

  await button.click();
  await panel.getByRole('button', { name: '150%', exact: true }).click();
  await expect(panel).toBeHidden();
  await expect(button).toHaveText('150%');

  await button.click();
  await expect(panel.getByRole('button', { name: '150%', exact: true })).toHaveAttribute(
    'aria-current',
    'true',
  );
  const typed = panel.getByRole('textbox', { name: 'Zoom (%)' });
  await typed.fill('600');
  await typed.press('Enter');
  await expect(panel.getByRole('alert')).toHaveText('Enter a value from 25 to 400.');
  await expect(typed).toHaveAttribute('aria-invalid', 'true');
  await typed.fill('80');
  await typed.press('Enter');
  await expect(button).toHaveText('80%');

  const controls = page.getByRole('group', { name: 'Page and view controls' });
  await controls.getByRole('button', { name: 'Fit page', exact: true }).click();
  await expect(button).not.toHaveText('80%');
  await controls.getByRole('button', { name: 'Fit width', exact: true }).click();
  await expect(button).toHaveText(fitWidth);

  await button.click();
  await expect(panel).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await expect(button).toBeFocused();
});

test('F4 and Shift+F4 toggle the left and the right panel, F9 the reading mode, Escape closes it', async ({
  page,
}) => {
  await openApp(page, 'docks.pdf', labelledPdf('Dock', 2));
  const thumbnails = leftPanel(page).getByRole('option');
  await expect(thumbnails.first()).toBeVisible();
  await page.keyboard.press('F4');
  await expect(thumbnails).toHaveCount(0);
  await page.keyboard.press('F4');
  await expect(thumbnails.first()).toBeVisible();

  const history = await openHistory(page);
  await page.keyboard.press('Shift+F4');
  await expect(history).toHaveCount(0);
  await expect(thumbnails.first()).toBeVisible();
  // With nothing else to show the panel opens on the comments.
  await page.keyboard.press('Shift+F4');
  await expect(rightPanel(page, 'Comments')).toBeVisible();

  const reading = async () => {
    await menuButton(page, 'View').click();
    const checked = await menuEntry(page, 'Reading mode').getAttribute('aria-checked');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);
    return checked;
  };
  await page.keyboard.press('F9');
  expect(await reading()).toBe('true');
  await page.keyboard.press('F9');
  expect(await reading()).toBe('false');
});

test('F5 is not the shell`s: the key reaches the browser unhandled and the right panel stays', async ({
  page,
}) => {
  await openApp(page, 'reload.pdf', labelledPdf('Reload', 1));
  const history = await openHistory(page);
  await page.evaluate(() => {
    Object.assign(window, { f5: [] as boolean[] });
    window.addEventListener('keydown', (event) => {
      if (event.key === 'F5') (window as unknown as { f5: boolean[] }).f5.push(event.defaultPrevented);
    });
  });
  await page.keyboard.press('F5');
  await page.keyboard.press('Control+F5');
  expect(await page.evaluate(() => (window as unknown as { f5: boolean[] }).f5)).toEqual([false, false]);
  await expect(history).toBeVisible();
});

test('the tool letters arm the tools and put them away again, the tool row names each letter, and a field keeps its letters', async ({
  page,
}) => {
  await openApp(page, 'letters.pdf', labelledPdf('Letters', 2));
  const pressed = (name: string) => toolButton(page, name).and(page.locator('[aria-pressed="true"]'));
  const select = 'Select';
  const letters: readonly (readonly [string, string])[] = [
    ['h', 'Pan'],
    ['e', 'Edit text'],
    ['t', 'Add text'],
    ['u', 'Highlight'],
    ['d', 'Freehand'],
    ['r', 'Draw shape'],
    ['n', 'Add note'],
    ['k', 'Add link'],
    ['m', 'Measure distance'],
    ['x', 'Redact'],
  ];
  for (const [letter, name] of letters) {
    await page.keyboard.press(letter);
    await expect(pressed(name), letter).toHaveCount(1);
    await page.keyboard.press(letter);
    await expect(pressed(select), letter).toHaveCount(1);
  }
  await page.keyboard.press('d');
  await page.keyboard.press('v');
  await expect(pressed(select)).toHaveCount(1);

  // A modified letter is not the tool's, and neither is a letter typed into a field.
  await page.keyboard.press('Shift+D');
  await page.keyboard.press('Alt+d');
  await expect(pressed(select)).toHaveCount(1);
  await pageField(page).focus();
  await page.keyboard.press('d');
  await expect(pressed(select)).toHaveCount(1);
  await pageField(page).blur();

  await openTask(page, 'Annotate');
  await toolButton(page, 'Freehand').hover();
  await expect(page.getByRole('tooltip')).toHaveText('Freehand (D)');
  await expect(toolButton(page, 'Freehand')).toHaveAttribute('aria-keyshortcuts', 'D');
});

test('Ctrl+Shift+D opens the document properties form and Ctrl+H the find and replace form', async ({
  page,
}) => {
  await openApp(page, 'forms.pdf', labelledPdf('Form', 2));
  await page.keyboard.press('Control+Shift+D');
  await expect(page.getByRole('region', { name: /Document properties/ })).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: 'Close panel', exact: true }).click();
  await page.keyboard.press('Control+h');
  await expect(page.getByRole('region', { name: /Find and replace/ })).toBeVisible({ timeout: 30_000 });
});

test('Ctrl+P opens the print dialog and Ctrl+K the tool library, which Escape closes', async ({ page }) => {
  await openApp(page, 'print.pdf', labelledPdf('Print', 2));
  await page.keyboard.press('Control+p');
  await expect(page.getByRole('dialog', { name: 'Print' })).toBeVisible({ timeout: 30_000 });
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Print' })).toBeHidden();
  await page.keyboard.press('Control+k');
  await expect(page.getByRole('combobox')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('combobox')).toBeHidden();
});

test('Ctrl+Z, Ctrl+Shift+Z and Ctrl+Y walk the history', async ({ page }) => {
  await openApp(page, 'undo.pdf', labelledPdf('Undo', 2));
  await rotateCurrentPage(page);
  await page.keyboard.press('Control+z');
  await expect(notice(page, 'Undone:')).toBeVisible({ timeout: 30_000 });
  await page.keyboard.press('Control+Shift+Z');
  await expect(notice(page, 'Redone:')).toBeVisible({ timeout: 30_000 });
  await page.keyboard.press('Control+z');
  await expect(notice(page, 'Undone:')).toBeVisible({ timeout: 30_000 });
  await page.keyboard.press('Control+y');
  await expect(notice(page, 'Redone:')).toBeVisible({ timeout: 30_000 });
});

test('a text field keeps its keys: PageDown, undo and Delete skip the shell, Ctrl+K and Ctrl+S still work', async ({
  page,
}) => {
  await openApp(page, 'field.pdf', labelledPdf('Field', 3));
  await rotateCurrentPage(page);
  await expect(notice(page, 'rotated.')).toBeVisible();
  // Let the notice go so a later "Undone" can only come from a fresh press.
  await notice(page, 'rotated.').getByRole('button', { name: 'Close' }).click();
  await expect(notice(page, 'rotated.')).toHaveCount(0);

  const field = pageField(page);
  await field.focus();
  await page.keyboard.press('PageDown');
  await page.keyboard.press('Control+z');
  await expect(notice(page, 'Undone:')).toHaveCount(0);
  await expect(field).toHaveValue('1');

  // Ctrl+K works from inside the field.
  await page.keyboard.press('Control+k');
  await expect(page.getByRole('combobox')).toBeVisible();
  await page.keyboard.press('Escape');

  // Ctrl+S works from inside the field too: with no file handle and a save picker that is
  // cancelled by the browser's own default the shell answers by trying to save.
  const picker = page.evaluate(
    () =>
      new Promise<boolean>((resolve) => {
        Object.assign(window, {
          showSaveFilePicker: async () => {
            resolve(true);
            throw new DOMException('cancelled', 'AbortError');
          },
        });
      }),
  );
  await field.focus();
  await page.keyboard.press('Control+s');
  expect(await picker).toBe(true);
});

test('Delete and select-all decline when no mark is selected and the page keeps the keys', async ({
  page,
}) => {
  await openApp(page, 'marks.pdf', labelledPdf('Marks', 1));
  // A bubble-phase observer sees only the keys the shell did not consume.
  await page.evaluate(() => {
    const seen: { key: string; prevented: boolean }[] = [];
    Object.assign(window, { __seen: seen });
    window.addEventListener('keydown', (event) =>
      seen.push({ key: event.key, prevented: event.defaultPrevented }),
    );
  });
  await page.locator('.pdfViewer[data-active-viewer]').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('Delete');
  await page.keyboard.press('Control+a');
  await page.keyboard.press('PageDown');
  const seen: { key: string; prevented: boolean }[] = await page.evaluate(() =>
    Reflect.get(window, '__seen'),
  );
  expect(seen.find((entry) => entry.key === 'Delete')).toEqual({ key: 'Delete', prevented: false });
  expect(seen.find((entry) => entry.key === 'a')).toEqual({ key: 'a', prevented: false });
  // PageDown was the shell's: consumed in the capture phase, never seen by the page.
  expect(seen.find((entry) => entry.key === 'PageDown')).toBeUndefined();
  await expect(notice(page, 'removed')).toHaveCount(0);
});

test('with a mark drawn, select-all selects it and Delete removes it with one undo step', async ({
  page,
}) => {
  await openApp(page, 'draw.pdf', labelledPdf('Draw', 1));
  await chooseTool(page, 'Annotate', 'Draw shape');
  await expect(rightPanel(page, 'Shape')).toBeVisible();
  await dragOnPage(page, [100, 600], [260, 700]);
  await page.keyboard.press('v');
  // Back in the select tool the common layer is ready once the inventory is read.
  await expect(toolButton(page, 'Select')).toHaveAttribute('aria-pressed', 'true');
  await clickOnPage(page, 450, 300);
  await expect(page.getByText('Selected shape')).toHaveCount(0);
  await page.keyboard.press('Control+a');
  await expect(page.getByText('Selected shape')).toBeVisible({ timeout: 30_000 });
  await page.keyboard.press('Delete');
  await expect(notice(page, '1 mark(s) removed.')).toBeVisible({ timeout: 30_000 });
  await page.keyboard.press('Control+z');
  await expect(notice(page, 'Undone:')).toBeVisible({ timeout: 30_000 });
});

test('an open dialog keeps the keys from the document behind it', async ({ page }) => {
  await openApp(page, 'behind.pdf', labelledPdf('Behind', 3));
  await chooseTool(page, 'Annotate', 'Draw shape');
  await expect(rightPanel(page, 'Shape')).toBeVisible();
  await dragOnPage(page, [100, 600], [260, 700]);
  await page.keyboard.press('v');
  await expect(toolButton(page, 'Select')).toHaveAttribute('aria-pressed', 'true');
  await clickOnPage(page, 450, 300);
  await expect(page.getByText('Selected shape')).toHaveCount(0);
  await page.keyboard.press('Control+a');
  await expect(page.getByText('Selected shape')).toBeVisible({ timeout: 30_000 });

  await page.keyboard.press('Control+p');
  const print = page.getByRole('dialog', { name: 'Print' });
  await expect(print).toBeVisible({ timeout: 30_000 });
  for (const key of ['Delete', 'Backspace', 'Control+z', 'PageDown', 'F9']) await page.keyboard.press(key);
  await page.keyboard.press('Escape');
  await expect(print).toBeHidden();

  await expect(page.getByText('Selected shape')).toBeVisible();
  await expect(notice(page, 'removed')).toHaveCount(0);
  await expect(notice(page, 'Undone:')).toHaveCount(0);
  await expect(pageField(page)).toHaveValue('1');
});

test('End on a focused task tab moves along the task row and does not turn the page', async ({ page }) => {
  await openApp(page, 'menu.pdf', labelledPdf('Menu', 3));
  const tabs = page.getByRole('tablist').getByRole('tab');
  await tabs.first().focus();
  await page.keyboard.press('End');
  await expect(tabs.last()).toBeFocused();
  await expect(pageField(page)).toHaveValue('1');
  await page.keyboard.press('Home');
  await expect(tabs.first()).toBeFocused();
  await expect(pageField(page)).toHaveValue('1');
});
