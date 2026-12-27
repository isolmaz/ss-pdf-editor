/**
 * Drawn redaction marks. The list needs a stable identity for its rows, and the operation needs
 * the engine rectangle, so each mark is kept as an id and its rectangle. Like every mark they are
 * the active tab's pending overlay, and every change is one undoable journal step.
 */

import type { SessionStore, SessionTab } from 'pdf-model';
import type { Translator } from 'pdf-shared';
import { useCallback, useSyncExternalStore } from 'react';
import type { MarkedRedaction } from '../../annotation-interaction';
import { pendingOverlays } from '../../operations';
import { coreStore } from '../core/core-store';
import { type OverlayChange, writeOverlay } from '../core/overlays';
import { showProblem, takeBackMessage } from '../core/toast-store';
import type { ShellActions } from '../shell/shell-actions';
import { openRightPanel, startCanvasTool } from '../shell/shell-store';
import { redactionChoicesOf } from './redaction-store';

/** Replace the active tab's redaction marks (a new list, or a function of the current one). */
export function writeRedactions(
  session: SessionStore,
  change: OverlayChange<readonly MarkedRedaction[]>,
): void {
  writeOverlay(session, 'redactions', change, 'panel.redaction');
}

/** The active tab's redaction marks, re-read whenever the session changes, and the way to change them. */
export function useRedactionMarks(session: SessionStore) {
  useSyncExternalStore(session.subscribe, session.getSnapshot);
  const setRedactionMarks = useCallback(
    (change: OverlayChange<readonly MarkedRedaction[]>) => writeRedactions(session, change),
    [session],
  );
  return { redactionMarks: pendingOverlays(session.active).redactions, setRedactionMarks };
}

/** Show the marks that wait: their tool with its panel, which over the page has to be asked for. */
export function reviewRedactions(): void {
  startCanvasTool('redact');
  if (coreStore.get().compactViewport) openRightPanel('tools.redact');
}

/** Start erasing the active document's marked areas, the way chosen for that document. Every button that applies them calls this. */
export function applyRedactions(session: SessionStore, openDialog: ShellActions['openDialog']): void {
  const tab = session.active;
  if (tab !== null) openDialog('redact', { ...redactionChoicesOf(tab.id) });
}

/** The messages about marks that wait, and the documents each was said of (tab ids). */
const saidOf = new Map<string, Set<string>>();

/** Take `text` back once no mark waits in any document it was said of. */
function takeBackOnceNoneWaits(session: SessionStore, tabId: string, text: string): void {
  const tabs = saidOf.get(text) ?? new Set<string>();
  if (tabs.has(tabId)) return;
  saidOf.set(text, tabs.add(tabId));
  const unsubscribe = session.subscribe(() => {
    const tab = session.getSnapshot().tabs.find((item) => item.id === tabId);
    if (tab !== undefined && pendingOverlays(tab).redactions.length > 0) return;
    unsubscribe();
    tabs.delete(tabId);
    if (tabs.size > 0) return;
    saidOf.delete(text);
    takeBackMessage(text);
  });
}

/**
 * Say that the marked areas of `tab` hold an action back, with the way to them, for as long as they
 * wait. `download` names the count, because the file the user waits for did not arrive.
 */
export function showPendingRedactions(
  { session, t }: { readonly session: SessionStore; readonly t: Translator },
  tab: SessionTab,
  held: 'download' | 'other',
): void {
  const text =
    held === 'download'
      ? t('redact.blocked', { count: pendingOverlays(tab).redactions.length })
      : `${t('error.pending-redactions.message')} ${t('error.pending-redactions.hint')}`;
  showProblem(text, { label: t('redact.review'), run: reviewRedactions });
  takeBackOnceNoneWaits(session, tab.id, text);
}

/**
 * Print and Snapshot render the engine document, which carries none of the session's staged
 * redaction marks: the browser's "Save as PDF" or a saved image would deliver the content the
 * marks were meant to remove, and the print dialog's imposed file opens as a new tab. They are
 * refused with the same notice as Save while a mark is unapplied.
 *
 * `true` means the action was refused.
 */
export function refuseUnappliedRedactions(session: SessionStore, t: Translator): boolean {
  const tab = session.active;
  if (tab === null || pendingOverlays(tab).redactions.length === 0) return false;
  showPendingRedactions({ session, t }, tab, 'other');
  return true;
}
