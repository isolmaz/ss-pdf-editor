/**
 * Leaving the paragraph being typed in: written to the document as one undo step, or dropped with a
 * way back. Whatever keeps the text from the document leaves it in its field, and text typed in a
 * document that is behind another one by now goes into that document and into no other.
 *
 * The paragraph belongs to the bytes it was read from. A mark or a form value leaves them alone; when
 * other bytes come in under it, it is found again by its words, and text whose paragraph is gone waits.
 */

import {
  copyForEngine,
  type SessionStore,
  type SessionTab,
  workingBytesKey,
  workingPageCount,
} from 'pdf-model';
import { failureLine, type Translator } from 'pdf-shared';
import { appendWarning } from '../../notices';
import { applyProducedBytes, materializeBase, type WriteContext } from '../../operations';
import {
  beginOperation,
  coreStore,
  endOperation,
  isBusy,
  operationRunning,
  refuseBusy,
  selectTool,
} from '../core/core-store';
import { documentContext } from '../core/document';
import { handleFor, swapHandle } from '../core/handles';
import { overtaken } from '../core/overtaken';
import {
  clearToasts,
  showChange,
  showFailure,
  showProblem,
  showResult,
  showResultIfQuiet,
  showStanding,
} from '../core/toast-store';
import { operationApplied } from '../dialogs/dialogs-store';
import { setProgress } from '../results/results-store';
import { documentReady } from '../save/document-ready';
import { currentViewer } from '../save/save-store';
import { focusCanvas } from '../shell/canvas-focus';
import { leavePages } from '../shell/shell-store';
import {
  discardedForgotten,
  editDiscarded,
  editWaits,
  isChanged,
  paragraphClosed,
  paragraphMoved,
  paragraphOpened,
  type TextEdit,
  textToolStore,
  waitingOver,
} from './text-tool-store';

export interface TextEditHost {
  readonly session: SessionStore;
  readonly t: Translator;
}

/** The document `edit` was typed in, unless it is closed. */
const documentOf = (session: SessionStore, { tabId }: TextEdit): SessionTab | undefined =>
  session.getSnapshot().tabs.find((item) => item.id === tabId);

/**
 * `edit` in its document as it is now. `null`: the document is closed, or this version of it has no
 * such paragraph.
 */
