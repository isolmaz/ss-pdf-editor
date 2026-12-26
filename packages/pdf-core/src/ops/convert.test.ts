/**
 * Conversion to PDF end to end: the output is real, selectable vector text on the chosen
 * page size (read back with MuPDF), Turkish letters survive, a document's headings become
 * the outline, and a file the converter does not read is refused by name.
 */

import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { loadMupdf } from '../engines/mupdf';
import { type ConvertRequest, convertToPdf, MAX_CONVERT_PAGES } from './convert';
import { docx, pptx, xlsx } from './ooxml-fixtures';

const run = { signal: new AbortController().signal };
const encode = (text: string): Uint8Array => new TextEncoder().encode(text);
const base = { pageSize: 'a4', orientation: 'portrait', marginMm: 15 } as const;

async function read(bytes: Uint8Array) {
  const mupdf = await loadMupdf();
  const doc = mupdf.PDFDocument.openDocument(bytes.slice(), 'application/pdf');
  try {
    const pages = Array.from({ length: doc.countPages() }, (_value, index) => {
      const page = doc.loadPage(index);
      const [x0, y0, x1, y1] = page.getBounds();
      return {
        size: [x1 - x0, y1 - y0],
        text: page.toStructuredText('preserve-whitespace').asText(),
      };
    });
    return { pages, title: doc.getMetaData('info:Title'), outline: doc.loadOutline() };
  } finally {
    doc.destroy();
  }
}

describe('convertToPdf', () => {
  it('converts a text file to selectable text on the chosen page, titled by the file name', async () => {
    const out = await convertToPdf(
      { ...base, name: 'notlar.txt', bytes: encode('Çalışma notları\nİkinci satır ığ') },
      run,
    );
    const pdf = await read(out.bytes);
    expect(out.format).toBe('txt');
    expect(out.report.pageCount).toBe(pdf.pages.length);
    expect(pdf.pages).toHaveLength(1);
    expect(pdf.pages[0]?.size).toEqual([595, 842]);
    expect(pdf.pages[0]?.text).toContain('Çalışma notları');
    expect(pdf.pages[0]?.text).toContain('İkinci satır ığ');
    expect(pdf.title).toBe('notlar');
  });

  it('converts a UTF-16 text file, as Notepad saves it, with its Turkish letters and a note about the encoding', async () => {
    const text = 'Çalışma notları\nİkinci satır ığ';
    const units = [0xfeff, ...Array.from(text, (character) => character.charCodeAt(0))];
    const bytes = new Uint8Array(units.length * 2);
    units.forEach((unit, index) => {
      bytes[index * 2] = unit & 0xff;
      bytes[index * 2 + 1] = unit >> 8;
    });
    const out = await convertToPdf({ ...base, name: 'notlar.txt', bytes }, run);
    const pdf = await read(out.bytes);
    expect(pdf.pages[0]?.text).toContain('Çalışma notları');
    expect(pdf.pages[0]?.text).toContain('İkinci satır ığ');
    expect(out.report.notes).toContainEqual({
      kind: 'changed',
      key: 'op.note.convert.encoding',
      params: { encoding: 'UTF-16 LE' },
    });
  });

  it('converts a semicolon CSV to a table whose cells all extract, and honours landscape', async () => {
    const out = await convertToPdf(
      {
        ...base,
        orientation: 'landscape',
        pageSize: 'letter',
        name: 'tablo.csv',
        bytes: encode('Şehir;Nüfus\nIğdır;42\nÇorum;7'),
      },
      run,
    );
    const pdf = await read(out.bytes);
    expect(pdf.pages[0]?.size).toEqual([792, 612]);
    for (const cell of ['Şehir', 'Nüfus', 'Iğdır', '42', 'Çorum']) expect(pdf.pages[0]?.text).toContain(cell);
    // The semicolon was the delimiter: the cells are not one run "Şehir;Nüfus".
    expect(pdf.pages[0]?.text).not.toContain('Şehir;Nüfus');
  });

  it('titles an HTML file with no <title> by its file name, and one whose title never closes', async () => {
    for (const html of [
      '<html><body><p>x</p></body></html>',
      '<html><head><title>never closes</head><body>x</body></html>',
    ]) {
      const out = await convertToPdf({ ...base, name: 'adsiz.html', bytes: encode(html) }, run);
      const pdf = await read(out.bytes);
      expect(pdf.title).toBe('adsiz');
    }
  });

  it('refuses a deck with more slides than the page cap before laying any of them out', async () => {
    const ids = Array.from(
      { length: MAX_CONVERT_PAGES + 1 },
      (_value, index) => `<p:sldId id="${256 + index}" r:id="rId${index + 1}"/>`,
    ).join('');
    const relationships = Array.from(
      { length: MAX_CONVERT_PAGES + 1 },
      (_value, index) =>
        `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>`,
    ).join('');
    const zip = new JSZip();
    zip.file(
      'ppt/presentation.xml',
      `<?xml version="1.0" encoding="UTF-8"?><p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst>${ids}</p:sldIdLst><p:sldSz cx="9144000" cy="6858000"/></p:presentation>`,
    );
    zip.file(
      'ppt/_rels/presentation.xml.rels',
      `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relationships}</Relationships>`,
    );
    zip.file(
      'ppt/slides/slide1.xml',
      '<?xml version="1.0" encoding="UTF-8"?><p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree/></p:cSld></p:sld>',
    );
    const bytes = await zip.generateAsync({ type: 'uint8array' });
    await expect(convertToPdf({ ...base, name: 'büyük.pptx', bytes }, run)).rejects.toMatchObject({
      code: 'page-limit',
    });
  });

  it('titles an HTML file from its own <title> and notes the remote reference it will not fetch', async () => {
    const html =
      '<html><head><title>Rapor &amp; ekleri</title></head><body><h1>Bir başlık</h1>' +
      '<img src="https://example.com/track.png"></body></html>';
    const out = await convertToPdf({ ...base, name: 'rapor.html', bytes: encode(html) }, run);
    const pdf = await read(out.bytes);
    expect(pdf.title).toBe('Rapor & ekleri');
    expect(pdf.pages[0]?.text).toContain('Bir başlık');
    expect(out.report.notes).toContainEqual({ kind: 'lost', key: 'op.note.convert.remoteSkipped' });
  });

  it('scans a hostile run of <title with no closing bracket linearly', async () => {
    // The old `/<title[^>]*>/` rescanned to the end of the head from every occurrence; this
    // input is a megabyte of them and must return, not hang.
    // No '>' anywhere after the first '<title': the old regex rescanned from every
    // occurrence to the end of the head and never found a close.
    const bytes = encode(`<html><head>${'<title'.repeat(80_000)}`);
    const out = await convertToPdf({ ...base, name: 'hostile.html', bytes }, run);
    expect(out.format).toBe('html');
  });

  it('converts a docx: text extracts and its heading becomes the outline', async () => {
    const out = await convertToPdf({ ...base, name: 'rapor.docx', bytes: await docx() }, run);
    const pdf = await read(out.bytes);
    expect(pdf.pages[0]?.text).toContain('Başlık Çalışması');
    expect(pdf.pages[0]?.text).toContain("İstanbul'da ığdır şehri.");
    expect(pdf.pages[0]?.text).toContain('Hücre A');
    expect(pdf.outline?.map((item) => item.title)).toEqual(['Başlık Çalışması']);
    expect(out.report.steps).toContain('convert.outline');
  });

  it('lays out a slide at the slide size and a sheet as a page of cells', async () => {
    const slides = await read(
      (await convertToPdf({ ...base, name: 's.pptx', bytes: await pptx() }, run)).bytes,
    );
    expect(slides.pages[0]?.size).toEqual([720, 540]);
    expect(slides.pages[0]?.text).toContain('Sunum Başlığı');
    const sheet = await read(
      (await convertToPdf({ ...base, name: 'v.xlsx', bytes: await xlsx() }, run)).bytes,
    );
    expect(sheet.pages[0]?.text).toContain('Iğdır');
    expect(sheet.pages[0]?.text).toContain('42');
  });

  it('refuses an unknown extension, an unknown page size and a corrupt docx', async () => {
    const request = (patch: Partial<ConvertRequest>): ConvertRequest => ({
      ...base,
      name: 'a.txt',
      bytes: encode('x'),
      ...patch,
    });
    await expect(convertToPdf(request({ name: 'a.doc' }), run)).rejects.toMatchObject({
      code: 'unsupported-format',
    });
    // Names that are members of Object.prototype are not extensions either.
    for (const name of ['x.constructor', 'x.__proto__']) {
      await expect(convertToPdf(request({ name }), run)).rejects.toMatchObject({
        code: 'unsupported-format',
        details: { path: name },
      });
    }
    await expect(convertToPdf(request({ pageSize: 'a0' as never }), run)).rejects.toMatchObject({
      code: 'range-invalid',
    });
    await expect(convertToPdf(request({ name: 'b.docx', bytes: encode('nope') }), run)).rejects.toMatchObject(
      {
        code: 'corrupt-document',
      },
    );
  });
});

