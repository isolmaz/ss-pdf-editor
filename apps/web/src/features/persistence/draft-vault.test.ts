/**
 * Removing documents from the vault: a forget deletes only what nothing else references and
 * nothing at all when the inventory is incomplete; the purge refuses without the other windows and
 * says what happened, and the sweep, which runs by itself at start-up, refuses silently.
 */

import { type Draft, type DraftSnapshot, SessionStore, type SessionTab } from 'pdf-model';
import { createTranslator } from 'pdf-shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addRecentDocument, loadRecentDocuments, saveRecentDocuments } from '../../recent';
import { coreStore, initialCoreState } from '../core/core-store';
import { toastText } from '../core/toast.fixtures';
import { clearToasts } from '../core/toast-store';
import {
  announceOpenKeys,
  forgetDocument,
  forgetDraft,
  openVaultKeys,
  purgeActiveDocument,
  readInventory,
  sweepVault,
} from './draft-vault';
import {
  draftWritten,
  holdsUnprotectedWork,
  persistedKeysRecorded,
  persistenceStore,
  resetPersistence,
} from './persistence-store';
import { fakeChannel, type MemoryStorage, manifest, memoryStorage, openTab } from './vault.fixtures';

/** The stored handles by entry id: a handle is the path of its file here. */
const handles = vi.hoisted(() => {
  const stored = new Map<string, unknown>();
  return {
    stored,
    deleteRecentHandle: vi.fn(),
    recentHandlesOf: vi.fn(async (file: unknown) =>
      [...stored].filter(([, path]) => path === file).map(([id]) => id),
    ),
    pruneRecentHandles: async (keep: ReadonlySet<string>) => {
      for (const id of [...stored.keys()]) if (!keep.has(id)) stored.delete(id);
    },
  };
});
vi.mock('../../recent-handles', () => handles);

const t = createTranslator('en');
let storage: MemoryStorage;

function notice(): string | null {
  return toastText();
}

beforeEach(() => {
  coreStore.set(initialCoreState());
  clearToasts();
  resetPersistence();
  handles.deleteRecentHandle.mockReset();
  handles.stored.clear();
  handles.deleteRecentHandle.mockImplementation(async (id: string) => {
    handles.stored.delete(id);
  });
  storage = memoryStorage();
  persistenceStore.set({ draftStorage: storage, channel: fakeChannel() });
});

describe('readInventory', () => {
  it('is what the storage lists', async () => {
    storage.drafts.set('a', manifest('a'));
    expect(await readInventory()).toEqual({ drafts: [manifest('a')], unreadable: [] });
  });

  it('falls back to the plain draft list for a storage that cannot say what it could not read', async () => {
    storage.drafts.set('a', manifest('a'));
    delete storage.readDraftInventory;
    expect(await readInventory()).toEqual({ drafts: [manifest('a')], unreadable: [] });
  });

  it('says the enumeration failed when the storage throws', async () => {
    storage.failInventory = true;
    expect(await readInventory()).toEqual({ drafts: [], unreadable: [], enumerationFailed: true });
  });
});

describe('openVaultKeys', () => {
  it('lists what each open document holds, without the excluded one', () => {
    const session = new SessionStore();
    const first = openTab(session, 'one');
    const second = openTab(session, 'two', 'b.pdf');
    persistedKeysRecorded(second.id, ['snapshot-1']);
    expect(openVaultKeys(session)).toEqual([
      { source: 'src-one', snapshots: [] },
      { source: 'src-two', snapshots: ['snapshot-1'] },
    ]);
    expect(openVaultKeys(session, first.id)).toEqual([{ source: 'src-two', snapshots: ['snapshot-1'] }]);
  });
});

