// @vitest-environment happy-dom
/**
 * The body is the home screen while no editor is shown, and the editor otherwise, with the dialogs and the status overlay beside either. What the user does on the
 * home screen and the status overlay reaches the stores and the shell's actions as the exact
 * calls the shell wires. The panels, the canvas and the dialogs are their own (and tested
 * there); here each is a stand-in that exposes the props the shell wires.
 */

import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { PdfDocumentHandle } from 'pdf-core/engines/pdfjs-handle';
import { SessionStore } from 'pdf-model';
import { createTranslator } from 'pdf-shared';
import { afterEach, beforeAll, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';
import { coreStore, initialCoreState, setBusy } from '../core/core-store';
import { adoptHandle, dropHandle } from '../core/handles';
import { toastText } from '../core/toast.fixtures';
import { clearToasts, showResult } from '../core/toast-store';
import { dialogsStore, initialDialogsState } from '../dialogs/dialogs-store';
import { hideStartScreen, initialOpenState, openStore, showStartScreen } from '../open/open-store';
import { initialResultsState, resultsStore } from '../results/results-store';
import { initialSaveState, saveStore } from '../save/save-store';
import { type EditorSurfaces, editorStore, initialEditorState, loadEditor } from './editor-store';
import { ShellBody, type ShellBodyProps } from './ShellBody';
import { initialShellState, shellStore } from './shell-store';

type Props = Record<string, unknown>;
const captured = vi.hoisted(() => ({}) as Record<string, Props>);

/** The props the named stand-in last rendered with. */
function seen(name: string): Props {
  const props = captured[name];
  if (props === undefined) throw new Error(`the ${name} stand-in did not render`);
  return props;
}

vi.mock('../../components/StartScreen', async () => {
  const { createElement } = await import('react');
  const button = (label: string, onClick: () => void) =>
    createElement('button', { type: 'button', key: label, onClick }, label);
  return {
    StartScreen: (props: Props) => {
      captured.startScreen = props;
      const onStart = props.onStart as (action: string) => void;
      return createElement(
        'section',
        {
          'aria-label': 'home screen',
          'data-busy': String(props.busy),
          'data-open-ids': [...(props.openIds as ReadonlySet<string>)].join(','),
          'data-opening': (props.opening as { name: string } | null)?.name ?? 'none',
        },
        button('pick files', props.onChoose as () => void),
        button('start blank', () => onStart('file.new')),
        button('start images', () => onStart('file.create-images')),
        button('start convert', () => onStart('file.convert')),
        button('start merge', () => onStart('file.merge')),
        button('start batch', () => onStart('file.batch')),
        button('start scan', () => onStart('file.scan')),
        button('select recent', () => (props.onSelectRecent as (item: unknown) => void)({ id: 'recent-1' })),
      );
    },
  };
});
vi.mock('../dialogs/DialogSurfaces', async () => {
  const { createElement } = await import('react');
  return {
    StartDialogHost: (props: Props) => {
      captured.startHost = props;
      return createElement(
        'button',
        { type: 'button', onClick: () => void (props.onResult as (r: unknown) => void)({ kind: 'started' }) },
        'start result',
      );
    },
    BatchDialogHost: () => createElement('div', { 'aria-label': 'batch host' }),
    ReportDialogHost: () => createElement('div', { 'aria-label': 'report host' }),
  };
});
vi.mock('../results/ResultsSurfaces', async () => {
  const { createElement } = await import('react');
  return {
    ScanDialogHost: (props: Props) => {
      captured.scanHost = props;
      return createElement(
        'button',
        {
          type: 'button',
          onClick: () => void (props.onDocument as (doc: unknown) => void)({ name: 's.pdf' }),
        },
        'scan produced',
      );
    },
  };
});
vi.mock('./EditorSurface', async () => {
  const { createElement } = await import('react');
  return {
    EditorSurface: (props: Props) => {
      captured.editor = props;
      return createElement('section', { 'aria-label': 'editor' });
    },
  };
});

const t = createTranslator('en');
const handle = { id: 'handle' } as unknown as PdfDocumentHandle;
let loadedEditor: EditorSurfaces;
let session: SessionStore;
let tabIds: string[];
let props: {
  home: { openStart: Mock; openViaPicker: Mock; selectRecent: Mock; repairAndOpen: Mock };
  onUndo: Mock;
  editor: Record<string, unknown>;
  scanDocument: Mock;
  startResult: Mock;
};

function renderBody() {
  return render(
    <ShellBody
      session={session}
      tier="desktop"
      t={t}
      home={props.home as unknown as ShellBodyProps['home']}
      onUndo={props.onUndo}
      editor={props.editor as unknown as ShellBodyProps['editor']}
      scanDocument={props.scanDocument as unknown as ShellBodyProps['scanDocument']}
      startResult={props.startResult}
    />,
  );
}

function openTab(name = 'a.pdf') {
  const tab = session.openDocument({ name, bytes: new Uint8Array([1]), sha256: name, pageCount: 2 });
  tabIds.push(tab.id);
  adoptHandle(tab.id, handle);
  hideStartScreen();
  return tab;
}

// The first import of the editor chunk loads the whole layout graph.
beforeAll(async () => {
  loadedEditor = await loadEditor();
}, 60_000);
beforeEach(() => {
  editorStore.set({ surfaces: loadedEditor, loading: Promise.resolve(loadedEditor) });
  coreStore.set(initialCoreState());
  clearToasts();
  saveStore.set(initialSaveState());
  openStore.set(initialOpenState());
  resultsStore.set(initialResultsState());
  dialogsStore.set(initialDialogsState());
  shellStore.set(initialShellState());
  session = new SessionStore();
  tabIds = [];
  props = {
    home: {
      openStart: vi.fn(),
      openViaPicker: vi.fn(async () => undefined),
      selectRecent: vi.fn(),
      repairAndOpen: vi.fn(async () => undefined),
    },
    onUndo: vi.fn(),
    editor: { bar: { marker: 'bar' }, dock: { marker: 'dock' } },
    scanDocument: vi.fn(async () => undefined),
    startResult: vi.fn(async () => undefined),
  };
});
afterEach(() => {
  cleanup();
  for (const id of tabIds) dropHandle(id);
});

describe('ShellBody home screen', () => {
  it('shows the home screen with no document, and no editor', () => {
    renderBody();
    const home = screen.getByLabelText('home screen');
    expect(home.dataset.busy).toBe('false');
    expect(screen.queryByLabelText('editor')).toBeNull();
    expect(screen.queryByLabelText('right dock')).toBeNull();
    expect(screen.queryByLabelText('viewer area')).toBeNull();
  });

  it('lists the open tabs when the start screen is asked for over it', () => {
    const first = openTab('a.pdf');
    const second = openTab('b.pdf');
    renderBody();
    expect(screen.queryByLabelText('home screen')).toBeNull();
    act(() => showStartScreen());
    const home = screen.getByLabelText('home screen');
    expect(home.dataset.openIds).toBe(`${first.id},${second.id}`);
    expect(screen.queryByLabelText('viewer area')).toBeNull();
  });

  it('takes the focus when the editor leaves with the control that had it, and no other', () => {
    document.body.append(document.createElement('main'));
    const main = document.querySelector('main') as HTMLElement;
    openTab();
    const view = renderBody();
    main.append(view.container);
    // The editor's own control is gone with it: the focus is on the page body.
    act(() => showStartScreen());
    expect(document.activeElement?.textContent).toBe('pick files');
    act(() => hideStartScreen());
    const outside = document.body.appendChild(document.createElement('input'));
    outside.focus();
    act(() => showStartScreen());
    expect(document.activeElement).toBe(outside);
    outside.remove();
    main.remove();
  });

  it('tells the home screen an operation is running', () => {
    renderBody();
    act(() => setBusy(true));
    expect(screen.getByLabelText('home screen').dataset.busy).toBe('true');
  });

  it('asks for files and opens a recent document through the shell', async () => {
    renderBody();
    await userEvent.click(screen.getByRole('button', { name: 'pick files' }));
    expect(props.home.openViaPicker).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole('button', { name: 'select recent' }));
    expect(props.home.selectRecent).toHaveBeenCalledWith({ id: 'recent-1' });
  });

  it('starts the batch dialog and the scanner from the start screen', async () => {
    renderBody();
    await userEvent.click(screen.getByRole('button', { name: 'start batch' }));
    expect(dialogsStore.get().batchOpen).toBe(true);
    await userEvent.click(screen.getByRole('button', { name: 'start scan' }));
    expect(resultsStore.get().scanOpen).toBe(true);
    expect(props.home.openStart).not.toHaveBeenCalled();
  });

  it.each([
    ['start blank', 'new-document'],
    ['start images', 'images-to-pdf'],
    ['start convert', 'convert-to-pdf'],
    ['start merge', 'merge-files'],
  ])('%s starts the %s operation', async (label, operation) => {
    renderBody();
    await userEvent.click(screen.getByRole('button', { name: label }));
    expect(props.home.openStart).toHaveBeenCalledWith(operation);
    expect(dialogsStore.get().batchOpen).toBe(false);
    expect(resultsStore.get().scanOpen).toBe(false);
  });
});

