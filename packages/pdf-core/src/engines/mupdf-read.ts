/** MuPDF as a **reader**: one opened document for several questions about the same file. */

import type { PDFDocument } from 'mupdf';
import { loadMupdf, type Mupdf, openPdf } from './mupdf';

/** The documents {@link withSharedDocument} holds open, by the bytes they were opened from. */
const sharedDocuments = new WeakMap<Uint8Array, PDFDocument>();

/**
 * Answer several questions about one file from one opened document: a reader that asks
 * {@link openForReading} for these `bytes` while `run` is working gets it. Every open copies and
 * parses the whole file on the main thread, which a large file must not pay once per question.
 */
export async function withSharedDocument<T>(bytes: Uint8Array, run: () => Promise<T>): Promise<T> {
  const doc = openPdf(await loadMupdf(), bytes);
  sharedDocuments.set(bytes, doc);
  try {
    return await run();
  } finally {
    sharedDocuments.delete(bytes);
    doc.destroy();
  }
}

/**
 * The document of `bytes` for a reader that neither edits nor authenticates it: the shared one when
 * there is one, or its own. The caller must `close()` it, which leaves a shared document open.
 */
export function openForReading(
  mupdf: Mupdf,
  bytes: Uint8Array,
): { readonly doc: PDFDocument; readonly close: () => void } {
  const shared = sharedDocuments.get(bytes);
  if (shared !== undefined) return { doc: shared, close: () => undefined };
  const doc = openPdf(mupdf, bytes);
  return { doc, close: () => doc.destroy() };
}
