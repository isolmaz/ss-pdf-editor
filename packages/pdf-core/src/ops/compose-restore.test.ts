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
import { arrayIn } from '../engines/mupdf-write';
import { openWithPdfjs } from '../engines/pdfjs-handle';
import { type ComposeOptions, composeDocument, mergeDocuments } from './compose';
import { joinFields } from './compose-fields';
import { entriesOf, relinkTags } from './compose-restore';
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
  readonly surname?: string;
  readonly check?: boolean;
  readonly city?: string;
  readonly cities?: readonly string[];
  /** What kind of field `ad` is. */
  readonly kind?: 'Tx' | 'Btn';
}

/**
 * Page 1 with a text field `ad`, a nested field `kisi.soyad`, a radio group `secim` (`a`, `b`),
 * a check box `onay` and a drop-down list `il`.
 */
function form(
  { text, radio, surname = 'Kaya', check, city, cities = ['Ankara', 'Izmir'], kind = 'Tx' }: FormValues,
  pages = 1,
): Uint8Array {
  return build(pages, (doc, root) => {
    const page = doc.findPage(0);
    const font = doc.addObject({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica' });
    const look = (content: string) =>
      doc.addStream(content, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 20, 20] });
    const shown = (text: string) => ({
      N: doc.addStream(`BT /Helv 12 Tf 2 6 Td (${text}) Tj ET`, {
        Type: 'XObject',
        Subtype: 'Form',
        BBox: [0, 0, 140, 20],
        Resources: { Font: { Helv: font } },
      }),
    });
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
      name.put('AP', shown(text));
    }
    // The group holds what its one member inherits.
    const person = doc.addObject({ T: doc.newString('kisi'), FT: 'Tx', V: doc.newString(surname) });
    const last = widget({ Rect: [10, 40, 150, 60], T: doc.newString('soyad'), Parent: person });
    last.put('AP', shown(surname));
    person.put('Kids', [last]);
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
    const box = widget({
      Rect: [100, 80, 120, 100],
      FT: 'Btn',
      T: doc.newString('onay'),
      AS: check === true ? 'Evet' : 'Off',
      AP: { N: { Evet: look('0 0 20 20 re f'), Off: look('') } },
    });
    if (check !== undefined) box.put('V', check ? 'Evet' : 'Off');
    const list = widget({ Rect: [10, 110, 150, 130], FT: 'Ch', Ff: 1 << 17, T: doc.newString('il') });
    list.put(
      'Opt',
      cities.map((entry) => doc.newString(entry)),
    );
    if (city !== undefined) list.put('V', doc.newString(city));
    page.put('Annots', annots);
    root.put('AcroForm', {
      Fields: [name, person, group, box, list],
      CO: [name],
      DR: { Font: { Helv: font } },
      DA: doc.newString('/Helv 0 Tf 0 g'),
    });
  });
}

/** Merge, insert or replace: every way a page of another document joins `base`, on page 2. */
const ADDITIONS = [
  [
    'a merge',
    (base: Uint8Array, added: Uint8Array) =>
      mergeDocuments({ bytes: base, pageCount: 1 }, [{ name: 'b.pdf', bytes: added, pageCount: 1 }], 0, run),
  ],
  [
    'an insert',
    (base: Uint8Array, added: Uint8Array) =>
      insertPages(
        { source: { kind: 'document', bytes: added, pages: [0] }, at: 1, bytes: base, pageCount: 1 },
        run,
      ),
  ],
  [
    'a replacement',
    async (base: Uint8Array, added: Uint8Array) => {
      const blank = build(1, () => undefined);
      const two = await insertPages(
        { source: { kind: 'document', bytes: blank, pages: [0] }, at: 1, bytes: base, pageCount: 1 },
        run,
      );
      return replacePages(
        { bytes: two.bytes, pageCount: 2, pages: [1], replacements: [{ name: 'b', bytes: added, index: 0 }] },
        run,
      );
    },
  ],
] as const;