describe('ShellBody editor', () => {
  it('shows the editor in the place of the home screen for the open document', () => {
    openTab();
    renderBody();
    expect(screen.queryByLabelText('home screen')).toBeNull();
    expect(screen.getByLabelText('editor')).toBeTruthy();
    expect(seen('editor')).toMatchObject({ session, tier: 'desktop', ...props.editor });
  });
});

describe('ShellBody editor chunk', () => {
  it('keeps the start screen, saying what is being opened, until the editor chunk has arrived', () => {
    editorStore.set({ surfaces: null, loading: new Promise(() => undefined) });
    openTab('a.pdf');
    renderBody();
    expect(screen.getByLabelText('home screen')).toBeTruthy();
    expect(screen.queryByLabelText('editor')).toBeNull();
    expect(screen.getByLabelText('home screen').dataset.opening).toBe('a.pdf');
    act(() => editorStore.set({ surfaces: loadedEditor }));
    expect(screen.queryByLabelText('home screen')).toBeNull();
    expect(screen.getByLabelText('editor')).toBeTruthy();
  });

  it('requests the editor chunk as soon as a file is opening, before any tab exists', async () => {
    editorStore.set(initialEditorState());
    renderBody();
    expect(editorStore.get().loading).toBeNull();
    act(() => openStore.set({ opening: { name: 'a.pdf', repairing: false, cancel: null } }));
    expect(editorStore.get().loading).not.toBeNull();
    await act(async () => {
      await editorStore.get().loading;
    });
    expect(editorStore.get().surfaces).not.toBeNull();
  });

  it('requests nothing on the home screen with no file opening', () => {
    editorStore.set(initialEditorState());
    renderBody();
    expect(editorStore.get().loading).toBeNull();
  });

  it('says so when the editor chunk cannot be fetched offline', async () => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    try {
      editorStore.set({
        surfaces: null,
        loading: Promise.reject(new TypeError('Failed to fetch dynamically imported module')),
      });
      openTab('a.pdf');
      renderBody();
      await act(async () => {
        await Promise.resolve();
      });
      expect(toastText()).toBe(`${t('error.asset-offline.message')} ${t('error.asset-offline.hint')}`);
    } finally {
      Reflect.deleteProperty(navigator, 'onLine');
    }
  });
});

