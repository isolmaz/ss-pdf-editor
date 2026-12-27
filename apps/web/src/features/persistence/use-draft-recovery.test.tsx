// @vitest-environment happy-dom
/**
 * Startup recovery: restorable drafts come back as tabs behind whatever the user already has
 * open, a draft that cannot be restored is said so without stopping the others, and switching
 * the interface language never replays any of it.
 */

import { act, cleanup, render } from '@testing-library/react';
import type { PdfDocumentHandle } from 'pdf-core/engines/pdfjs-handle';
import { type Draft, type DraftSnapshot, SessionStore } from 'pdf-model';
import { createTranslator, type DeviceTier, ToolError, type Translator } from 'pdf-shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  annotationsStore,
  heldEngineValues,
  initialAnnotationsState,
} from '../annotations/annotations-store';
import { coreStore, initialCoreState } from '../core/core-store';
import { adoptHandle, dropHandle, handleFor } from '../core/handles';
import { toastText } from '../core/toast.fixtures';
import { clearToasts, closeToast, showResult, toastStore } from '../core/toast-store';
import { initialOpenState, openStore, showStartScreen } from '../open/open-store';
import { persistDraft } from './draft-persist';
import { persistedKeysFor, persistenceStore, resetPersistence } from './persistence-store';
import { type RecoveryHost, useDraftRecovery } from './use-draft-recovery';
import { fakeChannel, type MemoryStorage, manifest, memoryStorage, openTab } from './vault.fixtures';

const outside = vi.hoisted(() => ({
  openWithPdfjs: vi.fn(),
  getRecentHandle: vi.fn(),
  pruneRecentHandles: vi.fn(),
  addRecentDocument: vi.fn(),
  loadRecentDocuments: vi.fn(),
}));
vi.mock('pdf-core/engines/pdfjs-handle', () => ({ openWithPdfjs: outside.openWithPdfjs }));
vi.mock('../../recent-handles', () => ({
  getRecentHandle: outside.getRecentHandle,
  pruneRecentHandles: outside.pruneRecentHandles,
}));
vi.mock('../../recent', () => ({
  addRecentDocument: outside.addRecentDocument,
  loadRecentDocuments: outside.loadRecentDocuments,
}));

const en = createTranslator('en');
const source = new Uint8Array([1, 2, 3]);
let storage: MemoryStorage;
let store: SessionStore;
let openAndFingerprint: RecoveryHost['openAndFingerprint'];

function Recovery(props: { readonly translator: { readonly current: Translator } }) {
  useDraftRecovery({ store, translator: props.translator, openAndFingerprint });
  return null;
}

/** Mount recovery and let every restore settle. */
async function recover(translator: { readonly current: Translator } = { current: en }) {
  const view = render(<Recovery translator={translator} />);
  await act(() => vi.waitFor(() => expect(outside.pruneRecentHandles).toHaveBeenCalled()));
  return view;
}

function notice(): string | null {
  return toastText();
}

function stored(draft: Draft, bytes: Uint8Array = source): void {
  storage.drafts.set(draft.id, draft);
  storage.sources.set(draft.sourceKey, bytes);
}

beforeEach(() => {
  coreStore.set(initialCoreState());
  clearToasts();
  annotationsStore.set(initialAnnotationsState());
  openStore.set(initialOpenState());
  resetPersistence();
  for (const mock of Object.values(outside)) mock.mockReset();
  outside.openWithPdfjs.mockImplementation(async () => ({ destroy: vi.fn(async () => undefined) }));
  outside.getRecentHandle.mockResolvedValue(null);
  outside.pruneRecentHandles.mockResolvedValue(undefined);
  outside.loadRecentDocuments.mockReturnValue([{ id: 'kept' }]);
  storage = memoryStorage();
  persistenceStore.set({ draftStorage: storage });
  store = new SessionStore();
  openAndFingerprint = async (opening, fingerprinting) => [await opening, await fingerprinting];
});
afterEach(cleanup);

