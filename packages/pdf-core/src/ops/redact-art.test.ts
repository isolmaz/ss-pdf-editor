/**
 * Drawing under a redaction mark, against the real MuPDF engine and judged by what the produced page
 * shows: everything outside the mark looks as before, nothing is drawn under it, and no
 * corner of a path is left there for someone who reads the file instead of looking at it.
 */

import type { PDFDocument } from 'mupdf';
import { describe, expect, it } from 'vitest';
import { type RedactOptions, redactDocument } from './redact';
import {
  build,
  decompressed,
  drawOnPage,
  groupForm,
  inProduced,
  mark,
  pageTexts,
  softMaskState,
  TWO_LINES,
  tilingPattern,
} from './redact.fixtures';
import { changes, drawImage, imageObject, pathCorners } from './redact-art.fixtures';
import { settleForms } from './redact-state';

const run = { signal: new AbortController().signal };

const ERASE: Omit<RedactOptions, 'marks'> = {
  imageMethod: 2,
  textMethod: 0,
  cleanMetadata: false,
  cleanAttachments: false,
};

/** On the rendered page x 120–160, y 340–370; in user space y 130–160. */
const MARK = mark([120, 340, 160, 370]);

const AXIAL = {
  ShadingType: 2,
  ColorSpace: 'DeviceRGB',
  Coords: [0, 0, 400, 0],
  Function: { FunctionType: 2, Domain: [0, 1], C0: [1, 0, 0], C1: [0, 0, 1], N: 1 },
  Extend: [true, true],
};

/** A one-triangle mesh; what matters is its type. */
const mesh = (doc: PDFDocument) =>
  doc.addStream(Uint8Array.from([0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 255, 0, 0, 0, 255, 0, 0, 255]), {
    ShadingType: 4,
    ColorSpace: 'DeviceRGB',
    BitsPerCoordinate: 8,
    BitsPerComponent: 8,
    BitsPerFlag: 8,
    Decode: [100, 300, 100, 300, 0, 1, 0, 1, 0, 1],
  });

/** A form that lists itself among its resources. */
function ownResource(doc: PDFDocument) {
  const form = groupForm(doc, '', { XObject: {} });
  form.get('Resources').get('XObject').put('Self', form);
  return form;
}

async function redactDrawing(
  content: string,
  resources: (doc: PDFDocument) => Record<string, Record<string, unknown>> = () => ({}),
  lineWidth = 0,
) {
  const source = await build([TWO_LINES], (doc) => drawOnPage(doc, content, resources(doc)));
  const outcome = await redactDocument(source, { ...ERASE, marks: [MARK] }, run);
  const [x0, y0, x1, y1] = MARK.rect;
  const cornersUnder = (await pathCorners(outcome.bytes)).filter(
    ([x, y]) => x > x0 + 0.01 && x < x1 - 0.01 && y > y0 + 0.01 && y < y1 - 0.01,
  );
  return {
    source,
    outcome,
    cornersUnder,
    keys: outcome.report.notes.map((entry) => entry.key),
    // A line ends where its ink would reach the mark: up to half its width before it, on a slant more.
    ...(await changes(source, outcome.bytes, MARK.rect, { margin: 1 + lineWidth })),
  };
}

const CLEAN = { outside: 0, inkUnder: 0, cornersUnder: [] };

