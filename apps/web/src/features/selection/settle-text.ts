/**
 * What is being typed on the pages, brought into the document before something else uses it: the text
 * box, whose words become a mark, and the paragraph, which is written to the file.
 *
 * Text the document cannot take stops only what would write, save or close without it, says why and
 * stays where it is typed. Reading, other pages and other documents are never held up by it.
 */

import { commitOpenText } from '../annotations/open-text';
import { openTextNotice, openTextOf } from '../annotations/open-text-boxes';
import { showProblem, showResult } from '../core/toast-store';
import { applyTextEdit, settleTextEdit, showPage, type TextEditHost } from './text-edit-actions';
import { isChanged, textToolStore } from './text-tool-store';

/** Bring the open paragraph into view, with the caret in it. */
function showParagraph(pageIndex: number): void {
  showPage(pageIndex);
  document.querySelector<HTMLElement>('[data-paragraph-editor]')?.focus();
}

async function settleParagraph(host: TextEditHost, tabId: string | undefined): Promise<boolean> {
  const { session, t } = host;
  const asked = tabId ?? session.active?.id;
  if (!(await settleTextEdit(host, tabId))) {
    const { edit } = textToolStore.get();
    if (edit !== null && edit.tabId === session.active?.id) showParagraph(edit.target.pageIndex);
    return false;
  }
  if (session.active?.id === asked || tabId !== undefined) return true;
  // What was asked for in one document never happens in another.
  showResult(t('op.cancelledBySwitch'));
  return false;
}

/**
 * Bring the text being typed into the document that is about to be used: the one in front, or `tabId`.
 * `false`: it stays in its field, or the document is not in front any more, and the user has been told.
 * The answer is there at once when no paragraph is open.
 */
export function settleText(host: TextEditHost, tabId?: string): boolean | Promise<boolean> {
  const left = commitOpenText(host);
  if (left !== null) {
    const box = openTextOf(host.session.active?.id ?? '');
    if (box !== null) showPage(box.pageIndex);
    showProblem(left);
    return false;
  }
  const { edit, waiting } = textToolStore.get();
  return edit === null && (tabId === undefined || waiting[tabId] === undefined)
    ? true
    : settleParagraph(host, tabId);
}

/** Run `action` once the text being typed is in the document, which is what the action is about. */
export function afterText(host: TextEditHost, action: () => void, tabId?: string): void {
  const settled = settleText(host, tabId);
  if (settled === true) action();
  else if (settled !== false)
    void settled.then((done) => {
      if (done) action();
    });
}

/**
 * Whether text is being typed in the document in front that a result made without it would pass over.
 * The user is told: the result was made from the document as it was, so the text cannot go in first.
 */
export function refuseBesideText(host: TextEditHost): boolean {
  const { session, t } = host;
  const id = session.active?.id ?? '';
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
