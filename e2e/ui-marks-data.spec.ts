/**
 * The review as a file of its own: XFDF and FDF leave from the comments and come back
 * into a fresh copy of the document, with their replies and review states, at the page place
 * they were written; an unreadable file is refused in words.
 */

import type { Page } from 'playwright/test';
import { notice } from './app-helpers';
import { expect, test } from './test';
import { chooseTool, clickPage, openComments, openPdf, rightPanel } from './ui-helpers';
import { expectNear } from './ui-layers-helpers';
import { download, exported } from './ui-marks-helpers';

test.use({ viewport: { width: 1440, height: 1000 } });
test.describe.configure({ timeout: 180_000 });

const rows = (page: Page) => page.locator('ul[aria-label="Comments"] > li');

/** A note at a page point, with its comment text. */
async function addNote(page: Page, comment: string, x: number, y: number) {
  await chooseTool(page, 'Annotate', 'Add note');
  await expect(rightPanel(page, 'Note')).toBeVisible();
  await clickPage(page, x, y);
  // The placed note opens the comments with the field for its words.
  const body = rightPanel(page, 'Comments').getByLabel('Comment text');
  await expect(body).toBeFocused();
  await body.fill(comment);
  await body.blur();
  const done = rows(page).filter({ hasText: comment });
  await expect(done).toBeVisible();
  return done;
}

test('XFDF carries the file’s own comments and the session’s note with its reply and status, and a fresh copy gets them back', async ({
  page,
}) => {
  await openPdf(page, 'review.pdf');
  const row = await addNote(page, 'Check the total', 250, 300);
  await row.getByRole('button', { name: 'Reply', exact: true }).click();
  await page.getByLabel('Your reply').fill('Total confirmed');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(row.getByRole('list', { name: '1 replies' })).toContainText('Total confirmed');
  await row.getByLabel('Review status').selectOption('Rejected');
  await expect(row.getByLabel('Review status')).toHaveValue('Rejected');

  const xfdf = await download(
    page,
    page.getByRole('button', { name: 'Export comments as XFDF' }),
    'review.xfdf',
  );
  expect(xfdf.name).toBe('review-comments.xfdf');
  expect(xfdf.text.trimStart().startsWith('<?xml')).toBe(true);
  expect(xfdf.text).toContain('Check the total');
  expect(xfdf.text).toContain('Total confirmed');
  expect(xfdf.text).toContain('Saved highlight over line one');
  await expect(
    notice(page, /comments exported as XFDF with their replies: review-comments\.xfdf/),
  ).toBeVisible();

  // A fresh copy has none of the session's note until the XFDF is imported.
  await openPdf(page, 'copy.pdf', undefined, { navigate: false });
  await openComments(page);
  await expect(page.getByText('Check the total')).toHaveCount(0);
  await page.locator('input[type="file"][accept*=".xfdf"]').setInputFiles(xfdf.path);
  await expect(notice(page, /comments imported\./)).toBeVisible({ timeout: 30_000 });
  await expect(notice(page, /replies and review states were attached to their comments\./)).toBeVisible();
  const imported = rows(page).filter({ hasText: 'Check the total' });
  await expect(imported.first()).toContainText('unsaved');
  await expect(imported.first().getByRole('list', { name: '1 replies' })).toContainText('Total confirmed');
  await expect(imported.first().getByLabel('Review status')).toHaveValue('Rejected');
});

test('a reply and a status on the file’s own comment come back onto that comment, not onto a second one', async ({
  page,
}) => {
  const comment = 'Saved highlight over line one';
  await openPdf(page, 'review.pdf');
  await openComments(page);
  const row = rows(page).filter({ hasText: comment });
  await row.getByRole('button', { name: 'Reply', exact: true }).click();
  await page.getByLabel('Your reply').fill('Seen');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(row.getByRole('list', { name: '1 replies' })).toContainText('Seen', { timeout: 30_000 });
  await row.getByLabel('Review status').selectOption('Accepted');
  await expect(row.getByLabel('Review status')).toHaveValue('Accepted', { timeout: 30_000 });
  const xfdf = await download(
    page,
    page.getByRole('button', { name: 'Export comments as XFDF' }),
    'answered.xfdf',
  );

  await openPdf(page, 'copy.pdf', undefined, { navigate: false });
  await openComments(page);
  await expect(row).toHaveCount(1);
  await expect(row.getByLabel('Review status')).not.toHaveValue('Accepted');
  const before = await rows(page).count();
  await page.locator('input[type="file"][accept*=".xfdf"]').setInputFiles(xfdf.path);
  await expect(notice(page, /2 replies and review states were attached to their comments\./)).toBeVisible({
    timeout: 30_000,
  });
  await expect(row).toHaveCount(1);
  await expect(row.getByRole('list', { name: '1 replies' })).toContainText('Seen');
  await expect(row.getByLabel('Review status')).toHaveValue('Accepted');
  await expect(rows(page)).toHaveCount(before);

  const saved = await exported(page, 'copy-out.pdf', 'Highlight');
  expect(saved.filter((annotation) => annotation.contents === comment)).toHaveLength(1);
});

