/**
 * Images and redaction, against the real MuPDF engine. The wrong answers that matter: a picture no
 * mark touches that is damaged or gone, on the marked page or on another one; pixels under a mark that
 * are still in the file, in whatever way the page paints them; and a report that calls an area
 * empty although an image was left in it.
 */

import type { PDFDocument, PDFObject } from 'mupdf';
import { describe, expect, it } from 'vitest';
import { type RedactOptions, redactDocument, verifyRedaction } from './redact';
import {
  build,
  drawOnPage,
  groupForm,
  inProduced,
  mark,
  pageTexts,
  softMaskState,
  TWO_LINES,
  tilingPattern,
} from './redact.fixtures';
import {
  changes,
  drawImage,
  drawnImages,
  imageObject,
  imageWithPalette,
  imageWithSoftMask,
  jpegFile,
  jpegImage,
  photo,
  SIDE,
  storesPhoto,
} from './redact-art.fixtures';

const run = { signal: new AbortController().signal };

const ERASE: Omit<RedactOptions, 'marks'> = {
  imageMethod: 2,
  textMethod: 0,
  cleanMetadata: false,
  cleanAttachments: false,
};

/** Covers the second line of `TWO_LINES`. */
const TEXT_MARK = mark([40, 185, 200, 210]);

/** The picture is drawn 80 pt wide at (100, 100): on the page it is x 100–180, y 320–400. */
const PICTURE_MARK = mark([120, 340, 150, 370]);

const notesOf = (outcome: { report: { notes: readonly { key: string }[] } }): string[] =>
  outcome.report.notes.map((entry) => entry.key);

/** Whether pixel (column, row) of the picture lies under `PICTURE_MARK`: 2 pt per pixel. */
const underPicture = (index: number): boolean => {
  const column = index % SIDE;
  const row = Math.floor(index / SIDE);
  return column >= 10 && column < 25 && row >= 10 && row < 25;
};

/** The RGB pixels of a drawn image that differ from the test picture, as pixel numbers. */
const changedPixels = (pixels: readonly number[]): number[] => {
  const whole = photo();
  const changed: number[] = [];
  for (let index = 0; index < SIDE * SIDE; index += 1) {
    if ([0, 1, 2].some((channel) => pixels[index * 3 + channel] !== whole[index * 3 + channel]))
      changed.push(index);
  }
  return changed;
};

const MARKED_PIXELS = Array.from({ length: SIDE * SIDE }, (_, index) => index).filter(underPicture);

describe('redactDocument: images no mark touches', () => {
  async function pictures(): Promise<Uint8Array> {
    const file = await jpegFile();
    return build([TWO_LINES, TWO_LINES], (doc) => {
      const shared = {
        XObject: { Jpeg: jpegImage(doc, file), Soft: imageWithSoftMask(doc), Palette: imageWithPalette(doc) },
      };
      const content = [
        drawImage('Jpeg', 20, 20),
        drawImage('Soft', 120, 20),
        drawImage('Palette', 220, 20),
      ].join(' ');
      drawOnPage(doc, content, shared, 0);
      drawOnPage(doc, content, shared, 1);
    });
  }

  it.each([0, 1, 2] as const)(
    'stay pixel for pixel as they were, on every page (image method %i)',
    async (imageMethod) => {
      const source = await pictures();
      const before = [await drawnImages(source, 0), await drawnImages(source, 1)];
      expect(before[0]).toHaveLength(4);

      const outcome = await redactDocument(source, { ...ERASE, imageMethod, marks: [TEXT_MARK] }, run);

      expect(await drawnImages(outcome.bytes, 0)).toEqual(before[0]);
      expect(await drawnImages(outcome.bytes, 1)).toEqual(before[1]);
      expect(await changes(source, outcome.bytes, TEXT_MARK.rect)).toEqual({ outside: 0, inkUnder: 0 });
      expect(await pageTexts(outcome.bytes)).toEqual(['Public line', 'Public line Secret 4711']);
      expect(notesOf(outcome)).toContain('op.note.redact.verified');
    },
  );

  it('keeps the image an unmarked page shows when the mark erased it on another page', async () => {
    const source = await build([TWO_LINES, TWO_LINES], (doc) => {
      const picture = imageObject(doc);
      for (const page of [0, 1])
        drawOnPage(doc, drawImage('Im', 100, 100), { XObject: { Im: picture } }, page);
    });
    const outcome = await redactDocument(source, { ...ERASE, marks: [PICTURE_MARK] }, run);
    expect(changedPixels((await drawnImages(outcome.bytes, 0))[0]?.pixels ?? [])).toEqual(MARKED_PIXELS);
    expect(await drawnImages(outcome.bytes, 1)).toEqual(await drawnImages(source, 1));
  });
});

