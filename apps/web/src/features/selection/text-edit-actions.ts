/**
 * Leaving the paragraph being typed in: written to the document as one undo step, or dropped with a
 * way back. Whatever keeps the text from the document leaves it in its field.
 */

import type { SessionStore } from 'pdf-model';
import type { Translator } from 'pdf-shared';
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
import { clearToasts, showChange, showFailure, showProblem, showResult } from '../core/toast-store';
import { operationApplied } from '../dialogs/dialogs-store';
import { setProgress } from '../results/results-store';
import { documentReady } from '../save/document-ready';
import { focusCanvas } from '../shell/canvas-focus';
import { isChanged, paragraphClosed, paragraphOpened, type TextEdit, textToolStore } from './text-tool-store';

export interface TextEditHost {
  readonly session: SessionStore;
  readonly t: Translator;
}

/** The document `edit` was read from, unless it is behind another one or was changed since. */
function documentOf(session: SessionStore, edit: TextEdit) {
  const tab = session.active;
  return tab?.id === edit.tabId && tab.working.id === edit.workingId ? tab : null;
}

/**
 * Write the open paragraph to the document. `true`: nothing is left to write. Text that runs over what stands below it is written only when the user says so
 * (`anyway`).
 */
export async function applyTextEdit(host: TextEditHost, anyway = false): Promise<boolean> {
  const { session, t } = host;
  const { edit, applying } = textToolStore.get();
  if (edit === null) return true;
  if (applying) return false;
  if (!isChanged(edit)) {
    paragraphClosed();
    return true;
  }
  const tab = documentOf(session, edit);
  const handle = tab === null ? undefined : handleFor(tab.id);
  if (tab === null || handle === undefined) {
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
  let written = false;
  try {
    const { runsOver, writeTextEdit } = await import('pdf-ui/text-edit');
    if (!anyway && runsOver(edit.target, edit.draft)) {
      showProblem(t('op.note.textEdit.overflow'), {
        label: t('op.apply'),
        run: () => void applyTextEdit(host, true),
      });
      return false;
    }
    const context = documentContext(session, t, tab, handle);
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
    paragraphClosed();
    written = true;
    operationApplied(tab.id, t('textedit.title'), report);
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
    if (!written && textToolStore.get().edit !== null && coreStore.get().canvasTool !== 'text') {
      selectTool('text');
    }
  }
}

/** Bring the paragraph being typed in into the document that is about to be used; `false`: it stays open. */
export async function settleTextEdit(host: TextEditHost): Promise<boolean> {
  if (textToolStore.get().edit === null) return true;
  if (!(await applyTextEdit(host))) return false;
  await documentReady(host.session);
  return true;
}

/** Run `action` once the paragraph being typed in is in the document, which is what the action is about. */
export function afterTextEdit(host: TextEditHost, action: () => void): void {
  if (textToolStore.get().edit === null) action();
  else
    void settleTextEdit(host).then((settled) => {
      if (settled) action();
    });
}

/** Leave the paragraph as the file has it, with a way back to what was typed; whether one was open. */
export function discardTextEdit({ session, t }: TextEditHost): boolean {
  const { edit, applying } = textToolStore.get();
  if (edit === null || applying) return false;
  paragraphClosed();
  if (!isChanged(edit)) return true;
  clearToasts();
  showResult(t('text.discarded'), {
    label: t('text.restore'),
    run: () => {
      // Another paragraph can be open by now; its text can be brought back in turn.
      discardTextEdit({ session, t });
      session.setActive(edit.tabId);
      if (documentOf(session, edit) === null) {
        showProblem(t('op.runDropped'));
        return;
      }
      selectTool('text');
      paragraphOpened({ ...edit, caret: edit.draft.text.length });
    },
  });
  return true;
}
