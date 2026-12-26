/**
 * The pass before Ghostscript: the CMap that keeps a simple font's text mapping through the
 * rewrite, and what is removed or switched on in the document (script, annotations without the
 * Print flag, a missing `/ToUnicode`), read back from the produced bytes.
 */

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { PDFPage } from 'mupdf';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadMupdf, openPdf } from '../engines/mupdf';
import { blankForm, formPdf, handPdf, widgetBody } from './forms.fixtures';
import { prepareForPdfA, toUnicodeCMap } from './pdfa-prepare';

const run = { signal: new AbortController().signal };

// A field that holds a value under an empty appearance is drawn again before it is flattened,
// and that is drawn with the Noto Sans the app serves: the asset fetch is the only stub.
beforeEach(() => {
  const require = createRequire(import.meta.url);
  const file = require.resolve('@expo-google-fonts/noto-sans/400Regular/NotoSans_400Regular.ttf', {
    paths: [process.cwd()],
  });
  const font = new Uint8Array(readFileSync(file));
  vi.stubGlobal('fetch', async () => new Response(font));
});
afterEach(() => {
  vi.unstubAllGlobals();
});

async function fixture(options: { readonly save?: string } = {}): Promise<Uint8Array> {
  const mupdf = await import('mupdf');
  const doc = new mupdf.PDFDocument();
  const font = doc.addObject({
    Type: 'Font',
    Subtype: 'Type1',
    BaseFont: 'Helvetica',
    Encoding: 'WinAnsiEncoding',
  });
  const page = doc.addPage([0, 0, 200, 200], 0, { Font: { F: font } }, 'BT /F 12 Tf 20 100 Td (ABC) Tj ET');
  doc.insertPage(0, page);
  const link = doc.addObject({
    Type: 'Annot',
    Subtype: 'Link',
    Rect: [10, 10, 90, 30],
    F: 0,
    A: { S: 'JavaScript', JS: doc.newString('app.alert(1)') },
  });
  const sound = doc.addObject({ Type: 'Annot', Subtype: 'Sound', Rect: [100, 10, 120, 30], F: 4 });
  doc.findPage(0).put('Annots', [link, sound]);
  doc
    .getTrailer()
    .get('Root')
    .put('OpenAction', doc.addObject({ S: 'JavaScript', JS: doc.newString('app.alert(2)') }));
  const bytes = new Uint8Array(doc.saveToBuffer(options.save ?? '').asUint8Array());
  doc.destroy();
  return bytes;
}

describe('toUnicodeCMap', () => {
  it('maps one-byte codes to UTF-16BE, writes astral points as surrogates and ignores wider codes', () => {
    const cmap = toUnicodeCMap(
      new Map([
        [0x42, 0x20ac],
        [0x41, 0x41],
        [0x43, 0x1f600],
        [0x100, 0x5a],
      ]),
    );
    expect(cmap).toContain('1 begincodespacerange\n<00> <FF>\nendcodespacerange');
    expect(cmap).toContain('3 beginbfchar\n<41> <0041>\n<42> <20ac>\n<43> <d83dde00>\nendbfchar');
    expect(cmap).not.toContain('<100>');
  });

  it('splits more than 100 mappings into blocks of at most 100', () => {
    const cmap = toUnicodeCMap(
      new Map(Array.from({ length: 250 }, (_, code) => [code, 0x100 + code] as const)),
    );
    expect([...cmap.matchAll(/^(\d+) beginbfchar$/gm)].map((match) => Number(match[1]))).toEqual([
      100, 100, 50,
    ]);
  });
});

