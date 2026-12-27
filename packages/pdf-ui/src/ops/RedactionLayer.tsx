/**
 * Redaction marking layer.
 *
 * The user draws the areas to erase **on the page**, and what they see is what the
 * engine erases: every rectangle is converted at pointer-up through
 * `ViewerApi.pointToPage`, which uses pdf.js's own `PageViewport.convertToPdfPoint`
 * — so zoom, the spread layout and the page's `/Rotate` are accounted for by the
 * engine rather than by arithmetic here.
 *
 * The layer is an overlay, not a second viewer: it takes pointer events only while
 * the tool is active (`pointerEvents: 'auto'` on an otherwise inert, transparent
 * box), draws its preview in the same coordinate space as the pointer, and hands
 * the finished mark to the app. It never touches the document (state
 * changes go through the model).
 *
 * A drawn box smaller than `MIN_MARK_SIZE` is no redaction mark: a 1-pixel mark would erase
 * nothing while looking like it did. Such a click places the box's first corner instead, and a
 * click on the opposite corner finishes it. Enter marks a box in the middle of the visible part
 * of the page, for the keyboard.
 */

import type { RedactRect } from 'pdf-core';
import type { Translator } from 'pdf-shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ViewerApi } from '../viewer/PdfViewerPane';
import { KEYBOARD_BOX, type MarkPoint, placesMark, visibleMiddle } from './mark-interaction';

/** Below this (in CSS pixels) a drag is a click, not a rectangle. */
const MIN_MARK_SIZE = 6;

export interface RedactionLayerProps {
  readonly t: Translator;
  readonly viewer: ViewerApi;
  /** The page a box marked from the keyboard goes on (0-based). */
  readonly currentPage: number;
  /**
   * A finished rectangle, in unrotated page points with a top-left origin, and the words the page
   * shows under it. The tool stays armed: several areas are marked before they are applied.
   */
  readonly onMark: (mark: RedactRect, words: string) => void;
}

interface DragState {
  readonly pointerId: number;
  /**
   * The button is down. `false` once a click placed the first corner: the box then follows the
   * pointer until the click that places the opposite one.
   */
  readonly held: boolean;
  /** The first corner on its page; `null` when the press landed off every page. */
  readonly start: ReturnType<ViewerApi['pointToPage']>;
  /** The same corner in the layer's own pixels, which a scroll between two clicks leaves alone. */
  readonly corner: MarkPoint;
}

/** The text the page shows inside a box of client pixels, read glyph by glyph off its text layer. */
export function wordsUnder(box: {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}): string {
  const inside = (rect: DOMRect) => {
    const x = (rect.left + rect.right) / 2;
    const y = (rect.top + rect.bottom) / 2;
    return x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
  };
  const runs: string[] = [];
  const range = document.createRange();
  for (const span of document.querySelectorAll('.textLayer span')) {
    const text = span.firstChild;
    const bounds = span.getBoundingClientRect();
    if (
      !(text instanceof Text) ||
      bounds.right < box.left ||
      bounds.left > box.right ||
      bounds.bottom < box.top ||
      bounds.top > box.bottom
    ) {
      continue;
    }
    let run = '';
    for (let index = 0; index < text.length; index += 1) {
      range.setStart(text, index);
      range.setEnd(text, index + 1);
      if (inside(range.getBoundingClientRect())) run += text.data[index];
    }
    if (run.trim() !== '') runs.push(run.trim());
  }
  return runs.join(' ');
}

