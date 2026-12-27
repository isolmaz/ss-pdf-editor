// @vitest-environment happy-dom
/**
 * Leaving a paragraph: applied, it is one step of the document's history; dropped, it can be brought
 * back; and text that did not reach the document stays in its field. The engine calls are stand-ins.
 */

import type { PdfDocumentHandle } from 'pdf-core/engines/pdfjs-handle';
import { SessionStore, type SessionTab } from 'pdf-model';
import { createTranslator, ToolError } from 'pdf-shared';
import type { ViewerApi } from 'pdf-ui/viewer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Operations from '../../operations';
import { applyProducedBytes, materializeBase } from '../../operations';
import { coreStore, initialCoreState, isBusy, selectTool, setBusy } from '../core/core-store';
import { adoptHandle, dropHandle, handleFor } from '../core/handles';
import { initialToastState, toastStore } from '../core/toast-store';
import { openStore } from '../open/open-store';
import { viewerChanged } from '../save/save-store';
import { afterText } from './settle-text';
import { applyTextEdit, discardTextEdit, restoreTextEdit } from './text-edit-actions';
import { openEdit, paragraph } from './text-edit-fixtures';
import {
  holdsTypedText,
  initialTextToolState,
  paragraphClosed,
  paragraphOpened,
  textToolStore,
} from './text-tool-store';

vi.mock('../../operations', async (importOriginal) => ({
  ...(await importOriginal<typeof Operations>()),
  applyProducedBytes: vi.fn(),
  materializeBase: vi.fn(),
}));
const ready = vi.hoisted(() => ({ documentReady: vi.fn(async () => {}) }));
vi.mock('../save/document-ready', () => ready);
const engine = vi.hoisted(() => ({ runsOver: vi.fn(), writeTextEdit: vi.fn(), findParagraph: vi.fn() }));
vi.mock('pdf-ui/text-edit', () => engine);

const t = createTranslator('en');
const base = new Uint8Array([1]);
const produced = new Uint8Array([2]);
const mounted = { destroy: vi.fn() } as unknown as PdfDocumentHandle;
let session: SessionStore;
let tab: SessionTab;

const open = (name: string) =>
  session.openDocument({ name, bytes: new Uint8Array([1]), sha256: name, pageCount: 1 });
const host = () => ({ session, t });
const edit = () => textToolStore.get().edit;
const toast = () => toastStore.get().toast;
function press(label: string) {
  const shown = toast();
  const action = shown?.kind === 'change' ? undefined : shown?.actions.find((item) => item.label === label);
  if (action === undefined) throw new Error(`no "${label}" on the message`);
  action.run();
}

beforeEach(() => {
  vi.clearAllMocks();
  ready.documentReady.mockResolvedValue(undefined);
  coreStore.set({ ...initialCoreState(), canvasTool: 'text' });
  toastStore.set(initialToastState());
  textToolStore.set(initialTextToolState());
  session = new SessionStore();
  tab = open('a.pdf');
  adoptHandle(tab.id, { destroy: vi.fn() } as unknown as PdfDocumentHandle);
  engine.runsOver.mockReturnValue(false);
  engine.writeTextEdit.mockResolvedValue({
    bytes: produced,
    lines: 2,
    report: {
      engine: 'mupdf',
      steps: ['save'],
      pageCount: 1,
      notes: [{ kind: 'lost', key: 'op.note.textEdit.erased' }],
    },
  });
  vi.mocked(materializeBase).mockResolvedValue(base);
  vi.mocked(applyProducedBytes).mockResolvedValue(mounted);
});
afterEach(() => dropHandle(tab.id));

