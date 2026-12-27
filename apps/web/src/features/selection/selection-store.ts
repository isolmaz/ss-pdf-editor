/**
 * The common layer's selection: target keys across all four mark families, in the one identity
 * space `annotation-interaction.ts` builds. Nothing else may hold a "selected mark": a single id
 * string cannot tell session mark ids, engine storage keys and pdf.js annotation ids apart.
 */

import { createStore, type Equality, useStore } from '../store';

export interface SelectionState {
  /** The selected marks' keys. */
  readonly selectedKeys: readonly string[];
  /** A mark just written: selected as soon as the re-read inventory lists it. */
  readonly afterWrite: string | null;
  /** The link picked with the keyboard, until the control that follows it has the focus. */
  readonly linkToFocus: string | null;
  /** The note that was just placed, until the panel has opened the field for its words. */
  readonly noteToWrite: string | null;
}

const NONE: readonly string[] = [];

/** The state a fresh page starts in: nothing selected, nothing waiting to be. */
export function initialSelectionState(): SelectionState {
  return { selectedKeys: NONE, afterWrite: null, linkToFocus: null, noteToWrite: null };
}

export const selectionStore = createStore<SelectionState>(initialSelectionState());

/** The part of the selection a component reads (see `useStore` for the selector rules). */
export function useSelection<T>(selector: (state: SelectionState) => T, equality?: Equality<T>): T {
  return useStore(selectionStore, selector, equality);
}

/** The selection as it is now, for a handler (never a copy captured at render). */
export function selectedMarkKeys(): readonly string[] {
  return selectionStore.get().selectedKeys;
}

/** The marks the user (or a command) picked become the whole selection. */
export function selectMarks(keys: readonly string[]): void {
  selectionStore.set({ selectedKeys: keys });
}

/** A note was placed: it is the selection, and the panel asks for its words. */
export function writeNote(id: string, key: string): void {
  selectionStore.set({ selectedKeys: [key], noteToWrite: id });
}

/** The field for the words of the note is open. */
export function noteFieldOpened(): void {
  selectionStore.set({ noteToWrite: null });
}

/** The keyboard picked a link: it is the selection, and what follows it takes the focus. */
export function offerLink(key: string): void {
  selectionStore.set({ selectedKeys: [key], linkToFocus: key });
}

/** The control that follows the link has the focus. */
export function linkFocused(): void {
  selectionStore.set({ linkToFocus: null });
}

/** Nothing is selected. */
export function clearMarkSelection(): void {
  selectionStore.set({ selectedKeys: NONE });
}

/** Select `key` once the re-read inventory lists it (`settlePendingSelection`). */
export function selectAfterWrite(key: string): void {
  selectionStore.set({ afterWrite: key });
}

/** The mark waiting to be selected, if the inventory now lists it: it becomes the selection. */
export function settlePendingSelection(targets: readonly { readonly key: string }[]): void {
  const { afterWrite } = selectionStore.get();
  if (afterWrite === null || !targets.some((target) => target.key === afterWrite)) return;
  selectionStore.set({ afterWrite: null, selectedKeys: [afterWrite] });
}

/** Keep only the selected keys that still name a mark: a removal removes its own, an undo can bring others back. */
export function pruneSelection(targets: readonly { readonly key: string }[]): void {
  selectionStore.set((state) => {
    if (state.selectedKeys.length === 0) return {};
    const live = new Set(targets.map((target) => target.key));
    const kept = state.selectedKeys.filter((key) => live.has(key));
    return kept.length === state.selectedKeys.length ? {} : { selectedKeys: kept };
  });
}
