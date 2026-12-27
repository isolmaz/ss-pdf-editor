// @vitest-environment happy-dom
/** Text a document cannot take comes into view where it is typed, also when its document stands behind. */

import { SessionStore } from 'pdf-model';
import { createTranslator } from 'pdf-shared';
import type { OpenTextBox } from 'pdf-ui/ui';
import type { ViewerApi } from 'pdf-ui/viewer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { keepOpenText } from '../annotations/open-text-boxes';
import { initialToastState, toastStore } from '../core/toast-store';
import { viewerChanged } from '../save/save-store';
import { refuseBesideText, withText } from './settle-text';
import { openEdit } from './text-edit-fixtures';
import { initialTextToolState, paragraphOpened, textToolStore } from './text-tool-store';

const ready = vi.hoisted(() => ({ documentReady: vi.fn<() => Promise<void>>() }));
vi.mock('../save/document-ready', () => ready);
const engine = vi.hoisted(() => ({ runsOver: vi.fn(() => true), writeTextEdit: vi.fn() }));
vi.mock('pdf-ui/text-edit', () => engine);

const t = createTranslator('en');
const goToPage = vi.fn();
let session: SessionStore;
let pages: HTMLElement;
const open = (name: string) =>
  session.openDocument({ name, bytes: new Uint8Array([1]), sha256: name, pageCount: 3 }).id;

beforeEach(() => {
  vi.clearAllMocks();
  toastStore.set(initialToastState());
  session = new SessionStore();
  pages = document.body.appendChild(document.createElement('div'));
  pages.dataset.pageScroller = '';
  pages.getBoundingClientRect = () => new DOMRect(0, 0, 900, 600);
  viewerChanged({
    goToPage,
    pageRect: (page: number) => ({ x: 0, y: page * 800, width: 600, height: 800 }),
  } as unknown as ViewerApi);
});
afterEach(() => {
  viewerChanged(null);
  pages.remove();
});

it('goes to the refused text of a document behind once the viewer shows it, if it is still in front', async () => {
  const behind = open('a.pdf');
  const front = open('b.pdf');
  keepOpenText(behind, { pageIndex: 2, refused: 'refused' } as unknown as OpenTextBox);
  const close = vi.fn();
  for (const stays of [true, false]) {
    session.setActive(front);
    const { promise, resolve } = Promise.withResolvers<void>();
    ready.documentReady.mockReturnValue(promise);
    expect(await withText({ session, t }, close, behind)).toBe(false);
    expect(session.active?.id).toBe(behind);
    // The viewer has the pages of the other document still.
    expect(goToPage).not.toHaveBeenCalled();
    if (!stays) session.setActive(front);
    resolve();
    await promise;
    await Promise.resolve();
    expect(goToPage.mock.calls).toEqual(stays ? [[2]] : []);
    goToPage.mockClear();
  }
  expect(close).not.toHaveBeenCalled();
  keepOpenText(behind, null);
});

it('refuses a result beside an open paragraph, and applies that from the message', async () => {
  const tab = session.openDocument({ name: 'a.pdf', bytes: new Uint8Array([1]), sha256: 'a', pageCount: 1 });
  textToolStore.set(initialTextToolState());
  paragraphOpened(openEdit(tab));
  expect(refuseBesideText({ session, t }, tab.id)).toBe(false);
  paragraphOpened(openEdit(tab, 'New words'));
  expect(refuseBesideText({ session, t }, tab.id)).toBe(true);
  const { toast } = toastStore.get();
  expect(toast?.text).toBe(t('text.unfinished'));
  if (toast?.kind === 'problem') toast.actions[0]?.run();
  // Applying it goes on as it does from the panel: this text does not fit.
  await vi.waitFor(() => expect(toastStore.get().toast?.text).toBe(t('op.note.textEdit.overflow')));
  textToolStore.set(initialTextToolState());
});