describe('forgetDraft', () => {
  it('removes the manifest and the blobs nothing else references', async () => {
    const session = new SessionStore();
    const tab = openTab(session, 'one');
    storage.drafts.set(
      tab.id,
      manifest(tab.id, { sourceKey: 'src-one', snapshots: [snapshotKey('snapshot-1')] }),
    );
    storage.sources.set('src-one', new Uint8Array([1]));
    storage.sources.set('snapshot-1', new Uint8Array([2]));
    persistedKeysRecorded(tab.id, ['snapshot-1']);
    session.closeTab(tab.id);

    expect(await forgetDraft(session, tab.id)).toEqual(['src-one', 'snapshot-1']);
    expect(storage.drafts.size).toBe(0);
    expect(storage.sources.size).toBe(0);
  });

  it('removes what this window wrote when no manifest is stored for the document', async () => {
    const session = new SessionStore();
    storage.sources.set('snapshot-1', new Uint8Array([2]));
    persistedKeysRecorded('gone', ['snapshot-1']);
    expect(await forgetDraft(session, 'gone')).toEqual(['snapshot-1']);
    expect(storage.sources.size).toBe(0);
  });

  it('keeps a source another stored document, an open document or another window still references', async () => {
    const session = new SessionStore();
    const open = openTab(session, 'shared');
    storage.drafts.set('target', manifest('target', { sourceKey: 'src-shared' }));
    storage.drafts.set('other', manifest('other', { sourceKey: 'src-shared' }));
    storage.sources.set('src-shared', new Uint8Array([1]));
    expect(await forgetDraft(session, 'target')).toEqual([]);
    expect(storage.drafts.has('target')).toBe(false);
    expect(storage.sources.has('src-shared')).toBe(true);

    storage.drafts.delete('other');
    expect(await forgetDraft(session, 'target')).toEqual([]);
    session.closeTab(open.id);
    persistenceStore.set({ channel: fakeChannel({ peerReferences: () => ['src-shared'] }) });
    expect(await forgetDraft(session, 'target')).toEqual([]);
    expect(storage.sources.has('src-shared')).toBe(true);
  });

  it('removes the manifest without the channel, and keeps the blob it cannot plan', async () => {
    persistenceStore.set({ channel: null });
    storage.drafts.set('a', manifest('a'));
    storage.sources.set('src-a', new Uint8Array([1]));
    expect(await forgetDraft(new SessionStore(), 'a')).toBeNull();
    // The manifest is the restore key; the blob is left for a complete sweep.
    expect(storage.drafts.has('a')).toBe(false);
    expect(storage.sources.has('src-a')).toBe(true);
  });

  it.each([
    ['an unreadable manifest', { drafts: [manifest('a')], unreadable: ['damaged.json'] }],
    ['an enumeration that failed', { drafts: [], unreadable: [], enumerationFailed: true }],
  ])('removes the manifest but keeps the blob for %s', async (_name, inventory) => {
    storage.inventory = inventory;
    storage.drafts.set('a', manifest('a'));
    storage.sources.set('src-a', new Uint8Array([1]));
    expect(await forgetDraft(new SessionStore(), 'a')).toBeNull();
    expect(storage.drafts.has('a')).toBe(false);
    expect(storage.sources.has('src-a')).toBe(true);
  });
});

function snapshotKey(key: string): DraftSnapshot {
  return { key, id: key, pageCount: 1, inputBytes: 3, labelKey: 'shell.open' };
}

describe('purgeActiveDocument', () => {
  it('does nothing with no document open', async () => {
    await purgeActiveDocument(new SessionStore(), t);
    expect(notice()).toBeNull();
    expect(handles.deleteRecentHandle).not.toHaveBeenCalled();
  });

  it('says there is no channel when the other windows cannot be reached', async () => {
    persistenceStore.set({ channel: null });
    const session = new SessionStore();
    openTab(session);
    await purgeActiveDocument(session, t);
    expect(notice()).toBe(t('vault.purgeNoChannel'));
    expect(handles.deleteRecentHandle).not.toHaveBeenCalled();
  });

  it('forgets the file handle and the stored copies and reports how many blobs left', async () => {
    const session = new SessionStore();
    const tab = openTab(session, 'one');
    storage.drafts.set(tab.id, manifest(tab.id, { sourceKey: 'src-one' }));
    storage.sources.set('src-one', new Uint8Array([1]));
    session.setSensitive(tab.id, true);
    session.closeTab(tab.id);
    const other = openTab(session, 'two', 'b.pdf');
    storage.drafts.set(other.id, manifest(other.id, { sourceKey: 'src-two' }));
    storage.sources.set('src-two', new Uint8Array([2]));
    storage.sources.set('snapshot-1', new Uint8Array([3]));
    persistedKeysRecorded(other.id, ['snapshot-1']);

    await purgeActiveDocument(session, t);
    expect(handles.deleteRecentHandle).toHaveBeenCalledWith(other.id);
    expect(storage.drafts.has(other.id)).toBe(false);
    expect(storage.sources.has('src-one')).toBe(true);
    expect(notice()).toBe(t('vault.purged', { count: 1 }));
  });

  it('says the cleanup was incomplete when the inventory could not be read', async () => {
    storage.failInventory = true;
    const session = new SessionStore();
    openTab(session);
    await purgeActiveDocument(session, t);
    expect(notice()).toBe(t('vault.incomplete'));
  });

  it('words a failure on the notice line', async () => {
    handles.deleteRecentHandle.mockRejectedValue(new Error('locked'));
    const session = new SessionStore();
    openTab(session);
    await purgeActiveDocument(session, t);
    expect(notice()).toBe(`${t('error.write-failed.message')} ${t('error.write-failed.hint')}`);
  });
});