describe('redactDocument: images under a mark', () => {
  it.each<{ label: string; prepare: (doc: PDFDocument) => void }>([
    {
      label: 'drawn by the page',
      prepare: (doc) => drawOnPage(doc, drawImage('Im', 100, 100), { XObject: { Im: imageObject(doc) } }),
    },
    {
      label: 'drawn by a form',
      prepare: (doc) => {
        const form = groupForm(doc, drawImage('Im', 0, 0), { XObject: { Im: imageObject(doc) } });
        drawOnPage(doc, 'q 1 0 0 1 100 100 cm /Fm Do Q', { XObject: { Fm: form } });
      },
    },
    {
      label: 'with a soft mask of its own',
      prepare: (doc) =>
        drawOnPage(doc, drawImage('Im', 100, 100), { XObject: { Im: imageWithSoftMask(doc) } }),
    },
    {
      label: 'on a turned page',
      prepare: (doc) => {
        doc.findPage(0).put('Rotate', 90);
        drawOnPage(doc, drawImage('Im', 100, 100), { XObject: { Im: imageObject(doc) } });
      },
    },
    {
      label: 'on a page with a /UserUnit',
      prepare: (doc) => {
        doc.findPage(0).put('UserUnit', 2);
        drawOnPage(doc, drawImage('Im', 100, 100), { XObject: { Im: imageObject(doc) } });
      },
    },
  ])('lose exactly the pixels under it: $label', async ({ prepare }) => {
    const source = await build([TWO_LINES], prepare);
    const outcome = await redactDocument(source, { ...ERASE, marks: [PICTURE_MARK] }, run);

    const pixels = (await drawnImages(outcome.bytes)).find(
      ({ pixels: drawn }) => drawn.length >= SIDE * SIDE * 3,
    );
    expect(changedPixels(pixels?.pixels ?? [])).toEqual(MARKED_PIXELS);
    expect(await storesPhoto(outcome.bytes)).toBe(false);
    expect(notesOf(outcome)).toContain('op.note.redact.verified');
    expect(notesOf(outcome)).not.toContain('op.note.redact.emptyMarks');
    expect(outcome.verification.imagesLeft).toEqual([]);
  });

  it('says that an image left alone is still there instead of calling the area empty', async () => {
    const source = await build([TWO_LINES, TWO_LINES, TWO_LINES], (doc) => {
      for (const page of [1, 2]) {
        drawOnPage(doc, drawImage('Im', 100, 100), { XObject: { Im: imageObject(doc) } }, page);
      }
    });
    const marks = [mark(PICTURE_MARK.rect, 2), mark(PICTURE_MARK.rect, 1), TEXT_MARK];
    const outcome = await redactDocument(source, { ...ERASE, imageMethod: 0, marks }, run);
    expect(notesOf(outcome)).not.toContain('op.note.redact.verified');
    expect(outcome.report.notes).toContainEqual({
      kind: 'warning',
      key: 'op.note.redact.imagesLeft',
      params: { pages: '2, 3' },
    });
    expect(outcome.verification).toEqual({
      marksCleared: true,
      remaining: [],
      paintText: [],
      imagesLeft: [1, 2],
    });
  });

  it('counts an area of one colour as empty: there is nothing in it to find', async () => {
    const source = await build([TWO_LINES], (doc) => {
      const plain = imageObject(doc, new Uint8Array(SIDE * SIDE * 3).fill(240));
      drawOnPage(doc, drawImage('Im', 100, 100), { XObject: { Im: plain } });
    });
    expect((await verifyRedaction(source, [PICTURE_MARK])).imagesLeft).toEqual([]);
  });

  it.each([
    ['no', 0, [0]],
    ['yes', 2, []],
  ] as const)(
    'says that a picture of one colour is still there unless it was to be erased (%s)',
    async (_label, imageMethod, imagesLeft) => {
      const source = await build([TWO_LINES], (doc) => {
        const plain = imageObject(doc, new Uint8Array(SIDE * SIDE * 3).fill(240));
        drawOnPage(doc, drawImage('Im', 100, 100), { XObject: { Im: plain } });
      });
      const outcome = await redactDocument(source, { ...ERASE, imageMethod, marks: [PICTURE_MARK] }, run);
      expect(outcome.verification.imagesLeft).toEqual(imagesLeft);
      expect(notesOf(outcome).includes('op.note.redact.verified')).toBe(imagesLeft.length === 0);
      expect(notesOf(outcome).includes('op.note.redact.imagesLeft')).toBe(imagesLeft.length > 0);
    },
  );

  it('does not count a picture beside the mark as left, although its box reaches under it', async () => {
    const turned = await build([TWO_LINES], (doc) => {
      drawOnPage(doc, 'q 60 60 -60 60 200 100 cm /Im Do Q', { XObject: { Im: imageObject(doc) } });
    });
    const left = async (rect: readonly [number, number, number, number]) =>
      (await redactDocument(turned, { ...ERASE, imageMethod: 0, marks: [mark(rect)] }, run)).verification
        .imagesLeft;
    expect(await left([142, 282, 155, 295])).toEqual([]);
    expect(await left([190, 330, 210, 350])).toEqual([0]);
  });

  it('checks the pixels under the mark itself on an image drawn at an angle', async () => {
    const turned = await build([TWO_LINES], (doc) => {
      drawOnPage(doc, 'q 60 60 -60 60 200 100 cm /Im Do Q', { XObject: { Im: imageObject(doc) } });
    });
    // The picture is a diamond around (200, 340): a corner of its box is bare page.
    expect((await verifyRedaction(turned, [mark([142, 282, 155, 295])])).imagesLeft).toEqual([]);
    expect((await verifyRedaction(turned, [mark([190, 330, 210, 350])])).imagesLeft).toEqual([0]);
  });
});

