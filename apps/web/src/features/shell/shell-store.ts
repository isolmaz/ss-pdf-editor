/**
 * The window's own surfaces: the tool library, the settings dialog and the tab being renamed.
 * None of it is document data.
 */

import { selectTool } from '../core/core-store';
import { createStore, type Equality, useStore } from '../store';

export interface ShellState {
  /** The tool library is open. */
  readonly libraryOpen: boolean;
  /** What had the focus when the library opened: where the user is once it closes. */
  readonly libraryTrigger: HTMLElement | null;
  /** Language, theme, interface mode, privacy and offline preferences — one dialog. */
  readonly settingsOpen: boolean;
  /** The tab whose name is being edited in the header, or `null`. */
  readonly renamingId: string | null;
}

export const initialShellState = (): ShellState => ({
  libraryOpen: false,
  libraryTrigger: null,
  settingsOpen: false,
  renamingId: null,
});

export const shellStore = createStore<ShellState>(initialShellState());

/** The part of the shell state a component reads (see `useStore` for the selector rules). */
export function useShell<T>(selector: (state: ShellState) => T, equality?: Equality<T>): T {
  return useStore(shellStore, selector, equality);
}

/**
 * Open the tool library. The armed tool is put away first, so that the tool chosen in it always
 * starts, also when it is the one that was armed.
 */
export function openLibrary(): void {
  // Opened over itself (its own shortcut), it keeps the place it was opened from.
  if (shellStore.get().libraryOpen) return;
  selectTool('select');
  shellStore.set({ libraryOpen: true, libraryTrigger: document.activeElement as HTMLElement });
}

export function closeLibrary(): void {
  shellStore.set({ libraryOpen: false });
}

export function openSettings(): void {
  shellStore.set({ settingsOpen: true });
}

export function closeSettings(): void {
  shellStore.set({ settingsOpen: false });
}

/** Start editing the name of tab `id` (`null` stops). */
export function renameTab(id: string | null): void {
  shellStore.set({ renamingId: id });
}
