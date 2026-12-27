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
 * box), draws its preview from page points like the mark itself, and hands
 * the finished mark to the app. It never touches the document (state
 * changes go through the model).
 *
 * A drawn box smaller than `MARK_DRAG_PX` is no redaction mark: a 1-pixel mark would erase
 * nothing while looking like it did. Such a click places the box's first corner instead, and a
 * click on the opposite corner finishes it; a press that moves is a drag of its own and marks what
 * it covers. Enter marks a box in the middle of the visible part
 * of the page, for the keyboard.
 */

import type { RedactRect } from 'pdf-core';
import type { Translator } from 'pdf-shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ViewerApi } from '../viewer/PdfViewerPane';
import {
  KEYBOARD_BOX,
  MARK_DRAG_PX,
  type MarkPoint,
  markPageFrameOf,
  pageFramesAt,
  placesMark,
  visibleMiddle,
} from './mark-interaction';

export interface RedactionLayerProps {
  readonly t: Translator;
  readonly viewer: ViewerApi;
  /** The shell's layout revision: the box being drawn is placed again when the pages are. */
  readonly layout: number;
  /** The page a box marked from the keyboard goes on (0-based). */
  readonly currentPage: number;
  /** The document takes no marks for now (an operation holds it): the layer stays, and draws nothing. */
  readonly suspended: boolean;
  /**
   * A finished rectangle, in unrotated page points with a top-left origin, and the words the page
   * shows under it. The tool stays armed: several areas are marked before they are applied.
   */
  readonly onMark: (mark: RedactRect, words: string) => void;
}

type PagePoint = NonNullable<ReturnType<ViewerApi['pointToPage']>>;

interface DragState {
  readonly pointerId: number;
  /**
   * The button is down. `false` once a click placed the first corner: the box then follows the
   * pointer until the click that places the opposite one.
   */
  readonly held: boolean;
  /** Where the box starts, in page points: the press, or the first corner an earlier click placed. */
  start: PagePoint;
  /** Where this press began, on its page and in client pixels. */
  readonly press: PagePoint & { readonly clientX: number; readonly clientY: number };
  /** The press has moved: it is a drag of its own, not the click that places a corner. */
  moved: boolean;
}

/**
 * The text the page shows inside a box of client pixels, read glyph by glyph off its text layer. Only
 * the viewer in use counts: the pages of the previous version stay above it until the new ones are drawn.
 */