describe('redactDocument: the original of an erased image', () => {
  /** Two pages, only the first of which draws the picture both can name. */
  const listing = (share: (doc: PDFDocument, resources: PDFObject) => void): Promise<Uint8Array> =>
    build([TWO_LINES, TWO_LINES], (doc) => {
      drawOnPage(doc, drawImage('Im', 100, 100), {
        XObject: { Im: imageObject(doc), Other: imageWithPalette(doc) },
      });
      const resources = doc.addObject(doc.findPage(0).get('Resources'));
      resources.get('XObject').put('Junk', 3);
      share(doc, resources);
    });

  it.each<{ label: string; share: (doc: PDFDocument, resources: PDFObject) => void }>([
    {
      label: 'one dictionary both pages name',
      share: (doc, resources) => {
        for (const index of [0, 1]) doc.findPage(index).put('Resources', resources);
      },
    },
    {
      label: 'a dictionary the page tree hands down',
      share: (doc, resources) => {
        for (const index of [0, 1]) doc.findPage(index).delete('Resources');
        doc.getTrailer().get('Root').get('Pages').put('Resources', resources);
      },
    },
    {
      label: 'a form on the other page',
      share: (doc, resources) => {
        const form = doc.addStream(drawImage('Other', 0, 0), {
          Type: 'XObject',
          Subtype: 'Form',
          BBox: [0, 0, 100, 100],
          Resources: resources,
        });
        drawOnPage(doc, '/Fm Do', { XObject: { Fm: form } }, 1);
      },
    },
  ])('leaves the file although $label still lists it', async ({ share }) => {
    const source = await listing(share);
    expect(await storesPhoto(source)).toBe(true);
    const outcome = await redactDocument(source, { ...ERASE, marks: [PICTURE_MARK] }, run);
    expect(await storesPhoto(outcome.bytes)).toBe(false);
    expect(await changes(source, outcome.bytes, [0, 0, 0, 0], { pageIndex: 1 })).toEqual({
      outside: 0,
      inkUnder: 0,
    });
    expect(await pageTexts(outcome.bytes)).toEqual(await pageTexts(source));
  });

  it('leaves a page tree alone whose shared resources do not list it', async () => {
    const source = await build([TWO_LINES, TWO_LINES], (doc) => {
      drawOnPage(doc, drawImage('Im', 100, 100), { XObject: { Im: imageObject(doc) } });
      // The second page takes its resources from the root of the tree, two levels up.
      const page = doc.findPage(1);
      const pages = doc.getTrailer().get('Root').get('Pages');
      pages.put('Resources', page.get('Resources'));
      pages.get('Resources').put('XObject', { Junk: 3 });
      page.delete('Resources');
      const node = doc.addObject({ Type: 'Pages', Parent: pages, Kids: [page], Count: 1 });
      page.put('Parent', node);
      pages.put('Kids', [doc.findPage(0), node]);
    });
    const outcome = await redactDocument(source, { ...ERASE, marks: [PICTURE_MARK] }, run);
    expect(await inProduced(outcome.bytes, (doc) => doc.findPage(1).get('Resources').isNull())).toBe(true);
    expect(await pageTexts(outcome.bytes)).toEqual(await pageTexts(source));
  });

  it.each<{ label: string; share: (doc: PDFDocument, resources: PDFObject) => void }>([
    {
      label: 'a page whose content cannot be read',
      share: (doc, resources) => {
        const page = doc.findPage(1);
        page.put('Resources', resources);
        page.put('Contents', doc.addStream(') Tj', {}));
      },
    },
    {
      label: 'a page whose content is no stream',
      share: (doc, resources) => {
        const page = doc.findPage(1);
        page.put('Resources', resources);
        page.put('Contents', [3]);
      },
    },
    {
      label: 'something else than a page or a form',
      share: (doc, resources) => {
        const font = doc.addObject({ Type: 'Font', Subtype: 'Type3', Resources: resources });
        doc
          .findPage(1)
          .get('Resources')
          .put('Font', { F1: doc.findPage(1).get('Resources').get('Font').get('F1'), T3: font });
      },
    },
  ])('stays when what lists it may draw it: $label', async ({ share }) => {
    const outcome = await redactDocument(await listing(share), { ...ERASE, marks: [PICTURE_MARK] }, run);
    expect(await storesPhoto(outcome.bytes)).toBe(true);
  });

  it('leaves a file whose marked page has an entry in its content that is no stream', async () => {
    const source = await listing((doc, resources) => {
      doc.findPage(1).put('Resources', resources);
      const parts = doc.findPage(0).get('Contents');
      doc.findPage(0).put('Contents', [null, parts.get(0), parts.get(1)] as never);
    });
    const outcome = await redactDocument(source, { ...ERASE, marks: [PICTURE_MARK] }, run);
    expect(await storesPhoto(outcome.bytes)).toBe(false);
  });

  it('leaves a file whose other page lists it and draws nothing at all', async () => {
    const source = await listing((doc, resources) => {
      doc.findPage(1).put('Resources', resources);
      doc.findPage(1).delete('Contents');
    });
    const outcome = await redactDocument(source, { ...ERASE, marks: [PICTURE_MARK] }, run);
    expect(await storesPhoto(outcome.bytes)).toBe(false);
  });

  it('stays where a form without resources of its own draws it on the other page', async () => {
    const source = await listing((doc, resources) => {
      const form = doc.addStream(drawImage('Im', 0, 0), {
        Type: 'XObject',
        Subtype: 'Form',
        BBox: [0, 0, 100, 100],
      });
      resources.get('XObject').put('Fm', form);
      for (const index of [0, 1]) doc.findPage(index).put('Resources', resources);
      const page = doc.findPage(1);
      page.put('Contents', doc.addStream('/Fm Do', {}));
    });
    const outcome = await redactDocument(source, { ...ERASE, marks: [PICTURE_MARK] }, run);
    expect(await drawnImages(outcome.bytes, 1)).toEqual(await drawnImages(source, 1));
  });
});

