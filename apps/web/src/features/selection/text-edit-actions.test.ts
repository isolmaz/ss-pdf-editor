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
import {
  cancelOperation,
  coreStore,
  initialCoreState,
  isBusy,
  selectTool,
  setBusy,
} from '../core/core-store';
import { adoptHandle, dropHandle, handleFor } from '../core/handles';
import { initialToastState, toastStore } from '../core/toast-store';
import { followPageSelection, openStore } from '../open/open-store';
import { viewerChanged } from '../save/save-store';
import { setTask, shellStore } from '../shell/shell-store';
import { afterText } from './settle-text';
import {
  applyLeftParagraph,
  applyTextEdit,
  discardTextEdit,
  followParagraph,
  leaveParagraph,
  openWaiting,
  restoreTextEdit,
  showPage,
} from './text-edit-actions';
import { openEdit, paragraph } from './text-edit-fixtures';
import {
  editWaits,
  holdsTypedText,
  initialTextToolState,
  paragraphClosed,
  paragraphOpened,
  type TextEdit,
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
    const { target } = edit() as TextEdit;
    // Its button is about this paragraph: with another one open, or none, it is gone.
    const elsewhere = open('b.pdf');
    paragraphOpened(openEdit(elsewhere, 'Other words'));
    expect(toast()).toBeNull();
    session.setActive(tab.id);
    paragraphOpened({ ...openEdit(tab, 'Many words'), target });
    expect(await applyTextEdit(host())).toBe(false);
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

describe('a write that does not go straight through', () => {
  it('adds what the writer warns of to its message, and not the overflow the user agreed to', async () => {
    const notes = [
      { kind: 'lost', key: 'op.note.textEdit.fontSubstituted', params: { from: 'Arial', to: 'Noto Sans' } },
      { kind: 'warning', key: 'op.note.textEdit.erased' },
      { kind: 'warning', key: 'op.note.textEdit.overflow' },
    ] as const;
    engine.writeTextEdit.mockResolvedValue({ bytes: produced, lines: 1, report: { steps: [], notes } });
    paragraphOpened(openEdit(tab, 'New words'));
    await applyTextEdit(host());
    expect(toast()?.text).toContain(t(notes[0].key, notes[0].params));
    expect(toast()?.text).toContain(t(notes[1].key));
    expect(toast()?.text).not.toContain(t(notes[2].key));
  });

  it('is stopped without a word, with the text still in its field', async () => {
    engine.writeTextEdit.mockImplementation(async () => {
      cancelOperation();
      throw new ToolError('aborted', { engine: 'mupdf' });
    });
    paragraphOpened(openEdit(tab, 'New words'));
    expect(await applyTextEdit(host())).toBe(false);
    expect(toast()).toBeNull();
    expect(edit()?.draft.text).toBe('New words');
  });

  it('runs once, however often it is asked for', async () => {
    paragraphOpened(openEdit(tab, 'New words'));
    const first = applyTextEdit(host());
    expect(await applyTextEdit(host())).toBe(false);
    expect(await first).toBe(true);
    expect(engine.writeTextEdit).toHaveBeenCalledOnce();
  });

  it('keeps the text when the document has no engine any more', async () => {
    dropHandle(tab.id);
    paragraphOpened(openEdit(tab, 'New words'));
    expect(await applyTextEdit(host())).toBe(false);
    expect(toast()?.kind).toBe('problem');
    expect(edit()?.draft.text).toBe('New words');
  });

  it('closes a paragraph that is gone when nothing was typed in it', async () => {
    engine.findParagraph.mockResolvedValue(null);
    paragraphOpened({ ...openEdit(tab), version: 'another version' });
    await followParagraph(host(), edit() as TextEdit);
    expect(textToolStore.get()).toMatchObject({ edit: null, waiting: {} });
    expect(toast()).toBeNull();
  });

  it('is not made when the tool comes back before the document is free', async () => {
    setBusy(true);
    paragraphOpened(openEdit(tab, 'New words'));
    selectTool('select');
    const left = applyLeftParagraph(host());
    selectTool('text');
    setBusy(false);
    await left;
    expect(engine.writeTextEdit).not.toHaveBeenCalled();
    expect(edit()?.draft.text).toBe('New words');
  });
});

describe('looking for the paragraph in new bytes', () => {
  const rewrite = (pageCount: number, byte: number) =>
    session.applyOperation({
      tabId: tab.id,
      bytes: new Uint8Array([byte]),
      pageCount,
      labelKey: 'panel.layers',
      engine: 'mupdf',
      steps: [],
      overlays: null,
    });
  const typed = (pageIndex = 0) => {
    paragraphOpened({ ...openEdit(tab, 'New words'), target: { ...paragraph, pageIndex } });
    return edit() as TextEdit;
  };

  it('finds none when its page is gone', async () => {
    const open = typed(1);
    rewrite(1, 7);
    await followParagraph(host(), open);
    expect(engine.findParagraph).not.toHaveBeenCalled();
    expect(toast()?.text).toBe(t('text.missing', { name: 'a.pdf' }));
  });

  it('looks again when the bytes change meanwhile', async () => {
    const open = typed();
    rewrite(1, 7);
    const last = { ...paragraph };
    engine.findParagraph.mockImplementationOnce(async () => {
      rewrite(1, 8);
      return paragraph;
    });
    engine.findParagraph.mockResolvedValueOnce(last);
    await followParagraph(host(), open);
    expect(engine.findParagraph.mock.calls.map(([bytes]) => bytes)).toEqual([
      new Uint8Array([7]),
      new Uint8Array([8]),
    ]);
    expect(edit()?.target).toBe(last);
  });

  it('says nothing of a document that is closed meanwhile', async () => {
    const open = typed();
    rewrite(1, 7);
    engine.findParagraph.mockImplementationOnce(async () => {
      session.closeTab(tab.id);
      return paragraph;
    });
    await followParagraph(host(), open);
    expect(toast()).toBeNull();
  });

  it('leaves another paragraph alone that is open by now', async () => {
    const open = typed();
    rewrite(1, 7);
    const other = { ...openEdit(tab, 'Other words'), target: { ...paragraph } };
    engine.findParagraph.mockImplementationOnce(async () => {
      paragraphOpened(other);
      return { ...paragraph };
    });
    await followParagraph(host(), open);
    expect(edit()).toBe(other);
  });

  it('says that the document could not be read, and keeps the text open', async () => {
    const open = typed();
    rewrite(1, 7);
    engine.findParagraph.mockRejectedValueOnce(new ToolError('internal', { engine: 'mupdf' }));
    await followParagraph(host(), open);
    expect(toast()?.kind).toBe('problem');
    expect(edit()).toBe(open);
  });

  it('opens waiting text where its paragraph is now, unless the reader went on', async () => {
    const other = open('b.pdf');
    const waiting = () => {
      session.setActive(tab.id);
      const text = { ...openEdit(tab, 'New words'), version: 'another version' };
      editWaits(text);
      return text;
    };
    const moved = { ...paragraph };
    engine.findParagraph.mockResolvedValueOnce(moved);
    waiting();
    await openWaiting(host());
    expect(edit()?.target).toBe(moved);
    paragraphClosed();

    const text = waiting();
    engine.findParagraph.mockImplementationOnce(async () => {
      session.setActive(other.id);
      return moved;
    });
    await openWaiting(host());
    expect(edit()).toBeNull();
    expect(textToolStore.get().waiting[tab.id]).toBe(text);

    waiting();
    engine.findParagraph.mockRejectedValueOnce(new ToolError('internal', { engine: 'mupdf' }));
    await openWaiting(host());
    expect(toast()?.kind).toBe('problem');
    expect(textToolStore.get().waiting[tab.id]?.draft.text).toBe('New words');
  });
});

describe('text that goes into a document behind', () => {
  let front: SessionTab;
  const leave = (typed = openEdit(tab, 'New words')) => {
    session.setActive(tab.id);
    paragraphOpened(typed);
    session.setActive(front.id);
    leaveParagraph(host());
  };
  beforeEach(() => {
    front = open('b.pdf');
  });

  it('waits with a way back to it when its paragraph is gone', async () => {
    engine.findParagraph.mockResolvedValue(null);
    leave({ ...openEdit(tab, 'New words'), version: 'another version' });
    await vi.waitFor(() => expect(toast()?.text).toBe(t('text.missing', { name: 'a.pdf' })));
    press(t('text.restore'));
    expect(session.active?.id).toBe(tab.id);
  });

  it('is let go when its document is closed before it could be written', async () => {
    setBusy(true);
    leave();
    session.closeTab(tab.id);
    setBusy(false);
    await vi.waitFor(() => expect(textToolStore.get().waiting).toEqual({}));
    expect(engine.writeTextEdit).not.toHaveBeenCalled();
    expect(toast()).toBeNull();
  });

  it('is found first when its document is asked for after a change', async () => {
    engine.runsOver.mockReturnValue(true);
    leave();
    await vi.waitFor(() => expect(toast()?.kind).toBe('problem'));
    const waiting = textToolStore.get().waiting[tab.id] as TextEdit;
    editWaits({ ...waiting, version: 'another version' });
    const moved = { ...paragraph };
    engine.findParagraph.mockResolvedValue(moved);
    engine.runsOver.mockReturnValue(false);
    const action = vi.fn();
    afterText(host(), action, tab.id);
    await vi.waitFor(() => expect(action).toHaveBeenCalledOnce());
    expect(engine.writeTextEdit.mock.calls[0]?.[1]).toBe(moved);
  });
});

describe('text whose paragraph is gone', () => {
  const lose = async (text: string) => {
    engine.findParagraph.mockResolvedValue(null);
    paragraphOpened({ ...openEdit(tab, text), version: 'another version' });
    await applyTextEdit(host());
  };

  it('stays when other text waits by the time it is copied', async () => {
    let copied = () => {};
    const writeText = () =>
      new Promise<void>((resolve) => {
        copied = resolve;
      });
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    await lose('New words');
    press(t('text.copy'));
    const later = openEdit(tab, 'Later words');
    editWaits(later);
    copied();
    await vi.waitFor(() => expect(toast()?.text).toBe(t('text.copied')));
    expect(textToolStore.get().waiting[tab.id]).toBe(later);
    vi.unstubAllGlobals();
  });

  it('comes before text that is to be restored, which is kept for later', async () => {
    const dropped = openEdit(tab, 'Dropped words');
    await lose('New words');
    toastStore.set(initialToastState());
    restoreTextEdit(host(), dropped);
    expect(toast()?.text).toBe(t('text.missing', { name: 'a.pdf' }));
    expect(textToolStore.get().discarded[tab.id]).toBe(dropped);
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
    const stop = followPageSelection(session);
    press(t('text.restore'));
    await vi.waitFor(() => expect(goToPage).toHaveBeenCalledExactlyOnceWith(3));
    expect(session.active?.id).toBe(tab.id);
    expect(edit()?.draft.text).toBe('New words');
    expect(openStore.get().selectedPages).toEqual([]);
    stop();
    viewerChanged(null);
    pages.remove();
  });

  it('leaves the organiser for the page, and stays there when some of it is in view', async () => {
    const goToPage = vi.fn();
    const pages = document.body.appendChild(document.createElement('div'));
    pages.dataset.pageScroller = '';
    pages.getBoundingClientRect = () => new DOMRect(0, 100, 900, 600);
    viewerChanged({ goToPage, pageRect: () => new DOMRect(0, 650, 600, 800) } as unknown as ViewerApi);
    setTask('pages');
    showPage(1);
    expect(shellStore.get().task).not.toBe('pages');
    expect(goToPage).not.toHaveBeenCalled();
    viewerChanged(null);
    pages.remove();
  });

  it('brings back an older text and keeps the one that was dropped last', () => {
    const older = openEdit(tab, 'Older words');
    const last = openEdit(tab, 'Last words');
    paragraphOpened(last);
    discardTextEdit(host());
    restoreTextEdit(host(), older);
    expect(edit()?.draft.text).toBe('Older words');
    expect(textToolStore.get().discarded[tab.id]).toBe(last);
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