describe('redactDocument: lines and shapes under a mark', () => {
  it.each<[string, string, number?]>([
    [
      'a table drawn as one path',
      '1 w 100 100 200 100 re 100 145 m 300 145 l 140 100 m 140 200 l 200 100 m 200 200 l S',
    ],
    ['the background of the page', '0.8 0.9 1 rg 0 0 400 500 re f'],
    ['a frame with a hole, filled by the even-odd rule', '0 0.5 0 rg 90 90 200 200 re 130 100 100 45 re f*'],
    ['a filled and outlined box', '1 0 0 rg 0 0 1 RG 4 w 130 120 100 100 re B', 4],
    ['a filled and outlined box, even-odd', '1 0 0 rg 0 0 1 RG 4 w 130 120 100 100 re B*', 4],
    ['a triangle closed by its operator', '1 0 0 rg 4 w 100 100 m 300 100 l 140 200 l b', 4],
    ['a triangle closed by its operator, even-odd', '1 0 0 rg 4 w 100 100 m 300 100 l 140 200 l b*', 4],
    ['an outline closed by its operator', '4 w 100 100 m 300 100 l 140 200 l s', 4],
    ['a closed outline that starts under the mark', '4 w 140 145 m 300 145 l 300 250 l h S', 4],
    ['curves', '3 w 90 145 m 110 250 150 50 250 150 c 260 200 250 220 v 240 150 100 140 y S', 3],
    ['a filled curve', '0.5 0 0.5 rg 100 110 m 100 200 220 200 220 110 c f'],
    ['the older spelling of fill', '0 0 1 rg 100 100 200 100 re F'],
    ['a line that goes on after a closed box', '2 w 100 145 10 10 re 300 145 l S'],
    ['a line that goes on after a closing operator', '2 w 100 145 m 100 300 l h 300 145 l S'],
    ['a thick line that runs next to the mark', '20 w 100 125 m 300 125 l S', 20],
    ['a line as thick as its graphics state says', '/GS gs 100 125 m 300 125 l S', 20],
    ['a turned and scaled drawing', 'q 0.7 0.7 -0.7 0.7 140 100 cm 5 w 0 0 100 20 re S 0 30 60 10 re f Q', 5],
    ['a shape that only its clip lets show', 'q 100 100 100 100 re W n 0 1 0 rg 0 0 400 500 re f Q'],
    ['a clip with an edge under the mark', 'q 130 100 100 50 re W* n 0 1 0 rg 0 0 400 500 re f Q'],
    ['a shape that is painted and clips', 'q 0 1 0 rg 130 100 100 50 re W f 1 0 0 rg 200 90 300 30 re f Q'],
    ['a clip wholly under the mark', 'q 130 140 10 10 re W n 0 1 0 rg 0 0 400 500 re f Q'],
    [
      'a shape next to the mark in the same box',
      '0 0 1 rg 100 100 m 300 100 l 300 110 l 110 110 l 110 300 l 100 300 l f',
    ],
    [
      'a shape under a matrix without area',
      'q 0 0 0 0 140 145 cm 1 0 0 1 0 0 cm 5 w 0 0 10 10 re B Q 10 10 5 5 re f',
    ],
  ])('keeps all of it outside the mark and none under it: %s', async (_label, content, lineWidth) => {
    const states = (doc: PDFDocument) => ({
      ExtGState: { GS: doc.addObject({ Type: 'ExtGState', LW: 20 }) },
    });
    const result = await redactDrawing(content, states, lineWidth);
    expect(result).toMatchObject(CLEAN);
    expect(result.keys).toContain('op.note.redact.verified');
    expect(await pageTexts(result.outcome.bytes)).toEqual(['Public line Secret 4711']);
  });

  it('keeps a table when the marked cell has text in it', async () => {
    const grid = '1 w 40 280 300 40 re 120 280 m 120 320 l 40 300 m 340 300 l S';
    const source = await build([TWO_LINES], (doc) => drawOnPage(doc, grid, {}));
    const cell = mark([45, 185, 130, 210]);
    const outcome = await redactDocument(source, { ...ERASE, marks: [cell] }, run);
    expect(await pageTexts(outcome.bytes)).toEqual(['Public line']);
    expect(await changes(source, outcome.bytes, cell.rect)).toEqual({ outside: 0, inkUnder: 0 });
  });

  it('cuts one drawing for several marks', async () => {
    const source = await build([TWO_LINES], (doc) =>
      drawOnPage(doc, '0.9 g 90 90 220 220 re f 0 G 3 w 90 145 m 310 145 l S', {}),
    );
    const other = mark([200, 345, 240, 365]);
    const outcome = await redactDocument(source, { ...ERASE, marks: [MARK, other] }, run);
    const [first, second] = [
      await changes(source, outcome.bytes, MARK.rect),
      await changes(source, outcome.bytes, other.rect),
    ];
    expect([first.inkUnder, second.inkUnder]).toEqual([0, 0]);
    // Between the marks the line is still there.
    expect(
      (await pathCorners(outcome.bytes)).some(([x, y]) => x > 159 && x < 201 && Math.abs(y - 355) < 0.1),
    ).toBe(true);
  });

  it('cuts the drawing of a form where the page places it, and not where it places it again', async () => {
    const result = await redactDrawing(
      'q 1 0 0 1 100 100 cm /Fm Do Q q 1 0 0 1 100 300 cm /Fm Do Q /Open Do /Moved Do',
      (doc) => {
        const form = groupForm(doc, '0 0.6 0 rg 0 40 150 10 re f /In Do', {
          XObject: { In: groupForm(doc, '2 w 0 45 m 200 45 l S', {}) },
        });
        const open = doc.addStream('1 0 0 rg 100 150 100 5 re f', { Type: 'XObject', Subtype: 'Form' });
        const moved = groupForm(doc, '0 0 1 rg 0 0 100 5 re f', {});
        moved.put('Matrix', [1, 0, 0, 1, 100, 135]);
        return { XObject: { Fm: form, Open: open, Moved: moved } };
      },
    );
    expect(result).toMatchObject(CLEAN);
  });

  it('reads the colour that follows a pattern as a colour', async () => {
    const separation = (doc: PDFDocument) =>
      doc.addObject([
        doc.newName('Separation'),
        doc.newName('Spot'),
        doc.newName('DeviceRGB'),
        { FunctionType: 2, Domain: [0, 1], C0: [1, 1, 1], C1: [1, 0, 0], N: 1 },
      ] as never);
    const result = await redactDrawing(
      '/Pattern cs /P scn 200 50 20 20 re f /Spot cs 0.8 scn 100 100 200 100 re f',
      (doc) => ({
        ColorSpace: { Spot: separation(doc) },
        Pattern: { P: tilingPattern(doc, drawImage('Im', 0, 0, 20), { XObject: { Im: imageObject(doc) } }) },
      }),
    );
    expect(result).toMatchObject(CLEAN);
  });

  it('refuses a page with more drawing than it can read through', async () => {
    const result = redactDrawing(`0 0 m ${'5 1 l 2 7 l '.repeat(500_001)}S`);
    await expect(result).rejects.toMatchObject({ code: 'redaction-incomplete' });
  }, 60_000);

  it('leaves the content of a page alone when nothing is drawn under the mark', async () => {
    const result = await redactDrawing('1 0 0 rg 200 100 50 50 re f', () => ({}));
    expect(result).toMatchObject(CLEAN);
    expect(result.keys).toContain('op.note.redact.emptyMarks');
  });
});

