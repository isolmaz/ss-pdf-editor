// @vitest-environment happy-dom
/** The window's own surfaces: tool library, settings and the tab being renamed. */

import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { coreStore, initialCoreState, selectTool } from '../core/core-store';
import {
  closeLibrary,
  closeSettings,
  initialShellState,
  openLibrary,
  openSettings,
  renameTab,
  shellStore,
  useShell,
} from './shell-store';

beforeEach(() => {
  coreStore.set(initialCoreState());
  shellStore.set(initialShellState());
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
