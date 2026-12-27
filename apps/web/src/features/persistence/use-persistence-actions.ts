import type { SessionStore } from 'pdf-model';
import type { Translator } from 'pdf-shared';
import { useMemo } from 'react';
import type { OptionalCapability } from '../../offline';
import { showFailure } from '../core/toast-store';
import { deleteLocalData } from './delete-local-data';
import { toggleSensitiveSession } from './draft-persist';
import { purgeActiveDocument } from './draft-vault';
import type * as OfflineCommands from './offline-actions';

export interface PersistenceActions {
  /** Flip the active document's sensitive-session opt-out, removing what was stored when it turns on. */
  readonly toggleSensitiveSession: () => void;
  /** Forget the active document: its manifest, its blobs and the handle that reopens its file. */
  readonly purgeActiveDocument: () => Promise<void>;
  /** Empty every store this editor writes on the device. */
  readonly deleteLocalData: () => Promise<void>;
  /** Say what the service worker's cache holds for this build. */
  readonly checkOffline: () => Promise<void>;
  /** Fill the cache for the capabilities core editing needs. */
  readonly prepareOfflinePackages: (extra?: OptionalCapability) => Promise<void>;
}

/** Loads the offline commands, which are no part of the first paint, and runs one of them. */
async function withOffline(
  t: Translator,
  run: (commands: typeof OfflineCommands) => Promise<void>,
): Promise<void> {
  try {
    await run(await import('./offline-actions'));
  } catch (error) {
    showFailure(error, t);
  }
}

/** The persistence commands bound to the shell's session and translator. */
export function usePersistenceActions(session: SessionStore, t: Translator): PersistenceActions {
  return useMemo(
    () => ({
      toggleSensitiveSession: () => toggleSensitiveSession(session, t),
      purgeActiveDocument: () => purgeActiveDocument(session, t),
      deleteLocalData: () => deleteLocalData(session, t),
      checkOffline: () => withOffline(t, ({ checkOffline }) => checkOffline(t)),
      prepareOfflinePackages: (extra) =>
        withOffline(t, ({ prepareOfflinePackages }) => prepareOfflinePackages(t, extra)),
    }),
    [session, t],
  );
}
