/**
 * "Delete all local data": empties every store this editor writes on the device, in one action.
 *
 * | Store | What it holds |
 * |---|---|
 * | origin private file system, `pdf-editor` | drafts, document copies, certificates, revocation lists |
 * | IndexedDB `pdf-editor-recent` | the handles that reopen recent files |
 * | IndexedDB `keyval-store` | language models an older installation may hold; nothing writes it |
 * | `localStorage`, keys of the editor | recent files, saved signatures, author, preferences |
 * | Cache Storage, `pdf-editor-static-*` | the application's own files for offline use |
 *
 * The origin also serves other pages, so only the editor's own names are touched.
 */

import type { SessionStore } from 'pdf-model';
import type { MessageKey, Translator } from 'pdf-shared';
import { removeAppFiles } from '../../drafts';
import { annotationsStore } from '../annotations/annotations-store';
import { coreStore, selectTool } from '../core/core-store';
import { showProblem, showResult } from '../core/toast-store';
import { trustStore } from '../facts/trust-store';
import { stampsStore } from '../stamps/stamps-store';
import { copiesPurged, persistedKeysForgotten, persistenceStore, queueVaultWrite } from './persistence-store';

/**
 * Empty one IndexedDB object store. The database itself stays, with its store: whoever wrote it
 * opens it without creating the store again.
 */
async function emptyObjectStore(database: string, store: string): Promise<void> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(database, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(store);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    const transaction = db.transaction(store, 'readwrite');
    transaction.objectStore(store).clear();
    await new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
}

/** Remove a database nothing uses; one that does not exist is not created. */
function deleteLeftoverDatabase(name: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(name);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error(`${name} is open in another page`));
  });
}

/** The files, and what this window read from them: a certificate that is gone judges nothing. */
async function deleteFiles(): Promise<void> {
  await removeAppFiles();
  trustStore.set({ roots: [], rootBytes: [], lists: [], listBytes: [] });
}

async function deleteSettings(): Promise<void> {
  for (const key of Object.keys(localStorage)) if (/^pdf[-_]editor/.test(key)) localStorage.removeItem(key);
  annotationsStore.set({ author: '' });
  stampsStore.set({ savedSignatures: [] });
  // A kept signature already picked would still go on the next page that is clicked.
  if (coreStore.get().pendingStamp !== null) selectTool('select');
  // The browser tells only the other windows that the storage changed.
  window.dispatchEvent(new StorageEvent('storage', { key: null }));
}

/** How long a worker may take to end its copies; one of an older release does not know the request. */
const STOP_WAIT_MS = 3000;

/** Ends what a worker may be storing, at its install, by itself or for Prepare: it would write on into the deleted cache. */
async function stopOfflineCopies(): Promise<void> {
  const registration = await navigator.serviceWorker?.getRegistration('/editor/');
  const workers = [registration?.active, registration?.waiting, registration?.installing].filter(
    (worker) => worker != null,
  );
  await Promise.all(
    workers.map(
      (worker) =>
        new Promise<void>((resolve) => {
          const { port1, port2 } = new MessageChannel();
          const end = () => {
            clearTimeout(timer);
            port1.close();
            resolve();
          };
          const timer = setTimeout(end, STOP_WAIT_MS);
          port1.onmessage = end;
          worker.postMessage({ type: 'STOP_COPIES' }, [port2]);
        }),
    ),
  );
}

async function deleteOfflineFiles(): Promise<void> {
  await stopOfflineCopies();
  for (const name of await caches.keys()) {
    if (name.startsWith('pdf-editor-static-')) await caches.delete(name);
  }
}

const STORES: readonly { readonly label: MessageKey; readonly empty: () => Promise<void> }[] = [
  { label: 'vault.store.documents', empty: deleteFiles },
  { label: 'vault.store.handles', empty: () => emptyObjectStore('pdf-editor-recent', 'handles') },
  { label: 'vault.store.models', empty: () => deleteLeftoverDatabase('keyval-store') },
  { label: 'vault.store.settings', empty: deleteSettings },
  { label: 'vault.store.offline', empty: deleteOfflineFiles },
];

/**
 * Empty every store and say what came of it, naming any that could not be emptied. Open documents
 * stay open, and none of them is stored again before its next change (`copiesPurged`).
 *
 * While another window of the editor is open nothing is deleted: that window counts on its drafts
 * to protect unsaved work and would close without a question. Nor when nobody can say whether there
 * is one: the user is told to close them all and clear the site data in the browser instead.
 */
export async function deleteLocalData(session: SessionStore, t: Translator): Promise<void> {
  const others = (await persistenceStore.get().channel?.otherWindowsOpen()) ?? null;
  if (others !== false) {
    showProblem(t(others === null ? 'vault.allWindowsUnknown' : 'vault.allOtherWindows'));
    return;
  }
  const kept: string[] = [];
  await queueVaultWrite(async () => {
    for (const { label, empty } of STORES) {
      try {
        await empty();
      } catch {
        kept.push(t(label));
      }
    }
    for (const tab of session.getSnapshot().tabs) {
      persistedKeysForgotten(tab.id);
      copiesPurged(tab);
    }
  });
  if (kept.length === 0) showResult(t('vault.allDeleted'));
  else showProblem(t('vault.allDeletedPartly', { items: kept.join(', ') }));
}
