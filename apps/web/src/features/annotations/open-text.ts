/**
 * The text box being typed on the page, and what a command that writes the document does about it.
 *
 * Its words become a mark when the box loses the focus. A shortcut runs while the caret is still in
 * the box, so the command commits it first. Every command that writes the document, or hands its
 * bytes on, goes through `afterOpenText`; it commits before the command reads the marks and before
 * it asks for a file.
 */

import type { Translator } from 'pdf-shared';
import type { OpenText } from 'pdf-ui/ui';
import { createRef } from 'react';
import { showProblem } from '../core/toast-store';

/** The box of the annotation layer on screen (`ViewerArea`). */
export const openText = createRef<OpenText>();

/**
 * `run`, once what is being typed is on the page. Text the page cannot take stays in its box: the
 * reader is told, `run` does not happen and the answer is `refused`.
 */
export function afterOpenText<Args extends readonly unknown[], Result>(
  t: Translator,
  run: (...args: Args) => Result,
  refused: Result,
): (...args: Args) => Result {
  return (...args) => {
    if (openText.current?.commit() !== false) return run(...args);
    showProblem(t('ann.freetext.unfinished'));
    return refused;
  };
}