describe('applying the paragraph', () => {
  it('writes the draft into the document as one step, and keeps the tool', async () => {
    const typed = openEdit(tab, 'New words');
    paragraphOpened(typed);
    const applied = applyTextEdit(host());
    expect(textToolStore.get().applying).toBe(true);
    expect(isBusy()).toBe(true);
    expect(await applied).toBe(true);
    expect(engine.writeTextEdit).toHaveBeenCalledExactlyOnceWith(
      base,
      typed.target,
      typed.draft,
      expect.anything(),
    );
    expect(vi.mocked(applyProducedBytes).mock.calls.map(([, bytes, , label]) => [bytes, label])).toEqual([
      [produced, { key: 'textedit.title' }],
    ]);
    expect(handleFor(tab.id)).toBe(mounted);
    expect(edit()).toBeNull();
    expect(textToolStore.get().applying).toBe(false);
    expect(isBusy()).toBe(false);
    expect(coreStore.get().canvasTool).toBe('text');
    expect(toast()).toMatchObject({ kind: 'change', text: t('textedit.done', { count: 2 }) });
  });

  it('writes nothing for a paragraph that is as it was', async () => {
    paragraphOpened(openEdit(tab));
    expect(await applyTextEdit(host())).toBe(true);
    expect(edit()).toBeNull();
    expect(materializeBase).not.toHaveBeenCalled();
    expect(toast()).toBeNull();
  });

  it('says that a paragraph was deleted when no line is left of it', async () => {
    engine.writeTextEdit.mockResolvedValue({ bytes: produced, lines: 0, report: { steps: [], notes: [] } });
    paragraphOpened(openEdit(tab, ''));
    await applyTextEdit(host());
    expect(toast()?.text).toBe(t('text.deleted'));
  });

  it('keeps the typed text when the engine refuses it, and says what to do', async () => {
    engine.writeTextEdit.mockRejectedValue(new ToolError('text-overflow', { engine: 'pdf-text-engine' }));
    const typed = openEdit(tab, 'Too many words');
    paragraphOpened(typed);
    expect(await applyTextEdit(host())).toBe(false);
    expect(edit()).toBe(typed);
    expect(isBusy()).toBe(false);
    expect(toast()?.kind).toBe('problem');
    expect(toast()?.text).toContain(t('error.text-overflow.hint'));
  });

  it('brings the text tool back when the text of the tool that was left cannot be written', async () => {
    engine.writeTextEdit.mockRejectedValue(new ToolError('text-overflow', { engine: 'pdf-text-engine' }));
    paragraphOpened(openEdit(tab, 'Too many words'));
    selectTool('highlight');
    await applyTextEdit(host());
    expect(coreStore.get().canvasTool).toBe('text');
    expect(edit()?.draft.text).toBe('Too many words');
  });

  it('asks before it writes over what stands below, and writes once the user says so', async () => {
    engine.runsOver.mockReturnValue(true);
    paragraphOpened(openEdit(tab, 'Many words'));
    expect(await applyTextEdit(host())).toBe(false);
    expect(engine.writeTextEdit).not.toHaveBeenCalled();
    expect(edit()?.draft.text).toBe('Many words');
    expect(toast()).toMatchObject({ kind: 'problem', text: t('op.note.textEdit.overflow') });
    press(t('op.apply'));
    await vi.waitFor(() => expect(toast()).toMatchObject({ kind: 'change' }));
    expect(engine.writeTextEdit).toHaveBeenCalledOnce();
  });

  it('waits its turn behind another operation without losing the text', async () => {
    setBusy(true);
    paragraphOpened(openEdit(tab, 'New words'));
    expect(await applyTextEdit(host())).toBe(false);
    expect(edit()?.draft.text).toBe('New words');
    expect(toast()?.text).toBe(t('op.busy'));
    expect(isBusy()).toBe(true);
  });

  it('writes into the paragraph where it is in the bytes the document has by now', async () => {
    const moved = { ...paragraph, pageIndex: 0, model: { ...paragraph.model } };
    engine.findParagraph.mockResolvedValue(moved);
    paragraphOpened({ ...openEdit(tab, 'New words'), version: 'another version' });
    expect(await applyTextEdit(host())).toBe(true);
    expect(engine.writeTextEdit.mock.calls[0]?.[1]).toBe(moved);
  });

  it('keeps text whose paragraph is gone, says so once, and lets it go when it is copied', async () => {
    const copied = vi.fn(async (_text: string) => {});
    vi.stubGlobal('navigator', { clipboard: { writeText: copied } });
    engine.findParagraph.mockResolvedValue(null);
    paragraphOpened({ ...openEdit(tab, 'New words'), version: 'another version' });
    expect(await applyTextEdit(host())).toBe(false);
    expect(engine.writeTextEdit).not.toHaveBeenCalled();
    expect(textToolStore.get().waiting[tab.id]?.draft.text).toBe('New words');
    expect(holdsTypedText(tab.id)).toBe(true);
    expect(toast()).toMatchObject({ kind: 'problem', text: t('text.missing', { name: 'a.pdf' }) });

    copied.mockRejectedValueOnce(new Error('denied'));
    press(t('text.copy'));
    await vi.waitFor(() => expect(toast()?.text).toBe(t('text.copyFailed')));
    expect(holdsTypedText(tab.id)).toBe(true);
    press(t('text.copy'));
    await vi.waitFor(() => expect(toast()?.text).toBe(t('text.copied')));
    expect(copied).toHaveBeenLastCalledWith('New words');
    expect(holdsTypedText(tab.id)).toBe(false);
    vi.unstubAllGlobals();
  });

  it('makes the write again when a form value came in while it ran', async () => {
    vi.mocked(applyProducedBytes).mockImplementationOnce(async () => {
      session.setOverlays(tab.id, { engineValues: 'Ada' } as never, 'ann.engineEdit');
      throw new ToolError('document-changed', { engine: 'model' });
    });
    paragraphOpened(openEdit(tab, 'New words'));
    expect(await applyTextEdit(host())).toBe(true);
    const versions = vi.mocked(applyProducedBytes).mock.calls.map(([context]) => context.tab.working.id);
    expect(versions).toEqual([tab.working.id, session.active?.working.id]);
    expect(edit()).toBeNull();
  });
});

