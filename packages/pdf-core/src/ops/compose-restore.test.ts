/**
 * What a composition keeps of the documents it is made from, with the real pdf.js
 * `extractPages` and the real MuPDF. The wrong answers that matter: a hidden layer that shows,
 * a page tied to another page's tags, a document setting that disappears without a word, an
 * attachment that leaves with an extracted page, and one form field that becomes two.
 */

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { ColorSpace, PDFDocument, type PDFObject } from 'mupdf';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openWithPdfjs } from '../engines/pdfjs-handle';
import { type ComposeOptions, composeDocument, mergeDocuments } from './compose';
import { readFormFields } from './forms';
import { buildPrintDocument, imposeDocument } from './impose';
import { insertPages, replacePages } from './page-insert';
import { splitDocument } from './split';

const run = { signal: new AbortController().signal };

// The face a redrawn field embeds is a file of the served app.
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

function build(count: number, dress: (doc: PDFDocument, root: PDFObject) => void): Uint8Array {
  const doc = new PDFDocument();
  for (let index = 0; index < count; index += 1) {
    doc.insertPage(index, doc.addPage([0, 0, 200, 200], 0, {}, ''));
  }
  dress(doc, doc.getTrailer().get('Root'));
  const bytes = new Uint8Array(doc.saveToBuffer('').asUint8Array());
  doc.destroy();
  return bytes;
}

function inspect<T>(bytes: Uint8Array, read: (doc: PDFDocument, root: PDFObject) => T): T {
  const doc = PDFDocument.openDocument(bytes.slice(), 'application/pdf').asPDF();
  if (doc === null) throw new Error('not a PDF');
  try {
    return read(doc, doc.getTrailer().get('Root'));
  } finally {
    doc.destroy();
  }
}

async function compose(bytes: Uint8Array, options: ComposeOptions) {
  const handle = await openWithPdfjs(bytes);
  try {
    return await composeDocument(options, handle.raw, run);
  } finally {
    await handle.destroy();
  }
}

const keysOf = (outcome: { readonly report: { readonly notes: readonly { readonly key: string }[] } }) =>
  outcome.report.notes.map((entry) => entry.key);

/** Whether each page paints anything: every fixture page is blank but for what its layer holds. */
function painted(bytes: Uint8Array): boolean[] {
  return inspect(bytes, (doc) =>
    Array.from({ length: doc.countPages() }, (_unused, index) => {
      const pixmap = doc.loadPage(index).toPixmap([1, 0, 0, 1, 0, 0], ColorSpace.DeviceGray, false, true);
      return pixmap.getPixels().some((value) => value < 200);
    }),
  );
}

interface LayerPlan {
  readonly base?: 'OFF';
  readonly on?: boolean;
  readonly name?: string;
}

/** One layer whose black box covers page 1: drawn by the page, inside a form, and by a square note. */
function layered({ base, on = false, name = 'Gizli' }: LayerPlan = {}, pages = 2): Uint8Array {
  return build(pages, (doc, root) => {
    const group = doc.addObject({ Type: 'OCG', Name: doc.newString(name) });
    const spare = doc.addObject({ Type: 'OCG', Name: doc.newString(`${name} yedek`) });
    const settings = doc.newDictionary();
    if (base === 'OFF') {
      settings.put('BaseState', 'OFF');
      settings.put('ON', on ? [group] : []);
    } else settings.put('OFF', on ? [] : [group]);
    settings.put('Order', [group, spare]);
    root.put('OCProperties', { OCGs: [group, spare], D: settings });
    const page = doc.findPage(0);
    const membership = doc.addObject({ Type: 'OCMD', OCGs: [group] });
    const form = doc.addStream('0 g 0 0 60 60 re f', {
      Type: 'XObject',
      Subtype: 'Form',
      BBox: [0, 0, 60, 60],
      OC: group,
    });
    page.put('Resources', { Properties: { L0: group, L1: membership }, XObject: { X0: form } });
    page.put(
      'Contents',
      doc.addStream(
        '/OC /L0 BDC 0 g 20 20 60 60 re f EMC /OC /L1 BDC 90 90 20 20 re f EMC q 1 0 0 1 100 20 cm /X0 Do Q',
        {},
      ),
    );
    const look = doc.addStream('0 g 0 0 40 40 re f', {
      Type: 'XObject',
      Subtype: 'Form',
      BBox: [0, 0, 40, 40],
    });
    page.put('Annots', [
      doc.addObject({
        Type: 'Annot',
        Subtype: 'Square',
        Rect: [20, 140, 60, 180],
        F: 4,
        P: page,
        OC: group,
        AP: { N: look },
      }),
      // The same form the page draws, as the look of a note.
      doc.addObject({
        Type: 'Annot',
        Subtype: 'Stamp',
        Rect: [80, 140, 120, 180],
        F: 4,
        OC: group,
        AP: { N: form },
      }),
      // A ticked box: one look per state.
      doc.addObject({
        Type: 'Annot',
        Subtype: 'Widget',
        FT: 'Btn',
        T: doc.newString('kutu'),
        Rect: [140, 140, 180, 180],
        F: 4,
        OC: group,
        AS: 'On',
        AP: { N: { On: look, Off: doc.addStream('', { Type: 'XObject', Subtype: 'Form' }) } },
      }),
    ]);
    if (pages > 1) {
      // A link the engine leaves out once page 2 is gone, in front of the notes.
      const link = { Type: 'Annot', Subtype: 'Link', Rect: [0, 0, 5, 5], Dest: [doc.findPage(1), 'Fit'] };
      const notes = page.get('Annots');
      page.put('Annots', [doc.addObject(link), notes.get(0), notes.get(1), notes.get(2)]);
      doc.findPage(1).delete('Resources');
    }
  });
}

