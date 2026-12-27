// @vitest-environment happy-dom
/** "Save changes to …?": what it says besides the question itself. */

import { cleanup, render, screen } from '@testing-library/react';
import { createTranslator } from 'pdf-shared';
import { afterEach, expect, it, vi } from 'vitest';
import { CloseDocumentDialog } from './CloseDocumentDialog';

afterEach(cleanup);

const t = createTranslator('en');

it('repeats the problem that is behind it, and has no message without one', () => {
  const dialog = (notice: string | null) => (
    <CloseDocumentDialog
      t={t}
      name="a.pdf"
      canSave
      busy={false}
      notice={notice}
      onCancel={vi.fn()}
      onSave={vi.fn()}
      onExport={vi.fn()}
      onDiscard={vi.fn()}
    />
  );
  const { rerender } = render(dialog(null));
  expect(screen.getByRole('dialog', { name: t('close.title', { name: 'a.pdf' }) })).toBeTruthy();
  expect(screen.queryByRole('status')).toBeNull();
  rerender(dialog('The disk is full.'));
  expect(screen.getByRole('status').textContent).toBe('The disk is full.');
});