describe('redactDocument: images painted through a pattern or a soft mask', () => {
  const picturePattern = (doc: PDFDocument): PDFObject =>
    tilingPattern(doc, 'q 100 0 0 20 0 0 cm /Im Do Q', { XObject: { Im: imageObject(doc) } });

  it('refuses a shape filled with a picture pattern when only a part of it is under the mark', async () => {
    const source = await build([TWO_LINES], (doc) => {
      drawOnPage(doc, '/Pattern cs /P1 scn 100 100 200 100 re f', { Pattern: { P1: picturePattern(doc) } });
    });
    await expect(redactDocument(source, { ...ERASE, marks: [PICTURE_MARK] }, run)).rejects.toMatchObject({
      code: 'redaction-incomplete',
      details: { engineMessage: 'an image under a mark on page(s) 0 cannot be erased' },
    });
    const left = await redactDocument(source, { ...ERASE, imageMethod: 0, marks: [PICTURE_MARK] }, run);
    expect(left.verification.imagesLeft).toEqual([0]);
    expect(notesOf(left)).not.toContain('op.note.redact.verified');
  });

  it('drops the pattern with the picture when the mark covers all that it paints', async () => {
    const source = await build([TWO_LINES], (doc) => {
      drawOnPage(
        doc,
        'q /Pattern cs /P1 scn 122 105 20 50 re f 0 g 300 100 10 10 re f Q q /Pattern CS /P1 SCN 130 140 m 140 140 l S Q',
        { Pattern: { P1: picturePattern(doc) } },
      );
    });
    expect(await storesPhoto(source)).toBe(true);
    const covering = mark([110, 330, 160, 400]);
    const outcome = await redactDocument(source, { ...ERASE, marks: [covering] }, run);
    expect(await storesPhoto(outcome.bytes)).toBe(false);
    expect(await changes(source, outcome.bytes, covering.rect)).toEqual({ outside: 0, inkUnder: 0 });
    expect(notesOf(outcome)).toContain('op.note.redact.verified');
  });

  it('keeps a pattern that still paints a stencil or a shape elsewhere', async () => {
    const source = await build([TWO_LINES], (doc) => {
      const stencil = doc.addStream(new Uint8Array(8).fill(0x55), {
        Type: 'XObject',
        Subtype: 'Image',
        ImageMask: true,
        Width: 8,
        Height: 8,
        BitsPerComponent: 1,
      });
      const content = '/Pattern cs /P1 scn 130 140 10 10 re f q 60 0 0 60 250 50 cm /St Do Q';
      drawOnPage(doc, content, { Pattern: { P1: picturePattern(doc) }, XObject: { St: stencil } });
    });
    const outcome = await redactDocument(source, { ...ERASE, marks: [PICTURE_MARK] }, run);
    expect(await changes(source, outcome.bytes, PICTURE_MARK.rect)).toEqual({ outside: 0, inkUnder: 0 });
  });

  it('erases the part of a soft mask that a picture draws under the mark, and keeps the rest', async () => {
    const source = await build([TWO_LINES], (doc) => {
      const group = groupForm(doc, drawImage('Im', 0, 0), { XObject: { Im: imageObject(doc) } });
      const state = softMaskState(doc, group);
      drawOnPage(doc, 'q 1 0 0 1 100 100 cm /GS1 gs 0 0 1 rg 0 0 80 80 re f Q', {
        ExtGState: { GS1: state },
      });
    });
    const outcome = await redactDocument(source, { ...ERASE, marks: [PICTURE_MARK] }, run);
    expect(await storesPhoto(outcome.bytes)).toBe(false);
    expect(changedPixels((await drawnImages(outcome.bytes))[0]?.pixels ?? [])).toEqual(MARKED_PIXELS);
    expect(await changes(source, outcome.bytes, PICTURE_MARK.rect)).toEqual({ outside: 0, inkUnder: 0 });
    expect(notesOf(outcome)).toContain('op.note.redact.verified');
    expect(await inProduced(outcome.bytes, (doc) => doc.countPages())).toBe(1);
  });
});