describe('what the user does while a paragraph is open', () => {
  it('happens once the text is in the document and the document can be used', async () => {
    let settle = () => {};
    ready.documentReady.mockReturnValue(
      new Promise((resolve) => {
        settle = resolve;
      }),
    );
    const action = vi.fn();
    paragraphOpened(openEdit(tab, 'New words'));
    afterText(host(), action);
    await vi.waitFor(() => expect(ready.documentReady).toHaveBeenCalledExactlyOnceWith(session));
    expect(applyProducedBytes).toHaveBeenCalledOnce();
    expect(edit()).toBeNull();
    expect(action).not.toHaveBeenCalled();
    settle();
    await vi.waitFor(() => expect(action).toHaveBeenCalledOnce());
  });

  it('waits for a text that is on its way already', async () => {
    const action = vi.fn();
    paragraphOpened(openEdit(tab, 'New words'));
    void applyTextEdit(host());
    afterText(host(), action);
    await vi.waitFor(() => expect(action).toHaveBeenCalledOnce());
    expect(applyProducedBytes).toHaveBeenCalledOnce();
  });

  it('does not happen in another document that came to the front meanwhile, and says so', async () => {
    const other = open('b.pdf');
    session.setActive(tab.id);
    vi.mocked(applyProducedBytes).mockImplementationOnce(async () => {
      session.setActive(other.id);
      return mounted;
    });
    const action = vi.fn();
    paragraphOpened(openEdit(tab, 'New words'));
    afterText(host(), action);
    await vi.waitFor(() => expect(toast()?.text).toBe(t('op.cancelledBySwitch')));
    expect(action).not.toHaveBeenCalled();

    // Closing names its document, which need not be the one in front.
    session.setActive(tab.id);
    vi.mocked(applyProducedBytes).mockImplementationOnce(async () => {
      session.setActive(other.id);
      return mounted;
    });
    paragraphOpened(openEdit(tab, 'New words'));
    afterText(host(), action, tab.id);
    await vi.waitFor(() => expect(action).toHaveBeenCalledOnce());
  });

  it('does not happen when the text cannot be written, and happens at once with none open', async () => {
    const action = vi.fn();
    engine.writeTextEdit.mockRejectedValue(new ToolError('text-overflow', { engine: 'pdf-text-engine' }));
    paragraphOpened(openEdit(tab, 'New words'));
    afterText(host(), action);
    await vi.waitFor(() => expect(toast()?.kind).toBe('problem'));
    expect(action).not.toHaveBeenCalled();
    paragraphClosed();
    afterText(host(), action);
    expect(action).toHaveBeenCalledOnce();
  });
});

