import type { SessionStore } from 'pdf-model';
import type { Translator } from 'pdf-shared';
import { cancelOperation, coreStore } from './core-store';
import { showResult } from './toast-store';

/** The document in front and the version it shows. */
function documentState(session: SessionStore): string | undefined {
  const tab = session.active;
  return tab === null ? undefined : `${tab.id} ${tab.working.stateId}`;
}

/**
 * "Stop": ask the running operation to end. It holds the document until its engine lets go, and only
 * then is it known whether it was in time; an operation that finished anyway has said so itself.
 */
export function stopOperation(session: SessionStore, t: Translator): void {
  const { operation, stopping } = coreStore.get();
  if (operation === null || stopping) return;
  const before = documentState(session);
  coreStore.set({ stopping: true });
  const unsubscribe = coreStore.subscribe(() => {
    if (coreStore.get().operation === operation) return;
    unsubscribe();
    if (documentState(session) === before) showResult(t('progress.stopped'));
  });
  cancelOperation();
}