describe('prepareForPdfA', () => {
  it('removes script, drops a forbidden annotation, sets Print and adds a ToUnicode, as the bytes read back', async () => {
    const prepared = await prepareForPdfA(await fixture(), 2, run);
    expect(prepared.counters).toMatchObject({
      actionsRemoved: 2,
      printFlagged: 1,
      toUnicodeAdded: 1,
      widgetsRemoved: 0,
      encryptionRemoved: false,
    });
    expect([...prepared.counters.annotationsRemoved]).toEqual([['Sound', 1]]);

    const mupdf = await loadMupdf();
    const doc = openPdf(mupdf, prepared.bytes);
    try {
      expect(doc.getTrailer().get('Root').get('OpenAction').isNull()).toBe(true);
      const annotations = doc.findPage(0).get('Annots');
      expect(annotations.length).toBe(1);
      const link = annotations.get(0).resolve();
      expect(link.get('Subtype').asName()).toBe('Link');
      expect(link.get('A').isNull()).toBe(true);
      expect(link.get('F').asNumber() & 4).toBe(4);
      const font = doc.findPage(0).get('Resources').get('Font').get('F').resolve();
      const map = new TextDecoder().decode(font.get('ToUnicode').readStream().asUint8Array());
      expect(map).toContain('<41> <0041>');
      expect(map).toContain('<43> <0043>');
    } finally {
      doc.destroy();
    }
  });

  it('names the layer configurations that have no name, and leaves a name that is there', async () => {
    const bytes = handPdf({
      1:
        '<</Type/Catalog/Pages 2 0 R/OCProperties<</OCGs[4 0 R]/D<</Order[4 0 R]>>' +
        '/Configs[5 0 R<</Name(Print)>><</Name(Layers 1)>><<>> 7]>>>>',
      2: '<</Type/Pages/Kids[3 0 R]/Count 1>>',
      3: '<</Type/Page/Parent 2 0 R/MediaBox[0 0 100 100]>>',
      4: '<</Type/OCG/Name(Notes)>>',
      5: '<</BaseState/ON>>',
    });
    const prepared = await prepareForPdfA(bytes, 2, run);
    const mupdf = await loadMupdf();
    const doc = openPdf(mupdf, prepared.bytes);
    try {
      const properties = doc.getTrailer().get('Root').get('OCProperties');
      const configs = properties.get('Configs');
      const names = [properties.get('D'), configs.get(0), configs.get(1), configs.get(3)].map((config) =>
        config.get('Name').asString(),
      );
      expect(names[2]).toBe('Print');
      expect(names.every((name) => name !== '')).toBe(true);
      expect(new Set(names).size).toBe(4);
    } finally {
      doc.destroy();
    }
  });

  it('draws an annotation written inline in /Annots, and removes one it cannot draw from the file too', async () => {
    const bytes = handPdf({
      1: '<</Type/Catalog/Pages 2 0 R>>',
      2: '<</Type/Pages/Kids[3 0 R]/Count 1>>',
      3:
        '<</Type/Page/Parent 2 0 R/MediaBox[0 0 100 100]/Annots[' +
        '<</Type/Annot/Subtype/Text/Rect[1 1 5 5]/F 4>> <</Type/Annot/Subtype/Unheard/Rect[40 40 60 60]/F 4>>]>>',
    });
    const prepared = await prepareForPdfA(bytes, 2, run);
    expect(prepared.counters.appearancesDrawn).toBe(1);
    expect([...prepared.counters.annotationsRemoved]).toEqual([['Unheard', 1]]);

    const mupdf = await loadMupdf();
    const doc = openPdf(mupdf, prepared.bytes);
    try {
      // What the report says is what the file holds: the note, now with an appearance, and nothing else.
      const annotations = doc.findPage(0).get('Annots');
      expect(annotations.length).toBe(1);
      const note = annotations.get(0).resolve();
      expect(note.get('Subtype').asName()).toBe('Text');
      expect(note.get('AP').get('N').isStream()).toBe(true);
    } finally {
      doc.destroy();
    }
  });

  it('refuses a file that needs a password and says an owner-password file was written unprotected', async () => {
    await expect(
      prepareForPdfA(await fixture({ save: 'encrypt=aes-128,owner-password=o,user-password=u' }), 2, run),
    ).rejects.toMatchObject({ code: 'encrypted-unsupported' });

    const owner = await prepareForPdfA(
      await fixture({ save: 'encrypt=aes-128,owner-password=o,user-password=' }),
      2,
      run,
    );
    expect(owner.counters.encryptionRemoved).toBe(true);
    const mupdf = await loadMupdf();
    const doc = openPdf(mupdf, owner.bytes);
    try {
      expect(doc.getTrailer().get('Encrypt').isNull()).toBe(true);
    } finally {
      doc.destroy();
    }
  });
});