describe('purgeActiveDocument says exactly what happened', () => {
  it('deletes nothing at all, not even the draft, beside a manifest it cannot read', async () => {
    const session = new SessionStore();
    const tab = openTab(session, 'one');
    storage.drafts.set(tab.id, manifest(tab.id, { sourceKey: 'src-one' }));
    storage.sources.set('src-one', new Uint8Array([1]));
    storage.inventory = {
      drafts: [...storage.drafts.values()],
      unreadable: ['broken.json'],
      unreadableText: { 'broken.json': '{ not a manifest' },
    };
    await purgeActiveDocument(session, t);
    expect(notice()).toBe(t('vault.incomplete'));
    expect(storage.drafts.has(tab.id)).toBe(true);
    expect(storage.sources.has('src-one')).toBe(true);
    expect(handles.deleteRecentHandle).not.toHaveBeenCalled();
  });

  it('says that the copy stays while another open window uses it', async () => {
    persistenceStore.set({ channel: fakeChannel({ peerReferences: () => ['src-one'] }) });
    const session = new SessionStore();
    const tab = openTab(session, 'one');
    storage.drafts.set(tab.id, manifest(tab.id, { sourceKey: 'src-one' }));
    storage.sources.set('src-one', new Uint8Array([1]));
    await purgeActiveDocument(session, t);
    expect(notice()).toBe(t('vault.copyKept'));
    expect(storage.drafts.size).toBe(0);
    expect(storage.sources.has('src-one')).toBe(true);
  });

  it.each([
    ['with the copy', [], 'vault.purgedClosedDrafts', { count: 1, drafts: 1 }],
    ['beside a copy that stays', ['src-one'], 'vault.copyKeptClosedDrafts', { count: 1 }],
  ] as const)('says how many drafts of closed windows went, %s', async (_name, peers, key, params) => {
    persistenceStore.set({ channel: fakeChannel({ peerReferences: () => peers }) });
    const session = new SessionStore();
    openTab(session, 'one');
    // `manifest` is a draft with unsaved changes.
    storage.drafts.set('closed', manifest('closed', { sourceKey: 'src-one' }));
    storage.sources.set('src-one', new Uint8Array([1]));
    await purgeActiveDocument(session, t);
    expect(storage.drafts.size).toBe(0);
    expect(notice()).toBe(t(key, params));
    expect(notice()).toContain('1 draft(s) left by closed windows');
  });

  it('finishes for a document whose tab closes meanwhile', async () => {
    const session = new SessionStore();
    const tab = openTab(session, 'one');
    storage.sources.set('src-one', new Uint8Array([1]));
    handles.deleteRecentHandle.mockImplementation(async () => session.closeTab(tab.id));
    await purgeActiveDocument(session, t);
    expect(storage.sources.size).toBe(0);
    expect(notice()).toBe(t('vault.purged', { count: 1 }));
  });

  it('leaves the changes of the purged document unprotected, and other windows free to drop its copy', async () => {
    const announce = vi.fn();
    persistenceStore.set({ channel: fakeChannel({ announce }) });
    const session = new SessionStore();
    const tab = openTab(session, 'one');
    session.setOverlays(tab.id, { annotations: ['mark'] }, 'ann.engineEdit');
    const edited = session.active;
    if (edited === null) throw new Error('no tab');
    draftWritten(edited);
    expect(holdsUnprotectedWork(session.getSnapshot())).toBe(false);
    await purgeActiveDocument(session, t);
    expect(holdsUnprotectedWork(session.getSnapshot())).toBe(true);
    expect(announce).toHaveBeenLastCalledWith([]);
    expect(openVaultKeys(session)).toEqual([]);
  });
});

