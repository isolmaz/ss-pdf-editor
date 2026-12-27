// @vitest-environment happy-dom
/**
 * The text tool's layer: the blocks MuPDF reads from a page are outlined over the page as it is
 * laid out now, each marked with what an edit can do to it; a click or Enter hands the paragraph
 * and the place of the caret to the app, and a page that cannot be read says so instead of showing
 * an empty overlay.
 */

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { loadMupdf } from 'pdf-core/engines/mupdf';
import { loadTextFonts, readPageText } from 'pdf-core/text-source';
import { createTranslator } from 'pdf-shared';
import { buildTextPage } from 'pdf-text-engine';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ViewerApi } from '../viewer/PdfViewerPane';
import { displayedBox, TextLayer, type TextLayerProps } from './TextLayer';

// The real reader, wrapped so a test can see the signal each read was started with.
vi.mock('pdf-core/text-source', async (importOriginal) => {
  const actual = await importOriginal<typeof import('pdf-core/text-source')>();
  return { ...actual, readPageText: vi.fn(actual.readPageText) };
});

const publicDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../public');
const fontFile = (path: string) => new Uint8Array(readFileSync(resolve(publicDir, `.${path}`)));

/** The served fonts the layer loads for its catalogue, answered from the repository's own copies. */
const serveFonts = async (input: unknown) => {
  const path = new URL(String(input)).pathname;
  return new Response(fontFile(path));
};

