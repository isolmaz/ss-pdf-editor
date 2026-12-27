// @vitest-environment happy-dom
/**
 * What the annotation layer draws is what the file carries: each mark is made with a real
 * pointer gesture, written by the real writer and rendered by MuPDF, for the four `/Rotate`
 * values, on a plain page and on one with a CropBox off the origin and `/UserUnit 2`. All
 * coordinates below are points on the page as the reader sees it, from its top-left corner.
 */

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { loadMupdf } from 'pdf-core/engines/mupdf';
import { openWithPdfjs } from 'pdf-core/engines/pdfjs-handle';
import { writeAnnotationsToFile } from 'pdf-core/ops/annotation-shapes';
import type { AnnotationMark } from 'pdf-core/ops/annotations';
import { applyLinkEdit, type LinkTargetRect } from 'pdf-core/ops/link-edit';
import { createTranslator } from 'pdf-shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AnnotationLayer, type AnnotationLayerProps } from './AnnotationLayer';
import { type FakePage, fakeViewer } from './layer-viewer.fixtures';

type Box = readonly [number, number, number, number];
type Corner = readonly [number, number];

const run = { signal: new AbortController().signal };
const publicDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../public');

/** Where the page sits on screen, and its CSS pixels per point. */
const LEFT = 40;
const TOP = 25;
const SCALE = 1.5;
/** The largest distance between the drawn and the saved mark, in points. */
const TOLERANCE = 1.5;

const CASES = ([0, 90, 180, 270] as const).flatMap((rotation) => [
  { name: `/Rotate ${rotation}`, rotation, crop: [0, 0, 400, 500] as Box, userUnit: 1 },
  {
    name: `/Rotate ${rotation}, a cropped page and /UserUnit 2`,
    rotation,
    crop: [30, 40, 370, 460] as Box,
    userUnit: 2,
  },
]);
type Case = (typeof CASES)[number];

let page: HTMLElement;

