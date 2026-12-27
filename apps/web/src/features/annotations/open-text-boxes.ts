/**
 * The text box with words in it that is open on each document, by its tab: what the annotation layer
 * shows again when the document is back on screen, and what closing the document or the window would
 * lose. In memory only. Plain module state, like the engine handles (`core/handles.ts`): nothing on
 * screen depends on it, and the save and persistence code that reads it runs without React.
 */

import type { Translator } from 'pdf-shared';
import type { OpenTextBox } from 'pdf-ui/ui';

const boxes = new Map<string, OpenTextBox>();

export function openTextOf(tabId: string): OpenTextBox | null {
  return boxes.get(tabId) ?? null;
}

/** Remember the open box of a document; `null` forgets it. */
export function keepOpenText(tabId: string, box: OpenTextBox | null): void {
  if (box === null) boxes.delete(tabId);
  else boxes.set(tabId, box);
}

/**
 * What a command says when it cannot go on without the words of the open box. `shown`: the pages of
 * the document are on screen, and with them the message under a box whose text was refused.
 */
export function openTextNotice(tabId: string, shown: boolean, t: Translator): string {
  const box = openTextOf(tabId);
  return box === null || (shown && box.refused !== null)
    ? t('ann.freetext.unfinished')
    : t('ann.freetext.waiting', { page: box.pageIndex + 1 });
}
