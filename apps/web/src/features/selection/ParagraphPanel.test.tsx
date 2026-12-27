// @vitest-environment happy-dom
/** The panel of the open paragraph: why one cannot be edited, and what its buttons do to the text. */

import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SessionStore, type SessionTab } from 'pdf-model';
import { createTranslator } from 'pdf-shared';
import type * as TextEditUi from 'pdf-ui/text-edit';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { compactViewportChanged, coreStore, initialCoreState } from '../core/core-store';
import { initialShellState, shellStore } from '../shell/shell-store';
import { ParagraphPanel } from './ParagraphPanel';
import { applyTextEdit } from './text-edit-actions';
import { openEdit } from './text-edit-fixtures';
import {
  editDiscarded,
  initialTextToolState,
  paragraphOpened,
  paragraphRefused,
  textToolStore,
} from './text-tool-store';

vi.mock('./text-edit-actions', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  applyTextEdit: vi.fn(async () => true),
}));
vi.mock('pdf-ui/text-edit', () => ({
  ParagraphSettings: (props: Parameters<typeof TextEditUi.ParagraphSettings>[0]) => (
    <>
      <output>{props.draft.text}</output>
      {(['onApply', 'onDelete', 'onCancel', 'onRestore'] as const).map((name) => (
        <button key={name} type="button" disabled={props[name] === undefined} onClick={() => props[name]?.()}>
          {name}
        </button>
      ))}
    </>
  ),
}));

const t = createTranslator('en');
let session: SessionStore;
let tab: SessionTab;
const show = () => render(<ParagraphPanel session={session} t={t} />);
const press = async (name: string) => userEvent.click(await screen.findByRole('button', { name }));

beforeEach(() => {
  vi.clearAllMocks();
  coreStore.set(initialCoreState());
  shellStore.set({ ...initialShellState(), rightPanel: { command: 'text' } } as never);
  textToolStore.set(initialTextToolState());
  session = new SessionStore();
  tab = session.openDocument({ name: 'a.pdf', bytes: new Uint8Array([1]), sha256: 'a', pageCount: 1 });
});
afterEach(cleanup);

it('says why a paragraph cannot be edited, and nothing before one is pointed at', () => {
  show();
  expect(screen.queryByRole('status')).toBeNull();
  act(() => paragraphRefused('textedit.reason.rotated'));
  act(() => compactViewportChanged(true));
  expect(screen.getByRole('status').textContent).toBe(t('textedit.reason.rotated'));
});

it('applies the text, and on a small screen takes the panel off the page first', async () => {
  paragraphOpened(openEdit(tab, 'New words'));
  show();
  await press('onApply');
  expect(applyTextEdit).toHaveBeenCalledOnce();
  expect(shellStore.get().rightPanel.command).toBe('text');
  act(() => compactViewportChanged(true));
  await press('onApply');
  expect(applyTextEdit).toHaveBeenCalledTimes(2);
  expect(shellStore.get().rightPanel.command).toBeNull();
});

it('deletes the paragraph by applying it empty', async () => {
  paragraphOpened(openEdit(tab, 'New words'));
  show();
  await press('onDelete');
  expect(textToolStore.get().edit?.draft.text).toBe('');
  expect(applyTextEdit).toHaveBeenCalledOnce();
});

it('drops the text, and offers the one dropped before', async () => {
  paragraphOpened(openEdit(tab, 'New words'));
  show();
  expect(((await screen.findByRole('button', { name: 'onRestore' })) as HTMLButtonElement).disabled).toBe(
    true,
  );
  act(() => editDiscarded(openEdit(tab, 'Dropped words')));
  await press('onRestore');
  expect(screen.getByRole('status').textContent).toBe('Dropped words');
  await press('onCancel');
  expect(textToolStore.get().edit).toBeNull();
});