describe('a hidden layer stays hidden', () => {
  it.each([
    ['rotate', { sources: [{ pages: [0, 1], rotations: { 0: 90 } }], pageCount: 2 }],
    ['delete', { sources: [{ pages: [0] }], pageCount: 1 }],
    ['reorder', { sources: [{ pages: [1, 0] }], pageCount: 2 }],
    ['duplicate', { sources: [{ pages: [0, 0, 1] }], pageCount: 3 }],
  ] as const)('after a page action: %s', async (_name, options) => {
    const source = layered();
    expect(painted(source)).toEqual([false, false]);
    expect(painted(layered({ on: true }))[0]).toBe(true);
    const out = await compose(source, options as ComposeOptions);
    expect(painted(out.bytes)).not.toContain(true);
    // One layer list, each layer once, however often a page repeats.
    const names = inspect(out.bytes, (_doc, root) => {
      const groups = root.get('OCProperties', 'OCGs');
      return Array.from({ length: groups.length }, (_unused, index) =>
        groups.get(index).get('Name').asString(),
      );
    });
    expect(names).toEqual(['Gizli', 'Gizli yedek']);
  });

  it.each([
    ['both list hidden layers', {}, {}],
    ['the first hides every layer but the listed ones', { base: 'OFF' }, {}],
    ['the second hides every layer but the listed ones', {}, { base: 'OFF' }],
  ] as const)('in a merge where %s', async (_name, first, second) => {
    const out = await mergeDocuments(
      { bytes: layered(first), pageCount: 2 },
      [{ name: 'b.pdf', bytes: layered({ ...second, name: 'Ek' }), pageCount: 2 }],
      1,
      run,
    );
    expect(painted(out.bytes)).toEqual([false, false, false, false]);
  });

  it('while a visible layer of the other merged document stays visible', async () => {
    const out = await mergeDocuments(
      { bytes: layered({ base: 'OFF' }), pageCount: 2 },
      [{ name: 'b.pdf', bytes: layered({ on: true, name: 'Ek' }), pageCount: 2 }],
      1,
      run,
    );
    expect(painted(out.bytes)).toEqual([false, false, true, false]);
  });

  it('in the pages an insert brings, an extracted part, an N-up sheet and a print document', async () => {
    const plain = build(1, () => undefined);
    const inserted = await insertPages(
      { source: { kind: 'document', bytes: layered(), pages: [0] }, at: 1, bytes: plain, pageCount: 1 },
      run,
    );
    expect(painted(inserted.bytes)).toEqual([false, false]);
    const split = await splitDocument(
      layered(),
      { mode: 'everyN', chunkSize: 1, baseName: 'a', pageCount: 2 },
      run,
    );
    expect(split.files.map((file) => painted(file.bytes))).toEqual([[false], [false]]);
    const sheet = { paper: 'a4', marginMm: 0, cropMarks: false } as const;
    const nup = await imposeDocument(
      layered(),
      {
        mode: 'nup',
        pages: [0, 1],
        perSheet: 2,
        orientation: 'auto',
        gutterMm: 0,
        rotateContent: false,
        ...sheet,
      },
      run,
    );
    expect(painted(nup.bytes)).toEqual([false]);
    const print = await buildPrintDocument(
      layered(),
      {
        pages: [0, 1],
        perSheet: 1,
        booklet: false,
        duplex: 'simplex',
        landscape: false,
        scale: 'fit',
        ...sheet,
      },
      run,
    );
    expect(painted(print.bytes)).toEqual([false, false]);
  });
});