describe('forgetDocument', () => {
  const bytes = new Uint8Array([1]);

  it('leaves no bytes behind beside an unreadable manifest, and takes one that names the document with it', async () => {
    const session = new SessionStore();
    const tab = openTab(session, 'one');
    storage.drafts.set(tab.id, manifest(tab.id, { sourceKey: 'src-one' }));
    storage.sources.set('src-one', bytes);
    storage.inventory = {
      drafts: [...storage.drafts.values()],
      unreadable: ['newer.json', 'broken.json', 'locked.json'],
      unreadableText: { 'newer.json': '{"name":"a.pdf","sourceKey":"src-one"}', 'broken.json': '{' },
    };
    const deleteDraft = vi.spyOn(storage, 'deleteDraft');
    expect(await forgetDocument(session, tab)).toEqual({ deleted: 1, closedDrafts: 0, copy: 'gone' });
    expect(storage.sources.size).toBe(0);
    expect(deleteDraft.mock.calls.map(([id]) => id).sort()).toEqual([tab.id, 'newer'].sort());
  });

  it('asks which windows have closed before it counts what they use', async () => {
    let peers = ['src-one'];
    persistenceStore.set({
      channel: fakeChannel({
        peerReferences: () => peers,
        forgetClosedWindows: async () => {
          peers = [];
        },
      }),
    });
    const session = new SessionStore();
    const tab = openTab(session, 'one');
    storage.sources.set('src-one', bytes);
    expect(await forgetDocument(session, tab)).toEqual({ deleted: 1, closedDrafts: 0, copy: 'gone' });
    expect(storage.sources.size).toBe(0);
  });

  it('takes the drafts closed windows left of the document, and none of a window or tab that is open', async () => {
    const released: string[] = [];
    persistenceStore.set({
      channel: fakeChannel({
        claimDraft: async (id) => id !== 'live',
        releaseDraft: (id) => released.push(id),
      }),
    });
    const session = new SessionStore();
    const beside = openTab(session, 'one');
    const tab = openTab(session, 'one');
    const snapshot = { ...snapshotKey('snapshot-closed') };
    storage.drafts.set('closed', manifest('closed', { sourceKey: 'src-one', snapshots: [snapshot] }));
    storage.drafts.set('live', manifest('live', { sourceKey: 'src-one' }));
    storage.drafts.set(beside.id, manifest(beside.id, { sourceKey: 'src-one' }));
    storage.drafts.set('unrelated', manifest('unrelated'));
    for (const key of ['src-one', 'snapshot-closed', 'src-unrelated']) storage.sources.set(key, bytes);
    expect(await forgetDocument(session, tab)).toEqual({ deleted: 1, closedDrafts: 1, copy: 'used' });
    expect([...storage.drafts.keys()].sort()).toEqual([beside.id, 'live', 'unrelated'].sort());
    expect([...storage.sources.keys()].sort()).toEqual(['src-one', 'src-unrelated']);
    expect(released).toEqual(['closed']);
    expect(handles.deleteRecentHandle.mock.calls.map(([id]) => id).sort()).toEqual([tab.id, 'closed'].sort());
  });

  it('forgets the recent entries of the same file that no open tab or window holds', async () => {
    const entries = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => entries.get(key) ?? null,
      setItem: (key: string, value: string) => entries.set(key, value),
    });
    persistenceStore.set({ channel: fakeChannel({ claimDraft: async (id) => id !== 'live' }) });
    const session = new SessionStore();
    const tab = openTab(session, 'one');
    const entry = (id: string, name = 'a.pdf', sizeBytes = 3) => ({ id, name, sizeBytes, openedAt: 1 });
    saveRecentDocuments([
      entry(tab.id, 'renamed.pdf', 9),
      entry('closed'),
      entry('live'),
      entry('other', 'b.pdf'),
      entry('longer', 'a.pdf', 4),
    ]);
    await forgetDocument(session, tab);
    expect(loadRecentDocuments().map((item) => item.id)).toEqual(['live', 'other', 'longer']);
    expect(handles.deleteRecentHandle.mock.calls.map(([id]) => id).sort()).toEqual([tab.id, 'closed'].sort());
    vi.unstubAllGlobals();
  });

  it('leaves what may belong to an open window where nobody can say which windows are open', async () => {
    const entries = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => entries.get(key) ?? null,
      setItem: (key: string, value: string) => entries.set(key, value),
    });
    // Without a lock manager every claim is granted, whoever has the draft open.
    persistenceStore.set({ channel: fakeChannel({ otherWindowsOpen: async () => null }) });
    const session = new SessionStore();
    const tab = openTab(session, 'one');
    storage.sources.set('src-one', bytes);
    storage.drafts.set(tab.id, manifest(tab.id, { sourceKey: 'src-one' }));
    storage.drafts.set('elsewhere', manifest('elsewhere', { sourceKey: 'src-one' }));
    const entry = (id: string) => ({ id, name: 'a.pdf', sizeBytes: 3, openedAt: 1 });
    saveRecentDocuments([entry(tab.id), entry('elsewhere')]);
    expect(await forgetDocument(session, tab)).toEqual({ deleted: 0, closedDrafts: 0, copy: 'unchecked' });
    expect([...storage.drafts.keys()]).toEqual(['elsewhere']);
    expect(storage.sources.has('src-one')).toBe(true);
    expect(loadRecentDocuments().map((item) => item.id)).toEqual(['elsewhere']);

    // With nothing of the file left to anybody else, all of it goes.
    storage.drafts.clear();
    saveRecentDocuments([]);
    expect(await forgetDocument(session, tab)).toEqual({ deleted: 1, closedDrafts: 0, copy: 'gone' });
    vi.unstubAllGlobals();
  });

  describe('with the recent list', () => {
    const entries = new Map<string, string>();
    const file = (path: string) => path as unknown as FileSystemFileHandle;
    const entry = (id: string, over: { name?: string; sizeBytes?: number; sha256?: string } = {}) => ({
      id,
      name: 'a.pdf',
      sizeBytes: 3,
      openedAt: 1,
      ...over,
    });
    beforeEach(() => {
      entries.clear();
      vi.stubGlobal('localStorage', {
        getItem: (key: string) => entries.get(key) ?? null,
        setItem: (key: string, value: string) => entries.set(key, value),
      });
    });
    afterEach(() => vi.unstubAllGlobals());

    it('takes the handle of an earlier opening whose entry this one replaced', async () => {
      const session = new SessionStore();
      const first = openTab(session, 'one');
      addRecentDocument({ ...entry(first.id), sha256: 'one' });
      handles.stored.set(first.id, '/a.pdf');
      session.closeTab(first.id);
      // Opened again, once with its handle and once through a picker that gives none.
      const tab = openTab(session, 'one');
      addRecentDocument({ ...entry(tab.id), sha256: 'one' });
      expect(loadRecentDocuments().map((item) => item.id)).toEqual([tab.id]);
      await forgetDocument(session, tab);
      expect([...handles.stored]).toEqual([]);
      expect(loadRecentDocuments()).toEqual([]);
    });

    it.each([
      ['the stored copies', () => vi.spyOn(storage, 'hasSource').mockRejectedValue(new Error('locked'))],
      [
        'the other windows',
        () =>
          persistenceStore.set({
            channel: fakeChannel({ otherWindowsOpen: () => Promise.reject(new Error('locked')) }),
          }),
      ],
    ])(
      'has forgotten the entry and the handle of the document when asking for %s fails',
      async (_name, fail) => {
        const session = new SessionStore();
        const tab = openTab(session, 'one');
        addRecentDocument({ ...entry(tab.id), sha256: 'one' });
        handles.stored.set(tab.id, '/a.pdf');
        fail();
        await purgeActiveDocument(session, t);
        expect(loadRecentDocuments()).toEqual([]);
        expect([...handles.stored]).toEqual([]);
        expect(notice()).toBe(`${t('error.write-failed.message')} ${t('error.write-failed.hint')}`);
      },
    );

    it('keeps the handles of documents that are listed, open or named by a draft, readable or not', async () => {
      const session = new SessionStore();
      const other = openTab(session, 'two', 'b.pdf');
      const tab = openTab(session, 'one');
      storage.drafts.set('drafted', manifest('drafted'));
      storage.inventory = {
        drafts: [manifest('drafted')],
        unreadable: ['broken.json'],
        unreadableText: { 'broken.json': '{' },
      };
      saveRecentDocuments([entry('listed', { name: 'c.pdf' })]);
      for (const id of [other.id, 'drafted', 'broken', 'listed']) handles.stored.set(id, `/${id}`);
      handles.stored.set('replaced', '/a.pdf');
      await forgetDocument(session, tab);
      expect([...handles.stored.keys()]).toEqual([other.id, 'drafted', 'broken', 'listed']);
    });

    it('forgets the entries of this content and this file, not a namesake of the same size', async () => {
      persistenceStore.set({ channel: fakeChannel({ claimDraft: async (id) => id !== 'live' }) });
      const session = new SessionStore();
      const opened = openTab(session, 'one');
      session.setHandle(opened.id, file('/a.pdf'));
      const writtenTo = { fileName: 'a.pdf', savedAt: 1, sha256: 'saved' };
      session.addOutput(opened.id, { writtenTo } as never);
      const tab = session.active;
      if (tab === null) throw new Error('no tab');
      expect(tab.lastWrittenSha256).toBe('saved');
      saveRecentDocuments([
        entry('same-content', { name: 'copy.pdf', sha256: 'one' }),
        entry('as-saved', { sizeBytes: 9, sha256: 'saved' }),
        entry('older-version', { sizeBytes: 8, sha256: 'older' }),
        entry('namesake', { sha256: 'different' }),
        entry('live', { sha256: 'one' }),
      ]);
      handles.stored.set('older-version', '/a.pdf').set('namesake', '/elsewhere/a.pdf').set('live', '/a.pdf');
      await forgetDocument(session, tab);
      expect(loadRecentDocuments().map((item) => item.id)).toEqual(['namesake', 'live']);
      expect([...handles.stored.keys()]).toEqual(['namesake', 'live']);
    });

    describe('and the drafts of closed windows', () => {
      /** The document in front: opened as `opened`, then written as each of `written`. */
      const document = (session: SessionStore, opened: string, ...written: readonly string[]): SessionTab => {
        const { id } = openTab(session, opened);
        for (const sha256 of written) {
          session.addOutput(id, { writtenTo: { fileName: 'a.pdf', savedAt: 1, sha256 } } as never);
        }
        return session.active as SessionTab;
      };
      /** A draft of a window opened as `opened` that last wrote `written`, with its two blobs. */
      const leave = (id: string, opened: string, written?: string): void => {
        const over = {
          name: 'a.pdf',
          sourceKey: `src-${opened}`,
          snapshots: [snapshotKey(`snapshot-${id}`)],
          ...(written === undefined ? {} : { lastWrittenSha256: written }),
        };
        storage.drafts.set(id, manifest(id, over));
        for (const key of [`src-${opened}`, `snapshot-${id}`]) storage.sources.set(key, bytes);
      };

      it.each<[string, readonly [string, ...string[]], readonly [string, string?]]>([
        ['that saved the file as it is opened here', ['v1'], ['v0', 'v1']],
        ['that opened the file as this window saved it', ['v0', 'v1'], ['v1']],
        ['that opened the file between two saves of this window', ['v0', 'v1', 'v2'], ['v1']],
        ['that saved what this window has saved over since', ['v0', 'v1', 'v2'], ['w0', 'v1']],
      ])('takes the draft and the copies of a window %s', async (_, [opened, ...written], closed) => {
        const session = new SessionStore();
        const tab = document(session, opened, ...written);
        leave('closed', ...closed);
        expect(await forgetDocument(session, tab)).toMatchObject({ closedDrafts: 1, copy: 'gone' });
        expect([...storage.drafts.keys()]).toEqual([]);
        expect([...storage.sources.keys()]).toEqual([]);
      });

      it('takes the draft of a window that saved the file twice, found by its handle or its entry', async () => {
        const session = new SessionStore();
        const tab = document(session, 'v1');
        session.setHandle(tab.id, file('/a.pdf'));
        leave('by-handle', 'v0', 'v2');
        handles.stored.set('by-handle', '/a.pdf');
        leave('by-entry', 'w0', 'w2');
        saveRecentDocuments([entry('by-entry', { sha256: 'v1' })]);
        const removal = await forgetDocument(session, session.active as SessionTab);
        expect(removal).toMatchObject({ deleted: 4, closedDrafts: 2, copy: 'gone' });
        expect([...storage.drafts.keys()]).toEqual([]);
        expect([...storage.sources.keys()]).toEqual([]);
        expect([...handles.stored.keys()]).toEqual([]);
      });

      it('leaves the draft, entry and handle of another document with the same name and size', async () => {
        const session = new SessionStore();
        const tab = document(session, 'v0', 'v1');
        session.setHandle(tab.id, file('/a.pdf'));
        leave('namesake', 'x0', 'x1');
        storage.drafts.set('unread', manifest('unread'));
        storage.inventory = {
          drafts: [storage.drafts.get('namesake') as Draft],
          unreadable: ['unread.json'],
        };
        // Entries stored without a fingerprint say no more than a name and a size.
        saveRecentDocuments([entry('namesake'), entry('unread'), entry('closed')]);
        handles.stored.set('namesake', '/elsewhere/a.pdf');
        const removal = await forgetDocument(session, session.active as SessionTab);
        expect(removal).toMatchObject({ closedDrafts: 0 });
        expect([...storage.drafts.keys()]).toEqual(['namesake', 'unread']);
        expect([...storage.sources.keys()]).toEqual(['src-x0', 'snapshot-namesake']);
        expect(loadRecentDocuments().map((item) => item.id)).toEqual(['namesake', 'unread']);
        expect([...handles.stored.keys()]).toEqual(['namesake']);
      });

      it('takes no draft by an entry that has only a name, when the drafts cannot be listed', async () => {
        const session = new SessionStore();
        const tab = document(session, 'v0');
        leave('namesake', 'x0');
        storage.failInventory = true;
        saveRecentDocuments([entry('namesake')]);
        expect(await forgetDocument(session, tab)).toMatchObject({ copy: 'unchecked' });
        expect([...storage.drafts.keys()]).toEqual(['namesake']);
      });

      it('leaves the draft of a window that saved the file and is still open, and says a copy stays', async () => {
        persistenceStore.set({ channel: fakeChannel({ claimDraft: async (id) => id !== 'live' }) });
        const session = new SessionStore();
        const tab = document(session, 'v1');
        storage.sources.set('src-v1', bytes);
        leave('live', 'v0', 'v1');
        expect(await forgetDocument(session, tab)).toEqual({ deleted: 1, closedDrafts: 0, copy: 'used' });
        expect([...storage.drafts.keys()]).toEqual(['live']);
        expect([...storage.sources.keys()]).toEqual(['src-v0', 'snapshot-live']);
      });

      it('takes an unreadable draft that names what this window saved, and its handle', async () => {
        const session = new SessionStore();
        const tab = document(session, 'v0', 'v1');
        handles.stored.set('newer', '/a.pdf');
        storage.drafts.set('newer', manifest('newer'));
        storage.inventory = {
          drafts: [],
          unreadable: ['newer.json'],
          unreadableText: { 'newer.json': '{"lastWrittenSha256":"v1"}' },
        };
        expect(await forgetDocument(session, tab)).toMatchObject({ copy: 'gone' });
        expect([...storage.drafts.keys()]).toEqual([]);
        expect([...handles.stored.keys()]).toEqual([]);
      });

      it('has deleted what the content alone finds before it reads a handle', async () => {
        const session = new SessionStore();
        const tab = document(session, 'v1');
        session.setHandle(tab.id, file('/a.pdf'));
        storage.sources.set('src-v1', bytes);
        leave('closed', 'v0', 'v1');
        // A page can end while it reads a stored handle.
        handles.recentHandlesOf.mockImplementationOnce(() => Promise.reject(new Error('gone')));
        await expect(forgetDocument(session, session.active as SessionTab)).rejects.toThrow('gone');
        expect([...storage.drafts.keys()]).toEqual([]);
        expect([...storage.sources.keys()]).toEqual([]);
      });
    });

    it('leaves every handle nobody can place when the drafts cannot be listed', async () => {
      const session = new SessionStore();
      const tab = openTab(session, 'one');
      storage.failInventory = true;
      handles.stored.set('unplaced', '/b.pdf');
      await forgetDocument(session, tab);
      expect([...handles.stored.keys()]).toEqual(['unplaced']);
    });
  });

  it('leaves an unreadable draft of the document, and its copy, to the window that has it open', async () => {
    persistenceStore.set({ channel: fakeChannel({ claimDraft: async (id) => id !== 'newer' }) });
    const session = new SessionStore();
    const tab = openTab(session, 'one');
    storage.sources.set('src-one', bytes);
    storage.inventory = {
      drafts: [],
      unreadable: ['newer.json', `${tab.id}.json`],
      unreadableText: {
        'newer.json': '{"sourceKey":"src-one"}',
        [`${tab.id}.json`]: '{"sourceKey":"src-one"}',
      },
    };
    const deleteDraft = vi.spyOn(storage, 'deleteDraft');
    expect(await forgetDocument(session, tab)).toEqual({ deleted: 0, closedDrafts: 0, copy: 'used' });
    expect(storage.sources.has('src-one')).toBe(true);
    expect(new Set(deleteDraft.mock.calls.map(([id]) => id))).toEqual(new Set([tab.id]));
  });

  it('says that nobody could say who uses the copy, without a channel or a listing', async () => {
    const session = new SessionStore();
    const tab = openTab(session, 'one');
    storage.sources.set('src-one', bytes);
    storage.drafts.set('closed', manifest('closed', { sourceKey: 'src-one' }));
    persistenceStore.set({ channel: null });
    expect(await forgetDocument(session, tab)).toEqual({ deleted: 0, closedDrafts: 0, copy: 'unchecked' });
    expect(storage.drafts.has('closed')).toBe(true);
    persistenceStore.set({ channel: fakeChannel() });
    storage.failInventory = true;
    expect(await forgetDocument(session, tab)).toEqual({ deleted: 0, closedDrafts: 0, copy: 'unchecked' });
    expect(storage.sources.has('src-one')).toBe(true);
  });
});

