/**
 * Repair a damaged PDF.
 *
 * MuPDF repairs a file as it opens it: when the cross-reference table or the trailer is missing,
 * truncated or points at the wrong offsets, it rebuilds the table by reading every object in the
 * file (`wasRepaired()` says it had to). Saving the document then writes the objects it found
 * as a clean file with a table of its own, which every reader opens without a repair of its own.
 *
 * A file cut short still has its page tree, which lists the pages that were lost with the end: the
 * entries that point at nothing are taken out, so the pages that are there make a whole document,
 * and the report says how many of how many were recovered.
 *
 * The output is read back before it is returned: it must open without a repair, hold the same
 * pages and be a file the viewer's engine opens too. A file with nothing MuPDF can read (no
 * objects, no pages) is `corrupt-document`, never an empty document presented as a repair.
 */

import type { PDFDocument, PDFObject } from 'mupdf';
import { ToolError } from 'pdf-shared';
import { mapMupdfError, openPdf } from '../engines/mupdf';
import { openForWrite, producerKeptNote, saveRewrite } from '../engines/mupdf-write';
import { openWithPdfjs } from '../engines/pdfjs-handle';
import { arrayUnder, catalogOf, dictionaryUnder } from './sanitize-graph';
import { countSignedFields } from './signature-status';
import {
  note,
  type OperationContext,
  type OperationNote,
  type OperationOutcome,
  throwIfAborted,
} from './types';

export interface RepairOutcome extends OperationOutcome {
  /** Whether the file was damaged: MuPDF had to rebuild its structure to open it. */
  readonly repaired: boolean;
}

/**
 * Take the entries that name no page out of the page tree under `node`, with the branches that end
 * up empty, and set every `/Count` to what is left. Answers that number.
 */
function dropMissingPages(node: PDFObject, seen: Set<number>): number {
  if (!node.isDictionary()) return 0;
  const kids = arrayUnder(node, 'Kids');
  if (kids === null) return 1;
  if (node.isIndirect()) {
    // A tree that comes back to one of its own branches: the second visit adds no page.
    if (seen.has(node.asIndirect())) return 0;
    seen.add(node.asIndirect());
  }
  let count = 0;
  for (let index = kids.length - 1; index >= 0; index -= 1) {
    const left = dropMissingPages(kids.get(index), seen);
    if (left === 0) kids.delete(index);
    count += left;
  }
  node.put('Count', count);
  return count;
}

/** The pages the file says it has, and the ones that are there after {@link dropMissingPages}. */
function recoverPages(doc: PDFDocument): { readonly total: number; readonly left: number } {
  const total = doc.countPages();
  const tree = dictionaryUnder(catalogOf(doc), 'Pages');
  return { total, left: tree === null ? 0 : dropMissingPages(tree, new Set()) };
}

export async function repairDocument(bytes: Uint8Array, context: OperationContext): Promise<RepairOutcome> {
  throwIfAborted(context.signal);
  const { mupdf, doc } = await openForWrite(bytes);
  let repaired: boolean;
  let signed: boolean;
  let pageCount: number;
  let totalPages: number;
  let out: Uint8Array;
  try {
    const found = recoverPages(doc);
    pageCount = found.left;
    totalPages = found.total;
    if (pageCount === 0) {
      throw new ToolError('corrupt-document', {
        engine: 'mupdf',
        engineMessage: 'no page could be read from the file',
      });
    }
    signed = countSignedFields(doc) > 0;
    out = saveRewrite(doc, 'repair');
    // Asked last: MuPDF repairs lazily, when an object it needs is not where the table says, so the
    // flag is only complete once the whole file has been read for the save.
    repaired = doc.wasRepaired();
  } catch (error) {
    throw mapMupdfError(error, 'repair');
  } finally {
    doc.destroy();
  }

  throwIfAborted(context.signal);
  const written = openPdf(mupdf, out);
  let writtenPages: number;
  let writtenRepaired: boolean;
  try {
    writtenPages = written.countPages();
    writtenRepaired = written.wasRepaired();
  } catch (error) {
    throw mapMupdfError(error, 'repair.verify');
  } finally {
    written.destroy();
  }
  const handle = await openWithPdfjs(out, { signal: context.signal });
  let viewerPages: number;
  try {
    viewerPages = handle.pageCount;
  } finally {
    await handle.destroy();
  }
  if (writtenRepaired || new Set([pageCount, writtenPages, viewerPages]).size > 1) {
    throw new ToolError('repair-failed', {
      engine: 'mupdf',
      engineMessage: `the repaired file has ${writtenPages} pages (${viewerPages} in the viewer) and ${
        writtenRepaired ? 'still needs a repair' : 'opens as it is'
      }, expected ${pageCount}`,
    });
  }

  const notes: OperationNote[] = repaired
    ? [note('changed', 'op.note.repair.rebuilt'), note('warning', 'op.note.repair.check')]
    : [note('changed', 'op.note.repair.rewritten')];
  if (totalPages > pageCount) {
    notes.push(note('lost', 'op.note.repair.recovered', { pages: pageCount, total: totalPages }));
  }
  if (signed) notes.push(note('lost', 'op.note.repair.signatureBroken'));
  notes.push(producerKeptNote(), note('preserved', 'op.note.repair.verified', { pages: pageCount }));

  return {
    bytes: out,
    repaired,
    report: {
      engine: 'mupdf',
      steps: repaired ? ['load', 'repair', 'save'] : ['load', 'save'],
      notes,
      inputBytes: bytes.byteLength,
      outputBytes: out.byteLength,
      pageCount,
      incremental: false,
    },
  };
}