/** A document with every setting a page edit has to keep; page 3 is the one it opens at. */
function configured(): Uint8Array {
  return build(3, (doc, root) => {
    root.put('Lang', doc.newString('tr-TR'));
    root.put('MarkInfo', { Marked: true });
    root.put('ViewerPreferences', { DisplayDocTitle: true });
    root.put('PageMode', 'UseOutlines');
    root.put('PageLayout', 'TwoColumnLeft');
    root.put('OutputIntents', [
      doc.addObject({ Type: 'OutputIntent', S: 'GTS_PDFA1', Info: doc.newString('sRGB') }),
    ]);
    root.put('Metadata', doc.addRawStream('<x:xmpmeta/>', { Type: 'Metadata', Subtype: 'XML' }));
    root.put('OpenAction', [doc.findPage(2), doc.newName('Fit')]);
  });
}

function settingsOf(bytes: Uint8Array) {
  return inspect(bytes, (doc, root) => {
    const action = root.get('OpenAction');
    const target = action.isDictionary() ? action.get('D') : action;
    const opens = target.isArray() ? target.get(0).asIndirect() : null;
    const pages = Array.from({ length: doc.countPages() }, (_unused, index) =>
      doc.findPage(index).asIndirect(),
    );
    return {
      lang: root.get('Lang').isNull() ? null : root.get('Lang').asString(),
      marked: String(root.get('MarkInfo', 'Marked')),
      title: String(root.get('ViewerPreferences', 'DisplayDocTitle')),
      mode: String(root.get('PageMode')),
      layout: String(root.get('PageLayout')),
      intents: root.get('OutputIntents').length,
      xmp: root.get('Metadata').isStream(),
      opensAt: opens === null ? null : pages.indexOf(opens),
    };
  });
}

const KEPT = {
  lang: 'tr-TR',
  marked: 'true',
  title: 'true',
  mode: '/UseOutlines',
  layout: '/TwoColumnLeft',
  intents: 1,
  xmp: true,
};

describe('the settings of the document', () => {
  it.each([
    ['rotate', { sources: [{ pages: [0, 1, 2], rotations: { 0: 90 } }], pageCount: 3 }, 2],
    ['reverse', { sources: [{ pages: [2, 1, 0] }], pageCount: 3 }, 0],
    ['delete', { sources: [{ pages: [1, 2] }], pageCount: 2 }, 1],
  ] as const)('survive a page action: %s', async (_name, options, opensAt) => {
    const out = await compose(configured(), options as ComposeOptions);
    expect(settingsOf(out.bytes)).toEqual({ ...KEPT, opensAt });
    expect(keysOf(out)).not.toContain('op.note.compose.catalog');
  });

  it('survive an insert', async () => {
    const out = await insertPages(
      { source: { kind: 'blank', size: 'a4', count: 1 }, at: 0, bytes: configured(), pageCount: 3 },
      run,
    );
    expect(settingsOf(out.bytes)).toEqual({ ...KEPT, opensAt: 3 });
  });

  it.each([
    ['the page it opens at is gone', (_doc: PDFDocument, _root: PDFObject) => undefined],
    [
      'it runs a script when it closes',
      (doc: PDFDocument, root: PDFObject) => {
        root.delete('OpenAction');
        root.put('AA', { WC: { S: 'JavaScript', JS: doc.newString('0') } });
      },
    ],
    [
      'it starts another program on opening',
      (doc: PDFDocument, root: PDFObject) =>
        root.put('OpenAction', { S: 'Launch', F: doc.newString('a.exe') }),
    ],
    [
      'it has a document script',
      (doc: PDFDocument, root: PDFObject) => {
        root.delete('OpenAction');
        root.put('Names', {
          JavaScript: { Names: [doc.newString('a'), { S: 'JavaScript', JS: doc.newString('0') }] },
        });
      },
    ],
    [
      'another file can link to a named place in it',
      (doc: PDFDocument, root: PDFObject) => {
        root.delete('OpenAction');
        root.put('Names', {
          Dests: { Kids: [{ Names: [doc.newString('bolum'), [doc.findPage(0), 'Fit']] }] },
        });
      },
    ],
    [
      'its form holds extra data',
      (doc: PDFDocument, root: PDFObject) => {
        root.delete('OpenAction');
        root.put('AcroForm', { Fields: [], XFA: doc.newString('x') });
      },
    ],
  ])('are reported as lost when %s', async (_name, change) => {
    const source = build(3, (doc, root) => {
      root.put('OpenAction', { S: 'GoTo', D: [doc.findPage(2), 'Fit'] });
      change(doc, root);
    });
    const out = await compose(source, { sources: [{ pages: [0, 1] }], pageCount: 2 });
    expect(keysOf(out)).toContain('op.note.compose.catalog');
  });

  it.each([
    ['a print command', { S: 'Named', N: 'Print' }, '/Print'],
    ['a jump to a page', null, null],
  ] as const)('keep %s that runs on opening', async (_name, action, expected) => {
    const source = build(2, (doc, root) =>
      root.put('OpenAction', action ?? { S: 'GoTo', D: [doc.findPage(1), 'Fit'] }),
    );
    const out = await compose(source, { sources: [{ pages: [1, 0] }], pageCount: 2 });
    if (expected === null) expect(settingsOf(out.bytes).opensAt).toBe(0);
    else expect(inspect(out.bytes, (_doc, root) => String(root.get('OpenAction', 'N')))).toBe(expected);
  });
});

