// @vitest-environment happy-dom
/**
 * The composition root: the shell binds the stores, the session and the translator to the
 * layout and the handlers. The layout hosts, the dialogs and the open path are their own (and
 * tested there); here each host is a stand-in that exposes the props the shell wires, and what
 * is checked is what the user's gestures reach through the shell itself: a file dropped on the
 * window, and the select tool handing the pointer back from the engine's native editors.
 */

import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import type { PdfDocumentHandle } from 'pdf-core/engines/pdfjs-handle';
import { SessionStore } from 'pdf-model';
import { createTranslator, type Translator } from 'pdf-shared';
import type { ViewerApi } from 'pdf-ui/viewer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { openText } from './features/annotations/open-text';
import { keepOpenText } from './features/annotations/open-text-boxes';
import { coreStore, initialCoreState } from './features/core/core-store';
import { adoptHandle, dropHandle } from './features/core/handles';
import { toastStore } from './features/core/toast-store';
import { persistenceStore } from './features/persistence/persistence-store';
import { memoryStorage } from './features/persistence/vault.fixtures';
import { resultsStore } from './features/results/results-store';
import { initialSaveState, saveStore, viewerChanged } from './features/save/save-store';
import type * as DocumentEffectsModule from './features/shell/use-document-effects';

type Props = Record<string, unknown>;
const seen = vi.hoisted(() => ({}) as Record<string, Props>);
const open = vi.hoisted(() => ({
  openFile: vi.fn(),
  openProducedTab: vi.fn(),
  openFromSurface: vi.fn(),
  openFilesFromSurface: vi.fn(),
  openViaPicker: vi.fn(),
  selectRecent: vi.fn(),
}));

/** The props the named stand-in last rendered with. */
function propsOf(name: string): Props {
  const props = seen[name];
  if (props === undefined) throw new Error(`the ${name} stand-in did not render`);
  return props;
}

vi.mock('./components/UpdateBanner', () => ({ UpdateBanner: () => null }));
vi.mock('./features/shell/ShellHeader', () => ({
  ShellHeader: (props: Props) => {
    seen.header = props;
    return null;
  },
}));
vi.mock('./features/shell/ShellBody', () => ({
  ShellBody: (props: Props) => {
    seen.body = props;
    return null;
  },
}));
vi.mock('./features/shell/ShellOverlays', () => ({
  LibraryHost: () => null,
  SettingsHost: () => null,
}));
vi.mock('./features/shell/use-document-effects', async (importOriginal) => ({
  ...(await importOriginal<typeof DocumentEffectsModule>()),
  DocumentEffects: () => null,
}));
vi.mock('./features/open/OpenSurfaces', () => ({
  OpenFileInput: () => null,
  PasswordPromptHost: () => null,
}));
vi.mock('./features/open/use-open-actions', () => ({ useOpenActions: () => open }));
vi.mock('./features/dialogs/DialogSurfaces', () => ({ ShortcutsDialogHost: () => null }));
vi.mock('./features/export/ExportSurfaces', () => ({
  ContextMenuHost: () => null,
}));
vi.mock('./features/facts/SignatureWarningPrompt', () => ({ SignatureWarningPrompt: () => null }));
vi.mock('./features/forms/FormsSurface', () => ({ XfaFormDialogHost: () => null }));
vi.mock('./features/save/SaveSurfaces', () => ({
  CloseDocumentHost: () => null,
  SaveConflictHost: () => null,
}));
vi.mock('./features/stamps/StampSurface', () => ({
  ImagePickerInput: () => null,
  SignatureDialogHost: () => null,
}));
// Startup recovery reads the origin's vault and the recent-file stores: not what is under test.
vi.mock('./features/persistence/use-draft-recovery', () => ({ useDraftRecovery: () => undefined }));

/** What a dropped file handle is, as far as the shell can tell: the global the shell tests it against. */
class FakeFileHandle {}

let store: SessionStore;

/** The window-sized root the shell renders: the element a drop lands on. */
function shellRoot(container: HTMLElement): HTMLElement {
  const root = container.firstElementChild;
  if (!(root instanceof HTMLElement)) throw new Error('the shell rendered no root element');
  return root;
}

/** A viewer that holds no native editor entries, and counts the times it was asked. */
function idleViewer() {
  const captureAnnotationEntries = vi.fn(() => []);
  return {
    api: { document: null, captureAnnotationEntries } as unknown as ViewerApi,
    captureAnnotationEntries,
  };
}

beforeEach(() => {
  coreStore.set(initialCoreState());
  toastStore.set({ toast: null });
  saveStore.set(initialSaveState());
  persistenceStore.set({ draftStorage: memoryStorage() });
  for (const mock of Object.values(open)) mock.mockReset();
  for (const name of Object.keys(seen)) delete seen[name];
  store = new SessionStore();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the shell', () => {
  it('hands the layout the session and a translator in the interface language, with no dialog frozen', () => {
    render(<App store={store} />);

    const body = propsOf('body');
    expect(body.session).toBe(store);
    expect((body.editor as Props).dialogContext).toBeNull();
    expect((body.t as Translator)('op.close')).toBe(createTranslator('en')('op.close'));
    expect(propsOf('header').session).toBe(store);
  });
});