/**
 * `length` letters of one alphabet, cycled with a stride so no two neighbours repeat the pattern:
 * the characters a URL, a hash or a base64 string is made of, in an order a clipped copy shows.
 */
function token(alphabet: string, length: number): string {
  return Array.from(
    { length },
    (_value, index) => alphabet[(index * 7 + (index >> 3)) % alphabet.length],
  ).join('');
}
const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

describe('a token longer than the line', () => {
  it('keeps every character of a text file token, on the default and on the narrowest page', async () => {
    const long = token(BASE64, 600);
    for (const setup of [base, { pageSize: 'a5', orientation: 'portrait', marginMm: 50 } as const]) {
      const out = await convertToPdf(
        { ...setup, name: 'log.txt', bytes: encode(`before ${long} after`) },
        run,
      );
      const text = (await read(out.bytes)).pages.map((page) => page.text).join('');
      expect(text.replace(/\s/g, '')).toBe(`before${long}after`);
    }
  });

  it('keeps every character of a long URL in a CSV cell', async () => {
    const url = `https://example.com/${token(BASE64, 300)}`;
    const out = await convertToPdf(
      { ...base, name: 'links.csv', bytes: encode(`@,$\nİstanbul,${url}\nAnkara,short`) },
      run,
    );
    const text = (await read(out.bytes)).pages.map((page) => page.text).join('');
    expect(text.replace(/\s/g, '')).toContain(url);
    expect(text).not.toContain('�');
  });

  it('keeps all three long cells of a row, each in its own column', async () => {
    const digits = token('0123456789', 300);
    const upper = token('ABCDEFGHIJKLMNOPQRSTUVWXYZ', 300);
    const lower = token('abcdefghijklmnopqrstuvwxyz', 300);
    const out = await convertToPdf(
      { ...base, name: 'wide.csv', bytes: encode(`@;$;~\n${digits};${upper};${lower}`) },
      run,
    );
    const text = (await read(out.bytes)).pages.map((page) => page.text).join('');
    // Each column's letters come back in order; the columns' lines interleave.
    expect(text.replace(/[^0-9]/g, '')).toBe(digits);
    expect(text.replace(/[^A-Z]/g, '')).toBe(upper);
    expect(text.replace(/[^a-z]/g, '')).toBe(lower);
  });
});