/**
 * `count` tagged pages, each with one paragraph whose alternative text names its page. Page 1
 * holds a link to every other page, itself tagged. The paragraph takes its page from the
 * section above it on even pages, and names a content item by dictionary on page 3.
 */
function tagged(count: number, prefix = 'ALT'): Uint8Array {
  return build(count, (doc, root) => {
    const tree = doc.addObject({ Type: 'StructTreeRoot' });
    const nums = doc.newArray();
    const kids = doc.newArray();
    for (let index = 0; index < count; index += 1) {
      const page = doc.findPage(index);
      const section = doc.addObject({ Type: 'StructElem', S: 'Sect', P: tree, Pg: page });
      const paragraph = doc.addObject({
        Type: 'StructElem',
        S: 'P',
        P: section,
        K: index === 2 ? { Type: 'MCR', Pg: page, MCID: 0 } : 0,
        Alt: doc.newString(`${prefix}${index + 1}`),
      });
      if (index % 2 === 0) paragraph.put('Pg', page);
      section.put('K', [paragraph]);
      page.put('StructParents', index);
      page.put('Contents', doc.addStream('/P <</MCID 0>> BDC 10 10 5 5 re f EMC', {}));
      nums.push(index);
      nums.push(doc.addObject([paragraph]));
      kids.push(section);
    }
    // An element with two items on page 1, one of them in a form, after a gap in the numbering;
    // one that names no page; and a page resource that is an array of its own.
    const first = doc.findPage(0);
    const drawn = doc.addStream('/P <</MCID 0>> BDC EMC', {
      Type: 'XObject',
      Subtype: 'Form',
      BBox: [0, 0, 5, 5],
      StructParents: count * 2,
    });
    const space = doc.addObject([doc.newName('CalGray'), { WhitePoint: [1, 1, 1] }]);
    first.put('Resources', { XObject: { F0: drawn }, ColorSpace: { C0: space } });
    const figure = doc.addObject({ Type: 'StructElem', S: 'Figure', P: tree, Pg: first });
    figure.put('Alt', doc.newString(`${prefix}-form`));
    figure.put('K', [{ Type: 'MCR', Pg: first, Stm: drawn, MCID: 0 }, 2]);
    kids.push(figure);
    kids.push(doc.addObject({ Type: 'StructElem', S: 'P', P: tree, K: 7 }));
    nums.push(count * 2);
    nums.push(doc.addObject([figure]));
    const annots = doc.newArray();
    for (let index = 1; index < count; index += 1) {
      const link = doc.addObject({
        Type: 'Annot',
        Subtype: 'Link',
        Rect: [0, index * 10, 50, index * 10 + 8],
        Dest: [doc.findPage(index), 'Fit'],
        StructParent: count + index,
      });
      const element = doc.addObject({ Type: 'StructElem', S: 'Link', P: tree, Pg: doc.findPage(0) });
      element.put('K', doc.addObject({ Type: 'OBJR', Obj: link, Pg: doc.findPage(0) }));
      element.put('Alt', doc.newString(`${prefix}-link${index + 1}`));
      kids.push(element);
      nums.push(count + index);
      nums.push(element);
      annots.push(link);
    }
    doc.findPage(0).put('Annots', annots);
    tree.put('K', kids);
    tree.put('ParentTree', { Nums: nums });
    tree.put('ParentTreeNextKey', count * 2 + 1);
    root.put('StructTreeRoot', tree);
    root.put('MarkInfo', { Marked: true });
  });
}