/** The objects of a hand-written file whose catalog, pages and annotations carry what PDF/A forbids. */
function messy(): Uint8Array {
  const stream = (body: string, dict = '') => `<</Length ${body.length}${dict}>>\nstream\n${body}\nendstream`;
  return handPdf({
    1: '<</Type/Catalog/Pages 2 0 R/Lang(tr-TR)/OpenAction 20 0 R/AA<</WC 21 0 R>>/Names<</JavaScript<</Names[(a) 21 0 R (b) 21 0 R]>>/EmbeddedFiles<</Names[(f.txt) 22 0 R (g.txt) 23 0 R (h.txt) 5 0 R]>>>>/AcroForm 30 0 R/Outlines 40 0 R>>',
    2: '<</Type/Pages/Kids[3 0 R 4 0 R]/Count 2>>',
    3: `<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]/AA<</O 21 0 R>>/Resources<</Font<</F 10 0 R/G <</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>>>>>/Contents 11 0 R/Annots[5 50 0 R 51 0 R 52 0 R 53 0 R 54 0 R 55 0 R 56 0 R 57 0 R 58 0 R 59 0 R 60 0 R 61 0 R 62 0 R]>>`,
    4: '<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]/Resources<</Font<</F 10 0 R>>>>/Contents 11 0 R>>',
    10: '<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>',
    11: stream('BT /F 12 Tf 20 100 Td (ABC) Tj /G 12 Tf (D) Tj ET'),
    // OpenAction: a chain whose second link, in an array, launches; a deep chain ends the search.
    20: '<</S/GoTo/Next[<</S/URI>> 99 0 R <</S/Launch>>]>>',
    21: '<</S/JavaScript/JS(1)>>',
    22: '<</Type/Filespec/F(f.txt)/UF(ü.txt)/EF<</UF 70 0 R>>>>',
    23: '<</Type/Filespec/F(g.txt)/AFRelationship/Data/EF<</F 71 0 R>>>>',
    70: stream('x'),
    71: stream('y', '/Subtype/text#2Fplain'),
    // Fields: a signed one whose kid inherits the type, a duplicate, a dangling kid and an unsigned one.
    30: '<</Fields[31 0 R 31 0 R 32 0 R 99 0 R]>>',
    31: '<</FT/Sig/T(s)/V 33 0 R/Kids[34 0 R 31 0 R]>>',
    32: '<</FT/Sig/T(u)>>',
    33: '<</Type/Sig/Filter/Adobe.PPKLite>>',
    34: '<</V 33 0 R>>',
    // Outlines: a launching item loses its action and its kids are visited; a cycle is not followed.
    40: '<</Type/Outlines/First 41 0 R>>',
    41: '<</Title(a)/A<</S/Named/N/Bogus>>/First 42 0 R/Next 43 0 R/Parent 40 0 R>>',
    42: '<</Title(b)/A<</S/Named/N/NextPage>>/Next 41 0 R>>',
    43: '<</Title(c)/A<</S/Launch>>/Next 99 0 R>>',
    50: '<</Type/Annot/Subtype/Sound/Rect[1 1 9 9]/F 4>>',
    51: '<</Type/Annot/Subtype/Widget/Rect[1 1 9 9]/F 4>>',
    52: '<</Type/Annot/Subtype/FileAttachment/Rect[1 1 9 9]/F 4/FS 23 0 R/Name/Paperclip>>',
    53: '<</Type/Annot/Subtype/FileAttachment/Rect[1 1 9 9]/F 4/FS 22 0 R/Name/Paperclip>>',
    54: '<</Type/Annot/Subtype/FileAttachment/Rect[1 1 9 9]/F 4/FS 5/Name/Paperclip>>',
    55: '<</Type/Annot/Subtype/Popup/Rect[1 1 9 9]/F 0>>',
    56: '<</Type/Annot/Subtype/Link/Rect[10 10 90 30]/F 0/A<</S/Launch>>/AA<</E 21 0 R>>>>',
    57: '<</Type/Annot/Subtype/Link/Rect[10 10 90 30]/F 2>>',
    58: '<</Type/Annot/Subtype/Square/Rect[20 20 80 80]/C[1 0 0]/F 4>>',
    59: '<</Type/Annot/Subtype/Square/Rect[20 20 20 20]/C[1 0 0]/F 4>>',
    60: '<</Type/Annot/Subtype/Square/Rect[20 20 80 80]/C[1 0 0]/F 2>>',
    61: '<</Type/Annot/Subtype/Foo/Rect[20 20 80 80]/F 4>>',
    62: `<</Type/Annot/Subtype/Stamp/Rect[20 20 80 80]/F 4/AP<</N ${'72 0 R'}>>>>`,
    72: blankForm(60, 60),
    5: '7',
  });
}

