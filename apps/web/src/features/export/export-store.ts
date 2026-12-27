/**
 * The context menu on the canvas, with the place it was opened at. It is not document data — it
 * belongs to the window, so a tab switch leaves it alone.
 */

import { createStore, type Equality, useStore } from '../store';

/** Where the context menu opened, and what the browser had selected when it did. */
export interface ContextMenuAnchor {
  readonly x: number;
  readonly y: number;
  /** The page the menu was opened on, `null` beside the pages. */
  readonly pageIndex: number | null;
  readonly hasSelection: boolean;
  readonly selectedText?: string;
}

export interface ExportState {
  /** The open context menu, or `null` when there is none. */
  readonly contextMenu: ContextMenuAnchor | null;
}

export const initialExportState = (): ExportState => ({ contextMenu: null });

export const exportStore = createStore<ExportState>(initialExportState());

/** The part of the export state a component reads (see `useStore` for the selector rules). */
export function useExport<T>(selector: (state: ExportState) => T, equality?: Equality<T>): T {
  return useStore(exportStore, selector, equality);
}

export function openContextMenu(anchor: ContextMenuAnchor): void {
  exportStore.set({ contextMenu: anchor });
}

export function closeContextMenu(): void {
  exportStore.set({ contextMenu: null });
}