/** The alternative text a reader finds for the first content item of every page, and for each link. */
function altTexts(bytes: Uint8Array) {
  return inspect(bytes, (doc, root) => {
    const byKey = new Map<number, PDFObject>();
    const walk = (node: PDFObject): void => {
      const nums = node.get('Nums');
      if (!nums.isNull())
        for (let at = 0; at < nums.length; at += 2) byKey.set(nums.get(at).asNumber(), nums.get(at + 1));
      const kids = node.get('Kids');
      if (!kids.isNull()) for (let at = 0; at < kids.length; at += 1) walk(kids.get(at));
    };
    walk(root.get('StructTreeRoot', 'ParentTree'));
    const pages: string[] = [];
    const links: string[] = [];
    const forms: string[] = [];
    for (let index = 0; index < doc.countPages(); index += 1) {
      const page = doc.findPage(index);
      pages.push(byKey.get(page.get('StructParents').asNumber())?.get(0).get('Alt').asString() ?? '-');
      const drawn = page.get('Resources', 'XObject', 'F0');
      if (!drawn.isNull()) {
        forms.push(byKey.get(drawn.get('StructParents').asNumber())?.get(0).get('Alt').asString() ?? '-');
      }
      const annots = page.get('Annots');
      for (let at = 0; !annots.isNull() && at < annots.length; at += 1) {
        const parent = annots.get(at).get('StructParent');
        links.push(
          parent.isNull() ? '-' : (byKey.get(parent.asNumber())?.get('Alt').asString() ?? 'missing'),
        );
      }
    }
    return { pages, links, forms };
  });
}

describe('the tags of a page', () => {
  it('stay with it when another page is deleted', async () => {
    const source = tagged(6);
    expect(altTexts(source).pages).toEqual(['ALT1', 'ALT2', 'ALT3', 'ALT4', 'ALT5', 'ALT6']);
    const out = await compose(source, { sources: [{ pages: [0, 1, 2, 3, 4] }], pageCount: 5 });
    expect(altTexts(out.bytes)).toEqual({
      pages: ['ALT1', 'ALT2', 'ALT3', 'ALT4', 'ALT5'],
      links: ['ALT-link2', 'ALT-link3', 'ALT-link4', 'ALT-link5'],
      forms: ['ALT-form'],
    });
  });

  it('stay with it when the pages are reversed', async () => {
    const out = await compose(tagged(4), { sources: [{ pages: [3, 2, 1, 0] }], pageCount: 4 });
    expect(altTexts(out.bytes).pages).toEqual(['ALT4', 'ALT3', 'ALT2', 'ALT1']);
  });

  it('stay with it in a merge', async () => {
    const out = await mergeDocuments(
      { bytes: tagged(3), pageCount: 3 },
      [{ name: 'b.pdf', bytes: tagged(3, 'EK'), pageCount: 3 }],
      2,
      run,
    );
    expect(altTexts(out.bytes).pages).toEqual(['ALT1', 'ALT2', 'ALT3', 'EK1', 'EK2', 'EK3']);
  });

  it('stops while the tags are read when the signal aborts', async () => {
    const controller = new AbortController();
    const handle = await openWithPdfjs(tagged(3));
    try {
      const pending = composeDocument(
        { sources: [{ pages: [2, 1, 0], rotations: { 0: 90 } }], pageCount: 3 },
        handle.raw,
        {
          signal: controller.signal,
          onProgress: (progress) => {
            // An abort reaches the page as a task of its own, so only a real one shows the loop yields.
            if (progress.phase === 'rotate') setTimeout(() => controller.abort(), 0);
          },
        },
      );
      await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    } finally {
      await handle.destroy();
    }
  });
});

/** `count` pages with one attached file. */
function attached(count: number, name: string): Uint8Array {
  return build(count, (doc, root) => {
    const file = doc.addStream(`content of ${name}`, { Type: 'EmbeddedFile' });
    const spec = doc.addObject({
      Type: 'Filespec',
      F: doc.newString(name),
      UF: doc.newString(name),
      EF: { F: file },
    });
    root.put('Names', { EmbeddedFiles: { Names: [doc.newString(name), spec] } });
    root.put('AF', [spec]);
    const item = doc.addObject({ Title: doc.newString(`${name} yer imi`), Dest: [doc.findPage(0), 'Fit'] });
    const outline = doc.addObject({ Type: 'Outlines', First: item, Last: item, Count: 1 });
    item.put('Parent', outline);
    root.put('Outlines', outline);
  });
}

