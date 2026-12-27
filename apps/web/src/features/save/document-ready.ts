import type { SessionStore } from 'pdf-model';
import { readOnlyReason } from '../core/document';
import { currentFacts, currentFactsError, factsStore } from '../facts/facts-store';
import { currentForms, formsStore } from '../forms/forms-store';
import { saveStore } from './save-store';

/**
 * Resolves once the version in front can be worked with: the viewer shows it, and the facts and form
 * fields a write needs of it are read, or cannot be. A change of the document starts all of that again.
 */
export function documentReady(session: SessionStore): Promise<void> {
  const ready = () => {
    const tab = session.active;
    const forms = currentForms(tab);
    return (
      tab === null ||
      (readOnlyReason(session) !== 'open.progress' &&
        (currentFacts(tab) !== null || currentFactsError(tab) !== null) &&
        (forms?.fields !== undefined || forms?.error !== undefined))
    );
  };
  return new Promise((resolve) => {
    const check = () => {
      if (!ready()) return;
      for (const stop of stops) stop();
      resolve();
    };
    const stops = [session, saveStore, factsStore, formsStore].map((store) => store.subscribe(check));
    check();
  });
}
