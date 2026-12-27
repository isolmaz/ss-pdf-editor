/**
 * What is being typed on the pages, brought into the document before something else uses it: the text
 * box, whose words become a mark, and the paragraph, which is written to the file.
 *
 * Text the document cannot take stops only what would write, save or close that document without it, says
 * why and stays where it is typed. Reading, other pages and other documents are never held up by it. Text
 * whose paragraph is gone stops nothing: it has no place in the document, and a message keeps saying so.
 */

import { commitOpenText } from '../annotations/open-text';
import { openTextNotice, openTextOf } from '../annotations/open-text-boxes';
import { showProblem, showResult } from '../core/toast-store';
import { documentReady } from '../save/document-ready';
import {
  applyTextEdit,
  beforeTextBehind,
  settleTextEdit,
  showPage,
  type TextEditHost,
  writesBehind,
} from './text-edit-actions';
import { isChanged, textToolStore } from './text-tool-store';

/** Bring the open text box of document `tabId`, the one in front, into view. */
function showBox(tabId: string): void {
  const box = openTextOf(tabId);
  if (box !== null) showPage(box.pageIndex);
}

/** Bring the open paragraph into view, with the caret in it. */
function showParagraph(pageIndex: number): void {
  showPage(pageIndex);
  document.querySelector<HTMLElement>('[data-paragraph-editor]')?.focus();
}

async function settleParagraph(host: TextEditHost, asked: string, named: boolean): Promise<boolean> {
  const { session, t } = host;
  if (!(await settleTextEdit(host, asked))) {
    const { edit } = textToolStore.get();
    if (edit !== null && edit.tabId === session.active?.id) showParagraph(edit.target.pageIndex);
    return false;
  }
  if (session.active?.id === asked || named) return true;
  // What was asked for in one document never happens in another.
  showResult(t('op.cancelledBySwitch'));
  return false;
}

/**
 * Bring the text being typed into the document that is about to be used: the one in front, or `tabId`.
 * `false`: it stays in its field, or the document is not in front any more, and the user has been told.
 * The answer is there at once when that document has none and no text is being written.
 */
function settleText(host: TextEditHost, tabId?: string): boolean | Promise<boolean> {
  const { session, t } = host;
  const front = session.active?.id ?? '';
  const asked = tabId ?? front;
  const box = openTextOf(asked);
  const left = asked === front ? commitOpenText(host) : box === null ? null : openTextNotice(asked, false, t);
  if (left !== null) {
    if (asked === front) showBox(asked);
    else {
      session.setActive(asked);
      // The viewer goes to a page once it shows the document.
      void documentReady(session).then(() => {
        if (session.active?.id === asked) showBox(asked);
      });
    }
    showProblem(left);
    return false;
  }
  const { edit, waiting } = textToolStore.get();
  const none = edit?.tabId !== asked && (tabId === undefined || waiting[asked] === undefined);
  return none && !writesBehind() ? true : settleParagraph(host, asked, tabId !== undefined);
}

/**
 * Run `action` once the text being typed is in the document it is about, and resolve with what it
 * answers; `false`: the text could not go in, and the user has been told. Text that is still to be written
 * into another document waits until the action is done, so it never finds the editor busy with that.
 */
export function withText<T>(
  host: TextEditHost,
  action: () => T | Promise<T>,
  tabId?: string,
): Promise<T | false> {
  return beforeTextBehind<T | false>(async () => {
    const settled = settleText(host, tabId);
    if (settled === false || (settled !== true && !(await settled))) return false;
    return await action();
  });
}

/** Run `action` once the text being typed is in the document, which is what the action is about. */
export function afterText(host: TextEditHost, action: () => void, tabId?: string): void {
  void withText(host, action, tabId);
}

/**
 * Whether text is being typed in document `id`, the one in front, that a result made without it would pass over.
 * The user is told: the result was made from the document as it was, so the text cannot go in first.
 */
export function refuseBesideText(host: TextEditHost, id: string): boolean {
  const { t } = host;
  const box = openTextOf(id);
  const { edit } = textToolStore.get();
  if (box !== null) {
    showPage(box.pageIndex);
    showProblem(openTextNotice(id, true, t));
    return true;
  }
  if (edit?.tabId !== id || !isChanged(edit)) return false;
  showParagraph(edit.target.pageIndex);
  showProblem(t('text.unfinished'), { label: t('op.apply'), run: () => void applyTextEdit(host) });
  return true;
}