function attachmentsOf(bytes: Uint8Array): string[] {
  return inspect(bytes, (doc) => Object.keys(doc.getEmbeddedFiles()));
}

function bookmarksOf(bytes: Uint8Array): string[] {
  return inspect(bytes, (doc) => (doc.loadOutline() ?? []).map((item) => item.title ?? ''));
}

describe('the attachments of the document', () => {
  it('stay once, and stay tied to the document, when a page is duplicated', async () => {
    const out = await compose(attached(1, 'ek.txt'), { sources: [{ pages: [0, 0, 0] }], pageCount: 3 });
    expect(attachmentsOf(out.bytes)).toEqual(['ek.txt']);
    const same = inspect(
      out.bytes,
      (_doc, root) =>
        root.get('AF', 0).asIndirect() === root.get('Names', 'EmbeddedFiles', 'Names', 1).asIndirect(),
    );
    expect(same).toBe(true);
  });

  it('do not leave with an extracted page or a split part, and the report says so', async () => {
    const source = attached(2, 'ek.txt');
    const extracted = await compose(source, { sources: [{ pages: [1] }], pageCount: 1, extract: true });
    expect(attachmentsOf(extracted.bytes)).toEqual([]);
    expect(new TextDecoder('latin1').decode(extracted.bytes)).not.toContain('EmbeddedFile');
    expect(keysOf(extracted)).toContain('op.note.compose.attachments');

    const split = await splitDocument(
      source,
      { mode: 'everyN', chunkSize: 1, baseName: 'a', pageCount: 2 },
      run,
    );
    expect(split.files.map((file) => attachmentsOf(file.bytes))).toEqual([[], []]);
    expect(split.notes.map((entry) => entry.key)).toEqual(['op.note.compose.attachments']);
  });

  it('are counted once each when the catalog lists them too, or alone', async () => {
    const listedTwice = attached(2, 'ek.txt');
    const listedAlone = build(2, (doc, root) => {
      const file = (name: string) =>
        doc.addObject({
          Type: 'Filespec',
          F: doc.newString(name),
          EF: { F: doc.addStream(name, { Type: 'EmbeddedFile' }) },
        });
      root.put('AF', [file('a.xml'), file('b.xml')]);
    });
    for (const [source, count] of [
      [listedTwice, 1],
      [listedAlone, 2],
    ] as const) {
      const out = await compose(source, { sources: [{ pages: [0] }], pageCount: 1, extract: true });
      expect(out.report.notes.filter((entry) => entry.kind === 'lost')).toEqual([
        { kind: 'lost', key: 'op.note.compose.attachments', params: { count } },
      ]);
    }
    const inserted = await insertPages(
      {
        source: { kind: 'document', bytes: listedAlone, pages: [0] },
        at: 1,
        bytes: build(1, () => undefined),
        pageCount: 1,
      },
      run,
    );
    expect(keysOf(inserted)).toContain('insert.note.sourceParts');
  });

  it('are the only ones after pages of another file are inserted or replace a page', async () => {
    const source = attached(2, 'ana.txt');
    const donor = attached(2, 'verici.txt');
    const inserted = await insertPages(
      { source: { kind: 'document', bytes: donor, pages: [0] }, at: 1, bytes: source, pageCount: 2 },
      run,
    );
    const replaced = await replacePages(
      { bytes: source, pageCount: 2, pages: [1], replacements: [{ name: 'b', bytes: donor, index: 0 }] },
      run,
    );
    for (const out of [inserted, replaced]) {
      expect(attachmentsOf(out.bytes)).toEqual(['ana.txt']);
      expect(bookmarksOf(out.bytes)).toEqual(['ana.txt yer imi']);
      expect(keysOf(out)).toContain('insert.note.sourceParts');
    }
  });
});

interface FormValues {
  readonly text?: string;
  readonly radio?: string;
  /** What kind of field `ad` is. */
  readonly kind?: 'Tx' | 'Btn';
}

