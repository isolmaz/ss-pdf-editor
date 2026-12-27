/**
 * The text box being typed on the page: whose it is, and what a command does about it.
 *
 * Its words become a mark when the box loses the focus. Until then, and while the page cannot take
 * them, they belong to the document they are typed in and to memory only: the layer that shows the
 * box goes with every change of the document on screen, and shows the box again when it is back
 * (`open-text-boxes.ts`).
 *
 * A shortcut runs while the caret is still in the box, so a command that must have the words commits
 * them first (`afterOpenText`): save, download, print and snapshot, the comments as a file, closing,
 * an operation dialog (signing is one), page actions, undo and redo. What only reads or changes the
 * document beside the page (its layers, attachments, form fields and file annotations) runs without
 * them, and the box stays.
 */

import type { SessionStore } from 'pdf-model';
import type { Translator } from 'pdf-shared';
import type { OpenText } from 'pdf-ui/ui';
import { createRef } from 'react';
import { showProblem } from '../core/toast-store';
import { openTextOf } from './open-text-boxes';

/** The box of the annotation layer on screen (`ViewerArea`). */
export const openText = createRef<OpenText>();

/** Put the words being typed on the page; whether none are left beside it. */
function settled(session: SessionStore): boolean {
  if (openText.current !== null) return openText.current.commit();
  // The pages are not on screen (yet), and neither is the box.
  const { active } = session;
  return active === null || openTextOf(active.id) === null;
}

/**
 * `run`, once what is being typed is on the page. Text the page cannot take stays in its box: the
 * reader is told, `run` does not happen and the answer is `refused`.
 */
export function afterOpenText<Args extends readonly unknown[], Result>(
  { session, t }: { readonly session: SessionStore; readonly t: Translator },
  run: (...args: Args) => Result,
  refused: Result,
): (...args: Args) => Result {
  return (...args) => {
    if (settled(session)) return run(...args);
    showProblem(t('ann.freetext.unfinished'));
    return refused;
  };
}
