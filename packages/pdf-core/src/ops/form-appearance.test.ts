/**
 * What a reader sees of a value typed into a form, with the real pdf.js save and both engines
 * reading the result. The wrong answers that matter: a Turkish value a reader has to draw by
 * itself, a drawing with other letters than the value, and a signed form written anew.
 */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { ColorSpace, Device, type Font, Matrix, PDFDocument, type PDFPage } from 'mupdf';
import { OPS } from 'pdfjs-dist';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openWithPdfjs } from '../engines/pdfjs-handle';
import { drawSavedValues } from './form-appearance';
import { createFormFields, type FieldCreation, fillFormFields } from './forms';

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

/** The bytes pdf.js saves after the user gave the fields `values` on the page. */
async function saveValues(
  source: Uint8Array,
  values: Readonly<Record<string, string | readonly string[]>>,
): Promise<Uint8Array> {
  const handle = await openWithPdfjs(source);
  try {
    const page = await handle.raw.getPage(1);
    const widgets = (await page.getAnnotations()) as readonly { id: string; fieldName?: string }[];
    for (const [name, value] of Object.entries(values)) {
      const widget = widgets.find((entry) => entry.fieldName === name);
      handle.raw.annotationStorage.setValue(widget?.id ?? '', { value });
    }
    return await handle.saveDocument();
  } finally {
    await handle.destroy();
  }
}

/** The bytes pdf.js saves after `value` is typed into `ad`. */
const saveTyped = (source: Uint8Array, value: string) => saveValues(source, { ad: value });

const run = { signal: new AbortController().signal };

/** A page with the fields of "Add form field". */
async function created(...fields: readonly Omit<FieldCreation, 'pageIndex'>[]): Promise<Uint8Array> {
  const doc = new PDFDocument();
  doc.insertPage(0, doc.addPage([0, 0, 420, 400], 0, {}, ''));
  const blank = new Uint8Array(doc.saveToBuffer('').asUint8Array());
  doc.destroy();
  const all = fields.map((field) => ({ ...field, pageIndex: 0 }));
  return (await createFormFields(blank, all, run)).bytes;
}

const LETTERS = new Set(' ABCÇDEFGĞHIİJKLMNOÖPQRSŞTUÜVWXYZabcçdefgğhıijklmnoöpqrsştuüvwxyz0123456789');

/**
 * What the page paints for each field: a hash of the pixels, and the letters whose shapes are drawn inside
 * its box. A shape is looked up in the font itself, so a wrong or missing one is `?` whatever the
 * file says it stands for.
 */
