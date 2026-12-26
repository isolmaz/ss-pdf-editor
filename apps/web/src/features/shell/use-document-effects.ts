/**
 * What follows the document on screen without drawing anything: the window title, the facts and
 * form inventory read from its bytes, the language it declares, the text tool's frozen page model
 * and the mark targets the common layer hit-tests. Mounted once, by the shell.
 */

import type { PdfDocumentHandle } from 'pdf-core/engines/pdfjs-handle';
import { DOCUMENT_CHANGE_KIND, type HistoryReach, type SessionStore, type SessionTab } from 'pdf-model';
import type { DeviceTier, Translator } from 'pdf-shared';
import { useEffect, useRef } from 'react';
import { pendingOverlays } from '../../operations';
import { useAnnotationMarks } from '../annotations/annotation-marks';
import { usePublishExistingAnnotations } from '../annotations/use-annotation-actions';
import { coreStore, showNotice, useCore } from '../core/core-store';
import { useStoredTrust } from '../facts/trust-store';
import { useDocumentFacts } from '../facts/use-document-facts';
import { useExistingAnnotations, useForms } from '../forms/forms-store';
import { useFormInventory } from '../forms/use-form-inventory';
import { useMarkTargets } from '../marks/mark-targets';
import { useRedactionMarks } from '../marks/redaction';
import { useDocumentLanguage } from '../reading/use-document-language';
import { useSave } from '../save/save-store';
import { useSelectionEffects } from '../selection/use-selection';
import { useTextToolBytes } from '../selection/use-text-tool-bytes';
import { useEditState } from './use-edit-state';

/** The product name the window carries when no document is open; `index.html`'s `<title>` is the same string. */
export const PRODUCT_TITLE = 'SsPdfEditor';

/**
 * The document names the browser's own surfaces: the printed file, a "Save as…" suggestion and the
 * window itself. The print dialog and the export both take their suggested file name from
 * `document.title`, so it follows the active document (and says so when there are unsaved
 * changes) instead of staying the product name while a contract sits open. The browser also keeps
 * the title in its history, so a sensitive document is not named there.
 */
export function documentTitle(tab: SessionTab | null, t: Translator): string {
  if (tab === null) return PRODUCT_TITLE;
  return `${tab.sensitive ? PRODUCT_TITLE : tab.name}${tab.dirty ? ` — ${t('tab.dirty')}` : ''}`;
}

/**
 * Say once per document that its oldest steps cannot be undone, when the memory budget has dropped
 * the first version they need. It waits for the operation that caused it to end and joins the
 * sentence that operation left on the notice line, with its button. A step of a kind this build does
 * not know ends the history as well, but not for want of memory, so nothing is said of it.
 */
function useHistoryLimitNotice(tab: SessionTab | null, reach: HistoryReach, t: Translator): void {
  const busy = useCore((state) => state.busy);
  const told = useRef(new Set<string>());
  const end = tab?.journal.entries[tab.journal.cursor - reach.undo - 1];
  const limited = tab !== null && end?.op.kind === DOCUMENT_CHANGE_KIND ? tab.id : null;
  useEffect(() => {
    if (limited === null || busy || told.current.has(limited)) return;
    told.current.add(limited);
    const { notice, noticeAction } = coreStore.get();
    const text = t('panel.history.limit');
    showNotice(notice === null ? text : `${notice} ${text}`, noticeAction ?? undefined);
  }, [limited, busy, t]);
}

export interface DocumentEffectsHost {
  readonly session: SessionStore;
  readonly t: Translator;
  readonly tab: SessionTab | null;
  readonly handle: PdfDocumentHandle | null;
}

export function useDocumentEffects({ session, t, tab, handle }: DocumentEffectsHost): void {
  const viewer = useSave((state) => state.viewer);
  const inspectionRevision = useForms((state) => state.inspectionRevision);
  const canvasTool = useCore((state) => state.canvasTool);
  const { annotations } = useAnnotationMarks(session);
  const { redactionMarks } = useRedactionMarks(session);
  const existing = useExistingAnnotations(tab);

  useDocumentLanguage(viewer);
  // The two layout effects, in this order: the file's annotations are published before the
  // targets derived from them, and both before any passive effect of the commit runs.
  usePublishExistingAnnotations(existing);
  const targets = useMarkTargets({
    annotations,
    measures: pendingOverlays(session.active).measures,
    redactions: redactionMarks,
    existing,
    viewer,
    t,
  });
  useEffect(() => {
    document.title = documentTitle(tab, t);
  }, [tab, t]);
  useFormInventory({ store: session, t, tab, handle });
  useStoredTrust(t);
  useDocumentFacts({ store: session, t, tab, handle, revision: inspectionRevision });
  useTextToolBytes(session, tab, handle, t);
  useSelectionEffects({
    markMode: canvasTool === 'select' ? 'select' : null,
    tabId: tab?.id,
    existing,
    targets,
  });
}

export interface DocumentEffectsProps {
  readonly session: SessionStore;
  readonly tier: DeviceTier;
  readonly t: Translator;
}

/**
 * `useDocumentEffects` in a component of its own, rendering nothing. What these effects follow
 * (the viewer, the inventory revision, the marks, the file's annotations) changes several times
 * while a document opens, and each change would re-render whatever called the hook: called by the
 * shell, that is every layout component under it, for a render that draws nothing new.
 */
export function DocumentEffects({ session, tier, t }: DocumentEffectsProps): null {
  const { activeTab, activeHandle, reach } = useEditState(session, tier);
  useDocumentEffects({ session, t, tab: activeTab, handle: activeHandle });
  useHistoryLimitNotice(activeTab, reach, t);
  return null;
}