describe('useDraftRecovery', () => {
  it('restores a dirty draft as a tab with its engine handle, history and recent entry', async () => {
    stored(manifest('draft', { name: 'report.pdf', dirty: true, sourcePageCount: 4, pageCount: 4 }));
    await recover();

    const tab = store.getSnapshot().tabs[0];
    expect(tab?.id).toBe('draft');
    expect(tab?.name).toBe('report.pdf');
    expect(tab?.dirty).toBe(true);
    expect(tab?.source.pageCount).toBe(4);
    expect(handleFor('draft')).toBeDefined();
    expect(outside.addRecentDocument).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'draft', name: 'report.pdf', sizeBytes: 3 }),
    );
    expect(notice()).toBe(en('draft.restored', { count: 1 }));
    expect(outside.pruneRecentHandles).toHaveBeenCalledWith(new Set(['kept', 'draft']));
  });

  it('keeps the file handle of an open tab and of a stored draft whose entry the recent list no longer names', async () => {
    outside.loadRecentDocuments.mockReturnValue([]);
    const open = openTab(store, 'open', 'open.pdf');
    stored(manifest('restored'));
    stored(manifest('idle', { dirty: false }));
    await recover();

    expect(outside.pruneRecentHandles).toHaveBeenCalledWith(new Set([open.id, 'restored', 'idle']));
  });

  it('keeps the document the user already has in front', async () => {
    const open = openTab(store, 'open', 'open.pdf');
    stored(manifest('draft'));
    await recover();
    expect(store.getSnapshot().tabs.map((tab) => tab.id)).toEqual([open.id, 'draft']);
    expect(store.getSnapshot().activeId).toBe(open.id);
  });

  it('shows the restored document directly, with the start screen out of the way', async () => {
    stored(manifest('draft'));
    expect(openStore.get().showHomeScreen).toBe(true);
    await recover();
    expect(store.getSnapshot().activeId).toBe('draft');
    expect(openStore.get().showHomeScreen).toBe(false);
  });

  it('puts the newest of several restored drafts in front', async () => {
    stored(manifest('older', { updatedAt: 1 }));
    stored(manifest('newer', { updatedAt: 2 }));
    await recover();
    expect(store.getSnapshot().tabs.map((tab) => tab.id)).toEqual(['newer', 'older']);
    expect(store.getSnapshot().activeId).toBe('newer');
    expect(openStore.get().showHomeScreen).toBe(false);
  });

  it('leaves the start screen to a user who has a document open and went back to it', async () => {
    const open = openTab(store, 'open', 'open.pdf');
    showStartScreen();
    stored(manifest('draft'));
    await recover();
    expect(store.getSnapshot().activeId).toBe(open.id);
    expect(openStore.get().showHomeScreen).toBe(true);
  });

  it('reopens the file handle that was kept for the document', async () => {
    const fileHandle = { name: 'report.pdf' };
    outside.getRecentHandle.mockResolvedValue(fileHandle);
    stored(manifest('draft'));
    await recover();
    expect(store.getSnapshot().tabs[0]?.source.handle).toBe(fileHandle);
  });

  it('restores from the stored snapshots, the working version first, and remembers their keys', async () => {
    const snapshot: DraftSnapshot = {
      id: 'snap',
      pageCount: 2,
      inputBytes: 3,
      labelKey: 'shell.open',
      key: 'snapshot-snap',
    };
    stored(manifest('draft', { workingId: 'snap', snapshots: [snapshot], pageCount: 2 }));
    storage.sources.set('snapshot-snap', new Uint8Array([9, 9, 9, 9]));
    await recover();

    expect(outside.addRecentDocument).toHaveBeenCalledWith(expect.objectContaining({ sizeBytes: 4 }));
    expect(store.snapshotsFor('draft').map((item) => item.id)).toEqual(['snap']);
    expect(persistedKeysFor('draft')).toEqual(['snapshot-snap']);
  });

  it('holds the engine values for the viewer that will take them', async () => {
    const engineValues = { entries: [{ key: 'ann', value: { a: 1 } }], dropped: 0 };
    stored(manifest('draft', { engineValues }));
    await recover();
    expect(heldEngineValues('draft')).toEqual(engineValues);
  });

  it('restores a saved document whose draft still carries history', async () => {
    const edited = new SessionStore();
    const original = openTab(edited);
    edited.applyOperation({
      tabId: original.id,
      bytes: new Uint8Array([4]),
      pageCount: 1,
      labelKey: 'ann.engineEdit',
      engine: 'mupdf',
      steps: [],
      overlays: null,
    });
    const journal = edited.getSnapshot().tabs[0]?.journal;
    stored(
      manifest('draft', {
        dirty: false,
        journal: journal?.entries ?? [],
        journalCursor: journal?.cursor ?? 0,
      }),
    );
    await recover();
    expect(store.getSnapshot().tabs.map((tab) => tab.id)).toEqual(['draft']);
    expect(store.getSnapshot().tabs[0]?.dirty).toBe(false);
  });

  it('skips a clean draft, which carries nothing the user does not already have', async () => {
    stored(manifest('clean', { dirty: false }));
    await recover();
    expect(store.getSnapshot().tabs).toEqual([]);
    expect(openStore.get().showHomeScreen).toBe(true);
    expect(notice()).toBeNull();
  });

  it('skips a draft whose document is already open', async () => {
    const open = openTab(store, 'open');
    stored(manifest(open.id));
    await recover();
    expect(store.getSnapshot().tabs).toHaveLength(1);
    expect(outside.openWithPdfjs).not.toHaveBeenCalled();
    expect(notice()).toBeNull();
  });

  it('works with a storage that only lists drafts', async () => {
    stored(manifest('draft'));
    delete storage.readDraftInventory;
    await recover();
    expect(store.getSnapshot().tabs.map((tab) => tab.id)).toEqual(['draft']);
  });

  it('says a draft whose source is gone is damaged, and restores the others', async () => {
    storage.drafts.set('lost', manifest('lost', { updatedAt: 9 }));
    stored(manifest('draft', { updatedAt: 1 }));
    await recover();
    expect(store.getSnapshot().tabs.map((tab) => tab.id)).toEqual(['draft']);
    const damaged = new ToolError('corrupt-document', { engine: 'model' });
    expect(notice()).toBe(`${en(damaged.messageKey)} ${en(damaged.hintKey)}`);
  });

  it('says a draft whose working version is missing is damaged', async () => {
    const snapshot: DraftSnapshot = {
      id: 'snap',
      pageCount: 2,
      inputBytes: 3,
      labelKey: 'shell.open',
      key: 'snapshot-snap',
    };
    stored(manifest('draft', { workingId: 'snap', snapshots: [snapshot] }));
    await recover();
    expect(store.getSnapshot().tabs).toEqual([]);
    expect(notice()).toContain(en('error.corrupt-document.message'));
  });

  it.each([
    [
      'a tool error',
      new ToolError('unsupported-format', { engine: 'pdfjs' }),
      'error.unsupported-format.message',
    ],
    ['any other failure', new Error('worker died'), 'error.corrupt-document.message'],
  ] as const)('says what failed when the engine cannot open the document: %s', async (_name, error, key) => {
    stored(manifest('draft'));
    openAndFingerprint = async () => {
      throw error;
    };
    await recover();
    expect(store.getSnapshot().tabs).toEqual([]);
    expect(notice()).toContain(en(key));
  });

  it('says how many drafts were unreadable and does not claim the others came back cleanly', async () => {
    storage.inventory = { drafts: [manifest('draft')], unreadable: ['bad.json', 'worse.json'] };
    storage.sources.set('src-draft', source);
    await recover();
    expect(store.getSnapshot().tabs.map((tab) => tab.id)).toEqual(['draft']);
    expect(notice()).toBe(en('draft.corrupt', { count: 2 }));
  });

  it('says the vault could not be listed and restores nothing', async () => {
    storage.inventory = { drafts: [manifest('draft')], unreadable: [], enumerationFailed: true };
    storage.sources.set('src-draft', source);
    render(<Recovery translator={{ current: en }} />);
    await act(() => vi.waitFor(() => expect(notice()).toBe(en('error.write-failed.message'))));
    expect(store.getSnapshot().tabs).toEqual([]);
    expect(outside.pruneRecentHandles).not.toHaveBeenCalled();
  });

  it('destroys the engine handle and opens nothing when the shell is gone before the restore lands', async () => {
    const destroy = vi.fn(async () => undefined);
    outside.openWithPdfjs.mockResolvedValue({ destroy });
    const { promise: handleLookup, resolve } = Promise.withResolvers<null>();
    outside.getRecentHandle.mockReturnValue(handleLookup);
    stored(manifest('draft'));
    const view = render(<Recovery translator={{ current: en }} />);
    await act(() => vi.waitFor(() => expect(outside.getRecentHandle).toHaveBeenCalled()));
    view.unmount();
    resolve(null);
    await act(() => vi.waitFor(() => expect(destroy).toHaveBeenCalledTimes(1)));
    expect(store.getSnapshot().tabs).toEqual([]);
    expect(notice()).toBeNull();
    expect(outside.pruneRecentHandles).not.toHaveBeenCalled();
  });

  it('keeps the tab the user opened meanwhile and still restores the other drafts', async () => {
    const destroy = vi.fn(async () => undefined);
    outside.openWithPdfjs.mockResolvedValueOnce({ destroy });
    outside.getRecentHandle.mockImplementationOnce(async () => {
      store.openDocument({ id: 'first', name: 'mine.pdf', bytes: source, sha256: 'x', pageCount: 1 });
      return null;
    });
    stored(manifest('first', { updatedAt: 2 }));
    stored(manifest('second', { updatedAt: 1 }));
    await recover();
    expect(destroy).toHaveBeenCalledTimes(1);
    expect(store.getSnapshot().tabs.map((tab) => tab.name)).toEqual(['mine.pdf', 'second.pdf']);
    expect(notice()).toBe(en('draft.restored', { count: 1 }));
  });

  it('says nothing and prunes nothing when the shell is gone while the vault is read', async () => {
    const { promise: inventory, resolve } = Promise.withResolvers<{
      drafts: never[];
      unreadable: string[];
    }>();
    storage.readDraftInventory = () => inventory;
    const view = render(<Recovery translator={{ current: en }} />);
    view.unmount();
    resolve({ drafts: [], unreadable: ['bad.json'] });
    await act(() => inventory);
    await act(() => Promise.resolve());
    expect(notice()).toBeNull();
    expect(outside.pruneRecentHandles).not.toHaveBeenCalled();
  });

  it('says nothing about a listing that failed once the shell is gone', async () => {
    const { promise: inventory, resolve } = Promise.withResolvers<{
      drafts: never[];
      unreadable: string[];
      enumerationFailed: true;
    }>();
    storage.readDraftInventory = () => inventory;
    const view = render(<Recovery translator={{ current: en }} />);
    view.unmount();
    resolve({ drafts: [], unreadable: [], enumerationFailed: true });
    await act(() => inventory);
    await act(() => Promise.resolve());
    expect(notice()).toBeNull();
  });

  it('sweeps the blobs nothing references once the drafts are back, and keeps theirs', async () => {
    persistenceStore.set({ channel: fakeChannel() });
    stored(manifest('draft', { sourceKey: 'src-draft' }));
    storage.sources.set('orphan', new Uint8Array([9]));
    await recover();
    await vi.waitFor(() => expect(storage.sources.has('orphan')).toBe(false));
    expect(storage.sources.has('src-draft')).toBe(true);
    expect(notice()).toBe(en('draft.restored', { count: 1 }));
  });

  it('does not sweep when the shell is gone before the recent handles are pruned', async () => {
    persistenceStore.set({ channel: fakeChannel() });
    storage.sources.set('orphan', new Uint8Array([9]));
    const { promise: pruned, resolve } = Promise.withResolvers<undefined>();
    outside.pruneRecentHandles.mockReturnValue(pruned);
    const view = render(<Recovery translator={{ current: en }} />);
    await act(() => vi.waitFor(() => expect(outside.pruneRecentHandles).toHaveBeenCalled()));
    view.unmount();
    resolve(undefined);
    await act(() => pruned);
    await act(() => Promise.resolve());
    expect(storage.sources.has('orphan')).toBe(true);
  });

  it('does not replay over live tabs when only the interface language changes', async () => {
    stored(manifest('draft'));
    const translator = { current: en };
    const readDraftInventory = vi.spyOn(storage, 'readDraftInventory');
    const view = await recover(translator);
    translator.current = createTranslator('tr');
    view.rerender(<Recovery translator={translator} />);
    await act(() => Promise.resolve());
    expect(readDraftInventory).toHaveBeenCalledTimes(1);
    expect(store.getSnapshot().tabs).toHaveLength(1);
  });
});