beforeEach(() => {
  page = document.createElement('div');
  page.className = 'page';
  document.body.append(page);
  document.elementFromPoint = () => page;
  vi.stubGlobal('fetch', async (input: unknown) => {
    const path = new URL(String(input), 'http://localhost').pathname;
    return new Response(new Uint8Array(readFileSync(resolve(publicDir, `.${path}`))));
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

async function blankPage({ rotation, crop, userUnit }: Case): Promise<Uint8Array> {
  const mupdf = await loadMupdf();
  const doc = new mupdf.PDFDocument();
  try {
    doc.insertPage(-1, doc.addPage([0, 0, 400, 500], rotation, {}, ''));
    const dict = doc.findPage(0);
    dict.put('CropBox', [...crop]);
    dict.put('UserUnit', userUnit);
    return new Uint8Array(doc.saveToBuffer('').asUint8Array());
  } finally {
    doc.destroy();
  }
}

/** The mark, written to a blank page by the writer the app saves with. */
async function save(mark: AnnotationMark, test: Case): Promise<Uint8Array> {
  const handle = await openWithPdfjs(await blankPage(test));
  try {
    return (await writeAnnotationsToFile(handle, [mark], run)).bytes;
  } finally {
    await handle.destroy();
  }
}

/** The page's size as the reader sees it. */
function shownSize({ rotation, crop }: Case): { readonly width: number; readonly height: number } {
  const [width, height] = [crop[2] - crop[0], crop[3] - crop[1]];
  return rotation === 90 || rotation === 270 ? { width: height, height: width } : { width, height };
}

function layer(test: Case, overrides: Partial<AnnotationLayerProps>) {
  const { width, height } = shownSize(test);
  const [x, y, right, top] = test.crop;
  const shown: FakePage = {
    rect: { x: LEFT, y: TOP, width: width * SCALE, height: height * SCALE },
    box: { x, y, width: right - x, height: top - y },
    rotation: test.rotation,
  };
  const created: AnnotationMark[] = [];
  const regions: LinkTargetRect[] = [];
  const props: AnnotationLayerProps = {
    t: createTranslator('en'),
    tool: null,
    viewer: fakeViewer({ pages: [shown] }),
    currentPage: 0,
    layout: 0,
    marks: [],
    onCreate: (mark) => created.push(mark),
    onRegion: (region) => regions.push(region),
    color: '#ff0000',
    opacity: 1,
    thickness: 2,
    author: 'Ada',
    ...overrides,
  };
  const view = render(<AnnotationLayer {...props} />);
  /** The mark as the layer draws it once the session holds it. */
  const drawn = (mark: AnnotationMark): Element => {
    view.rerender(<AnnotationLayer {...props} tool={null} marks={[mark]} />);
    return view.container.querySelector(`[data-ann="${mark.id}"]`)?.firstElementChild as Element;
  };
  return { created, regions, drawn };
}

const client = ([u, v]: Corner) => ({ clientX: LEFT + u * SCALE, clientY: TOP + v * SCALE });

function drag(from: Corner, to: Corner): void {
  const pointer = { button: 0, pointerId: 1 };
  fireEvent.pointerDown(page, { ...client(from), ...pointer });
  fireEvent.pointerMove(page, { ...client(to), ...pointer });
  fireEvent.pointerUp(page, { ...client(to), ...pointer });
}

const shownX = (px: number) => (px - LEFT) / SCALE;
const shownY = (px: number) => (px - TOP) / SCALE;

/** The box of an element placed with CSS. */
function styledBox(element: Element): Box {
  const { left, top, width, height } = (element as HTMLElement).style;
  const [x, y] = [Number.parseFloat(left), Number.parseFloat(top)];
  return [shownX(x), shownY(y), shownX(x + Number.parseFloat(width)), shownY(y + Number.parseFloat(height))];
}

/** The painted box of a line: its two ends and half the stroke around them. */
function lineBox(line: Element): Box {
  const value = (name: string) => Number(line.getAttribute(name));
  const half = value('stroke-width') / 2;
  return [
    shownX(Math.min(value('x1'), value('x2')) - half),
    shownY(Math.min(value('y1'), value('y2')) - half),
    shownX(Math.max(value('x1'), value('x2')) + half),
    shownY(Math.max(value('y1'), value('y2')) + half),
  ];
}

/** The rendered page: the box of what is painted on it, and whether a point is painted. */
async function painted(bytes: Uint8Array, test: Case) {
  const mupdf = await loadMupdf();
  const doc = mupdf.PDFDocument.openDocument(bytes.slice(), 'application/pdf');
  try {
    const zoom = 2 / test.userUnit;
    const pixmap = doc
      .loadPage(0)
      .toPixmap(mupdf.Matrix.scale(zoom, zoom), mupdf.ColorSpace.DeviceRGB, false, true);
    const [width, height, stride] = [pixmap.getWidth(), pixmap.getHeight(), pixmap.getStride()];
    const samples = pixmap.getPixels();
    const scale = width / shownSize(test).width;
    const inked = (x: number, y: number) => (samples[y * stride + x * 3 + 1] as number) < 128;
    let box: Box | null = null;
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        if (!inked(x, y)) continue;
        box =
          box === null
            ? [x, y, x + 1, y + 1]
            : [Math.min(box[0], x), Math.min(box[1], y), Math.max(box[2], x + 1), Math.max(box[3], y + 1)];
      }
    }
    if (box === null) throw new Error('nothing is painted on the page');
    return {
      box: box.map((value) => value / scale) as unknown as Box,
      at: ([u, v]: Corner) => inked(Math.round(u * scale), Math.round(v * scale)),
    };
  } finally {
    doc.destroy();
  }
}

function expectNear(actual: Box, expected: Box): void {
  for (const [index, value] of actual.entries()) {
    expect(Math.abs(value - (expected[index] as number)), `${actual} against ${expected}`).toBeLessThan(
      TOLERANCE,
    );
  }
}

describe.each(CASES)('on $name', (test) => {
  it('a link lands where it was dragged', async () => {
    const { regions } = layer(test, { tool: 'link' });
    drag([60, 90], [210, 120]);
    const [target] = regions as [LinkTargetRect];
    const { bytes } = await applyLinkEdit(
      await blankPage(test),
      { add: [{ target, destination: { kind: 'uri', uri: 'https://example.com' } }] },
      run,
    );
    const mupdf = await loadMupdf();
    const doc = mupdf.PDFDocument.openDocument(bytes.slice(), 'application/pdf');
    const [link] = doc.loadPage(0).getLinks();
    const bounds = link?.getBounds().map((value) => value / test.userUnit) as unknown as Box;
    doc.destroy();
    expectNear(bounds, [60, 90, 210, 120]);
  });

  it.each(['square', 'circle'] as const)('a %s 20 pt thick covers what it did on screen', async (shape) => {
    const { created, drawn } = layer(test, { tool: 'shapes', shape, thickness: 20 });
    drag([80, 100], [200, 180]);
    const [mark] = created as [AnnotationMark];
    const saved = await painted(await save(mark, test), test);
    expectNear(saved.box, [70, 90, 210, 190]);
    expectNear(styledBox(drawn(mark)), saved.box);
  });

  it.each<[string, Corner, Corner]>([
    ['down to the right', [80, 100], [200, 180]],
    ['up to the right', [80, 180], [200, 100]],
    ['down to the left', [200, 100], [80, 180]],
    ['up to the left', [200, 180], [80, 100]],
    ['straight right', [80, 100], [200, 100]],
    ['straight down', [80, 100], [80, 220]],
  ])('a line drawn %s keeps both its ends', async (_direction, from, to) => {
    const { created, drawn } = layer(test, { tool: 'shapes', shape: 'line', thickness: 4 });
    drag(from, to);
    const [mark] = created as [AnnotationMark];
    const saved = await painted(await save(mark, test), test);
    expect(saved.at(from)).toBe(true);
    expect(saved.at(to)).toBe(true);
    const line = drawn(mark).querySelector('line') as Element;
    const end = (x: string, y: string): Corner => [
      shownX(Number(line.getAttribute(x))),
      shownY(Number(line.getAttribute(y))),
    ];
    expectNear([...end('x1', 'y1'), ...end('x2', 'y2')], [...from, ...to]);
    expectNear(lineBox(line), saved.box);
  });

  it('a note icon sits where it was clicked', async () => {
    const { created, drawn } = layer(test, { tool: 'note' });
    drag([150, 170], [150, 170]);
    const [mark] = created as [AnnotationMark];
    const { box } = await painted(await save(mark, test), test);
    const placed = styledBox(drawn(mark));
    expectNear(placed, [138, 158, 162, 182]);
    const centre = (value: Box): Box => [
      (value[0] + value[2]) / 2,
      (value[1] + value[3]) / 2,
      (value[0] + value[2]) / 2,
      (value[1] + value[3]) / 2,
    ];
    expectNear(centre(box), centre(placed));
  });

  it.each<[string, (size: { width: number; height: number }) => Corner]>([
    ['top', () => [60, 2]],
    ['right', ({ width }) => [width - 20, 90]],
    ['bottom', ({ width, height }) => [width / 4, height - 8]],
  ])('text typed at the %s edge stays where it was typed', async (_edge, place) => {
    const { created, drawn } = layer(test, { tool: 'freetext', textColor: '#ff0000' });
    const corner = place(shownSize(test));
    drag(corner, corner);
    const field = screen.getByRole<HTMLTextAreaElement>('textbox');
    fireEvent.change(field, { target: { value: 'Total' } });
    fireEvent.blur(field);
    const [mark] = created as [AnnotationMark];
    const text = drawn(mark) as HTMLElement;
    const box = styledBox(text);
    expect(text.style.transform).toBe('');
    expectNear([box[0], box[1], box[0], box[1]], [...corner, ...corner]);

    const bytes = await save(mark, test);
    const mupdf = await loadMupdf();
    const doc = mupdf.PDFDocument.openDocument(bytes.slice(), 'application/pdf').asPDF();
    if (doc === null) throw new Error('not a PDF');
    const rect = doc.findPage(0).get('Annots').get(0).get('Rect');
    const saved = [0, 1, 2, 3].map((index) => rect.get(index).asNumber()) as unknown as Box;
    doc.destroy();
    const [left, bottom, right, top] = test.crop;
    const shown: Record<number, Box> = {
      0: [saved[0] - left, top - saved[3], saved[2] - left, top - saved[1]],
      90: [saved[1] - bottom, saved[0] - left, saved[3] - bottom, saved[2] - left],
      180: [right - saved[2], saved[1] - bottom, right - saved[0], saved[3] - bottom],
      270: [top - saved[3], right - saved[2], top - saved[1], right - saved[0]],
    };
    expectNear(box, shown[test.rotation] as Box);
  });
});