async function inThisVersion(session: SessionStore, edit: TextEdit): Promise<TextEdit | null> {
  for (;;) {
    const tab = documentOf(session, edit);
    if (tab === undefined) return null;
    const version = workingBytesKey(tab);
    if (version === edit.version) return edit;
    if (edit.target.pageIndex >= workingPageCount(tab)) return null;
    const { findParagraph } = await import('pdf-ui/text-edit');
    const bytes = copyForEngine(tab.working.produced?.bytes ?? tab.source.master);
    const target = await findParagraph(bytes, edit.target, { signal: new AbortController().signal });
    const now = documentOf(session, edit);
    if (now !== undefined && workingBytesKey(now) === version)
      return target === null ? null : { ...edit, version, target };
  }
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

/** Write `edit` into its document, in front or behind; what the writer says of it. */
async function write({ session, t }: TextEditHost, edit: TextEdit, signal: AbortSignal) {
  const { writeTextEdit } = await import('pdf-ui/text-edit');
  for (;;) {
    const tab = documentOf(session, edit);
    const handle = tab && handleFor(tab.id);
    if (tab === undefined || handle === undefined)
      throw new Error(`document ${edit.tabId} has no engine handle`);
    const behind = session.active?.id !== tab.id;
    // This is the write that settles the text, so it is the one that does not wait for it (`writeDocument`).
    const context = { ...documentContext(session, t, tab, handle), behind } as WriteContext;
    const bytes = await materializeBase(context, { signal });
    const { report, lines, ...produced } = await writeTextEdit(bytes, edit.target, edit.draft, {
      signal,
      onProgress: setProgress,
    });
    try {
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
    } catch (error) {
      // A form value or a mark that came meanwhile left the bytes alone: the write is made again with it.
      if (overtaken(error, session, tab)) continue;
      throw error;
    }
    discardedForgotten(tab.id);
    operationApplied(tab.id, t('textedit.title'), report);
    return { report, lines };
  }
}

/** The texts whose paragraph is gone that the user has been told about. */
const told = new WeakSet<TextEdit>();

/** Say that the paragraph of `edit` is gone, once, with a way to its text. */
function sayMissing(host: TextEditHost, edit: TextEdit): void {
  const tab = documentOf(host.session, edit);
  // With its document the text is gone too.
  if (tab === undefined || told.has(edit)) return;
  told.add(edit);
  const { t } = host;
  const copy = {
    label: t('text.copy'),
    run: () =>
      void navigator.clipboard.writeText(edit.draft.text).then(
        () => {
          if (textToolStore.get().waiting[edit.tabId] === edit) waitingOver(edit.tabId);
          showResult(t('text.copied'));
        },
        () => showProblem(t('text.copyFailed'), copy),
      ),
  };
  const waits = () => textToolStore.get().waiting[edit.tabId] === edit;
  showStanding(edit.tabId, t('text.missing', { name: tab.name }), waits, copy);
}

/** Say again that document `tabId` has text waiting whose paragraph is gone; `false` when it has none. */
export function remindOfWaiting(host: TextEditHost, tabId: string): boolean {
  const edit = textToolStore.get().waiting[tabId];
  if (edit === undefined || edit === writing) return false;
  told.delete(edit);
  sayMissing(host, edit);
  return true;
}

/** The document in front has no paragraph for the text of `edit`: it waits, and an untouched one just closes. */
function paragraphMissing(host: TextEditHost, edit: TextEdit): void {
  if (!isChanged(edit)) {
    paragraphClosed();
    return;
  }
  editWaits(edit);
  sayMissing(host, edit);
}

/** Other bytes came in under `edit`, the open paragraph: it goes on where it is now, or its text waits. */
export async function followParagraph(host: TextEditHost, edit: TextEdit): Promise<void> {
  try {
    const here = await inThisVersion(host.session, edit);
    const now = textToolStore.get().edit;
    if (now?.target !== edit.target || now.tabId !== edit.tabId) return;
    if (here === null) paragraphMissing(host, now);
    else paragraphMoved(edit, here);
  } catch (error) {
    // Applying the text reads the document again, and says so if it still cannot be read.
    showFailure(error, host.t);
  }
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
  const controller = beginOperation();
  if (controller === null) {
    refuseBusy(t);
    return false;
  }
  clearToasts();
  const { signal } = controller;
  textToolStore.set({ applying: true });
  try {
    const here = await inThisVersion(session, edit);
    if (here === null) {
      paragraphMissing(host, edit);
      return false;
    }
    if (here !== edit) paragraphMoved(edit, here);
    if (!anyway && (await runsOverWhatIsBelow(here))) {
      // The button is about this paragraph, not about one that is open later.
      const open = () => {
        const now = textToolStore.get().edit;
        return now?.tabId === here.tabId && now.target === here.target;
      };
      showStanding(edit.tabId, t('op.note.textEdit.overflow'), open, {
        label: t('op.apply'),
        run: () => void applyTextEdit(host, true),
      });
      return false;
    }
    const { report, lines } = await write(host, here, signal);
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
      edit.tabId,
    );
    if (document.activeElement === document.body) focusCanvas();
    return true;
  } catch (error) {
    if (!signal.aborted) showFailure(error, t);
    return false;
  } finally {
    textToolStore.set({ applying: false });
    endOperation(controller);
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

/** Bring page `pageIndex` into view, unless some of it is, with the pages in front of the organiser. */
export function showPage(pageIndex: number): void {
  leavePages();
  const viewer = currentViewer();
  const view = document.querySelector('[data-page-scroller]')?.getBoundingClientRect();
  if (viewer === null || view === undefined) return;
  const page = viewer.pageRect(pageIndex);
  if (page === null || page.y + page.height <= view.top || page.y >= view.bottom) viewer.goToPage(pageIndex);
}

/** Open the text of `edit` for typing again, with its page on screen. */
function reopen(session: SessionStore, edit: TextEdit): void {
  waitingOver(edit.tabId);
  selectTool('text');
  paragraphOpened(edit);
  // The viewer goes to a page once it shows the document.
  void documentReady(session).then(() => {
    if (session.active?.id === edit.tabId && textToolStore.get().edit?.target === edit.target)
      showPage(edit.target.pageIndex);
  });
}

/**
 * The document in front has text waiting that it could not take: it is open for typing again, at once
 * unless its paragraph has to be found in a new version first.
 */
export function openWaiting(host: TextEditHost): Promise<void> | undefined {
  const { session, t } = host;
  const { edit: open, waiting } = textToolStore.get();
  const edit = waiting[session.active?.id ?? ''];
  if (open !== null || edit === undefined || edit === writing) return;
  const tab = documentOf(session, edit);
  if (tab === undefined || workingBytesKey(tab) === edit.version) {
    reopen(session, edit);
    return;
  }
  return inThisVersion(session, edit).then(
    (here) => {
      const now = textToolStore.get();
      if (now.waiting[edit.tabId] !== edit || session.active?.id !== edit.tabId || now.edit !== null) return;
      if (here === null) sayMissing(host, edit);
      else reopen(session, here);
    },
    (error) => showFailure(error, t),
  );
}

/** What the user has asked for and is not done yet: text that goes into a document behind lets it go first. */
const asked = new Set<Promise<void>>();

/** Run `action` before any text that is still to be written behind the document in front. */
export async function beforeTextBehind<T>(action: () => Promise<T>): Promise<T> {
  const { promise, resolve } = Promise.withResolvers<void>();
  asked.add(promise);
  try {
    return await action();
  } finally {
    asked.delete(promise);
    resolve();
  }
}

/** Whether text is being written into a document behind the one in front. */
export const writesBehind = (): boolean => writing !== null;

/** Write `edit` into its document behind the one in front, or leave it waiting there and say why. */
async function applyWaiting(host: TextEditHost, edit: TextEdit): Promise<void> {
  const { session, t } = host;
  const waits = () => textToolStore.get().waiting[edit.tabId] === edit;
  for (;;) {
    await idle();
    if (!waits()) return;
    const tab = documentOf(session, edit);
    if (tab === undefined) {
      waitingOver(edit.tabId);
      return;
    }
    const front = session.active?.id;
    // What the user asked for goes first, and so does an operation that began in the same moment.
    const controller = asked.size > 0 ? null : beginOperation();
    if (controller === null) {
      await Promise.all(asked);
      continue;
    }
    const { signal } = controller;
    writing = edit;
    const notApplied = (reason: string) => t('text.notApplied', { name: tab.name, reason });
    const refuse = (text: string) =>
      showStanding(edit.tabId, text, waits, {
        label: t('text.restore'),
        run: () => session.setActive(edit.tabId),
      });
    try {
      const here = await inThisVersion(session, edit);
      if (here === null) refuse(t('text.missing', { name: tab.name }));
      else if (await runsOverWhatIsBelow(here)) refuse(notApplied(t('op.note.textEdit.overflow')));
      else {
        await write(host, here, signal);
        waitingOver(edit.tabId);
        showResultIfQuiet(t('text.appliedBehind', { name: tab.name }));
      }
    } catch (error) {
      if (!signal.aborted) refuse(notApplied(failureLine(error, t)));
    } finally {
      writing = null;
      endOperation(controller);
      setProgress(null);
    }
    // The document came back while it was written to.
    void openWaiting(host);
    // Going on to another document ends the operation of the one before; the text still has to go in.
    if (!signal.aborted || session.active?.id === front) return;
  }
}

/**
 * Bring the paragraph being typed in into document `tabId`, which is about to be used; `false`: it stays
 * open. A document behind that has text waiting comes to the front with it.
 */
export async function settleTextEdit(host: TextEditHost, tabId: string): Promise<boolean> {
  if (textToolStore.get().waiting[tabId] !== undefined) {
    leaveParagraph(host);
    host.session.setActive(tabId);
    const opening = openWaiting(host);
    if (opening !== undefined) await opening;
  }
  // Text that is on its way into a document behind has the gate: one write at a time.
  while (writing !== null) await idle();
  const { edit, applying } = textToolStore.get();
  if (edit?.tabId !== tabId) return true;
  if (applying) await idle();
  if (!(await applyTextEdit(host))) return false;
  await documentReady(host.session);
  return true;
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
  const { session } = host;
  if (textToolStore.get().discarded[edit.tabId] === edit) discardedForgotten(edit.tabId);
  if (documentOf(session, edit) === undefined) {
    showProblem(host.t('op.runDropped'));
    return;
  }
  // A document keeps one text at a time: the one whose paragraph is gone comes first.
  if (remindOfWaiting(host, edit.tabId)) {
    editDiscarded(edit);
    return;
  }
  if (textToolStore.get().edit?.tabId === edit.tabId) discardTextEdit(host);
  else leaveParagraph(host);
  editWaits({ ...edit, caret: edit.draft.text.length });
  session.setActive(edit.tabId);
  void openWaiting(host);
}
