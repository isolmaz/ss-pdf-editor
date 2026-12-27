// @vitest-environment happy-dom
/**
 * "Delete all local data": every store the editor writes is emptied and nothing else on the origin
 * is touched, what could not be deleted is named, and nothing comes back by itself. The browser's
 * stores are in-memory stand-ins; everything above them is the real code.
 */

import { SessionStore } from 'pdf-model';
import { createTranslator } from 'pdf-shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { annotationsStore, initialAnnotationsState } from '../annotations/annotations-store';
import { armStampTool, coreStore, initialCoreState, selectTool } from '../core/core-store';
import { toastText } from '../core/toast.fixtures';
import { clearToasts } from '../core/toast-store';
import { trustStore } from '../facts/trust-store';
import { stampsStore } from '../stamps/stamps-store';
import { deleteLocalData } from './delete-local-data';
import {
  copiesPurged,
  draftWritten,
  holdsUnprotectedWork,
  keepsCopies,
  persistenceStore,
  resetPersistence,
} from './persistence-store';
import { fakeChannel, openTab } from './vault.fixtures';

const t = createTranslator('en');

/**
 * One IndexedDB database per name, each a set of object stores. A name in `failing` aborts its
 * transaction and is blocked when deleted; `open <name>` and `delete <name>` refuse that request.
 */
function fakeIndexedDb(databases: Map<string, Map<string, Map<string, unknown>>>, failing: Set<string>) {
  return {
    open: (name: string) => {
      const request: Record<string, unknown> & { onsuccess?: () => void; onupgradeneeded?: () => void } = {};
      queueMicrotask(() => {
        if (failing.has(`open ${name}`)) {
          request.error = new Error('refused');
          (request as { onerror?: () => void }).onerror?.();
          return;
        }
        const existing = databases.get(name);
        const stores = existing ?? new Map<string, Map<string, unknown>>();
        databases.set(name, stores);
        request.result = {
          createObjectStore: (store: string) => stores.set(store, new Map()),
          close: () => undefined,
          transaction: (store: string) => {
            const transaction: { oncomplete?: () => void; onabort?: () => void; error?: Error } = {};
            queueMicrotask(() => {
              if (failing.has(name)) {
                transaction.error = new Error('aborted');
                transaction.onabort?.();
              } else transaction.oncomplete?.();
            });
            return Object.assign(transaction, {
              objectStore: () => ({
                clear: () => {
                  if (!failing.has(name)) stores.get(store)?.clear();
                },
              }),
            });
          },
        };
        if (existing === undefined) request.onupgradeneeded?.();
        request.onsuccess?.();
      });
      return request;
    },
    deleteDatabase: (name: string) => {
      const request: { onsuccess?: () => void; onerror?: () => void; onblocked?: () => void; error?: Error } =
        {};
      queueMicrotask(() => {
        if (failing.has(name)) return request.onblocked?.();
        if (failing.has(`delete ${name}`)) {
          request.error = new Error('refused');
          return request.onerror?.();
        }
        databases.delete(name);
        request.onsuccess?.();
      });
      return request;
    },
  };
}

let databases: Map<string, Map<string, Map<string, unknown>>>;
let failing: Set<string>;
let cacheNames: Set<string>;
let removeEntry: ReturnType<typeof vi.fn>;

const notice = toastText;

