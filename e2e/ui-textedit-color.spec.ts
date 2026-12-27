/**
 * Edit Text's colour well: the colour chosen there is the colour the rewritten line is drawn in.
 */

import { expect, test } from './test';
import { labelledPdf, readProducedPageTexts } from './tool-fixture';
import { pageContentOf } from './ui-text-runs-helpers';
import { downloaded, field, openForText, paragraph, settings } from './ui-textedit-helpers';

test.use({ viewport: { width: 1440, height: 900 }, locale: 'en-US' });
test.describe.configure({ timeout: 120_000 });

test('a colour picked in the paragraph settings colours the rewritten line in the file', async ({ page }) => {
  await openForText(page, labelledPdf('Plain', 1));
  await paragraph(page, 'Plain 1').click();
  await field(page).fill('Coloured line');
  const color = settings(page).getByLabel('Color', { exact: true }).and(page.locator('input'));
  await color.fill('#cc0000');
  await expect(field(page)).toHaveCSS('color', 'rgb(204, 0, 0)');
  await settings(page).getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(paragraph(page, 'Coloured line')).toBeVisible({ timeout: 60_000 });

  const bytes = await downloaded(page);
  expect((await readProducedPageTexts(bytes))[0]?.replace(/\s+/g, ' ')).toContain('Coloured line');
  // 0xcc / 0xff = 0.8: the fill colour set before the rewritten text is drawn.
  expect(await pageContentOf(bytes)).toMatch(/0\.8 0 0 rg/);
});