describe('dropping the paragraph', () => {
  it('leaves the document alone and gives the typed text back on "Restore"', () => {
    const typed = openEdit(tab, 'New words');
    paragraphOpened(typed);
    expect(discardTextEdit(host())).toBe(true);
    expect(edit()).toBeNull();
    expect(toast()?.text).toBe(t('text.discarded'));
    expect(materializeBase).not.toHaveBeenCalled();
    selectTool('select');
    press(t('text.restore'));
    expect(edit()).toEqual({ ...typed, caret: 'New words'.length });
    expect(coreStore.get().canvasTool).toBe('text');
  });

  it('goes back to the page of the text in its own document, with no page of the other selected', async () => {
    const typed = openEdit(tab, 'New words');
    const target = { ...typed.target, pageIndex: 3 };
    const goToPage = vi.fn();
    // Ten pages of 800 px in a window of 600: page 4 is far below what is on screen.
    const pages = document.body.appendChild(document.createElement('div'));
    pages.dataset.pageScroller = '';
    pages.getBoundingClientRect = () => new DOMRect(0, 100, 900, 600);
    viewerChanged({
      goToPage,
      pageRect: (page: number) => ({ x: 0, y: 100 + page * 800, width: 600, height: 800 }),
      containerRect: () => ({ x: 0, y: 100, width: 900, height: 8000 }),
    } as unknown as ViewerApi);
    paragraphOpened({ ...typed, target });
    discardTextEdit(host());
    session.openDocument({ name: 'b.pdf', bytes: new Uint8Array([9]), sha256: 'b', pageCount: 2 });
    openStore.set({ selectedPages: [1] });
    press(t('text.restore'));
    await vi.waitFor(() => expect(goToPage).toHaveBeenCalledExactlyOnceWith(3));
    expect(session.active?.id).toBe(tab.id);
    expect(edit()?.draft.text).toBe('New words');
    expect(openStore.get().selectedPages).toEqual([]);
    viewerChanged(null);
    pages.remove();
  });

  it('says nothing about a paragraph that is as it was, and does nothing with none open', () => {
    paragraphOpened(openEdit(tab));
    expect(discardTextEdit(host())).toBe(true);
    expect(toast()).toBeNull();
    expect(discardTextEdit(host())).toBe(false);
  });

  it('gives the text back over another paragraph, whose own text can then be brought back', () => {
    paragraphOpened(openEdit(tab, 'New words'));
    discardTextEdit(host());
    paragraphOpened(openEdit(tab, 'Other words'));
    press(t('text.restore'));
    expect(edit()?.draft.text).toBe('New words');
    press(t('text.restore'));
    expect(edit()?.draft.text).toBe('Other words');
  });

  it('keeps the text for the document after the message is gone, until the next edit of it', async () => {
    const typed = openEdit(tab, 'New words');
    paragraphOpened(typed);
    discardTextEdit(host());
    toastStore.set(initialToastState());
    expect(textToolStore.get().discarded[tab.id]).toBe(typed);
    restoreTextEdit(host(), typed);
    expect(edit()?.draft.text).toBe('New words');
    expect(textToolStore.get().discarded).toEqual({});

    discardTextEdit(host());
    paragraphOpened(openEdit(tab, 'Other words'));
    await applyTextEdit(host());
    expect(textToolStore.get().discarded).toEqual({});
  });

  it('goes back to the document of the text, unless that has changed', () => {
    paragraphOpened(openEdit(tab, 'New words'));
    const other = open('b.pdf');
    discardTextEdit(host());
    press(t('text.restore'));
    expect(session.active?.id).toBe(tab.id);
    expect(edit()?.draft.text).toBe('New words');

    session.setActive(other.id);
    discardTextEdit(host());
    session.closeTab(tab.id);
    press(t('text.restore'));
    expect(edit()).toBeNull();
    expect(toast()?.text).toBe(t('op.runDropped'));
  });
});