/** Where the pointer is, in the layer's own pixels. */
function layerPoint(event: React.PointerEvent<HTMLDivElement>): MarkPoint {
  const bounds = event.currentTarget.getBoundingClientRect();
  return { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
}

/** The box between two corners, placed with CSS. */
function boxBetween(from: MarkPoint, to: MarkPoint) {
  return {
    left: Math.min(from.x, to.x),
    top: Math.min(from.y, to.y),
    width: Math.abs(to.x - from.x),
    height: Math.abs(to.y - from.y),
  };
}

/** The mark between two opposite corners in page points. */
function redactionMark(pageIndex: number, from: MarkPoint, to: MarkPoint): RedactRect {
  return {
    pageIndex,
    space: 'app-v1',
    rect: [Math.min(from.x, to.x), Math.min(from.y, to.y), Math.max(from.x, to.x), Math.max(from.y, to.y)],
  };
}

export function RedactionLayer({ t, viewer, currentPage, onMark }: RedactionLayerProps) {
  const layerRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const [preview, setPreview] = useState<ReturnType<typeof boxBetween> | null>(null);

  const onPointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      const waiting = dragRef.current;
      if (event.button !== 0 || waiting?.held === true) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      const at = layerPoint(event);
      const point = viewer.pointToPage(event.clientX, event.clientY);
      // The press after a first corner places the opposite one; on another page it is a new first corner.
      const first =
        waiting !== null && waiting.start?.pageIndex === point?.pageIndex
          ? waiting
          : { start: point, corner: at };
      dragRef.current = {
        pointerId: event.pointerId,
        held: true,
        start: first.start,
        corner: first.corner,
      };
      setPreview(boxBetween(first.corner, at));
    },
    [viewer],
  );

  const onPointerMove = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    // Another pointer (a second finger, a pen beside the mouse) is not this drag's.
    if (drag === null || drag.pointerId !== event.pointerId) return;
    setPreview(boxBetween(drag.corner, layerPoint(event)));
  }, []);

  /**
   * Ends the drag the event's own pointer began — the preview goes, the capture is given
   * back — and returns it. `null` when the event belongs to no drag of ours: another
   * pointer's end must neither finish nor cancel the gesture in progress.
   */
  const endDrag = useCallback((event: React.PointerEvent<HTMLDivElement>): DragState | null => {
    const drag = dragRef.current;
    if (drag === null || !drag.held || drag.pointerId !== event.pointerId) return null;
    dragRef.current = null;
    setPreview(null);
    if (event.currentTarget.hasPointerCapture(drag.pointerId)) {
      event.currentTarget.releasePointerCapture(drag.pointerId);
    }
    return drag;
  }, []);

  /** The browser took the gesture over (a scroll, a system gesture): what was drawn is not a mark. */
  const cancel = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      endDrag(event);
    },
    [endDrag],
  );

  const finish = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      const drag = endDrag(event);
      if (drag === null) return;
      // Both corners go through the viewer's own mapping, so the rectangle is correct even
      // when the page is rotated. A box that leaves its page is no mark.
      const end = viewer.pointToPage(event.clientX, event.clientY);
      const { start } = drag;
      if (start === null || end === null || start.pageIndex !== end.pageIndex) return;
      const box = boxBetween(drag.corner, layerPoint(event));
      if (box.width < MIN_MARK_SIZE || box.height < MIN_MARK_SIZE) {
        // A click placed the first corner: the box waits for the opposite one.
        dragRef.current = { ...drag, held: false };
        setPreview(box);
        return;
      }
      const layer = event.currentTarget.getBoundingClientRect();
      onMark(
        redactionMark(start.pageIndex, start, end),
        wordsUnder({
          left: layer.left + box.left,
          top: layer.top + box.top,
          right: layer.left + box.left + box.width,
          bottom: layer.top + box.top + box.height,
        }),
      );
    },
    [endDrag, onMark, viewer],
  );

  // Enter marks a box on the page being read; Escape drops a first corner.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (dragRef.current !== null) event.preventDefault();
        dragRef.current = null;
        setPreview(null);
        return;
      }
      const layer = layerRef.current as HTMLDivElement;
      if (!placesMark(event, layer)) return;
      const middle = visibleMiddle(viewer, currentPage, layer, KEYBOARD_BOX);
      if (middle === null) return;
      event.preventDefault();
      onMark(redactionMark(currentPage, ...middle), '');
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [currentPage, onMark, viewer]);

  return (
    <div
      ref={layerRef}
      // The layer covers the laid-out pages but only intercepts the pointer while the
      // tool is armed — the parent renders it conditionally, so reaching here always
      // means "drawing". The viewer's overlay host is inert (`pointer-events: none` is
      // inherited), so the layer takes the pointer back explicitly. `touch-none`: a
      // finger dragging over it draws; without it the browser scrolls the document and
      // cancels the pointer a few pixels in.
      //
      // No role: this is a drawing surface for a pointer (Enter is heard on the window), and
      // `application` promises a widget with keys of its own (it asks assistive tech to hand over
      // every key) on a box that cannot even take focus. The tool's name is announced by the
      // status below, as `AnnotationLayer` does for its own tools.
      className="pointer-events-auto absolute inset-0 z-20 cursor-crosshair touch-none"
      data-redaction-layer=""
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={finish}
      onPointerCancel={cancel}
    >
      <p className="sr-only" aria-live="polite">
        {t('redact.mode.box')}
      </p>
      {preview === null ? null : (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute border border-kumo-danger bg-kumo-danger/25"
          style={{
            left: `${preview.left}px`,
            top: `${preview.top}px`,
            width: `${preview.width}px`,
            height: `${preview.height}px`,
          }}
        />
      )}
    </div>
  );
}