/** Page 1 with a text field `ad`, a radio group `secim` (`a`, `b`) and a nested field `kisi.soyad`. */
function form({ text, radio, kind = 'Tx' }: FormValues, pages = 1): Uint8Array {
  return build(pages, (doc, root) => {
    const page = doc.findPage(0);
    const font = doc.addObject({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica' });
    const look = (content: string) =>
      doc.addStream(content, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 20, 20] });
    const annots = doc.newArray();
    const widget = (extra: object) => {
      const entry = doc.addObject({ Type: 'Annot', Subtype: 'Widget', P: page, F: 4, ...extra });
      annots.push(entry);
      return entry;
    };
    const name = widget({ Rect: [10, 10, 150, 30], FT: kind, T: doc.newString('ad') });
    name.put('DA', doc.newString('/Helv 12 Tf 0 g'));
    if (text !== undefined) {
      name.put('V', doc.newString(text));
      name.put('AP', { N: look(`BT /Helv 12 Tf (${text}) Tj ET`) });
    }
    const person = doc.addObject({ T: doc.newString('kisi') });
    const surname = widget({
      Rect: [10, 40, 150, 60],
      FT: 'Tx',
      T: doc.newString('soyad'),
      Parent: person,
      V: doc.newString('Kaya'),
    });
    person.put('Kids', [surname]);
    const group = doc.addObject({ FT: 'Btn', Ff: 1 << 15, T: doc.newString('secim') });
    if (radio !== undefined) group.put('V', radio);
    group.put(
      'Kids',
      ['a', 'b'].map((state, index) =>
        widget({
          Rect: [10 + index * 30, 80, 30 + index * 30, 100],
          Parent: group,
          AS: state === radio ? state : 'Off',
          AP: { N: { [state]: look('0 0 20 20 re f'), Off: look('') } },
        }),
      ),
    );
    page.put('Annots', annots);
    root.put('AcroForm', {
      Fields: [name, person, group],
      CO: [name],
      DR: { Font: { Helv: font } },
      DA: doc.newString('/Helv 0 Tf 0 g'),
    });
  });
}

/** `/AS` of each radio widget, page by page. */
function radioStates(bytes: Uint8Array): string[][] {
  return inspect(bytes, (doc) =>
    Array.from({ length: doc.countPages() }, (_unused, index) => {
      const annots = doc.findPage(index).get('Annots');
      return Array.from({ length: annots.length }, (_entry, at) => annots.get(at).get('AS'))
        .filter((state) => !state.isNull())
        .map(String);
    }),
  );
}

/** The text each page shows, drawn from its appearances. */
function shownText(bytes: Uint8Array): string[] {
  return inspect(bytes, (doc) =>
    Array.from({ length: doc.countPages() }, (_unused, index) =>
      doc.loadPage(index).toDisplayList(true).toStructuredText('').asText().replace(/\s+/g, ' ').trim(),
    ),
  );
}

const valuesOf = async (bytes: Uint8Array) =>
  (await readFormFields(bytes)).map((field) => [field.name, field.value]);

