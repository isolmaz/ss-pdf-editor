/**
 * What the vault's writers share: the origin's draft storage, the channel that coordinates the
 * other windows, the keys this window has written for each tab, and the queue every vault write
 * goes through.
 *
 * Nothing here is rendered, so nothing subscribes: the handlers read it with
 * `persistenceStore.get()` at the moment they run. The keys and the queue are plain module state
 * beside the store, like the engine handles (`core/handles.ts`): a queue tail is a promise with
 * an identity, and the keys change on every write without anything on screen depending on them.
 */

import type { DraftStorage, SessionSnapshot, SessionTab } from 'pdf-model';
import { createOpfsDraftStorage } from '../../drafts';
import type { VaultChannel } from '../../vault-channel';
import { openTextOf } from '../annotations/open-text-boxes';
import { holdsTypedText } from '../selection/text-tool-store';
import { createStore } from '../store';

export interface PersistenceState {
  /** Where drafts and the source/snapshot blobs live. */
  readonly draftStorage: DraftStorage;
  /**
   * The cross-window channel, or `null` before it opens and after it closes. A vault operation
   * that needs the other windows refuses without one.
   */
  readonly channel: VaultChannel | null;
}

export function initialPersistenceState(): PersistenceState {
  return { draftStorage: createOpfsDraftStorage(), channel: null };
}

export const persistenceStore = createStore<PersistenceState>(initialPersistenceState());

/** The storage every writer and reader of the vault uses. */
export function draftStorage(): DraftStorage {
  return persistenceStore.get().draftStorage;
}

/** The effect that owns `channel` opened it: the vault operations may use it. */
export function vaultChannelOpened(channel: VaultChannel): void {
  persistenceStore.set({ channel });
}

/** The owner of `channel` is closing it. A newer channel already in place is left alone. */
export function vaultChannelClosed(channel: VaultChannel): void {
  if (persistenceStore.get().channel === channel) persistenceStore.set({ channel: null });
}

/** The snapshot keys written for each tab: what its manifest references besides the source. */
const persistedKeys = new Map<string, readonly string[]>();

/**
 * The source blob this window stored for each tab. It is written when the document opens, long
 * before any manifest names it, so a tab closed before its first automatic save has a blob
 * and no manifest: this is the only record that says whose it was.
 */
const storedSources = new Map<string, string>();

/** The source key stored for `tabId` (none when no source was stored for it). */
export function storedSourceKeyFor(tabId: string): string | undefined {
  return storedSources.get(tabId);
}

/** `key` is now stored in the vault as `tabId`'s source. */
export function sourceStored(tabId: string, key: string): void {
  storedSources.set(tabId, key);
}

/** The snapshot keys last written for `tabId` (none before its first write). */
export function persistedKeysFor(tabId: string): readonly string[] {
  return persistedKeys.get(tabId) ?? [];
}

/** `tabId`'s manifest now references exactly `keys`. */
export function persistedKeysRecorded(tabId: string, keys: readonly string[]): void {
  persistedKeys.set(tabId, keys);
}

/** `tabId`'s copies left the vault. */
export function persistedKeysForgotten(tabId: string): void {
  persistedKeys.delete(tabId);
  storedSources.delete(tabId);
  purgedStates.delete(tabId);
}

/**
 * The state each document was in when the user deleted its stored copies. The autosave runs for
 * every open document whenever anything in the session changes; while a document is still in this
 * state, writing it would bring back what the user has just deleted.
 */
const purgedStates = new Map<string, string>();

/** The user deleted what the vault held of `tab`: nothing protects it now, and nothing is written until it changes. */
export function copiesPurged(tab: SessionTab): void {
  draftedTabs.delete(tab);
  purgedStates.set(tab.id, tab.working.stateId);
}

/** Whether the vault may hold copies of `tab`: not of a sensitive document, nor of one purged and unchanged since. */
export function keepsCopies(tab: SessionTab): boolean {
  return !tab.sensitive && purgedStates.get(tab.id) !== tab.working.stateId;
}

/**
 * The tab states whose draft the vault holds. A tab changes by being **replaced** in the
 * session snapshot, so a state that was written stays a member and every later one is not: no
 * write yet, one still waiting behind the autosave's debounce, and one that failed all read the
 * same — the tab as it is now was never stored. A weak set, so a closed tab's bytes are not kept.
 */
let draftedTabs = new WeakSet<SessionTab>();

/** `tab` — exactly this state of it — was written to the vault as a draft. */
export function draftWritten(tab: SessionTab): void {
  draftedTabs.add(tab);
  purgedStates.delete(tab.id);
}

/**
 * Whether the window holds work that closing it now would lose: a document with unsaved changes
 * that no draft protects, because its session keeps none (sensitive) or the draft does not
 * have its current state (the autosave is still waiting or writing, or the write failed), or one
 * with words in an open text box or paragraph, which no draft has.
 */
export function holdsUnprotectedWork(snapshot: SessionSnapshot): boolean {
  return snapshot.tabs.some(
    (tab) =>
      openTextOf(tab.id) !== null ||
      holdsTypedText(tab.id) ||
      (tab.dirty && (tab.sensitive || !draftedTabs.has(tab))),
  );
}

/**
 * The tail of the vault's write queue. Each write chains onto it so they run one at a time, and
 * the tail swallows a failure so the next write still runs; the caller of `queueDraftWrite`
 * is the one who sees the error.
 */
export const draftWrites: { current: Promise<unknown> } = { current: Promise.resolve() };

/** Run `work` after every write queued before it settles. */
export function queueDraftWrite<T>(work: () => Promise<T>): Promise<T> {
  const queued = draftWrites.current.then(work);
  draftWrites.current = queued.catch(() => undefined);
  return queued;
}

/**
 * Run `work` on the write queue **inside** the cross-window vault lock (`vault-channel.ts`):
 * the lock is taken first and the queue entered second, the order `sweepVault` and
 * `purgeActiveDocument` use. A draft write holds the lock for its blobs *and* its manifest, so
 * a sweep in another window cannot list a snapshot blob in between and delete it as an orphan.
 * Taking the lock inside a queued job instead would let a sweep that holds the lock wait on a
 * queue whose head is waiting for that lock. Without a channel there is no other window to
 * keep out, and it is the plain queue.
 */
export function queueVaultWrite<T>(work: () => Promise<T>): Promise<T> {
  const { channel } = persistenceStore.get();
  if (channel === null) return queueDraftWrite(work);
  return channel.runExclusive(() => queueDraftWrite(work));
}

/**
 * Whether this window may write or restore the draft `draftId`: it owns it, or there is no
 * channel to ask (before the channel opens and in the tests that never open one).
 */
export async function ownsDraft(draftId: string): Promise<boolean> {
  const { channel } = persistenceStore.get();
  return channel === null || (await channel.claimDraft(draftId));
}

/** This window stops owning `draftId`: its tab is gone, or a restore of it did not happen. */
export function disownDraft(draftId: string): void {
  persistenceStore.get().channel?.releaseDraft(draftId);
}

/** Back to a clean slate, for tests. */
export function resetPersistence(): void {
  persistenceStore.set(initialPersistenceState());
  persistedKeys.clear();
  draftedTabs = new WeakSet();
  storedSources.clear();
  purgedStates.clear();
  draftWrites.current = Promise.resolve();
}
