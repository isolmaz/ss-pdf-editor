// @vitest-environment happy-dom
/** The window's own surfaces: task, side panels, tool library, settings and the tab being renamed. */

import { act, renderHook } from '@testing-library/react';
import { SessionStore } from 'pdf-model';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { coreStore, initialCoreState, selectTool } from '../core/core-store';
import {
  closeLeftPanel,
  closeLibrary,
  closeRightPanel,
  closeSettings,
  followDocumentTask,
  initialShellState,
  leavePages,
  openLeftPanel,
  openLibrary,
  openRightPanel,
  openSettings,
  renameTab,
  rightPanelShown,
  setTask,
  shellStore,
  toggleLeftPanel,
  useShell,
} from './shell-store';

/** A window `width` em wide, for the queries the store asks. */
function windowOf(width: number): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: width < Number(/width < ([\d.]+)em/.exec(query)?.[1]),
  }));
}

beforeEach(() => {
  localStorage.clear();
  windowOf(90);
  coreStore.set(initialCoreState());
  shellStore.set(initialShellState());
});
afterEach(() => vi.unstubAllGlobals());

describe('the task', () => {
  it('puts the active tool and its panel away when another task is chosen, not when the same is', () => {
    setTask('annotate');
    selectTool('ink');
    openRightPanel('panel.comments');
    setTask('annotate');
    expect(coreStore.get().canvasTool).toBe('ink');
    expect(shellStore.get().rightPanel.command).toBe('panel.comments');
    setTask('protect');
    expect(shellStore.get().task).toBe('protect');
    expect(coreStore.get().canvasTool).toBe('select');
    expect(shellStore.get().rightPanel.command).toBeNull();
  });

  it('goes back from the page organiser to the task it was opened from', () => {
    setTask('fill');
    setTask('pages');
    leavePages();
    expect(shellStore.get().task).toBe('fill');
  });

  it('opens a document in edit and keeps the task of each document', () => {
    const session = new SessionStore();
    const stop = followDocumentTask(session);
    const open = (name: string) =>
      session.openDocument({ name, bytes: new Uint8Array([1]), sha256: name, pageCount: 1 });
    const first = open('a.pdf');
    setTask('annotate');
    const second = open('b.pdf');
    expect(shellStore.get().task).toBe('edit');
    setTask('pages');
    session.setActive(first.id);
    expect(shellStore.get().task).toBe('annotate');
    session.setActive(second.id);
    expect(shellStore.get().task).toBe('pages');
    leavePages();
    expect(shellStore.get().task).toBe('edit');
    stop();
  });
});

describe('the left panel', () => {
  it.each([
    [90, true],
    [60, false],
    [40, false],
  ])('starts in a %i em wide window: %s', (width, open) => {
    windowOf(width);
    expect(initialShellState().leftPanel.open).toBe(open);
  });

  it('remembers the choice, except in a compact window, where it covers the page', () => {
    closeLeftPanel();
    expect(initialShellState().leftPanel.open).toBe(false);
    windowOf(40);
    openLeftPanel();
    windowOf(90);
    expect(initialShellState().leftPanel.open).toBe(false);
    openLeftPanel();
    windowOf(60);
    expect(initialShellState().leftPanel.open).toBe(true);
    windowOf(40);
    expect(initialShellState().leftPanel.open).toBe(false);
  });

  it('opens on the view it is asked for, and on the last one otherwise', () => {
    openLeftPanel('layers');
    closeLeftPanel();
    openLeftPanel();
    expect(shellStore.get().leftPanel).toEqual({ open: true, view: 'layers' });
  });

  it('closes and opens with one key', () => {
    openLeftPanel('layers');
    toggleLeftPanel();
    expect(shellStore.get().leftPanel).toEqual({ open: false, view: 'layers' });
    toggleLeftPanel();
    expect(shellStore.get().leftPanel).toEqual({ open: true, view: 'layers' });
  });

  it('leaves the page organiser, which covers it, for a view or its key', () => {
    openLeftPanel('pages');
    for (const show of [() => openLeftPanel('outline'), toggleLeftPanel]) {
      setTask('annotate');
      setTask('pages');
      show();
      expect(shellStore.get().task).toBe('annotate');
      expect(shellStore.get().leftPanel).toEqual({ open: true, view: 'outline' });
    }
  });

  it('gives its place to the right panel only where one panel fits, and takes it back', () => {
    openLeftPanel('outline');
    rightPanelShown()();
    expect(shellStore.get().leftPanel.open).toBe(true);
    windowOf(60);
    const gone = rightPanelShown();
    expect(shellStore.get().leftPanel).toEqual({ open: false, view: 'outline' });
    expect(initialShellState().leftPanel.open).toBe(true);
    gone();
    expect(shellStore.get().leftPanel).toEqual({ open: true, view: 'outline' });
  });

  it('stays closed when the user opened and closed it beside the right panel', () => {
    openLeftPanel('pages');
    windowOf(60);
    const gone = rightPanelShown();
    toggleLeftPanel();
    toggleLeftPanel();
    gone();
    expect(shellStore.get().leftPanel.open).toBe(false);
  });
});

describe('the right panel', () => {
  it('shows the surface of the last command that opened it, until it is closed', () => {
    openRightPanel('tools.ocr');
    openRightPanel('panel.history');
    expect(shellStore.get().rightPanel.command).toBe('panel.history');
    closeRightPanel();
    expect(shellStore.get().rightPanel.command).toBeNull();
  });
});

describe('shell store', () => {
  it('opens and closes the tool library', () => {
    openLibrary();
    expect(shellStore.get().libraryOpen).toBe(true);
    closeLibrary();
    expect(shellStore.get().libraryOpen).toBe(false);
  });

  it('disarms the armed tool when the command or the keyboard summons the tool library', () => {
    selectTool('measure');
    openLibrary();
    expect(coreStore.get().canvasTool).toBe('select');
    expect(shellStore.get().libraryOpen).toBe(true);
  });

  it('keeps the place it was opened from when its shortcut opens it over itself', () => {
    const [opener, field] = [document.createElement('button'), document.createElement('input')];
    document.body.append(opener, field);
    opener.focus();
    openLibrary();
    field.focus();
    openLibrary();
    expect(shellStore.get().libraryTrigger).toBe(opener);
    document.body.replaceChildren();
  });

  it('opens and closes settings', () => {
    openSettings();
    expect(shellStore.get().settingsOpen).toBe(true);
    closeSettings();
    expect(shellStore.get().settingsOpen).toBe(false);
  });

  it('starts and stops renaming a tab, and a component hears it', () => {
    const { result } = renderHook(() => useShell((state) => state.renamingId));
    expect(result.current).toBeNull();
    act(() => renameTab('tab-1'));
    expect(result.current).toBe('tab-1');
    act(() => renameTab(null));
    expect(result.current).toBeNull();
  });
});
