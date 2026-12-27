/**
 * Closing a document: the discard that ends it, the question asked first when it holds unsaved
 * work, and the answers the question's buttons give.
 */

import type { SessionStore } from 'pdf-model';
import type { Translator } from 'pdf-shared';
import { hasEngineEdits } from '../../operations';
import { releaseEngineValues } from '../annotations/annotations-store';
import { keepOpenText, openTextOf } from '../annotations/open-text-boxes';
import { cancelOperation, isBusy, operationRunning, refuseBusy } from '../core/core-store';
import { dropHandle, handleFor } from '../core/handles';
import { showProblem } from '../core/toast-store';
import { dialogsStore } from '../dialogs/dialogs-store';
import { redactedWordsForgotten } from '../marks/redaction-store';
import { lockedTabForgotten } from '../open/open-store';
import { draftWrites } from '../persistence/persistence-store';
import { holdsTypedText } from '../selection/text-tool-store';
import { closeDismissed, closeRequested, saveStore } from './save-store';

/** What the shell still holds that closing a tab runs on. */
export interface CloseHost {
  readonly session: SessionStore;
  /** The translator, read when a notice is worded so a language change in between is honoured. */
  readonly translator: { readonly current: Translator };
  /** Delete what the vault keeps for `tabId`; `null` means its draft went and a copy may stay, because the inventory was incomplete. */
  readonly forgetTabDraft: (tabId: string) => Promise<readonly string[] | null>;
}

/** Drop `id` from the session and everything the shell keeps for it, whatever it holds unsaved. */
export function discardDocument(host: CloseHost, id: string): void {
  const { session, translator, forgetTabDraft } = host;
  if (session.active?.id === id) cancelOperation();
  const abandoned = dropHandle(id);
  if (abandoned !== undefined) {
    // Closing a tab is not a place where a failure may be swallowed, and it
    // is not a place where one may be thrown at the user either: the document is
    // gone from the session, so the release is reported and the close proceeds.
    void abandoned.destroy().catch(() => showProblem(translator.current('notice.engineReleaseFailed')));
  }
  session.closeTab(id);
  releaseEngineValues(id);
  keepOpenText(id, null);
  redactedWordsForgotten(id);
  // The open password is kept in memory for the tab's sake only: it does not outlive the tab.
  lockedTabForgotten(id);
  draftWrites.current = draftWrites.current
    .then(async () => {
      // The reference graph is read fresh and *whole*, not derived from
      // `readDrafts()`, which reports an unreadable or unlistable vault as “no
      // drafts” — the exact input that makes a shared source blob look unreferenced.
      // With an incomplete inventory only the draft goes, and the notice says a copy may stay.
      const removed = await forgetTabDraft(id);
      if (removed === null) showProblem(translator.current('vault.copyUnchecked'));
    })
    .catch(() => showProblem(translator.current('error.write-failed.message')));
}

/**
 * Close `id`: at once when it holds nothing unsaved, otherwise by asking first. The question
 * remembers what had the focus so closing it can give the focus back.
 */
export function closeTab(
  host: Pick<CloseHost, 'session'> & {
    readonly t: Translator;
    readonly discardTab: (id: string) => void;
  },
  id: string,
): void {
  const { session, t, discardTab } = host;
  if (isBusy() || operationRunning() || dialogsStore.get().dialogRun !== null) {
    refuseBusy(t);
    return;
  }
  const tab = session.getSnapshot().tabs.find((item) => item.id === id);
  if (tab === undefined) return;
  const handle = handleFor(id);
  if (
    tab.dirty ||
    openTextOf(id) !== null ||
    holdsTypedText(id) ||
    (handle !== undefined && hasEngineEdits(handle))
  ) {
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    session.setActive(id);
    closeRequested(id, trigger);
    return;
  }
  discardTab(id);
}

/** End the close question and give the focus back to what had it, or to the open document. */
export function cancelClose(): void {
  closeDismissed();
  requestAnimationFrame(() => {
    const target = saveStore.get().closeTrigger;
    if (target?.isConnected) target.focus();
    else
      document.querySelector<HTMLElement>('[data-document-tab][aria-current="true"], main button')?.focus();
  });
}

/** What the close question's buttons run on. */
export interface CloseAnswerHost {
  readonly session: SessionStore;
  readonly discardTab: (id: string) => void;
  readonly saveActive: (tabId: string) => Promise<boolean>;
  /** Say again that a document keeps typed text it has no paragraph for. */
  readonly remindOfWaiting: (tabId: string) => unknown;
}

/** "Cancel": stop what is running for the question and keep the document open. */
export function keepOpen(): void {
  cancelOperation();
  cancelClose();
}

/** "Discard": close `id` without saving, unless an operation is running. */
export function discardAndClose(host: Pick<CloseAnswerHost, 'discardTab'>, id: string): void {
  if (!isBusy()) {
    host.discardTab(id);
    cancelClose();
  }
}

/**
 * "Save and close": close `id` once the save has left it clean. A refused or failed save keeps it open, and
 * so does typed text that is in no file, which is said.
 */
export async function saveAndClose(host: CloseAnswerHost, id: string): Promise<void> {
  const saved = await host.saveActive(id);
  const tab = host.session.getSnapshot().tabs.find((item) => item.id === id);
  if (!saved || tab === undefined) return;
  if (holdsTypedText(id)) host.remindOfWaiting(id);
  else if (!tab.dirty) {
    host.discardTab(id);
    cancelClose();
  }
}
