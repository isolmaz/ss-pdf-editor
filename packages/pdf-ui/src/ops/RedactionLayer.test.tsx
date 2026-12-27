// @vitest-environment happy-dom
/**
 * The redaction layer: a drag over the page, or a click on each of two corners, becomes one
 * rectangle in unrotated page points, both corners converted by the viewer's own mapping; a single
 * click, a drag the viewer cannot place, a drag another pointer interrupts or one the browser
 * cancels produces none.
 */

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createTranslator } from 'pdf-shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ViewerApi } from '../viewer/PdfViewerPane';
import { RedactionLayer } from './RedactionLayer';

afterEach(cleanup);

/**
 * Pages sit side by side: client x < 500 is page 0, x ≥ 500 page 1, and y > 900 is off every page.
 * The scrolled content, which the layer covers, starts 30 px right of and 20 px below the client
 * origin; `scale` is the zoom and `scrolled` how far the pages have moved up since.
 */
function pagesAt({ scale = 1, scrolled = 0 } = {}) {
  return {
    pointToPage: (clientX: number, clientY: number) =>
      clientY > 900
        ? null
        : {
            pageIndex: clientX >= 500 ? 1 : 0,
            x: (clientX - 100) / scale,
            y: (clientY + scrolled - 50) / scale,
          },
    pageGeometry: () => ({ x: 0, y: 0, width: 400, height: 850, rotation: 0 }),
    pageRect: () => ({ x: 100, y: 50 - scrolled, width: 400 * scale, height: 850 * scale }),
    containerRect: () => ({ x: 30, y: 20 - scrolled, width: 1000, height: 1000 }),
  } as unknown as ViewerApi;
}

function show() {
  const onMark = vi.fn();
  const viewer = pagesAt();
  const ui = (shown: ViewerApi, layout: number, suspended = false) => (
    <div data-testid="pane">
      <div data-viewer-overlay="">
        <RedactionLayer
          t={createTranslator('en')}
          viewer={shown}
          layout={layout}
          currentPage={0}
          suspended={suspended}
          onMark={onMark}
        />
      </div>
    </div>
  );
  const { container, rerender } = render(ui(viewer, 0));
  const layer = container.querySelector<HTMLElement>('[data-redaction-layer]') as HTMLElement;
  return {
    layer,
    onMark,
    /** The same viewer lays its pages out again: a zoom or a scroll. */
    relayout: (view: Parameters<typeof pagesAt>[0]) => {
      Object.assign(viewer, pagesAt(view));
      rerender(ui(viewer, 1));
    },
    /** The viewer has no page to measure: its document is being replaced. */
    closePages: () =>
      Object.assign(viewer, { pointToPage: () => null, pageGeometry: () => null, pageRect: () => null }),
    /** An operation takes the document, or gives it back. */
    suspend: (suspended: boolean) => rerender(ui(viewer, 0, suspended)),
    /** The viewer of another document takes its place. */
    replaceViewer: () => rerender(ui(pagesAt(), 0)),
  };
}

/** The part of the scrolled content the pane shows. */
function paneShows(top: number, height: number) {
  const pane = screen.getByTestId('pane');
  for (const [name, value] of Object.entries({
    scrollLeft: 0,
    scrollTop: top,
    clientWidth: 970,
    clientHeight: height,
  })) {
    Object.defineProperty(pane, name, { value });
  }
}

const drag = async (
  layer: HTMLElement,
  from: { clientX: number; clientY: number },
  to: { clientX: number; clientY: number },
) => {
  const user = userEvent.setup();
  await user.pointer([
    { keys: '[MouseLeft>]', target: layer, coords: from },
    { target: layer, coords: to },
    { keys: '[/MouseLeft]', target: layer, coords: to },
  ]);
};

const previewOf = (layer: HTMLElement) => layer.querySelector<HTMLElement>('span[aria-hidden="true"]');

