/**
 * The words a document's applied redactions removed, and the words under the marks that wait.
 *
 * The audit's question is "does this file still carry what was erased", and the marks
 * themselves cannot answer it: a `RedactRect` is geometry, and the words under it are
 * gone from the working bytes the moment the redaction lands. So they are read once,
 * from the bytes the redaction ran on, and kept per tab until the tab is closed.
 */

import { createStore, useStore } from '../store';

export interface RedactionState {
  /** The erased words by tab id. Replaced, never mutated. */
  readonly erased: ReadonlyMap<string, readonly string[]>;
  /** The words under each waiting mark, by tab and mark id, as the page showed them when it was drawn. */
  readonly marked: ReadonlyMap<string, ReadonlyMap<string, string>>;
}

/** The state a fresh page starts in. */
export function initialRedactionState(): RedactionState {
  return { erased: new Map(), marked: new Map() };
}

export const redactionStore = createStore<RedactionState>(initialRedactionState());

/** A redaction on `tabId` removed `terms`: they join what was erased before; none changes nothing. */
export function redactedWordsRead(tabId: string, terms: readonly string[]): void {
  if (terms.length === 0) return;
  redactionStore.set((state) => ({
    erased: new Map(state.erased).set(tabId, [...new Set([...(state.erased.get(tabId) ?? []), ...terms])]),
  }));
}

/** The tab is closed: neither what its redactions erased nor what its marks cover is asked about again. */
export function redactedWordsForgotten(tabId: string): void {
  redactionStore.set((state) => {
    if (!state.erased.has(tabId) && !state.marked.has(tabId)) return {};
    const erased = new Map(state.erased);
    const marked = new Map(state.marked);
    erased.delete(tabId);
    marked.delete(tabId);
    return { erased, marked };
  });
}

/** The words `tabId`'s applied redactions removed. */
export function erasedWordsOf(tabId: string): readonly string[] {
  return redactionStore.get().erased.get(tabId) ?? [];
}

/** Mark `id` of `tabId` was drawn over `words`. They name it in the list of marks and go nowhere else. */
export function markedWordsRead(tabId: string, id: string, words: string): void {
  if (words === '') return;
  redactionStore.set((state) => ({
    marked: new Map(state.marked).set(tabId, new Map(state.marked.get(tabId)).set(id, words)),
  }));
}

export function useMarkedWords(tabId: string): ReadonlyMap<string, string> | undefined {
  return useStore(redactionStore, (state) => state.marked.get(tabId));
}
