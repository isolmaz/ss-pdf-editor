/**
 * The retention policy for the browser vault.
 *
 * This module is **policy, not storage**: it decides which blob keys *may* be deleted,
 * and it is deliberately free of the DOM so the decision can be checked without a
 * browser. `apps/web/src/drafts.ts` performs the I/O it describes.
 *
 * ## What the vault holds
 *
 * - One manifest per persisted document: `drafts/<id>.json`.
 * - One content-addressed blob per distinct source document: `sources/src-<sha256>.pdf`.
 *   Two tabs, two windows or two sessions that open the same document share that one
 *   blob — which is why a key that looks unreferenced from one document's point of view
 *   is not necessarily garbage.
 * - One blob per retained working snapshot: `sources/snapshot-<id>.pdf`.
 *
 * ## The policy, and why each rule is the safe one
 *
 * 1. **Sensitive documents are never persisted.** `keysForDraft` is the only place that
 *    answers “what does this document own”, and a sensitive document owns nothing.
 * 2. **Uncertain references retain.** A key is deletable only when the whole inventory
 *    was read and it is referenced by nothing: no manifest, no other open document, and
 *    no other window that said so. A manifest that holds no readable draft still protects
 *    every key its text names. A failed enumeration, or a manifest whose very text cannot
 *    be read, makes the plan *refuse* rather than sweep — the alternative deletes a live
 *    document's only copy to reclaim space.
 * 3. **Deletion is logical, not physical.** Removing a row from the origin-private file
 *    system does not overwrite the bytes underneath, and it cannot reach a copy the user
 *    downloaded, opened from disk, or that the browser put in a backup. The UI must not
 *    describe it as secure erasure.
 */

import type { Draft, DraftInventory } from './drafts';

/** Every vault key one persisted document owns: its source blob plus its snapshots'. */
export function keysForDraft(draft: Draft): readonly string[] {
  return [draft.sourceKey, ...(draft.snapshots ?? []).map((snapshot) => snapshot.key)];
}

/**
 * The keys a single document owns *right now*, for the scoped cleanup the user asks for
 * by name. Answers the question for the document in front of them, not for the vault.
 */
export interface DocumentRetention {
  /** The manifest to remove. */
  readonly manifestId: string;
  /** The blobs that may be removed when nothing else references them. */
  readonly keys: readonly string[];
}

/** The blob keys one open document currently holds in memory. */
export interface OpenDocumentKeys {
  readonly source: string;
  readonly snapshots: readonly string[];
}

export interface VaultCleanupInput {
  /** What every document open in **this** window references. */
  readonly open: readonly OpenDocumentKeys[];
  /** What storage currently holds, verbatim — never a guess from a prior read. */
  readonly storedSources: readonly string[];
  /** The manifest inventory, including how complete it was. */
  readonly inventory: DraftInventory;
  /**
   * Keys another window reported as live (`vault-channel.ts`). Required: a caller without a
   * channel has no peer knowledge, and "no peers" must be a decision it states (`[]`) rather
   * than something an omitted field quietly means.
   */
  readonly peerReferences: readonly string[];
}

export type VaultCleanupPlan =
  | { readonly ok: true; readonly deleteKeys: readonly string[]; readonly retained: number }
  | { readonly ok: false; readonly reason: 'incomplete-inventory' };

/**
 * The keys among `keys` that nothing references, `manifestId`'s own draft aside, or `null`.
 *
 * The `null` is the important half. `enumerationFailed` means the directory could not be
 * listed and an unreadable manifest without a text means one exists that says nothing at all —
 * either way the reference graph is unknown, so *nothing* may be deleted and the caller says
 * so. Orphan bytes cost space; deleted live bytes cost the user a document.
 */
function unreferenced(
  keys: readonly string[],
  input: VaultCleanupInput,
  manifestId?: string,
): readonly string[] | null {
  const { drafts, unreadable, unreadableText = {}, enumerationFailed } = input.inventory;
  const texts = Object.values(unreadableText);
  if (enumerationFailed === true || unreadable.length > texts.length) return null;
  const referenced = new Set<string>();
  for (const document of input.open) {
    referenced.add(document.source);
    for (const key of document.snapshots) referenced.add(key);
  }
  for (const draft of drafts) {
    if (draft.id === manifestId) continue;
    for (const key of keysForDraft(draft)) referenced.add(key);
  }
  for (const key of input.peerReferences) referenced.add(key);
  return keys.filter((key) => !referenced.has(key) && !texts.some((text) => text.includes(key)));
}

/** Which stored blobs may be deleted, or a refusal. */
export function planVaultCleanup(input: VaultCleanupInput): VaultCleanupPlan {
  const stored = [...new Set(input.storedSources)];
  const deleteKeys = unreferenced(stored, input);
  if (deleteKeys === null) return { ok: false, reason: 'incomplete-inventory' };
  return { ok: true, deleteKeys, retained: stored.length - deleteKeys.length };
}

/**
 * The keys that may go when one document is cleaned up on the user's request.
 *
 * The rule is the same as the sweep's, scoped: a key the document owns is removable only
 * when no *other* manifest, no open document and no other window still references it.
 * `null` means the inventory was incomplete and the caller must not delete anything.
 */
export function planDocumentCleanup(
  target: DocumentRetention,
  input: VaultCleanupInput,
): readonly string[] | null {
  return unreferenced(target.keys, input, target.manifestId);
}
