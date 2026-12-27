// @vitest-environment happy-dom
/**
 * The paragraph being typed in while the document or the tool changes under it, with the shell's own
 * reaction to a document that comes to the front (`followDocumentTask` puts the tool away first).
 * What was typed goes into the document it was typed in, or waits there. The engine is a stand-in.
 */

import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { PdfDocumentHandle } from 'pdf-core/engines/pdfjs-handle';
import { SessionStore, type SessionTab, workingBytesKey } from 'pdf-model';
import { createTranslator, ToolError } from 'pdf-shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Operations from '../../operations';
import { applyProducedBytes, materializeBase } from '../../operations';
import { cancelOperation, coreStore, initialCoreState, selectTool, setBusy } from '../core/core-store';
import { adoptHandle, dropHandle, handleFor } from '../core/handles';
import { initialToastState, toastStore } from '../core/toast-store';
import { deferred, tick } from '../marks/marks-fixtures';
import { followDocumentTask, initialShellState, shellStore } from '../shell/shell-store';
import { afterText } from './settle-text';
import { openEdit, paragraph } from './text-edit-fixtures';
import {
  draftChanged,
  initialTextToolState,
  paragraphOpened,
  paragraphRefused,
  textToolStore,
} from './text-tool-store';
import { useOpenParagraph } from './use-open-paragraph';

vi.mock('../../operations', async (importOriginal) => ({
  ...(await importOriginal<typeof Operations>()),
  applyProducedBytes: vi.fn(),
  materializeBase: vi.fn(),
}));
vi.mock('../save/document-ready', () => ({ documentReady: async () => {} }));
const engine = vi.hoisted(() => ({ runsOver: vi.fn(), writeTextEdit: vi.fn(), findParagraph: vi.fn() }));
vi.mock('pdf-ui/text-edit', () => engine);

const t = createTranslator('en');
const mounted = { destroy: vi.fn() } as unknown as PdfDocumentHandle;
const written = { bytes: new Uint8Array([2]), lines: 1, report: { steps: [], notes: [] } };
let session: SessionStore;
let stopFollowing: () => void;
let tabs: SessionTab[];

/** Open a document, which comes to the front. */
function open(name: string): SessionTab {
  const tab = session.openDocument({ name, bytes: new Uint8Array([1]), sha256: name, pageCount: 1 });
  adoptHandle(tab.id, { destroy: async () => {} } as unknown as PdfDocumentHandle);
  tabs.push(tab);
  return tab;
}
/** Type `text` in the paragraph of the document in front. */
function type(text = 'New words') {
  act(() => {
    selectTool('text');
    paragraphOpened(openEdit(session.active as SessionTab, text));
  });
}
const state = () => textToolStore.get();
const host = () => ({ session, t });
/** The documents the text was written into, by name. */
const writtenTo = () => vi.mocked(applyProducedBytes).mock.calls.map(([context]) => context.tab.name);
const refuse = () =>
  engine.writeTextEdit.mockRejectedValue(new ToolError('text-overflow', { engine: 'pdf-text-engine' }));
