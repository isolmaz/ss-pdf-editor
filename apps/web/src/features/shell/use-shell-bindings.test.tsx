// @vitest-environment happy-dom
/** The keyboard layer's actions: each reads the viewer, zoom, page and session when the key is pressed. */

import { renderHook } from '@testing-library/react';
import { SessionStore } from 'pdf-model';
import type { ViewerApi } from 'pdf-ui/viewer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ShellShortcuts } from '../../useShortcuts';
import { coreStore, initialCoreState, selectTool } from '../core/core-store';
import { initialMarksState, marksStore } from '../marks/marks-store';
import { readingStore } from '../reading/reading-store';
import { initialSaveState, saveStore, viewerChanged } from '../save/save-store';
import { initialSelectionState, selectionStore } from '../selection/selection-store';
import type { ShellActions } from './shell-actions';
import { initialShellState, openRightPanel, setTask, shellStore } from './shell-store';
import { useShellBindings } from './use-shell-bindings';

const gate = vi.hoisted(() => ({ editing: true }));
vi.mock('../core/document', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../core/document')>()),
  canEdit: () => gate.editing,
}));
const captured = vi.hoisted(() => ({ shortcuts: null as unknown as ShellShortcuts }));
vi.mock('../../useShortcuts', () => ({
  useShellShortcuts: (shortcuts: ShellShortcuts) => {
    captured.shortcuts = shortcuts;
  },
}));

let session: SessionStore;
let actions: Record<string, ReturnType<typeof vi.fn>>;
let viewer: { setZoom: ReturnType<typeof vi.fn>; goToPage: ReturnType<typeof vi.fn> };

function mount() {
  renderHook(() => useShellBindings({ session, actions: actions as unknown as ShellActions }));
  return captured.shortcuts;
}

beforeEach(() => {
  coreStore.set(initialCoreState());
  saveStore.set(initialSaveState());
  shellStore.set(initialShellState());
  session = new SessionStore();
  gate.editing = true;
  viewer = { setZoom: vi.fn(), goToPage: vi.fn() };
  actions = {
    openViaPicker: vi.fn(async () => undefined),
    saveActive: vi.fn(async () => true),
    exportActive: vi.fn(async () => undefined),
    deleteMarkSelection: vi.fn(() => true),
    openPrint: vi.fn(),
    stepHistoryNow: vi.fn(() => true),
    openDialog: vi.fn(),
    selectAllMarks: vi.fn(() => true),
  };
});

afterEach(() => document.body.replaceChildren());