beforeEach(() => {
  vi.stubGlobal('fetch', serveFonts);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/**
 * One 200 × 200 pt page with three paragraphs: Helvetica (a base-14 face: editable, but the
 * font is replaced), the embedded Noto Sans the product itself ships (editable as it is), and
 * a line turned a quarter (which a write cannot reproduce).
 */
async function textPage(label = 'Plain'): Promise<Uint8Array> {
  const mupdf = await loadMupdf();
  const doc = new mupdf.PDFDocument();
  const helvetica = doc.addSimpleFont(new mupdf.Font('Helvetica'), 'Latin');
  const noto = doc.addSimpleFont(
    new mupdf.Font('NotoSans', fontFile('/fonts/noto/NotoSans-Regular.ttf')),
    'Latin',
  );
  const content = [
    `BT /H 12 Tf 20 170 Td (${label}) Tj ET`,
    'BT /N 12 Tf 20 110 Td (Shipped) Tj ET',
    'BT /H 12 Tf 0 1 -1 0 160 20 Tm (Turned) Tj ET',
  ].join('\n');
  doc.insertPage(-1, doc.addPage([0, 0, 200, 200], 0, { Font: { H: helvetica, N: noto } }, content));
  const bytes = new Uint8Array(doc.saveToBuffer('compress').asUint8Array());
  doc.destroy();
  return bytes;
}

/** Two pages, each with one paragraph: "First" and "Second". */
async function twoPages(): Promise<Uint8Array> {
  const mupdf = await loadMupdf();
  const doc = new mupdf.PDFDocument();
  const helvetica = doc.addSimpleFont(new mupdf.Font('Helvetica'), 'Latin');
  for (const word of ['First', 'Second']) {
    doc.insertPage(
      -1,
      doc.addPage([0, 0, 200, 200], 0, { Font: { H: helvetica } }, `BT /H 12 Tf 20 100 Td (${word}) Tj ET`),
    );
  }
  const bytes = new Uint8Array(doc.saveToBuffer('compress').asUint8Array());
  doc.destroy();
  return bytes;
}

/** The page drawn at 200 %, 100 px right of and 50 px below the container's origin. */
const viewerFor = (rotation: 0 | 90 | 180 | 270, onScreen = true): ViewerApi =>
  ({
    pageRect: () => (onScreen ? { x: 100, y: 50, width: 400, height: 400 } : null),
    pageGeometry: () => ({ x: 0, y: 0, width: 200, height: 200, rotation }),
    containerRect: () => ({ x: 0, y: 0, width: 1000, height: 1000 }),
    pointToPage: (x: number, y: number) => ({ pageIndex: 0, x: (x - 100) / 2, y: (y - 50) / 2 }),
  }) as unknown as ViewerApi;

function show(bytes: Uint8Array, overrides: Partial<TextLayerProps> = {}) {
  const onSelect = vi.fn();
  const props: TextLayerProps = {
    t: createTranslator('en'),
    viewer: viewerFor(0),
    layout: 0,
    bytes,
    pageIndex: 0,
    editing: null,
    onSelect,
    ...overrides,
  };
  const view = render(<TextLayer {...props} />);
  return { onSelect, view, props };
}

const blocks = () => [...document.querySelectorAll<HTMLButtonElement>('[data-text-block]')];
const blockWith = (text: string) => {
  const found = blocks().find((block) => block.getAttribute('data-block-text') === text);
  if (found === undefined) throw new Error(`no block "${text}"`);
  return found;
};
const px = (value: string) => Number.parseFloat(value);
const failure = () => document.querySelector<HTMLElement>('[data-text-layer-error]');
const layer = () => document.querySelector<HTMLElement>('[data-text-layer]') as HTMLElement;

/** A fetch that holds the font files until `release`, to keep a read in flight. */
function gatedFonts() {
  let release: (status: number) => void = () => {};
  const gate = new Promise<number>((resolveGate) => {
    release = resolveGate;
  });
  vi.stubGlobal('fetch', async (input: unknown) => {
    const status = await gate;
    return status === 200 ? await serveFonts(input) : new Response('gone', { status });
  });
  return release;
}

describe('a read that is overtaken', () => {
  // These two run first: the font set is fetched once per session, so the gate only holds the
  // first read while no earlier test has loaded it (a failed load is not remembered).
  it('shows the new read’s failure, not the late failure of the read it replaced', async () => {
    const release = gatedFonts();
    const good = await textPage();
    const { view, props } = show(good);
    view.rerender(<TextLayer {...props} bytes={new TextEncoder().encode('not a pdf')} />);
    await waitFor(() => expect(failure()).not.toBeNull());
    const first = failure()?.getAttribute('data-text-layer-error');
    release(503);
    await new Promise((settle) => setTimeout(settle, 100));
    expect(failure()?.getAttribute('data-text-layer-error')).toBe(first);
    expect(failure()?.getAttribute('data-text-layer-reason')).not.toContain('font asset responded 503');
    expect(blocks()).toHaveLength(0);
  });

  it('does not paint the late result of the read it replaced over the new read’s failure', async () => {
    vi.mocked(readPageText).mockClear();
    const release = gatedFonts();
    const good = await textPage();
    const { view, props } = show(good);
    // The page itself is read — every checkpoint of the reader is behind it — and only the held
    // fonts keep the read in flight. Replacing the bytes any earlier would abort the reader at
    // its own checkpoint and the read would never come back with a result at all: the result
    // that arrives late is the one this test is about, and this is the only way to have one.
    await vi.mocked(readPageText).mock.results[0]?.value;
    view.rerender(<TextLayer {...props} bytes={new TextEncoder().encode('not a pdf')} />);
    await waitFor(() => expect(failure()).not.toBeNull());
    const [stale] = vi.mocked(readPageText).mock.calls;
    expect(stale?.[2].signal.aborted).toBe(true);
    release(200);
    // The fonts are loaded once they answer; a turn after that is when the stale read, which
    // was waiting for them, has had its say.
    await loadTextFonts();
    const turn = Promise.withResolvers<void>();
    setTimeout(turn.resolve, 0);
    await turn.promise;
    expect(failure()).not.toBeNull();
    expect(blocks()).toHaveLength(0);
  });
});

describe('the page read of a layer', () => {
  const signals = () => vi.mocked(readPageText).mock.calls.map(([, , context]) => context.signal);

  it('is aborted when the layer moves to other bytes, and again when it is left', async () => {
    vi.mocked(readPageText).mockClear();
    const first = await textPage('First');
    const { view, props } = show(first);
    await waitFor(() => expect(blocks().length).toBeGreaterThan(0));
    expect(signals().map((signal) => signal.aborted)).toEqual([false]);

    view.rerender(<TextLayer {...props} bytes={await textPage('Second')} />);
    await waitFor(() => expect(blockWith('Second')).toBeTruthy());
    expect(signals().map((signal) => signal.aborted)).toEqual([true, false]);

    view.unmount();
    expect(signals().map((signal) => signal.aborted)).toEqual([true, true]);
  });
});

describe('TextLayer', () => {
  it('is busy while the page is read, then draws one box per paragraph over the page at its zoom', async () => {
    show(await textPage());
    expect(layer().getAttribute('aria-busy')).toBe('true');
    await waitFor(() => expect(blocks()).toHaveLength(3));
    expect(layer().getAttribute('aria-busy')).toBe('false');
    for (const block of blocks()) {
      const [x0, y0, x1, y1] = JSON.parse(block.getAttribute('data-block-rect') ?? '[]') as number[];
      // 200 % of the page, from the page's own top-left corner at (100, 50).
      expect(px(block.style.left)).toBeCloseTo(100 + (x0 as number) * 2, 3);
      expect(px(block.style.top)).toBeCloseTo(50 + (y0 as number) * 2, 3);
      expect(px(block.style.width)).toBeCloseTo(Math.max(1, ((x1 as number) - (x0 as number)) * 2), 3);
      expect(px(block.style.height)).toBeCloseTo(Math.max(1, ((y1 as number) - (y0 as number)) * 2), 3);
    }
  });

  it('says what an edit can do to each paragraph, in the words of the dictionary', async () => {
    show(await textPage());
    await waitFor(() => expect(blocks()).toHaveLength(3));
    const plain = blockWith('Plain');
    expect(plain.getAttribute('data-editability')).toBe('substituted');
    expect(plain.title).toBe('Standard font — editable, font replaced and embedded');
    expect(plain.getAttribute('aria-label')).toBe(
      'Plain — Standard font — editable, font replaced and embedded',
    );
    const shipped = blockWith('Shipped');
    expect(shipped.getAttribute('data-editability')).toBe('editable');
    expect(shipped.title).toBe('Editable');
    const turned = blockWith('Turned');
    expect(turned.getAttribute('data-editability')).toBe('not-editable');
    expect(turned.title).toBe('Rotated text — cannot edit');
  });

  it('hands an editable paragraph to the app, with its page, model and verdict', async () => {
    const { onSelect } = show(await textPage(), { pageIndex: 0 });
    await waitFor(() => expect(blocks()).toHaveLength(3));
    await userEvent.click(blockWith('Plain'));
    expect(onSelect).toHaveBeenCalledOnce();
    const selection = onSelect.mock.calls[0]?.[0];
    expect(selection).toMatchObject({
      pageIndex: 0,
      editable: true,
      substitutionRequired: true,
      reasonKey: 'textedit.reason.standard-font',
    });
    expect(selection.block.text).toBe('Plain');
    expect(selection.model.blocks).toHaveLength(3);
    expect(Object.keys(selection.fonts.metrics).sort()).toEqual(['noto-sans', 'noto-sans-semibold']);

    onSelect.mockClear();
    await userEvent.click(blockWith('Shipped'));
    expect(onSelect.mock.calls[0]?.[0]).toMatchObject({ editable: true, substitutionRequired: false });
  });

  it('hands over a paragraph that cannot be edited as such, with the reason', async () => {
    const { onSelect } = show(await textPage());
    await waitFor(() => expect(blocks()).toHaveLength(3));
    await userEvent.click(blockWith('Turned'));
    expect(onSelect.mock.calls).toEqual([
      [expect.objectContaining({ editable: false, reasonKey: 'textedit.reason.rotated' })],
    ]);
    expect(document.activeElement).toBe(blockWith('Turned'));
  });

  it('puts the caret where the click fell, and at the end for the keyboard', async () => {
    const { onSelect } = show(await textPage());
    await waitFor(() => expect(blocks()).toHaveLength(3));
    const plain = blockWith('Plain');
    const [left, top] = [px(plain.style.left), px(plain.style.top) + 5];
    const width = px(plain.style.width);
    const caretFor = (clientX: number) => {
      fireEvent.click(plain, { detail: 1, clientX, clientY: top });
      return onSelect.mock.lastCall?.[0].caret;
    };
    expect(caretFor(left)).toBe(0);
    expect(caretFor(left + width)).toBe(5);
    // "Pl|ain" in Helvetica: 667 + 222 of 2223 units.
    expect(caretFor(left + width * 0.4)).toBe(2);

    const user = userEvent.setup();
    plain.blur();
    await user.tab();
    expect(document.activeElement).toBe(plain);
    await user.keyboard('{Enter}');
    expect(onSelect.mock.lastCall?.[0]).toMatchObject({ caret: 5, block: { text: 'Plain' } });
  });

  it('leaves the place of the paragraph being typed in to its editor, and focuses it afterwards', async () => {
    const { view, props } = show(await textPage());
    await waitFor(() => expect(blocks()).toHaveLength(3));
    const id = blockWith('Plain').getAttribute('data-text-block') as string;
    view.rerender(<TextLayer {...props} editing={id} />);
    expect(blocks().map((block) => block.getAttribute('data-block-text'))).toEqual(['Shipped', 'Turned']);
    view.rerender(<TextLayer {...props} />);
    expect(document.activeElement).toBe(blockWith('Plain'));
  });

  it('gives the focus back to the paragraph in the same place once a rewritten page is drawn', async () => {
    const { view, props } = show(await textPage());
    await waitFor(() => expect(blocks()).toHaveLength(3));
    blockWith('Shipped').focus();
    // The viewer swaps the document: for a moment it has no place for the page, then the page is read.
    view.rerender(<TextLayer {...props} viewer={viewerFor(0, false)} />);
    expect(blocks()).toHaveLength(0);
    expect(document.activeElement).toBe(document.body);
    view.rerender(<TextLayer {...props} />);
    expect(document.activeElement).toBe(blockWith('Shipped'));
    view.rerender(<TextLayer {...props} bytes={await textPage('Changed')} />);
    await waitFor(() => expect(blockWith('Changed')).toBeDefined());
    expect(document.activeElement).toBe(blockWith('Shipped'));
  });

  it('takes no focus back once the user has moved it on', async () => {
    const { view, props } = show(await textPage());
    await waitFor(() => expect(blocks()).toHaveLength(3));
    blockWith('Shipped').focus();
    blockWith('Shipped').blur();
    view.rerender(<TextLayer {...props} viewer={viewerFor(0, false)} />);
    view.rerender(<TextLayer {...props} />);
    expect(document.activeElement).toBe(document.body);

    blockWith('Shipped').focus();
    view.rerender(<TextLayer {...props} pageIndex={1} viewer={viewerFor(0, false)} />);
    view.rerender(<TextLayer {...props} />);
    await waitFor(() => expect(blocks()).toHaveLength(3));
    expect(document.activeElement).toBe(document.body);
  });

  it('keeps the page’s own focus: pressing a box does not take it', async () => {
    show(await textPage());
    await waitFor(() => expect(blocks()).toHaveLength(3));
    const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    blockWith('Plain').dispatchEvent(press);
    expect(press.defaultPrevented).toBe(true);
  });

  it('places the boxes of a page shown turned a quarter by turning each box the same way', async () => {
    show(await textPage(), { viewer: viewerFor(90) });
    await waitFor(() => expect(blocks()).toHaveLength(3));
    const [x0, y0, x1, y1] = JSON.parse(
      blockWith('Plain').getAttribute('data-block-rect') ?? '[]',
    ) as number[];
    // A 90° turn: u = 200 − y, v = x; 400 px for 200 pt across.
    const box = blockWith('Plain').style;
    expect(px(box.left)).toBeCloseTo(100 + (200 - (y1 as number)) * 2, 3);
    expect(px(box.top)).toBeCloseTo(50 + (x0 as number) * 2, 3);
    expect(px(box.width)).toBeCloseTo(((y1 as number) - (y0 as number)) * 2, 3);
    expect(px(box.height)).toBeCloseTo(((x1 as number) - (x0 as number)) * 2, 3);
  });

  it('draws no box for a page the viewer has not put on screen', async () => {
    show(await textPage(), { viewer: viewerFor(0, false) });
    await waitFor(() => expect(layer().getAttribute('aria-busy')).toBe('false'));
    expect(blocks()).toHaveLength(0);
  });

  it('reads the page it is given: the next page, not the first', async () => {
    const { view, props } = show(await twoPages(), { pageIndex: 0 });
    await waitFor(() =>
      expect(blocks().map((block) => block.getAttribute('data-block-text'))).toEqual(['First']),
    );
    view.rerender(<TextLayer {...props} pageIndex={1} />);
    await waitFor(() =>
      expect(blocks().map((block) => block.getAttribute('data-block-text'))).toEqual(['Second']),
    );
  });

  it('shows nothing of the previous page while the next one is read', async () => {
    const { view, props } = show(await twoPages(), { pageIndex: 0 });
    await waitFor(() =>
      expect(blocks().map((block) => block.getAttribute('data-block-text'))).toEqual(['First']),
    );

    // Hold the next page's read in flight, the way a large page is.
    const { readPageText: read } =
      await vi.importActual<typeof import('pdf-core/text-source')>('pdf-core/text-source');
    const held = Promise.withResolvers<void>();
    vi.mocked(readPageText).mockImplementationOnce(async (...args) => {
      await held.promise;
      return await read(...args);
    });
    view.rerender(<TextLayer {...props} pageIndex={1} />);
    expect(layer().getAttribute('aria-busy')).toBe('true');
    expect(blocks()).toHaveLength(0);

    held.resolve();
    await waitFor(() =>
      expect(blocks().map((block) => block.getAttribute('data-block-text'))).toEqual(['Second']),
    );
  });

  it('drops the failure of the previous page while the next one is read', async () => {
    const { view, props } = show(new TextEncoder().encode('not a pdf'));
    await waitFor(() => expect(failure()).not.toBeNull());

    const { readPageText: read } =
      await vi.importActual<typeof import('pdf-core/text-source')>('pdf-core/text-source');
    const held = Promise.withResolvers<void>();
    vi.mocked(readPageText).mockImplementationOnce(async (...args) => {
      await held.promise;
      return await read(...args);
    });
    view.rerender(<TextLayer {...props} bytes={await textPage()} />);
    expect(layer().getAttribute('aria-busy')).toBe('true');
    expect(failure()).toBeNull();

    held.resolve();
    await waitFor(() => expect(blocks()).toHaveLength(3));
  });

  it('says so, in the dictionary’s words, when the page cannot be read, and keeps the engine’s words as a diagnostic', async () => {
    show(new TextEncoder().encode('not a pdf'));
    await waitFor(() => expect(failure()).not.toBeNull());
    expect(failure()?.textContent).toBe('Could not extract text for this page; editing disabled.');
    expect(failure()?.getAttribute('data-text-layer-error')).toBe('corrupt-document');
    expect(failure()?.getAttribute('data-text-layer-reason')).toContain('mupdf');
    expect(failure()?.title).toBe(failure()?.getAttribute('data-text-layer-reason'));
    expect(layer().getAttribute('aria-busy')).toBe('false');
    expect(blocks()).toHaveLength(0);
  });

  it('clears an earlier failure once a page reads', async () => {
    const { view, props } = show(new TextEncoder().encode('not a pdf'));
    await waitFor(() => expect(failure()).not.toBeNull());
    view.rerender(<TextLayer {...props} bytes={await textPage()} />);
    await waitFor(() => expect(blocks()).toHaveLength(3));
    expect(failure()).toBeNull();
  });
});

describe('displayedBox', () => {
  // The box starts away from the origin on both axes. The model's x is user-space (so the
  // box's x comes off it) and its y already counts down from the box's top edge (so the box's
  // y is not subtracted again — `pdf-core/src/text-source.ts`, "Space").
  const box = { x: 10, y: 20, width: 200, height: 100 };
  const rect = [30, 40, 70, 60] as const;

  it.each([
    [0, [20, 40, 60, 60]],
    [90, [40, 20, 60, 60]],
    [180, [140, 40, 180, 60]],
    [270, [40, 140, 60, 180]],
  ] as const)('turns a block by %i° against the unrotated page box', (rotation, expected) => {
    expect(displayedBox(rect, box, rotation)).toEqual(expected);
  });

  it('reads a turn that is not a quarter as no turn', () => {
    expect(displayedBox(rect, box, 45)).toEqual([20, 40, 60, 60]);
  });
});

/** The box `[100 200 400 600]` cropped out of a 612×792 page, turned, with `Hello` at user-space (140, 500). */
async function croppedPage(rotate: 0 | 90 | 180 | 270): Promise<Uint8Array> {
  const mupdf = await loadMupdf();
  const doc = new mupdf.PDFDocument();
  const helvetica = doc.addSimpleFont(new mupdf.Font('Helvetica'), 'Latin');
  doc.insertPage(
    -1,
    doc.addPage([0, 0, 612, 792], rotate, { Font: { F: helvetica } }, 'BT /F 12 Tf 140 500 Td (Hello) Tj ET'),
  );
  doc.findPage(0).put('CropBox', [100, 200, 400, 600]);
  const bytes = new Uint8Array(doc.saveToBuffer('compress').asUint8Array());
  doc.destroy();
  return bytes;
}

/** MuPDF's own bounds of the page's glyphs in the displayed page — the place the overlay has to land. */
async function displayedGlyphBounds(bytes: Uint8Array): Promise<[number, number, number, number]> {
  const mupdf = await loadMupdf();
  const doc = mupdf.PDFDocument.openDocument(bytes.slice(), 'application/pdf');
  const bounds: [number, number, number, number] = [
    Number.POSITIVE_INFINITY,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
  ];
  try {
    const page = doc.loadPage(0);
    const text = page.toStructuredText('preserve-whitespace');
    try {
      text.walk({
        onChar(_ch, _origin, _font, _size, quad) {
          for (let index = 0; index < 8; index += 2) {
            bounds[0] = Math.min(bounds[0], quad[index] as number);
            bounds[1] = Math.min(bounds[1], quad[index + 1] as number);
            bounds[2] = Math.max(bounds[2], quad[index] as number);
            bounds[3] = Math.max(bounds[3], quad[index + 1] as number);
          }
        },
      });
    } finally {
      text.destroy();
      page.destroy();
    }
  } finally {
    doc.destroy();
  }
  return bounds;
}

describe('displayedBox on what the reader reads from a cropped page', () => {
  it.each([0, 90, 180, 270] as const)(
    'lands on the glyphs MuPDF displays at /Rotate %i',
    async (rotation) => {
      const bytes = await croppedPage(rotation);
      const page = await readPageText(bytes, 0, { signal: new AbortController().signal });
      const block = buildTextPage(page).blocks[0];
      const shown = displayedBox(
        block?.rect ?? [Number.NaN, Number.NaN, Number.NaN, Number.NaN],
        { x: 100, y: 200, width: 300, height: 400 },
        rotation,
      );
      const oracle = await displayedGlyphBounds(bytes);
      for (const [index, value] of oracle.entries()) expect(shown[index]).toBeCloseTo(value, 1);
    },
  );
});