describe('useDraftRecovery — one draft never costs the others', () => {
  it('reports a draft whose source cannot be read and still restores the rest', async () => {
    stored(manifest('good', { name: 'good.pdf' }));
    stored(manifest('bad', { name: 'bad.pdf', updatedAt: 0 } as Partial<Draft>));
    const getSource = storage.getSource;
    storage.getSource = async (key) => {
      if (key === 'src-bad') throw new Error('NotReadableError');
      return getSource(key);
    };
    await recover();
    expect(store.getSnapshot().tabs.map((tab) => tab.id)).toEqual(['good']);
    expect(notice()).toContain(en('error.corrupt-document.message'));
  });

  it('says so when the vault cannot be read at all, instead of leaving an unhandled rejection', async () => {
    storage.failInventory = true;
    render(<Recovery translator={{ current: en }} />);
    await act(() => vi.waitFor(() => expect(notice()).toBe(en('error.write-failed.message'))));
    expect(store.getSnapshot().tabs).toHaveLength(0);
  });

  it('stays quiet about a vault that could not be read once the shell is gone', async () => {
    storage.failInventory = true;
    const view = render(<Recovery translator={{ current: en }} />);
    view.unmount();
    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 20));
    });
    expect(notice()).toBeNull();
  });

  it('keeps the handle of a draft it cannot read', async () => {
    storage.inventory = { drafts: [], unreadable: ['newer.json'], unreadableText: { 'newer.json': '{' } };
    await recover();
    expect(outside.pruneRecentHandles).toHaveBeenCalledWith(new Set(['kept', 'newer']));
  });

  it('leaves the drafts of documents another window has open to that window', async () => {
    stored(manifest('theirs', { name: 'theirs.pdf' }));
    stored(manifest('mine', { name: 'mine.pdf' }));
    persistenceStore.set({ channel: fakeChannel({ claimDraft: async (id) => id === 'mine' }) });
    render(<Recovery translator={{ current: en }} />);
    await act(() =>
      vi.waitFor(() => expect(outside.pruneRecentHandles).toHaveBeenCalled(), { timeout: 5_000 }),
    );
    expect(store.getSnapshot().tabs.map((tab) => tab.id)).toEqual(['mine']);
    expect(notice()).toBe(en('draft.restored', { count: 1 }));
  });
});

