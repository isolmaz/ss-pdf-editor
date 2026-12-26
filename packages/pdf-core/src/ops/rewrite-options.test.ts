/**
 * Every operation that ends in a full rewrite, over a document that MuPDF's renumbering saves get
 * wrong: images with a soft mask, form XObjects without `/Resources` of their own, page resources
 * held in objects, and gaps in the object numbers. What the operation does not edit renders pixel
 * for pixel as before, and the output holds one revision with nothing unreferenced in it.
 */

import * as mupdf from 'mupdf';
import { describe, expect, it } from 'vitest';
import { compressDocument } from './compress';
import { writePageLabels } from './page-labels';
import { prepareForPdfA } from './pdfa-prepare';
import { sanitizeDocument } from './sanitize';
import { unlockDocument } from './security';
import { applyTextEdit } from './text-edit';

const run = { signal: new AbortController().signal };
const PAGES = 3;

function open(bytes: Uint8Array) {
  const doc = mupdf.PDFDocument.openDocument(bytes.slice(), 'application/pdf').asPDF();
  if (doc === null) throw new Error('not a PDF');
  return doc;
}

/** Three pages in two revisions: the second one frees a script and a stream the first one held. */
function fixture(): Uint8Array {
  const doc = new mupdf.PDFDocument();
  const gap = (): void => {
    doc.addStream('LEFTOVER', {});
  };
  const solid = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, 50, 50], false);
  solid.clear(90);
  const alpha = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, 50, 50], true);
  alpha.getPixels().set(Uint8Array.from({ length: 50 * 50 * 4 }, (_unused, at) => (at * 7) % 251));
  gap();
  const jpeg = doc.addImage(new mupdf.Image(solid.asJPEG(90, false).slice()));
  jpeg.put(
    'SMask',
    doc.addStream(
      Uint8Array.from({ length: 2500 }, (_unused, at) => at % 256),
      {
        Type: 'XObject',
        Subtype: 'Image',
        Width: 50,
        Height: 50,
        ColorSpace: 'DeviceGray',
        BitsPerComponent: 8,
      },
    ),
  );
  gap();
  const png = doc.addImage(new mupdf.Image(alpha.asPNG().slice()));
  const form = (content: string, extra: object = {}) =>
    doc.addStream(content, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 100, 100], ...extra });
  const nested = form('1 0 0 rg 60 0 20 20 re f');
  gap();
  const bare = form('0 1 0 rg 60 0 20 20 re f');
  const outer = form('/N Do', { Resources: { XObject: { N: nested } } });
  const font = doc.addObject({
    Type: 'Font',
    Subtype: 'Type1',
    BaseFont: 'Helvetica',
    Encoding: 'WinAnsiEncoding',
  });
  for (let index = 0; index < PAGES; index += 1) {
    const resources = doc.addObject({ Font: { F: font }, XObject: { J: jpeg, P: png, B: bare, O: outer } });
    const page = doc.addPage(
      [0, 0, 400, 500],
      0,
      resources,
      `BT /F 20 Tf 50 100 Td (Sheet ${index + 1}) Tj ET /B Do q 1 0 0 1 0 60 cm /O Do Q ` +
        'q 80 0 0 80 300 300 cm /J Do Q q 80 0 0 80 150 300 cm /P Do Q',
    );
    page.put('Annots', [
      doc.addObject({ Type: 'Annot', Subtype: 'Stamp', F: 4, Rect: [200, 20, 300, 120], AP: { N: outer } }),
    ]);
    doc.insertPage(-1, page);
  }
  const script = doc.addObject({ S: 'JavaScript', JS: doc.newString('removedScript()') });
  doc.getTrailer().get('Root').put('OpenAction', script);
  const first = open(new Uint8Array(doc.saveToBuffer('').asUint8Array()));
  first.getTrailer().get('Root').delete('OpenAction');
  first.deleteObject(script.asIndirect());
  const bytes = new Uint8Array(first.saveToBuffer('incremental').asUint8Array());
  first.destroy();
  doc.destroy();
  return bytes;
}