describe('redactDocument: shadings, patterns and soft masks under a mark', () => {
  it('paints a shading around the mark', async () => {
    const result = await redactDrawing(
      'q 100 100 200 100 re W n /S sh Q q 130 140 10 10 re W n /S sh Q',
      () => ({
        Shading: { S: AXIAL },
      }),
    );
    expect(result).toMatchObject({ outside: 0, inkUnder: 0 });
  });

  it('leaves a shading elsewhere on the page as it is', async () => {
    const result = await redactDrawing('q 200 200 100 100 re W n /S sh Q', () => ({ Shading: { S: AXIAL } }));
    expect(result).toMatchObject(CLEAN);
  });

  it('cuts a shape filled with hatching or a colour gradient, which hold no picture', async () => {
    const result = await redactDrawing(
      '/Pattern cs /Hatch scn 100 100 200 100 re f /Pattern CS /Shade SCN 6 w 100 145 m 300 145 l S',
      (doc) => ({
        Pattern: {
          Hatch: tilingPattern(doc, '0 0 1 RG 0 0 m 100 20 l S', { XObject: { Fm: ownResource(doc) } }),
          Shade: doc.addObject({ PatternType: 2, Shading: AXIAL } as never),
        },
      }),
      6,
    );
    expect(result).toMatchObject({ outside: 0, inkUnder: 0 });
    expect(result.keys).toContain('op.note.redact.verified');
  });

  it.each<readonly [string, string, (doc: PDFDocument) => Record<string, Record<string, unknown>>]>([
    ['a mesh', 'q 100 100 200 100 re W n /S sh Q', (doc) => ({ Shading: { S: mesh(doc) } })],
    [
      'a mesh as a pattern',
      '/Pattern cs /P scn 100 100 200 100 re f',
      (doc) => ({ Pattern: { P: doc.addObject({ PatternType: 2, Shading: mesh(doc) }) } }),
    ],
    [
      'a mesh as a pattern written as a stream',
      '/Pattern cs /P scn 100 100 200 100 re f',
      (doc) => ({ Pattern: { P: doc.addStream('', { PatternType: 2, Shading: mesh(doc) }) } }),
    ],
    [
      'a pattern cell that shows once, as a drawing',
      '/Pattern cs /P scn 100 100 90 100 re f',
      (doc) => {
        const pattern = tilingPattern(doc, '0 0 200 200 re f', {});
        pattern.put('XStep', 400);
        pattern.put('YStep', 400);
        return { Pattern: { P: pattern } };
      },
    ],
    [
      'an image in a form of a pattern, stroked',
      '/Pattern CS /P SCN 10 w 100 145 m 300 145 l S',
      (doc) => {
        const form = groupForm(doc, drawImage('Im', 0, 0, 20), { XObject: { Im: imageObject(doc) } });
        form.get('Resources').get('XObject').put('Self', form);
        return { Pattern: { P: tilingPattern(doc, '/Fm Do', { XObject: { Fm: form } }) } };
      },
    ],
    [
      'an inline image in a pattern',
      '/Pattern cs /P scn 100 100 200 100 re f',
      (doc) => ({
        Pattern: {
          P: tilingPattern(doc, 'q 9 0 0 9 0 0 cm BI /W 1 /H 1 /CS /G /BPC 8 /F /AHx ID 00> EI Q', {}),
        },
      }),
    ],
    [
      'a mesh in a pattern',
      '/Pattern cs /P scn 100 100 200 100 re f',
      (doc) => ({ Pattern: { P: tilingPattern(doc, '/S sh', { Shading: { S: mesh(doc) } }) } }),
    ],
  ])('refuses what it cannot take apart: %s', async (_label, content, resources) => {
    await expect(redactDrawing(content, resources)).rejects.toMatchObject({ code: 'redaction-incomplete' });
  });

  it('cuts the drawing of a soft mask, each time it is set, and resets with the state that ends it', async () => {
    const content = [
      '/None gs q 1 0 0 1 100 100 cm /Mask gs 0 0 1 rg 0 0 100 100 re f Q',
      'q 1 0 0 1 100 300 cm /Mask gs 0 0 1 rg 0 0 100 100 re f /None gs 0 100 20 20 re f Q',
      'q 1 0 0 1 250 100 cm /Mask gs Q',
      'q 1 0 0 1 100 100 cm /Bare gs 0 G 30 45 m 200 45 l S Q',
    ].join(' ');
    const result = await redactDrawing(content, (doc) => ({
      ExtGState: {
        Mask: softMaskState(doc, groupForm(doc, '1 g 0 0 45 100 re f 0.5 g 45 0 55 100 re f', {})),
        None: doc.addObject({ SMask: 'None' }),
        Bare: doc.addObject({ SMask: { S: 'Alpha' } }),
      },
    }));
    expect(result).toMatchObject({ outside: 0, inkUnder: 0, cornersUnder: [] });
  });

  it('refuses a page when a soft mask under the mark holds what cannot be erased', async () => {
    const result = redactDrawing('q /Mask gs 0 0 1 rg 100 100 200 100 re f Q', (doc) => ({
      ExtGState: { Mask: softMaskState(doc, groupForm(doc, '/S sh', { Shading: { S: mesh(doc) } })) },
    }));
    await expect(result).rejects.toMatchObject({ code: 'redaction-incomplete' });
  });
});

