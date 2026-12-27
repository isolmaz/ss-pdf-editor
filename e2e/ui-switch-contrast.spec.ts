/**
 * Where a switch's thumb stands is what says on or off, so the thumb is told from its track with at
 * least 3:1 (WCAG 1.4.11): in both themes, on and off, also while the switch cannot be used.
 */

import type { Locator, Page } from 'playwright/test';
import { openSettings } from './settings';
import { expect, test } from './test';
import { turnedPdf } from './ui-side-panel-fixture';

test.use({ locale: 'en-US' });

const sensitive = (dialog: Locator) => dialog.getByRole('switch', { name: 'Sensitive session' });

async function openDocument(page: Page): Promise<void> {
  await page.goto('/editor/');
  await page
    .locator('input[type="file"][accept*="pdf"]')
    .first()
    .setInputFiles({
      name: 'switch.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from(turnedPdf([{ rotate: 0 }])),
    });
  await expect(page.locator('.pdfViewer[data-active-viewer] .page canvas').first()).toBeVisible({
    timeout: 30_000,
  });
}

/** The contrast the thumb and the track have on screen, each painted over what lies behind it. */
function thumbContrast(control: Locator): Promise<number> {
  return control.evaluate((track) => {
    const thumb = track.firstElementChild;
    const pen = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    if (thumb === null || pen === null) throw new Error('no thumb to measure');
    const behind: Element[] = [];
    for (let node = track.parentElement; node !== null; node = node.parentElement) behind.unshift(node);
    const luminance = (layers: readonly Element[], faded: readonly Element[]) => {
      const paint = (element: Element, alpha: number) => {
        pen.globalAlpha = alpha;
        pen.fillStyle = getComputedStyle(element).backgroundColor;
        pen.fillRect(0, 0, 1, 1);
      };
      pen.globalAlpha = 1;
      pen.fillStyle = 'white';
      pen.fillRect(0, 0, 1, 1);
      for (const element of layers) paint(element, 1);
      const ground = [...pen.getImageData(0, 0, 1, 1).data];
      for (const element of faded) paint(element, 1);
      const full = pen.getImageData(0, 0, 1, 1).data;
      const opacity = Number(getComputedStyle(track).opacity);
      const [red = 0, green = 0, blue = 0] = ground.map((value, at) => {
        const share = (value + ((full[at] ?? 0) - value) * opacity) / 255;
        return share <= 0.04045 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
    };
    const [dark = 0, light = 0] = [luminance(behind, [track]), luminance(behind, [track, thumb])].sort(
      (one, other) => one - other,
    );
    return (light + 0.05) / (dark + 0.05);
  });
}

const readable = (control: Locator, state: string) =>
  expect.poll(() => thumbContrast(control), { message: state, timeout: 3000 }).toBeGreaterThanOrEqual(3);

for (const forcedColors of ['none', 'active'] as const) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test(`a switch shows its state, ${colorScheme}, forced colours ${forcedColors}`, async ({ page }) => {
      await page.emulateMedia({ colorScheme, forcedColors });
      await page.goto('/editor/');
      // Without a document there is no session to make sensitive.
      const idle = sensitive(await openSettings(page));
      await expect(idle).toBeDisabled();
      await readable(idle, 'off, disabled');

      await openDocument(page);
      const control = sensitive(await openSettings(page));
      await expect(control).toHaveAttribute('aria-checked', 'false');
      await readable(control, 'off');
      await control.click();
      await expect(control).toHaveAttribute('aria-checked', 'true');
      await readable(control, 'on');
      // No screen has a switch that is on and disabled; the rule holds for the first one that does.
      await control.evaluate((element) => element.setAttribute('disabled', ''));
      await readable(control, 'on, disabled');
    });
  }
}
