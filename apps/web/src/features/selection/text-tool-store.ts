/**
 * The text tool's state. The tool itself is **derived** from the core store's `canvasTool`
 * (`'text'` mounts the outlines); what is held here is what the page, the right panel and the strip
 * share: the working bytes the page model is read from, and the paragraph the user is typing in.
 */

import type { MessageKey } from 'pdf-shared';
import type { TextDraft, TextEditTarget } from 'pdf-ui/text-edit';
import { forgetSettled } from '../core/toast-store';
import { createStore, type Equality, useStore } from '../store';

/** A paragraph open for typing. */
export interface TextEdit {
  readonly tabId: string;
  /** The bytes of the document the paragraph was read from (`workingBytesKey`). A mark or a form value leaves them as they are. */
  readonly version: string;
  readonly target: TextEditTarget;
  readonly draft: TextDraft;
  /** Where in the text the caret starts. */
  readonly caret: number;
}

export type TextEditsByTab = Readonly<Record<string, TextEdit>>;

export interface TextToolState {
  readonly edit: TextEdit | null;
  /** The draft is being written to the file. */
  readonly applying: boolean;
  /** Why the paragraph the user pointed at cannot be edited. */
  readonly refusal: MessageKey | null;
  /**
   * What was typed and is in no field now, by document: it is on its way into a document that is behind
   * another one, or waits because its document could not take it or has no such paragraph any more.
   */
  readonly waiting: TextEditsByTab;
  /** What was left without being applied, by document, until the next edit of that document. */
  readonly discarded: TextEditsByTab;
  /**
   * The working bytes the page model is read from. Materialised when the tool is armed rather
   * than on every render: `materializeBase` runs the engine's own deltas, which is real work,
   * and the model must describe the document as it is when the user points at a paragraph.
   */
  readonly bytes: Uint8Array | null;
  /** What `bytes` were made from (`workingBytesKey`): the paragraphs outlined on the page are of this version. */
  readonly bytesVersion: string | null;
}

/** The state a fresh page starts in: no paragraph open, no bytes frozen. */
export function initialTextToolState(): TextToolState {
  return {
    edit: null,
    applying: false,
    refusal: null,
    waiting: {},
    discarded: {},
    bytes: null,
    bytesVersion: null,
  };
}

export const textToolStore = createStore<TextToolState>(initialTextToolState());

/** The part of the text tool's state a component reads (see `useStore` for the selector rules). */
export function useTextTool<T>(selector: (state: TextToolState) => T, equality?: Equality<T>): T {
  return useStore(textToolStore, selector, equality);
}

/** The paragraph as the file has it. */
export function draftOf({ block }: TextEditTarget): TextDraft {
  const { fontSize, leading, color } = block.style;
  return { text: block.text, align: block.align, fontSize, leading, font: 'auto', color, hyphenate: false };
}

/** Whether applying `edit` would change the paragraph. */
export function isChanged({ target, draft }: TextEdit): boolean {
  const own = draftOf(target);
  return (
    draft.text.trim() !== own.text.trim() ||
    (['align', 'fontSize', 'leading', 'font', 'color', 'hyphenate'] as const).some(
      (setting) => draft[setting] !== own[setting],
    )
  );
}

/** Whether closing document `tabId` would lose text typed in a paragraph. */
export function holdsTypedText(tabId: string): boolean {
  const { edit, waiting } = textToolStore.get();
  return waiting[tabId] !== undefined || (edit?.tabId === tabId && isChanged(edit));
}

/** The user pointed at a paragraph: it is open for typing. */
export function paragraphOpened(edit: TextEdit): void {
  textToolStore.set({ edit, refusal: null });
  forgetSettled();
}

/** The user pointed at a paragraph that cannot be edited. */
export function paragraphRefused(refusal: MessageKey): void {
  textToolStore.set({ edit: null, refusal });
  forgetSettled();
}

export function draftChanged(change: Partial<TextDraft>): void {
  textToolStore.set(({ edit }) =>
    edit === null ? {} : { edit: { ...edit, draft: { ...edit.draft, ...change } } },
  );
}

/** The paragraph of `from` is where `to` says in the document as it is now; what is typed goes on. */
export function paragraphMoved(from: TextEdit, to: TextEdit): void {
  textToolStore.set(({ edit }) =>
    edit?.target === from.target ? { edit: { ...edit, version: to.version, target: to.target } } : {},
  );
}

/** Leave the paragraph, and the reason another one could not be edited. */
export function paragraphClosed(): void {
  textToolStore.set({ edit: null, refusal: null });
  forgetSettled();
}

const without = (edits: TextEditsByTab, tabId: string): TextEditsByTab =>
  Object.fromEntries(Object.entries(edits).filter(([id]) => id !== tabId));

/** The field of `edit` closes and its text waits for its document. */
export function editWaits(edit: TextEdit): void {
  textToolStore.set(({ waiting }) => ({
    edit: null,
    refusal: null,
    waiting: { ...waiting, [edit.tabId]: edit },
  }));
  forgetSettled();
}

export function waitingOver(tabId: string): void {
  textToolStore.set(({ waiting }) => ({ waiting: without(waiting, tabId) }));
  forgetSettled();
}

export function editDiscarded(edit: TextEdit): void {
  textToolStore.set(({ discarded }) => ({ discarded: { ...discarded, [edit.tabId]: edit } }));
}

export function discardedForgotten(tabId: string): void {
  textToolStore.set(({ discarded }) => ({ discarded: without(discarded, tabId) }));
}

/** The working bytes the tool was armed on, or `null` once it is not armed or they could not be read. */
export function textToolBytesFrozen(bytes: Uint8Array | null, bytesVersion: string | null = null): void {
  textToolStore.set({ bytes, bytesVersion });
}