describe('redactDocument: forms that draw with the resources around them', () => {
  /** A form that names no resources: it draws with those of the page or form that draws it. */
  const bareForm = (doc: PDFDocument, content: string): PDFObject => {
    const form = groupForm(doc, content, {});
    form.delete('Resources');
    return form;
  };
  const INNER = [
    '/Thick gs 0 0.4 0 RG 0 45 m 200 45 l S',
    drawImage('Im', 0, 0),
    'BT /F1 8 Tf 24 40 Td (GONE) Tj 0 60 Td (KEPT) Tj ET',
  ].join(' ');

  // Where the mark, x 120–150 and user y 130–160, lies on the page as the reader sees it.
  const TURNS = [
    { rotate: 0, seen: [120, 340, 150, 370] },
    { rotate: 90, seen: [130, 120, 160, 150] },
    { rotate: 180, seen: [250, 130, 280, 160] },
    { rotate: 270, seen: [340, 250, 370, 280] },
  ] as const;
  const NESTINGS: Record<string, (doc: PDFDocument, picture: PDFObject, thick: PDFObject) => PDFObject> = {
    'two forms without any': (doc) => bareForm(doc, '/Inner Do'),
    'one inside a form that has its own': (doc, picture, thick) =>
      groupForm(doc, '/Inner Do', {
        XObject: { Im: picture, Inner: bareForm(doc, INNER) },
        ExtGState: { Thick: thick },
        Font: { F1: doc.addObject({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica' }) },
      }),
  };
  const cases = Object.keys(NESTINGS).flatMap((nesting) => TURNS.map((turn) => ({ nesting, ...turn })));

  it.each(cases)(
    'are erased under the mark and whole outside it: $nesting, page turned by $rotate',
    async (entry) => {
      const { nesting, rotate, seen } = entry;
      const page = { lines: [['Public line', 50, 400]] as const, rotate };
      const source = await build([page, page], (doc) => {
        const picture = imageObject(doc);
        const thick = doc.addObject({ Type: 'ExtGState', LW: 6 });
        const outer = (NESTINGS[nesting] as (typeof NESTINGS)[string])(doc, picture, thick);
        const inner = bareForm(doc, INNER);
        for (const index of [0, 1]) {
          drawOnPage(
            doc,
            'q 1 0 0 1 100 100 cm /Outer Do Q',
            { XObject: { Im: picture, Inner: inner, Outer: outer }, ExtGState: { Thick: thick } },
            index,
          );
        }
      });
      const words = async (bytes: Uint8Array) =>
        (await pageTexts(bytes)).map((text) => text.split(' ').sort());
      expect((await words(source))[0]).toEqual(['GONE', 'KEPT', 'Public', 'line']);

      const outcome = await redactDocument(source, { ...ERASE, marks: [PICTURE_MARK] }, run);

      expect(await words(outcome.bytes)).toEqual([
        ['KEPT', 'Public', 'line'],
        ['GONE', 'KEPT', 'Public', 'line'],
      ]);
      expect(changedPixels((await drawnImages(outcome.bytes))[0]?.pixels ?? [])).toEqual(MARKED_PIXELS);
      expect(await changes(source, outcome.bytes, seen, { margin: 4 })).toEqual({ outside: 0, inkUnder: 0 });
      expect(await changes(source, outcome.bytes, [0, 0, 0, 0], { pageIndex: 1 })).toEqual({
        outside: 0,
        inkUnder: 0,
      });
      expect(notesOf(outcome)).toContain('op.note.redact.verified');
    },
  );

  it('draw the soft mask they are the group of', async () => {
    const source = await build([TWO_LINES], (doc) => {
      const state = softMaskState(doc, bareForm(doc, drawImage('Im', 0, 0)));
      drawOnPage(doc, 'q 1 0 0 1 100 100 cm /GS1 gs 0 0 1 rg 0 0 80 80 re f Q', {
        ExtGState: { GS1: state, Gone: doc.newIndirect(9999), Junk: 3 },
        XObject: { Im: imageObject(doc) },
      });
    });
    const outcome = await redactDocument(source, { ...ERASE, marks: [PICTURE_MARK] }, run);
    expect(await storesPhoto(outcome.bytes)).toBe(false);
    expect(changedPixels((await drawnImages(outcome.bytes))[0]?.pixels ?? [])).toEqual(MARKED_PIXELS);
    expect(await changes(source, outcome.bytes, PICTURE_MARK.rect)).toEqual({ outside: 0, inkUnder: 0 });
  });
});