describe('sweepVault', () => {
  it.each([
    ['no channel', null],
    ['peers that cannot be reached', fakeChannel({ canReachPeers: () => false })],
    ['a live window that never answered', fakeChannel({ probe: async () => false })],
  ])('deletes nothing, and says nothing, with %s', async (_name, channel) => {
    persistenceStore.set({ channel });
    storage.sources.set('orphan', new Uint8Array([1]));
    await sweepVault(new SessionStore());
    expect(notice()).toBeNull();
    expect(storage.sources.has('orphan')).toBe(true);
  });

  it('deletes the blobs nothing references and keeps the others, without a word', async () => {
    const session = new SessionStore();
    openTab(session, 'open');
    storage.drafts.set('draft', manifest('draft', { sourceKey: 'src-draft' }));
    for (const key of ['src-open', 'src-draft', 'src-peer', 'orphan-1', 'orphan-2']) {
      storage.sources.set(key, new Uint8Array([1]));
    }
    persistenceStore.set({ channel: fakeChannel({ peerReferences: () => ['src-peer'] }) });
    await sweepVault(session);
    expect([...storage.sources.keys()].sort()).toEqual(['src-draft', 'src-open', 'src-peer']);
    expect(notice()).toBeNull();
  });

  it('forgets the manifest of a document that closed with nothing to restore, and the blobs only it held', async () => {
    const release = vi.fn();
    persistenceStore.set({ channel: fakeChannel({ releaseDraft: release }) });
    storage.drafts.set('clean-a', manifest('clean-a', { dirty: false, sourceKey: 'src-a' }));
    storage.drafts.set('clean-b', manifest('clean-b', { dirty: false, sourceKey: 'src-shared' }));
    storage.drafts.set('edited', manifest('edited', { dirty: true, sourceKey: 'src-shared' }));
    for (const key of ['src-a', 'src-shared']) storage.sources.set(key, new Uint8Array([1]));
    await sweepVault(new SessionStore());
    expect([...storage.drafts.keys()]).toEqual(['edited']);
    expect([...storage.sources.keys()]).toEqual(['src-shared']);
    expect(release.mock.calls.map(([id]) => id).sort()).toEqual(['clean-a', 'clean-b']);
    expect(notice()).toBeNull();
  });

  it('keeps the manifest of a clean document that is open here or owned by another window', async () => {
    const session = new SessionStore();
    session.openDocument({
      id: 'open-here',
      name: 'a.pdf',
      bytes: new Uint8Array([1]),
      sha256: 'here',
      pageCount: 1,
    });
    persistenceStore.set({ channel: fakeChannel({ claimDraft: async (id) => id !== 'elsewhere' }) });
    for (const id of ['open-here', 'elsewhere', 'closed']) {
      storage.drafts.set(id, manifest(id, { dirty: false }));
      storage.sources.set(`src-${id}`, new Uint8Array([1]));
    }
    await sweepVault(session);
    expect([...storage.drafts.keys()].sort()).toEqual(['elsewhere', 'open-here']);
    expect([...storage.sources.keys()].sort()).toEqual(['src-elsewhere', 'src-open-here']);
  });

  it('has nothing to do for an empty vault, or a storage that cannot list its sources', async () => {
    await sweepVault(new SessionStore());
    delete storage.listSources;
    storage.sources.set('kept', new Uint8Array([1]));
    await sweepVault(new SessionStore());
    expect(storage.sources.has('kept')).toBe(true);
    expect(notice()).toBeNull();
  });

  it('goes on beside an unreadable manifest and keeps the blobs its text names', async () => {
    storage.inventory = {
      drafts: [],
      unreadable: ['bad.json'],
      unreadableText: { 'bad.json': '{"sourceKey":"src-named"' },
    };
    for (const key of ['src-named', 'orphan']) storage.sources.set(key, new Uint8Array([1]));
    await sweepVault(new SessionStore());
    expect([...storage.sources.keys()]).toEqual(['src-named']);
  });

  it('refuses an inventory that could not be read completely', async () => {
    storage.sources.set('orphan', new Uint8Array([1]));
    storage.failInventory = true;
    await sweepVault(new SessionStore());
    expect(storage.sources.has('orphan')).toBe(true);
    expect(notice()).toBeNull();
  });

  it('leaves the orphans for the next start when it fails, and does not reject', async () => {
    storage.sources.set('orphan', new Uint8Array([1]));
    persistenceStore.set({
      channel: fakeChannel({
        runExclusive: async () => {
          throw new Error('lock refused');
        },
      }),
    });
    await expect(sweepVault(new SessionStore())).resolves.toBeUndefined();
    expect(storage.sources.has('orphan')).toBe(true);
    expect(notice()).toBeNull();
  });
});