beforeEach(() => {
  coreStore.set(initialCoreState());
  clearToasts();
  annotationsStore.set({ ...initialAnnotationsState(), author: 'Ada' });
  trustStore.set({
    roots: [{ id: 'root' }] as never,
    rootBytes: [new Uint8Array([1])],
    lists: [{ id: 'list' }] as never,
    listBytes: [new Uint8Array([2])],
  });
  resetPersistence();
  persistenceStore.set({ channel: fakeChannel() });
  failing = new Set();
  databases = new Map([
    ['keyval-store', new Map([['keyval', new Map<string, unknown>([['./tur.traineddata', {}]])]])],
    ['pdf-editor-recent', new Map([['handles', new Map<string, unknown>([['a', {}]])]])],
    ['another-app', new Map([['rows', new Map<string, unknown>([['kept', 1]])]])],
  ]);
  cacheNames = new Set(['pdf-editor-static-1', 'pdf-editor-static-2', 'landing-1']);
  removeEntry = vi.fn(async () => undefined);
  vi.stubGlobal('indexedDB', fakeIndexedDb(databases, failing));
  vi.stubGlobal('caches', {
    keys: async () => [...cacheNames],
    delete: async (name: string) => cacheNames.delete(name),
  });
  vi.stubGlobal('navigator', { storage: { getDirectory: async () => ({ removeEntry }) } });
  localStorage.clear();
  for (const key of [
    'pdf_editor_recent_docs_v1',
    'pdf-editor.signatures.v1',
    'pdf_editor_author_v1',
    'pdf_editor_vault_announce_v1',
    'pdf-editor.theme',
    'another-app',
  ])
    localStorage.setItem(key, 'x');
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('deleteLocalData', () => {
  it('empties every store of the editor and touches nothing else on the origin', async () => {
    stampsStore.set({
      savedSignatures: [{ id: 's', role: 'signature', dataUrl: 'data:,', width: 1, height: 1 }],
    });
    armStampTool({ role: 'signature' } as never);
    const recentListRead = vi.fn();
    window.addEventListener('storage', recentListRead);
    await deleteLocalData(new SessionStore(), t);
    window.removeEventListener('storage', recentListRead);

    expect(removeEntry).toHaveBeenCalledWith('pdf-editor', { recursive: true });
    expect(databases.get('pdf-editor-recent')?.get('handles')?.size).toBe(0);
    expect([...databases.keys()]).toEqual(['pdf-editor-recent', 'another-app']);
    expect(databases.get('another-app')?.get('rows')?.size).toBe(1);
    expect(Object.keys(localStorage)).toEqual(['another-app']);
    expect([...cacheNames]).toEqual(['landing-1']);
    expect(notice()).toBe(t('vault.allDeleted'));
    // What is on screen or in use follows the stores.
    expect(recentListRead).toHaveBeenCalledOnce();
    expect(annotationsStore.get().author).toBe('');
    expect(stampsStore.get().savedSignatures).toEqual([]);
    expect(coreStore.get()).toMatchObject({ canvasTool: 'select', pendingStamp: null });
    expect(trustStore.get()).toEqual({ roots: [], rootBytes: [], lists: [], listBytes: [] });
  });

  it('keeps open documents out of the vault until they change, and counts their work as unprotected', async () => {
    const session = new SessionStore();
    const tab = openTab(session);
    session.setOverlays(tab.id, { annotations: ['mark'] }, 'ann.engineEdit');
    const edited = session.active;
    if (edited === null) throw new Error('no tab');
    draftWritten(edited);
    await deleteLocalData(session, t);
    expect(keepsCopies(edited)).toBe(false);
    expect(holdsUnprotectedWork(session.getSnapshot())).toBe(true);
    session.setOverlays(tab.id, { annotations: [] }, 'ann.engineEdit');
    expect(session.getSnapshot().tabs.map(keepsCopies)).toEqual([true]);
    copiesPurged(edited);
  });

  it('names what could not be deleted and still deletes the rest', async () => {
    removeEntry.mockRejectedValue(new DOMException('locked', 'NoModificationAllowedError'));
    failing.add('open pdf-editor-recent').add('keyval-store');
    await deleteLocalData(new SessionStore(), t);
    expect(notice()).toBe(
      t('vault.allDeletedPartly', {
        items: [t('vault.store.documents'), t('vault.store.handles'), t('vault.store.models')].join(', '),
      }),
    );
    expect(Object.keys(localStorage)).toEqual(['another-app']);
    expect([...cacheNames]).toEqual(['landing-1']);
    // The certificates are still stored, so they are still in use.
    expect(trustStore.get().roots).toHaveLength(1);
  });

  it.each([
    { what: 'the handles, when their transaction aborts', fails: 'pdf-editor-recent', store: 'handles' },
    { what: 'the models, when the browser refuses', fails: 'delete keyval-store', store: 'models' },
  ] as const)('names what the browser kept: $what', async ({ fails, store }) => {
    failing.add(fails);
    await deleteLocalData(new SessionStore(), t);
    expect(notice()).toBe(t('vault.allDeletedPartly', { items: t(`vault.store.${store}`) }));
    expect([...cacheNames]).toEqual(['landing-1']);
  });

  it('leaves a store for the next file handle on a device that holds none yet', async () => {
    databases.delete('pdf-editor-recent');
    await deleteLocalData(new SessionStore(), t);
    // The recent list opens the same version, so it adds no store to a database that lacks it.
    expect(databases.get('pdf-editor-recent')?.has('handles')).toBe(true);
    expect(notice()).toBe(t('vault.allDeleted'));
  });

  it('deletes nothing while another window of the editor is open: its drafts protect its unsaved work', async () => {
    persistenceStore.set({ channel: fakeChannel({ otherWindowsOpen: async () => true }) });
    await deleteLocalData(new SessionStore(), t);
    expect(notice()).toBe(t('vault.allOtherWindows'));
    expect(removeEntry).not.toHaveBeenCalled();
    expect(localStorage.getItem('pdf_editor_author_v1')).toBe('x');
  });

  it('leaves a tool that holds nothing stored armed', async () => {
    selectTool('ink');
    await deleteLocalData(new SessionStore(), t);
    expect(coreStore.get().canvasTool).toBe('ink');
  });

  it('deletes the offline files only once each worker has ended its copy', async () => {
    const ended: string[] = [];
    const worker = (name: string) => ({
      postMessage: (message: unknown, [port]: MessagePort[]) => {
        expect(message).toEqual({ type: 'STOP_COPIES' });
        setTimeout(() => {
          // What the copy wrote last, before it ended.
          cacheNames.add(`pdf-editor-static-${name}`);
          ended.push(name);
          port?.postMessage({ type: 'COPIES_STOPPED' });
        }, 20);
      },
    });
    vi.stubGlobal('navigator', {
      storage: { getDirectory: async () => ({ removeEntry }) },
      serviceWorker: {
        getRegistration: async () => ({
          active: worker('old'),
          waiting: worker('new'),
          installing: worker('newest'),
        }),
      },
    });
    await deleteLocalData(new SessionStore(), t);
    expect(ended.sort()).toEqual(['new', 'newest', 'old']);
    expect([...cacheNames]).toEqual(['landing-1']);
    expect(notice()).toBe(t('vault.allDeleted'));
  });

  it('creates no store for the language models where none was left', async () => {
    databases.delete('keyval-store');
    await deleteLocalData(new SessionStore(), t);
    expect(databases.has('keyval-store')).toBe(false);
    expect(notice()).toBe(t('vault.allDeleted'));
  });

  it('counts a browser that holds no files of the editor as emptied', async () => {
    removeEntry.mockRejectedValue(new DOMException('missing', 'NotFoundError'));
    await deleteLocalData(new SessionStore(), t);
    expect(notice()).toBe(t('vault.allDeleted'));
  });

  it.each([
    { why: 'no lock manager', channel: fakeChannel({ otherWindowsOpen: async () => null }) },
    { why: 'no channel', channel: null },
  ])('deletes nothing when nobody can say whether another window is open: $why', async ({ channel }) => {
    persistenceStore.set({ channel });
    await deleteLocalData(new SessionStore(), t);
    expect(notice()).toBe(t('vault.allWindowsUnknown'));
    expect(removeEntry).not.toHaveBeenCalled();
    expect(localStorage.getItem('pdf_editor_author_v1')).toBe('x');
  });
});
