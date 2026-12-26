/** Several readers over one opened document: each answers as it does alone, and the file is opened once. */

import { PDFDocument } from 'mupdf';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { listPdfFonts } from '../ops/pdf-fonts';
import { inspectProtection } from '../ops/security';
import { verifySignatures } from '../ops/signature-status';
import { withSharedDocument } from './mupdf-read';

function document(options: string): Uint8Array {
  const doc = new PDFDocument();
  const font = doc.addObject({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica' });
  doc.insertPage(0, doc.addPage([0, 0, 200, 200], 0, { Font: { F: font } }, 'BT /F 9 Tf (a) Tj ET'));
  // The name alone makes the signature reader open the file.
  doc.addStream('/ByteRange', {});
  const bytes = new Uint8Array(doc.saveToBuffer(options).asUint8Array());
  doc.destroy();
  return bytes;
}

const readAll = (bytes: Uint8Array) =>
  Promise.all([listPdfFonts(bytes), inspectProtection(bytes), verifySignatures(bytes)]);

afterEach(() => {
  vi.restoreAllMocks();
});

describe('withSharedDocument', () => {
  it('answers every reader from one opened document, as each answers alone', async () => {
    const bytes = document('');
    const opened = vi.spyOn(PDFDocument, 'openDocument');
    const alone = await readAll(bytes);
    expect(opened).toHaveBeenCalledTimes(3);
    opened.mockClear();
    expect(await withSharedDocument(bytes, () => readAll(bytes))).toEqual(alone);
    expect(opened).toHaveBeenCalledTimes(1);
    // The shared document is gone with the call: the next reader opens its own.
    expect(await listPdfFonts(bytes)).toEqual(alone[0]);
    expect(opened).toHaveBeenCalledTimes(2);
  });

  it('closes the document when a reader fails, and refuses fonts behind a password', async () => {
    const locked = document('encrypt=aes-256,user-password=u,owner-password=o');
    const closed = vi.spyOn(PDFDocument.prototype, 'destroy');
    await expect(withSharedDocument(locked, () => listPdfFonts(locked))).rejects.toMatchObject({
      code: 'encrypted-unsupported',
    });
    expect(closed).toHaveBeenCalledTimes(1);
  });
});