describe('ShellBody dialogs and messages', () => {
  it('mounts the standalone dialog hosts with and without a document', async () => {
    renderBody();
    expect(screen.getByLabelText('batch host')).toBeTruthy();
    expect(screen.getByLabelText('report host')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'start result' }));
    expect(props.startResult).toHaveBeenCalledWith({ kind: 'started' });
    cleanup();
    openTab();
    renderBody();
    expect(screen.getByLabelText('batch host')).toBeTruthy();
    expect(screen.getByLabelText('report host')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'start result' }));
    expect(props.startResult).toHaveBeenCalledTimes(2);
  });

  it('hands the scanned document to the shell from the home screen too', async () => {
    renderBody();
    await userEvent.click(screen.getByRole('button', { name: 'scan produced' }));
    expect(props.scanDocument).toHaveBeenCalledWith({ name: 's.pdf' });
  });

  it('hands the start screen what is being opened, what failed and the repair of a damaged file', () => {
    renderBody();
    expect(screen.getByLabelText('home screen').dataset.opening).toBe('none');
    const damaged = new File(['x'], 'b.pdf');
    const failures = [{ name: 'b.pdf', reason: 'damaged', damaged }];
    act(() => openStore.set({ opening: { name: 'a.pdf', repairing: false, cancel: null }, failures }));

    expect(screen.getByLabelText('home screen').dataset.opening).toBe('a.pdf');
    expect(seen('startScreen').failures).toBe(failures);
    (seen('startScreen').onRepair as (file: File) => void)(damaged);
    expect(props.home.repairAndOpen).toHaveBeenCalledExactlyOnceWith(damaged);
  });

  it('shows a message over the start screen and over the editor', () => {
    renderBody();
    act(() => showResult('saved'));
    expect(screen.getByRole('status').textContent).toContain('saved');
    act(() => void openTab());
    expect(screen.getByLabelText('editor')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('saved');
  });
});
