/**
 * Leaving the paragraph being typed in: written to the document as one undo step, or dropped with a
 * way back. Whatever keeps the text from the document leaves it in its field, and text typed in a
 * document that is behind another one by now goes into that document and into no other.
 */

import type { SessionStore, SessionTab } from 'pdf-model';
import { failureLine, type Translator } from 'pdf-shared';
import { appendWarning } from '../../notices';
import { applyProducedBytes, materializeBase } from '../../operations';
import {
  beginOperation,
  coreStore,
  endOperation,
  isBusy,
  operationRunning,
  refuseBusy,
  selectTool,
  setBusy,
} from '../core/core-store';
import { documentContext } from '../core/document';
import { handleFor, swapHandle } from '../core/handles';
import {
  clearToasts,
  showChange,
  showFailure,
  showProblem,
  showResult,
  showResultIfQuiet,
} from '../core/toast-store';
import { operationApplied } from '../dialogs/dialogs-store';
import { setProgress } from '../results/results-store';
import { documentReady } from '../save/document-ready';
import { focusCanvas } from '../shell/canvas-focus';
import {
  discardedForgotten,
  editDiscarded,
  editWaits,
  isChanged,
  paragraphClosed,
  paragraphOpened,
  type TextEdit,
  textToolStore,
  waitingOver,
} from './text-tool-store';

export interface TextEditHost {
  readonly session: SessionStore;
  readonly t: Translator;
}

/** The document `edit` was read from, unless it is closed or was changed since. */
function documentOf(session: SessionStore, edit: TextEdit): SessionTab | null {
  const tab = session.getSnapshot().tabs.find((item) => item.id === edit.tabId);
  return tab?.working.id === edit.workingId ? tab : null;
}

/** Resolves once no operation holds a document. */
async function idle(): Promise<void> {
  while (isBusy() || operationRunning()) {
    await new Promise<void>((resolve) => {
      const stop = coreStore.subscribe(() => {
        stop();
        resolve();
      });
    });
  }
}

const runsOverWhatIsBelow = async ({ target, draft }: TextEdit): Promise<boolean> =>
  (await import('pdf-ui/text-edit')).runsOver(target, draft);

/** Write `edit` into its document `tab`, in front or behind; what the writer says of it. */
async function write({ session, t }: TextEditHost, edit: TextEdit, tab: SessionTab, signal: AbortSignal) {
  const handle = handleFor(tab.id);
  if (handle === undefined) throw new Error(`document ${tab.id} has no engine handle`);
  const { writeTextEdit } = await import('pdf-ui/text-edit');
  const context = { ...documentContext(session, t, tab, handle), behind: session.active?.id !== tab.id };
  const bytes = await materializeBase(context, { signal });
  const { report, lines, ...produced } = await writeTextEdit(bytes, edit.target, edit.draft, {
    signal,
    onProgress: setProgress,
  });
  const next = await applyProducedBytes(
    context,
    produced.bytes,
    report.pageCount,
    { key: 'textedit.title' },
    report.engine,
    report.steps,
    { signal },
  );
  swapHandle(t, tab.id, next);
  discardedForgotten(tab.id);
  operationApplied(tab.id, t('textedit.title'), report);
  return { report, lines };
}

/**
 * Write the open paragraph to the document in front. `true`: nothing is left to write. Text that runs
 * over what stands below it is written only when the user says so (`anyway`).
 */
export async function applyTextEdit(host: TextEditHost, anyway = false): Promise<boolean> {
  const { session, t } = host;
  const { edit, applying } = textToolStore.get();
  // The text of another document is on its way there (`leaveParagraph`).
  if (edit === null || edit.tabId !== session.active?.id) return true;
  if (applying) return false;
  if (!isChanged(edit)) {
    paragraphClosed();
    return true;
  }
  const tab = documentOf(session, edit);
  if (tab === null) {
    paragraphClosed();
    showProblem(t('op.runDropped'));
    return true;
  }
  if (isBusy() || operationRunning()) {
    refuseBusy(t);
    return false;
  }
  clearToasts();
  const controller = beginOperation();
  const { signal } = controller;
  setBusy(true);
  textToolStore.set({ applying: true });
  try {
    if (!anyway && (await runsOverWhatIsBelow(edit))) {
      showProblem(t('op.note.textEdit.overflow'), {
        label: t('op.apply'),
        run: () => void applyTextEdit(host, true),
      });
      return false;
    }
    const { report, lines } = await write(host, edit, tab, signal);
    paragraphClosed();
    // The user has agreed to an overflow; what else the writer warns of is known only now.
    const warnings = report.notes.filter(
      ({ kind, key }) =>
        key === 'op.note.textEdit.fontSubstituted' ||
        (kind === 'warning' && key !== 'op.note.textEdit.overflow'),
    );
    showChange(
      appendWarning(
        lines === 0 ? t('text.deleted') : t('textedit.done', { count: lines }),
        warnings.length === 0 ? null : warnings.map(({ key, params }) => t(key, params ?? {})).join(' '),
      ),
      session,
      tab.id,
    );
    if (document.activeElement === document.body) focusCanvas();
    return true;
  } catch (error) {
    if (!signal.aborted) showFailure(error, t);
    return false;
  } finally {
    textToolStore.set({ applying: false });
    if (endOperation(controller)) setBusy(false);
    setProgress(null);
    // Another tool was chosen meanwhile: the text that could not be written is still there to be seen.
    const kept = textToolStore.get().edit;
    if (kept !== null && kept.tabId === session.active?.id) selectTool('text');
  }
}