/** Everything the change set off has run. */
const settled = () =>
  act(async () => {
    for (let turn = 0; turn < 5; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  });

beforeEach(() => {
  vi.clearAllMocks();
  coreStore.set(initialCoreState());
  shellStore.set(initialShellState());
  toastStore.set(initialToastState());
  textToolStore.set(initialTextToolState());
  engine.runsOver.mockReturnValue(false);
  engine.writeTextEdit.mockResolvedValue(written);
  vi.mocked(materializeBase).mockResolvedValue(new Uint8Array([1]));
  vi.mocked(applyProducedBytes).mockResolvedValue(mounted);
  session = new SessionStore();
  tabs = [];
  stopFollowing = followDocumentTask(session);
  open('b.pdf');
  open('a.pdf');
  renderHook(() => useOpenParagraph(session, t));
});
afterEach(() => {
  cleanup();
  stopFollowing();
  for (const tab of tabs) dropHandle(tab.id);
});

describe('another document comes to the front', () => {
  it.each([
    ['is shown', () => session.setActive((tabs[0] as SessionTab).id)],
    ['is opened', () => void open('c.pdf')],
  ])('writes the text into its own document when another %s', async (_way, leave) => {
    const own = session.active as SessionTab;
    type();
    act(leave);
    await waitFor(() =>
      expect(toastStore.get().toast?.text).toBe(t('text.appliedBehind', { name: 'a.pdf' })),
    );
    expect(writtenTo()).toEqual(['a.pdf']);
    expect(handleFor(own.id)).toBe(mounted);
    expect(engine.writeTextEdit.mock.calls[0]?.[2]).toMatchObject({ text: 'New words' });
    expect(state()).toMatchObject({ edit: null, waiting: {} });
    expect(session.active?.id).not.toBe(own.id);
    expect(coreStore.get()).toMatchObject({ canvasTool: 'select', busy: false });
  });

  it('waits for the document that is being opened', async () => {
    type();
    act(() => {
      setBusy(true);
      open('c.pdf');
    });
    await settled();
    expect(engine.writeTextEdit).not.toHaveBeenCalled();
    act(() => setBusy(false));
    await waitFor(() => expect(writtenTo()).toEqual(['a.pdf']));
  });

  it('writes nothing for a paragraph that is as it was', async () => {
    type('Old words');
    act(() => void open('c.pdf'));
    await settled();
    expect(state()).toMatchObject({ edit: null, waiting: {} });
    expect(engine.writeTextEdit).not.toHaveBeenCalled();
    expect(toastStore.get().toast).toBeNull();
  });

  it.each([
    ['the engine refuses it', refuse, 'error.text-overflow.message'],
    [
      'it runs over what stands below',
      () => engine.runsOver.mockReturnValue(true),
      'op.note.textEdit.overflow',
    ],
  ] as const)(
    'keeps the text in its document when %s, whatever becomes of the message',
    async (_why, stop, reason) => {
      stop();
      const own = session.active as SessionTab;
      type();
      act(() => session.setActive((tabs[0] as SessionTab).id));
      await waitFor(() => expect(toastStore.get().toast?.kind).toBe('problem'));
      expect(toastStore.get().toast?.text).toContain('a.pdf');
      expect(toastStore.get().toast?.text).toContain(t(reason));
      expect(writtenTo()).toEqual([]);

      toastStore.set(initialToastState());
      act(() => session.setActive(own.id));
      expect(state().edit?.draft.text).toBe('New words');
      expect(coreStore.get().canvasTool).toBe('text');
    },
  );

  it('still writes the text when a third document ends the operation', async () => {
    const third = open('c.pdf');
    act(() => session.setActive((tabs[1] as SessionTab).id));
    type();
    let started = false;
    engine.writeTextEdit.mockImplementationOnce(
      (_bytes, _target, _draft, { signal }: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          started = true;
          signal.addEventListener('abort', () => reject(signal.reason));
        }),
    );
    act(() => session.setActive((tabs[0] as SessionTab).id));
    await waitFor(() => expect(started).toBe(true));
    act(() => {
      cancelOperation();
      session.setActive(third.id);
    });
    await waitFor(() => expect(writtenTo()).toEqual(['a.pdf']));
    expect(state().waiting).toEqual({});
  });

  it('shows the document whose text waits instead of closing it', async () => {
    refuse();
    const own = session.active as SessionTab;
    type();
    act(() => session.setActive((tabs[0] as SessionTab).id));
    await waitFor(() => expect(toastStore.get().toast?.kind).toBe('problem'));
    const close = vi.fn();
    act(() => afterText(host(), close, own.id));
    await settled();
    expect(close).not.toHaveBeenCalled();
    expect(session.active?.id).toBe(own.id);
    expect(state().edit?.draft.text).toBe('New words');

    engine.writeTextEdit.mockResolvedValue(written);
    act(() => afterText(host(), close, own.id));
    await waitFor(() => expect(close).toHaveBeenCalledOnce());
    expect(writtenTo()).toEqual(['a.pdf']);
  });

  it('forgets the text of a document that is closed', async () => {
    refuse();
    const own = session.active as SessionTab;
    type();
    act(() => session.setActive((tabs[0] as SessionTab).id));
    await waitFor(() => expect(Object.keys(state().waiting)).toEqual([own.id]));
    act(() => session.closeTab(own.id));
    expect(state().waiting).toEqual({});
  });
});