describe('RedactionLayer', () => {
  it('marks the rectangle between the two corners the viewer maps, in page points', async () => {
    const { layer, onMark } = show();
    await drag(layer, { clientX: 300, clientY: 250 }, { clientX: 200, clientY: 100 });
    expect(onMark).toHaveBeenCalledExactlyOnceWith(
      {
        pageIndex: 0,
        space: 'app-v1',
        rect: [100, 50, 200, 200],
      },
      '',
    );
  });

  it('shows the box being drawn relative to the layer, and removes it when the drag ends', async () => {
    const { layer } = show();
    const user = userEvent.setup();
    await user.pointer([
      { keys: '[MouseLeft>]', target: layer, coords: { clientX: 300, clientY: 250 } },
      { target: layer, coords: { clientX: 200, clientY: 100 } },
    ]);
    const box = previewOf(layer);
    expect(box?.style.cssText).toBe('left: 170px; top: 80px; width: 100px; height: 150px;');
    await user.pointer({ keys: '[/MouseLeft]', target: layer, coords: { clientX: 200, clientY: 100 } });
    expect(previewOf(layer)).toBeNull();
  });

  it('drops the box, and marks nothing, when the page goes away under the drag', () => {
    const { layer, onMark, closePages } = show();
    const at = (clientX: number, clientY: number) => ({ pointerId: 1, button: 0, clientX, clientY });
    fireEvent.pointerDown(layer, at(200, 100));
    fireEvent.pointerMove(layer, at(300, 250));
    expect(previewOf(layer)).not.toBeNull();
    closePages();
    fireEvent.pointerMove(layer, at(320, 260));
    expect(previewOf(layer)).toBeNull();
    fireEvent.pointerUp(layer, at(320, 260));
    expect(onMark).not.toHaveBeenCalled();
  });

  it('marks nothing by drag, click or key while an operation holds the document', async () => {
    const { layer, onMark, suspend } = show();
    paneShows(0, 600);
    suspend(true);
    await drag(layer, { clientX: 300, clientY: 250 }, { clientX: 200, clientY: 100 });
    await userEvent.click(layer);
    fireEvent.keyDown(document.body, { key: 'Enter' });
    expect(previewOf(layer)).toBeNull();
    expect(onMark).not.toHaveBeenCalled();
    suspend(false);
    await drag(layer, { clientX: 300, clientY: 250 }, { clientX: 200, clientY: 100 });
    expect(onMark).toHaveBeenCalledOnce();
  });

  it('drops the box being drawn when an operation takes the document', () => {
    const { layer, onMark, suspend } = show();
    const at = (clientX: number, clientY: number) => ({ pointerId: 1, button: 0, clientX, clientY });
    fireEvent.pointerDown(layer, at(200, 100));
    fireEvent.pointerMove(layer, at(300, 250));
    suspend(true);
    expect(previewOf(layer)).toBeNull();
    fireEvent.pointerUp(layer, at(300, 250));
    expect(onMark).not.toHaveBeenCalled();
  });

  it('draws nothing while the pointer moves without a press', async () => {
    const { layer, onMark } = show();
    await userEvent.setup().pointer({ target: layer, coords: { clientX: 200, clientY: 100 } });
    expect(previewOf(layer)).toBeNull();
    expect(onMark).not.toHaveBeenCalled();
  });

  it('ignores the buttons other than the primary one', async () => {
    const { layer, onMark } = show();
    await userEvent.setup().pointer([
      { keys: '[MouseRight>]', target: layer, coords: { clientX: 100, clientY: 100 } },
      { target: layer, coords: { clientX: 300, clientY: 300 } },
      { keys: '[/MouseRight]', target: layer, coords: { clientX: 300, clientY: 300 } },
    ]);
    expect(previewOf(layer)).toBeNull();
    expect(onMark).not.toHaveBeenCalled();
  });

  it.each([
    ['a click', { clientX: 100, clientY: 100 }, { clientX: 100, clientY: 100 }],
    ['a drag narrower than 6 px', { clientX: 100, clientY: 100 }, { clientX: 105, clientY: 200 }],
    ['a drag shorter than 6 px', { clientX: 100, clientY: 100 }, { clientX: 300, clientY: 105 }],
  ])('discards %s', async (_title, from, to) => {
    const { layer, onMark } = show();
    await drag(layer, from, to);
    expect(onMark).not.toHaveBeenCalled();
  });

  it('marks a drag of exactly 6 px each way', async () => {
    const { layer, onMark } = show();
    await drag(layer, { clientX: 100, clientY: 100 }, { clientX: 106, clientY: 106 });
    expect(onMark).toHaveBeenCalledExactlyOnceWith(
      { pageIndex: 0, space: 'app-v1', rect: [0, 50, 6, 56] },
      '',
    );
  });

  it('holds the pointer through the drag and gives it back at the end, and still marks when the browser already took it', async () => {
    const { layer, onMark } = show();
    const user = userEvent.setup();
    const release = vi.spyOn(layer, 'releasePointerCapture');
    await user.pointer({ keys: '[MouseLeft>]', target: layer, coords: { clientX: 100, clientY: 100 } });
    expect(layer.hasPointerCapture(1)).toBe(true);
    await user.pointer([
      { target: layer, coords: { clientX: 200, clientY: 200 } },
      { keys: '[/MouseLeft]', target: layer, coords: { clientX: 200, clientY: 200 } },
    ]);
    expect(release).toHaveBeenCalledExactlyOnceWith(1);
    expect(onMark).toHaveBeenCalledOnce();

    release.mockClear();
    await user.pointer({ keys: '[MouseLeft>]', target: layer, coords: { clientX: 100, clientY: 100 } });
    layer.releasePointerCapture(1);
    release.mockClear();
    await user.pointer([
      { target: layer, coords: { clientX: 200, clientY: 200 } },
      { keys: '[/MouseLeft]', target: layer, coords: { clientX: 200, clientY: 200 } },
    ]);
    expect(release).not.toHaveBeenCalled();
    expect(onMark).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['starts off the pages', { clientX: 100, clientY: 950 }, { clientX: 300, clientY: 300 }],
    ['ends off the pages', { clientX: 100, clientY: 100 }, { clientX: 300, clientY: 950 }],
    ['crosses from one page to another', { clientX: 300, clientY: 100 }, { clientX: 600, clientY: 300 }],
  ])('discards a drag that %s', async (_title, from, to) => {
    const { layer, onMark } = show();
    await drag(layer, from, to);
    expect(onMark).not.toHaveBeenCalled();
  });

  it('adds no rectangle when the browser cancels the gesture, and lets go of the preview and the pointer', async () => {
    const { layer, onMark } = show();
    const user = userEvent.setup();
    await user.pointer([
      { keys: '[MouseLeft>]', target: layer, coords: { clientX: 100, clientY: 100 } },
      { target: layer, coords: { clientX: 300, clientY: 300 } },
    ]);
    expect(previewOf(layer)).not.toBeNull();
    expect(layer.hasPointerCapture(1)).toBe(true);
    // A finger that starts to scroll the page: the browser cancels the pointer.
    fireEvent.pointerCancel(layer, { pointerId: 1, clientX: 300, clientY: 300 });
    expect(previewOf(layer)).toBeNull();
    expect(layer.hasPointerCapture(1)).toBe(false);
    // What the cancelled drag had drawn is not a mark, whatever arrives after it.
    fireEvent.pointerUp(layer, { pointerId: 1, clientX: 300, clientY: 300 });
    expect(onMark).not.toHaveBeenCalled();
  });

  it("keeps the drag of one pointer when another pointer moves, lifts or is cancelled, and ends with the drag's own", async () => {
    const { layer, onMark } = show();
    const user = userEvent.setup();
    await user.pointer({ keys: '[MouseLeft>]', target: layer, coords: { clientX: 100, clientY: 100 } });
    const started = 'left: 70px; top: 80px; width: 0px; height: 0px;';
    expect(previewOf(layer)?.style.cssText).toBe(started);

    // A second finger, far away, does everything a pointer can do.
    fireEvent.pointerMove(layer, { pointerId: 7, clientX: 700, clientY: 500 });
    expect(previewOf(layer)?.style.cssText).toBe(started);
    fireEvent.pointerUp(layer, { pointerId: 7, clientX: 700, clientY: 500 });
    fireEvent.pointerCancel(layer, { pointerId: 7 });
    expect(previewOf(layer)?.style.cssText).toBe(started);
    expect(onMark).not.toHaveBeenCalled();

    await user.pointer([
      { target: layer, coords: { clientX: 200, clientY: 200 } },
      { keys: '[/MouseLeft]', target: layer, coords: { clientX: 200, clientY: 200 } },
    ]);
    expect(onMark).toHaveBeenCalledExactlyOnceWith(
      {
        pageIndex: 0,
        space: 'app-v1',
        rect: [0, 50, 100, 150],
      },
      '',
    );
  });

  it('ends nothing for a pointer that began no drag', () => {
    const { layer, onMark } = show();
    fireEvent.pointerUp(layer, { pointerId: 1, clientX: 200, clientY: 200 });
    fireEvent.pointerCancel(layer, { pointerId: 1 });
    expect(onMark).not.toHaveBeenCalled();
  });

  it('is a drawing surface for a pointer, named by a status and not by a widget role it cannot honour', () => {
    const { layer } = show();
    expect(screen.queryByRole('application')).toBeNull();
    expect(layer.hasAttribute('role')).toBe(false);
    const name = within(layer).getByText('Draw rectangle');
    expect(name.getAttribute('aria-live')).toBe('polite');
    expect(name.className).toContain('sr-only');
  });

  it('keeps a finger that draws from scrolling the page', () => {
    const { layer } = show();
    expect(layer.classList.contains('touch-none')).toBe(true);
  });
});