/** A signal that reports itself aborted from its `read`-th look at `aborted` on. */
function signalAbortingAt(read: number): AbortSignal {
  const signal = new AbortController().signal;
  let reads = 0;
  Object.defineProperty(signal, 'aborted', {
    get: () => {
      reads += 1;
      return reads >= read;
    },
  });
  return signal;
}

const sorted = (names: readonly string[]) => [...names].sort();

describe('prepareForPdfA on a file with everything PDF/A forbids', () => {
  it('part 1 removes actions, attachments, widgets and annotations it cannot draw, and says what it did', async () => {
    const prepared = await prepareForPdfA(messy(), 1, run);
    expect({
      ...prepared.counters,
      annotationsRemoved: [...prepared.counters.annotationsRemoved].sort(),
    }).toEqual({
      formFieldsFlattened: 0,
      widgetsRemoved: 1,
      filledWidgetsRemoved: 0,
      // The signed field and its kid, which inherits the type and has a value of its own.
      signaturesInvalidated: 2,
      // OpenAction, catalog /AA, two scripts, page /AA, a link's /A and /AA, two outline actions.
      actionsRemoved: 9,
      attachmentsRemoved: ['f.txt', 'g.txt', 'h.txt', '?', 'ü.txt', 'g.txt'],
      attachmentsKept: 0,
      printFlagged: 1,
      appearancesDrawn: 1,
      annotationsRemoved: [
        ['FileAttachment', 3],
        ['Foo', 1],
        ['Sound', 1],
      ],
      encryptionRemoved: false,
      toUnicodeAdded: 1,
    });
    expect(prepared.info).toMatchObject({ language: 'tr-TR', title: null, creationDate: null });

    const mupdf = await loadMupdf();
    const doc = openPdf(mupdf, prepared.bytes);
    try {
      const root = doc.getTrailer().get('Root');
      expect(['OpenAction', 'AA', 'AcroForm'].map((key) => root.get(key).isNull())).toEqual([
        true,
        true,
        true,
      ]);
      expect(root.get('Names').isNull() || root.get('Names').get('EmbeddedFiles').isNull()).toBe(true);
      const subtypes = [0, 1, 2, 3, 4, 5, 6].map((at) => doc.findPage(0).get('Annots').get(at));
      expect(
        subtypes.filter((entry) => !entry.isNull()).map((entry) => entry.resolve().get('Subtype').asName()),
      ).toEqual(['Popup', 'Link', 'Link', 'Square', 'Square', 'Square', 'Stamp']);
      // The square without an appearance now has one; the link got its Print flag, the hidden one did not.
      const [, link, hidden, drawn] = [0, 1, 2, 3].map((at) =>
        doc.findPage(0).get('Annots').get(at).resolve(),
      );
      expect(link?.get('A').isNull()).toBe(true);
      expect(link?.get('F').asNumber()).toBe(4);
      expect(hidden?.get('F').asNumber()).toBe(2);
      expect(drawn?.get('AP').get('N').isNull()).toBe(false);
    } finally {
      doc.destroy();
    }
  });

  it('part 3 keeps the attachments and describes each: relationship and media type', async () => {
    const prepared = await prepareForPdfA(messy(), 3, run);
    expect(prepared.counters.attachmentsRemoved).toEqual([]);
    // Three embedded files and three file-attachment annotations.
    expect(prepared.counters.attachmentsKept).toBe(6);
    expect([...prepared.counters.annotationsRemoved].sort()).toEqual([
      ['Foo', 1],
      ['Sound', 1],
    ]);
    const mupdf = await loadMupdf();
    const doc = openPdf(mupdf, prepared.bytes);
    try {
      const files = doc.loadNameTree('EmbeddedFiles');
      const named = (name: string) => files[name]?.resolve();
      expect(sorted(Object.keys(files))).toEqual(['f.txt', 'g.txt', 'h.txt']);
      expect(named('f.txt')?.get('AFRelationship').asName()).toBe('Unspecified');
      expect(named('f.txt')?.get('EF').get('UF').get('Subtype').asName()).toBe('application/octet-stream');
      expect(named('g.txt')?.get('AFRelationship').asName()).toBe('Data');
      expect(named('g.txt')?.get('EF').get('F').get('Subtype').asName()).toBe('text/plain');
    } finally {
      doc.destroy();
    }
  });

  it('follows a chain of actions through /Next for 16 links and no further', async () => {
    const chain = (launchAt: number) => {
      const objects: Record<number, string> = {
        1: '<</Type/Catalog/Pages 2 0 R/OpenAction 100 0 R>>',
        2: '<</Type/Pages/Kids[3 0 R]/Count 1>>',
        3: '<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>',
      };
      for (let depth = 0; depth <= 20; depth += 1) {
        objects[100 + depth] = depth === launchAt ? '<</S/Launch>>' : `<</S/GoTo/Next ${101 + depth} 0 R>>`;
      }
      return handPdf(objects);
    };
    const near = await prepareForPdfA(chain(2), 1, run);
    expect(near.counters.actionsRemoved).toBe(1);
    const far = await prepareForPdfA(chain(18), 1, run);
    expect(far.counters.actionsRemoved).toBe(0);
  });

  it('reads the title, author, creation date and language, and none for blank or malformed values', async () => {
    const mupdf = await import('mupdf');
    const build = (info: Record<string, string>) => {
      const doc = new mupdf.PDFDocument();
      doc.insertPage(0, doc.addPage([0, 0, 100, 100], 0, {}, ''));
      for (const [key, value] of Object.entries(info)) doc.setMetaData(`info:${key}`, value);
      const bytes = new Uint8Array(doc.saveToBuffer('').asUint8Array());
      doc.destroy();
      return bytes;
    };
    const full = await prepareForPdfA(
      build({
        Title: 'T',
        Author: 'A',
        Subject: 'S',
        Keywords: 'K',
        Creator: 'C',
        CreationDate: 'D:20200102030405Z',
      }),
      2,
      run,
    );
    expect(full.info).toEqual({
      title: 'T',
      author: 'A',
      subject: 'S',
      keywords: 'K',
      creator: 'C',
      creationDate: 'D:20200102030405Z',
      language: null,
    });
    const blank = await prepareForPdfA(build({ Title: '   ', CreationDate: 'yesterday' }), 2, run);
    expect(blank.info).toMatchObject({ title: null, creationDate: null });
  });

  it('flattens the fields it can, and skips a field with no widget: it paints nothing to lose', async () => {
    const form = (field: string, annots: string) =>
      formPdf({
        fields: '[10 0 R]',
        annots,
        extra: { 10: field, 60: blankForm(10, 10) },
      });
    const flattened = await prepareForPdfA(
      form(widgetBody('10 10 50 30', '/FT/Tx/T(t)/V(x)/AP<</N 60 0 R>>'), '[10 0 R]'),
      1,
      run,
    );
    expect(flattened.counters).toMatchObject({ formFieldsFlattened: 1, widgetsRemoved: 0 });
    // The field's value sat under an empty appearance: it is on the page now, not lost with the widget.
    const reread = openPdf(await loadMupdf(), flattened.bytes);
    try {
      const page = reread.loadPage(0) as PDFPage;
      expect(page.toStructuredText('preserve-whitespace').asText()).toContain('x');
    } finally {
      reread.destroy();
    }
    // A text field with no widget cannot be flattened: the flattener refuses and nothing is flattened.
    const broken = await prepareForPdfA(form('<</FT/Tx/T(t)>>', '[]'), 1, run);
    expect(broken.counters).toMatchObject({ formFieldsFlattened: 0, widgetsRemoved: 0 });
  });

  it('flattens the filled fields of a form that also has a field with no widget and one whose widget no page lists', async () => {
    const bytes = formPdf({
      fields: '[10 0 R 11 0 R 12 0 R]',
      annots: '[10 0 R]',
      extra: {
        10: widgetBody('10 10 50 30', '/FT/Tx/T(filled)/V(typed value)/AP<</N 60 0 R>>'),
        // No widget at all.
        11: '<</FT/Tx/T(orphan)>>',
        // A widget with no /P that no page's /Annots holds: the flattener cannot place it.
        12: '<</Type/Annot/Subtype/Widget/Rect[10 40 50 60]/F 4/FT/Tx/T(unplaced)/V(x)>>',
        60: blankForm(10, 10),
      },
    });
    const prepared = await prepareForPdfA(bytes, 1, run);
    expect(prepared.counters).toMatchObject({
      formFieldsFlattened: 1,
      widgetsRemoved: 0,
      filledWidgetsRemoved: 0,
    });
    const mupdf = await loadMupdf();
    const doc = openPdf(mupdf, prepared.bytes);
    try {
      // The filled field's widget was drawn into the page and removed from /Annots.
      expect(doc.findPage(0).get('Annots').isNull() || doc.findPage(0).get('Annots').length === 0).toBe(true);
      expect(doc.getTrailer().get('Root').get('AcroForm').isNull()).toBe(true);
    } finally {
      doc.destroy();
    }
  });

  it('stops with the flattener’s error when a filled field cannot be flattened, instead of dropping its widget', async () => {
    // The checked box's on-state appearance has an empty box: the flattener refuses it. Before,
    // the error was swallowed and the page's widget, with its state, was removed and called a
    // button. (A text field under an empty appearance is no longer such a case: the flattener
    // draws its value again, see the field whose value sat under an empty appearance above.)
    const bytes = formPdf({
      fields: '[10 0 R]',
      annots: '[10 0 R]',
      extra: {
        10: widgetBody('10 10 50 30', '/FT/Btn/T(t)/V/Yes/AS/Yes/AP<</N<</Yes 60 0 R>>>>'),
        60: blankForm(0, 0),
      },
    });
    await expect(prepareForPdfA(bytes, 1, run)).rejects.toMatchObject({
      name: 'ToolError',
      code: 'corrupt-document',
      details: { engine: 'mupdf', engineMessage: 'Invalid widget appearance bounds' },
    });
  });

  it('counts the filled widgets it removes, text fields included, apart from buttons and signatures', async () => {
    // Widgets no /AcroForm lists are never flattened: the pass removes them. Two hold a value,
    // an unfilled check box, a push button and a signature field do not.
    const bytes = formPdf({
      fields: '[]',
      annots: '[10 0 R 11 0 R 12 0 R 13 0 R 14 0 R 15 0 R 16 0 R 17 0 R 18 0 R]',
      extra: {
        10: widgetBody('10 10 50 30', '/FT/Tx/T(a)/V(typed value)'),
        11: widgetBody('10 40 50 60', '/FT/Ch/T(b)/V[(x)(y)]'),
        12: widgetBody('10 70 50 90', '/FT/Btn/T(c)/V/Off'),
        13: widgetBody('10 100 50 120', '/FT/Btn/Ff 65536/T(d)/V(Send)'),
        14: widgetBody('10 130 50 150', '/FT/Sig/T(e)'),
        // No value, an empty text, an empty selection, and a value that is not text.
        15: widgetBody('10 160 50 180', '/FT/Tx/T(f)'),
        16: widgetBody('10 190 50 210', '/FT/Tx/T(g)/V()'),
        17: widgetBody('10 220 50 240', '/FT/Ch/T(h)/V[]'),
        18: widgetBody('10 250 50 270', '/FT/Tx/T(i)/V 5'),
      },
    });
    const prepared = await prepareForPdfA(bytes, 1, run);
    expect(prepared.counters).toMatchObject({
      formFieldsFlattened: 0,
      widgetsRemoved: 9,
      filledWidgetsRemoved: 2,
    });
  });

  it('stops when the signal aborts: before the work, while flattening or after it', async () => {
    const withField = formPdf({
      fields: '[10 0 R]',
      annots: '[10 0 R]',
      extra: { 10: widgetBody('10 10 50 30', '/FT/Tx/T(t)/V(x)/AP<</N 60 0 R>>'), 60: blankForm(10, 10) },
    });
    await expect(prepareForPdfA(withField, 1, { signal: AbortSignal.abort() })).rejects.toMatchObject({
      name: 'AbortError',
    });
    await expect(prepareForPdfA(withField, 1, { signal: signalAbortingAt(4) })).rejects.toMatchObject({
      name: 'AbortError',
    });
    await expect(prepareForPdfA(await fixture(), 1, { signal: signalAbortingAt(2) })).rejects.toMatchObject({
      name: 'AbortError',
    });
  });
});

