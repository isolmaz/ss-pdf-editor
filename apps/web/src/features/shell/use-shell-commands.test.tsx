// @vitest-environment happy-dom
/** The command list and the tool library's way of running one. */

import { act, cleanup, renderHook } from '@testing-library/react';
import type { PdfDocumentHandle } from 'pdf-core/engines/pdfjs-handle';
import { SessionStore, workingBytesKey } from 'pdf-model';
import { createTranslator, ToolError } from 'pdf-shared';
import type { ViewerApi } from 'pdf-ui/viewer';
import { Component, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { coreStore, initialCoreState } from '../core/core-store';
import { adoptHandle } from '../core/handles';
import { panelStepsChanged } from '../core/panel-steps';
import { clearToasts, initialToastState, toastStore } from '../core/toast-store';
import { factsRead, factsStore } from '../facts/facts-store';
import {
  formInventoryKey,
  formInventoryRead,
  formInventoryReading,
  formsStore,
  initialFormsState,
} from '../forms/forms-store';
import { initialMeasureState, measureStore } from '../measure/measure-store';
import { hideStartScreen, initialOpenState, openStore } from '../open/open-store';
import { readingStore } from '../reading/reading-store';
import { initialSaveState, saveStore, viewerChanged } from '../save/save-store';
import { initialSelectionState, selectionStore } from '../selection/selection-store';
import type { ShellActions } from './shell-actions';
import { initialShellState, setTask, shellStore } from './shell-store';
import { useShellCommands } from './use-shell-commands';

const ui = vi.hoisted(() => ({ theme: 'light', setTheme: vi.fn() }));
vi.mock('pdf-ui/ui', async (original) => ({
  ...(await original<typeof import('pdf-ui/ui')>()),
  useTheme: () => ({ theme: ui.theme, setTheme: ui.setTheme }),
}));

const presentation = vi.hoisted(() => ({ toggle: vi.fn() }));
vi.mock('pdf-ui/tools', async (original) => ({
  ...(await original<typeof import('pdf-ui/tools')>()),
  usePresentation: () => presentation,
}));

const t = createTranslator('en');
const handle = { id: 'h' } as unknown as PdfDocumentHandle;
let session: SessionStore;
let actions: Record<string, ReturnType<typeof vi.fn>>;
let viewer: {
  document: PdfDocumentHandle;
  setZoom: ReturnType<typeof vi.fn>;
  setSpreadMode: ReturnType<typeof vi.fn>;
};

function openReadyTab(fileHandle?: FileSystemFileHandle) {
  const tab = session.openDocument({
    name: 'a.pdf',
    bytes: new Uint8Array([1]),
    sha256: 'a',
    pageCount: 4,
    ...(fileHandle === undefined ? {} : { handle: fileHandle }),
  });
  adoptHandle(tab.id, handle);
  hideStartScreen();
  factsRead({
    tabId: tab.id,
    bytesKey: workingBytesKey(tab),
    fonts: [],
    attachments: [],
    signatures: [],
    security: { encrypted: false, permissions: [] },
  });
  formInventoryRead({ tabId: tab.id, key: formInventoryKey(tab), fields: [] } as never);
  viewerChanged(viewer as unknown as ViewerApi);
  return tab;
}

class Boundary extends Component<{ children: ReactNode }> {
  override componentDidCatch(error: Error) {
    process.stdout.write(`BOUNDARY ${error.stack?.slice(0, 900)}\n`);
  }
  static getDerivedStateFromError() {
    return {};
  }
  override render() {
    return this.props.children;
  }
}

function mount() {
  return renderHook(
    () => useShellCommands(session, 'desktop', { ...(actions as unknown as ShellActions), t }),
    { wrapper: Boundary },
  );
}

function run(result: { current: ReturnType<typeof useShellCommands> }, id: string) {
  const command = result.current.commands.find((item) => item.id === id);
  if (command === undefined) throw new Error(`no command ${id}`);
  act(() => command.run());
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

beforeEach(() => {
  vi.clearAllMocks();
  coreStore.set(initialCoreState());
  clearToasts();
  saveStore.set(initialSaveState());
  shellStore.set(initialShellState());
  toastStore.set(initialToastState());
  openStore.set(initialOpenState());
  formsStore.set(initialFormsState());
  factsStore.set({ facts: null, failure: null });
  measureStore.set(initialMeasureState());
  selectionStore.set(initialSelectionState());
  readingStore.set({
    reading: false,
    snapshotOpen: false,
    magnifierOn: false,
    lensZoom: 4,
    documentLanguage: null,
  });
  session = new SessionStore();
  viewer = { document: handle, setZoom: vi.fn(), setSpreadMode: vi.fn() };
  actions = Object.fromEntries(
    [
      'openViaPicker',
      'saveActive',
      'exportActive',
      'closeTab',
      'openDialog',
      'showShortcuts',
      'runPageAction',
      'stepHistoryNow',
      'openPrint',
      'openSnapshotMenu',
      'openXfaForm',
      'startFormDetect',
      'openSignature',
      'pickImage',
      'deleteMarkSelection',
      'selectAllMarks',
      'toggleSensitiveSession',
      'purgeActiveDocument',
      'checkOffline',
      'prepareOfflinePackages',
      'unlockActiveCopy',
    ].map((name) => [name, vi.fn(async () => undefined)]),
  );
});

describe('useShellCommands', () => {
  it('offers undo and redo only while the session holds the version the step needs', () => {
    const tab = openReadyTab();
    const disabled = (result: { current: ReturnType<typeof useShellCommands> }) =>
      ['edit.undo', 'edit.redo'].map(
        (id) => result.current.commands.find((item) => item.id === id)?.disabled === true,
      );
    const { result, rerender } = mount();
    expect(disabled(result)).toEqual([true, true]);
    for (let step = 0; step < 3; step += 1) {
      session.applyOperation({
        tabId: tab.id,
        // The store only reads the length; two such versions already fill its budget.
        bytes: { byteLength: 300 * 1024 * 1024 } as unknown as Uint8Array,
        pageCount: 4,
        labelKey: 'ann.engineEdit',
        engine: 'mupdf',
        steps: [],
        overlays: null,
      });
    }
    act(() => rerender());
    expect(disabled(result)).toEqual([false, true]);
    act(() => void session.undo(tab.id));
    // Two applied steps are left in the journal, and the version before them is gone.
    expect(session.active?.journal.canUndo).toBe(true);
    expect(disabled(result)).toEqual([true, false]);
  });

  it('closes the active tab and renames it', () => {
    const tab = openReadyTab();
    const { result } = mount();
    run(result, 'file.close');
    expect(actions.closeTab).toHaveBeenCalledWith(tab.id);
    run(result, 'edit.rename');
    expect(shellStore.get().renamingId).toBe(tab.id);
  });

  it('closes and renames nothing with no document open', () => {
    const { result } = mount();
    run(result, 'file.close');
    run(result, 'edit.rename');
    expect(actions.closeTab).not.toHaveBeenCalled();
    expect(shellStore.get().renamingId).toBeNull();
  });

  it('changes the viewer from the zoom it reports', () => {
    openReadyTab();
    saveStore.set({ zoom: 1 });
    const { result } = mount();
    run(result, 'view.zoom-in');
    run(result, 'view.zoom-out');
    run(result, 'view.zoom-reset');
    run(result, 'view.fit-width');
    run(result, 'view.single');
    run(result, 'view.book');
    expect(viewer.setZoom.mock.calls).toEqual([[1.1], [0.9], [1], ['page-width']]);
    expect(viewer.setSpreadMode.mock.calls).toEqual([['single'], ['book']]);
  });

  it('opens the panels, docks and dialogs of the shell itself', () => {
    openReadyTab();
    const { result } = mount();
    run(result, 'settings.open');
    expect(shellStore.get().settingsOpen).toBe(true);
    run(result, 'help.palette');
    expect(shellStore.get().libraryOpen).toBe(true);
    run(result, 'tools.compare');
    expect(shellStore.get().rightPanel.command).toBe('tools.compare');
    run(result, 'tools.redaction-audit');
    expect(shellStore.get().rightPanel.command).toBe('tools.redaction-audit');
    run(result, 'view.layers');
    expect(shellStore.get().leftPanel).toEqual({ open: true, view: 'layers' });
    run(result, 'view.left-dock');
    expect(shellStore.get().leftPanel).toEqual({ open: false, view: 'layers' });
    run(result, 'view.right-dock');
    run(result, 'view.reading');
    expect(readingStore.get().reading).toBe(true);
    run(result, 'view.magnifier');
    expect(readingStore.get().magnifierOn).toBe(true);
  });

  it('arms tools, selects pages and sets the theme', () => {
    openReadyTab();
    const { result } = mount();
    run(result, 'tools.ink');
    expect(coreStore.get().canvasTool).toBe('ink');
    run(result, 'tools.measure-area');
    expect(measureStore.get().subMode).toBe('area');
    run(result, 'edit.select-all-pages');
    expect(openStore.get().selectedPages).toEqual([0, 1, 2, 3]);
    run(result, 'edit.clear-selection');
    expect(openStore.get().selectedPages).toEqual([]);
    run(result, 'settings.theme.dark');
    expect(ui.setTheme).toHaveBeenCalledWith('dark');
  });

  it('sets the light theme with no document open', () => {
    const { result } = mount();
    run(result, 'settings.theme.light');
    expect(ui.setTheme).toHaveBeenCalledWith('light');
  });

  it('leaves the page organiser for a command that shows on the pages', () => {
    openReadyTab();
    const { result } = mount();
    const shown: Record<string, () => unknown> = {
      'view.fullscreen': () => presentation.toggle.mock.calls.length,
      'view.reading': () => readingStore.get().reading,
      'view.magnifier': () => readingStore.get().magnifierOn,
      'view.snapshot': () => actions.openSnapshotMenu?.mock.calls.length,
    };
    for (const [id, state] of Object.entries(shown)) {
      act(() => setTask('annotate'));
      act(() => setTask('pages'));
      const before = state();
      run(result, id);
      expect(state(), id).not.toEqual(before);
      expect(shellStore.get().task, id).toBe('annotate');
    }
  });

  it('runs a tool at once when it needs no document', () => {
    const { result } = mount();
    act(() => result.current.runTool('settings.theme.dark'));
    expect(ui.setTheme).toHaveBeenCalledWith('dark');
    expect(openStore.get().pendingHomeCommand).toBeNull();
    expect(actions.openViaPicker).not.toHaveBeenCalled();
  });

  it('asks for a file first and waits for its tab when the tool needs a document', () => {
    const { result } = mount();
    act(() => result.current.runTool('tools.properties'));
    expect(openStore.get().pendingHomeCommand).toBe('tools.properties');
    expect(actions.openViaPicker).toHaveBeenCalled();
  });

  it('runs the tool on the open document and leaves the start screen', () => {
    openReadyTab();
    openStore.set({ showHomeScreen: true });
    const { result } = mount();
    act(() => result.current.runTool('tools.properties'));
    expect(openStore.get().showHomeScreen).toBe(false);
    expect(actions.openDialog).toHaveBeenCalledWith('properties');
  });

  it('leaves a disabled tool and the start screen alone when the document is open', () => {
    openReadyTab();
    openStore.set({ showHomeScreen: true });
    const { result } = mount();
    // A fresh document has nothing to undo.
    expect(result.current.commands.find((item) => item.id === 'edit.undo')?.disabled).toBe(true);
    act(() => result.current.runTool('edit.undo'));
    expect(actions.stepHistoryNow).not.toHaveBeenCalled();
    expect(openStore.get().showHomeScreen).toBe(true);
    expect(openStore.get().pendingHomeCommand).toBeNull();
    expect(actions.openViaPicker).not.toHaveBeenCalled();
  });

  it('offers Save for a document with no file yet when the browser can ask where, as the header does', () => {
    vi.stubGlobal('showSaveFilePicker', vi.fn());
    openReadyTab();
    const { result } = mount();
    const save = result.current.commands.find((item) => item.id === 'file.save');
    expect(save?.disabled).toBeFalsy();
    run(result, 'file.save');
    expect(actions.saveActive).toHaveBeenCalledTimes(1);
  });

  it('offers Save for a document that has its own file, whatever the browser can ask', () => {
    openReadyTab({} as FileSystemFileHandle);
    const { result } = mount();
    expect(result.current.commands.find((item) => item.id === 'file.save')?.disabled).toBeFalsy();
  });

  it('offers no Save where the browser cannot write files and the tab has no file', () => {
    openReadyTab();
    const { result } = mount();
    expect(result.current.commands.find((item) => item.id === 'file.save')?.disabled).toBe(true);
    expect(result.current.commands.find((item) => item.id === 'file.export')?.disabled).toBeFalsy();
  });

  it('disables Save and Export together while an operation holds the document', () => {
    openReadyTab({} as FileSystemFileHandle);
    coreStore.set({ busy: true });
    const { result } = mount();
    expect(result.current.commands.find((item) => item.id === 'file.save')?.disabled).toBe(true);
    expect(result.current.commands.find((item) => item.id === 'file.export')?.disabled).toBe(true);
  });

  it('offers the steps of a panel with unapplied edits, and those of the document only without them', () => {
    const tab = openReadyTab();
    session.setOverlays(
      tab.id,
      { annotations: [{ id: 'm1' }], measures: [], redactions: [] },
      'ann.transform',
    );
    const { result } = mount();
    const offers = () =>
      ['edit.undo', 'edit.redo'].map(
        (id) => result.current.commands.find((item) => item.id === id)?.disabled !== true,
      );
    expect(offers()).toEqual([true, false]);
    const step = () => undefined;
    act(() => panelStepsChanged({ pending: true, undo: step, redo: step }));
    expect(offers()).toEqual([true, true]);
    // The edits are being applied: neither the panel nor the document may move.
    act(() => panelStepsChanged({ pending: true, undo: null, redo: null }));
    expect(offers()).toEqual([false, false]);
    act(() => panelStepsChanged({ pending: false, undo: null, redo: step }));
    expect(offers()).toEqual([true, true]);
    act(() => panelStepsChanged(null));
    expect(offers()).toEqual([true, false]);
    act(() => {
      session.undo(tab.id);
    });
    expect(offers()).toEqual([false, true]);
    act(() => panelStepsChanged({ pending: true, undo: step, redo: null }));
    expect(offers()).toEqual([true, false]);
    act(() => panelStepsChanged(null));
  });

  it('ignores an unknown tool', () => {
    const { result } = mount();
    act(() => result.current.runTool('no.such.command'));
    expect(actions.openViaPicker).not.toHaveBeenCalled();
  });

  it('runs a waiting tool once its document is shown and no operation holds it', () => {
    const { result } = mount();
    act(() => result.current.runTool('tools.properties'));
    expect(actions.openDialog).not.toHaveBeenCalled();
    act(() => coreStore.set({ busy: true }));
    act(() => {
      openReadyTab();
    });
    expect(actions.openDialog).not.toHaveBeenCalled();
    act(() => coreStore.set({ busy: false }));
    expect(actions.openDialog).toHaveBeenCalledWith('properties');
    expect(openStore.get().pendingHomeCommand).toBeNull();
  });

  it('says why a waiting tool cannot run on the document that was opened', () => {
    const { result } = mount();
    act(() => result.current.runTool('tools.unlock'));
    act(() => {
      openReadyTab();
    });
    expect(actions.openDialog).not.toHaveBeenCalled();
    expect(toastStore.get().toast?.text).toContain(t('cmd.reason.notProtected'));
    expect(openStore.get().pendingHomeCommand).toBeNull();
  });

  it('says that the document could not be read to a waiting tool that needs it, and lets the tool go', () => {
    const { result } = mount();
    act(() => result.current.runTool('file.export'));
    act(() => {
      const tab = openReadyTab();
      const error = new ToolError('internal', { engine: 'mupdf' });
      formInventoryRead({ tabId: tab.id, key: formInventoryKey(tab), error });
    });
    expect(toastStore.get().toast?.text).toContain(t('inspection.failed'));
    expect(openStore.get().pendingHomeCommand).toBeNull();
    act(() => {
      openReadyTab();
    });
    expect(actions.exportActive).not.toHaveBeenCalled();
  });

  it('does not carry a tool that waits for one document over to the next', () => {
    const { result } = mount();
    act(() => result.current.runTool('file.export'));
    act(() => {
      const tab = openReadyTab();
      formInventoryReading(tab);
    });
    expect(openStore.get().pendingHomeCommand).toBe('file.export');
    act(() => {
      openReadyTab();
    });
    expect(actions.exportActive).not.toHaveBeenCalled();
    expect(openStore.get().pendingHomeCommand).toBeNull();

    // The next tool waits for its own document.
    act(() => {
      for (const { id } of session.getSnapshot().tabs) session.closeTab(id);
    });
    act(() => result.current.runTool('file.export'));
    act(() => {
      openReadyTab();
    });
    expect(actions.exportActive).toHaveBeenCalledTimes(1);
  });

  it('runs a waiting tool on the document in front once every file of the pick is open', () => {
    const { result } = mount();
    act(() => result.current.runTool('file.export'));
    const queue = { tail: Promise.resolve(), fileCount: 2, notes: [], failures: [] };
    act(() => {
      openStore.set({ queue });
      formInventoryReading(openReadyTab());
    });
    act(() => {
      openReadyTab();
    });
    expect(actions.exportActive).not.toHaveBeenCalled();
    act(() => openStore.set({ queue: null }));
    expect(actions.exportActive).toHaveBeenCalledTimes(1);
  });

  it('knows a document without an XFA form once its forms are read', () => {
    const tab = openReadyTab();
    const { result } = mount();
    const fill = () => result.current.commands.find((item) => item.id === 'tools.xfa-fill');
    expect(fill()?.disabled).toBeFalsy();
    act(() => formInventoryRead({ tabId: tab.id, key: formInventoryKey(tab), fields: [], xfa: null }));
    expect([fill()?.disabled, fill()?.disabledReason]).toEqual([true, 'error.no-xfa.message']);
  });

  it('drops a waiting tool that has no such command', () => {
    const { result } = mount();
    act(() => openStore.set({ pendingHomeCommand: 'no.such.command' }));
    act(() => {
      openReadyTab();
    });
    expect(result.current.commands.length).toBeGreaterThan(0);
    expect(openStore.get().pendingHomeCommand).toBeNull();
  });

  it('removes the password by the way the document is protected', () => {
    const tab = openReadyTab();
    const { result } = mount();
    const unlock = () => result.current.commands.find((item) => item.id === 'tools.unlock');
    expect(unlock()?.disabled).toBe(true);

    const facts = factsStore.get().facts;
    if (facts === null) throw new Error('no facts');
    act(() => factsRead({ ...facts, security: { encrypted: true, permissions: [] } }));
    unlock()?.run();
    expect(actions.openDialog).toHaveBeenCalledWith('unlock');

    act(() => openStore.set({ lockedTabs: new Map([[tab.id, 'pw']]) }));
    expect(unlock()?.disabled).toBe(false);
    unlock()?.run();
    expect(actions.unlockActiveCopy).toHaveBeenCalledTimes(1);

    // Until the facts are read, whether the file is protected is not known.
    act(() => openStore.set({ lockedTabs: new Map() }));
    act(() => factsStore.set({ facts: null }));
    expect(unlock()?.disabled).toBe(false);
  });

  it('routes each command to the feature handler it names', () => {
    openReadyTab();
    const { result } = mount();
    const routes: readonly [string, string][] = [
      ['file.open', 'openViaPicker'],
      ['file.save', 'saveActive'],
      ['file.export', 'exportActive'],
      ['file.print', 'openPrint'],
      ['edit.delete-mark', 'deleteMarkSelection'],
      ['edit.select-all-marks', 'selectAllMarks'],
      ['view.snapshot', 'openSnapshotMenu'],
      ['tools.signature-simple', 'openSignature'],
      ['tools.image-add', 'pickImage'],
      ['tools.form-detect', 'startFormDetect'],
      ['tools.xfa-fill', 'openXfaForm'],
      ['help.shortcuts', 'showShortcuts'],
      ['settings.sensitive-session', 'toggleSensitiveSession'],
      ['settings.purge-document', 'purgeActiveDocument'],
      ['help.offline', 'checkOffline'],
      ['help.prepare-offline', 'prepareOfflinePackages'],
    ];
    for (const [id, handler] of routes) {
      actions[handler]?.mockClear();
      run(result, id);
      expect(actions[handler], id).toHaveBeenCalled();
    }
    run(result, 'edit.undo');
    run(result, 'edit.redo');
    expect(actions.stepHistoryNow?.mock.calls).toEqual([['undo'], ['redo']]);
    run(result, 'page.rotate-left');
    expect(actions.runPageAction).toHaveBeenCalled();
    run(result, 'page.extract');
    expect(actions.openDialog).toHaveBeenCalledWith('extract-pages');
  });
});
