/**
 * Compression against real bytes. The wrong answers that matter: "clean metadata" that
 * also removes the producer line, a structure rewrite that loses a page or its text, a
 * growth reported as a saving, and a rasterised page that keeps its old text (or takes
 * the untouched pages and the outline down with it).
 */

import { describe, expect, it } from 'vitest';
import { PRODUCER_LINE } from '../engines/mupdf-write';
import { assembleRaster, compressDocument } from './compress';

const run = { signal: new AbortController().signal };

/** Two pages of text, the second turned; a title, an author and a one-item outline. */
async function fixture(): Promise<Uint8Array> {
  const mupdf = await import('mupdf');
  const doc = new mupdf.PDFDocument();
  const font = doc.addObject({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica' });
  for (const [index, word] of ['Alpha', 'Bravo'].entries()) {
    const text = `BT /F 24 Tf 40 700 Td (${word}) Tj ET `.repeat(20);
    doc.insertPage(index, doc.addPage([0, 0, 595, 842], index === 1 ? 90 : 0, { Font: { F: font } }, text));
  }
  doc.setMetaData('info:Title', 'Özet');
  doc.setMetaData('info:Author', 'Ayşe');
  const outline = doc.addObject({ Type: 'Outlines', Count: 1 });
  const item = doc.addObject({
    Title: doc.newString('Giriş'),
    Parent: outline,
    Dest: [doc.findPage(1), 'Fit'],
  });
  outline.put('First', item);
  outline.put('Last', item);
  doc.getTrailer().get('Root').put('Outlines', outline);
  const bytes = new Uint8Array(doc.saveToBuffer('').asUint8Array());
  doc.destroy();
  return bytes;
}

async function read(bytes: Uint8Array) {
  const mupdf = await import('mupdf');
  const doc = mupdf.PDFDocument.openDocument(bytes.slice(), 'application/pdf').asPDF();
  if (doc === null) throw new Error('not a PDF');
  try {
    return {
      text: Array.from(
        { length: doc.countPages() },
        (_unused, index) => doc.loadPage(index).toStructuredText('').asText().trim().split('\n')[0] ?? '',
      ),
      sizes: Array.from({ length: doc.countPages() }, (_unused, index) => {
        const bounds = doc.loadPage(index).getBounds();
        return [Math.round(bounds[2] - bounds[0]), Math.round(bounds[3] - bounds[1])];
      }),
      title: doc.getMetaData('info:Title') ?? null,
      author: doc.getMetaData('info:Author') ?? null,
      producer: doc.getMetaData('info:Producer') ?? null,
      outline: (doc.loadOutline() ?? []).map((entry) => [entry.title, entry.page]),
    };
  } finally {
    doc.destroy();
  }
}

/** The fixture plus an XMP packet whose title and creator are the same as Info's. */
async function withXmp(): Promise<Uint8Array> {
  const mupdf = await import('mupdf');
  const doc = mupdf.PDFDocument.openDocument((await fixture()).slice(), 'application/pdf').asPDF();
  if (doc === null) throw new Error('not a PDF');
  const packet =
    '<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/">' +
    '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description ' +
    'xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>GizliXmpBaslik</dc:title>' +
    '<dc:creator><rdf:Seq><rdf:li>GizliXmpYazar</rdf:li></rdf:Seq></dc:creator>' +
    '</rdf:Description></rdf:RDF></x:xmpmeta><?xpacket end="w"?>';
  const stream = doc.addRawStream(new TextEncoder().encode(packet), { Type: 'Metadata', Subtype: 'XML' });
  doc.getTrailer().get('Root').put('Metadata', stream);
  const bytes = new Uint8Array(doc.saveToBuffer('').asUint8Array());
  doc.destroy();
  return bytes;
}

/** The decoded `/Root/Metadata` packet, or `null` when the catalog has none. */
async function xmpPacket(bytes: Uint8Array): Promise<string | null> {
  const mupdf = await import('mupdf');
  const doc = mupdf.PDFDocument.openDocument(bytes.slice(), 'application/pdf').asPDF();
  if (doc === null) throw new Error('not a PDF');
  try {
    const xmp = doc.getTrailer().get('Root').get('Metadata');
    return xmp.isNull() ? null : new TextDecoder().decode(xmp.readStream().asUint8Array());
  } finally {
    doc.destroy();
  }
}

describe('compressDocument (structure)', () => {
  it('rewrites smaller, keeping every page and its text', async () => {
    const input = await fixture();
    const out = await compressDocument(
      input,
      { mode: 'structure', stripMetadata: false, keepProducer: true },
      run,
    );
    expect(out.bytes.byteLength).toBeLessThan(input.byteLength);
    expect(out.report.notes.map((entry) => entry.key)).toContain('optimize.saved');
    // The sizes travel as numbers: the interface writes them in its own language when it shows them.
    expect(out.report.notes.find((entry) => entry.key === 'optimize.saved')?.params).toEqual({
      before: input.byteLength,
      after: out.bytes.byteLength,
      percent: Math.round((1 - out.bytes.byteLength / input.byteLength) * 100),
    });
    const result = await read(out.bytes);
    expect(result.text).toEqual(['Alpha', 'Bravo']);
    expect([result.title, result.author, result.producer]).toEqual(['Özet', 'Ayşe', PRODUCER_LINE]);
  });

  it('reports growth and no gain as what they are, never as a saving', async () => {
    const mupdf = await import('mupdf');
    const doc = new mupdf.PDFDocument();
    doc.insertPage(0, doc.addPage([0, 0, 200, 200], 0, {}, ''));
    const tiny = new Uint8Array(doc.saveToBuffer('').asUint8Array());
    doc.destroy();
    const options = { mode: 'structure', stripMetadata: false, keepProducer: true } as const;
    const keys = (outcome: Awaited<ReturnType<typeof compressDocument>>) =>
      outcome.report.notes.map((entry) => entry.key).filter((key) => key.startsWith('optimize.'));

    // An empty page has nothing to shrink, and the rewrite adds the producer line: it grows.
    const grown = await compressDocument(tiny, options, run);
    expect(grown.bytes.byteLength).toBeGreaterThan(tiny.byteLength);
    expect(keys(grown)).toEqual(['optimize.grew']);
    expect(grown.report.notes.find((entry) => entry.key === 'optimize.grew')?.params).toEqual({
      before: tiny.byteLength,
      after: grown.bytes.byteLength,
    });

    // Rewriting what is already rewritten changes nothing.
    const again = await compressDocument(grown.bytes, options, run);
    expect(again.bytes.byteLength).toBe(grown.bytes.byteLength);
    expect(keys(again)).toEqual(['optimize.noGain']);
  });

  it('drops the Info metadata but never the producer line', async () => {
    const out = await compressDocument(
      await fixture(),
      { mode: 'structure', stripMetadata: true, keepProducer: true },
      run,
    );
    const result = await read(out.bytes);
    expect([result.title, result.author, result.producer]).toEqual([null, null, PRODUCER_LINE]);
    await expect(
      compressDocument(await fixture(), { mode: 'structure', stripMetadata: true, keepProducer: false }, run),
    ).rejects.toMatchObject({ code: 'unsupported' });
  });

  it('drops the XMP packet with the Info keys, so the title and creator are gone from the file', async () => {
    const input = await withXmp();
    // The control: without the option the packet survives the rewrite.
    const kept = await compressDocument(
      input,
      { mode: 'structure', stripMetadata: false, keepProducer: true },
      run,
    );
    expect(await xmpPacket(kept.bytes)).toContain('GizliXmpBaslik');

    const out = await compressDocument(
      input,
      { mode: 'structure', stripMetadata: true, keepProducer: true },
      run,
    );
    expect(await xmpPacket(out.bytes)).toBeNull();
    const text = new TextDecoder('latin1').decode(out.bytes);
    expect(text).not.toContain('GizliXmpBaslik');
    expect(text).not.toContain('GizliXmpYazar');
    expect(text).not.toContain('/Metadata');
    const result = await read(out.bytes);
    expect([result.title, result.author, result.producer]).toEqual([null, null, PRODUCER_LINE]);
    expect(out.report.notes.map((entry) => entry.key)).toContain('op.note.compress.infoDropped');
  });
});

describe('compressDocument (structure): annotations', () => {
  /** Three pages; the same stamp, made of one appearance stream, on the first two (once direct on the second). */
  async function stamped(): Promise<Uint8Array> {
    const mupdf = await import('mupdf');
    const doc = new mupdf.PDFDocument();
    const appearance = doc.addStream('0 0 10 10 re f', {
      Type: 'XObject',
      Subtype: 'Form',
      BBox: [0, 0, 10, 10],
    });
    const stamp = () => ({
      Type: 'Annot',
      Subtype: 'Stamp',
      Rect: [10, 10, 40, 40],
      F: 4,
      AP: { N: appearance },
    });
    for (let index = 0; index < 3; index += 1) {
      doc.insertPage(index, doc.addPage([0, 0, 200, 200], 0, {}, 'q Q'));
    }
    doc.findPage(0).put('Annots', [doc.addObject(stamp() as never)]);
    doc.findPage(1).put('Annots', [doc.addObject(stamp() as never), stamp() as never]);
    const bytes = new Uint8Array(doc.saveToBuffer('').asUint8Array());
    doc.destroy();
    return bytes;
  }

  /** Each page's annotations: the object number of an indirect one (`null` for a direct one) and its subtype. */
  async function annotationsOf(bytes: Uint8Array) {
    const mupdf = await import('mupdf');
    const doc = mupdf.PDFDocument.openDocument(bytes.slice(), 'application/pdf').asPDF();
    if (doc === null) throw new Error('not a PDF');
    try {
      return Array.from({ length: doc.countPages() }, (_unused, index) => {
        const annots = doc.findPage(index).get('Annots');
        if (annots.isNull()) return [];
        return Array.from({ length: annots.length }, (_item, at) => {
          const entry = annots.get(at);
          return {
            number: entry.isIndirect() ? entry.asIndirect() : null,
            subtype: entry.get('Subtype').asName(),
            appearance: entry.get('AP').get('N').isStream(),
          };
        });
      });
    } finally {
      doc.destroy();
    }
  }

  it('leaves each annotation on one page, though the saved dictionaries of two stamps are alike', async () => {
    const out = await compressDocument(
      await stamped(),
      { mode: 'structure', stripMetadata: false, keepProducer: true },
      run,
    );
    const pages = await annotationsOf(out.bytes);
    expect(pages.map((annotations) => annotations.map((annotation) => annotation.subtype))).toEqual([
      ['Stamp'],
      ['Stamp', 'Stamp'],
      [],
    ]);
    expect(pages.flat().every((annotation) => annotation.appearance)).toBe(true);
    const numbers = pages
      .flat()
      .flatMap((annotation) => (annotation.number === null ? [] : [annotation.number]));
    expect(new Set(numbers).size).toBe(numbers.length);
    expect(numbers).toHaveLength(2);
  });
});

describe('assembleRaster', () => {
  it('replaces a page by its picture in place and leaves the rest of the file alone', async () => {
    const mupdf = await import('mupdf');
    const pixmap = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, 84, 60], false);
    pixmap.clear(200);
    const out = await assembleRaster(
      await fixture(),
      new Map([[1, { jpeg: new Uint8Array(pixmap.asJPEG(80)), width: 842, height: 595 }]]),
      run,
    );
    expect(out.pageCount).toBe(2);
    const result = await read(out.bytes);
    // The turned page is now an upright picture of itself: no text, the displayed size.
    expect(result.text).toEqual(['Alpha', '']);
    expect(result.sizes).toEqual([
      [595, 842],
      [842, 595],
    ]);
    expect(result.outline).toEqual([['Giriş', 1]]);
    expect(result.title).toBe('Özet');
    expect(out.fieldsRemoved).toBe(0);
  });

  it('takes the fields a page showed out of the form with their values, and keeps the ones another page shows', async () => {
    const mupdf = await import('mupdf');
    const doc = mupdf.PDFDocument.openDocument((await fixture()).slice(), 'application/pdf').asPDF();
    if (doc === null) throw new Error('not a PDF');
    const pages = [doc.findPage(0), doc.findPage(1)];
    const widget = (page: number, extra: object) =>
      doc.addObject({
        Type: 'Annot',
        Subtype: 'Widget',
        Rect: [10, 10, 100, 30],
        P: pages[page],
        ...extra,
      });
    const text = (name: string, value: string) => ({
      FT: 'Tx',
      T: doc.newString(name),
      V: doc.newString(value),
    });
    const gone = widget(0, text('ad', 'GONEVALUE'));
    const kept = widget(1, text('soyad', 'KEPTVALUE'));
    const both = doc.addObject({ ...text('ortak', 'SHAREDVALUE') });
    const kids = [widget(0, { Parent: both }), widget(1, { Parent: both })];
    both.put('Kids', kids);
    pages[0]?.put('Annots', [gone, kids[0]]);
    pages[1]?.put('Annots', [kept, kids[1]]);
    const packet = doc.addStream('<xfa>GONEVALUE</xfa>', {});
    doc
      .getTrailer()
      .get('Root')
      .put('AcroForm', doc.addObject({ Fields: [gone, kept, both], XFA: packet }));
    const pixmap = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, 8, 8], false);
    pixmap.clear(200);
    const out = await assembleRaster(
      new Uint8Array(doc.saveToBuffer('').asUint8Array()),
      new Map([[0, { jpeg: new Uint8Array(pixmap.asJPEG(80)), width: 595, height: 842 }]]),
      run,
    );
    doc.destroy();
    expect(out.fieldsRemoved).toBe(1);
    const after = mupdf.PDFDocument.openDocument(out.bytes.slice(), 'application/pdf').asPDF();
    if (after === null) throw new Error('not a PDF');
    const plain = new TextDecoder('latin1').decode(after.saveToBuffer('decompress').asUint8Array());
    after.destroy();
    expect(plain).not.toContain('GONEVALUE');
    expect(plain).toContain('KEPTVALUE');
    expect(plain).toContain('SHAREDVALUE');
  });
});