describe('prepareForPdfA on structures an untrusted file can carry', () => {
  const stream = (body: string, dict = '') => `<</Length ${body.length}${dict}>>\nstream\n${body}\nendstream`;
  const page = (annots: string, extra = '') =>
    `<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]/Annots${annots}${extra}>>`;
  const file = (objects: Record<number, string>, catalog = '') =>
    handPdf({
      1: `<</Type/Catalog/Pages 2 0 R${catalog}>>`,
      2: '<</Type/Pages/Kids[3 0 R]/Count 1>>',
      ...objects,
    });
  const annotationsOf = async (bytes: Uint8Array) => {
    const doc = openPdf(await loadMupdf(), bytes);
    try {
      const annots = doc.findPage(0).get('Annots');
      return [...Array(annots.length).keys()].map((at) => annots.get(at).resolve().get('Subtype').asName());
    } finally {
      doc.destroy();
    }
  };

  it('treats annotations with no /F, no /Subtype, a non-number /F or a non-number /Rect as the format defaults, and counts Print before it finds an annotation undrawable', async () => {
    const bytes = file({
      3: page('[10 0 R 11 0 R 12 0 R 13 0 R 14 0 R]'),
      // No /F at all: Print is switched on.
      10: '<</Type/Annot/Subtype/Link/Rect[1 1 9 9]>>',
      // /F that is not a number counts as 0: Print is switched on over it.
      11: '<</Type/Annot/Subtype/Link/Rect[1 1 9 9]/F/x>>',
      // No /Subtype: the annotation cannot be drawn and is removed as "?".
      12: '<</Type/Annot/Rect[1 1 9 9]>>',
      // A /Rect that is not numbers is an empty rectangle: nothing to draw, nothing removed.
      13: '<</Type/Annot/Subtype/Square/Rect[/a /a /a /a]/F 4>>',
      // No /F, no appearance: drawn, and not flagged as hidden.
      14: '<</Type/Annot/Subtype/Square/Rect[20 20 80 80]/C[1 0 0]>>',
    });
    const prepared = await prepareForPdfA(bytes, 1, run);
    expect([...prepared.counters.annotationsRemoved]).toEqual([['?', 1]]);
    // The annotation with no /F and the one with a bad /F, the one with no /Subtype (flagged before it is found undrawable) and the square.
    expect(prepared.counters).toMatchObject({ printFlagged: 4, appearancesDrawn: 1 });
    expect(await annotationsOf(prepared.bytes)).toEqual(['Link', 'Link', 'Square', 'Square']);
  });

  it('reads nested fields: a direct field, a kid chain deeper than 24 levels, a malformed /Fields', async () => {
    const chain: Record<number, string> = {};
    for (let depth = 0; depth < 30; depth += 1) {
      chain[100 + depth] =
        `<</FT/Sig/T(n${depth})/Kids[${101 + depth} 0 R]${depth === 26 ? '/V 40 0 R' : ''}>>`;
    }
    const bytes = file(
      {
        3: '<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>',
        30: '<</Fields[<</FT/Sig/V 40 0 R/Kids[<</V 40 0 R>>]>> 100 0 R]>>',
        40: '<</Type/Sig>>',
        ...chain,
      },
      '/AcroForm 30 0 R',
    );
    const prepared = await prepareForPdfA(bytes, 1, run);
    // The direct signature field and its direct kid; the chain's signature sits below the depth limit.
    expect(prepared.counters.signaturesInvalidated).toBe(2);
    const malformed = await prepareForPdfA(
      file(
        { 3: '<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>', 30: '<</Fields 5>>' },
        '/AcroForm 30 0 R',
      ),
      1,
      run,
    );
    expect(malformed.counters.signaturesInvalidated).toBe(0);
  });

  it('names an attachment by /UF, else /F, else "?", and ignores a name tree of the wrong type', async () => {
    const bytes = file(
      {
        3: page('[10 0 R 11 0 R 12 0 R]'),
        10: '<</Type/Annot/Subtype/FileAttachment/Rect[1 1 9 9]/F 4/FS<</F(plain.txt)>>>>',
        11: '<</Type/Annot/Subtype/FileAttachment/Rect[1 1 9 9]/F 4/FS<</Type/Filespec>>>>',
        12: '<</Type/Annot/Subtype/FileAttachment/Rect[1 1 9 9]/F 4/FS<</UF(ü.txt)/F(x.txt)>>>>',
      },
      '/Names<</JavaScript 5/EmbeddedFiles<</Names[(n) 13 0 R]>>>>',
    );
    const prepared = await prepareForPdfA(bytes, 1, run);
    expect(prepared.counters.attachmentsRemoved).toEqual(['n', 'ü.txt', '?', 'plain.txt']);
    expect(prepared.counters.actionsRemoved).toBe(1);
  });

  it('keeps a Names dictionary that has no scripts, and describes a filespec without /EF', async () => {
    const bytes = file(
      { 3: page('[]'), 13: '<</Type/Filespec/F(a.txt)>>' },
      '/Names<</EmbeddedFiles<</Names[(a.txt) 13 0 R]>>>>',
    );
    const prepared = await prepareForPdfA(bytes, 3, run);
    expect(prepared.counters).toMatchObject({ actionsRemoved: 0, attachmentsKept: 1 });
    const doc = openPdf(await loadMupdf(), prepared.bytes);
    try {
      expect(doc.loadNameTree('EmbeddedFiles')['a.txt']?.resolve().get('AFRelationship').asName()).toBe(
        'Unspecified',
      );
    } finally {
      doc.destroy();
    }
  });

  it('visits a direct outline item and the items below it', async () => {
    const bytes = file(
      {
        3: page('[]'),
        40: '<</Type/Outlines/First<</Title(a)/A<</S/Launch>>>>>>',
      },
      '/Outlines 40 0 R',
    );
    expect((await prepareForPdfA(bytes, 1, run)).counters.actionsRemoved).toBe(1);
  });

  it('survives a script name tree that loops, and an action chain whose array holds nothing forbidden', async () => {
    const bytes = file(
      {
        3: page('[]'),
        6: '<</Kids[6 0 R]>>',
        20: '<</S/GoTo/Next[<</S/URI>> 99 0 R]>>',
      },
      '/Names<</JavaScript 6 0 R>>/OpenAction 20 0 R',
    );
    const prepared = await prepareForPdfA(bytes, 1, run);
    // The tree cannot be counted, so the removal counts as one script; the open action stays.
    expect(prepared.counters.actionsRemoved).toBe(1);
    const doc = openPdf(await loadMupdf(), prepared.bytes);
    try {
      expect(doc.getTrailer().get('Root').get('OpenAction').isNull()).toBe(false);
    } finally {
      doc.destroy();
    }
  });

  it('draws nothing for a font that no text uses and gives each used font one ToUnicode', async () => {
    const bytes = file({
      3: '<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]/Resources<</Font<</A 10 0 R/B 11 0 R/C 12 0 R>>>>/Contents 13 0 R>>',
      10: '<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding<</Type/Encoding/BaseEncoding/WinAnsiEncoding/Differences[65/Euro 66/uniFFFF]>>>>',
      11: '<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>',
      12: '<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>',
      13: stream('BT /A 12 Tf (AB) Tj /B 12 Tf (x) Tj /C 12 Tf (y) Tj ET'),
    });
    const prepared = await prepareForPdfA(bytes, 1, run);
    expect(prepared.counters.toUnicodeAdded).toBe(3);
  });
});