describe('announceOpenKeys', () => {
  it('tells the other windows the source and snapshot keys of every open document', () => {
    const announce = vi.fn();
    persistenceStore.set({ channel: fakeChannel({ announce }) });
    const session = new SessionStore();
    const tab = openTab(session, 'one');
    persistedKeysRecorded(tab.id, ['snapshot-1']);
    announceOpenKeys(session);
    expect(announce).toHaveBeenCalledWith(['src-one', 'snapshot-1']);
  });

  it('does not announce a sensitive document key another window must not retain', () => {
    const announce = vi.fn();
    persistenceStore.set({ channel: fakeChannel({ announce }) });
    const session = new SessionStore();
    const visible = openTab(session, 'one');
    persistedKeysRecorded(visible.id, ['snapshot-1']);
    const sensitive = openTab(session, 'secret', 'secret.pdf');
    session.setSensitive(sensitive.id, true);
    persistedKeysRecorded(sensitive.id, ['snapshot-secret']);
    announceOpenKeys(session);
    expect(announce).toHaveBeenCalledWith(['src-one', 'snapshot-1']);
  });

  it('announces nothing without a channel', () => {
    persistenceStore.set({ channel: null });
    expect(() => announceOpenKeys(new SessionStore())).not.toThrow();
  });
});