/** `/AS` of the two radio widgets, page by page. */
function radioStates(bytes: Uint8Array): string[][] {
  return inspect(bytes, (doc) =>
    Array.from({ length: doc.countPages() }, (_unused, index) => {
      const annots = doc.findPage(index).get('Annots');
      return Array.from({ length: annots.length }, (_entry, at) => annots.get(at).get('AS'))
        .filter((state) => !state.isNull())
        .slice(0, 2)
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
  Object.fromEntries((await readFormFields(bytes)).map((field) => [field.name, field.value]));

/** The renamings a report tells of. */
const renamedIn = (outcome: Awaited<ReturnType<typeof mergeDocuments>>) =>
  outcome.report.notes.find((entry) => entry.key === 'op.note.merge.fieldsRenamed')?.params?.names;

describe('fields of one name', () => {
  it('stay one field with one value when a page is duplicated, and the chosen button shows on every copy', async () => {
    const out = await compose(form({ text: 'Ada', radio: 'b', check: true, city: 'Izmir' }), {
      sources: [{ pages: [0, 0] }],
      pageCount: 2,
    });
    expect((await readFormFields(out.bytes)).map((field) => [field.name, field.value])).toEqual([
      ['ad', 'Ada'],
      ['kisi.soyad', 'Kaya'],
      ['secim', 'b'],
      ['onay', true],
      ['il', ['Izmir']],
    ]);
    expect(radioStates(out.bytes)).toEqual([
      ['/Off', '/b'],
      ['/Off', '/b'],
    ]);
    expect(keysOf(out)).toContain('op.note.compose.sharedFields');
    expect(renamedIn(out)).toBeUndefined();
    // The calculation order names the one field that is left.
    const order = inspect(out.bytes, (_doc, root) => {
      const entries = root.get('AcroForm', 'CO');
      return [entries.length, entries.get(0).asIndirect() === root.get('AcroForm', 'Fields', 0).asIndirect()];
    });
    expect(order).toEqual([1, true]);
  });

  describe.each(ADDITIONS)('that hold other values in %s', (_name, add) => {
    it('keep every value of both documents, and the report names the new fields', async () => {
      const out = await add(
        form({ text: 'Ada Lovelace', surname: 'Bir', radio: 'a', check: true, city: 'Ankara' }),
        form({ text: 'Alan Turing', surname: 'Iki', radio: 'b', check: false, city: 'Izmir' }),
      );
      expect(await valuesOf(out.bytes)).toEqual({
        ad: 'Ada Lovelace',
        'kisi.soyad': 'Bir',
        secim: 'a',
        onay: true,
        il: ['Ankara'],
        ad_2: 'Alan Turing',
        'kisi.soyad_2': 'Iki',
        secim_2: 'b',
        onay_2: false,
        il_2: ['Izmir'],
      });
      expect(radioStates(out.bytes)).toEqual([
        ['/a', '/Off'],
        ['/Off', '/b'],
      ]);
      const [first = '', second = ''] = shownText(out.bytes);
      expect([first.includes('Ada Lovelace'), first.includes('Bir')]).toEqual([true, true]);
      expect([second.includes('Alan Turing'), second.includes('Iki')]).toEqual([true, true]);
      expect(renamedIn(out)).toBe(
        'ad → ad_2, secim → secim_2, onay → onay_2, il → il_2, kisi.soyad → kisi.soyad_2',
      );
      // Both calculated fields stay in the calculation order.
      const order = inspect(out.bytes, (_doc, root) =>
        [0, 1].map((at) => root.get('AcroForm', 'CO', at).get('T').asString()),
      );
      expect(order).toEqual(['ad', 'ad_2']);
    });

    it('leave a blank form blank, on either side', async () => {
      const filled = form({ text: 'Dolu', radio: 'b', check: true, city: 'Izmir' });
      const values = { text: 'Dolu', secim: 'b' };
      const blankFirst = await valuesOf((await add(form({}), filled)).bytes);
      expect(blankFirst).toMatchObject({ ad: null, ad_2: values.text, secim: null, secim_2: values.secim });
      expect(blankFirst).toMatchObject({ onay: false, onay_2: true, il: [], il_2: ['Izmir'] });
      const blankSecond = await valuesOf((await add(filled, form({}))).bytes);
      expect(blankSecond).toMatchObject({ ad: values.text, ad_2: null, secim: values.secim, secim_2: null });
      expect(blankSecond).toMatchObject({ onay: true, onay_2: false, il: ['Izmir'], il_2: [] });
    });

    it('become one field where one has an empty value and the other has none', async () => {
      const out = await add(form({ text: '' }), form({}));
      expect(Object.keys(await valuesOf(out.bytes))).toEqual(['ad', 'kisi.soyad', 'secim', 'onay', 'il']);
      expect(renamedIn(out)).toBeUndefined();
    });

    it('become one field where the values are the same', async () => {
      const filled = form({ text: 'Ada', radio: 'b', check: true, city: 'Izmir' });
      const out = await add(filled, filled);
      expect(Object.keys(await valuesOf(out.bytes))).toEqual(['ad', 'kisi.soyad', 'secim', 'onay', 'il']);
      expect(renamedIn(out)).toBeUndefined();
      expect(keysOf(out).some((key) => key.endsWith('sharedFields'))).toBe(true);
      expect(radioStates(out.bytes)).toEqual([
        ['/Off', '/b'],
        ['/Off', '/b'],
      ]);
    });

    it('stay apart when their kinds or their choices differ', async () => {
      const out = await add(form({ text: 'Ada' }), form({ kind: 'Btn', cities: ['Van', 'Mus'] }));
      const fields = await readFormFields(out.bytes);
      const of = (name: string) => fields.find((field) => field.name === name);
      expect([of('ad')?.kind, of('ad_2')?.kind]).toEqual(['text', 'checkbox']);
      expect([of('il')?.options, of('il_2')?.options]).toEqual([
        ['Ankara', 'Izmir'],
        ['Van', 'Mus'],
      ]);
    });
  });

  it('of two added documents become one where those agree, under a name nobody else has', async () => {
    const taken = build(1, (doc, root) => {
      const field = doc.addObject({
        Type: 'Annot',
        Subtype: 'Widget',
        FT: 'Tx',
        Rect: [0, 0, 9, 9],
        T: doc.newString('ad_2'),
        V: doc.newString('Baskasi'),
      });
      doc.findPage(0).put('Annots', [field]);
      root.put('AcroForm', { Fields: [field] });
    });
    const added = form({ text: 'Alan', surname: 'Iki' });
    const out = await mergeDocuments(
      { bytes: form({ text: 'Ada', surname: 'Bir' }), pageCount: 1 },
      [added, added, taken].map((bytes, index) => ({ name: `${index}.pdf`, bytes, pageCount: 1 })),
      0,
      run,
    );
    const values = await valuesOf(out.bytes);
    expect(values).toMatchObject({ ad: 'Ada', ad_3: 'Alan', ad_2: 'Baskasi' });
    expect(values).toMatchObject({ 'kisi.soyad': 'Bir', 'kisi.soyad_2': 'Iki' });
    expect(Object.keys(values)).toHaveLength(8);
  });

  it('names at most ten renamed fields', async () => {
    const many = (value: string) =>
      build(1, (doc, root) => {
        const fields = Array.from({ length: 12 }, (_unused, index) =>
          doc.addObject({
            Type: 'Annot',
            Subtype: 'Widget',
            FT: 'Tx',
            Rect: [0, 0, 9, 9],
            T: doc.newString(`f${index}`),
            V: doc.newString(value),
          }),
        );
        doc.findPage(0).put('Annots', fields);
        root.put('AcroForm', { Fields: fields });
      });
    const out = await ADDITIONS[0][1](many('x'), many('y'));
    expect(String(renamedIn(out)).split(', ')).toHaveLength(11);
    expect(String(renamedIn(out)).endsWith(', …')).toBe(true);
  });

  it('calculate from the fields of their own document', async () => {
    const sum = (first: string, total: string, asStream: boolean) =>
      build(1, (doc, root) => {
        const page = doc.findPage(0);
        const field = (name: string, value: string) =>
          doc.addObject({
            Type: 'Annot',
            Subtype: 'Widget',
            FT: 'Tx',
            Rect: [0, 0, 50, 20],
            T: doc.newString(name),
            V: doc.newString(value),
          });
        const script = `AFSimple_Calculate("SUM", new Array ("a", 'b', "x, a"));`;
        const [a, b, result] = [field('a', first), field('b', '2'), field('toplam', total)];
        const action = doc.addObject({
          S: 'JavaScript',
          JS: asStream ? doc.addStream(script, {}) : doc.newString(script),
        });
        // A chain of actions that comes back to its start.
        action.put('Next', action);
        result?.put('AA', { C: action });
        page.put('Annots', [a, b, result]);
        root.put('AcroForm', { Fields: [a, b, result], CO: [result] });
      });
    for (const asStream of [false, true]) {
      const out = await ADDITIONS[0][1](sum('1', '3', false), sum('10', '3', asStream));
      const read = inspect(out.bytes, (_doc, root) => {
        const order = root.get('AcroForm', 'CO');
        return Array.from({ length: order.length }, (_unused, at) => {
          const script = order.get(at).get('AA', 'C', 'JS');
          return [order.get(at).get('T').asString(), script.isStream() ? 'stream' : script.asString()];
        });
      });
      // The two sums are equal, but each is worked out from its own fields.
      expect(read).toEqual([
        ['toplam', `AFSimple_Calculate("SUM", new Array ("a", 'b', "x, a"));`],
        ['toplam_2', `AFSimple_Calculate("SUM", new Array ("a_2", 'b', "x, a_2"));`],
      ]);
      expect(await valuesOf(out.bytes)).toEqual({ a: '1', b: '2', toplam: '3', a_2: '10', toplam_2: '3' });
    }
  });

  describe('that a script adds up by the name of their group', () => {
    /** `satir.a` on page 1 and `satir.b` on page 2, with their sum on page 1. */
    const sum = (a: string, b: string) =>
      build(2, (doc, root) => {
        const field = (page: number, name: string, value: string, extra: object) => {
          const widget = doc.addObject({
            Type: 'Annot',
            Subtype: 'Widget',
            FT: 'Tx',
            Rect: [0, 0, 50, 20],
            T: doc.newString(name),
            V: doc.newString(value),
            ...extra,
          });
          arrayIn(doc, doc.findPage(page), 'Annots').push(widget);
          return widget;
        };
        const group = doc.addObject({ T: doc.newString('satir') });
        group.put('Kids', [field(0, 'a', a, { Parent: group }), field(1, 'b', b, { Parent: group })]);
        const script = doc.newString('AFSimple_Calculate("SUM", "satir");');
        const total = field(0, 'toplam', '3', { AA: { C: { S: 'JavaScript', JS: script } } });
        root.put('AcroForm', { Fields: [group, total], CO: [total] });
      });
    const merge = (base: Uint8Array, added: Uint8Array) =>
      mergeDocuments({ bytes: base, pageCount: 2 }, [{ name: 'b.pdf', bytes: added, pageCount: 2 }], 1, run);
    /** The group each sum of the calculation order adds up. */
    const sums = (bytes: Uint8Array) =>
      inspect(bytes, (_doc, root) =>
        entriesOf(root.get('AcroForm', 'CO')).map((total) => [
          total.get('T').asString(),
          total.get('AA', 'C', 'JS').asString(),
        ]),
      );

    it('keep a group for each document, so no sum counts the other one', async () => {
      const out = await merge(sum('1', '2'), sum('2', '1'));
      expect(await valuesOf(out.bytes)).toEqual({
        'satir.a': '1',
        'satir.b': '2',
        toplam: '3',
        'satir_2.a': '2',
        'satir_2.b': '1',
        toplam_2: '3',
      });
      expect(sums(out.bytes)).toEqual([
        ['toplam', 'AFSimple_Calculate("SUM", "satir");'],
        ['toplam_2', 'AFSimple_Calculate("SUM", "satir_2");'],
      ]);
      expect(renamedIn(out)).toBe('toplam → toplam_2, satir.a → satir_2.a, satir.b → satir_2.b');
    });

    it('share the group when it holds the same in both documents', async () => {
      const out = await merge(sum('1', '2'), sum('1', '2'));
      expect(await valuesOf(out.bytes)).toEqual({ 'satir.a': '1', 'satir.b': '2', toplam: '3' });
      expect(sums(out.bytes)).toEqual([['toplam', 'AFSimple_Calculate("SUM", "satir");']]);
    });

    it('stay one group when only one of its pages is duplicated', async () => {
      const out = await compose(sum('1', '2'), { sources: [{ pages: [0, 0, 1] }], pageCount: 3 });
      expect(await valuesOf(out.bytes)).toEqual({ 'satir.a': '1', 'satir.b': '2', toplam: '3' });
      expect(renamedIn(out)).toBeUndefined();
    });
  });

  describe('that differ in a setting', () => {
    const field = (settings: { Ff?: number; MaxLen?: number; DV?: string }) =>
      build(1, (doc, root) => {
        const { DV, ...rest } = settings;
        const widget = doc.addObject({
          Type: 'Annot',
          Subtype: 'Widget',
          FT: 'Tx',
          Rect: [0, 0, 50, 20],
          T: doc.newString('ad'),
          V: doc.newString('Ada'),
          ...rest,
        });
        if (DV !== undefined) widget.put('DV', doc.newString(DV));
        doc.findPage(0).put('Annots', [widget]);
        root.put('AcroForm', { Fields: [widget] });
      });
    const settingsOf = (bytes: Uint8Array) =>
      inspect(bytes, (_doc, root) =>
        entriesOf(root.get('AcroForm', 'Fields')).map((entry) =>
          ['T', 'Ff', 'MaxLen', 'DV'].map((key) => String(entry.get(key))),
        ),
      );

    it.each([
      ['read-only', { Ff: 1 << 0 }, ['1', 'null', 'null']],
      ['required', { Ff: 1 << 1 }, ['2', 'null', 'null']],
      ['multiline', { Ff: 1 << 12 }, ['4096', 'null', 'null']],
      ['password', { Ff: 1 << 13 }, ['8192', 'null', 'null']],
      ['comb', { Ff: 1 << 24, MaxLen: 5 }, ['16777216', '5', 'null']],
      ['maximum length', { MaxLen: 5 }, ['null', '5', 'null']],
      ['default value', { DV: 'Yok' }, ['null', 'null', '(Yok)']],
    ])('keep it when it shows or limits what is typed: %s', async (_name, settings, kept) => {
      const out = await ADDITIONS[0][1](field({}), field(settings));
      expect(settingsOf(out.bytes)).toEqual([
        ['(ad)', 'null', 'null', 'null'],
        ['(ad_2)', ...kept],
      ]);
      expect(renamedIn(out)).toBe('ad → ad_2');
    });

    it.each([
      ['left out of an export', 1 << 2],
      ['not spell-checked', 1 << 22],
    ])('become one when nobody sees it: %s', async (_name, Ff) => {
      const out = await ADDITIONS[0][1](field({}), field({ Ff }));
      expect(await valuesOf(out.bytes)).toEqual({ ad: 'Ada' });
      expect(renamedIn(out)).toBeUndefined();
    });
  });

  it('stay apart from a group of the same name, whichever comes first', async () => {
    const field = (dress: (doc: PDFDocument, widget: PDFObject) => PDFObject) =>
      build(1, (doc, root) => {
        const widget = doc.addObject({ Type: 'Annot', Subtype: 'Widget', FT: 'Tx', Rect: [0, 0, 50, 20] });
        doc.findPage(0).put('Annots', [widget]);
        root.put('AcroForm', { Fields: [dress(doc, widget)] });
      });
    const single = field((doc, widget) => {
      widget.put('T', doc.newString('kisi'));
      widget.put('V', doc.newString('tek'));
      return widget;
    });
    const group = field((doc, widget) => {
      const parent = doc.addObject({ T: doc.newString('kisi'), Kids: [widget] });
      widget.put('T', doc.newString('ad'));
      widget.put('V', doc.newString('grup'));
      widget.put('Parent', parent);
      return parent;
    });
    const singleFirst = await ADDITIONS[0][1](single, group);
    expect(await valuesOf(singleFirst.bytes)).toEqual({ kisi: 'tek', 'kisi_2.ad': 'grup' });
    expect(renamedIn(singleFirst)).toBe('kisi.ad → kisi_2.ad');
    const groupFirst = await ADDITIONS[0][1](group, single);
    expect(await valuesOf(groupFirst.bytes)).toEqual({ 'kisi.ad': 'grup', kisi_2: 'tek' });
  });

  it.each([
    [
      'UTF-16',
      (text: string) => [
        0xfe,
        0xff,
        ...[...text].flatMap((c) => [c.charCodeAt(0) >> 8, c.charCodeAt(0) & 255]),
      ],
    ],
    ['Latin', (text: string) => [...text].map((c) => c.charCodeAt(0))],
  ])('are followed by a script in a %s stream', async (_name, encode) => {
    const source = (value: string) =>
      build(1, (doc, root) => {
        const script = doc.addStream(new Uint8Array(encode(`getField('ad').value = 'Müller'; // it's`)), {});
        const widget = doc.addObject({
          Type: 'Annot',
          Subtype: 'Widget',
          FT: 'Tx',
          Rect: [0, 0, 50, 20],
          T: doc.newString('ad'),
          V: doc.newString(value),
          AA: { V: { S: 'JavaScript', JS: script } },
        });
        doc.findPage(0).put('Annots', [widget]);
        root.put('AcroForm', { Fields: [widget] });
      });
    const out = await ADDITIONS[0][1](source('x'), source('y'));
    const script = inspect(out.bytes, (_doc, root) =>
      root.get('AcroForm', 'Fields', 1, 'AA', 'V', 'JS').asString(),
    );
    expect(script).toBe(`getField('ad_2').value = 'Müller'; // it's`);
  });

  it('are reset and hidden by the buttons of their own document', async () => {
    const source = (value: string) =>
      build(1, (doc, root) => {
        const field = (name: string, extra: object) =>
          doc.addObject({
            Type: 'Annot',
            Subtype: 'Widget',
            Rect: [0, 0, 50, 20],
            T: doc.newString(name),
            ...extra,
          });
        const text = field('ad', { FT: 'Tx', V: doc.newString(value) });
        const other = field('not', { FT: 'Tx' });
        const button = field(`temizle ${value}`, {
          FT: 'Btn',
          Ff: 1 << 16,
          A: {
            S: 'ResetForm',
            Fields: [doc.newString('ad'), doc.newString('yok'), other],
            Next: [{ S: 'Hide', T: doc.newString('ad') }],
          },
        });
        doc.findPage(0).put('Annots', [text, button, other]);
        root.put('AcroForm', { Fields: [text, button, other] });
      });
    const out = await ADDITIONS[0][1](source('x'), source('y'));
    const targets = inspect(out.bytes, (doc) =>
      [0, 1].map((page) => {
        const action = doc.findPage(page).get('Annots', 1, 'A');
        const reset = action.get('Fields');
        return [reset.get(0).asString(), reset.get(1).asString(), action.get('Next', 0, 'T').asString()];
      }),
    );
    expect(targets).toEqual([
      ['ad', 'yok', 'ad'],
      ['ad_2', 'yok', 'ad_2'],
    ]);
  });

  it('keep their scripts on the field, and the actions of a widget on the widget', async () => {
    const source = build(1, (doc, root) => {
      const run = (code: string) => ({ S: 'JavaScript', JS: doc.newString(code) });
      const field = doc.addObject({
        Type: 'Annot',
        Subtype: 'Widget',
        FT: 'Tx',
        Rect: [0, 0, 50, 20],
        T: doc.newString('tarih'),
        AA: { F: run('AFDate_FormatEx("dd.mm.yyyy")'), E: run('1') },
      });
      doc.findPage(0).put('Annots', [field]);
      root.put('AcroForm', { Fields: [field] });
    });
    const out = await compose(source, { sources: [{ pages: [0, 0] }], pageCount: 2 });
    const read = inspect(out.bytes, (_doc, root) => {
      const field = root.get('AcroForm', 'Fields', 0);
      const has = (owner: PDFObject, trigger: string) => !owner.get('AA', trigger).isNull();
      const widget = field.get('Kids', 0);
      return [has(field, 'F'), has(field, 'E'), has(widget, 'F'), has(widget, 'E')];
    });
    expect(read).toEqual([true, false, false, true]);
  });

  it('keep the options and the text style of every widget, and leave a field without a name alone', async () => {
    const group = (style: string) =>
      build(1, (doc, root) => {
        const page = doc.findPage(0);
        const parent = doc.addObject({ FT: 'Btn', Ff: 1 << 15, T: doc.newString('secim') });
        parent.put('Opt', [doc.newString('bir')]);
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
    const out = await ADDITIONS[0][1](group('kirmizi'), group('mavi'));
    const read = inspect(out.bytes, (_doc, root) => {
      const fields = root.get('AcroForm', 'Fields');
      const kids = fields.get(0).get('Kids');
      return {
        fields: fields.length,
        options: [0, 1].map((at) => fields.get(0).get('Opt', at).asString()),
        styles: [0, 1].map((at) => kids.get(at).getInheritable('DA').asString()),
      };
    });
    expect(read).toEqual({ fields: 3, options: ['bir', 'bir'], styles: ['kirmizi', 'mavi'] });
    expect(keysOf(out)).toContain('op.note.compose.catalog');
  });

  it('need no font file to be joined or renamed', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('offline');
    });
    for (const [, add] of ADDITIONS) {
      const out = await add(form({ text: 'Şule' }), form({ text: 'Işık' }));
      expect(await valuesOf(out.bytes)).toMatchObject({ ad: 'Şule', ad_2: 'Işık' });
    }
  });
});

describe('a field tree nobody should have written', () => {
  /** Several hundred fields, twins in one document, a loop, and values of unusual types. */
  const odd = (value: string) => {
    const doc = new PDFDocument();
    for (let page = 0; page < 2; page += 1) doc.insertPage(-1, doc.addPage([0, 0, 200, 200], 0, {}, ''));
    const root = doc.getTrailer().get('Root');
    const field = (name: string, extra: object) =>
      doc.addObject({
        Type: 'Annot',
        Subtype: 'Widget',
        FT: 'Tx',
        Rect: [0, 0, 9, 9],
        T: doc.newString(name),
        ...extra,
      });
    const twins = ['bir', 'iki'].map((text) => field('ikiz', { V: doc.newString(text) }));
    const stream = field('akis', { V: doc.addStream(value, {}) });
    const deep = field('derin', { FT: 'Ch', Opt: [[[[doc.newString('x')]]]] });
    const loop = doc.addObject({ T: doc.newString('dongu'), V: doc.newString('grup') });
    const own = field('kendi', { V: doc.newString(value), Parent: loop });
    loop.put('Kids', [own, loop]);
    const many = Array.from({ length: 600 }, (_unused, index) => field(`f${index}`, {}));
    doc.findPage(0).put('Annots', [...twins, stream, deep, own, ...many]);
    const unseen = field('sayfasiz', { V: doc.newString(value) });
    const fields = doc.newArray();
    for (const entry of [...twins, stream, deep, loop, ...many, unseen]) fields.push(entry);
    fields.push(7);
    root.put('AcroForm', { Fields: fields });
    return doc;
  };
  const join = (doc: PDFDocument, sources: readonly number[]) =>
    joinFields(
      doc,
      [doc.findPage(0), doc.findPage(1)],
      sources.map((source, position) => ({ source, position })),
      run,
    );

  it('keeps every value and ends', async () => {
    const doc = odd('deger');
    const { joined, renamed } = await join(doc, [0, 0]);
    expect({ joined, renamed }).toEqual({ joined: 0, renamed: ['ikiz → ikiz_2'] });
    const values = await valuesOf(new Uint8Array(doc.saveToBuffer('').asUint8Array()));
    expect(values).toMatchObject({ ikiz: 'bir', ikiz_2: 'iki', 'dongu.kendi': 'deger', sayfasiz: 'deger' });
    doc.destroy();
  });

  it('reads every field written in place, as the field of no document in particular', async () => {
    const doc = new PDFDocument();
    for (let page = 0; page < 2; page += 1) doc.insertPage(-1, doc.addPage([0, 0, 200, 200], 0, {}, ''));
    const twins = ['bir', 'iki'].map((text) =>
      doc.addObject({
        Type: 'Annot',
        Subtype: 'Widget',
        FT: 'Tx',
        T: doc.newString('ad'),
        V: doc.newString(text),
      }),
    );
    const direct = (value: string) => ({
      FT: 'Tx',
      T: doc.newString('toplam'),
      V: doc.newString(value),
      AA: { C: { S: 'JavaScript', JS: doc.newString('getField("ad").value') } },
    });
    doc.findPage(0).put('Annots', [twins[0]]);
    doc.findPage(1).put('Annots', [twins[1], { Type: 'Annot', Subtype: 'Link', Rect: [0, 0, 9, 9] }]);
    doc
      .getTrailer()
      .get('Root')
      .put('AcroForm', { Fields: [...twins, direct('1'), direct('2')] });
    const { renamed } = await join(doc, [0, 1]);
    expect(renamed).toEqual(['ad → ad_2', 'toplam → toplam_2']);
    // The two `ad` come first.
    const fields = doc.getTrailer().get('Root', 'AcroForm', 'Fields');
    const scripts = [2, 3].map((at) => fields.get(at).get('AA', 'C', 'JS').asString());
    // No page says which `ad` they mean, so they mean the one that keeps the name.
    expect(scripts).toEqual(['getField("ad").value', 'getField("ad").value']);
    doc.destroy();
  });

  it('keeps every value and ends when it stands in the form twice', async () => {
    const doc = odd('deger');
    const second = odd('baska');
    const graft = doc.newGraftMap();
    doc.findPage(1).put('Annots', graft.graftObject(second.findPage(0).get('Annots')));
    const fields = doc.getTrailer().get('Root', 'AcroForm', 'Fields');
    const added = graft.graftObject(second.getTrailer().get('Root', 'AcroForm', 'Fields'));
    for (let at = 0; at < added.length; at += 1) fields.push(added.get(at));
    const { joined, renamed } = await join(doc, [0, 1]);
    // The 600 blank fields, `derin` and the two twins.
    expect(joined).toBe(603);
    expect(renamed).toEqual([
      'ikiz → ikiz_2',
      'akis → akis_2',
      'sayfasiz → sayfasiz_2',
      'dongu.kendi → dongu.kendi_2',
    ]);
    second.destroy();
    doc.destroy();
  });
});

it('finds a layer behind more than a thousand objects', async () => {
  const source = build(1, (doc, root) => {
    const layer = doc.addObject({ Type: 'OCG', Name: doc.newString('Gizli') });
    const images = doc.newDictionary();
    for (let index = 0; index < 1100; index += 1) {
      images.put(
        `X${index}`,
        doc.addStream('', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 1, 1], OC: layer }),
      );
    }
    doc.findPage(0).put('Resources', { XObject: images });
    root.put('OCProperties', { OCGs: [layer], D: { OFF: [layer] } });
  });
  const out = await compose(source, { sources: [{ pages: [0, 0] }], pageCount: 2 });
  const strangers = inspect(out.bytes, (doc, root) => {
    const layer = root.get('OCProperties', 'OCGs', 0).asIndirect();
    return [0, 1].map((page) => {
      let found = 0;
      doc
        .findPage(page)
        .get('Resources', 'XObject')
        .forEach((entry) => {
          if (entry.get('OC').asIndirect() !== layer) found += 1;
        });
      return found;
    });
  });
  expect(strangers).toEqual([0, 0]);
});

describe('a tag tree nobody should have written', () => {
  const composeTags = (dress: (doc: PDFDocument, tree: PDFObject, page: PDFObject) => void) =>
    compose(
      build(1, (doc, root) => {
        const tree = doc.addObject({ Type: 'StructTreeRoot' });
        dress(doc, tree, doc.findPage(0));
        root.put('StructTreeRoot', tree);
      }),
      { sources: [{ pages: [0], rotations: { 0: 90 } }], pageCount: 1 },
    );

  it('does not grow the file by the number of a content item', async () => {
    const out = await composeTags((doc, tree, page) => {
      const element = doc.addObject({ Type: 'StructElem', S: 'P', P: tree, Pg: page });
      element.put('K', [0, 5, -1, 1.5, 3_000_000, { Type: 'MCR', Pg: page, MCID: doc.newName('x') }]);
      tree.put('K', [element]);
    });
    expect(out.bytes.length).toBeLessThan(50_000);
    const items = inspect(out.bytes, (_doc, root) => {
      const list = root.get('StructTreeRoot', 'ParentTree', 'Nums', 1);
      return Array.from({ length: list.length }, (_unused, at) => !list.get(at).isNull());
    });
    expect(items).toEqual([true, false, false, false, false, true]);
  });

  it('ties the content of every element that is written in place to its element', async () => {
    const out = await composeTags((doc, tree, page) => {
      // pdf.js makes every element an object of its own, except below an object of a type it does not know.
      const group = doc.addObject({
        Type: 'Group',
        Pg: page,
        K: [0, 1].map((item) => ({ Type: 'StructElem', S: `H${item + 1}`, Pg: page, K: [item] })),
      });
      tree.put('K', [doc.addObject({ Type: 'StructElem', S: 'Sect', P: tree, Pg: page, K: [group] })]);
    });
    const roles = inspect(out.bytes, (_doc, root) => {
      const list = root.get('StructTreeRoot', 'ParentTree', 'Nums', 1);
      return Array.from({ length: list.length }, (_unused, at) => String(list.get(at).get('S')));
    });
    expect(roles).toEqual(['/H1', '/H2']);
  });

  it('ends when an element contains itself, or an object that is not there', async () => {
    const out = await composeTags((doc, tree, page) => {
      const element = doc.addObject({ Type: 'StructElem', S: 'P', P: tree, Pg: page });
      const circle = doc.addObject({ Type: 'Circle', Pg: page });
      circle.put('K', [circle, circle, 1]);
      const missing = doc.addObject({ Type: 'OBJR', Pg: page });
      element.put('K', [0, circle, missing]);
      tree.put('K', [element]);
    });
    expect(inspect(out.bytes, (doc) => doc.countPages())).toBe(1);
  });

  it('ends when the names of the attachments lead back to themselves', async () => {
    const source = build(1, (doc, root) => {
      const circle = doc.addObject({ Names: [doc.newString('a'), doc.addObject({ Type: 'Filespec' })] });
      circle.put('Kids', [circle, circle]);
      root.put('Names', { EmbeddedFiles: circle });
    });
    const out = await ADDITIONS[1][1](
      build(1, () => undefined),
      source,
    );
    expect(inspect(out.bytes, (doc) => doc.countPages())).toBe(2);
  });

  it('can be cancelled while it is read', async () => {
    const source = build(1, (doc, root) => {
      const tree = doc.addObject({ Type: 'StructTreeRoot' });
      const element = doc.addObject({ Type: 'StructElem', S: 'P', P: tree, Pg: doc.findPage(0) });
      element.put(
        'K',
        Array.from({ length: 5000 }, (_unused, item) => item),
      );
      tree.put('K', [element]);
      root.put('StructTreeRoot', tree);
    });
    const doc = PDFDocument.openDocument(source, 'application/pdf').asPDF() as PDFDocument;
    const controller = new AbortController();
    // The walk over the objects takes one turn, so the second one is in the tree.
    setTimeout(() => setTimeout(() => controller.abort(), 0), 0);
    await expect(relinkTags(doc, { signal: controller.signal })).rejects.toThrow(
      expect.objectContaining({ name: 'AbortError' }),
    );
    doc.destroy();
  });
});