describe('useDraftRecovery — a window that closed a moment ago', () => {
  /** A channel whose lock on the draft `late` belongs to another window until `free` is called. */
  function heldChannel(probe: () => Promise<boolean>) {
    let held = true;
    persistenceStore.set({
      channel: fakeChannel({ claimDraft: async (id) => id !== 'late' || !held, probe }),
    });
    return {
      free: () => {
        held = false;
      },
    };
  }

  it('leaves its draft alone when the shell goes away while that draft is read', async () => {
    const probe = Promise.withResolvers<boolean>();
    const asked = vi.fn(() => probe.promise);
    const lock = heldChannel(asked);
    stored(manifest('late', { name: 'late.pdf' }));
    const reading = Promise.withResolvers<void>();
    const getSource = storage.getSource;
    const read = vi.fn(async (key: string) => {
      await reading.promise;
      return getSource(key);
    });
    storage.getSource = read;
    const view = render(<Recovery translator={{ current: en }} />);
    await act(() => vi.waitFor(() => expect(asked).toHaveBeenCalled()));
    lock.free();
    await act(async () => probe.resolve(true));
    await act(() => vi.waitFor(() => expect(read).toHaveBeenCalled()));
    view.unmount();
    reading.resolve();
    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 20));
    });
    expect(store.getSnapshot().tabs).toHaveLength(0);
    expect(outside.pruneRecentHandles).not.toHaveBeenCalled();
  });

  it('says of a draft that failed once, and brings that back after a later success', async () => {
    const probe = Promise.withResolvers<boolean>();
    const lock = heldChannel(() => probe.promise);
    stored(manifest('late', { name: 'late.pdf', updatedAt: 1 }));
    stored(manifest('bad', { name: 'bad.pdf', updatedAt: 2 }));
    storage.sources.delete('src-bad');
    render(<Recovery translator={{ current: en }} />);
    const failure = `${en('error.corrupt-document.message')} ${en('error.corrupt-document.hint')}`;
    await act(() => vi.waitFor(() => expect(notice()).toBe(failure)));
    lock.free();
    await act(async () => probe.resolve(true));
    await act(() => vi.waitFor(() => expect(outside.pruneRecentHandles).toHaveBeenCalled()));
    expect(store.getSnapshot().tabs.map((tab) => tab.id)).toEqual(['late']);
    expect(notice()).toBe(en('draft.restored', { count: 1 }));
    act(() => closeToast());
    expect(notice()).toBe(failure);
    expect(toastStore.get().waiting).toEqual([]);
  });

  it('does not repeat the failure when no other draft comes back', async () => {
    const probe = Promise.withResolvers<boolean>();
    heldChannel(() => probe.promise);
    stored(manifest('late', { name: 'late.pdf', updatedAt: 1 }));
    stored(manifest('bad', { name: 'bad.pdf', updatedAt: 2 }));
    storage.sources.delete('src-bad');
    render(<Recovery translator={{ current: en }} />);
    await act(() => vi.waitFor(() => expect(notice()).not.toBeNull()));
    act(() => closeToast());
    await act(async () => probe.resolve(true));
    await act(() => vi.waitFor(() => expect(outside.pruneRecentHandles).toHaveBeenCalled()));
    expect(notice()).toBeNull();
  });

  it('restores its draft whenever the lock goes, however long that takes, and the others at once', async () => {
    const probes: { readonly promise: Promise<boolean>; readonly resolve: (complete: boolean) => void }[] =
      [];
    const lock = heldChannel(() => {
      const probe = Promise.withResolvers<boolean>();
      probes.push(probe);
      return probe.promise;
    });
    stored(manifest('late', { name: 'late.pdf', updatedAt: 2 }));
    stored(manifest('mine', { name: 'mine.pdf', updatedAt: 1 }));
    render(<Recovery translator={{ current: en }} />);
    await act(() => vi.waitFor(() => expect(notice()).toBe(en('draft.restored', { count: 1 }))));
    expect(store.getSnapshot().tabs.map((tab) => tab.id)).toEqual(['mine']);

    // The closing window is still listed and stays silent for a whole probe, then another.
    for (const round of [0, 1]) {
      await act(() => vi.waitFor(() => expect(probes).toHaveLength(round + 1)));
      await act(async () => probes[round]?.resolve(false));
    }
    await act(() => vi.waitFor(() => expect(probes).toHaveLength(3)));
    expect(store.getSnapshot().tabs).toHaveLength(1);
    lock.free();
    await act(async () => probes[2]?.resolve(true));
    await act(() => vi.waitFor(() => expect(outside.pruneRecentHandles).toHaveBeenCalled()));
    expect(store.getSnapshot().tabs.map((tab) => tab.id)).toEqual(['mine', 'late']);
    expect(notice()).toBe(en('draft.restored', { count: 2 }));
  });

  it('leaves the draft, and what the notice line says by then, once the window that owns it answers', async () => {
    const { promise: answered, resolve } = Promise.withResolvers<boolean>();
    heldChannel(() => answered);
    stored(manifest('late', { updatedAt: 2 }));
    stored(manifest('mine', { updatedAt: 1 }));
    render(<Recovery translator={{ current: en }} />);
    await act(() => vi.waitFor(() => expect(notice()).toBe(en('draft.restored', { count: 1 }))));
    showResult('Saved.');
    await act(async () => resolve(true));
    await act(() => vi.waitFor(() => expect(outside.pruneRecentHandles).toHaveBeenCalled()));
    expect(store.getSnapshot().tabs.map((tab) => tab.id)).toEqual(['mine']);
    expect(notice()).toBe('Saved.');
  });

  it('stops asking when the shell goes away', async () => {
    const { promise: silent, resolve } = Promise.withResolvers<boolean>();
    const probe = vi.fn(() => silent);
    heldChannel(probe);
    stored(manifest('late'));
    const view = render(<Recovery translator={{ current: en }} />);
    await act(() => vi.waitFor(() => expect(probe).toHaveBeenCalledOnce()));
    view.unmount();
    await act(async () => resolve(false));
    await act(async () => {
      await new Promise<void>((done) => setTimeout(done, 20));
    });
    expect(probe).toHaveBeenCalledOnce();
    expect(store.getSnapshot().tabs).toEqual([]);
  });
});