test('one Undo takes back an import that answered a comment and added another', async ({ page }) => {
  const comment = 'Saved highlight over line one';
  await openPdf(page, 'review.pdf');
  await openComments(page);
  const row = rows(page).filter({ hasText: comment });
  await row.getByRole('button', { name: 'Reply', exact: true }).click();
  await page.getByLabel('Your reply').fill('Seen');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(row.getByRole('list', { name: '1 replies' })).toContainText('Seen', { timeout: 30_000 });
  await addNote(page, 'Added by the reviewer', 250, 300);
  const xfdf = await download(
    page,
    page.getByRole('button', { name: 'Export comments as XFDF' }),
    'both.xfdf',
  );

  await openPdf(page, 'copy.pdf', undefined, { navigate: false });
  await openComments(page);
  await expect(row).toHaveCount(1);
  const undo = page.getByRole('button', { name: /^Undo/ }).first();
  await expect(undo).toBeDisabled();
  await page.locator('input[type="file"][accept*=".xfdf"]').setInputFiles(xfdf.path);
  const added = rows(page).filter({ hasText: 'Added by the reviewer' });
  await expect(added).toHaveCount(1, { timeout: 30_000 });
  await expect(row.getByRole('list', { name: '1 replies' })).toContainText('Seen');

  await notice(page, /1 comments imported\./)
    .getByRole('button', { name: 'Undo', exact: true })
    .click();
  await expect(added).toHaveCount(0);
  await expect(row).toHaveCount(1);
  await expect(row.getByRole('list', { name: '1 replies' })).toHaveCount(0);
  await expect(undo).toBeDisabled();
});

test('FDF imported into a fresh copy puts the note back at its page place, and the saved file holds it there', async ({
  page,
}) => {
  await openPdf(page, 'review.pdf');
  await addNote(page, 'Moves with the file', 200, 250);
  const fdf = await download(
    page,
    page.getByRole('button', { name: 'Export comments as FDF' }),
    'review.fdf',
  );
  expect(fdf.text).toContain('%FDF');

  await openPdf(page, 'copy.pdf', undefined, { navigate: false });
  await openComments(page);
  await page.locator('input[type="file"][accept*=".xfdf"]').setInputFiles(fdf.path);
  await expect(notice(page, '1 comments imported.')).toBeVisible({ timeout: 30_000 });
  await expect(rows(page).filter({ hasText: 'Moves with the file' })).toContainText('unsaved');

  const notes = (await exported(page, 'copy-out.pdf', 'Text')).filter(
    (annotation) => annotation.contents === 'Moves with the file',
  );
  expect(notes).toHaveLength(1);
  // The note icon is centred where the user clicked: the file's own page space, y up.
  const rect = notes[0]?.rect ?? [];
  expectNear(((rect[0] ?? 0) + (rect[2] ?? 0)) / 2, 200, 3);
  expectNear(((rect[1] ?? 0) + (rect[3] ?? 0)) / 2, 250, 3);
});

test('a file that is neither JSON, FDF nor XFDF is refused with its reason and adds no comment', async ({
  page,
}) => {
  await openPdf(page, 'review.pdf');
  await openComments(page);
  await expect(rows(page)).toHaveCount(5);
  const before = 5;
  const input = page.locator('input[type="file"][accept*=".xfdf"]');
  await input.setInputFiles({
    name: 'notes.json',
    mimeType: 'application/json',
    buffer: Buffer.from('this is not a review'),
  });
  const refusal = notice(
    page,
    'This data file could not be read. It is damaged or of another kind. Pick a data file exported from this app or another PDF reader.',
  );
  await expect(refusal).toBeVisible({ timeout: 30_000 });
  expect(await rows(page).count()).toBe(before);

  // The first refusal's line is still on screen and carries the very same words, so it would
  // satisfy the second check by itself: it is closed first, and the second refusal has to bring
  // the line back.
  await refusal.getByRole('button', { name: 'Close' }).click();
  await expect(refusal).toHaveCount(0);

  // An XML file that is not an XFDF is refused the same way.
  await input.setInputFiles({
    name: 'notes.xfdf',
    mimeType: 'application/vnd.adobe.xfdf',
    buffer: Buffer.from('<?xml version="1.0"?><html><body>no comments</body></html>'),
  });
  await expect(refusal).toBeVisible({ timeout: 30_000 });
  expect(await rows(page).count()).toBe(before);
});
