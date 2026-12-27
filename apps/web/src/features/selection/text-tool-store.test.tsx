// @vitest-environment happy-dom
/** The text tool's state: the open paragraph, why one cannot be opened, and the bytes they are read from. */

import { SessionStore } from 'pdf-model';
import { beforeEach, describe, expect, it } from 'vitest';
import { openEdit, paragraph } from './text-edit-fixtures';
import {
  draftChanged,
  initialTextToolState,
  isChanged,
  paragraphClosed,
  paragraphMoved,
  paragraphOpened,
  paragraphRefused,
  type TextEdit,
  textToolBytesFrozen,
  textToolStore,
} from './text-tool-store';

const tab = new SessionStore().openDocument({
  name: 'a.pdf',
  bytes: new Uint8Array([1]),
  sha256: 'h',
  pageCount: 1,
});
const state = () => textToolStore.get();

beforeEach(() => textToolStore.set(initialTextToolState()));

describe('the text tool state', () => {
  it('moves the paragraph that is open, and no other one', () => {
    const was = openEdit(tab, 'New words');
    const now = { ...was, version: 'next', target: { ...paragraph } };
    paragraphOpened(was);
    paragraphMoved(was, now);
    expect(state().edit).toEqual(now);
    paragraphMoved(was, { ...now, version: 'later' });
    expect(state().edit?.version).toBe('next');
  });

  it('opens a paragraph as the file has it, which is no change yet', () => {
    paragraphOpened(openEdit(tab));
    expect(state().edit?.draft).toEqual({
      text: 'Old words',
      align: 'left',
      fontSize: 12,
      leading: 14,
      font: 'auto',
      color: '#000000',
      hyphenate: false,
    });
    expect(isChanged(state().edit as TextEdit)).toBe(false);
  });

  it.each([
    { text: 'New words' },
    { align: 'right' },
    { fontSize: 12.5 },
    { leading: 15 },
    { font: 'noto-sans' },
    { color: '#cc0000' },
    { hyphenate: true },
  ] as const)('is changed by %o, and by nothing once that is taken back', (change) => {
    const edit = openEdit(tab);
    paragraphOpened(edit);
    draftChanged(change);
    expect(state().edit).toEqual({ ...edit, draft: { ...edit.draft, ...change } });
    expect(isChanged(state().edit as TextEdit)).toBe(true);
    draftChanged(edit.draft);
    expect(isChanged(state().edit as TextEdit)).toBe(false);
  });

  it('is not changed by blank space around the text', () => {
    expect(isChanged(openEdit(tab, ` ${paragraph.block.text}\n`))).toBe(false);
  });

  it('has a paragraph open or the reason it cannot be, never both, and forgets both when it is left', () => {
    paragraphOpened(openEdit(tab));
    paragraphRefused('textedit.reason.rotated');
    expect(state()).toMatchObject({ edit: null, refusal: 'textedit.reason.rotated' });
    paragraphOpened(openEdit(tab));
    expect(state().refusal).toBeNull();
    paragraphClosed();
    expect(state()).toMatchObject({ edit: null, refusal: null });
    draftChanged({ text: 'nobody asked' });
    expect(state().edit).toBeNull();
  });

  it('holds the frozen bytes until they are let go', () => {
    const bytes = new Uint8Array([1]);
    textToolBytesFrozen(bytes);
    expect(state().bytes).toBe(bytes);
    textToolBytesFrozen(null);
    expect(state().bytes).toBeNull();
  });
});
