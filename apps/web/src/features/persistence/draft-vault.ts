/**
 * Removing documents from the vault: one document's stored copies, the unreferenced blobs, and
 * the key set this window announces to the others.
 *
 * Every deletion is from this origin's application storage. It does not overwrite the bytes
 * underneath, and it cannot reach a download, an external original or a browser backup.
 */

import {
  type DraftInventory,
  isRestorable,
  keysForDraft,
  type OpenDocumentKeys,
  planDocumentCleanup,
  planVaultCleanup,
  type SessionStore,
  type SessionTab,
  sourceKeyFor,
} from 'pdf-model';
import type { Translator } from 'pdf-shared';
import { loadRecentDocuments, removeRecentDocument } from '../../recent';
import { deleteRecentHandle, pruneRecentHandles, recentHandlesOf } from '../../recent-handles';
import { showFailure, showProblem, showResult } from '../core/toast-store';
import {
  copiesPurged,
  disownDraft,
  draftStorage,
  keepsCopies,
  ownsDraft,
  persistedKeysFor,
  persistedKeysForgotten,
  persistenceStore,
  queueDraftWrite,
  storedSourceKeyFor,
} from './persistence-store';

/** The manifest inventory; one that could not be read completely says so rather than throwing. */
export async function readInventory(): Promise<DraftInventory> {
  const storage = draftStorage();
  try {
    if (storage.readDraftInventory !== undefined) return await storage.readDraftInventory();
    return { drafts: await storage.readDrafts(), unreadable: [] };
  } catch {
    return { drafts: [], unreadable: [], enumerationFailed: true };
  }
}

/**
 * What every document open in this window holds, in the vault-key vocabulary. One that keeps no
 * copies (sensitive, or purged) protects none: if an older copy survives, letting it be collected
 * is the point.
 */
export function openVaultKeys(session: SessionStore, excludedTabId?: string): readonly OpenDocumentKeys[] {
  return session
    .getSnapshot()
    .tabs.filter((tab) => tab.id !== excludedTabId && keepsCopies(tab))
    .map((tab) => ({
      source: sourceKeyFor(tab.id, tab.source.sha256),
      snapshots: persistedKeysFor(tab.id),
    }));
}

/**
 * Remove `tabId`'s manifest, then every blob in `keys` that no other manifest, open document or
 * window still references. Answers the blobs that went, or `null` when nobody could say what else
 * references them: the manifest is gone then, and the blobs stay.
 *
 * The manifest goes either way, because it is the key recovery uses: a document marked sensitive
 * cannot come back as an ordinary tab on the next reload. An orphan blob costs space until a
 * sweep takes it; a deleted live one would cost the user a document.
 */
async function removeStored(
  session: SessionStore,
  tabId: string,
  keys: readonly string[],
  inventory: DraftInventory,
): Promise<readonly string[] | null> {
  const { channel } = persistenceStore.get();
  const storage = draftStorage();
  await channel?.forgetClosedWindows();
  // The plan ignores the target's own manifest, so planning ahead of its removal is exact.
  const removable =
    channel === null
      ? null
      : planDocumentCleanup(
          { manifestId: tabId, keys },
          {
            open: openVaultKeys(session, tabId),
            storedSources: [],
            inventory,
            peerReferences: channel.peerReferences(),
          },
        );
  await storage.deleteDraft(tabId);
  for (const key of removable ?? []) await storage.deleteSource(key);
  persistedKeysForgotten(tabId);
  return removable;
}

/**
 * Removes one tab's stored copies: its manifest and the blobs only it references. `null` means
 * the manifest went and the blobs stayed, because nobody could say what else references them.
 */
export async function forgetDraft(session: SessionStore, tabId: string): Promise<readonly string[] | null> {
  const inventory = await readInventory();
  const known = inventory.drafts.find((draft) => draft.id === tabId);
  // The source blob is stored when the document opens, so a tab closed before its first
  // automatic save owns one with no manifest to name it: without this it would stay in the vault
  // for good. It goes only if nothing else references it — the plan below applies the same
  // test (other manifests, other open documents, other windows) to every key it is given.
  const stored = storedSourceKeyFor(tabId);
  const owned = [
    ...new Set([
      ...(stored === undefined ? [] : [stored]),
      ...(known === undefined ? persistedKeysFor(tabId) : keysForDraft(known)),
    ]),
  ];
  return removeStored(session, tabId, owned, inventory);
}