describe('a drop on the window', () => {
  it('is refused to the browser and opens the dropped files with the handles Chromium gave', async () => {
    vi.stubGlobal('FileSystemFileHandle', FakeFileHandle);
    const { container } = render(<App store={store} />);
    const root = shellRoot(container);
    const granted = new FakeFileHandle();
    const first = new File(['1'], 'first.pdf');
    const second = new File(['2'], 'second.pdf');
    const third = new File(['3'], 'third.pdf');

    expect(fireEvent.dragOver(root)).toBe(false);
    const accepted = fireEvent.drop(root, {
      dataTransfer: {
        files: [first, second, third],
        items: [
          { kind: 'file', getAsFileSystemHandle: () => Promise.resolve(granted) },
          // A handle the browser refuses to hand over leaves that file openable, just not savable in place.
          { kind: 'file', getAsFileSystemHandle: () => Promise.reject(new Error('denied')) },
          // A browser without `getAsFileSystemHandle` (Firefox, Safari) gives none at all.
          { kind: 'file' },
          { kind: 'string' },
        ],
      },
    });

    expect(accepted).toBe(false);
    await waitFor(() => expect(open.openFilesFromSurface).toHaveBeenCalledTimes(1));
    expect(open.openFilesFromSurface).toHaveBeenCalledWith([first, second, third], [granted, null, null]);
  });

  it('opens the files with no handles at all where the browser has no file-system handle type', async () => {
    const { container } = render(<App store={store} />);
    const file = new File(['1'], 'only.pdf');

    fireEvent.drop(shellRoot(container), {
      dataTransfer: {
        files: [file],
        items: [{ kind: 'file', getAsFileSystemHandle: () => Promise.resolve({}) }],
      },
    });

    await waitFor(() => expect(open.openFilesFromSurface).toHaveBeenCalledTimes(1));
    expect(open.openFilesFromSurface).toHaveBeenCalledWith([file], [null]);
  });
});

