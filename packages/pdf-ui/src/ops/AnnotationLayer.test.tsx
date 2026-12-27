// @vitest-environment happy-dom
/**
 * The annotation layer: what it draws for the marks the session holds (every kind, turned and
 * unturned), and what each armed tool creates from a real pointer gesture. The page is a
 * 600 × 800 pt box drawn at 50 % at (100, 50) (a second one at (100, 500)), so a page point is
 * half its pixels away from the page's corner.
 */

import { Dialog } from '@cloudflare/kumo/components/dialog';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { loadFreeTextCheck } from 'pdf-core/ops/annotation-freetext';
import type { AnnotationKind, AnnotationMark } from 'pdf-core/ops/annotations';
import { createTranslator } from 'pdf-shared';
import { createRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { removeFontOrigin, useFontOrigin } from '../pdf-fixtures';
import type { ViewerApi } from '../viewer/PdfViewerPane';
import {
  AnnotationLayer,
  type AnnotationLayerProps,
  type AnnotationTool,
  markVisual,
  type OpenText,
  type OpenTextBox,
} from './AnnotationLayer';
import { clientOf, type FakePage, fakeViewer } from './layer-viewer.fixtures';
import { markPageFrameOf } from './mark-interaction';

const t = createTranslator('en');

let page: HTMLElement;
/** The scrolling pane the layer is mounted in, and the part of the screen it covers. */
let host: HTMLElement;
let pane: DOMRect;
/** What `document.elementFromPoint` answers: the element under the pointer. */
let under: Element | null;
/** Where the pointer events of a gesture are dispatched: the page, or a link on it. */
let gestureTarget: Element;
let pointerUser: UserEvent;

beforeEach(() => {
  page = document.createElement('div');
  page.className = 'page';
  document.body.append(page);
  const scroller = document.createElement('div');
  host = document.createElement('div');
  host.dataset.viewerOverlay = '';
  scroller.append(host);
  document.body.append(scroller);
  pane = new DOMRect(0, 0, 1000, 1000);
  // The scrolled content starts at the client origin, so what shows of it is the pane's own box.
  for (const [name, read] of [
    ['scrollLeft', () => pane.x],
    ['scrollTop', () => pane.y],
    ['clientWidth', () => pane.width],
    ['clientHeight', () => pane.height],
  ] as const) {
    Object.defineProperty(scroller, name, { get: read });
  }
  under = page;
  gestureTarget = page;
  document.elementFromPoint = () => under;
  pointerUser = userEvent.setup();
  // The text tool asks for its font as soon as it is armed. Without one it checks nothing.
  vi.stubGlobal('fetch', async () => new Response('', { status: 404 }));
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  removeFontOrigin();
  Reflect.deleteProperty(HTMLElement.prototype, 'setPointerCapture');
  document.body.replaceChildren();
});

function markOf(id: string, kind: AnnotationKind, overrides: Partial<AnnotationMark> = {}): AnnotationMark {
  return {
    id,
    kind,
    pageIndex: 0,
    quads: [],
    color: '#ff0000',
    opacity: 0.5,
    contents: '',
    author: 'Ada',
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function show(overrides: Partial<AnnotationLayerProps> = {}) {
  const onCreate = vi.fn();
  const onRegion = vi.fn();
  const props: AnnotationLayerProps = {
    t,
    tool: null,
    viewer: fakeViewer(),
    currentPage: 0,
    layout: 0,
    marks: [],
    onCreate,
    onRegion,
    color: '#ff0000',
    opacity: 0.5,
    thickness: 3,
    author: 'Ada',
    ...overrides,
  };
  const view = render(<AnnotationLayer {...props} />, { container: host });
  const rerender = (next: Partial<AnnotationLayerProps>) =>
    view.rerender(<AnnotationLayer {...props} {...next} />);
  return { onCreate, onRegion, view, props, rerender, content: view.container };
}

type Client = { clientX: number; clientY: number };
const at = (x: number, y: number, pageIndex = 0): Client => clientOf({ x, y }, pageIndex);
const user = () => pointerUser;

async function press(coords: Client, target: Element = gestureTarget) {
  await user().pointer({ keys: '[MouseLeft>]', target, coords });
}
async function release(coords: Client, target: Element = gestureTarget) {
  await user().pointer({ keys: '[/MouseLeft]', target, coords });
}
async function moveTo(coords: Client, target: Element = gestureTarget) {
  await user().pointer({ target, coords });
}
async function drag(from: Client, ...through: Client[]) {
  await press(from);
  for (const point of through.slice(0, -1)) await moveTo(point);
  const last = through[through.length - 1] as Client;
  await moveTo(last);
  await release(last);
}

const ann = (root: HTMLElement, id: string) =>
  root.querySelector<HTMLElement>(`[data-ann="${id}"]`) as HTMLElement;
const parts = (root: HTMLElement, id: string) => [...ann(root, id).children] as HTMLElement[];
const _polyline = (root: HTMLElement) => root.querySelector('polyline');
const pointsOf = (element: Element | null): number[][] =>
  (element?.getAttribute('points') ?? '').split(' ').map((pair) => pair.split(',').map(Number));

/** A text selection the browser made: happy-dom has no layout, so the client rects are given. */
function selectText(rects: readonly { left: number; top: number; right: number; bottom: number }[]) {
  const removeAllRanges = vi.fn();
  vi.spyOn(window, 'getSelection').mockReturnValue({
    isCollapsed: false,
    rangeCount: 1,
    getRangeAt: () => ({
      getClientRects: () =>
        rects.map((rect) => ({ ...rect, width: rect.right - rect.left, height: rect.bottom - rect.top })),
    }),
    removeAllRanges,
  } as unknown as Selection);
  return removeAllRanges;
}
/** The client rectangle of a page-point box. */
function rectOf(x0: number, y0: number, x1: number, y1: number, pageIndex = 0) {
  const first = at(x0, y0, pageIndex);
  const second = at(x1, y1, pageIndex);
  return { left: first.clientX, top: first.clientY, right: second.clientX, bottom: second.clientY };
}

/**
 * A link on the page, under the pointer: the gesture's events now reach it, as a real press on a
 * link does, so the click that follows the release is dispatched on it.
 */
function linkOnPage() {
  const link = document.createElement('a');
  link.href = '#target';
  page.append(link);
  under = link;
  gestureTarget = link;
  const opened = vi.fn();
  link.addEventListener('click', opened);
  return { link, opened };
}

/** A viewer whose pages can be taken off screen between the press and the render that follows. */
function switchable(pages?: readonly FakePage[]) {
  const base = fakeViewer(pages === undefined ? {} : { pages });
  const state = { hidden: false, noGeometry: false };
  const viewer = {
    ...base,
    pageRect: (pageIndex: number) => (state.hidden ? null : base.pageRect(pageIndex)),
    pageGeometry: (pageIndex: number) => (state.noGeometry ? null : base.pageGeometry(pageIndex)),
  } as ViewerApi;
  return { viewer, state };
}

describe('the armed tool is announced', () => {
  it.each<[AnnotationTool, string]>([
    ['highlight', 'Highlight'],
    ['underline', 'Underline'],
    ['strikeout', 'Strikethrough'],
    ['squiggly', 'Squiggly'],
    ['ink', 'Freehand drawing'],
    ['shapes', 'Shape'],
    ['note', 'Note'],
    ['freetext', 'Text'],
    ['link', 'Add link'],
  ])('%s is named for assistive tech', (tool, label) => {
    show({ tool });
    expect(screen.getByText(label).getAttribute('aria-live')).toBe('polite');
  });

  it('says nothing while no tool is armed', () => {
    const { content } = show();
    expect(content.querySelector('[aria-live]')).toBeNull();
  });
});

describe('what the layer draws for held marks', () => {
  it('paints a highlight as a multiplied tint over its line box, in the root without a z-index', () => {
    const { content } = show({ marks: [markOf('h', 'highlight', { quads: [[100, 100, 200, 200]] })] });
    const [blended, layer] = [...content.children] as HTMLElement[];
    expect(blended?.className).not.toContain('z-20');
    expect(layer?.className).toContain('z-20');
    expect(blended?.contains(ann(content, 'h'))).toBe(true);
    const [box] = parts(content, 'h');
    expect(box?.style.left).toBe('150px');
    expect(box?.style.top).toBe('100px');
    expect(box?.style.width).toBe('50px');
    expect(box?.style.height).toBe('50px');
    expect(box?.style.background).toBe('#ff0000');
    expect(box?.style.opacity).toBe('0.5');
    expect(box?.style.mixBlendMode).toBe('multiply');
  });

  it('draws underline, strikeout and squiggly as bars at their own height in the line', () => {
    const quads = [[100, 100, 200, 200]] as const;
    const { content } = show({
      marks: [
        markOf('u', 'underline', { quads, thickness: 4 }),
        markOf('s', 'strikeout', { quads }),
        markOf('q', 'squiggly', { quads, opacity: 0.9 }),
      ],
    });
    const [underline] = parts(content, 'u');
    expect([underline?.style.height, underline?.style.marginTop, underline?.style.opacity]).toEqual([
      '2px',
      '50px',
      '0.6',
    ]);
    const [strike] = parts(content, 's');
    expect([strike?.style.height, strike?.style.marginTop, strike?.style.opacity]).toEqual([
      '1px',
      '25px',
      '0.6',
    ]);
    const [squiggle] = parts(content, 'q');
    expect([squiggle?.style.height, squiggle?.style.marginTop, squiggle?.style.opacity]).toEqual([
      '1.5px',
      '50px',
      '0.9',
    ]);
    expect(squiggle?.style.background).toContain('repeating-linear-gradient');
  });

  it('draws a note filled even at a low opacity, from its own rect', () => {
    const { content } = show({
      marks: [markOf('n', 'note', { rect: [100, 100, 124, 124], opacity: 0.1 })],
    });
    const [note] = parts(content, 'n');
    expect([note?.style.left, note?.style.top, note?.style.width, note?.style.height]).toEqual([
      '150px',
      '100px',
      '12px',
      '12px',
    ]);
    expect(note?.style.opacity).toBe('0.35');
    expect(note?.style.background).toBe('#ff0000');
  });

  it('draws a mark with no geometry at all as an empty identity node', () => {
    const { content } = show({ marks: [markOf('empty', 'underline')] });
    expect(ann(content, 'empty').children).toHaveLength(0);
  });

  it('draws a square and a circle with the stroke centred on their outline, and a line as the stored diagonal', () => {
    const rect = [100, 100, 300, 200] as const;
    const { content } = show({
      marks: [
        markOf('sq', 'shapes', { rect, shape: 'square', thickness: 4, opacity: 2 }),
        markOf('ci', 'shapes', { rect, shape: 'circle' }),
        markOf('li', 'shapes', { rect, shape: 'line' }),
        markOf('plain', 'shapes', { quads: [[100, 100, 300, 200]] }),
      ],
    });
    const [square] = parts(content, 'sq');
    expect([square?.style.left, square?.style.top, square?.style.width, square?.style.height]).toEqual([
      '149px',
      '99px',
      '102px',
      '52px',
    ]);
    const attributes = (element: Element | null | undefined, ...names: string[]) =>
      names.map((name) => element?.getAttribute(name));
    const outline = square?.querySelector('rect');
    expect(attributes(outline, 'x', 'y', 'width', 'height')).toEqual(['1', '1', '100', '50']);
    expect(attributes(outline, 'stroke', 'stroke-width', 'stroke-opacity', 'fill')).toEqual([
      '#ff0000',
      '2',
      '1',
      'none',
    ]);
    const [circle] = parts(content, 'ci');
    const ellipse = circle?.querySelector('ellipse');
    expect(attributes(ellipse, 'cx', 'cy', 'rx', 'ry')).toEqual(['50.5', '25.5', '50', '25']);
    expect(attributes(ellipse, 'stroke', 'stroke-width', 'stroke-opacity')).toEqual(['#ff0000', '1', '0.5']);
    const [line] = parts(content, 'li');
    const segment = line?.querySelector('line');
    expect(['x1', 'y1', 'x2', 'y2', 'stroke-width'].map((name) => segment?.getAttribute(name))).toEqual([
      '150',
      '100',
      '250',
      '150',
      '1',
    ]);
    const [fallback] = parts(content, 'plain');
    expect(fallback?.style.width).toBe('101px');
  });

  it('draws a shape that carries no geometry as nothing', () => {
    const { content } = show({ marks: [markOf('none', 'shapes', { shape: 'square' })] });
    expect(ann(content, 'none').children).toHaveLength(0);
  });

  it('draws ink as one continuous polyline in page pixels, as thick as its scaled stroke', () => {
    const { content } = show({
      marks: [
        markOf('i', 'ink', { strokes: [[100, 100, 300, 100, 300, 300]], thickness: 6, opacity: 3 }),
        markOf('thin', 'ink', { strokes: [[0, 0, 10, 10]] }),
        markOf('blank', 'ink'),
      ],
    });
    const [svg] = parts(content, 'i');
    const line = svg?.querySelector('polyline');
    expect(pointsOf(line ?? null)).toEqual([
      [150, 100],
      [250, 100],
      [250, 200],
    ]);
    expect(line?.getAttribute('stroke-width')).toBe('3');
    expect(line?.getAttribute('stroke-opacity')).toBe('1');
    expect(svg?.style.mixBlendMode).toBe('');
    expect(parts(content, 'thin')[0]?.querySelector('polyline')?.getAttribute('stroke-width')).toBe('1');
    expect(ann(content, 'blank').children).toHaveLength(0);
  });

  it('draws a freehand highlight as a multiplied stroke and a stroke-less one as its line boxes', () => {
    const { content } = show({
      marks: [
        markOf('hs', 'highlight', { strokes: [[100, 100, 200, 200]], quads: [[100, 100, 200, 200]] }),
        markOf('hq', 'highlight', { strokes: [], quads: [[100, 300, 200, 400]] }),
      ],
    });
    const [svg] = parts(content, 'hs');
    expect(svg?.tagName.toLowerCase()).toBe('svg');
    expect(svg?.style.mixBlendMode).toBe('multiply');
    const [box] = parts(content, 'hq');
    expect(box?.tagName.toLowerCase()).toBe('span');
    expect(box?.style.top).toBe('200px');
  });

  it("draws typed text at its box in the writer's face and size, with a floored size", () => {
    const { content } = show({
      marks: [
        markOf('f', 'freetext', { rect: [100, 100, 300, 160], contents: 'Hello', fontSize: 20, opacity: 1 }),
        markOf('small', 'freetext', { quads: [[100, 300, 200, 340]], contents: 'tiny', fontSize: 1 }),
        markOf('default', 'freetext', { rect: [100, 400, 200, 440], contents: 'plain' }),
        markOf('nobox', 'freetext', { contents: 'lost' }),
      ],
    });
    const text = ann(content, 'f').firstElementChild as HTMLElement;
    expect(text.textContent).toBe('Hello');
    expect([text.style.left, text.style.top, text.style.width, text.style.height]).toEqual([
      '150px',
      '100px',
      '100px',
      '30px',
    ]);
    expect(text.style.fontSize).toBe('10px');
    expect(text.style.lineHeight).toBe('1.25');
    expect(text.style.padding).toBe('1px');
    expect(text.style.fontFamily).toContain('Pdf Noto Sans');
    expect(text.style.transform).toBe('');
    expect((ann(content, 'small').firstElementChild as HTMLElement).style.fontSize).toBe('3px');
    expect((ann(content, 'default').firstElementChild as HTMLElement).style.fontSize).toBe('6px');
    expect(ann(content, 'nobox').children).toHaveLength(0);
  });

  it('keeps typed text and shapes that cross the page edge in place, and cuts off only their painting', () => {
    const { content } = show({
      marks: [
        markOf('f', 'freetext', { rect: [500, 100, 720, 120], contents: 'Total' }),
        markOf('s', 'shapes', { rect: [500, 100, 720, 200], thickness: 2 }),
      ],
    });
    const [text] = parts(content, 'f');
    expect([text?.style.left, text?.style.width]).toEqual(['350px', '110px']);
    const [square] = parts(content, 's');
    expect([square?.style.left, square?.style.width]).toEqual(['349.5px', '111px']);
    // The page covers 100…400 by 50…450 px.
    const clip = 'polygon(100px 50px, 400px 50px, 400px 450px, 100px 450px)';
    expect(ann(content, 'f').style.clipPath).toBe(clip);
    expect(ann(content, 's').style.clipPath).toBe(clip);
  });

  it('turns typed text by its own rotation about its centre', () => {
    const { content } = show({
      marks: [markOf('f', 'freetext', { rect: [100, 100, 300, 160], contents: 'Hello', rotation: 90 })],
    });
    const text = ann(content, 'f').firstElementChild as HTMLElement;
    expect(text.style.transform).toBe('rotate(90deg)');
    expect([text.style.left, text.style.width]).toEqual(['150px', '100px']);
  });

  it("adds the page's own /Rotate to typed text and leaves a full turn upright", () => {
    const turned: FakePage = {
      rect: { x: 100, y: 50, width: 400, height: 300 },
      box: { x: 0, y: 0, width: 600, height: 800 },
      rotation: 90,
    };
    const { content } = show({
      viewer: fakeViewer({ pages: [turned] }),
      marks: [
        markOf('a', 'freetext', { rect: [100, 100, 300, 160], contents: 'A' }),
        markOf('b', 'freetext', { rect: [100, 100, 300, 160], contents: 'B', rotation: 270 }),
      ],
    });
    expect((ann(content, 'a').firstElementChild as HTMLElement).style.transform).toBe('rotate(90deg)');
    expect((ann(content, 'b').firstElementChild as HTMLElement).style.transform).toBe('');
  });

  it("turns every visual clockwise about the mark's own centre", () => {
    const quads = [[100, 100, 200, 200]] as const;
    const { content } = show({
      marks: [
        markOf('h', 'highlight', { quads, rotation: 90 }),
        markOf('u', 'underline', { quads, rotation: 180 }),
        markOf('s', 'strikeout', { quads, rotation: 270 }),
        markOf('q', 'squiggly', { quads, rotation: 90 }),
        markOf('n', 'note', { quads, rotation: 90 }),
        markOf('sq', 'shapes', { rect: [100, 100, 200, 200], shape: 'square', rotation: 90 }),
      ],
    });
    // The mark's centre is (150, 150) pt → (175, 125) px.
    expect(parts(content, 'h')[0]?.style.transform).toBe('rotate(90deg)');
    expect(parts(content, 'h')[0]?.style.transformOrigin).toBe('25px 25px');
    expect(parts(content, 'u')[0]?.style.transform).toBe('rotate(180deg)');
    expect(parts(content, 'u')[0]?.style.transformOrigin).toBe('25px -25px');
    expect(parts(content, 's')[0]?.style.transform).toBe('rotate(270deg)');
    expect(parts(content, 's')[0]?.style.transformOrigin).toBe('25px 0px');
    expect(parts(content, 'q')[0]?.style.transformOrigin).toBe('25px -25px');
    expect(parts(content, 'n')[0]?.style.transformOrigin).toBe('25px 25px');
    expect(parts(content, 'sq')[0]?.style.transform).toBe('rotate(90deg)');
    expect(parts(content, 'sq')[0]?.style.transformOrigin).toBe('25.5px 25.5px');
  });

  it("turns ink and a line's own corners, not the box around them", () => {
    const { content } = show({
      marks: [
        markOf('i', 'ink', { strokes: [[100, 100, 300, 100]], rotation: 90 }),
        markOf('l', 'shapes', { rect: [100, 100, 300, 100], shape: 'line', rotation: 90 }),
      ],
    });
    // About the centre (200, 100): (100,100) → (200, 0), (300,100) → (200, 200) in page points.
    const ink = pointsOf(parts(content, 'i')[0]?.querySelector('polyline') ?? null);
    expect(ink[0]?.[0]).toBeCloseTo(200, 6);
    expect(ink[0]?.[1]).toBeCloseTo(50, 6);
    expect(ink[1]?.[0]).toBeCloseTo(200, 6);
    expect(ink[1]?.[1]).toBeCloseTo(150, 6);
    const segment = parts(content, 'l')[0]?.querySelector('line');
    expect(Number(segment?.getAttribute('x1'))).toBeCloseTo(200, 6);
    expect(Number(segment?.getAttribute('y1'))).toBeCloseTo(50, 6);
    expect(Number(segment?.getAttribute('x2'))).toBeCloseTo(200, 6);
    expect(Number(segment?.getAttribute('y2'))).toBeCloseTo(150, 6);
  });

  it('does not turn a mark whose rotation is zero or that has no geometry to turn about', () => {
    const { content } = show({
      marks: [
        markOf('zero', 'highlight', { quads: [[100, 100, 200, 200]], rotation: 0 }),
        markOf('nothing', 'highlight', { rotation: 90 }),
        markOf('strokes', 'ink', { strokes: [[100, 100, 200, 200]], rotation: 90 }),
      ],
    });
    expect(parts(content, 'zero')[0]?.style.transform).toBe('');
    expect(ann(content, 'nothing').children).toHaveLength(0);
    expect(parts(content, 'strokes')).toHaveLength(1);
  });

  it('draws marks on a page that is not on screen as nothing, and the others in place', () => {
    const { viewer, state } = switchable();
    state.hidden = true;
    const { content } = show({
      viewer,
      marks: [
        markOf('a', 'underline', { quads: [[0, 0, 10, 10]] }),
        markOf('b', 'underline', { quads: [[0, 0, 10, 10]] }),
      ],
    });
    expect(content.querySelector('[data-ann]')).toBeNull();
  });

  it('measures each page once however many marks it holds', () => {
    const viewer = fakeViewer();
    const rects = vi.spyOn(viewer, 'pageRect');
    show({
      viewer,
      marks: [
        markOf('a', 'underline', { quads: [[0, 0, 10, 10]] }),
        markOf('b', 'underline', { quads: [[20, 0, 30, 10]] }),
        markOf('c', 'underline', { pageIndex: 1, quads: [[20, 0, 30, 10]] }),
      ],
    });
    expect(rects.mock.calls.map(([index]) => index)).toEqual([0, 1]);
  });

  it('exports the same visual for a thumbnail, without the identity attribute', () => {
    const viewer = fakeViewer();
    const frame = markPageFrameOf(viewer, 0);
    if (frame === null) throw new Error('the fake page has a frame');
    const { container } = render(
      <>
        {markVisual(markOf('copy', 'underline', { quads: [[100, 100, 200, 200]] }), frame, false)}
        {markVisual(markOf('copy', 'freetext', { rect: [100, 100, 200, 200], contents: 'x' }), frame, false)}
      </>,
    );
    expect(container.querySelector('[data-ann]')).toBeNull();
    expect(container.querySelectorAll('span')).toHaveLength(1);
    expect(container.textContent).toBe('x');
  });
});

describe('text marks', () => {
  it('marks the words already selected the moment the tool is armed', () => {
    const removeAllRanges = selectText([rectOf(100, 100, 300, 120), rectOf(100, 100, 200, 120, 1)]);
    const { onCreate, rerender } = show();
    rerender({ tool: 'underline' });
    expect(onCreate).toHaveBeenCalledTimes(2);
    expect(onCreate).toHaveBeenNthCalledWith(1, {
      id: expect.any(String),
      kind: 'underline',
      pageIndex: 0,
      quads: [[100, 100, 300, 120]],
      color: '#ff0000',
      opacity: 0.5,
      contents: '',
      author: 'Ada',
      createdAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/u),
      thickness: 3,
    });
    expect(onCreate.mock.calls[1]?.[0]).toMatchObject({ pageIndex: 1, quads: [[100, 100, 200, 120]] });
    expect(removeAllRanges).toHaveBeenCalledTimes(1);
  });

  it('marks nothing on arming when the selection is empty, or when the tool is not a text tool', () => {
    const { onCreate, rerender } = show();
    rerender({ tool: 'strikeout' });
    selectText([rectOf(100, 100, 300, 120)]);
    rerender({ tool: 'ink' });
    rerender({ tool: null });
    expect(onCreate).not.toHaveBeenCalled();
  });

  it('marks the selection when a press and release land on the page, once per page', async () => {
    const { onCreate } = show({ tool: 'squiggly' });
    await press(at(100, 100));
    const removeAllRanges = selectText([rectOf(100, 100, 300, 120), rectOf(100, 100, 200, 120, 1)]);
    await release(at(300, 120));
    expect(onCreate.mock.calls.map(([mark]) => [mark.kind, mark.pageIndex, mark.quads])).toEqual([
      ['squiggly', 0, [[100, 100, 300, 120]]],
      ['squiggly', 1, [[100, 100, 200, 120]]],
    ]);
    expect(removeAllRanges).toHaveBeenCalledTimes(1);
  });

  it('lets the browser select: a text tool does not cancel the press', () => {
    show({ tool: 'underline' });
    expect(fireEvent.pointerDown(page, { ...at(100, 100), button: 0, pointerId: 1 })).toBe(true);
  });

  it('marks nothing when the release finds no selection or lands off the page', async () => {
    const { onCreate } = show({ tool: 'underline' });
    await release(at(100, 100));
    selectText([rectOf(100, 100, 300, 120)]);
    const chrome = document.createElement('div');
    document.body.append(chrome);
    under = chrome;
    await release(at(100, 100), chrome);
    expect(onCreate).not.toHaveBeenCalled();
  });

  it('does nothing for a release when the armed tool is not a text tool', async () => {
    const { onCreate } = show({ tool: 'note' });
    selectText([rectOf(100, 100, 300, 120)]);
    await release(at(100, 100));
    expect(onCreate).not.toHaveBeenCalled();
  });

  it.each<[AnnotationTool]>([['underline'], ['highlight']])(
    'does not commit a selection made earlier on a right click on the page (%s)',
    async (tool) => {
      const { onCreate } = show({ tool });
      selectText([rectOf(100, 100, 300, 120)]);
      await user().pointer([
        { keys: '[MouseRight>]', target: page, coords: at(100, 100) },
        { keys: '[/MouseRight]', target: page, coords: at(300, 120) },
      ]);
      expect(onCreate).not.toHaveBeenCalled();
    },
  );

  it('does not commit the release of a press that began off the page, and marks the next real selection', async () => {
    const { onCreate } = show({ tool: 'strikeout' });
    const chrome = document.createElement('div');
    document.body.append(chrome);
    under = chrome;
    await press(at(100, 100), chrome);
    selectText([rectOf(100, 100, 300, 120)]);
    under = page;
    await release(at(300, 120), page);
    expect(onCreate).not.toHaveBeenCalled();

    await press(at(100, 100));
    await release(at(300, 120));
    expect(onCreate).toHaveBeenCalledTimes(1);
    expect(onCreate.mock.calls[0]?.[0]).toMatchObject({ kind: 'strikeout', quads: [[100, 100, 300, 120]] });
  });

  it('marks a selection that ends off the page when its own press began on one', async () => {
    const { onCreate } = show({ tool: 'underline' });
    await press(at(100, 100));
    selectText([rectOf(100, 100, 300, 120)]);
    const chrome = document.createElement('div');
    document.body.append(chrome);
    under = chrome;
    await release(at(900, 900), chrome);
    expect(onCreate).toHaveBeenCalledTimes(1);
  });

  it('does not commit when the browser cancels the press, nor for the release that would follow', async () => {
    const { onCreate } = show({ tool: 'underline' });
    await press(at(100, 100));
    selectText([rectOf(100, 100, 300, 120)]);
    fireEvent.pointerCancel(page, { pointerId: 1 });
    await release(at(300, 120));
    expect(onCreate).not.toHaveBeenCalled();
    // A stranger's cancel does not drop a press that is still going.
    await press(at(100, 100));
    fireEvent.pointerCancel(page, { pointerId: 9 });
    await release(at(300, 120));
    expect(onCreate).toHaveBeenCalledTimes(1);
  });

  it("commits only on the press's own pointer, and only as the primary button", async () => {
    const { onCreate } = show({ tool: 'underline' });
    await press(at(100, 100));
    selectText([rectOf(100, 100, 300, 120)]);
    fireEvent.pointerUp(page, { ...at(300, 120), button: 0, pointerId: 9 });
    expect(onCreate).not.toHaveBeenCalled();
    fireEvent.pointerUp(page, { ...at(300, 120), button: 2, pointerId: 1 });
    expect(onCreate).not.toHaveBeenCalled();
    // The press ended with that release: the next release has no press of its own.
    await release(at(300, 120));
    expect(onCreate).not.toHaveBeenCalled();
  });

  it('forgets a press when the window loses focus', async () => {
    const { onCreate } = show({ tool: 'underline' });
    await press(at(100, 100));
    fireEvent.blur(window);
    selectText([rectOf(100, 100, 300, 120)]);
    await release(at(300, 120));
    expect(onCreate).not.toHaveBeenCalled();
  });
});

describe('a finger that drags', () => {
  it.each<[AnnotationTool]>([['ink'], ['shapes'], ['link'], ['highlight']])(
    'tells the viewer to leave the touch drag to the %s tool',
    (tool) => {
      const { content } = show({ tool });
      expect(content.querySelectorAll('[data-touch-draw]')).toHaveLength(1);
    },
  );

  it.each<[AnnotationTool | null]>([
    ['underline'],
    ['strikeout'],
    ['squiggly'],
    ['note'],
    ['freetext'],
    [null],
  ])('keeps touch scrolling while the tool is %s: it is a tap or the browser’s own selection', (tool) => {
    const { content } = show({ tool });
    expect(content.querySelector('[data-touch-draw]')).toBeNull();
  });
});

describe('the marker (highlight)', () => {
  it("marks the browser's selection when the press produced one, and cancels the link click it began on", async () => {
    const { link, opened } = linkOnPage();
    const { onCreate } = show({ tool: 'highlight' });
    await press(at(100, 100));
    const removeAllRanges = selectText([rectOf(100, 100, 300, 120)]);
    await release(at(300, 120));
    expect(onCreate).toHaveBeenCalledTimes(1);
    expect(onCreate.mock.calls[0]?.[0]).toMatchObject({
      kind: 'highlight',
      quads: [[100, 100, 300, 120]],
    });
    expect(onCreate.mock.calls[0]?.[0].strokes).toBeUndefined();
    expect(removeAllRanges).toHaveBeenCalled();
    // The marker stays armed for the next stroke.
    expect(opened).not.toHaveBeenCalled();
    expect(fireEvent.click(link)).toBe(true);
    expect(opened).toHaveBeenCalledTimes(1);
  });

  it('marks the selection of a double click on a word, which never moved, without touching any link', async () => {
    const link = document.createElement('a');
    link.href = '#target';
    document.body.append(link);
    const { onCreate } = show({ tool: 'highlight' });
    await press(at(100, 100));
    selectText([rectOf(100, 100, 160, 120)]);
    await release(at(100, 100));
    expect(onCreate.mock.calls[0]?.[0]).toMatchObject({ kind: 'highlight', quads: [[100, 100, 160, 120]] });
    expect(fireEvent.click(link)).toBe(true);
  });

  it('draws a freehand stroke multiplied while it is dragged, and writes it as one flat run', async () => {
    const { onCreate, content } = show({ tool: 'highlight' });
    await press(at(100, 100));
    await moveTo(at(200, 100));
    const [blended] = [...content.children] as HTMLElement[];
    const live = blended?.querySelector('svg');
    expect(live?.style.mixBlendMode).toBe('multiply');
    expect(pointsOf(live?.querySelector('polyline') ?? null)).toEqual([
      [150, 100],
      [200, 100],
    ]);
    expect(content.children[1]?.querySelector('polyline')).toBeNull();
    await moveTo(at(200, 200));
    await release(at(200, 200));
    expect(onCreate).toHaveBeenCalledTimes(1);
    expect(onCreate.mock.calls[0]?.[0]).toMatchObject({
      kind: 'highlight',
      pageIndex: 0,
      quads: [[100, 100, 200, 200]],
      strokes: [[100, 100, 200, 100, 200, 200]],
      thickness: 3,
    });
    expect(content.querySelector('polyline')).toBeNull();
  });

  it('writes nothing for a press that never moved and found no selection', async () => {
    const { onCreate } = show({ tool: 'highlight' });
    await press(at(100, 100));
    await release(at(100, 100));
    expect(onCreate).not.toHaveBeenCalled();
  });

  it('does not ask the browser to capture the pointer, which would end the text selection', async () => {
    const capture = vi.fn();
    HTMLElement.prototype.setPointerCapture = capture;
    show({ tool: 'highlight' });
    await press(at(100, 100));
    await release(at(100, 100));
    expect(capture).not.toHaveBeenCalled();
  });

  it('cancels the link click after a freehand stroke that began on a link', async () => {
    const { opened } = linkOnPage();
    show({ tool: 'highlight' });
    await drag(at(100, 100), at(200, 200));
    expect(opened).not.toHaveBeenCalled();
  });
});

describe('pointer ownership', () => {
  it('draws nothing from a press that is not the primary button, off every page or over chrome', async () => {
    const { onCreate } = show({ tool: 'shapes' });
    await user().pointer([
      { keys: '[MouseRight>]', target: page, coords: at(100, 100) },
      { target: page, coords: at(300, 300) },
      { keys: '[/MouseRight]', target: page, coords: at(300, 300) },
    ]);
    await drag({ clientX: 5, clientY: 5 }, { clientX: 6, clientY: 6 }, { clientX: 60, clientY: 60 });
    const chrome = document.createElement('div');
    document.body.append(chrome);
    under = chrome;
    await drag(at(100, 100), at(300, 300));
    expect(onCreate).not.toHaveBeenCalled();
  });

  it('ignores a second pointer while a gesture is in flight, and a move or end from a stranger', async () => {
    const { onCreate } = show({ tool: 'shapes' });
    await press(at(100, 100));
    fireEvent.pointerDown(page, { ...at(500, 500), button: 0, pointerId: 9 });
    fireEvent.pointerMove(page, { ...at(550, 550), pointerId: 9 });
    fireEvent.pointerUp(page, { ...at(550, 550), pointerId: 9 });
    await moveTo(at(300, 300));
    await release(at(300, 300));
    expect(onCreate).toHaveBeenCalledTimes(1);
    expect(onCreate.mock.calls[0]?.[0]).toMatchObject({ quads: [[100, 100, 300, 300]] });
  });

  it('ignores moves outside the page, and moves onto another page than the press began on', async () => {
    const { onCreate } = show({ tool: 'shapes' });
    await press(at(100, 100));
    await moveTo(at(300, 300));
    await moveTo({ clientX: 700, clientY: 700 });
    await moveTo(at(500, 500, 1));
    await release(at(500, 500, 1));
    expect(onCreate.mock.calls[0]?.[0]).toMatchObject({ pageIndex: 0, quads: [[100, 100, 300, 300]] });
  });

  it('lets go of a focused field when the tool takes the press, and cancels the press', async () => {
    const field = document.createElement('input');
    document.body.append(field);
    field.focus();
    show({ tool: 'ink' });
    expect(document.activeElement).toBe(field);
    expect(fireEvent.pointerDown(page, { ...at(100, 100), button: 0, pointerId: 1 })).toBe(false);
    expect(document.activeElement).toBe(document.body);
  });

  it('keeps drawing when the browser refuses to capture the pointer', async () => {
    HTMLElement.prototype.setPointerCapture = () => {
      throw new Error('no such pointer');
    };
    const { onCreate } = show({ tool: 'ink' });
    await drag(at(100, 100), at(200, 200));
    expect(onCreate).toHaveBeenCalledTimes(1);
  });

  it('asks the browser to keep the pointer for a drag', async () => {
    const capture = vi.fn();
    HTMLElement.prototype.setPointerCapture = capture;
    show({ tool: 'ink' });
    await press(at(100, 100));
    expect(capture).toHaveBeenCalledWith(1);
  });
});

describe('ink', () => {
  it('draws the live stroke and writes one flat run with its bounding box, leaving the pen armed', async () => {
    const { onCreate, content } = show({ tool: 'ink' });
    await press(at(100, 100));
    await moveTo(at(300, 100));
    await moveTo(at(300, 300));
    const live = content.children[1]?.querySelector('polyline');
    expect(pointsOf(live ?? null)).toEqual([
      [150, 100],
      [250, 100],
      [250, 200],
    ]);
    expect(live?.getAttribute('stroke-width')).toBe('1.5');
    expect(live?.getAttribute('stroke-opacity')).toBe('0.5');
    expect(content.children[1]?.querySelector('svg')?.style.mixBlendMode).toBe('');
    await release(at(300, 300));
    expect(onCreate).toHaveBeenCalledWith({
      id: expect.any(String),
      kind: 'ink',
      pageIndex: 0,
      quads: [[100, 100, 300, 300]],
      color: '#ff0000',
      opacity: 0.5,
      contents: '',
      author: 'Ada',
      createdAt: expect.any(String),
      thickness: 3,
      strokes: [[100, 100, 300, 100, 300, 300]],
    });
    expect(content.querySelector('polyline')).toBeNull();
  });

  it('finds the bounding box of a stroke that goes up and to the left', async () => {
    const { onCreate } = show({ tool: 'ink' });
    await drag(at(300, 300), at(100, 200), at(200, 100));
    expect(onCreate.mock.calls[0]?.[0].quads).toEqual([[100, 100, 300, 300]]);
  });

  it('writes nothing for a dot', async () => {
    const { onCreate } = show({ tool: 'ink' });
    await press(at(100, 100));
    await release(at(100, 100));
    expect(onCreate).not.toHaveBeenCalled();
  });

  it('draws nothing while the page is off screen, and keeps the stroke', async () => {
    const { viewer, state } = switchable();
    const { onCreate, content } = show({ tool: 'ink', viewer });
    await press(at(100, 100));
    state.hidden = true;
    await moveTo(at(200, 200));
    expect(content.querySelector('polyline')).toBeNull();
    state.hidden = false;
    await release(at(200, 200));
    expect(onCreate.mock.calls[0]?.[0].strokes).toEqual([[100, 100, 200, 200]]);
  });

  it('writes the stroke with callbacks the parent replaced mid-gesture', async () => {
    const first = vi.fn();
    const second = vi.fn();
    const { rerender } = show({ tool: 'ink', onCreate: first });
    await press(at(100, 100));
    await moveTo(at(200, 200));
    rerender({ tool: 'ink', onCreate: second });
    await release(at(200, 200));
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });
});

describe('abandoned gestures', () => {
  it("drops the drag when the pointer is cancelled, and ignores another pointer's cancel", async () => {
    const { onCreate, content } = show({ tool: 'ink' });
    await press(at(100, 100));
    await moveTo(at(200, 200));
    fireEvent.pointerCancel(page, { pointerId: 4 });
    expect(content.querySelector('polyline')).not.toBeNull();
    fireEvent.pointerCancel(page, { pointerId: 1 });
    expect(content.querySelector('polyline')).toBeNull();
    await release(at(200, 200));
    expect(onCreate).not.toHaveBeenCalled();
  });

  it('drops the drag when the window loses focus', async () => {
    const { onCreate, content } = show({ tool: 'shapes' });
    await press(at(100, 100));
    await moveTo(at(300, 300));
    expect(content.querySelector(PREVIEW)).not.toBeNull();
    fireEvent.blur(window);
    expect(content.querySelector(PREVIEW)).toBeNull();
    await release(at(300, 300));
    expect(onCreate).not.toHaveBeenCalled();
  });

  it('drops the drag when the tool is disarmed', async () => {
    const { onCreate, content, rerender } = show({ tool: 'ink' });
    await press(at(100, 100));
    await moveTo(at(200, 200));
    rerender({ tool: null });
    expect(content.querySelector('polyline')).toBeNull();
    await release(at(200, 200));
    expect(onCreate).not.toHaveBeenCalled();
  });
});

/** The box being drawn: the link area's tinted box, or the shape itself. */
const PREVIEW = 'span[aria-hidden], svg rect, svg ellipse, svg line';

describe('shapes and the link tool', () => {
  it('shows the link area while it is dragged, once it is large enough to see', async () => {
    const { content } = show({ tool: 'link' });
    await press(at(100, 100));
    expect(content.querySelector(PREVIEW)).toBeNull();
    await moveTo(at(300, 200));
    const preview = content.querySelector<HTMLElement>('span[aria-hidden]');
    expect([preview?.style.left, preview?.style.top, preview?.style.width, preview?.style.height]).toEqual([
      '150px',
      '100px',
      '100px',
      '50px',
    ]);
    expect(preview?.style.opacity).toBe('0.35');
    expect(preview?.style.background).toBe('#ff0000');
  });

  it('shows a thin link area that is long enough on one side, and none for a page that left the screen', async () => {
    const { viewer, state } = switchable();
    const { content } = show({ tool: 'link', viewer, opacity: 0.2 });
    await press(at(100, 100));
    await moveTo(at(300, 101));
    expect(content.querySelector<HTMLElement>('span[aria-hidden]')?.style.opacity).toBe('0.2');
    state.hidden = true;
    await moveTo(at(300, 150));
    expect(content.querySelector(PREVIEW)).toBeNull();
  });

  it.each(['square', 'circle', 'line'] as const)(
    'shows a %s while it is dragged exactly as it stands after the release',
    async (shape) => {
      const { content, onCreate, rerender } = show({ tool: 'shapes', shape, thickness: 20 });
      await press(at(100, 200));
      expect(content.querySelector(PREVIEW)).toBeNull();
      await moveTo(at(300, 100));
      const dragged = content.querySelector('svg');
      const drawn = dragged?.outerHTML;
      const clip = dragged?.parentElement?.style.clipPath;
      await release(at(300, 100));
      const mark = onCreate.mock.calls[0]?.[0] as AnnotationMark;
      rerender({ tool: null, marks: [mark] });
      expect(parts(content, mark.id)[0]?.outerHTML).toBe(drawn);
      expect(ann(content, mark.id).style.clipPath).toBe(clip);
      // The stroke is 20 pt, 10 px on this page.
      expect(content.querySelector('svg [stroke-width]')?.getAttribute('stroke-width')).toBe('10');
    },
  );

  it.each<[AnnotationLayerProps['shape'], Record<string, unknown>]>([
    [undefined, { shape: 'square' }],
    ['circle', { shape: 'circle' }],
    ['line', { shape: 'line', rect: [300, 200, 100, 100], strokes: [[300, 200, 100, 100]] }],
  ])('draws a %s from a drag', async (shape, extra) => {
    const { onCreate } = show({ tool: 'shapes', ...(shape === undefined ? {} : { shape }) });
    await drag(at(300, 200), at(100, 100));
    expect(onCreate).toHaveBeenCalledWith({
      id: expect.any(String),
      kind: 'shapes',
      pageIndex: 0,
      quads: [[100, 100, 300, 200]],
      color: '#ff0000',
      opacity: 0.5,
      contents: '',
      author: 'Ada',
      createdAt: expect.any(String),
      thickness: 3,
      ...extra,
    });
  });

  it("draws nothing when a text tool is dragged: the browser's selection is the gesture", async () => {
    const { onCreate, content } = show({ tool: 'underline' });
    await press(at(100, 100));
    await moveTo(at(300, 300));
    expect(content.querySelector('span[aria-hidden]')).toBeNull();
    await release(at(300, 300));
    expect(onCreate).not.toHaveBeenCalled();
  });

  it('draws a line straight across and straight down the page', async () => {
    const { onCreate } = show({ tool: 'shapes', shape: 'line' });
    await drag(at(100, 100), at(250, 100));
    await drag(at(100, 100), at(100, 250));
    expect(onCreate.mock.calls.map(([mark]) => mark.rect)).toEqual([
      [100, 100, 250, 100],
      [100, 100, 100, 250],
    ]);
  });

  it.each<[AnnotationTool, AnnotationLayerProps['shape']]>([
    ['shapes', 'square'],
    ['shapes', 'circle'],
    ['shapes', 'line'],
    ['link', undefined],
  ])('draws with the %s tool (%s) from a click on each of two corners', async (tool, shape) => {
    const { onCreate, onRegion, content } = show({
      tool,
      ...(shape === undefined ? {} : { shape }),
    });
    await click(at(100, 100));
    // Between the clicks the box follows the pointer.
    await moveTo(at(300, 200));
    expect(content.querySelector(PREVIEW)).not.toBeNull();
    await click(at(400, 250));
    if (tool === 'link') {
      expect(onRegion).toHaveBeenCalledExactlyOnceWith({ pageIndex: 0, rect: [100, 100, 400, 250] });
    } else {
      expect(onCreate).toHaveBeenCalledTimes(1);
      expect(onCreate.mock.calls[0]?.[0]).toMatchObject({ shape, quads: [[100, 100, 400, 250]] });
    }
    expect(content.querySelector(PREVIEW)).toBeNull();
  });

  it.each<[AnnotationTool, AnnotationLayerProps['shape']]>([
    ['shapes', 'square'],
    ['shapes', 'line'],
    ['link', undefined],
  ])('draws what is dragged with the %s tool (%s), whatever was clicked before', async (tool, shape) => {
    const { onCreate, onRegion, content } = show({ tool, ...(shape === undefined ? {} : { shape }) });
    const drawn = () => [
      ...onCreate.mock.calls.map(([mark]) => mark.quads[0]),
      ...onRegion.mock.calls.map(([region]) => region.rect),
    ];
    // A stray click, then a drag elsewhere.
    await click(at(500, 600));
    await drag(at(100, 100), at(200, 110), at(300, 140));
    expect(drawn()).toEqual([[100, 100, 300, 140]]);
    // A stray click, Escape, then a drag.
    await click(at(500, 600));
    await user().keyboard('{Escape}');
    await drag(at(100, 200), at(300, 240));
    expect(drawn()).toEqual([
      [100, 100, 300, 140],
      [100, 200, 300, 240],
    ]);
    expect(content.querySelector(PREVIEW)).toBeNull();
  });

  it('takes a click that trembles for a click, by its distance on the screen', async () => {
    const { onCreate } = show({ tool: 'shapes' });
    const trembling = async (from: Client) => {
      await press(from);
      await moveTo({ clientX: from.clientX + 4, clientY: from.clientY + 4 });
      await release({ clientX: from.clientX + 4, clientY: from.clientY + 4 });
    };
    // 4 px are 8 pt on this page, drawn at half its size.
    await trembling(at(100, 100));
    expect(onCreate).not.toHaveBeenCalled();
    await trembling(at(300, 200));
    expect(onCreate.mock.calls.map(([mark]) => mark.quads[0])).toEqual([[100, 100, 308, 208]]);
  });

  it('forgets a drag too flat to be a box, so the next drag marks its own area', async () => {
    const { opened } = linkOnPage();
    const { onCreate, content } = show({ tool: 'shapes' });
    await drag(at(100, 300), at(300, 301));
    expect(content.querySelector(PREVIEW)).toBeNull();
    // It made nothing, so the link it began on keeps its click.
    expect(opened).toHaveBeenCalledTimes(1);
    await drag(at(100, 290), at(300, 312));
    expect(onCreate.mock.calls.map(([mark]) => mark.quads[0])).toEqual([[100, 290, 300, 312]]);
  });

  it('takes a press that leaves the page for a drag, not for the opposite corner', async () => {
    const { onCreate } = show({ tool: 'shapes' });
    await click(at(100, 100));
    await press(at(300, 300));
    await moveTo({ clientX: 5, clientY: 5 });
    await release({ clientX: 5, clientY: 5 });
    await press(at(300, 300));
    await moveTo(at(400, 200, 1));
    await release(at(400, 200, 1));
    expect(onCreate).not.toHaveBeenCalled();
  });

  it('keeps the first corner waiting after a second click too close to it', async () => {
    const { onCreate } = show({ tool: 'shapes' });
    await click(at(100, 100));
    await click(at(300, 101));
    expect(onCreate).not.toHaveBeenCalled();
    await click(at(300, 200));
    expect(onCreate.mock.calls.map(([mark]) => mark.quads[0])).toEqual([[100, 100, 300, 200]]);
  });

  it('drops the first corner when the viewer shows another document', async () => {
    const { onCreate, rerender } = show({ tool: 'shapes' });
    await click(at(100, 100));
    rerender({ tool: 'shapes', viewer: fakeViewer() });
    await click(at(300, 200));
    expect(onCreate).not.toHaveBeenCalled();
  });

  it('takes two taps, which report no movement between them', async () => {
    const { onCreate } = show({ tool: 'shapes' });
    for (const [pointerId, point] of [at(100, 100), at(300, 200)].entries()) {
      fireEvent.pointerDown(page, { ...point, button: 0, pointerId });
      fireEvent.pointerUp(page, { ...point, button: 0, pointerId });
    }
    expect(onCreate.mock.calls[0]?.[0].quads).toEqual([[100, 100, 300, 200]]);
  });

  it('starts again on another page: a shape belongs to one', async () => {
    const { onCreate } = show({ tool: 'shapes' });
    await click(at(100, 100));
    await click(at(200, 200, 1));
    expect(onCreate).not.toHaveBeenCalled();
    await click(at(300, 300, 1));
    expect(onCreate.mock.calls[0]?.[0]).toMatchObject({ pageIndex: 1, quads: [[200, 200, 300, 300]] });
  });

  it('leaves a click beside the page to the shell while the first corner waits', async () => {
    const { onCreate } = show({ tool: 'shapes' });
    await click(at(100, 100));
    await moveTo(at(300, 200));
    const button = document.createElement('button');
    document.body.append(button);
    under = button;
    await press(at(300, 200), button);
    await release(at(300, 200), button);
    expect(onCreate).not.toHaveBeenCalled();
  });

  it('selects the mark a click is on instead of placing a first corner', async () => {
    const onPick = vi.fn(() => true);
    const { onCreate, content } = show({ tool: 'shapes', onPick });
    await click(at(100, 100));
    expect(onPick).toHaveBeenCalledExactlyOnceWith(at(100, 100).clientX, at(100, 100).clientY);
    await moveTo(at(300, 200));
    expect(content.querySelector(PREVIEW)).toBeNull();
    await click(at(300, 200));
    expect(onCreate).not.toHaveBeenCalled();
  });

  it('leaves no corner waiting when the click after it selects a mark on another page', async () => {
    const onPick = vi.fn(() => false);
    const { onCreate } = show({ tool: 'shapes', onPick });
    await click(at(100, 100));
    onPick.mockReturnValueOnce(true);
    await click(at(200, 200, 1));
    await click(at(300, 200));
    expect(onPick).toHaveBeenCalledTimes(3);
    expect(onCreate).not.toHaveBeenCalled();
  });

  it('draws with a drag that starts on a mark, and closes a waiting box on one', async () => {
    const onPick = vi.fn(() => true);
    const { onCreate } = show({ tool: 'shapes', onPick });
    await drag(at(100, 100), at(300, 200));
    expect(onCreate).toHaveBeenCalledTimes(1);
    expect(onPick).not.toHaveBeenCalled();

    onPick.mockReturnValueOnce(false);
    await click(at(100, 100));
    await click(at(300, 200));
    expect(onCreate).toHaveBeenCalledTimes(2);
    expect(onPick).toHaveBeenCalledTimes(1);
  });

  it('opens no text box on a mark the press selects', async () => {
    const onPick = vi.fn(() => true);
    show({ tool: 'freetext', onPick });
    await click(at(100, 100));
    expect(screen.queryByRole('textbox')).toBeNull();
    onPick.mockReturnValue(false);
    await click(at(300, 200));
    expect(screen.getByRole('textbox')).toBeTruthy();
  });

  it('drops the first corner on Escape', async () => {
    const { onCreate, content } = show({ tool: 'shapes' });
    await click(at(100, 100));
    await moveTo(at(300, 200));
    await user().keyboard('{Escape}');
    expect(content.querySelector(PREVIEW)).toBeNull();
    await click(at(300, 200));
    expect(onCreate).not.toHaveBeenCalled();
  });

  it('hands over no link area for a page that left the screen during the drag', async () => {
    const { viewer, state } = switchable();
    const { onRegion } = show({ tool: 'link', viewer });
    await press(at(100, 100));
    await moveTo(at(300, 200));
    state.hidden = true;
    await release(at(300, 200));
    expect(onRegion).not.toHaveBeenCalled();
  });

  it('draws nothing from a drag under three points on either side', async () => {
    const { onCreate, onRegion } = show({ tool: 'shapes' });
    await drag(at(100, 100), at(101, 101));
    await drag(at(100, 100), at(300, 101));
    await drag(at(100, 100), at(101, 300));
    expect(onCreate).not.toHaveBeenCalled();
    expect(onRegion).not.toHaveBeenCalled();
  });

  it("hands the link tool's rectangle to the shell instead of creating a mark", async () => {
    const { onCreate, onRegion } = show({ tool: 'link' });
    await drag(at(300, 200), at(100, 100));
    expect(onRegion).toHaveBeenCalledWith({ pageIndex: 0, rect: [100, 100, 300, 200] });
    expect(onCreate).not.toHaveBeenCalled();
  });

  it('lets the link tool run without handlers', async () => {
    const { onCreate } = show({ tool: 'link', onRegion: undefined });
    await drag(at(100, 100), at(300, 200));
    expect(onCreate).not.toHaveBeenCalled();
  });
});

describe('a press that belongs to a selected mark', () => {
  it.each<[AnnotationTool]>([['shapes'], ['freetext'], ['ink']])(
    'starts nothing with the %s tool; a press beside the mark does',
    async (tool) => {
      const onStart = vi.fn();
      const { content } = show({ tool, onStart, isTaken: (x) => x === at(100, 100).clientX });
      await user().pointer({ keys: '[MouseLeft>]', target: content, coords: at(100, 100) });
      expect(onStart).not.toHaveBeenCalled();
      expect(screen.queryByRole('textbox')).toBeNull();
      await user().pointer({ keys: '[MouseLeft>]', target: content, coords: at(300, 300) });
      expect(onStart).toHaveBeenCalledTimes(1);
    },
  );
});

describe('notes', () => {
  it('places a note centred on the click and cancels the press', async () => {
    const { onCreate } = show({ tool: 'note' });
    expect(fireEvent.pointerDown(page, { ...at(300, 300), button: 0, pointerId: 1 })).toBe(false);
    expect(onCreate).toHaveBeenCalledWith({
      id: expect.any(String),
      kind: 'note',
      pageIndex: 0,
      quads: [],
      color: '#ff0000',
      opacity: 0.5,
      contents: '',
      author: 'Ada',
      createdAt: expect.any(String),
      thickness: 3,
      rect: [288, 288, 312, 312],
    });
  });

  it('keeps a note inside the page at every edge', async () => {
    const { onCreate } = show({ tool: 'note' });
    await click(at(2, 2));
    await click(at(599, 799));
    await click(at(590, 5));
    await click(at(5, 790));
    expect(onCreate.mock.calls.map(([mark]) => mark.rect)).toEqual([
      [0, 0, 24, 24],
      [576, 776, 600, 800],
      [576, 0, 600, 24],
      [0, 776, 24, 800],
    ]);
  });

  it("places an unclamped note when the page's geometry is unknown", async () => {
    const { viewer, state } = switchable();
    state.noGeometry = true;
    const { onCreate } = show({ tool: 'note', viewer });
    await click(at(300, 300));
    expect(onCreate.mock.calls[0]?.[0].rect).toEqual([300, 300, 324, 324]);
  });

  it('cancels the click of the link a note is placed on', async () => {
    const { link, opened } = linkOnPage();
    const { onCreate } = show({ tool: 'note' });
    await click(at(300, 300));
    expect(onCreate).toHaveBeenCalledTimes(1);
    expect(opened).not.toHaveBeenCalled();
    expect(fireEvent.click(link)).toBe(true);
    expect(opened).toHaveBeenCalledTimes(1);
  });
});

async function click(coords: Client) {
  await press(coords);
  await release(coords);
}

describe('clicks that belong to a link', () => {
  it.each<[AnnotationTool]>([['shapes'], ['link'], ['ink']])(
    'swallows the click that follows a %s gesture drawn over a link, once',
    async (tool) => {
      const { link, opened } = linkOnPage();
      show({ tool });
      await drag(at(100, 100), at(300, 300));
      expect(opened).not.toHaveBeenCalled();
      expect(fireEvent.click(link)).toBe(true);
      expect(opened).toHaveBeenCalledTimes(1);
    },
  );

  it("leaves the link's click alone when the gesture produced nothing", async () => {
    const { opened } = linkOnPage();
    show({ tool: 'ink' });
    await click(at(100, 100));
    expect(opened).toHaveBeenCalledTimes(1);
  });

  it('swallows the click that placed the first corner over a link', async () => {
    const { opened } = linkOnPage();
    show({ tool: 'shapes' });
    await click(at(100, 100));
    expect(opened).not.toHaveBeenCalled();
  });

  it('swallows the click that selected a mark over a link while text is added', async () => {
    const { opened } = linkOnPage();
    show({ tool: 'freetext', onPick: () => true });
    await click(at(100, 100));
    expect(opened).not.toHaveBeenCalled();
  });

  it('leaves clicks alone when the gesture did not start on a link', async () => {
    const link = document.createElement('a');
    link.href = '#target';
    document.body.append(link);
    show({ tool: 'shapes' });
    await drag(at(100, 100), at(300, 300));
    expect(fireEvent.click(link)).toBe(true);
  });
});

describe('a drag that starts on a link', () => {
  afterEach(() => {
    window.getSelection()?.removeAllRanges();
    Reflect.deleteProperty(document, 'caretPositionFromPoint');
  });

  /**
   * A line of words, 10 points a letter from x = 100, with a link laid over it. As in the browser,
   * the caret is in the link until the text layer is being selected.
   */
  function linkOverWords(words = 'Fixture line one') {
    const { link, opened } = linkOnPage();
    const layer = document.createElement('div');
    layer.className = 'textLayer';
    const run = document.createElement('span');
    run.textContent = words;
    layer.append(run);
    page.prepend(layer);
    const left = at(100, 0).clientX;
    const letter = at(110, 0).clientX - left;
    Object.defineProperty(document, 'caretPositionFromPoint', {
      configurable: true,
      value: (x: number) => {
        if (!layer.classList.contains('selecting')) return { offsetNode: link, offset: 0 };
        const offset = Math.round((x - left) / letter);
        return offset > words.length || words === ''
          ? { offsetNode: layer, offset: 1 }
          : { offsetNode: run.firstChild, offset };
      },
    });
    vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(function (this: Range) {
      const {
        left: x,
        right,
        top,
        bottom,
      } = rectOf(100 + 10 * this.startOffset, 690, 100 + 10 * this.endOffset, 710);
      return [
        new DOMRect(x, Math.min(top, bottom), right - x, Math.abs(bottom - top)),
      ] as unknown as DOMRectList;
    });
    return { link, opened };
  }

  /** Press, the browser's `dragstart`, the moves and the release; whether the native drag starts. */
  function dragLink(link: Element, from: Client, ...through: Client[]): boolean {
    const pointer = { pointerId: 1, button: 0, isPrimary: true };
    fireEvent.pointerDown(link, { ...pointer, ...from });
    const native = fireEvent(link, new MouseEvent('dragstart', { bubbles: true, cancelable: true, ...from }));
    // A native drag takes the pointer away: no move and no release follow it.
    if (native) {
      fireEvent.pointerCancel(link, pointer);
      return true;
    }
    for (const point of through) fireEvent.pointerMove(link, { ...pointer, ...point });
    fireEvent.pointerUp(link, { ...pointer, ...through[through.length - 1] });
    return false;
  }

  it.each<[AnnotationTool]>([['highlight'], ['underline'], ['strikeout'], ['squiggly']])(
    'marks the words between the press and the release with %s, forwards and backwards',
    (tool) => {
      const { link, opened } = linkOverWords();
      const { onCreate } = show({ tool });
      for (const [from, to] of [
        [120, 170],
        [170, 120],
      ] as const) {
        onCreate.mockClear();
        expect(dragLink(link, at(from, 700), at(150, 700), at(to, 700))).toBe(false);
        expect(onCreate).toHaveBeenCalledTimes(1);
        const mark = onCreate.mock.calls[0]?.[0] as AnnotationMark;
        expect(mark.kind).toBe(tool);
        expect(mark.strokes).toBeUndefined();
        expect(mark.quads).toHaveLength(1);
        for (const [index, edge] of [120, 690, 170, 710].entries())
          expect(mark.quads[0]?.[index]).toBeCloseTo(edge, 3);
        // The click of that release is the gesture's; the next one is the link's again.
        fireEvent.click(link);
        expect(opened).not.toHaveBeenCalled();
      }
      fireEvent.click(link);
      expect(opened).toHaveBeenCalledTimes(1);
    },
  );

  it('ends at the last word reached when the pointer leaves the words', () => {
    const { link } = linkOverWords();
    const { onCreate } = show({ tool: 'underline' });
    dragLink(link, at(120, 700), at(250, 700), at(400, 700));
    expect(onCreate.mock.calls[0]?.[0].quads[0]?.[2]).toBeCloseTo(250, 3);
  });

  it('draws the marker freehand over a link that covers no words', () => {
    const { link } = linkOverWords('');
    const { onCreate } = show({ tool: 'highlight' });
    dragLink(link, at(120, 700), at(150, 700), at(170, 700));
    expect(onCreate).toHaveBeenCalledTimes(1);
    expect(onCreate.mock.calls[0]?.[0].strokes).toHaveLength(1);
  });

  it('leaves a plain click on the link to the link', () => {
    const { link, opened } = linkOverWords();
    const { onCreate } = show({ tool: 'underline' });
    const pointer = { pointerId: 1, button: 0, ...at(120, 700) };
    fireEvent.pointerDown(link, pointer);
    fireEvent.pointerUp(link, pointer);
    fireEvent.click(link);
    expect(opened).toHaveBeenCalledTimes(1);
    expect(onCreate).not.toHaveBeenCalled();
  });

  it('is the browser’s own while no tool that marks text is armed', () => {
    const { link } = linkOverWords();
    const { rerender } = show({ tool: 'underline' });
    rerender({ tool: null });
    expect(dragLink(link, at(120, 700))).toBe(true);
    rerender({ tool: 'underline', suspended: true });
    expect(dragLink(link, at(120, 700))).toBe(true);
  });

  it('leaves the drag of anything but a link to the browser', () => {
    show({ tool: 'underline' });
    expect(dragLink(page, at(120, 700))).toBe(true);
  });
});

describe('typed text', () => {
  const editor = () =>
    screen.getByRole('textbox', { name: 'Text to add to the page' }) as HTMLTextAreaElement;

  it('opens a focused box at the click, as wide as the page allows up to 220 points', async () => {
    show({ tool: 'freetext', fontSize: 20, textColor: '#0000ff' });
    await click(at(100, 100));
    const field = editor();
    expect(document.activeElement).toBe(field);
    expect(field.placeholder).toBe('Type your text…');
    expect([field.style.left, field.style.top, field.style.width]).toEqual(['150px', '100px', '110px']);
    expect(field.style.minHeight).toBe('14.5px');
    expect(field.style.color).toBe('#0000ff');
    expect(field.style.fontSize).toBe('10px');
    expect(field.style.padding).toBe('1px');
  });

  it("narrows the box near the page's right edge, but never below 40 points", async () => {
    show({ tool: 'freetext' });
    await click(at(500, 100));
    expect(editor().style.width).toBe('50px');
    fireEvent.keyDown(editor(), { key: 'Escape' });
    await click(at(590, 100));
    expect(editor().style.width).toBe('20px');
  });

  it('offers the full width when the page cannot be measured at the press', async () => {
    const { viewer } = switchable();
    const base = viewer.pageRect.bind(viewer);
    const rect = vi.spyOn(viewer, 'pageRect');
    rect.mockReturnValueOnce(null);
    rect.mockImplementation(base);
    show({ tool: 'freetext', viewer });
    await click(at(590, 100));
    expect(editor().style.width).toBe('110px');
  });

  it('commits what was typed when the field loses focus', async () => {
    const { onCreate } = show({ tool: 'freetext', fontSize: 12, textColor: '#0000ff' });
    await click(at(100, 100));
    await user().keyboard('Hello  ');
    await user().tab();
    expect(onCreate).toHaveBeenCalledTimes(1);
    expect(onCreate).toHaveBeenCalledWith({
      id: expect.any(String),
      kind: 'freetext',
      pageIndex: 0,
      quads: [],
      color: '#0000ff',
      opacity: 1,
      contents: 'Hello',
      author: 'Ada',
      createdAt: expect.any(String),
      thickness: 3,
      fontSize: 12,
      rect: [100, 100, 320, 119],
    });
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('sizes the box by the lines the text measured, and clamps the font size', async () => {
    const { onCreate } = show({ tool: 'freetext', fontSize: 500 });
    await click(at(100, 100));
    const field = editor();
    Object.defineProperty(field, 'scrollHeight', { value: 200, configurable: true });
    await user().keyboard('tall');
    await user().tab();
    // 200 px / 0.5 = 400 pt; (400 - 4) / (200 × 1.25) = 1.58 → 2 lines of 250 pt + padding.
    expect(onCreate.mock.calls[0]?.[0]).toMatchObject({ fontSize: 200 });
    const rect = onCreate.mock.calls[0]?.[0].rect as number[];
    expect((rect[3] as number) - (rect[1] as number)).toBe(504);
  });

  it('grows the field with its text as it is typed', async () => {
    show({ tool: 'freetext' });
    await click(at(100, 100));
    const field = editor();
    Object.defineProperty(field, 'scrollHeight', { value: 42, configurable: true });
    await user().keyboard('x');
    expect(field.style.height).toBe('42px');
  });

  it('commits with Ctrl+Enter and with Cmd+Enter, and keeps a plain Enter and other keys for the text', async () => {
    const { onCreate } = show({ tool: 'freetext' });
    await click(at(100, 100));
    await user().keyboard('one{Enter}two');
    expect(onCreate).not.toHaveBeenCalled();
    expect(editor().value).toBe('one\ntwo');
    await user().keyboard('{Control>}{Enter}{/Control}');
    expect(onCreate).toHaveBeenCalledTimes(1);
    expect(onCreate.mock.calls[0]?.[0].contents).toBe('one\ntwo');
    await click(at(100, 300));
    await user().keyboard('three{Meta>}{Enter}{/Meta}');
    expect(onCreate).toHaveBeenCalledTimes(2);
    expect(onCreate.mock.calls[1]?.[0].contents).toBe('three');
  });

  it('discards the box on Escape, without a mark', async () => {
    const { onCreate } = show({ tool: 'freetext' });
    await click(at(100, 100));
    await user().keyboard('typed{Escape}');
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(onCreate).not.toHaveBeenCalled();
  });

  it.each([
    ['Ctrl+Enter', '{Control>}{Enter}{/Control}', 1],
    ['Escape', '{Escape}', 0],
  ])('leaves the focus on the pages after %s', async (_name, keys, created) => {
    host.setAttribute('data-page-scroller', '');
    host.tabIndex = 0;
    const { onCreate } = show({ tool: 'freetext' });
    await click(at(100, 100));
    await user().keyboard(`typed${keys}`);
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(onCreate).toHaveBeenCalledTimes(created);
    expect(document.activeElement).toBe(host);
  });

  it('creates no mark from an empty or blank box', async () => {
    const { onCreate } = show({ tool: 'freetext' });
    await click(at(100, 100));
    await user().keyboard('  {Enter}  ');
    await user().tab();
    expect(onCreate).not.toHaveBeenCalled();
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('commits the open box with a press elsewhere instead of opening a second one', async () => {
    const { onCreate } = show({ tool: 'freetext' });
    await click(at(100, 100));
    await user().keyboard('first');
    await click(at(300, 300));
    expect(onCreate).toHaveBeenCalledTimes(1);
    expect(onCreate.mock.calls[0]?.[0].contents).toBe('first');
    expect(screen.queryByRole('textbox')).toBeNull();
    await click(at(300, 300));
    expect(editor().style.left).toBe('250px');
  });

  it('keeps a press inside the open box for the box', async () => {
    show({ tool: 'freetext' });
    await click(at(100, 100));
    const field = editor();
    under = field;
    await press(at(100, 100), field);
    await release(at(100, 100), field);
    expect(editor()).toBe(field);
  });

  it('drops an uncommitted box when the tool is disarmed', async () => {
    const { onCreate, rerender } = show({ tool: 'freetext' });
    await click(at(100, 100));
    await user().keyboard('typed');
    rerender({ tool: 'ink' });
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(onCreate).not.toHaveBeenCalled();
  });

  it('creates no mark when the page left the screen before the field lost focus', async () => {
    const { viewer, state } = switchable();
    const { onCreate } = show({ tool: 'freetext', viewer });
    await click(at(100, 100));
    await user().keyboard('lost');
    state.hidden = true;
    await user().tab();
    expect(onCreate).not.toHaveBeenCalled();
  });

  it('removes the field when the page is no longer on screen', async () => {
    const { viewer, state } = switchable();
    const { rerender } = show({ tool: 'freetext', viewer });
    await click(at(100, 100));
    state.hidden = true;
    rerender({ tool: 'freetext', viewer, layout: 1 });
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('cancels the link click when the box was opened over a link', async () => {
    const { opened } = linkOnPage();
    show({ tool: 'freetext' });
    await click(at(100, 100));
    expect(opened).not.toHaveBeenCalled();
  });

  it('stores the box upright on a turned page, as the counter-turn in its own rotation', async () => {
    const turned: FakePage = {
      rect: { x: 100, y: 50, width: 400, height: 300 },
      box: { x: 0, y: 0, width: 600, height: 800 },
      rotation: 90,
    };
    const { onCreate } = show({ tool: 'freetext', viewer: fakeViewer({ pages: [turned] }) });
    await click(clientOf({ x: 100, y: 100 }, 0, [turned]));
    const width = Number.parseFloat(editor().style.width) / 0.5;
    await user().keyboard('turned');
    await user().tab();
    const mark = onCreate.mock.calls[0]?.[0] as AnnotationMark;
    expect(mark.rotation).toBe(270);
    const rect = mark.rect as readonly number[];
    expect((rect[2] as number) - (rect[0] as number)).toBeCloseTo(width, 6);
    expect((rect[3] as number) - (rect[1] as number)).toBeCloseTo(19, 6);
  });
});

describe('placing a mark with Enter', () => {
  const editor = () => screen.getByRole('textbox', { name: 'Text to add to the page' });

  it('opens a text box in the middle of the visible part of the page, with the caret in it', async () => {
    // The page covers 100…400 by 50…450 px; the pane shows it from y = 250 down.
    pane = new DOMRect(0, 250, 1000, 1000);
    const { onCreate } = show({ tool: 'freetext', fontSize: 12 });
    await user().keyboard('{Enter}');
    const field = editor();
    expect(document.activeElement).toBe(field);
    // 220 × 19 pt is 110 × 9.5 px around (250, 350).
    expect([field.style.left, field.style.top, field.style.width]).toEqual(['195px', '345.25px', '110px']);
    // The Enter that opened the box types nothing into it.
    await user().keyboard('Hello');
    expect((field as HTMLTextAreaElement).value).toBe('Hello');
    await user().keyboard('{Control>}{Enter}{/Control}');
    expect(onCreate.mock.calls[0]?.[0]).toMatchObject({ kind: 'freetext', contents: 'Hello' });
  });

  it('places a note, a shape, a line and a link area there', async () => {
    const { onCreate, onRegion, rerender } = show({ tool: 'note', currentPage: 1 });
    await user().keyboard('{Enter}');
    rerender({ tool: 'shapes', shape: 'square', currentPage: 1 });
    await user().keyboard('{Enter}');
    rerender({ tool: 'shapes', shape: 'line', currentPage: 1 });
    await user().keyboard('{Enter}');
    rerender({ tool: 'link', currentPage: 1 });
    await user().keyboard('{Enter}');
    // The page's middle is (300, 400) pt; a box is 144 × 72 pt.
    expect(
      onCreate.mock.calls.map(([mark]) => [mark.kind, mark.pageIndex, mark.rect ?? mark.quads[0]]),
    ).toEqual([
      ['note', 1, [288, 388, 312, 412]],
      ['shapes', 1, [228, 364, 372, 436]],
      ['shapes', 1, [228, 400, 372, 400]],
    ]);
    expect(onRegion).toHaveBeenCalledExactlyOnceWith({ pageIndex: 1, rect: [228, 364, 372, 436] });
  });

  it('shrinks a box to the part of the page that shows', async () => {
    pane = new DOMRect(380, 440, 1000, 1000);
    const { onCreate } = show({ tool: 'shapes' });
    await user().keyboard('{Enter}');
    expect(onCreate.mock.calls[0]?.[0].quads).toEqual([[560, 780, 600, 800]]);
  });

  it('places nothing when none of the page shows', async () => {
    pane = new DOMRect(0, 460, 1000, 1000);
    const { viewer, state } = switchable();
    const { onCreate } = show({ tool: 'shapes', viewer });
    await user().keyboard('{Enter}');
    pane = new DOMRect(410, 0, 1000, 1000);
    await user().keyboard('{Enter}');
    pane = new DOMRect(0, 0, 1000, 1000);
    state.hidden = true;
    await user().keyboard('{Enter}');
    expect(onCreate).not.toHaveBeenCalled();
  });

  it.each<[AnnotationTool]>([['ink'], ['highlight'], ['underline']])(
    'does nothing for the %s tool, which needs a stroke or a selection',
    async (tool) => {
      const { onCreate } = show({ tool });
      await user().keyboard('{Enter}');
      expect(onCreate).not.toHaveBeenCalled();
    },
  );

  it('leaves Enter to an open dialog, even while nothing in it has the focus', async () => {
    const { onCreate } = show({ tool: 'note' });
    const dialog = render(
      <Dialog.Root open>
        <Dialog>
          <Dialog.Title>Open dialog</Dialog.Title>
        </Dialog>
      </Dialog.Root>,
    );
    await screen.findByText('Open dialog');
    fireEvent.keyDown(document.body, { key: 'Enter' });
    expect(onCreate).not.toHaveBeenCalled();
    dialog.unmount();
    fireEvent.keyDown(document.body, { key: 'Enter' });
    expect(onCreate).toHaveBeenCalledTimes(1);
  });

  it('is heard on the page, and left to a control, a link or a shortcut that has the key', async () => {
    const { onCreate } = show({ tool: 'note' });
    const text = document.createElement('div');
    text.className = 'textLayer';
    text.tabIndex = 0;
    const link = document.createElement('a');
    link.href = '#target';
    const field = document.createElement('input');
    page.append(text, link, field);
    const button = document.createElement('button');
    document.body.append(button);
    for (const target of [link, field, button]) fireEvent.keyDown(target, { key: 'Enter' });
    fireEvent.keyDown(window, { key: 'Enter' });
    for (const held of ['ctrlKey', 'metaKey', 'altKey', 'shiftKey', 'repeat']) {
      fireEvent.keyDown(text, { key: 'Enter', [held]: true });
    }
    expect(onCreate).not.toHaveBeenCalled();
    text.focus();
    await user().keyboard('{Enter}');
    expect(onCreate).toHaveBeenCalledTimes(1);
  });
});

describe('a text box and a command that writes the document', () => {
  const editor = () => screen.queryByRole<HTMLTextAreaElement>('textbox');

  it('puts the typed text on the page once, with the caret still in the box', async () => {
    const openText = createRef<OpenText>();
    const { onCreate } = show({ tool: 'freetext', openText });
    expect(openText.current?.commit()).toBe(true);
    expect(onCreate).not.toHaveBeenCalled();
    await click(at(100, 100));
    await user().keyboard('plain words');
    act(() => expect(openText.current?.commit()).toBe(true));
    expect(onCreate.mock.calls.map(([mark]) => mark.contents)).toEqual(['plain words']);
    expect(editor()).toBeNull();
    act(() => expect(openText.current?.commit()).toBe(true));
    expect(onCreate).toHaveBeenCalledTimes(1);
  });

  it('keeps the box, unchanged, while an operation holds the document, and commits it afterwards', async () => {
    const { onCreate, rerender } = show({ tool: 'freetext' });
    await click(at(100, 100));
    await user().keyboard('plain words');
    rerender({ tool: 'freetext', suspended: true });
    expect(editor()?.value).toBe('plain words');
    expect(editor()?.readOnly).toBe(true);
    fireEvent.blur(editor() as HTMLElement);
    expect(onCreate).not.toHaveBeenCalled();
    rerender({ tool: 'freetext' });
    expect(editor()?.value).toBe('plain words');
    fireEvent.blur(editor() as HTMLElement);
    expect(onCreate.mock.calls.map(([mark]) => mark.contents)).toEqual(['plain words']);
  });

  it('draws nothing while it is suspended', async () => {
    const { onCreate } = show({ tool: 'shapes', suspended: true });
    await drag(at(100, 100), at(300, 200));
    expect(onCreate).not.toHaveBeenCalled();
  });
});

describe('typed text the font cannot write', () => {
  beforeEach(useFontOrigin);

  const editor = () => screen.getByRole<HTMLTextAreaElement>('textbox');

  /** Arm the text tool and wait until its font is read. */
  async function type(text: string, overrides: Partial<AnnotationLayerProps> = {}) {
    const shown = show({ tool: 'freetext', ...overrides });
    await act(async () => void (await loadFreeTextCheck()));
    await click(at(100, 100));
    await user().keyboard(text);
    return shown;
  }

  it('stays in its box, which names the characters and has the caret, until it is corrected', async () => {
    // Pages that can take the focus do not take it from refused text.
    host.setAttribute('data-page-scroller', '');
    host.tabIndex = 0;
    const { onCreate } = await type('10 → 20 ✓');
    await user().keyboard('{Control>}{Enter}{/Control}');
    expect(onCreate).not.toHaveBeenCalled();
    expect(editor().value).toBe('10 → 20 ✓');
    expect(document.activeElement).toBe(editor());
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toBe(t('error.glyph-missing.message', { chars: '→ ✓' }));
    expect(editor().getAttribute('aria-invalid')).toBe('true');
    expect(editor().getAttribute('aria-describedby')).toBe(alert.id);

    await user().clear(editor());
    await user().keyboard('10 to 20');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(editor().getAttribute('aria-invalid')).toBeNull();
    await user().keyboard('{Control>}{Enter}{/Control}');
    expect(onCreate.mock.calls[0]?.[0].contents).toBe('10 to 20');
  });

  it('takes the caret back when the page is pressed after the focus went elsewhere', async () => {
    const { onCreate } = await type('10 → 20');
    const button = document.createElement('button');
    document.body.append(button);
    act(() => button.focus());
    await click(at(300, 300));
    expect(document.activeElement).toBe(editor());
    expect(editor().value).toBe('10 → 20');
    expect(onCreate).not.toHaveBeenCalled();
  });

  it('answers a command that writes the document with no, until it is corrected', async () => {
    const openText = createRef<OpenText>();
    const { onCreate } = await type('10 → 20', { openText });
    act(() => expect(openText.current?.commit()).toBe(false));
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(document.activeElement).toBe(editor());
    await user().clear(editor());
    await user().keyboard('10 to 20');
    act(() => expect(openText.current?.commit()).toBe(true));
    expect(onCreate.mock.calls.map(([mark]) => mark.contents)).toEqual(['10 to 20']);
  });

  it('answers no while the tool is suspended too', async () => {
    const openText = createRef<OpenText>();
    const { rerender } = await type('10 → 20{Control>}{Enter}{/Control}', { openText });
    rerender({ tool: 'freetext', openText, suspended: true });
    expect(openText.current?.commit()).toBe(false);
    expect(editor().value).toBe('10 → 20');
  });

  it('is kept when another tool is armed, and goes with Escape', async () => {
    const { rerender } = await type('≥ 5 ✓');
    const button = document.createElement('button');
    document.body.append(button);
    act(() => button.focus());
    // The focus went to the control that was pressed, and stays there.
    expect(document.activeElement).toBe(button);
    rerender({ tool: 'ink' });
    expect(editor().value).toBe('≥ 5 ✓');
    fireEvent.keyDown(editor(), { key: 'Escape' });
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('leaves the writer to refuse it when the font cannot be read here', async () => {
    const fetchFont = vi.fn(async () => new Response('', { status: 404 }));
    vi.stubGlobal('fetch', fetchFont);
    vi.resetModules();
    const { AnnotationLayer: Fresh } = await import('./AnnotationLayer');
    const { props, view, onCreate } = show();
    view.rerender(<Fresh {...props} tool="freetext" />);
    await vi.waitFor(() => expect(fetchFont).toHaveBeenCalled());
    await click(at(100, 100));
    await user().keyboard('10 → 20{Control>}{Enter}{/Control}');
    expect(onCreate).toHaveBeenCalledTimes(1);
  });
});

describe('a text box whose layer goes and comes back', () => {
  beforeEach(useFontOrigin);

  const editor = () => screen.getByRole<HTMLTextAreaElement>('textbox');

  /** What the shell keeps for one document. */
  function keeper(documentId = 'first') {
    let kept: OpenTextBox | null = null;
    return {
      documentId,
      read: () => kept,
      keep: (box: OpenTextBox | null) => {
        kept = box;
      },
    };
  }

  /** Type into a box, take the layer away and show it again with `next`. */
  async function typedAndBack(text: string, next: Partial<AnnotationLayerProps> = {}) {
    const openTextKeeper = keeper();
    const openText = createRef<OpenText>();
    const first = show({ tool: 'freetext', openTextKeeper });
    await act(async () => void (await loadFreeTextCheck()));
    await click(at(100, 100));
    await user().keyboard(text);
    first.view.rerender(null);
    expect(screen.queryByRole('textbox')).toBeNull();
    const props = { ...first.props, tool: null, openText, ...next };
    const back = () => first.view.rerender(<AnnotationLayer {...props} />);
    back();
    return { ...first, back, openTextKeeper, openText };
  }

  it('shows refused text again with its message, leaves the focus alone, and refuses it at once', async () => {
    const { onCreate, openText, openTextKeeper } = await typedAndBack('10 → 20{Control>}{Enter}{/Control}');
    expect(editor().value).toBe('10 → 20');
    expect(document.activeElement).toBe(document.body);
    expect(screen.getByRole('alert').textContent).toBe(t('error.glyph-missing.message', { chars: '→' }));
    act(() => expect(openText.current?.commit()).toBe(false));

    await user().clear(editor());
    expect(openTextKeeper.read()).toBeNull();
    await user().keyboard('10 to 20');
    act(() => expect(openText.current?.commit()).toBe(true));
    expect(onCreate.mock.calls.map(([mark]) => mark.contents)).toEqual(['10 to 20']);
    expect(openTextKeeper.read()).toBeNull();
  });

  it('puts the message under the text at the zoom the document comes back in', async () => {
    const height = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(40);
    // A quarter pixel per point, where the text was typed at half a pixel.
    const small: FakePage = {
      rect: { x: 100, y: 50, width: 150, height: 200 },
      box: { x: 0, y: 0, width: 600, height: 800 },
      rotation: 0,
    };
    await typedAndBack('10 → 20{Control>}{Enter}{/Control}', { viewer: fakeViewer({ pages: [small] }) });
    const top = Number.parseFloat(editor().style.top);
    expect(Number.parseFloat(screen.getByRole('alert').style.top)).toBe(top + 20 + 4);
    height.mockRestore();
  });

  it('shows text that was still being typed, in all its lines, and checks it without the tool', async () => {
    const lines = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(42);
    const { onCreate, openText } = await typedAndBack('10 → 20');
    expect(editor().value).toBe('10 → 20');
    expect(editor().style.height).toBe('42px');
    expect(screen.queryByRole('alert')).toBeNull();
    await act(async () => void (await loadFreeTextCheck()));
    act(() => expect(openText.current?.commit()).toBe(false));
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(onCreate).not.toHaveBeenCalled();
    lines.mockRestore();
  });

  it('is gone for good after Escape', async () => {
    const { view, back, openTextKeeper } = await typedAndBack('10 → 20{Control>}{Enter}{/Control}');
    fireEvent.keyDown(editor(), { key: 'Escape' });
    expect(openTextKeeper.read()).toBeNull();
    view.rerender(null);
    back();
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('leaves the words with their document when the next one comes to the front without the tool', async () => {
    const [first, second] = [keeper(), keeper('second')];
    const waiting: OpenTextBox = { text: 'other', pageIndex: 0, x: 1, y: 1, width: 220, refused: null };
    second.keep(waiting);
    const { rerender, onCreate } = show({ tool: 'freetext', openTextKeeper: first });
    await click(at(100, 100));
    await user().keyboard('typed');
    // One render has the next document and its tool over the pages of the first; then the layer goes.
    rerender({ tool: null, openTextKeeper: second });
    expect(first.read()?.text).toBe('typed');
    fireEvent.change(editor(), { target: { value: 'typed on' } });
    expect(first.read()?.text).toBe('typed on');
    expect(second.read()).toBe(waiting);
    expect(onCreate).not.toHaveBeenCalled();
  });

  it.each([
    ['refused text and gives it the caret', '10 → 20{Control>}{Enter}{/Control}', '10 → 20', []],
    ['accepted text, which it puts on the page', 'plain words', undefined, ['plain words']],
  ])('opens no empty box over %s with Enter', async (_what, typed, left, created) => {
    const { onCreate } = await typedAndBack(typed, { tool: 'freetext' });
    await user().keyboard('{Enter}');
    const field = screen.queryByRole<HTMLTextAreaElement>('textbox');
    expect(field?.value).toBe(left);
    if (field !== null) expect(document.activeElement).toBe(field);
    expect(onCreate.mock.calls.map(([mark]) => mark.contents)).toEqual(created);
  });

  it('says that words are left while an operation holds the document, and that none are in an empty box', async () => {
    const openText = createRef<OpenText>();
    const { onCreate, rerender } = show({ tool: 'freetext', openText });
    await click(at(100, 100));
    rerender({ tool: 'freetext', openText, suspended: true });
    expect(openText.current?.commit()).toBe(true);
    rerender({ tool: 'freetext', openText });
    await user().keyboard('words');
    rerender({ tool: 'freetext', openText, suspended: true });
    expect(openText.current?.commit()).toBe(false);
    expect(editor().value).toBe('words');
    expect(onCreate).not.toHaveBeenCalled();
  });

  it('shows a box whose page is gone on the nearest one, inside it, where it is corrected', async () => {
    const openTextKeeper = keeper();
    openTextKeeper.keep({
      text: '10 → 20',
      pageIndex: 7,
      x: 900,
      y: 2,
      width: 220,
      refused: { chars: '→', below: 20 },
    });
    const openText = createRef<OpenText>();
    const { onCreate } = show({ openTextKeeper, openText });
    // The last page there is, 40 pt from the edges the box was beyond.
    const { left, top } = editor().style;
    const corner = markPageFrameOf(fakeViewer(), 1)?.toScreen({ x: 560, y: 40 });
    expect([left, top]).toEqual([`${corner?.x}px`, `${corner?.y}px`]);
    act(() => expect(openText.current?.commit()).toBe(false));
    fireEvent.change(editor(), { target: { value: '10 to 20' } });
    expect(openTextKeeper.read()?.pageIndex).toBe(1);
    act(() => expect(openText.current?.commit()).toBe(true));
    expect(onCreate.mock.calls.map(([mark]) => [mark.pageIndex, mark.contents])).toEqual([[1, '10 to 20']]);
  });

  it.each([
    ['keeps the words', 'typed', 1],
    ['drops an empty box', ' ', 0],
  ])('%s that wait for an operation when another tool is armed', async (_what, text, left) => {
    const { rerender } = show({ tool: 'freetext' });
    await click(at(100, 100));
    await user().keyboard(text);
    rerender({ tool: 'freetext', suspended: true });
    act(() => editor().blur());
    rerender({ tool: 'ink', suspended: true });
    expect(screen.queryAllByRole('textbox')).toHaveLength(left);
  });

  it('keeps the words while their page is not laid out, and says they are not on it', async () => {
    const { viewer, state } = switchable();
    const openText = createRef<OpenText>();
    const { onCreate, rerender } = show({ tool: 'freetext', viewer, openText });
    await click(at(100, 100));
    state.hidden = true;
    rerender({ tool: 'freetext', viewer, openText, layout: 1 });
    expect(openText.current?.commit()).toBe(true);
    state.hidden = false;
    rerender({ tool: 'freetext', viewer, openText, layout: 2 });
    await user().keyboard('words');
    state.hidden = true;
    act(() => expect(openText.current?.commit()).toBe(false));
    rerender({ tool: 'freetext', viewer, openText, layout: 3 });
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(openText.current?.commit()).toBe(false);
    state.hidden = false;
    rerender({ tool: 'freetext', viewer, openText, layout: 4 });
    expect(editor().value).toBe('words');
    act(() => expect(openText.current?.commit()).toBe(true));
    expect(onCreate.mock.calls.map(([mark]) => mark.contents)).toEqual(['words']);
  });
});