function painted(bytes: Uint8Array): Record<string, { readonly text: string; readonly pixels: string }> {
  const doc = PDFDocument.openDocument(bytes.slice(), 'application/pdf').asPDF();
  if (doc === null) throw new Error('not a PDF');
  const shapes = new Map<string, Map<number, string>>();
  const letterOf = (font: Font, glyph: number): string => {
    const known = shapes.get(font.getName()) ?? new Map<number, string>();
    if (known.size === 0) {
      for (const letter of LETTERS) known.set(font.encodeCharacter(letter.codePointAt(0) ?? 0), letter);
      shapes.set(font.getName(), known);
    }
    return glyph === 0 ? '?' : (known.get(glyph) ?? '?');
  };
  const fields: Record<string, { text: string; pixels: string }> = {};
  for (const widget of (doc.loadPage(0) as PDFPage).getWidgets()) {
    const [left, top, right, bottom] = widget.getBounds();
    const lines = new Map<number, string>();
    const device = new Device({
      fillText: (text, ctm) =>
        text.walk({
          showGlyph: (font, trm, glyph) => {
            const [, , , , x, y] = Matrix.concat(trm, ctm);
            if (x < left || x > right || y < top || y > bottom) return;
            const line = Math.round(y);
            lines.set(line, (lines.get(line) ?? '') + letterOf(font, glyph));
          },
        }),
    });
    widget.run(device, Matrix.identity);
    device.close();
    const pixmap = widget.toPixmap(Matrix.scale(2, 2), ColorSpace.DeviceGray, false);
    fields[widget.getName()] = {
      text: [...lines]
        .sort(([a], [b]) => a - b)
        .map(([, line]) => line)
        .join('|'),
      pixels: createHash('sha256').update(pixmap.getPixels()).digest('hex'),
    };
  }
  doc.destroy();
  return fields;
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

/** Buttons that leave their drawing to the reader, over the fields of `form`. */
function withButtons(needAppearances: boolean): Uint8Array {
  const doc = PDFDocument.openDocument(form({ needAppearances }), 'application/pdf').asPDF();
  if (doc === null) throw new Error('not a PDF');
  const page = doc.findPage(0);
  const fields = doc.getTrailer().get('Root', 'AcroForm', 'Fields');
  const annots = page.get('Annots');
  const button = (left: number, extra: object) => {
    const entry = doc.addObject({
      Type: 'Annot',
      Subtype: 'Widget',
      F: 4,
      P: page,
      Rect: [left, 120, left + 60, 150],
      ...extra,
    });
    annots.push(entry);
    return entry;
  };
  const single = (name: string, left: number, extra: object) =>
    fields.push(button(left, { FT: 'Btn', T: doc.newString(name), ...extra }));
  single('isaretli', 0, { V: 'Evet', AS: 'Evet' });
  // Ticked by its state alone, and by its value alone.
  single('durum', 60, { AS: 'Evet' });
  single('deger', 120, { V: 'Evet' });
  single('bos', 180, { V: 'Off', AS: 'Off' });
  single('gonder', 240, { Ff: 1 << 16, MK: { CA: doc.newString('Işığı gönder'), BG: [0.8] } });
  single('ciplak', 300, { Ff: 1 << 16 });
  const group = doc.addObject({ FT: 'Btn', Ff: 1 << 15, T: doc.newString('secim'), V: 'iki' });
  group.put('Kids', [
    button(0, { Parent: group, Rect: [340, 120, 360, 140] }),
    button(0, { Parent: group, AS: 'iki', Rect: [370, 120, 390, 140] }),
  ]);
  fields.push(group);
  const bytes = new Uint8Array(doc.saveToBuffer('').asUint8Array());
  doc.destroy();
  return bytes;
}

/** `/AS` and the states with a drawing of every button of the page. */
function buttonsOf(bytes: Uint8Array): Record<string, unknown>[] {
  const doc = PDFDocument.openDocument(bytes.slice(), 'application/pdf').asPDF();
  if (doc === null) throw new Error('not a PDF');
  const annots = doc.findPage(0).get('Annots');
  const buttons: Record<string, unknown>[] = [];
  for (let at = 2; at < annots.length; at += 1) {
    const look = annots.get(at).get('AP');
    const states: string[] = [];
    const normal = look.isNull() ? look : look.get('N');
    if (normal.isStream()) states.push('drawn');
    else if (!normal.isNull()) {
      normal.forEach((_value, key) => {
        states.push(String(key));
      });
    }
    buttons.push({ state: String(annots.get(at).get('AS')), states });
  }
  doc.destroy();
  return buttons;
}

describe('a value given to a field on the page', () => {
  const list = { name: 'liste', kind: 'optionlist', rect: [20, 100, 160, 90] } as const;
  const options = ['Small', 'Medium', 'Iğdır', 'Şişli', 'Gölköy', 'Üçköprü'];

  it.each(['Small Medium', 'Iğdır Şişli İÖÜÇ öüç'])(
    'is painted with its own letters in every kind of text and choice field: %s',
    async (value) => {
      const source = await created(
        { name: 'metin', kind: 'text', rect: [20, 340, 300, 24] },
        { name: 'satirlar', kind: 'text', multiline: true, rect: [20, 270, 300, 60] },
        { name: 'kutular', kind: 'text', comb: 24, rect: [20, 235, 380, 24] },
        { name: 'acilir', kind: 'dropdown', options: ['a', value], rect: [20, 200, 300, 24] },
        { ...list, options: ['Large', value] },
      );
      const typed = await saveValues(source, {
        metin: value,
        satirlar: `${value}\nğ`,
        kutular: value,
        acilir: value,
        liste: value,
      });
      const { bytes } = await drawSavedValues(typed, source);
      const shown = Object.entries(painted(bytes)).map(([name, { text }]) => [name, text]);
      expect(Object.fromEntries(shown)).toEqual({
        metin: value,
        satirlar: `${value}|ğ`,
        kutular: value,
        acilir: value,
        liste: `Large|${value}`,
      });
    },
  );

  it('makes a list box look as it does after the same choice in the form panel', async () => {
    const source = await created({ ...list, options: options.slice(0, 4) });
    const { bytes } = await drawSavedValues(await saveValues(source, { liste: 'Iğdır' }), source);
    const panel = await fillFormFields(source, [{ name: 'liste', value: 'Iğdır' }], run);
    expect(painted(bytes)).toEqual(painted(panel.bytes));
    expect(painted(bytes).liste?.text).toBe('Small|Medium|Iğdır|Şişli');
  });

  it('shows the chosen option of a list longer than its box', async () => {
    const source = await created({ ...list, rect: [20, 100, 160, 50], options });
    for (const [choice, text] of [
      ['Small', 'Small|Medium|Iğdır'],
      ['Şişli', 'Medium|Iğdır|Şişli'],
      ['Üçköprü', 'Şişli|Gölköy|Üçköprü'],
    ] as const) {
      const { bytes } = await drawSavedValues(await saveValues(source, { liste: choice }), source);
      expect(painted(bytes).liste?.text, choice).toBe(text);
    }
  });

  it('starts a list at the first of several chosen options that do not fit together', async () => {
    const source = await created({ ...list, rect: [20, 100, 160, 50], options });
    const typed = await saveValues(source, { liste: ['Medium', 'Üçköprü'] });
    const { bytes } = await drawSavedValues(typed, source);
    expect(painted(bytes).liste?.text).toBe('Medium|Iğdır|Şişli');
  });

  it('draws a list box of another program with its Turkish options', async () => {
    const doc = PDFDocument.openDocument(form(), 'application/pdf').asPDF() as PDFDocument;
    const box = doc.addObject({
      Type: 'Annot',
      Subtype: 'Widget',
      FT: 'Ch',
      F: 4,
      P: doc.findPage(0),
      T: doc.newString('liste'),
      DA: doc.newString('/Helv 12 Tf 0 g'),
      Opt: options.slice(0, 4).map((option) => doc.newString(option)),
      Rect: [20, 110, 180, 190],
    });
    doc.findPage(0).get('Annots').push(box);
    doc.getTrailer().get('Root', 'AcroForm', 'Fields').push(box);
    const source = new Uint8Array(doc.saveToBuffer('').asUint8Array());
    doc.destroy();
    const { bytes } = await drawSavedValues(await saveValues(source, { liste: 'Small' }), source);
    expect(painted(bytes).liste?.text).toBe('Small|Medium|Iğdır|Şişli');
  });

  it('leaves a list box that is written inside the list of fields as its file draws it', async () => {
    const doc = PDFDocument.openDocument(form(), 'application/pdf').asPDF() as PDFDocument;
    const look = doc.addStream('', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 9, 9] });
    doc
      .getTrailer()
      .get('Root', 'AcroForm', 'Fields')
      .push({ Subtype: 'Widget', FT: 'Ch', T: doc.newString('liste'), Rect: [0, 0, 9, 9], AP: { N: look } });
    const source = new Uint8Array(doc.saveToBuffer('').asUint8Array());
    doc.destroy();
    const typed = await saveTyped(source, 'Ada');
    expect((await drawSavedValues(typed, source)).bytes).toBe(typed);
  });

  it('leaves a list box nobody touched as its file draws it', async () => {
    const source = await created(
      { ...list, options: options.slice(0, 3), defaultValue: 'Small' },
      { name: 'metin', kind: 'text', rect: [20, 340, 300, 24] },
    );
    const typed = await saveValues(source, { metin: 'Ada' });
    expect((await drawSavedValues(typed, source)).bytes).toBe(typed);
  });
});

