/**
 * The operation contract every capability runs through.
 *
 * One shape for all 18 capabilities: bytes in → bytes (or files) out, with
 * progress, cancellation and an honest report of what changed. The save path
 * and the UI never talk to an engine directly — they call an operation.
 *
 * Why the report is part of the result and not optional:
 * "which operation loses what is stated in the UI beforehand" is a product
 * contract, so a capability that cannot describe its own losses cannot be
 * wired in. Notes are i18n keys, which makes an untranslated note a compile
 * error instead of an English string in the interface.
 */

import type { MessageKey } from 'pdf-shared';

/** Engines that can produce bytes. Kept as a union so the save report can name them. */
export type OperationEngine = 'pdfjs' | 'mupdf' | 'tesseract' | 'model' | 'ghostscript';

export interface OperationProgress {
  /** Stable step id, used as the progress bar's key (e.g. `render`, `ocr`). */
  readonly phase: string;
  /** i18n key of the sentence shown next to the bar. */
  readonly labelKey: MessageKey;
  readonly done?: number;
  readonly total?: number;
}

export interface OperationContext {
  /** Every long operation is cancellable. */
  readonly signal: AbortSignal;
  readonly onProgress?: (progress: OperationProgress) => void;
}

export type OperationNoteKind = 'lost' | 'preserved' | 'changed' | 'warning';

export interface OperationNote {
  readonly kind: OperationNoteKind;
  readonly key: MessageKey;
  readonly params?: Readonly<Record<string, string | number>>;
}

export interface OperationReport {
  readonly engine: OperationEngine;
  /** Engine steps that actually ran, in order. */
  readonly steps: readonly string[];
  readonly notes: readonly OperationNote[];
  readonly inputBytes: number;
  readonly outputBytes: number;
  readonly pageCount: number;
  /**
   * Whether the file *format* stayed incremental. Any non-incremental writer
   * ends the fast path and must say so in the report.
   */
  readonly incremental: boolean;
}

export interface OperationOutcome {
  readonly bytes: Uint8Array;
  readonly report: OperationReport;
}

/** A produced file that is not the working document (split parts, images, text). */
export interface OutputFile {
  readonly name: string;
  readonly bytes: Uint8Array;
  readonly mime: string;
}

/**
 * A rectangle on one page in **unrotated user space** with a top-left origin —
 * the space `RedactRect` already uses and the space every overlay and the pointer
 * conversion speak (`[x0, y0, x1, y1]`, ascending).
 *
 * Shared by the annotation writer, the page-box operations and the redaction
 * marks so one coordinate rule cannot drift between three callers.
 */
export interface PageRect {
  readonly pageIndex: number;
  readonly rect: readonly [number, number, number, number];
}

/**
 * Stop at a cancellation point. The error is a plain `Error` named `AbortError`; a
 * caller that wraps what it catches with `toToolError` gets `aborted` from the name,
 * so no operation has to rethrow it untouched to keep it from becoming `internal`.
 */
export function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    const error = new Error('operation aborted');
    error.name = 'AbortError';
    throw error;
  }
}

/** How long an engine may hold the main thread before the page gets a turn, in milliseconds. */
const TURN_LENGTH = 12;

/**
 * A cancellation point for a long loop over a synchronous engine: called between pages, it lets the
 * event loop run when the current turn has lasted long enough, so progress paints and a press of
 * Cancel arrives, and then stops for an abort. A timer per page would cost a browser 4 ms each.
 */
export function turnTaker(signal: AbortSignal): () => Promise<void> {
  let started = performance.now();
  return async () => {
    if (performance.now() - started >= TURN_LENGTH) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      started = performance.now();
    }
    throwIfAborted(signal);
  };
}

/**
 * One constructor for report notes. `kind` carries the honesty contract:
 * `lost` = the user must be told, `preserved` = the deliberate guarantee,
 * `changed` = the operation altered it, `warning` = an advisory.
 */
export function note(
  kind: OperationNoteKind,
  key: MessageKey,
  params?: Readonly<Record<string, string | number>>,
): OperationNote {
  return params === undefined ? { kind, key } : { kind, key, params };
}