describe('fields of one name', () => {
  it('stay one field with one value when a page is duplicated, and the chosen button shows on every copy', async () => {
    const out = await compose(form({ text: 'Ada', radio: 'b' }), {
      sources: [{ pages: [0, 0] }],
      pageCount: 2,
    });
    expect(await valuesOf(out.bytes)).toEqual([
      ['ad', 'Ada'],
      ['kisi.soyad', 'Kaya'],
      ['secim', 'b'],
    ]);
    expect(radioStates(out.bytes)).toEqual([
      ['/Off', '/b'],
      ['/Off', '/b'],
    ]);
    expect(keysOf(out)).toContain('op.note.compose.sharedFields');
    // The calculation order names the one field that is left.
    const order = inspect(out.bytes, (_doc, root) => {
      const entries = root.get('AcroForm', 'CO');
      return [entries.length, entries.get(0).asIndirect() === root.get('AcroForm', 'Fields', 0).asIndirect()];
    });
    expect(order).toEqual([1, true]);
  });

  it('take the value of the first document in a merge, and every page shows it', async () => {
    const out = await mergeDocuments(
      { bytes: form({ text: 'Şule', radio: 'a' }), pageCount: 1 },
      [{ name: 'b.pdf', bytes: form({ text: 'Baska', radio: 'b' }), pageCount: 1 }],
      0,
      run,
    );
    expect(await valuesOf(out.bytes)).toEqual([
      ['ad', 'Şule'],
      ['kisi.soyad', 'Kaya'],
      ['secim', 'a'],
    ]);
    expect(radioStates(out.bytes)).toEqual([
      ['/a', '/Off'],
      ['/a', '/Off'],
    ]);
    expect(shownText(out.bytes).map((text) => text.includes('Şule'))).toEqual([true, true]);
  });

  it('name the characters of a value that show as boxes, in a merge and in a composition', async () => {
    const boxes = { kind: 'warning', key: 'form.note.glyphsMissing', params: { chars: '中' } };
    const [first, second] = [form({ text: '中 Ada', radio: 'a' }), form({ text: 'Baska', radio: 'a' })];
    const merged = await mergeDocuments(
      { bytes: first, pageCount: 1 },
      [{ name: 'b.pdf', bytes: second, pageCount: 1 }],
      0,
      run,
    );
    expect(merged.report.notes).toContainEqual(boxes);
    const composed = await compose(first, {
      sources: [
        { pages: [0], positions: [0] },
        { bytes: second, pages: [0], positions: [1] },
      ],
      pageCount: 2,
    });
    expect(composed.report.notes).toContainEqual(boxes);
  });

  it('take the value of the other document when the first has none', async () => {
    const out = await mergeDocuments(
      { bytes: form({}), pageCount: 1 },
      [{ name: 'b.pdf', bytes: form({ text: 'Baska', radio: 'b' }), pageCount: 1 }],
      0,
      run,
    );
    expect(await valuesOf(out.bytes)).toEqual([
      ['ad', 'Baska'],
      ['kisi.soyad', 'Kaya'],
      ['secim', 'b'],
    ]);
    expect(shownText(out.bytes).map((text) => text.includes('Baska'))).toEqual([true, true]);
  });

  it('keep the options and the text style of every widget, and leave a field without a name alone', async () => {
    const group = (style: string) =>
      build(1, (doc, root) => {
        const page = doc.findPage(0);
        const parent = doc.addObject({ FT: 'Btn', Ff: 1 << 15, T: doc.newString('secim') });
        parent.put('Opt', [doc.newString(style)]);
        parent.put('DA', doc.newString(style));
        const widget = doc.addObject({
          Type: 'Annot',
          Subtype: 'Widget',
          Rect: [0, 0, 9, 9],
          Parent: parent,
        });
        parent.put('Kids', [widget]);
        const nameless = doc.addObject({ Type: 'Annot', Subtype: 'Widget', FT: 'Tx', Rect: [9, 9, 19, 19] });
        page.put('Annots', [widget, nameless]);
        root.put('AcroForm', { Fields: [parent, nameless] });
        // Something the merged file cannot keep.
        root.put('AA', { WC: { S: 'JavaScript', JS: doc.newString('0') } });
      });
    const out = await mergeDocuments(
      { bytes: group('bir'), pageCount: 1 },
      [{ name: 'b.pdf', bytes: group('iki'), pageCount: 1 }],
      0,
      run,
    );
    const read = inspect(out.bytes, (_doc, root) => {
      const fields = root.get('AcroForm', 'Fields');
      const kids = fields.get(0).get('Kids');
      return {
        fields: fields.length,
        options: [0, 1].map((at) => fields.get(0).get('Opt', at).asString()),
        styles: [0, 1].map((at) => kids.get(at).getInheritable('DA').asString()),
      };
    });
    expect(read).toEqual({ fields: 3, options: ['bir', 'iki'], styles: ['bir', 'iki'] });
    expect(keysOf(out)).toContain('op.note.compose.catalog');
  });

  it('are reported by an insert and a replacement: which share a value, stay apart or cannot be drawn', async () => {
    const donors = [
      [form({ kind: 'Btn' }), 'op.note.merge.fieldsApart'],
      [form({ text: '漢' }), 'form.note.glyphsMissing'],
    ] as const;
    const base = form({}, 2);
    for (const [bytes, warning] of donors) {
      const inserted = await insertPages(
        { source: { kind: 'document', bytes, pages: [0] }, at: 2, bytes: base, pageCount: 2 },
        run,
      );
      const replaced = await replacePages(
        { bytes: base, pageCount: 2, pages: [1], replacements: [{ name: 'b', bytes, index: 0 }] },
        run,
      );
      for (const out of [inserted, replaced]) {
        expect(
          out.report.notes.filter((entry) => entry.kind === 'warning').map((entry) => entry.key),
        ).toEqual([warning]);
        expect(keysOf(out)).toContain('op.note.compose.sharedFields');
      }
    }
  });

  it('stay apart when their kinds differ, and the report says so', async () => {
    const out = await mergeDocuments(
      { bytes: form({ text: 'Ada' }), pageCount: 1 },
      [{ name: 'b.pdf', bytes: form({ kind: 'Btn' }), pageCount: 1 }],
      0,
      run,
    );
    expect((await valuesOf(out.bytes)).filter(([name]) => name === 'ad')).toHaveLength(2);
    expect(out.report.notes.find((entry) => entry.key === 'op.note.merge.fieldsApart')?.params).toEqual({
      count: 1,
    });
  });
});