function wordsUnder(box: {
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
  for (const span of document.querySelectorAll('[data-active-viewer] .textLayer span')) {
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

/** The text the page shows under a mark; none while its page is not on the screen. */
export function wordsUnderMark(viewer: ViewerApi, mark: RedactRect): string {
  const frame = markPageFrameOf(viewer, mark.pageIndex);
  if (frame === null) return '';
  // The box is placed from the scrolled content's origin, the glyphs from the window's.
  const content = viewer.containerRect();
  const box = frame.toScreenBox(mark.rect);
  const left = content.x + box.left;
  const top = content.y + box.top;
  return wordsUnder({ left, top, right: left + box.width, bottom: top + box.height });
}

/** The box being drawn, as two opposite corners in page points. */
interface Preview {
  readonly pageIndex: number;
  readonly from: MarkPoint;
  readonly to: MarkPoint;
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

/** A press that moves is a drag of its own, whatever was clicked before it: its box starts at the press. */
function follow(drag: DragState, event: React.PointerEvent): void {
  const { press } = drag;
  if (!drag.held || Math.hypot(event.clientX - press.clientX, event.clientY - press.clientY) < MARK_DRAG_PX) {
    return;
  }
  drag.moved = true;
  drag.start = press;
}

/** The mark between two opposite corners in page points. */
function redactionMark(pageIndex: number, from: MarkPoint, to: MarkPoint): RedactRect {
  return {
    pageIndex,
    space: 'app-v1',
    rect: [Math.min(from.x, to.x), Math.min(from.y, to.y), Math.max(from.x, to.x), Math.max(from.y, to.y)],
  };
}

export function RedactionLayer({ t, viewer, layout, currentPage, suspended, onMark }: RedactionLayerProps) {
  const layerRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const frames = pageFramesAt(viewer, layout);

  /** Show the box from the drag's start to the pointer, which may be past the page's edge. */
  const showPreview = useCallback(
    (start: PagePoint, event: React.PointerEvent) => {
      const frame = markPageFrameOf(viewer, start.pageIndex);
      const content = viewer.containerRect();
      setPreview(
        frame === null
          ? null
          : {
              pageIndex: start.pageIndex,
              from: start,
              to: frame.toPage(event.clientX - content.x, event.clientY - content.y),
            },
      );
    },
    [viewer],
  );

  const onPointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      const waiting = dragRef.current;
      if (suspended || event.button !== 0 || waiting?.held === true) return;
      const point = viewer.pointToPage(event.clientX, event.clientY);
      if (point === null) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      // A click after a first corner places the opposite one; on another page it is a new first corner.
      const start = waiting?.start.pageIndex === point.pageIndex ? waiting.start : point;
      dragRef.current = {
        pointerId: event.pointerId,
        held: true,
        start,
        press: { ...point, clientX: event.clientX, clientY: event.clientY },
        moved: false,
      };
      showPreview(start, event);
    },
    [showPreview, suspended, viewer],
  );

  const onPointerMove = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      const drag = dragRef.current;
      // Another pointer (a second finger, a pen beside the mouse) is not this drag's.
      if (drag === null || drag.pointerId !== event.pointerId) return;
      follow(drag, event);
      showPreview(drag.start, event);
    },
    [showPreview],
  );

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
      follow(drag, event);
      const { start, moved } = drag;
      // Both corners go through the viewer's own mapping, so the rectangle is correct even
      // when the page is rotated. A box that leaves its page is no mark.
      const end = viewer.pointToPage(event.clientX, event.clientY);
      const frame = markPageFrameOf(viewer, start.pageIndex);
      if (end === null || frame === null || start.pageIndex !== end.pageIndex) return;
      const box = boxBetween(frame.toScreen(start), frame.toScreen(end));
      if (box.width < MARK_DRAG_PX || box.height < MARK_DRAG_PX) {
        if (moved) return; // too flat to be a box
        // A click placed the first corner: the box waits for the opposite one.
        dragRef.current = { ...drag, held: false };
        showPreview(start, event);
        return;
      }
      const mark = redactionMark(start.pageIndex, start, end);
      onMark(mark, wordsUnderMark(viewer, mark));
    },
    [endDrag, onMark, showPreview, viewer],
  );

  // A first corner belongs to the pages it was placed on: a rewritten document has others, and an
  // operation that takes the document may be rewriting it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: both are the triggers of the cleanup.
  useEffect(
    () => () => {
      // Read when the viewer goes, on purpose: the ref holds a gesture, not a node.
      dragRef.current = null;
      setPreview(null);
    },
    [viewer, suspended],
  );

  // Enter marks a box on the page being read; Escape drops a first corner.
  useEffect(() => {
    if (suspended) return;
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
      const mark = redactionMark(currentPage, ...middle);
      onMark(mark, wordsUnderMark(viewer, mark));
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [currentPage, onMark, suspended, viewer]);

  const frame = preview === null ? null : frames.of(preview.pageIndex);
  const box =
    preview === null || frame === null
      ? null
      : boxBetween(frame.toScreen(preview.from), frame.toScreen(preview.to));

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
      className={`pointer-events-auto absolute inset-0 z-20 touch-none ${
        suspended ? 'cursor-progress' : 'cursor-crosshair'
      }`}
      data-redaction-layer=""
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={finish}
      onPointerCancel={cancel}
    >
      <p className="sr-only" aria-live="polite">
        {t('redact.mode.box')}
      </p>
      {box === null ? null : (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute border border-kumo-danger bg-kumo-danger/25"
          style={{
            left: `${box.left}px`,
            top: `${box.top}px`,
            width: `${box.width}px`,
            height: `${box.height}px`,
          }}
        />
      )}
    </div>
  );
}
