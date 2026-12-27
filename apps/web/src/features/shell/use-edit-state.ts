/**
 * What the shell derives from the session for the document on screen: the active tab and its
 * engine handle, the device tier's verdict on it, and whether it may be edited now. Every layout
 * component that needs one of these reads it here, so each re-renders on the change it depends
 * on rather than through the shell.
 */

import type { PdfDocumentHandle } from 'pdf-core/engines/pdfjs-handle';
import { type HistoryReach, type SessionStore, type SessionTab, workingPageCount } from 'pdf-model';
import type { DeviceTier, LimitVerdict } from 'pdf-shared';
import { useMemo, useSyncExternalStore } from 'react';
import { useCore } from '../core/core-store';
import { documentVerdict, isEditable } from '../core/document';
import { useDocumentHandle } from '../core/handles';
import { currentFacts, currentFactsError, factsStore } from '../facts/facts-store';
import { currentForms, formsStore } from '../forms/forms-store';
import { useOpen } from '../open/open-store';
import { useSave } from '../save/save-store';

export interface EditState {
  readonly activeTab: SessionTab | null;
  readonly activeId: string | null;
  readonly tabs: readonly SessionTab[];
  /** How many steps undo and redo can take in the active tab. */
  readonly reach: HistoryReach;
  readonly activeHandle: PdfDocumentHandle | null;
  readonly pageCount: number;
  readonly verdict: LimitVerdict;
  /** Editing is off in viewing mode. */
  readonly viewingOnly: boolean;
  /** The tab is a protected document nothing can be written to. */
  readonly locked: boolean;
  /** Editing is off in viewing mode, while the tab is protected and while an operation runs. */
  readonly canEdit: boolean;
  /**
   * The document's facts and form inventory are read, so a write can be verified. Never for a
   * `locked` tab: the check opens the written file, which takes the password.
   */
  readonly canPrepareWrite: boolean;
  /** One of the two could not be read: only reading again, which the user asks for, can change that. */
  readonly readFailed: boolean;
  /** No editor is shown: no document, no engine handle yet, or the start screen is asked for. */
  readonly isHome: boolean;
}

/** Starts `listener` on a change of either store the write verdict reads. */
function subscribeInspections(listener: () => void): () => void {
  const stops = [factsStore.subscribe(listener), formsStore.subscribe(listener)];
  return () => {
    for (const stop of stops) stop();
  };
}

/**
 * How far the facts and the form inventory of `tab`'s current version are read. Only the
 * verdict is subscribed to, not the facts or the inventory themselves: the facts arriving, or the
 * inventory starting to be read, would otherwise re-render every reader of this hook for a
 * verdict that did not change.
 */
function useInspection(tab: SessionTab | null): 'read' | 'failed' | 'reading' {
  return useSyncExternalStore(subscribeInspections, () => {
    const forms = currentForms(tab);
    if (currentFacts(tab) !== null && forms?.fields !== undefined) return 'read';
    return currentFactsError(tab) !== null || forms?.error !== undefined ? 'failed' : 'reading';
  });
}

export function useEditState(session: SessionStore, tier: DeviceTier): EditState {
  const snapshot = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const activeTab = snapshot.tabs.find((tab) => tab.id === snapshot.activeId) ?? null;
  const activeHandle = useDocumentHandle(activeTab?.id ?? null);
  const lockedTabs = useOpen((state) => state.lockedTabs);
  const showHomeScreen = useOpen((state) => state.showHomeScreen);
  const busy = useCore((state) => state.busy || state.formRunning);
  const viewerShowsHandle = useSave(
    (state) => activeHandle !== null && state.viewer?.document === activeHandle,
  );
  const inspection = useInspection(activeTab);
  const verdict = useMemo(() => documentVerdict(activeTab, tier), [activeTab, tier]);
  const viewingOnly = verdict.kind === 'viewing-only';
  const locked = activeTab !== null && lockedTabs.has(activeTab.id);
  const canEdit = isEditable({
    tab: activeTab,
    handle: activeHandle,
    viewerShowsHandle,
    verdict,
    locked,
    busy,
  });
  return {
    activeTab,
    activeId: snapshot.activeId,
    tabs: snapshot.tabs,
    reach: snapshot.reach,
    activeHandle,
    pageCount: activeTab === null ? 0 : workingPageCount(activeTab),
    verdict,
    viewingOnly,
    locked,
    canEdit,
    canPrepareWrite: activeTab !== null && inspection === 'read' && !locked && !busy,
    readFailed: inspection === 'failed',
    isHome: activeTab === null || activeHandle === null || showHomeScreen,
  };
}