type Resources = Record<string, Record<string, unknown>>;

/** A Type 3 font whose glyph `a` is drawn with the font's own resources, or the page's when it has none. */
const glyphFont = (doc: PDFDocument, glyph: string) =>
  doc.addObject({
    Type: 'Font',
    Subtype: 'Type3',
    FontBBox: [0, 0, 1000, 1000],
    FontMatrix: [0.001, 0, 0, 0.001, 0, 0],
    CharProcs: { a: doc.addStream(glyph, {}) },
    Encoding: { Type: 'Encoding', Differences: [97, 'a'] },
    FirstChar: 97,
    LastChar: 97,
    Widths: [1000],
  });

describe('redactDocument: the graphics state a form is drawn with', () => {
  const stripes = (doc: PDFDocument, colour = '1 0 0') =>
    tilingPattern(doc, `${colour} rg 0 0 50 10 re f`, {});
  const box = (doc: PDFDocument, resources = {}) => groupForm(doc, '200 220 150 60 re f', resources);
  const line = (doc: PDFDocument) => groupForm(doc, '100 120 m 300 120 l S', {});
  const words = (doc: PDFDocument) => groupForm(doc, 'BT 200 300 Td (Hi x) Tj T* (Ho x) Tj ET', {});

  it.each<readonly [string, string, (doc: PDFDocument) => Resources]>([
    [
      'a pattern',
      '/Pattern cs /P scn /Fm Do',
      (doc) => ({ Pattern: { P: stripes(doc) }, XObject: { Fm: box(doc) } }),
    ],
    [
      'a pattern, where the form is moved and turned',
      '/Pattern cs /P scn 0.9 0.1 -0.1 0.9 33 7 cm /Fm Do',
      (doc) => ({ Pattern: { P: stripes(doc) }, XObject: { Fm: box(doc) } }),
    ],
    [
      'a pattern, where the form has no area',
      '/Pattern cs /P scn q 0 0 0 0 200 200 cm /Fm Do Q 200 220 20 20 re f',
      (doc) => ({ Pattern: { P: stripes(doc) }, XObject: { Fm: box(doc) } }),
    ],
    [
      'a colour gradient, where the form is moved',
      '/Pattern cs /P scn 1 0 0 1 -90 0 cm /Fm Do',
      (doc) => ({
        Pattern: { P: doc.addObject({ PatternType: 2, Shading: AXIAL } as never) },
        XObject: { Fm: box(doc) },
      }),
    ],
    [
      'a pattern of a name the form uses for its own',
      '/Pattern cs /P scn /Fm Do',
      (doc) => ({
        Pattern: { P: stripes(doc) },
        XObject: {
          Fm: groupForm(doc, '200 220 150 60 re f /P scn 200 300 150 60 re f', {
            Pattern: { P: stripes(doc, '0 0 1') },
          }),
        },
      }),
    ],
    [
      'a colour space',
      '/Spot cs 0.8 scn /Fm Do',
      (doc) => ({
        ColorSpace: { Spot: ['Indexed', 'DeviceRGB', 1, doc.newString('\u0001\u0002\u0003 @@')] },
        XObject: { Fm: box(doc) },
      }),
    ],
    [
      'a colour set in the space of the one before it',
      '1 0 0 rg 0 1 0 sc 0 0 1 RG 0 0.5 0.5 SC 5 w /Fm Do',
      (doc) => ({ XObject: { Fm: groupForm(doc, '200 220 150 60 re B', {}) } }),
    ],
    ['a line width', '30 w /Fm Do', (doc) => ({ XObject: { Fm: line(doc) } })],
    [
      'a line width, through a form in a form',
      '30 w /Fm Do',
      (doc) => ({ XObject: { Fm: groupForm(doc, 'q /In Do Q', { XObject: { In: line(doc) } }) } }),
    ],
    [
      'the parameters of a graphics state',
      '/GS gs /Fm Do 1 w /Fm Do',
      (doc) => ({
        ExtGState: { GS: { LW: 30, LC: 1, LJ: 1, ML: 2, D: [[40, 45], 5], CA: 0.5 } },
        XObject: { Fm: groupForm(doc, '100 220 m 300 220 l 200 320 l S', {}) },
      }),
    ],
    [
      'the font of a graphics state',
      '/GS gs 34 TL BT 200 350 Td (Hey) Tj ET /Fm Do',
      (doc) => ({
        ExtGState: {
          GS: { Font: [doc.addObject({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Times-Roman' }), 30] },
        },
        XObject: { Fm: words(doc) },
      }),
    ],
    [
      'a different state each time',
      '1 0 0 rg 4 w /Fm Do q 0 0 1 rg 20 w 1 0 0 1 0 40 cm /Fm Do Q /Fm Do',
      (doc) => ({
        XObject: { Fm: groupForm(doc, '200 220 150 60 re B /In Do', { XObject: { In: line(doc) } }) },
      }),
    ],
    [
      'a state it takes back',
      '[20 10] 0 d 1 J 1 j 3 M 10 w 1 0 0 rg 0 1 0 RG /Fm Do 200 400 m 300 400 l S',
      (doc) => ({
        XObject: {
          Fm: groupForm(doc, '[] 0 d 0 J 0 j 10 M 1 w 0 g 0 G 200 220 m 300 220 l 330 300 l b', {}),
        },
      }),
    ],
    [
      'the state of text',
      'BT /F1 30 Tf 5 Tc 3 Tw 80 Tz 5 Ts 1 Tr 34 TL ET /Fm Do',
      (doc) => ({ XObject: { Fm: words(doc) } }),
    ],
    [
      'the state of text that moving and showing set',
      `BT /F1 20 Tf 200 450 Td 0 -30 TD (a) ' 3 5 (a b) " <6162> ' ET /Fm Do`,
      (doc) => ({ XObject: { Fm: words(doc) } }),
    ],
    [
      'a state of text it takes back',
      'BT /F1 30 Tf 5 Tc 3 Tw 80 Tz 5 Ts 1 Tr 200 400 Td (Hi x) Tj ET /Fm Do BT 0 Tc 200 200 Td (Hi x) Tj ET',
      (doc) => ({
        XObject: { Fm: groupForm(doc, 'BT /F1 30 Tf 0 Tc 0 Tw 100 Tz 0 Ts 0 Tr 200 300 Td (Hi x) Tj ET') },
      }),
    ],
  ])('stays what it is: %s', async (_label, content, resources) => {
    const result = await redactDrawing(content, resources, 30);
    expect(result).toMatchObject(CLEAN);
    expect(result.keys).toContain('op.note.redact.verified');
  });

  it('reaches the glyphs of a font that draws them with the resources of the page', async () => {
    const result = await redactDrawing('BT /Glyphs 60 Tf 200 200 Td (aa) Tj ET', (doc) => ({
      Font: { Glyphs: glyphFont(doc, `1000 0 d0 ${drawImage('Im', 0, 0, 800)}`) },
      XObject: { Im: imageObject(doc) },
    }));
    expect(result).toMatchObject(CLEAN);
  });

  it('passes over operators without their operands or resources, as readers do', async () => {
    const content = [
      'Q /Fm Do /Same Do 1 0 0 1 cm 5 TD Do gs 12 Tf /Gone 12 Tf cs /Gone gs /Gone Do 1 0 0 rg',
      'BT /Glyphs 40 Tf 200 200 Td (a) Tj /Glyphs 60 Tf (a) Tj ET 0 g /Fm Do 1 0 0 1 0 90 cm /Fm Do /Gone cs',
    ].join(' ');
    const result = await redactDrawing(content, (doc) => ({
      Font: { Glyphs: glyphFont(doc, '1000 0 d0 0 0 700 700 re f') },
      XObject: ((form) => ({ Fm: form, Same: form }))(box(doc)),
    }));
    expect(result).toMatchObject(CLEAN);
  });

  it.each(['null', 'reference to nothing', 'number'])(
    'reads past an entry of the page content that is no stream, as readers do: %s',
    async (entry) => {
      const source = await build([TWO_LINES], (doc) => {
        drawOnPage(doc, '30 w /Fm Do', { XObject: { Fm: line(doc) } });
        const other = { null: null, 'reference to nothing': doc.newIndirect(9999), number: 3 }[entry];
        const parts = doc.findPage(0).get('Contents');
        doc.findPage(0).put('Contents', [parts.get(0), other, parts.get(1)] as never);
      });
      const outcome = await redactDocument(source, { ...ERASE, marks: [MARK] }, run);
      expect(await changes(source, outcome.bytes, MARK.rect, { margin: 31 })).toEqual({
        outside: 0,
        inkUnder: 0,
      });
    },
  );

  it('settles a page without resources', async () => {
    const source = await build([{ lines: [] }], (doc) => {
      const page = doc.findPage(0);
      page.delete('Resources');
      page.put('Contents', doc.addStream(`100 100 200 100 re f BT (a) ' ET`, {}));
    });
    const outcome = await redactDocument(source, { ...ERASE, marks: [MARK] }, run);
    expect(await changes(source, outcome.bytes, MARK.rect)).toEqual({ outside: 0, inkUnder: 0 });
  });

  it('copies a form once for all the places that draw it with one state', async () => {
    const draws = 'q 1 0 0 1 1 1 cm /Fm Do Q '.repeat(50);
    const source = await build([TWO_LINES], (doc) => {
      const resources = { Pattern: { P: stripes(doc) }, XObject: { Fm: box(doc, {}) } };
      drawOnPage(doc, `1 0 0 rg 4 w ${draws} 6 w ${draws} /Pattern cs /P scn ${draws}`, resources);
    });
    const added = await inProduced(source, (doc) => {
      const before = doc.countObjects();
      expect(settleForms(doc, doc.findPage(0))).toBe(true);
      return doc.countObjects() - before;
    });
    // The page's content, the form for each line width and with the pattern, and the pattern as placed there.
    expect(added).toBe(5);
  });

  it('leaves out a form that draws itself inside itself, as readers do', async () => {
    const result = await redactDrawing('0 0 1 rg /Fm Do', (doc) => {
      const form = groupForm(doc, '200 220 150 60 re f /Self Do', { XObject: {} });
      form.get('Resources').get('XObject').put('Self', form);
      return { XObject: { Fm: form } };
    });
    expect(result).toMatchObject(CLEAN);
  });

  it.each<readonly [string, string, (doc: PDFDocument) => Resources]>([
    ['the page', '30 w /Fm Do 1 2', (doc) => ({ XObject: { Fm: line(doc) } })],
    [
      'a form',
      '30 w /Fm Do',
      (doc) => ({ XObject: { Fm: groupForm(doc, '/In Do 1 2', { XObject: { In: line(doc) } }) } }),
    ],
  ])('refuses when the content that draws a form is cut off: %s', async (_label, content, resources) => {
    const result = redactDrawing(content, resources);
    await expect(result).rejects.toMatchObject({ code: 'redaction-incomplete' });
  });

  it('leaves the patterns and masks of another page that shares the resources', async () => {
    const source = await build([TWO_LINES, TWO_LINES], (doc) => {
      const shared = {
        Pattern: doc.addObject({ P: stripes(doc) }),
        ExtGState: doc.addObject({ GS: softMaskState(doc, groupForm(doc, '1 g 0 0 200 500 re f', {})) }),
      };
      const hidden = '/Pattern cs /P scn 125 135 10 10 re f q /GS gs 125 135 10 10 re f Q';
      const shown = '/Pattern cs /P scn 100 100 200 100 re f q /GS gs 0 g 100 300 200 50 re f Q';
      drawOnPage(doc, hidden, shared as never);
      drawOnPage(doc, shown, shared as never, 1);
    });
    const outcome = await redactDocument(source, { ...ERASE, marks: [MARK] }, run);
    const change = await changes(source, outcome.bytes, [0, 0, 0, 0], { pageIndex: 1 });
    expect(change.outside).toBe(0);
  });
});

/** An RGB profile: the sRGB primaries, with gamma 2.2. */
function rgbProfile(): Uint8Array {
  const fixed = (value: number) => Math.round(value * 65536);
  const xyz = (...values: readonly number[]) => [0x58595a20, 0, ...values.map(fixed)];
  const gamma = [0x63757276, 0, 1, 0x02330000];
  const tags: readonly (readonly [string, readonly number[]])[] = [
    ['wtpt', xyz(0.9642, 1, 0.8249)],
    ['rXYZ', xyz(0.4361, 0.2225, 0.0139)],
    ['gXYZ', xyz(0.3851, 0.7169, 0.0971)],
    ['bXYZ', xyz(0.1431, 0.0606, 0.7141)],
    ['rTRC', gamma],
    ['gTRC', gamma],
    ['bTRC', gamma],
  ];
  const start = 132 + tags.length * 12;
  const bytes = new Uint8Array(start + tags.length * 20);
  const view = new DataView(bytes.buffer);
  const name = (at: number, text: string) => bytes.set(new TextEncoder().encode(text), at);
  view.setUint32(0, bytes.length);
  view.setUint32(8, 0x02100000);
  name(12, 'mntrRGB XYZ ');
  name(36, 'acsp');
  [0.9642, 1, 0.8249].forEach((value, index) => {
    view.setUint32(68 + index * 4, fixed(value));
  });
  view.setUint32(128, tags.length);
  tags.forEach(([tag, words], index) => {
    const at = start + index * 20;
    name(132 + index * 12, tag);
    view.setUint32(136 + index * 12, at);
    view.setUint32(140 + index * 12, tag.endsWith('TRC') ? 14 : 20);
    words.forEach((word, position) => {
      view.setUint32(at + position * 4, word);
    });
  });
  return bytes;
}

describe('redactDocument: the same numbers in another colour space', () => {
  const spaces = (doc: PDFDocument) => {
    const tint = (name: string, white: readonly number[]) => [
      'Separation',
      name,
      'DeviceRGB',
      { FunctionType: 2, Domain: [0, 1], C0: white, C1: [1, 0, 0], N: 1 },
    ];
    // A profile no reader can use: MuPDF takes the device space of as many components.
    const profile = doc.addStream('no profile', { N: 3 });
    const hatch = tilingPattern(doc, '0 0 50 10 re f', {});
    hatch.put('PaintType', 2);
    return {
      ColorSpace: {
        Cal: ['CalRGB', { WhitePoint: [0.9505, 1, 1.089] }],
        Icc: ['ICCBased', doc.addStream(rgbProfile(), { N: 3 })],
        Broken: ['ICCBased', profile],
        Alias: 'DeviceRGB',
        Spot: tint('Spot', [1, 1, 1]),
        Dye: tint('Dye', [0, 1, 1]),
        Inked: ['Pattern', 'DeviceGray'],
        Tinted: ['Pattern', tint('Spot', [1, 1, 1])],
      },
      Pattern: { Hatch: hatch },
    };
  };
  const PANEL = '200 220 150 60 re';

  it.each<readonly [string, string, string?]>([
    ['CalRGB, filled', `1 1 1 rg 20 20 10 10 re f /Cal cs 1 1 1 sc ${PANEL} f`],
    ['CalRGB, stroked', `1 1 1 RG 9 w 20 20 10 10 re S /Cal CS 1 1 1 SC ${PANEL} S`],
    ['ICCBased, filled', `0.9 0.8 1 rg 20 20 10 10 re f /Icc cs 0.9 0.8 1 scn ${PANEL} f`],
    ['ICCBased, stroked', `0.9 0.8 1 RG 9 w 20 20 10 10 re S /Icc CS 0.9 0.8 1 SCN ${PANEL} S`],
    [
      'ICCBased without a usable profile',
      `0.9 0.8 1 rg 20 20 10 10 re f /Broken cs 0.9 0.8 1 scn ${PANEL} f`,
    ],
    ['Separation, filled', `0.7 g 20 20 10 10 re f /Spot cs 0.7 scn ${PANEL} f`],
    ['Separation, stroked', `0.7 G 9 w 20 20 10 10 re S /Spot CS 0.7 SCN ${PANEL} S`],
    [
      'two of one kind',
      `/Spot cs 0.4 scn 20 20 10 10 re f /Dye cs 0.4 scn ${PANEL} f /Spot cs 0.4 scn ${PANEL} f`,
    ],
    ['another name of a device space, and back', `/Alias cs 1 1 1 sc 20 20 10 10 re f 1 1 1 rg ${PANEL} f`],
    [
      'the colour a space starts with',
      `/Cal cs 20 20 10 10 re f /Spot cs 0 scn 20 60 9 9 re f /Dye cs 0 scn ${PANEL} f`,
    ],
    [
      'a space without a colour, after one that painted nothing',
      `0.7 g /Spot cs ${PANEL} f 0.7 G 9 w /Dye CS ${PANEL} S`,
    ],
    ['a colour set back by Q', `q 0.7 g 20 20 10 10 re f Q /Spot cs q 0.7 scn ${PANEL} f Q`],
    ['numbers that are one once rounded', `0.7 g 20 20 10 10 re f /Spot cs 0.7000000001 scn ${PANEL} f`],
    ['the colour of a pattern', `/Inked cs 0.7 /Hatch scn 20 20 60 60 re f /Spot cs 0.7 scn ${PANEL} f`],
    [
      'a pattern in another colour',
      `/Inked cs 0.7 /Hatch scn 20 20 60 60 re f /Tinted cs 0.7 /Hatch scn ${PANEL} f`,
    ],
    ['text', '0.7 g BT /F1 40 Tf 200 220 Td (ab) Tj /Spot cs 0.7 scn (cd) Tj 0 40 Td 0.7 g (ef) Tj ET'],
    [
      'a form that clips before it sets its colour',
      '1 1 1 rg 20 20 10 10 re f /Fm Do',
      `q 0 0 400 500 re W n /Cal cs 1 1 1 sc ${PANEL} f 0 g 210 230 20 20 re f Q`,
    ],
    ['a form, stroked', '0.7 G 9 w /Fm Do', `20 20 10 10 re S /Spot CS 0.7 SCN ${PANEL} S`],
    [
      'a form that goes on in the colour space it got',
      '/Spot cs 0.7 scn /Fm Do',
      `0.7 g 20 20 9 9 re f /Dye cs 0.3 scn 40 20 9 9 re f ${PANEL} f`,
    ],
    [
      'a form that sets the space it got again',
      '/Spot cs 0.7 scn /Fm Do',
      `q 0.7 g 20 20 9 9 re f Q 20 40 9 9 re f 0.7 scn ${PANEL} f`,
    ],
    [
      'a form drawn with the colour a space starts with',
      '/Dye cs /Fm Do',
      `20 20 9 9 re f /Spot cs 1 scn ${PANEL} f`,
    ],
  ])('keeps the colour: %s', async (_label, content, form) => {
    const result = await redactDrawing(content ?? '', (doc) => ({
      ...spaces(doc),
      XObject: {
        // The drawing sits in a form in a form.
        Fm: groupForm(doc, '/In Do', { XObject: { In: groupForm(doc, form ?? '', spaces(doc)) } }),
      },
    }));
    expect(result.outside).toBe(0);
    expect(result.keys).toContain('op.note.redact.verified');
  });

  it('leaves a page alone whose colours no other space repeats', async () => {
    const both = `0.7 g 20 20 10 10 re f /Spot cs 0.3 scn ${PANEL} f `;
    const content = both.repeat(2);
    const result = await redactDrawing(content, spaces);
    expect(result.outside).toBe(0);
    expect(await decompressed(result.outcome.bytes)).not.toContain('ExtGState');
  });
});

describe('redactDocument: resource names with characters that need an escape', () => {
  it.each<readonly [string, string, (doc: PDFDocument) => Resources]>([
    ['a shading', 'q 100 100 200 100 re W n /My#20Shade sh Q', () => ({ Shading: { 'My Shade': AXIAL } })],
    [
      'a soft mask',
      'q /G#28#23S gs 0 0 1 rg 100 100 200 100 re f Q',
      (doc) => ({ ExtGState: { 'G(#S': softMaskState(doc, groupForm(doc, '1 g 100 100 100 80 re f', {})) } }),
    ],
    [
      'a form and a font with brackets',
      'BT /F#28 20 Tf 200 300 Td (Hi) Tj /F#28 30 Tf (Ho) Tj ET /F#25m% why\nDo /T /P#5b BDC /Gone gs EMC',
      (doc) => ({
        Font: { 'F(': doc.addObject({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Courier' }) },
        Properties: { 'P[': { MCID: 0 } },
        XObject: { 'F%m': groupForm(doc, '100 100 200 100 re f', {}) },
      }),
    ],
    [
      'a pattern a form is drawn with',
      '/Pattern cs /#C3#96l scn 5 w /F#2Fm Do',
      (doc) => ({
        Pattern: { Öl: tilingPattern(doc, '1 0 0 rg 0 0 50 10 re f', {}) },
        XObject: { 'F/m': groupForm(doc, '100 100 200 100 re B', {}) },
      }),
    ],
  ])('writes them back so that they are found: %s', async (_label, content, resources) => {
    const result = await redactDrawing(content, resources);
    expect(result).toMatchObject({ outside: 0, inkUnder: 0 });
    expect(await decompressed(result.outcome.bytes)).not.toMatch(/\/My Shade|\/G\(/);
  });

  it('refuses what a name it cannot read stands for', async () => {
    const source = await build([TWO_LINES], (doc) =>
      drawOnPage(doc, '/Pattern cs /Qz scn 100 100 200 100 re f', {
        Pattern: { Qz: tilingPattern(doc, drawImage('Im', 0, 0, 20), { XObject: { Im: imageObject(doc) } }) },
      }),
    );
    // A byte that is no UTF-8, which older producers write in names.
    source.forEach((byte, at) => {
      if (byte === 0x2f && source[at + 1] === 0x51 && source[at + 2] === 0x7a) source[at + 1] = 0xd6;
    });
    const result = redactDocument(source, { ...ERASE, marks: [MARK] }, run);
    await expect(result).rejects.toMatchObject({ code: 'redaction-incomplete' });
  });
});

describe('redactDocument: drawing in the cell of a pattern', () => {
  /** A drawing in a cell of `width` × `height`, the mark's area included. */
  const cell =
    (width: number, height: number, step = [width, height]) =>
    (doc: PDFDocument) => {
      const pattern = tilingPattern(doc, '0 0 1 RG 2 w 5 5 m 60 40 l 130 150 l S', {});
      pattern.put('BBox', [0, 0, width, height]);
      pattern.put('XStep', step[0]);
      pattern.put('YStep', step[1]);
      return { Pattern: { P: pattern } };
    };

  it.each<readonly [string, string, (doc: PDFDocument) => Resources]>([
    ['a cell almost as large as the page', '/Pattern cs /P scn 0 0 400 500 re f', cell(399, 499)],
    ['a cell that shows whole only under the mark', '/Pattern cs /P scn 105 105 80 80 re f', cell(60, 60)],
    [
      'cells that show whole only in a hole of the shape',
      '/Pattern cs /P scn 100 100 200 100 re 195 95 80 100 re f*',
      cell(70, 90),
    ],
    [
      'cells the clip hides',
      '/Pattern cs /P scn q 100 100 m 180 100 l 100 180 l h W n 0 0 400 500 re f Q',
      cell(60, 60),
    ],
    ['a cell without a size', '/Pattern cs /P scn 100 100 200 100 re f', cell(50, 50, [0, 0])],
    ['a stroke', '/Pattern CS /P SCN 40 w 100 145 m 300 145 l S', cell(30, 30)],
  ])('refuses when the drawing shows nowhere else: %s', async (_label, content, resources) => {
    await expect(redactDrawing(content, resources)).rejects.toMatchObject({ code: 'redaction-incomplete' });
  });

  it.each<readonly [string, string]>([
    ['on the page', '/Pattern cs /P scn 0 0 400 500 re f'],
    ['in a clip', '/Pattern cs /P scn q 50 50 300 200 re W n 0 0 400 500 re f Q'],
    ['in a form', '/Pattern cs /P scn /Fm Do'],
  ])('cuts the shape when whole cells show outside the mark: %s', async (_label, content) => {
    const result = await redactDrawing(content, (doc) => ({
      ...cell(20, 20)(doc),
      XObject: { Fm: groupForm(doc, '100 100 200 100 re f', {}) },
    }));
    expect(result).toMatchObject({ outside: 0, inkUnder: 0 });
    expect(result.keys).toContain('op.note.redact.verified');
  });
});