/** Each page's pixels, annotations included. */
function renders(bytes: Uint8Array): Uint8Array[] {
  const doc = open(bytes);
  try {
    return Array.from({ length: doc.countPages() }, (_unused, index) => {
      const pixmap = doc
        .loadPage(index)
        .toPixmap(mupdf.Matrix.identity, mupdf.ColorSpace.DeviceRGB, false, true);
      return Uint8Array.from(pixmap.getPixels());
    });
  } finally {
    doc.destroy();
  }
}

function expectSamePages(output: Uint8Array, input: Uint8Array, pages: readonly number[]): void {
  const after = renders(output);
  const before = renders(input);
  expect(after).toHaveLength(PAGES);
  for (const index of pages) {
    expect(Buffer.compare(after[index] as Uint8Array, before[index] as Uint8Array), `page ${index}`).toBe(0);
  }
}

/** Every stream and dictionary the file holds, decoded, as one string. */
function everything(bytes: Uint8Array): string {
  const doc = open(bytes);
  try {
    let out = '';
    for (let number = 1; number < doc.countObjects(); number += 1) {
      const object = doc.newIndirect(number);
      out += `${object.isStream() ? object.readStream().asString() : ''}\n${object.resolve().toString()}\n`;
    }
    return out;
  } finally {
    doc.destroy();
  }
}

function expectOneRevision(bytes: Uint8Array): void {
  const raw = Buffer.from(bytes).toString('latin1');
  expect(raw.match(/startxref/g)).toHaveLength(1);
  expect(raw).not.toContain('/Prev');
  const content = everything(bytes);
  expect(content).not.toContain('LEFTOVER');
  expect(content).not.toContain('removedScript');
}

const ALL = [0, 1, 2];

describe('operations that rewrite the whole file', () => {
  it('starts from a file with two revisions and unreferenced objects', () => {
    const raw = Buffer.from(fixture()).toString('latin1');
    expect(raw.match(/startxref/g)).toHaveLength(2);
    expect(raw).toContain('removedScript');
    expect(raw).toContain('LEFTOVER');
  });

  it('sanitising keeps every image and form', async () => {
    const source = fixture();
    const out = await sanitizeDocument(
      source,
      {
        javascript: true,
        files: true,
        metadata: true,
        privateData: true,
        thumbnails: true,
        links: false,
        comments: false,
        forms: 'keep',
        layers: true,
      },
      run,
    );
    expectSamePages(out.bytes, source, ALL);
    expectOneRevision(out.bytes);
  });

  it('writing page labels keeps every image and form', async () => {
    const source = fixture();
    const out = await writePageLabels(
      source,
      [{ startPage: 0, style: 'decimal', prefix: 'A-', start: 1 }],
      run,
    );
    expectSamePages(out.bytes, source, ALL);
    expectOneRevision(out.bytes);
  });

  it('erasing a line of text keeps the other pages, and the line is gone from the file', async () => {
    const source = fixture();
    const out = await applyTextEdit(
      source,
      { erase: [{ pageIndex: 0, rects: [[45, 378, 200, 408]] }], insert: [], fonts: {} },
      run,
    );
    expectSamePages(out.bytes, source, [1, 2]);
    expectOneRevision(out.bytes);
    expect(everything(out.bytes)).toContain('Sheet 2');
    expect(everything(out.bytes)).not.toContain('Sheet 1');
  });

  it('removing the password keeps every image and form', async () => {
    const source = fixture();
    const plain = open(source);
    const locked = new Uint8Array(
      plain.saveToBuffer('encrypt=aes-256,user-password=a,owner-password=b').asUint8Array(),
    );
    plain.destroy();
    const out = await unlockDocument(locked, 'a', run);
    expectSamePages(out.bytes, source, ALL);
    expectOneRevision(out.bytes);
  });

  it('preparing for PDF/A keeps every image and form', async () => {
    const source = fixture();
    const out = await prepareForPdfA(source, 2, run);
    expectSamePages(out.bytes, source, ALL);
    expectOneRevision(out.bytes);
  });

  it.each([true, false])(
    'compressing keeps every image and form (metadata removed: %s)',
    async (stripMetadata) => {
      const source = fixture();
      const out = await compressDocument(
        source,
        { mode: 'structure', stripMetadata, keepProducer: true },
        run,
      );
      expectSamePages(out.bytes, source, ALL);
      expectOneRevision(out.bytes);
    },
  );
});