/** The id of the draft stored in the file `name`. */
const draftIdOf = (name: string): string => name.replace(/\.json$/, '');

/**
 * Forget the file handles nothing needs: no recent entry, no document in `openIds` and no stored
 * draft, readable or not. An entry that is replaced by a later opening of its file leaves one. A
 * document open now and a draft reopen their file through the handle — a restored tab without it
 * could only Export. When the drafts cannot be listed nobody knows which those are, and all stay.
 */
export async function forgetUnneededHandles(
  openIds: ReadonlySet<string>,
  inventory: DraftInventory,
): Promise<void> {
  if (inventory.enumerationFailed === true) return;
  await pruneRecentHandles(
    new Set([
      ...loadRecentDocuments().map((item) => item.id),
      ...openIds,
      ...inventory.drafts.map((draft) => draft.id),
      ...inventory.unreadable.map(draftIdOf),
    ]),
  );
}

/** What a removal the user asked for did to everything the device keeps of one document. */
export interface DocumentRemoval {
  /** The blobs that were deleted. */
  readonly deleted: number;
  /** The drafts of the same document that closed windows had left, deleted with it. */
  readonly closedDrafts: number;
  /** Whether a copy stays: none, one another open tab or window uses, or nobody could say. */
  readonly copy: 'gone' | 'used' | 'unchecked';
}

/**
 * Removes everything this origin keeps of the document `tab` shows, not only what the tab itself
 * stored: the drafts windows that have closed left of it, its recent entries and the handles that
 * reopen it. A draft or an entry is the document's when it names a content the document has had here,
 * as opened or as saved, or when its handle reopens the same file. A name says nothing of a draft,
 * and only an entry stored without a fingerprint and without a draft goes by its name and size.
 *
 * What another open tab or window holds is that one's own and stays, and the answer says so. Where
 * nobody can say which windows are open, every other draft and recent entry of the document may be
 * an open window's: they stay too, and the copy counts as unchecked.
 *
 * An unreadable draft file protects nothing here, unlike in the sweep: no draft comes back from it,
 * and a document the user wants off the device must not stay for its sake.
 *
 * The document's own entry and handle go first, so a storage that fails later leaves neither. What
 * the content finds is deleted before a stored handle is read: Chromium 153 ends a private window
 * that reads one.
 */
