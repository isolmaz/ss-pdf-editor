/**
 * What a reader sees of a value typed into a form, with the real pdf.js save and both engines
 * reading the result. The wrong answers that matter: a Turkish value a reader has to draw by
 * itself, a drawing with other letters than the value, and a signed form written anew.
 */

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { PDFDocument } from 'mupdf';
import { OPS } from 'pdfjs-dist';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openWithPdfjs } from '../engines/pdfjs-handle';
import { drawSavedValues } from './form-appearance';

const TURKISH = 'Şule Çağlayan ığdır İ';

beforeEach(() => {
  const file = createRequire(import.meta.url).resolve(
    '@expo-google-fonts/noto-sans/400Regular/NotoSans_400Regular.ttf',
    { paths: [process.cwd()] },
  );
  const font = new Uint8Array(readFileSync(file));
  vi.stubGlobal('fetch', async () => new Response(font));
});
afterEach(() => {
  vi.unstubAllGlobals();
});

interface FormPlan {
  readonly needAppearances?: boolean;
  /** `/AcroForm` written inside the catalog instead of as an object of its own. */
  readonly direct?: boolean;
  /** `ad` is a password field. */
  readonly password?: boolean;
}

/** Two Helvetica text fields: `ad` is empty, `not` holds `Yeni` and draws `Eski`. */
function form({ needAppearances = false, direct = false, password = false }: FormPlan = {}): Uint8Array {
  const doc = new PDFDocument();
  doc.insertPage(0, doc.addPage([0, 0, 400, 200], 0, {}, ''));
  const page = doc.findPage(0);
  const font = doc.addObject({
    Type: 'Font',
    Subtype: 'Type1',
    BaseFont: 'Helvetica',
    Encoding: 'WinAnsiEncoding',
  });
  const field = (name: string, bottom: number) =>
    doc.addObject({
      Type: 'Annot',
      Subtype: 'Widget',
      FT: 'Tx',
      F: 4,
      P: page,
      T: doc.newString(name),
      DA: doc.newString('/Helv 12 Tf 0 g'),
      Rect: [20, bottom, 380, bottom + 24],
    });
  const typed = field('ad', 20);
  if (password) typed.put('Ff', 1 << 13);
  const other = field('not', 80);
  other.put('V', doc.newString('Yeni'));
  other.put('AP', {
    N: doc.addStream('BT /Helv 12 Tf 2 8 Td (Eski) Tj ET', {
      Type: 'XObject',
      Subtype: 'Form',
      BBox: [0, 0, 360, 24],
      Resources: { Font: { Helv: font } },
    }),
  });
  page.put('Annots', [typed, other]);
  const acroForm = doc.newDictionary();
  acroForm.put('Fields', [typed, other]);
  acroForm.put('DR', { Font: { Helv: font } });
  acroForm.put('DA', doc.newString('/Helv 12 Tf 0 g'));
  if (needAppearances) acroForm.put('NeedAppearances', true);
  doc
    .getTrailer()
    .get('Root')
    .put('AcroForm', direct ? acroForm : doc.addObject(acroForm));
  const bytes = new Uint8Array(doc.saveToBuffer('').asUint8Array());
  doc.destroy();
  return bytes;
}

/** The bytes pdf.js saves after `value` is typed into `ad`. */
async function saveTyped(source: Uint8Array, value: string): Promise<Uint8Array> {
  const handle = await openWithPdfjs(source);
  try {
    const page = await handle.raw.getPage(1);
    const widgets = (await page.getAnnotations()) as readonly { id: string; fieldName?: string }[];
    const widget = widgets.find((entry) => entry.fieldName === 'ad');
    handle.raw.annotationStorage.setValue(widget?.id ?? '', { value });
    return await handle.saveDocument();
  } finally {
    await handle.destroy();
  }
}

