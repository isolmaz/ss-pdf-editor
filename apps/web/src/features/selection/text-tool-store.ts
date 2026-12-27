/**
 * The text tool's state. The tool itself is **derived** from the core store's `canvasTool`
 * (`'text'` mounts the outlines); what is held here is what the page, the right panel and the strip
 * share: the working bytes the page model is read from, and the paragraph the user is typing in.
 */

import type { MessageKey } from 'pdf-shared';
import type { TextDraft, TextEditTarget } from 'pdf-ui/text-edit';
import { createStore, type Equality, useStore } from '../store';

/** A paragraph open for typing. */
export interface TextEdit {
  /** The document and the version of it the paragraph was read from. */
  readonly tabId: string;
  readonly workingId: string;
  readonly target: TextEditTarget;
  readonly draft: TextDraft;
  /** Where in the text the caret starts. */
  readonly caret: number;
}

export interface TextToolState {
  readonly edit: TextEdit | null;
  /** The draft is being written to the file. */
  readonly applying: boolean;
  /** Why the paragraph the user pointed at cannot be edited. */
  readonly refusal: MessageKey | null;
  /**
   * The working bytes the page model is read from. Materialised when the tool is armed rather
   * than on every render: `materializeBase` runs the engine's own deltas, which is real work,
   * and the model must describe the document as it is when the user points at a paragraph.
   */
  readonly bytes: Uint8Array | null;
}

/** The state a fresh page starts in: no paragraph open, no bytes frozen. */
export function initialTextToolState(): TextToolState {
  return { edit: null, applying: false, refusal: null, bytes: null };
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

/** The user pointed at a paragraph: it is open for typing. */
export function paragraphOpened(edit: TextEdit): void {
  textToolStore.set({ edit, refusal: null });
}

/** The user pointed at a paragraph that cannot be edited. */
export function paragraphRefused(refusal: MessageKey): void {
  textToolStore.set({ edit: null, refusal });
}

export function draftChanged(change: Partial<TextDraft>): void {
  textToolStore.set(({ edit }) =>
    edit === null ? {} : { edit: { ...edit, draft: { ...edit.draft, ...change } } },
  );
}

/** Leave the paragraph, and the reason another one could not be edited. */
export function paragraphClosed(): void {
  textToolStore.set({ edit: null, refusal: null });
}

/** The working bytes the tool was armed on, or `null` once it is not armed or they could not be read. */
export function textToolBytesFrozen(bytes: Uint8Array | null): void {
  textToolStore.set({ bytes });
}