export async function forgetDocument(session: SessionStore, tab: SessionTab): Promise<DocumentRemoval> {
  const { channel } = persistenceStore.get();
  const forgetEntry = async (id: string): Promise<void> => {
    removeRecentDocument(id);
    await deleteRecentHandle(id);
  };
  await forgetEntry(tab.id);
  const storage = draftStorage();
  const inventory = await readInventory();
  const open = new Set(session.getSnapshot().tabs.map((item) => item.id));
  /** The channel where a granted claim proves that the draft's window has closed. */
  const prover = channel !== null && (await channel.otherWindowsOpen()) !== null ? channel : null;
  let undecided = false;
  /** Whether `id` belongs to a window that has closed. */
  const abandoned = async (id: string): Promise<boolean> => {
    if (open.has(id)) return false;
    if (prover === null) {
      undecided = true;
      return false;
    }
    if (!(await prover.claimDraft(id))) return false;
    prover.releaseDraft(id);
    return true;
  };

  const contents = new Set<string | undefined>([
    tab.source.sha256,
    tab.lastWrittenSha256,
    ...tab.outputs.map((output) => output.writtenTo?.sha256),
  ]);
  contents.delete(undefined);
  const hashes = [...contents] as string[];
  const sources = hashes.map((sha256) => sourceKeyFor(tab.id, sha256));
  const texts = Object.entries(inventory.unreadableText ?? {}).filter(([, text]) =>
    hashes.some((sha256) => text.includes(sha256)),
  );
  const drafted = new Set([
    ...inventory.drafts.map((draft) => draft.id),
    ...inventory.unreadable.map(draftIdOf),
  ]);
  const own = inventory.drafts.find((draft) => draft.id === tab.id);

  /** The document's ids whose drafts are gone: its own, and those of closed windows. */
  const gone = new Set([tab.id]);
  let stored = 0;
  let deleted = 0;
  let unplanned = false;
  let inUse = false;
  /** Remove the drafts `ids` of closed windows, their entries, and the blobs only they and `keys` name. */
  const remove = async (ids: readonly string[], keys: readonly string[]): Promise<void> => {
    const closed = new Set<string>();
    for (const id of new Set(ids)) {
      if (gone.has(id)) continue;
      if (await abandoned(id)) closed.add(id);
      else if (drafted.has(id)) inUse = true;
    }
    for (const id of closed) gone.add(id);
    const found: string[] = [];
    const named = inventory.drafts.filter((draft) => closed.has(draft.id)).flatMap(keysForDraft);
    for (const key of new Set([...keys, ...named])) if (await storage.hasSource(key)) found.push(key);
    // The manifests go before the blobs they name: one left without its blob reads as a damaged draft.
    for (const id of closed) await storage.deleteDraft(id);
    const kept = texts.filter(([name]) => !gone.has(draftIdOf(name)));
    const removed = await removeStored(session, tab.id, found, {
      ...inventory,
      drafts: inventory.drafts.filter((draft) => !gone.has(draft.id)),
      unreadable: kept.map(([name]) => name),
      unreadableText: Object.fromEntries(kept),
    });
    stored += found.length;
    deleted += removed?.length ?? 0;
    if (removed === null) unplanned = true;
    for (const id of closed) await forgetEntry(id);
  };

  const entries = loadRecentDocuments();
  await remove(
    [
      ...inventory.drafts
        .filter((draft) => sources.includes(draft.sourceKey) || contents.has(draft.lastWrittenSha256))
        .map((draft) => draft.id),
      ...texts.map(([name]) => draftIdOf(name)),
      ...entries.filter((item) => contents.has(item.sha256)).map((item) => item.id),
    ],
    [...sources, ...(own === undefined ? persistedKeysFor(tab.id) : keysForDraft(own))],
  );
  for (const { id, name, sizeBytes, sha256 } of entries) {
    const alike = sha256 === undefined && name === tab.source.name && sizeBytes === tab.source.size;
    if (alike && !gone.has(id) && !drafted.has(id) && (await abandoned(id))) await forgetEntry(id);
  }
  const file = tab.source.handle;
  if (file !== undefined) await remove(await recentHandlesOf(file), []);
  await forgetUnneededHandles(open, inventory);

  return {
    deleted,
    closedDrafts: inventory.drafts.filter((draft) => draft.id !== tab.id && gone.has(draft.id)).length,
    copy: unplanned || undecided ? 'unchecked' : inUse || deleted < stored ? 'used' : 'gone',
  };
}

/** What to say of a removal after which a copy stays, or may stay: why, and which drafts went all the same. */
export function copyNotice({ copy, closedDrafts }: DocumentRemoval, t: Translator): string {
  if (copy === 'unchecked') return t('vault.copyUnchecked');
  return closedDrafts === 0 ? t('vault.copyKept') : t('vault.copyKeptClosedDrafts', { count: closedDrafts });
}

/**
 * The user-requested, **scoped** cleanup: forget the active document, here and now.
 *
 * It removes what the sensitive toggle removes, offered by name so the user can reach it without
 * changing a session setting. Unlike the toggle it is all or nothing: beside a draft file that
 * cannot be read it deletes nothing and says so. The document stays out of the vault until it
 * changes again (`copiesPurged`). Any copy the user downloaded, the file they opened it from, and any browser profile
 * backup are outside this application's reach — the notice says so.
 */