/** The letters each engine paints for the page and its fields, and whether readers must draw themselves. */
async function seen(bytes: Uint8Array) {
  const doc = PDFDocument.openDocument(bytes.slice(), 'application/pdf').asPDF();
  if (doc === null) throw new Error('not a PDF');
  const mupdf = doc.loadPage(0).toDisplayList(true).toStructuredText('').asText().split('\n').filter(Boolean);
  const flagged = !doc.getTrailer().get('Root', 'AcroForm', 'NeedAppearances').isNull();
  doc.destroy();

  const handle = await openWithPdfjs(bytes);
  try {
    const page = await handle.raw.getPage(1);
    const list = await page.getOperatorList();
    const pdfjs = list.fnArray.flatMap((operator, index) =>
      operator === OPS.showText
        ? [
            (list.argsArray[index][0] as readonly ({ unicode?: string } | number)[])
              .map((glyph) => (typeof glyph === 'number' ? '' : (glyph.unicode ?? '')))
              .join(''),
          ]
        : [],
    );
    return { mupdf: mupdf.sort(), pdfjs: pdfjs.sort(), flagged };
  } finally {
    await handle.destroy();
  }
}

describe('drawSavedValues', () => {
  it('draws a Turkish value with its own letters and leaves the other fields as they are', async () => {
    const source = form();
    const typed = await saveTyped(source, TURKISH);
    expect((await seen(typed)).flagged).toBe(true);
    expect(await seen((await drawSavedValues(typed, source)).bytes)).toEqual({
      mupdf: ['Eski', TURKISH].sort(),
      pdfjs: ['Eski', TURKISH].sort(),
      flagged: false,
    });
  });

  it('draws it in a form that does not say a drawing is missing', async () => {
    const source = form({ direct: true });
    const typed = await saveTyped(source, TURKISH);
    expect((await seen(typed)).flagged).toBe(false);
    expect((await seen((await drawSavedValues(typed, source)).bytes)).pdfjs).toContain(TURKISH);
  });

  it('never draws a password', async () => {
    const source = form({ password: true });
    const typed = await saveTyped(source, TURKISH);
    expect((await seen((await drawSavedValues(typed, source)).bytes)).mupdf).not.toContain(TURKISH);
  });

  it('hands back the same bytes when the engine drew every value', async () => {
    const source = form();
    const typed = await saveTyped(source, 'Ada');
    const result = await drawSavedValues(typed, source);
    expect(result.bytes).toBe(typed);
    expect(result.notes).toEqual([]);
  });

  it('draws every value of a form that says its drawings are out of date', async () => {
    const source = form({ needAppearances: true });
    const drawn = await seen((await drawSavedValues(await saveTyped(source, TURKISH), source)).bytes);
    expect(drawn).toEqual({
      mupdf: ['Yeni', TURKISH].sort(),
      pdfjs: ['Yeni', TURKISH].sort(),
      flagged: false,
    });
  });

  it('appends to the file, so what a signature covers keeps its bytes', async () => {
    const source = form();
    const typed = await saveTyped(source, TURKISH);
    const { bytes: drawn } = await drawSavedValues(typed, source);
    expect(drawn.length).toBeGreaterThan(typed.length);
    expect(drawn.subarray(0, typed.length)).toEqual(typed);
  });

  it('names the characters that show as boxes because the face lacks them', async () => {
    const source = form();
    const { notes } = await drawSavedValues(await saveTyped(source, 'Işık 中 中 ع'), source);
    expect(notes).toEqual([{ kind: 'warning', key: 'form.note.glyphsMissing', params: { chars: '中 ع' } }]);
  });

  it('saves the value undrawn, and says so, when the font cannot be loaded', async () => {
    vi.resetModules();
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('offline');
    });
    // A module of its own: the one above may already hold the font.
    const fresh = await import('./form-appearance');
    const source = form();
    const typed = await saveTyped(source, TURKISH);
    const result = await fresh.drawSavedValues(typed, source);
    expect(result.bytes).toBe(typed);
    expect(result.notes).toEqual([{ kind: 'warning', key: 'form.note.appearance' }]);
  });

  it('refuses when the file the values were typed into cannot be read', async () => {
    const typed = await saveTyped(form(), TURKISH);
    await expect(drawSavedValues(typed, new Uint8Array([1, 2, 3]))).rejects.toMatchObject({
      code: 'corrupt-document',
    });
  });

  it('refuses a saved file it cannot read', async () => {
    await expect(drawSavedValues(new Uint8Array([1, 2, 3]), form())).rejects.toMatchObject({
      name: 'ToolError',
    });
  });
});
