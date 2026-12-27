/**
 * The appearances pdf.js leaves out when it saves a form.
 *
 * It draws a typed value with the field's own font. A value that font cannot encode (`ğ ş ı İ`
 * in Helvetica) is saved with no appearance at all, and each reader draws it by itself, some
 * with other letters. `/NeedAppearances` says so only when `/AcroForm` is an indirect object,
 * so the missing appearance is what is looked for.
 *
 * It writes the options of a list box as plain characters, whatever codes the field's font uses:
 * the embedded face has two bytes per letter, so every option comes out as empty boxes, and in
 * Helvetica the Turkish letters come out as others. A list box it drew is always drawn again.
 */

import type { PDFDocument, PDFObject } from 'mupdf';
import { mapMupdfError, openPdf } from '../engines/mupdf';
import { openForWrite, resolved, saveIncremental } from '../engines/mupdf-write';
import { notoSansBytes } from '../engines/noto';
import { redrawFields } from './forms';
import { note, type OperationNote } from './types';

function needsAppearances(doc: PDFDocument): boolean {
  const form = resolved(doc.getTrailer().get('Root', 'AcroForm'));
  return String(resolved(form?.get('NeedAppearances'))) === 'true';
}

/** The object a widget draws, by number: a save that draws the widget gives it another one. */
const drawingOf = (widget: PDFObject): string => String(resolved(widget.get('AP'))?.get('N') ?? null);

/**
 * Draw the values `saved` holds without an appearance, and the list boxes the save drew, with the
 * face that has the Turkish letters. `before` is the file the values were typed into: one that
 * already said its drawings are out of date gets every value drawn, and the buttons that have no
 * drawing at all. The result is appended to the file, so a signature in it keeps covering its
 * bytes; with nothing to draw the same bytes come back. `notes` warns of what the page does not
 * show: characters drawn as boxes, or values left without a drawing.
 */
export async function drawSavedValues(
  saved: Uint8Array,
  before: Uint8Array,
): Promise<{ readonly bytes: Uint8Array; readonly notes: readonly OperationNote[] }> {
  const opened = await openForWrite(saved);
  const { doc } = opened;
  let original = null as PDFDocument | null;
  const source = (): PDFDocument => {
    original ??= openPdf(opened.mupdf, before);
    return original;
  };
  try {
    const all = needsAppearances(doc) && needsAppearances(source());
    const { drawn, notes } = await redrawFields(
      opened,
      all,
      // The save draws only widgets that are objects of their own.
      (list) => list.isIndirect() && drawingOf(list) !== drawingOf(source().newIndirect(list.asIndirect())),
    );
    if (drawn === 0) return { bytes: saved, notes };
    doc.getTrailer().get('Root', 'AcroForm').delete('NeedAppearances');
    return { bytes: saveIncremental(doc, 'form.appearances'), notes };
  } catch (error) {
    // The value is in the file either way: without the font (offline, before it was ever
    // loaded) it is saved undrawn rather than not at all.
    const fontMissing = await notoSansBytes().then(
      () => false,
      () => true,
    );
    if (fontMissing) return { bytes: saved, notes: [note('warning', 'form.note.appearance')] };
    throw mapMupdfError(error, 'form.appearances');
  } finally {
    original?.destroy();
    doc.destroy();
  }
}