describe('one write at a time', () => {
  it('closes a document whose text waits while another text is typed, and writes both, one after the other', async () => {
    refuse();
    const behind = session.active as SessionTab;
    type('Waiting words');
    act(() => session.setActive((tabs[0] as SessionTab).id));
    await waitFor(() => expect(Object.keys(state().waiting)).toEqual([behind.id]));
    type('Typed words');

    let running = 0;
    let most = 0;
    const order: string[] = [];
    engine.writeTextEdit.mockImplementation(async (_bytes, _target, draft: { text: string }) => {
      running += 1;
      most = Math.max(most, running);
      const holder = coreStore.get().operation;
      await tick();
      expect(coreStore.get().operation).toBe(holder);
      expect(coreStore.get().busy).toBe(true);
      order.push(draft.text);
      running -= 1;
      return written;
    });
    const close = vi.fn(() => expect(order).toContain('Waiting words'));
    act(() => afterText(host(), close, behind.id));
    await waitFor(() => expect(close).toHaveBeenCalledOnce());
    await waitFor(() => expect(order).toHaveLength(2));
    await settled();
    expect(most).toBe(1);
    expect([...writtenTo()].sort()).toEqual(['a.pdf', 'b.pdf']);
    expect(state()).toMatchObject({ edit: null, waiting: {} });
    expect(coreStore.get()).toMatchObject({ busy: false, operation: null });
  });
});

describe('the document changes under the paragraph', () => {
  const rewrite = () =>
    session.applyOperation({
      tabId: session.active?.id ?? '',
      bytes: new Uint8Array([7]),
      pageCount: 1,
      labelKey: 'panel.layers',
      engine: 'mupdf',
      steps: [],
      overlays: null,
    });

  it('leaves it alone when only a mark or a form value came in', async () => {
    type();
    const open = state().edit;
    act(() => session.setOverlays(open?.tabId ?? '', { annotations: ['mark'] }, 'ann.engineEdit'));
    await settled();
    expect(state().edit).toBe(open);
    expect(toastStore.get().toast).toBeNull();
    expect(engine.findParagraph).not.toHaveBeenCalled();
  });

  it('goes on in the new bytes with what was typed meanwhile', async () => {
    const found = deferred<unknown>();
    engine.findParagraph.mockReturnValue(found.promise);
    type();
    act(rewrite);
    act(() => draftChanged({ text: 'New words and more' }));
    const target = { ...paragraph };
    await act(async () => found.resolve(target));
    await waitFor(() => expect(state().edit?.target).toBe(target));
    expect(state().edit?.draft.text).toBe('New words and more');
    expect(state().edit?.version).toBe(workingBytesKey(session.active as SessionTab));
    expect(toastStore.get().toast).toBeNull();
  });

  it('keeps the text when its paragraph is gone, and opens it again when an undo brings that back', async () => {
    engine.findParagraph.mockResolvedValue(null);
    type();
    act(rewrite);
    await waitFor(() => expect(toastStore.get().toast?.text).toBe(t('text.missing')));
    expect(state().edit).toBeNull();
    expect(state().waiting[session.active?.id ?? '']?.draft.text).toBe('New words');
    act(() => session.undo(session.active?.id ?? ''));
    await waitFor(() => expect(state().edit?.draft.text).toBe('New words'));
    expect(state().waiting).toEqual({});
  });
});

describe('another tool is chosen', () => {
  it('applies the paragraph, once the document is free', async () => {
    type();
    act(() => {
      setBusy(true);
      selectTool('highlight');
    });
    await settled();
    expect(state().edit?.draft.text).toBe('New words');
    expect(engine.writeTextEdit).not.toHaveBeenCalled();
    act(() => setBusy(false));
    await waitFor(() => expect(writtenTo()).toEqual(['a.pdf']));
    expect(state().edit).toBeNull();
    expect(coreStore.get().canvasTool).toBe('highlight');
  });

  it('forgets why a paragraph could not be edited', () => {
    act(() => {
      selectTool('text');
      paragraphRefused('textedit.reason.rotated');
    });
    expect(state().refusal).toBe('textedit.reason.rotated');
    act(() => selectTool('select'));
    expect(state().refusal).toBeNull();
  });
});
