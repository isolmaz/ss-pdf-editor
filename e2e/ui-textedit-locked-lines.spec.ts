/**
 * Edit Text on a page with a line the editor cannot rewrite: it is outlined and labelled with the
 * reason, and a click on it shows the reason and no caret, while a click on a plain line opens it.
 */

import { expect, test } from './test';
import { runsPdf } from './ui-text-runs-helpers';
import { field, openForText, paragraph, settings } from './ui-textedit-helpers';

test.use({ viewport: { width: 1440, height: 900 }, locale: 'en-US' });
test.describe.configure({ timeout: 120_000 });

const PDF = runsPdf([
  { text: 'Plain words', x: 72, y: 700 },
  { text: 'Tilted words', x: 100, y: 450, matrix: [0.866, 0.5, -0.5, 0.866] },
]);

test('a tilted line says why it cannot be edited and opens no text; a plain line opens its text', async ({
  page,
}) => {
  await openForText(page, PDF);
  const tilted = paragraph(page, 'Tilted words');
  const plain = paragraph(page, 'Plain words');
  await expect(plain).toHaveCount(1, { timeout: 30_000 });
  await expect(tilted).toHaveCount(1);
  await expect(tilted).toHaveAttribute('data-editability', 'not-editable');
  await expect(plain).not.toHaveAttribute('data-editability', 'not-editable');
  // The reason the box carries is the one the user reads on hover.
  const reason = await tilted.getAttribute('title');
  expect(reason ?? '').not.toBe('');
  await expect(tilted).toHaveAttribute('aria-label', new RegExp(`Tilted words — ${reason}`));

  await tilted.click();
  await expect(settings(page).getByText(reason ?? '')).toBeVisible();
  await expect(field(page)).toHaveCount(0);

  await plain.click();
  await expect(field(page)).toBeFocused();
  await expect(settings(page).getByText(reason ?? '')).toHaveCount(0);
});