describe('the words under a mark', () => {
  afterEach(() => vi.restoreAllMocks());

  it('reads the glyphs inside the box, line by line, and none beside it', async () => {
    const { layer, onMark } = show();
    const text = document.createElement('div');
    text.dataset.activeViewer = '';
    const lines = ['abcdefghij', 'klmnopqrst', 'below'].map((words) => `<span>${words}</span>`);
    text.innerHTML = `<div class="textLayer">${lines.join('')}</div>`;
    document.body.append(text);
    const spans = [...text.querySelectorAll('span')];
    // Every glyph is 10 px wide; the lines start at x 100 and are 20 px apart.
    const line = (node: Node) => spans.findIndex((span) => span.contains(node));
    for (const [row, span] of spans.entries()) {
      span.getBoundingClientRect = () => new DOMRect(100, 100 + row * 20, 100, 10);
    }
    vi.spyOn(Range.prototype, 'getBoundingClientRect').mockImplementation(function (this: Range) {
      return new DOMRect(100 + this.startOffset * 10, 100 + line(this.startContainer) * 20, 10, 10);
    });
    await drag(layer, { clientX: 118, clientY: 98 }, { clientX: 152, clientY: 132 });
    expect(onMark).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'cde mno');
    text.remove();
  });

  it("reads nothing from the previous version's pages, which stay until the new ones are drawn", async () => {
    const { layer, onMark } = show();
    const viewers = document.createElement('div');
    viewers.innerHTML =
      '<div><div class="textLayer"><span>Old</span></div></div>' +
      '<div data-active-viewer=""><div class="textLayer"><span>New</span></div></div>';
    document.body.append(viewers);
    for (const span of viewers.querySelectorAll('span')) {
      span.getBoundingClientRect = () => new DOMRect(200, 100, 30, 10);
    }
    const glyph = new DOMRect(210, 100, 10, 10);
    vi.spyOn(Range.prototype, 'getBoundingClientRect').mockImplementation(() => glyph);
    await drag(layer, { clientX: 190, clientY: 90 }, { clientX: 260, clientY: 130 });
    expect(onMark).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'New');
    viewers.remove();
  });
});