describe('useDraftRecovery — the history a draft carries', () => {
  /** A document edited once and written to the vault the way the shell writes it on `tier`. */
  async function persistEdited(tier: DeviceTier, name: string, sha256: string): Promise<string> {
    const edited = new SessionStore();
    const tab = openTab(edited, sha256, name);
    adoptHandle(tab.id, { raw: {}, destroy: vi.fn(async () => undefined) } as unknown as PdfDocumentHandle);
    edited.applyOperation({
      tabId: tab.id,
      bytes: new Uint8Array([4, 4]),
      pageCount: 1,
      labelKey: 'ann.engineEdit',
      engine: 'mupdf',
      steps: [],
      overlays: null,
    });
    expect(await persistDraft(edited, tab.id, tier)).toBe('written');
    dropHandle(tab.id);
    return tab.id;
  }

  it('restores the journal of a draft written on the desktop tier, so undo leads back to the original bytes', async () => {
    const id = await persistEdited('desktop', 'report.pdf', 'desktop');
    await recover();

    const restored = store.getSnapshot().tabs.find((tab) => tab.id === id);
    expect(restored?.journal.entries).toHaveLength(1);
    expect(restored?.journal.canUndo).toBe(true);
    expect(restored?.dirty).toBe(true);
    const undo = store.previewHistory(id, 'undo');
    expect(undo).toMatchObject({ kind: 'done', step: { kind: 'document', produced: null } });
    expect(notice()).toBe(en('draft.restored', { count: 1 }));
  });

  it('says that earlier steps cannot be undone for a draft written on the smaller tier', async () => {
    const id = await persistEdited('mobile', 'phone.pdf', 'mobile');
    await recover();

    const restored = store.getSnapshot().tabs.find((tab) => tab.id === id);
    expect(restored?.working.produced?.bytes).toEqual(new Uint8Array([4, 4]));
    expect(restored?.dirty).toBe(true);
    expect(restored?.journal.canUndo).toBe(false);
    expect(notice()).toBe(en('draft.restoredNoHistory', { count: 1, withoutHistory: 1 }));
    expect(notice()).toContain('earlier steps cannot be undone');
  });

  it('counts the drafts without a history when others come back with theirs', async () => {
    await persistEdited('desktop', 'report.pdf', 'desktop');
    await persistEdited('mobile', 'phone.pdf', 'mobile');
    await recover();

    expect(store.getSnapshot().tabs).toHaveLength(2);
    expect(notice()).toBe(en('draft.restoredNoHistory', { count: 2, withoutHistory: 1 }));
  });
});