export async function purgeActiveDocument(session: SessionStore, t: Translator): Promise<void> {
  const tab = session.active;
  if (tab === null) return;
  const { channel } = persistenceStore.get();
  if (channel === null) {
    showProblem(t('vault.purgeNoChannel'));
    return;
  }
  try {
    await channel.runExclusive(async () => {
      const removal = await queueDraftWrite(async () => {
        const { unreadable, enumerationFailed } = await readInventory();
        if (enumerationFailed === true || unreadable.length > 0) return null;
        const outcome = await forgetDocument(session, tab);
        const current = session.getSnapshot().tabs.find((item) => item.id === tab.id);
        if (current !== undefined) copiesPurged(current);
        announceOpenKeys(session);
        return outcome;
      });
      if (removal === null) showProblem(t('vault.incomplete'));
      else if (removal.copy !== 'gone') showProblem(copyNotice(removal, t));
      else if (removal.closedDrafts === 0) showResult(t('vault.purged', { count: removal.deleted }));
      else
        showResult(t('vault.purgedClosedDrafts', { count: removal.deleted, drafts: removal.closedDrafts }));
    });
  } catch (error) {
    showFailure(error, t, 'write-failed');
  }
}

/**
 * The orphan sweep: delete the vault blobs no document references any more. It runs once at
 * start-up, after the drafts are back (`use-draft-recovery.ts`), and says nothing: it is a chore,
 * not something the user asked for.
 *
 * Before it lists the references it forgets the manifests of documents that were left open with
 * nothing to restore (`forgetCleanDrafts`), so the copies only those held go in the same run.
 *
 * It does nothing in the cases where deleting could lose the only copy of something. An
 * incomplete inventory means the reference graph is unknown. An unreachable peer channel
 * means another window's live documents are invisible, and a live window that never answered
 * is a window whose documents are unknown. A failure leaves the orphans for the next start.
 */
export async function sweepVault(session: SessionStore): Promise<void> {
  try {
    const { channel } = persistenceStore.get();
    if (channel === null || !channel.canReachPeers()) return;
    await channel.runExclusive(async () => {
      if (!(await channel.probe())) return;
      await queueDraftWrite(async () => {
        const storage = draftStorage();
        await forgetCleanDrafts(session);
        await channel.forgetClosedWindows();
        const inventory = await readInventory();
        const storedSources = (await storage.listSources?.()) ?? [];
        const plan = planVaultCleanup({
          open: openVaultKeys(session),
          storedSources,
          inventory,
          peerReferences: channel.peerReferences(),
        });
        if (!plan.ok) return;
        for (const key of plan.deleteKeys) await storage.deleteSource(key);
      });
    });
  } catch {
    // Orphans are only disk space; the next start tries again.
  }
}

/**
 * Removes the manifests of documents that were open with no unsaved change and no history when
 * their window went away: they are not restored, so nothing would ever name them again. A
 * manifest of a tab open in this window, or of a draft another window owns, stays.
 */
async function forgetCleanDrafts(session: SessionStore): Promise<void> {
  const storage = draftStorage();
  const open = new Set(session.getSnapshot().tabs.map((tab) => tab.id));
  for (const draft of (await readInventory()).drafts) {
    if (isRestorable(draft) || open.has(draft.id) || !(await ownsDraft(draft.id))) continue;
    await storage.deleteDraft(draft.id);
    disownDraft(draft.id);
  }
}

/**
 * Keep this window's claims on the drafts of the documents it has open (`vault-channel.ts`).
 * Every open tab is claimed — the claim is idempotent, and one the lock manager refused is asked
 * for again — and a tab that has left `previous` is released **after** the writes queued
 * for it, so the manifest its discard deletes is gone before another window can claim, and
 * restore, the draft. Returns the ids that are open now: the `previous` of the next call.
 */
export function syncDraftClaims(session: SessionStore, previous: ReadonlySet<string>): ReadonlySet<string> {
  const open = new Set(session.getSnapshot().tabs.map((tab) => tab.id));
  const { channel } = persistenceStore.get();
  if (channel !== null) {
    for (const id of open) void channel.claimDraft(id);
    for (const id of previous) {
      if (!open.has(id)) void queueDraftWrite(async () => disownDraft(id));
    }
  }
  return open;
}

/**
 * Tell the other windows which vault keys this one is holding, so their sweeps treat them as
 * live.
 */
export function announceOpenKeys(session: SessionStore): void {
  persistenceStore
    .get()
    .channel?.announce(openVaultKeys(session).flatMap(({ source, snapshots }) => [source, ...snapshots]));
}
