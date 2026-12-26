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
  drawOnPage,
  groupForm,
  mark,
  pageTexts,
  softMaskState,
  TWO_LINES,
  tilingPattern,
} from './redact.fixtures';
import { changes, drawImage, imageObject, pathCorners } from './redact-art.fixtures';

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
