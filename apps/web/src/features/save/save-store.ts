/**
 * What the save path and the viewer share: the save lock, the viewer's imperative API, the
 * zoom and page the viewer reports, the close-document question, the file-changed question and
 * the layout counter.
 *
 * None of it is document data. The viewer API is what the shortcut layer, the dock panels and
 * the save handlers reach the engine's view through; a handler reads it with `currentViewer()`
 * **at call time**, and a component that has to re-render when it arrives reads `viewer` with
 * `useSave`.
 */

import type { ViewerApi } from 'pdf-ui/viewer';
import type { WriteVerification } from '../../operations';
import { createStore, type Equality, useStore } from '../store';

/**
 * The file an in-place Save stopped at: the tab, and the **file that changed**. The answer
 * "Overwrite" writes over exactly that file — not over whatever the tab's own handle is — so
 * a conflict found on a Save as destination can never turn into a write over the original.
 */
export interface SaveConflict {
  readonly tabId: string;
  readonly target: FileSystemFileHandle;
}

/** A saved or downloaded file: what was checked in it, and its size beside that of the file opened. */
export interface WrittenFile {
  readonly name: string;
  readonly verification: WriteVerification;
  readonly before: number;
  readonly after: number;
}

export interface SaveState {
  /**
   * A save or an export owns the document. Taken before its first `await` and released in its `finally`:
   * the file picker can stay open for minutes, and a second Save started meanwhile would run a
   * second preparation and a second write against the same document. The write is bound to its tab,
   * so going to another tab does not cancel it while this is held.
   */
  readonly saveLock: boolean;
  /** The viewer API of the document on screen, replaced with every document; `null` before one loads. */
  readonly viewer: ViewerApi | null;
  /** The scale the viewer reports. */
  readonly zoom: number;
  /** The page being read, 0-based. */
  readonly currentPage: number;
  /**
   * Counts the viewer's layout changes (zoom, fit-width on a resize, a spread change, a rewritten
   * document). The overlays measure the pages when they render, so a layout change needs one
   * render of the shell, and this counter is that render.
   */
  readonly layoutRevision: number;
  /** The tab the close-document question is about, or `null` while none is asked. */
  readonly closeRequest: string | null;
  /** What had the focus when the question opened: it gets the focus back when the question closes. */
  readonly closeTrigger: HTMLElement | null;
  /**
   * The file that changed on disk after it was opened (or last saved here), so a Save stopped:
   * the question "overwrite it, save as a new file, or cancel?" is about it. `null` while none
   * is asked.
   */
  readonly conflict: SaveConflict | null;
  /**
   * The state of each document its last download holds. A download is a copy: the document can stay
   * unsaved (`dirty`) after it, but its changes have left the editor.
   */
  readonly downloaded: ReadonlyMap<string, string>;
  /** The file written last, for the details of its message. */
  readonly written: WrittenFile | null;
}

export const initialSaveState = (): SaveState => ({
  saveLock: false,
  viewer: null,
  zoom: 1,
  currentPage: 0,
  layoutRevision: 0,
  closeRequest: null,
  closeTrigger: null,
  conflict: null,
  downloaded: new Map(),
  written: null,
});

export const saveStore = createStore<SaveState>(initialSaveState());

/** The part of the save state a component reads (see `useStore` for the selector rules). */
export function useSave<T>(selector: (state: SaveState) => T, equality?: Equality<T>): T {
  return useStore(saveStore, selector, equality);
}

/** The viewer API of the document on screen, for a handler. */
export function currentViewer(): ViewerApi | null {
  return saveStore.get().viewer;
}

/**
 * The viewer API as the `{ current }` reference the panels and hosts take. It is a view onto the
 * store, not a copy of it: `current` is read each time it is asked for.
 */
export const viewerRef: { readonly current: ViewerApi | null } = {
  get current() {
    return currentViewer();
  },
};

export function isSaveLocked(): boolean {
  return saveStore.get().saveLock;
}

/** A save took ownership of the document. */
export function saveLocked(): void {
  saveStore.set({ saveLock: true });
}

/** The save is over, on whichever path it ended. */
export function saveReleased(): void {
  saveStore.set({ saveLock: false });
}

export function fileWritten(written: WrittenFile): void {
  saveStore.set({ written });
}

/** A download of the document `tabId` in the state `stateId` left the editor. */
export function documentDownloaded(tabId: string, stateId: string): void {
  saveStore.set(({ downloaded }) => ({ downloaded: new Map(downloaded).set(tabId, stateId) }));
}

/** The viewer handed back its API for a document (or `null` as it went away). */
export function viewerChanged(viewer: ViewerApi | null): void {
  saveStore.set({ viewer });
}

export function zoomChanged(zoom: number): void {
  saveStore.set({ zoom });
}

/** Show page `page`, or the page `update` derives from the current one. */
export function setCurrentPage(page: number | ((current: number) => number)): void {
  saveStore.set((state) => ({ currentPage: typeof page === 'function' ? page(state.currentPage) : page }));
}

/** The viewer's layout changed: the overlays that measure the pages render again. */
export function layoutChanged(): void {
  saveStore.set((state) => ({ layoutRevision: state.layoutRevision + 1 }));
}

/** Ask whether to save `tabId` before it closes; `trigger` gets the focus back afterwards. */
export function closeRequested(tabId: string, trigger: HTMLElement | null): void {
  saveStore.set({ closeRequest: tabId, closeTrigger: trigger });
}

/** The close-document question is answered or dismissed. */
export function closeDismissed(): void {
  saveStore.set({ closeRequest: null });
}

/** A Save of `tabId` found `target` changed: ask what to do with it. */
export function conflictFound(tabId: string, target: FileSystemFileHandle): void {
  saveStore.set({ conflict: { tabId, target } });
}

/** The file-changed question is answered or dismissed. */
export function conflictResolved(): void {
  saveStore.set({ conflict: null });
}