describe('buttons without a drawing', () => {
  it('are drawn with their state when the form leaves the drawing to the reader', async () => {
    const source = withButtons(true);
    const { bytes } = await drawSavedValues(await saveTyped(source, 'Ada'), source);
    const on = { state: '/Evet', states: ['Evet', 'Off'] };
    const push = { state: 'null', states: ['drawn'] };
    expect(buttonsOf(bytes)).toEqual([
      on,
      on,
      on,
      { state: '/Off', states: ['Yes', 'Off'] },
      push,
      push,
      // Each choice of a group has a state of its own, so choosing one never lights another.
      { state: '/Off', states: ['0', 'Off'] },
      { state: '/iki', states: ['iki', 'Off'] },
    ]);
    const { mupdf, pdfjs, flagged } = await seen(bytes);
    expect(flagged).toBe(false);
    expect(mupdf.join(' ')).toContain('Işığı gönder');
    expect(pdfjs).toContain('Işığı gönder');
  });

  it('keep the drawing they have, whatever states it leaves out', async () => {
    const doc = PDFDocument.openDocument(withButtons(true), 'application/pdf').asPDF() as PDFDocument;
    const look = doc.addStream('0 0 9 9 re f', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 9, 9] });
    doc
      .findPage(0)
      .get('Annots', 2)
      .put('AP', { N: { Evet: look } });
    // A caption with a size of its own.
    doc.findPage(0).get('Annots', 6).put('DA', doc.newString('/Helv 7 Tf 0 g'));
    const source = new Uint8Array(doc.saveToBuffer('').asUint8Array());
    doc.destroy();
    const { bytes } = await drawSavedValues(await saveTyped(source, 'Ada'), source);
    expect((await seen(bytes)).pdfjs).toContain('Işığı gönder');
    expect(buttonsOf(bytes)[0]).toEqual({ state: '/Evet', states: ['Evet'] });
  });

  it('stay as they are in a form that never promised a drawing', async () => {
    const source = withButtons(false);
    const typed = await saveTyped(source, TURKISH);
    const { bytes } = await drawSavedValues(typed, source);
    expect(buttonsOf(bytes).every((entry) => (entry.states as string[]).length === 0)).toBe(true);
  });
});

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

  it('draws the choice of a list that has no drawing', async () => {
    const doc = PDFDocument.openDocument(form({ needAppearances: true }), 'application/pdf').asPDF();
    if (doc === null) throw new Error('not a PDF');
    const page = doc.findPage(0);
    for (const [name, value, flags, left] of [
      ['il', 'Muğla', 1 << 17, 20],
      ['ilce', 'Beşiktaş', 0, 220],
    ] as const) {
      const list = doc.addObject({
        Type: 'Annot',
        Subtype: 'Widget',
        FT: 'Ch',
        F: 4,
        Ff: flags,
        P: page,
        T: doc.newString(name),
        Opt: [doc.newString(value)],
        V: doc.newString(value),
        Rect: [left, 120, left + 160, 150],
      });
      page.get('Annots').push(list);
      doc.getTrailer().get('Root', 'AcroForm', 'Fields').push(list);
    }
    const source = new Uint8Array(doc.saveToBuffer('').asUint8Array());
    doc.destroy();
    const { bytes } = await drawSavedValues(await saveTyped(source, 'Ada'), source);
    const { mupdf, pdfjs } = await seen(bytes);
    for (const value of ['Muğla', 'Beşiktaş']) {
      expect(mupdf).toContain(value);
      expect(pdfjs).toContain(value);
    }
  });

  it('draws a password as dots', async () => {
    const source = form({ password: true, needAppearances: true });
    const typed = await saveTyped(source, 'Şifre');
    const { mupdf } = await seen((await drawSavedValues(typed, source)).bytes);
    expect(mupdf).toEqual(['Yeni', '•••••'].sort());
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
