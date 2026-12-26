/**
 * The appearances pdf.js leaves out when it saves a form.
 *
 * It draws a typed value with the field's own font. A value that font cannot encode (`ğ ş ı İ`
 * in Helvetica) is saved with no appearance at all, and each reader draws it by itself, some
 * with other letters. `/NeedAppearances` says so only when `/AcroForm` is an indirect object,
 * so the missing appearance is what is looked for.
 */

import type { PDFDocument } from 'mupdf';
import { loadMupdf, mapMupdfError, openPdf } from '../engines/mupdf';
import { openForWrite, resolved, saveIncremental } from '../engines/mupdf-write';
import { notoSansBytes } from '../engines/noto';
import { redrawFields } from './forms';
import { note, type OperationNote } from './types';

function needsAppearances(doc: PDFDocument): boolean {
  const form = resolved(doc.getTrailer().get('Root', 'AcroForm'));
  return String(resolved(form?.get('NeedAppearances'))) === 'true';
}

/**
 * Draw the values `saved` holds without an appearance, with the face that has the Turkish
 * letters. `before` is the file the values were typed into: one that already said its drawings
 * are out of date gets every value drawn. The result is appended to the file, so a signature
 * in it keeps covering its bytes; with nothing to draw the same bytes come back. `notes` warns
 * of what the page does not show: characters drawn as boxes, or values left without a drawing.
 */
export async function drawSavedValues(
  saved: Uint8Array,
  before: Uint8Array,
): Promise<{ readonly bytes: Uint8Array; readonly notes: readonly OperationNote[] }> {
  const opened = await openForWrite(saved);
  const { doc } = opened;
  try {
    let all = false;
    if (needsAppearances(doc)) {
      const original = openPdf(await loadMupdf(), before);
      try {
        all = needsAppearances(original);
      } finally {
        original.destroy();
      }
    }
    const { drawn, notes } = await redrawFields(
      opened,
      (widget) => all || (widget.get('AP').isNull() && !widget.getInheritable('V').isNull()),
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
    doc.destroy();
  }
}