/** The tool of the open paragraph was put away: its text is applied once the document is free. */
export async function applyLeftParagraph(host: TextEditHost): Promise<void> {
  await idle();
  if (coreStore.get().canvasTool !== 'text') await applyTextEdit(host);
}

/** The waiting text that is being written, which its document must not open again meanwhile. */
let writing: TextEdit | null = null;

/** Another document is in front of the one of the open paragraph: its text goes there all the same. */
export function leaveParagraph(host: TextEditHost): void {
  const { edit } = textToolStore.get();
  if (edit === null) return;
  if (isChanged(edit)) {
    editWaits(edit);
    void applyWaiting(host, edit);
  } else paragraphClosed();
}

/** The document in front has text waiting that it could not take: it is open for typing again. */
export function openWaiting({ session, t }: TextEditHost): void {
  const edit = textToolStore.get().waiting[session.active?.id ?? ''];
  if (edit === undefined || edit === writing) return;
  waitingOver(edit.tabId);
  if (documentOf(session, edit) === null) {
    showProblem(t('op.runDropped'));
    return;
  }
  selectTool('text');
  paragraphOpened(edit);
}

/** Write `edit` into its document behind the one in front, or leave it waiting there and say why. */
async function applyWaiting(host: TextEditHost, edit: TextEdit): Promise<void> {
  const { session, t } = host;
  const waits = () => textToolStore.get().waiting[edit.tabId] === edit;
  for (;;) {
    await idle();
    if (!waits()) return;
    const tab = documentOf(session, edit);
    if (tab === null) {
      waitingOver(edit.tabId);
      return;
    }
    const front = session.active?.id;
    const controller = beginOperation();
    const { signal } = controller;
    setBusy(true);
    writing = edit;
    const refuse = (reason: string) =>
      showProblem(t('text.notApplied', { name: tab.name, reason }), {
        label: t('text.restore'),
        run: () => session.setActive(edit.tabId),
      });
    try {
      if (await runsOverWhatIsBelow(edit)) refuse(t('op.note.textEdit.overflow'));
      else {
        await write(host, edit, tab, signal);
        waitingOver(edit.tabId);
        showResultIfQuiet(t('text.appliedBehind', { name: tab.name }));
      }
    } catch (error) {
      if (!signal.aborted) refuse(failureLine(error, t));
    } finally {
      writing = null;
      if (endOperation(controller)) setBusy(false);
      setProgress(null);
    }
    // The document came back while it was written to.
    openWaiting(host);
    // Going on to another document ends the operation of the one before; the text still has to go in.
    if (!signal.aborted || session.active?.id === front) return;
  }
}

/**
 * Bring the paragraph being typed in into the document that is about to be used; `false`: it stays
 * open. `tabId` names the document when it can be one behind, whose waiting text is then shown.
 */
export async function settleTextEdit(host: TextEditHost, tabId?: string): Promise<boolean> {
  if (tabId !== undefined && textToolStore.get().waiting[tabId] !== undefined) {
    leaveParagraph(host);
    host.session.setActive(tabId);
    openWaiting(host);
  }
  const { edit, applying } = textToolStore.get();
  if (edit === null) return true;
  if (applying) await idle();
  if (!(await applyTextEdit(host))) return false;
  await documentReady(host.session);
  return true;
}

/** Run `action` once the paragraph being typed in is in the document, which is what the action is about. */
export function afterTextEdit(host: TextEditHost, action: () => void, tabId?: string): void {
  const { edit, waiting } = textToolStore.get();
  if (edit === null && (tabId === undefined || waiting[tabId] === undefined)) action();
  else
    void settleTextEdit(host, tabId).then((settled) => {
      if (settled) action();
    });
}

/** Leave the paragraph as the file has it, with a way back to what was typed; whether one was open. */
export function discardTextEdit(host: TextEditHost): boolean {
  const { t } = host;
  const { edit, applying } = textToolStore.get();
  if (edit === null || applying) return false;
  paragraphClosed();
  if (!isChanged(edit)) return true;
  editDiscarded(edit);
  clearToasts();
  showResult(t('text.discarded'), { label: t('text.restore'), run: () => restoreTextEdit(host, edit) });
  return true;
}

/** Bring back what was typed in `edit`. The text of a paragraph that is open by now takes its place. */
export function restoreTextEdit(host: TextEditHost, edit: TextEdit): void {
  const { session, t } = host;
  if (textToolStore.get().discarded[edit.tabId] === edit) discardedForgotten(edit.tabId);
  if (textToolStore.get().edit?.tabId === edit.tabId) discardTextEdit(host);
  else leaveParagraph(host);
  session.setActive(edit.tabId);
  if (documentOf(session, edit) === null) {
    showProblem(t('op.runDropped'));
    return;
  }
  selectTool('text');
  paragraphOpened({ ...edit, caret: edit.draft.text.length });
}