describe('shell bindings', () => {
  it('hands the file, history and mark actions to the matching key', () => {
    const shortcuts = mount();
    shortcuts.open();
    shortcuts.save();
    shortcuts.print();
    shortcuts.undo();
    shortcuts.redo();
    shortcuts.documentProperties();
    expect(actions.openViaPicker).toHaveBeenCalledTimes(1);
    expect(actions.saveActive).toHaveBeenCalledTimes(1);
    expect(actions.openPrint).toHaveBeenCalledTimes(1);
    expect(actions.stepHistoryNow).toHaveBeenNthCalledWith(1, 'undo');
    expect(actions.stepHistoryNow).toHaveBeenNthCalledWith(2, 'redo');
    expect(actions.openDialog).toHaveBeenCalledWith('properties');
    expect(shortcuts.deleteSelection?.()).toBe(true);
    expect(shortcuts.selectAllMarks?.()).toBe(true);
  });

  it('exports like the menu item that shows its shortcut: a download, with no question first', () => {
    mount().exportDocument();
    expect(actions.exportActive).toHaveBeenCalledExactlyOnceWith();
  });

  it('leaves the page organiser for reading mode, which it would cover', () => {
    setTask('annotate');
    setTask('pages');
    const { reading } = readingStore.get();
    mount().reading();
    expect(shellStore.get().task).toBe('annotate');
    expect(readingStore.get().reading).toBe(!reading);
    readingStore.set({ reading });
  });

  it('zooms from the zoom the viewer reports now, within the allowed range', () => {
    viewerChanged(viewer as unknown as ViewerApi);
    const shortcuts = mount();
    saveStore.set({ zoom: 1 });
    shortcuts.zoomIn();
    saveStore.set({ zoom: 4 });
    shortcuts.zoomIn();
    saveStore.set({ zoom: 1 });
    shortcuts.zoomOut();
    saveStore.set({ zoom: 0.25 });
    shortcuts.zoomOut();
    shortcuts.zoomReset();
    shortcuts.fitWidth();
    expect(viewer.setZoom.mock.calls).toEqual([[1.1], [4], [0.9], [0.25], [1], ['page-width']]);
  });

  it('walks pages from the page the viewer reports now', () => {
    viewerChanged(viewer as unknown as ViewerApi);
    const shortcuts = mount();
    saveStore.set({ currentPage: 3 });
    shortcuts.nextPage();
    shortcuts.previousPage();
    shortcuts.firstPage();
    expect(viewer.goToPage.mock.calls).toEqual([[4], [2], [0]]);
  });

  it('declines the page keys for as long as a presentation is on, and answers them again after', () => {
    viewerChanged(viewer as unknown as ViewerApi);
    const container = document.createElement('div');
    const strip = document.createElement('div');
    strip.className = 'pdfViewer';
    strip.setAttribute('data-active-viewer', '');
    container.append(strip);
    document.body.append(container);
    container.classList.add('pdfPresentationMode');
    session.openDocument({ name: 'a.pdf', bytes: new Uint8Array([1]), sha256: 'a', pageCount: 5 });
    const shortcuts = mount();
    expect([
      shortcuts.nextPage(),
      shortcuts.previousPage(),
      shortcuts.firstPage(),
      shortcuts.lastPage(),
    ]).toEqual([false, false, false, false]);
    expect(viewer.goToPage).not.toHaveBeenCalled();
    container.classList.remove('pdfPresentationMode');
    expect(shortcuts.lastPage()).toBeUndefined();
    expect(viewer.goToPage.mock.calls).toEqual([[4]]);
  });

  it('goes to the last page of the active document, or the first with none', () => {
    viewerChanged(viewer as unknown as ViewerApi);
    const shortcuts = mount();
    shortcuts.lastPage();
    session.openDocument({ name: 'a.pdf', bytes: new Uint8Array([1]), sha256: 'a', pageCount: 5 });
    shortcuts.lastPage();
    expect(viewer.goToPage.mock.calls).toEqual([[0], [4]]);
  });

  it('does nothing to the viewer when no document is shown', () => {
    const shortcuts = mount();
    shortcuts.zoomIn();
    shortcuts.zoomOut();
    shortcuts.zoomReset();
    shortcuts.fitWidth();
    shortcuts.nextPage();
    shortcuts.previousPage();
    shortcuts.firstPage();
    shortcuts.lastPage();
    expect(viewer.setZoom).not.toHaveBeenCalled();
    expect(viewer.goToPage).not.toHaveBeenCalled();
  });

  it('summons the tool library with no tool armed under it, and toggles the panels and reading mode', () => {
    selectTool('measure');
    const shortcuts = mount();
    shortcuts.library();
    expect(shellStore.get().libraryOpen).toBe(true);
    expect(coreStore.get().canvasTool).toBe('select');
    const left = shellStore.get().leftPanel.open;
    shortcuts.toggleLeftDock();
    expect(shellStore.get().leftPanel.open).toBe(!left);
    shortcuts.toggleRightDock();
    expect(shellStore.get().rightPanel.command).toBe('panel.comments');
    const reading = readingStore.get().reading;
    shortcuts.reading();
    expect(readingStore.get().reading).toBe(!reading);
  });

  it('arms the tool a letter names when a document is open, and puts it away on the next press', () => {
    session.openDocument({ name: 'a.pdf', bytes: new Uint8Array([1]), sha256: 'a', pageCount: 5 });
    const shortcuts = mount();
    expect(shortcuts.armTool('ink')).toBe(true);
    expect(coreStore.get().canvasTool).toBe('ink');
    expect(shortcuts.armTool('ink')).toBe(true);
    expect(coreStore.get().canvasTool).toBe('select');
    shortcuts.armTool('markup');
    expect(coreStore.get().canvasTool).toBe('highlight');
  });

  it('brings the task of the tool on screen with its letter', () => {
    session.openDocument({ name: 'a.pdf', bytes: new Uint8Array([1]), sha256: 'a', pageCount: 5 });
    const shortcuts = mount();
    const tasks = (['ink', 'text', 'redact', 'measure', 'link', 'markup'] as const).map((tool) => {
      shortcuts.armTool(tool);
      return [tool === 'markup' ? 'highlight' : tool, shellStore.get().task, coreStore.get().canvasTool];
    });
    expect(tasks.map(([, task]) => task)).toEqual([
      'annotate',
      'edit',
      'protect',
      'annotate',
      'edit',
      'annotate',
    ]);
    expect(tasks.map(([tool, , armed]) => tool === armed)).toEqual(tasks.map(() => true));
    // Panning belongs to every task.
    shortcuts.armTool('hand');
    expect(shellStore.get().task).toBe('annotate');
  });

  it('leaves the panel of another tool when a letter starts one', () => {
    session.openDocument({ name: 'a.pdf', bytes: new Uint8Array([1]), sha256: 'a', pageCount: 5 });
    setTask('annotate');
    openRightPanel('panel.comments');
    mount().armTool('ink');
    expect(shellStore.get().rightPanel.command).toBeNull();
  });

  it('declines select and hand in the page organiser, where neither has a button', () => {
    session.openDocument({ name: 'a.pdf', bytes: new Uint8Array([1]), sha256: 'a', pageCount: 5 });
    setTask('pages');
    const shortcuts = mount();
    expect([shortcuts.armTool('select'), shortcuts.armTool('hand')]).toEqual([false, false]);
    expect(shortcuts.armTool('note')).toBe(true);
    expect(shellStore.get().task).toBe('annotate');
  });

  it('shows the task of the panel a chord opens', () => {
    const shortcuts = mount();
    shortcuts.documentProperties();
    expect(shellStore.get().task).toBe('document');
    shortcuts.findReplace?.();
    expect(shellStore.get().task).toBe('edit');
  });

  it('moves the selected marks with an arrow, but not under the page organiser, which covers them', () => {
    const page = { x: 0, y: 0, width: 600, height: 800 };
    viewerChanged({
      pageGeometry: () => ({ ...page, rotation: 0 }),
      pageRect: () => page,
      containerRect: () => page,
    } as unknown as ViewerApi);
    marksStore.set({
      ...initialMarksState(),
      targets: [
        { key: 'k', family: 'annotation', id: 'a', pageIndex: 0, boxes: [[0, 0, 1, 1]], label: 'Note' },
      ],
    });
    const transformTargets = vi.fn(() => true);
    actions.transformTargets = transformTargets;
    const { nudgeSelection } = mount();
    setTask('pages');
    selectionStore.set({ ...initialSelectionState(), selectedKeys: ['k'] });
    expect(nudgeSelection?.('right')).toBe(false);
    expect(transformTargets).not.toHaveBeenCalled();
    setTask('annotate');
    selectionStore.set({ selectedKeys: ['k'] });
    expect(nudgeSelection?.('right')).toBe(true);
    expect(transformTargets).toHaveBeenCalledExactlyOnceWith(['k'], { dx: 5, dy: 0, rotation: 0 });
  });

  it('declines a tool letter with no document open', () => {
    expect(mount().armTool('select')).toBe(false);
    expect(mount().armTool('ink')).toBe(false);
    expect(coreStore.get().canvasTool).toBe('select');
  });

  it('declines the tools that write while the document cannot be edited, but not select and hand', () => {
    session.openDocument({ name: 'a.pdf', bytes: new Uint8Array([1]), sha256: 'a', pageCount: 5 });
    const shortcuts = mount();
    gate.editing = false;
    expect(shortcuts.armTool('ink')).toBe(false);
    expect(shortcuts.armTool('markup')).toBe(false);
    expect(coreStore.get().canvasTool).toBe('select');
    expect(shortcuts.armTool('hand')).toBe(true);
    expect(coreStore.get().canvasTool).toBe('hand');
    expect(shortcuts.armTool('select')).toBe(true);
    expect(coreStore.get().canvasTool).toBe('select');
  });

  it('declines find and replace unless editing is allowed when the key is pressed', () => {
    const shortcuts = mount();
    gate.editing = false;
    expect(shortcuts.findReplace?.()).toBe(false);
    expect(actions.openDialog).not.toHaveBeenCalled();
    gate.editing = true;
    expect(shortcuts.findReplace?.()).toBe(true);
    expect(actions.openDialog).toHaveBeenCalledWith('find-replace');
  });
});
