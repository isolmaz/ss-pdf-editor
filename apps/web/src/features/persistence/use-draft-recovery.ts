import { type Draft, type DraftInventory, isRestorable, lacksHistory, sortDrafts } from 'pdf-model';
import { ToolError, type Translator } from 'pdf-shared';
import { useEffect } from 'react';
import { loadRecentDocuments } from '../../recent';
import { pruneRecentHandles } from '../../recent-handles';
import { showFailure, showProblem, showResult } from '../core/toast-store';
import { hideStartScreen } from '../open/open-store';
import { claimWithPatience, type RestoreHost, restoreDraft } from './draft-restore';
import { sweepVault } from './draft-vault';
import { draftStorage, ownsDraft } from './persistence-store';

export interface RecoveryHost extends RestoreHost {
  /**
   * The translator, read when a notice is worded and deliberately not a dependency of the
   * recovery effect: a dependency on it would replay recovery over tabs that are already open
   * when the interface language changes, restoring every draft a second time.
   */
  readonly translator: { readonly current: Translator };
}

/**
 * Drafts: the model data of every open tab that is not sensitive, beside the copy of its source
 * stored when it was opened and the produced versions the draft keeps. On startup the restorable drafts come back as tabs so closing the
 * browser is not losing work.
 */
export function useDraftRecovery({ store, translator, openAndFingerprint }: RecoveryHost): void {
  useEffect(() => {
    let disposed = false;
    void (async () => {
      const storage = draftStorage();
      const inventory: DraftInventory =
        storage.readDraftInventory !== undefined
          ? await storage.readDraftInventory()
          : { drafts: await storage.readDrafts(), unreadable: [] };
      if (inventory.enumerationFailed === true) {
        if (!disposed) showProblem(translator.current('error.write-failed.message'));
        return;
      }
      if (inventory.unreadable.length > 0 && !disposed) {
        showProblem(translator.current('draft.corrupt', { count: inventory.unreadable.length }));
      }
      const drafts = sortDrafts(inventory.drafts);
      const isOpen = (id: string): boolean => store.getSnapshot().tabs.some((tab) => tab.id === id);
      let restored = 0;
      let withoutHistory = 0;
      /** Bring `batch` back and say what came of it; `false` when the shell went away meanwhile. */
      const restoreAll = async (batch: readonly Draft[]): Promise<boolean> => {
        const before = restored;
        let failure: ToolError | null = null;
        for (const draft of batch) {
          // Each draft is read inside its own guard: the source of one that cannot be read is
          // reported and skipped, and the others still come back.
          try {
            const outcome = await restoreDraft({ store, openAndFingerprint }, draft, {
              activate: false,
              cancelled: () => disposed,
            });
            if (outcome.kind === 'cancelled') return false;
            if (outcome.kind === 'restored') {
              restored += 1;
              if (lacksHistory(draft)) withoutHistory += 1;
              // A restored tab is in front only when nothing was open before it (`activate: false`),
              // and then the start screen, which covers the editor until a document is shown, steps
              // aside. A document the user opened meanwhile is in front instead and the screen is
              // theirs: they may have gone back to it.
              if (store.getSnapshot().activeId === outcome.tab.id) hideStartScreen();
            }
          } catch (error) {
            failure =
              error instanceof ToolError ? error : new ToolError('corrupt-document', { engine: 'model' });
          }
        }
        if (!disposed && failure !== null) {
          showFailure(failure, translator.current);
        } else if (!disposed && restored > before && inventory.unreadable.length === 0) {
          showResult(
            withoutHistory === 0
              ? translator.current('draft.restored', { count: restored })
              : translator.current('draft.restoredNoHistory', { count: restored, withoutHistory }),
          );
        }
        return true;
      };
      // Another window that has a draft's document open owns it, and restoring it here would
      // put the same id in two windows. What is free comes back at once; a draft that seems to be
      // another window's comes back after it if that window turns out to be closing.
      const waiting = drafts.filter((draft) => isRestorable(draft) && !isOpen(draft.id));
      const free = await Promise.all(waiting.map((draft) => ownsDraft(draft.id)));
      if (!(await restoreAll(waiting.filter((_draft, index) => free[index])))) return;
      const held = waiting.filter((_draft, index) => !free[index]);
      const freed = await Promise.all(held.map((draft) => claimWithPatience(draft.id, () => disposed)));
      if (!(await restoreAll(held.filter((_draft, index) => freed[index])))) return;
      // Handles nothing needs any more are forgotten — after the restore, which reads them. A
      // document open now and a draft the vault holds keep theirs whatever the recent list says:
      // a restored tab without its handle could only Export.
      if (!disposed) {
        const needed = new Set([
          ...loadRecentDocuments().map((item) => item.id),
          ...store.getSnapshot().tabs.map((tab) => tab.id),
          ...drafts.map((draft) => draft.id),
        ]);
        await pruneRecentHandles(needed);
      }
      // Blobs nothing references any more (a document closed in another session, a draft deleted
      // by hand) are swept once the drafts that do reference blobs are back.
      if (!disposed) await sweepVault(store);
    })().catch(() => {
      // The vault could not be read at all (not one draft: those are guarded above): the
      // failure is the user's to know, and never an unhandled rejection with no notice.
      if (!disposed) showProblem(translator.current('error.write-failed.message'));
    });
    return () => {
      disposed = true;
    };
  }, [store, translator, openAndFingerprint]);
}