describe('a text box that is still being typed', () => {
  const t = createTranslator('en');
  type Actions = Record<string, (...args: unknown[]) => unknown>;
  const editorOf = () => propsOf('body').editor as Record<string, Actions>;
  const command = (id: string) => {
    const found = (propsOf('body').editor as { commands: { id: string; run: () => void }[] }).commands.find(
      (c) => c.id === id,
    );
    if (found === undefined) throw new Error(`no command ${id}`);
    found.run();
  };
  const press = (key: string, shiftKey = false) =>
    fireEvent.keyDown(document.body, { key, ctrlKey: true, shiftKey });

  function openDocument(): string {
    return store.openDocument({ name: 'a.pdf', bytes: new Uint8Array([1]), sha256: 'a', pageCount: 1 }).id;
  }

  /** The engine has the document, and there is a step to undo. */
  function loaded(tabId: string): void {
    const handle = {} as PdfDocumentHandle;
    adoptHandle(tabId, handle);
    viewerChanged({ document: handle, captureAnnotationEntries: () => [] } as unknown as ViewerApi);
    store.applyOperation({
      tabId,
      bytes: new Uint8Array([2]),
      pageCount: 1,
      labelKey: 'panel.layers',
      engine: 'mupdf',
      steps: [],
      overlays: null,
    });
  }

  afterEach(() => {
    openText.current = null;
    viewerChanged(null);
    for (const { id } of store.getSnapshot().tabs) dropHandle(id);
  });

  it('is asked for only on its own document while the pages are not on screen', async () => {
    const picker = vi.fn(async () => {
      throw new DOMException('dismissed', 'AbortError');
    });
    vi.stubGlobal('showSaveFilePicker', picker);
    render(<App store={store} />);
    act(() => void press('s'));
    expect(toastStore.get().toast).toBeNull();
    let id = '';
    act(() => {
      id = openDocument();
    });
    // Refused, but its message is off the screen with the pages.
    keepOpenText(id, { text: '→', pageIndex: 2, x: 1, y: 1, width: 220, refused: { chars: '→', below: 9 } });
    act(() => void press('s'));
    expect(toastStore.get().toast).toMatchObject({
      kind: 'problem',
      text: t('ann.freetext.waiting', { page: 3 }),
    });
    expect(picker).not.toHaveBeenCalled();

    act(() => {
      store.openDocument({ name: 'b.pdf', bytes: new Uint8Array([2]), sha256: 'b', pageCount: 1 });
    });
    act(() => void press('s'));
    await waitFor(() => expect(picker).toHaveBeenCalledTimes(1));
    keepOpenText(id, null);
  });

  it.each<[string, (id: string) => void]>([
    ['Ctrl+S', () => press('s')],
    ['Ctrl+Shift+S', () => press('s', true)],
    ['Ctrl+P', () => press('p')],
    ['Save as, and Save and close', (id) => void editorOf().bar?.saveActive?.(id, { saveAs: true })],
    ['Snapshot', () => command('view.snapshot')],
    ['closing the document', (id) => editorOf().bar?.closeTab?.(id)],
    ['an operation dialog', () => editorOf().bar?.openDialog?.('compress')],
    [
      'a page action',
      (id) => {
        loaded(id);
        editorOf().dock?.runPageAction?.({ kind: 'rotate' });
      },
    ],
    [
      'Undo',
      (id) => {
        loaded(id);
        press('z');
        expect(store.active?.journal.canUndo).toBe(true);
      },
    ],
    [
      'the comments as a file',
      () =>
        void (
          propsOf('body').editor as { right: { annotationData: Actions } }
        ).right.annotationData.exportAnnotationData?.('json'),
    ],
  ])('stops %s while its text is refused, and says why', async (_name, run) => {
    const picker = vi.fn();
    vi.stubGlobal('showSaveFilePicker', picker);
    const commit = vi.fn(() => false);
    render(<App store={store} />);
    openText.current = { commit };
    let id = '';
    act(() => {
      id = openDocument();
    });
    act(() => run(id));
    await waitFor(() => expect(commit).toHaveBeenCalledTimes(1));
    expect(toastStore.get().toast).toMatchObject({ kind: 'problem', text: t('ann.freetext.unfinished') });
    expect(coreStore.get().busy).toBe(false);
    expect(picker).not.toHaveBeenCalled();
    expect(resultsStore.get().printOpen).toBe(false);
    expect(store.getSnapshot().tabs.map((tab) => tab.id)).toEqual([id]);
  });

  it.each([
    ['the message under it', { chars: '→', below: 9 }, t('ann.freetext.unfinished')],
    ['its page while there is no message', null, t('ann.freetext.waiting', { page: 1 })],
  ])('is named by %s', (_what, refused, said) => {
    render(<App store={store} />);
    openText.current = { commit: () => false };
    let id = '';
    act(() => {
      id = openDocument();
    });
    keepOpenText(id, { text: '→', pageIndex: 0, x: 1, y: 1, width: 220, refused });
    act(() => void press('s'));
    expect(toastStore.get().toast).toMatchObject({ kind: 'problem', text: said });
    keepOpenText(id, null);
  });

  it('is committed before a save holds the document and asks for a file', async () => {
    const order: string[] = [];
    vi.stubGlobal('showSaveFilePicker', async () => {
      order.push('picker');
      throw new DOMException('dismissed', 'AbortError');
    });
    render(<App store={store} />);
    openText.current = {
      commit: () => {
        order.push(coreStore.get().busy ? 'commit while busy' : 'commit');
        return true;
      },
    };
    act(() => void openDocument());
    act(() => void press('s'));
    await waitFor(() => expect(order).toEqual(['commit', 'picker']));
  });
});

describe('closing the window', () => {
  /** The browser is about to close or reload the window: whether anything asked it to stop. */
  function asksBeforeClosing(): boolean {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  }

  /** A document is opened in the shell's session; its id. */
  function openDocument(): string {
    let id = '';
    act(() => {
      id = store.openDocument({ name: 'a.pdf', bytes: new Uint8Array([1]), sha256: 'a', pageCount: 1 }).id;
    });
    return id;
  }

  /** The document has unsaved changes and its session keeps no draft of them. */
  function changeSensitively(id: string): void {
    act(() => {
      store.setSensitive(id, true);
      store.setDirty(id, true);
    });
  }

  it('asks while unsaved changes no draft protects are open, and not when nothing changed', () => {
    render(<App store={store} />);
    expect(asksBeforeClosing()).toBe(false);

    const id = openDocument();
    expect(asksBeforeClosing()).toBe(false);
    changeSensitively(id);
    expect(asksBeforeClosing()).toBe(true);
  });

  it('stops asking when the shell goes away', () => {
    const { unmount } = render(<App store={store} />);
    changeSensitively(openDocument());
    expect(asksBeforeClosing()).toBe(true);
    unmount();
    expect(asksBeforeClosing()).toBe(false);
  });
});

describe('the native annotation editors of the engine', () => {
  it('are settled on mount while the select tool holds the pointer', () => {
    const viewer = idleViewer();
    viewerChanged(viewer.api);

    render(<App store={store} />);

    expect(viewer.captureAnnotationEntries).toHaveBeenCalled();
  });

  it('are left alone while another tool holds the pointer', () => {
    const viewer = idleViewer();
    viewerChanged(viewer.api);
    coreStore.set({ canvasTool: 'stamp' });

    render(<App store={store} />);

    expect(viewer.captureAnnotationEntries).not.toHaveBeenCalled();
  });
});
