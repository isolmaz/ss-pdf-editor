/** MuPDF as a **reader**: one opened document for several questions about the same file. */

import type { PDFDocument } from 'mupdf';
import { loadMupdf, type Mupdf, openPdf } from './mupdf';

interface ReadDocument {
  readonly doc: PDFDocument;
  /**
   * The document needs a password it was not given. Ask this, never `needsPassword()`: that call
   * tries the empty password, which leaves an unlocked document undecryptable and still says yes.
   */
  readonly locked: boolean;
}

/** The documents {@link withSharedDocument} holds open, by the bytes they were opened from. */
const sharedDocuments = new WeakMap<Uint8Array, ReadDocument>();

/**
 * Answer several questions about one file from one opened document: a reader that asks
 * {@link openForReading} for these `bytes` while `run` is working gets it. Every open copies and
 * parses the whole file on the main thread, which a large file must not pay once per question.
 *
 * `run` can unlock a protected document for the readers it asks from then on; a password that does
 * not open it leaves it locked. The stored permissions are read before that: the owner password
 * lifts them.
 */
export async function withSharedDocument<T>(
  bytes: Uint8Array,
  run: (unlock: (password: string) => void) => Promise<T>,
): Promise<T> {
  const doc = openPdf(await loadMupdf(), bytes);
  try {
    const locked = doc.needsPassword();
    sharedDocuments.set(bytes, { doc, locked });
    return await run((password) => {
      sharedDocuments.set(bytes, { doc, locked: locked && doc.authenticatePassword(password) === 0 });
    });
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
): ReadDocument & { readonly close: () => void } {
  const shared = sharedDocuments.get(bytes);
  if (shared !== undefined) return { ...shared, close: () => undefined };
  const doc = openPdf(mupdf, bytes);
  return { doc, locked: doc.needsPassword(), close: () => doc.destroy() };
}
