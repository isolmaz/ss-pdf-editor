/**
 * Applied operations and the version snapshots that make them undoable.
 *
 * **Why one op kind.** Every document capability — page delete, rotate, stamp,
 * OCR, redaction, encryption — ends the same way: the working document becomes
 * a *new* PDF. That is a writer step, and the journal allows
 * engine-opaque operations to revert through the nearest **working-version
 * snapshot** rather than through a replayable payload. So the journal stores the
 * data-only fact "the working document's bytes were replaced (before → after)"
 * and keeps the bytes themselves in the tab's snapshot store, keyed by id.
 *
 * That gives one uniform, honest rule:
 *  - undo/redo move between snapshots (and back to the source master for
 *    `before: null`), so chronological order is preserved across engines;
 *  - a snapshot the session no longer holds makes the step **unavailable**, and
 *    the UI says so instead of replaying a payload onto the wrong base;
 *  - structural page edits (reorder/delete/duplicate/insert) are materialized
 *    through `extractPages` *when they are applied*, so what the viewer shows is
 *    what the file holds — a page delete does not wait for a save to become real.
 */

import type { MessageKey } from 'pdf-shared';
import type { JournalEntry, JsonValue } from './journal';

/** The journal op kind document capabilities write. Data only — never functions. */
export const DOCUMENT_CHANGE_KIND = 'document.change';

/** Who signed and where, as the save warning names it. */
export interface SignatureName {
  readonly signer: string | null;
  readonly fieldName: string;
}

/**
 * A signed file a step produced. The warning a save owes about it needs only its size and hash —
 * an output keeps the signature exactly when it starts with that file — so the warning does not
 * depend on the budget still holding the bytes.
 */
export interface SignedVersion {
  readonly size: number;
  readonly sha256: string;
  readonly signatures: readonly SignatureName[];
}

/** Whether a stored value is a `SignedVersion`: storage is untrusted input. */
export function isSignedVersion(value: unknown): value is SignedVersion {
  if (typeof value !== 'object' || value === null) return false;
  const { size, sha256, signatures } = value as Partial<SignedVersion>;
  return (
    Number.isSafeInteger(size) &&
    typeof sha256 === 'string' &&
    Array.isArray(signatures) &&
    signatures.every(
      (item: Partial<SignatureName> | null) =>
        typeof item?.fieldName === 'string' && (item.signer === null || typeof item.signer === 'string'),
    )
  );
}

export interface DocumentChangePayload {
  /** Snapshot id of the bytes in effect before the operation; `null` = the source master. */
  readonly before: string | null;
  readonly beforeOverlays?: JsonValue;
  /** Pending values left after materialization; absent in legacy entries means none. */
  readonly afterOverlays?: JsonValue;
  /** Snapshot id of the bytes the operation produced. */
  readonly after: string;
  /** What the producing engine did, for the History panel and the save report. */
  readonly engine: string;
  readonly steps: readonly string[];
  /** Set when the operation signed the document. */
  readonly signed?: SignedVersion;
}

/** Bytes produced by an applied operation; held for undo/redo and for saving. */
export interface ProducedDocument {
  readonly id: string;
  readonly bytes: Uint8Array;
  readonly pageCount: number;
  /** Size of the document this one replaced, so the report can show the delta. */
  readonly inputBytes: number;
  readonly labelKey: MessageKey;
  readonly labelParams?: Readonly<Record<string, string | number>>;
}

/**
 * What a journal step asks the caller to do. `pdf-model` never touches an
 * engine: it reports the state change and the app re-materializes the viewer.
 */
export type HistoryStep =
  | {
      readonly kind: 'document';
      /** Snapshot the viewer must now show; `null` = the untouched source master. */
      readonly produced: ProducedDocument | null;
      readonly pageCount: number;
      readonly entry: JournalEntry;
    }
  | { readonly kind: 'overlays'; readonly entry: JournalEntry }
  | { readonly kind: 'unavailable'; readonly entry: JournalEntry };

export type HistoryResult =
  | { readonly kind: 'done'; readonly step: HistoryStep; readonly direction: 'undo' | 'redo' }
  | { readonly kind: 'empty' };

/**
 * Snapshot retention budget. Undo history is worth memory, but never unbounded:
 * a 100 MB document keeps its most recent versions inside `max(3 × file, 64 MB)`, all open
 * documents together stay inside `totalBytes`, and `SessionSnapshot.reach` says how far the
 * history of the active one still reaches.
 *
 * Two versions of a document are never dropped, whatever the budget says: the one it shows and
 * the one its next undo returns to. That floor makes a single undo always possible; it is also
 * what lets documents whose versions are each larger than the budget exceed it, which
 * `tools/measure` reports as a number rather than hiding.
 */
export const SNAPSHOT_BUDGET = {
  minBytes: 64 * 1024 * 1024,
  factor: 3,
  /** All open documents together; the ones in the background give up versions first. */
  totalBytes: 512 * 1024 * 1024,
} as const;

export function snapshotBudgetFor(documentBytes: number): number {
  return Math.max(SNAPSHOT_BUDGET.minBytes, documentBytes * SNAPSHOT_BUDGET.factor);
}