describe('without dragging', () => {
  const click = (layer: HTMLElement, clientX: number, clientY: number, pointerId = 1) => {
    fireEvent.pointerDown(layer, { button: 0, pointerId, clientX, clientY });
    fireEvent.pointerUp(layer, { button: 0, pointerId, clientX, clientY });
  };

  it('marks the area between two clicked corners, and shows the box between the clicks', () => {
    const { layer, onMark } = show();
    click(layer, 200, 150);
    fireEvent.pointerMove(layer, { pointerId: 1, clientX: 260, clientY: 180 });
    expect(previewOf(layer)?.style.cssText).toBe('left: 170px; top: 130px; width: 60px; height: 30px;');
    click(layer, 300, 250);
    expect(onMark).toHaveBeenCalledExactlyOnceWith(
      {
        pageIndex: 0,
        space: 'app-v1',
        rect: [100, 100, 200, 200],
      },
      '',
    );
    expect(previewOf(layer)).toBeNull();
  });

  const pressAndMove = (layer: HTMLElement, from: [number, number], to: [number, number]) => {
    fireEvent.pointerDown(layer, { button: 0, pointerId: 1, clientX: from[0], clientY: from[1] });
    fireEvent.pointerMove(layer, { pointerId: 1, clientX: to[0], clientY: to[1] });
  };
  const dragOver = (layer: HTMLElement, from: [number, number], to: [number, number]) => {
    pressAndMove(layer, from, to);
    fireEvent.pointerUp(layer, { button: 0, pointerId: 1, clientX: to[0], clientY: to[1] });
  };
  const rects = (onMark: ReturnType<typeof show>['onMark']) => onMark.mock.calls.map(([mark]) => mark.rect);

  it.each<[string, (layer: HTMLElement) => void]>([
    ['a stray click', (layer) => click(layer, 450, 600)],
    ['a drag too flat to be a mark', (layer) => dragOver(layer, [200, 300], [400, 304])],
    [
      'a click and Escape',
      (layer) => {
        click(layer, 450, 600);
        fireEvent.keyDown(window, { key: 'Escape' });
      },
    ],
  ])('marks exactly the dragged area after %s', (_title, before) => {
    const { layer, onMark } = show();
    before(layer);
    pressAndMove(layer, [200, 290], [400, 312]);
    expect(previewOf(layer)?.style.cssText).toBe('left: 170px; top: 270px; width: 200px; height: 22px;');
    fireEvent.pointerUp(layer, { button: 0, pointerId: 1, clientX: 400, clientY: 312 });
    expect(rects(onMark)).toEqual([[100, 240, 300, 262]]);
  });

  it('drops a waiting corner with a drag too flat to be a mark', () => {
    const { layer, onMark } = show();
    click(layer, 200, 150);
    dragOver(layer, [200, 300], [400, 304]);
    expect(previewOf(layer)).toBeNull();
    click(layer, 300, 250);
    expect(onMark).not.toHaveBeenCalled();
  });

  it('places the opposite corner with a press that trembles', () => {
    const { layer, onMark } = show();
    click(layer, 200, 150);
    dragOver(layer, [300, 250], [303, 252]);
    expect(rects(onMark)).toEqual([[100, 100, 203, 202]]);
  });

  it.each([
    ['zoom', { scale: 0.5 }, 'left: 120px; top: 80px;', [100, 100, 400, 400]],
    ['scroll', { scrolled: 40 }, 'left: 170px; top: 130px;', [100, 100, 200, 240]],
  ])('keeps the first corner on its place in the page through a %s', (_title, view, corner, rect) => {
    const { layer, onMark, relayout } = show();
    click(layer, 200, 150);
    relayout(view);
    expect(previewOf(layer)?.style.cssText).toContain(corner);
    click(layer, 300, 250);
    expect(rects(onMark)).toEqual([rect]);
  });

  it('drops the first corner when the viewer shows another document', () => {
    const { layer, onMark, replaceViewer } = show();
    click(layer, 200, 150);
    replaceViewer();
    expect(previewOf(layer)).toBeNull();
    click(layer, 300, 250);
    expect(onMark).not.toHaveBeenCalled();
  });

  it('takes two taps, each a pointer of its own', () => {
    const { layer, onMark } = show();
    click(layer, 200, 150, 4);
    click(layer, 300, 250, 5);
    expect(onMark).toHaveBeenCalledOnce();
  });

  it('starts again on another page, and drops the first corner on Escape', () => {
    const { layer, onMark } = show();
    click(layer, 200, 150);
    click(layer, 600, 250);
    expect(onMark).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(previewOf(layer)).toBeNull();
    click(layer, 700, 350);
    expect(onMark).not.toHaveBeenCalled();
    click(layer, 750, 400);
    expect(onMark).toHaveBeenCalledExactlyOnceWith(
      {
        pageIndex: 1,
        space: 'app-v1',
        rect: [600, 300, 650, 350],
      },
      '',
    );
  });

  it('marks an area in the middle of the visible part of the page on Enter', async () => {
    const { onMark } = show();
    // The page covers 30…880 of the scrolled content's height; the pane shows it down to 430, and
    // its scrollbar is outside what it shows.
    paneShows(0, 430);
    screen.getByTestId('pane').getBoundingClientRect = () => new DOMRect(30, 20, 987, 447);
    await userEvent.setup().keyboard('{Enter}');
    expect(onMark).toHaveBeenCalledExactlyOnceWith(
      {
        pageIndex: 0,
        space: 'app-v1',
        rect: [128, 164, 272, 236],
      },
      '',
    );
  });

  it('marks nothing on another key, or when none of the page shows', async () => {
    const { onMark } = show();
    paneShows(930, 50);
    await userEvent.setup().keyboard('a{Enter}');
    expect(onMark).not.toHaveBeenCalled();
  });

  it('marks from the keyboard when the app asks for nothing afterwards', async () => {
    const { onMark } = show();
    paneShows(0, 980);
    await userEvent.setup().keyboard('{Enter}');
    expect(onMark).toHaveBeenCalledOnce();
  });
});
