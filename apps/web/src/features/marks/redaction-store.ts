/**
 * The words a document's applied redactions removed, the words under the marks that wait, and how
 * the user wants the waiting ones erased.
 *
 * The audit's question is "does this file still carry what was erased", and the marks
 * themselves cannot answer it: a `RedactRect` is geometry, and the words under it are
 * gone from the working bytes the moment the redaction lands. So they are read once,
 * from the bytes the redaction ran on, and kept per tab until the tab is closed.
 */

import type { RedactRect } from 'pdf-core';
import type { RedactionChoices } from 'pdf-ui/panels';
import { createStore, useStore } from '../store';

/** What the page showed under a mark. It is true of that area only: a mark that is moved or resized covers other words. */
interface MarkedWords {
  readonly area: RedactRect;
  readonly words: string;
}

export interface RedactionState {
  /** The erased words by tab id. Replaced, never mutated. */
  readonly erased: ReadonlyMap<string, readonly string[]>;
  /** The words under each waiting mark, by tab and mark id, with the area they were read from. */
  readonly marked: ReadonlyMap<string, ReadonlyMap<string, MarkedWords>>;
  /** What was chosen for each tab's redaction; a tab without an entry has the defaults. */
  readonly choices: ReadonlyMap<string, RedactionChoices>;
}

/** What a document's redaction does until something else is chosen: the operation's own defaults. */
export const DEFAULT_REDACTION_CHOICES: RedactionChoices = { imageMethod: 'pixels', clean: [] };

/** The state a fresh page starts in. */
export function initialRedactionState(): RedactionState {
  return { erased: new Map(), marked: new Map(), choices: new Map() };
}

export const redactionStore = createStore<RedactionState>(initialRedactionState());

/** A redaction on `tabId` removed `terms`: they join what was erased before; none changes nothing. */
export function redactedWordsRead(tabId: string, terms: readonly string[]): void {
  if (terms.length === 0) return;
  redactionStore.set((state) => ({
    erased: new Map(state.erased).set(tabId, [...new Set([...(state.erased.get(tabId) ?? []), ...terms])]),
  }));
}

/** The tab is closed: what its redactions erased, what its marks cover and how they were to be erased go with it. */
export function redactedWordsForgotten(tabId: string): void {
  redactionStore.set((state) => {
    if (!state.erased.has(tabId) && !state.marked.has(tabId) && !state.choices.has(tabId)) return {};
    const erased = new Map(state.erased);
    const marked = new Map(state.marked);
    const choices = new Map(state.choices);
    erased.delete(tabId);
    marked.delete(tabId);
    choices.delete(tabId);
    return { erased, marked, choices };
  });
}

/** The words `tabId`'s applied redactions removed. */
export function erasedWordsOf(tabId: string): readonly string[] {
  return redactionStore.get().erased.get(tabId) ?? [];
}

/** Mark `id` of `tabId` covers `words` at `area`. They name it in the list of marks and go nowhere else. */
export function markedWordsRead(tabId: string, id: string, area: RedactRect, words: string): void {
  if (words === '') return;
  redactionStore.set((state) => ({
    marked: new Map(state.marked).set(tabId, new Map(state.marked.get(tabId)).set(id, { area, words })),
  }));
}

export function useMarkedWords(tabId: string): ReadonlyMap<string, MarkedWords> | undefined {
  return useStore(redactionStore, (state) => state.marked.get(tabId));
}

/** The words read at exactly this area; `undefined` when none were, or the mark has changed since. */
export function wordsAt(read: MarkedWords | undefined, area: RedactRect): string | undefined {
  return read !== undefined &&
    read.area.pageIndex === area.pageIndex &&
    read.area.rect.every((side, at) => side === area.rect[at])
    ? read.words
    : undefined;
}

/**
 * How `tabId`'s marks are to be erased. Kept until the tab is closed, past an erasure too: undoing
 * one brings its marks back, and erasing them again must not do less than was asked for.
 */
export function redactionChoicesChanged(tabId: string, choices: RedactionChoices): void {
  redactionStore.set((state) => ({ choices: new Map(state.choices).set(tabId, choices) }));
}

export function redactionChoicesOf(tabId: string): RedactionChoices {
  return redactionStore.get().choices.get(tabId) ?? DEFAULT_REDACTION_CHOICES;
}

export function useRedactionChoices(tabId: string): RedactionChoices {
  return useStore(redactionStore, (state) => state.choices.get(tabId) ?? DEFAULT_REDACTION_CHOICES);
}
