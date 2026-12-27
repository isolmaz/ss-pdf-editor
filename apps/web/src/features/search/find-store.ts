/**
 * The search for words in the open document: what the field in the top bar holds and what the viewer
 * found for it. The search itself is the viewer's (`pdf-ui/viewer`); every surface that starts, steps
 * or ends one does it here, so the field, the marks on the page and the result list agree.
 */

import type { FindReport } from 'pdf-ui/viewer';
import { currentViewer } from '../save/save-store';
import { leavePages } from '../shell/shell-store';
import { createStore, type Equality, useStore } from '../store';

/** How long typing pauses before the document is searched. */
export const FIND_DELAY_MS = 150;

export interface FindState extends FindReport {
  readonly open: boolean;
  readonly query: string;
  /** Counts the requests to type in the field: a second Ctrl+F selects what it holds. */
  readonly focusRequests: number;
}

export const initialFindState = (): FindState => ({
  open: false,
  query: '',
  focusRequests: 0,
  status: 'idle',
  matches: 0,
  current: 0,
});

export const findStore = createStore<FindState>(initialFindState());

/** The part of the search a component reads (see `useStore` for the selector rules). */
export function useFind<T>(selector: (state: FindState) => T, equality?: Equality<T>): T {
  return useStore(findStore, selector, equality);
}

let pause: ReturnType<typeof setTimeout> | undefined;

function search(occurrence = 0): void {
  clearTimeout(pause);
  const { query } = findStore.get();
  if (query.trim() === '') return;
  leavePages();
  currentViewer()?.find(query, occurrence);
}

/** Show the search and put the caret in its field. The matches are on the pages, so the organiser is left. */
export function openFind(): void {
  leavePages();
  findStore.set((state) => ({ open: true, focusRequests: state.focusRequests + 1 }));
}

/** Show the search without moving the focus: the field already has it. */
export function showFind(): void {
  findStore.set({ open: true });
}

/** End the search and drop its marks. `false` when none was open. */
export function closeFind(): boolean {
  if (!findStore.get().open) return false;
  clearTimeout(pause);
  findStore.set(({ focusRequests }) => ({ ...initialFindState(), focusRequests }));
  currentViewer()?.stopFind();
  return true;
}

/** The text in the field changed: search for it once the typing pauses. */
export function typeFindQuery(query: string): void {
  clearTimeout(pause);
  findStore.set({ query, status: 'idle', matches: 0, current: 0 });
  if (query.trim() === '') currentViewer()?.stopFind();
  else pause = setTimeout(search, FIND_DELAY_MS);
}

/** Go to the next match, or the previous one; a text that has not been searched yet is searched. */
export function stepFind(previous: boolean): void {
  const { status, matches } = findStore.get();
  if (status === 'idle') search();
  else if (matches > 0) {
    leavePages();
    currentViewer()?.findAgain(previous);
  }
}

/** Search for `query` and select match number `occurrence` (0-based) of the page on screen. */
export function findInDocument(query: string, occurrence = 0): void {
  findStore.set({ open: true, query, status: 'idle', matches: 0, current: 0 });
  search(occurrence);
}

/**
 * Another document, or another version of it, is on screen: the count and the marks were the last one's.
 * The query stays, and the next step searches the new one for it.
 */
export function searchedDocumentLeft(): void {
  clearTimeout(pause);
  findStore.set({ status: 'idle', matches: 0, current: 0 });
}

/** The viewer says how the search goes. A report that comes after the words are gone is about nothing. */
export function findReported({ status, matches, current }: FindReport): void {
  const { open, query } = findStore.get();
  if (open && query.trim() !== '') findStore.set({ status, matches, current });
}
