/**
 * The common mark surface: selection, the marquee and the move, for every family
 * of mark the session can hold.
 *
 * It is the one answer to "select, move or delete a mark" for every family: per-family
 * hit tests would leave some families unselectable, and a redaction mark that is drawn
 * nowhere makes an intent to erase a page area invisible until it is applied. One
 * layer, one hit test, one selection — and the
 * document itself is never touched here: the shell owns the write, its journal and
 * its undo.
 *
 * ## One pointer owner, and the browser keeps the rest
 *
 * The layer never covers the page: its root is `pointer-events-none`, and it
 * listens on `window` instead of putting an intercepting `<div>` over the canvas.
 * That is what keeps pdf.js's own text selection and the form widgets alive —
 * a full-canvas listener makes every drag a marquee and every form field
 * unclickable, which is the failure mode this design exists to avoid. A gesture
 * starts only when
 *
 *  - the pointer is over a page (`pointToPage` answers), and
 *  - it is not over a form control, a pdf.js widget or another protected control
 *    (`PROTECTED_TARGETS` in `mark-interaction.ts`), which is what keeps a drag
 *    inside a tool's settings, a dialog or a panel out of the marks' hands, and
 *  - **in select mode** the browser reports no text there — neither a caret
 *    inside a run's own text nor a press inside a text-layer run's box
 *    (`caretPositionFromPoint`/`caretRangeFromPoint`, then the run under the
 *    point): text is the text layer's, and a drag across words — or across the
 *    leading at the top or bottom of one — must still select words, not draw a
 *    rubber band.
 *
 * Mark hits are the one exception: clicking a mark selects it and suppresses the
 * text selection underneath, because the user aimed at the mark. A press the layer
 * consumes also releases the property or form input that was focused, because
 * `preventDefault` is exactly what stops the browser moving focus to the page — and
 * an input still holding the keyboard turns the next Ctrl+Z into its own undo.
 *
 * A **link** is reported by that guard rather than refused. A persisted `/Link` is a
 * mark like any other and the common select has to reach it, so the press is
 * consumed when it actually handles one — a target under the pointer — and that
 * consumption cancels the click's own navigation (`clickSuppression` in
 * `mark-interaction.ts`), because navigation is the *click's* default action and
 * survives the pointerdown a tool cancels. A link nobody handled, a link pressed with
 * Ctrl or Cmd held, and every link while no mark tool is armed, navigates as the
 * browser has it. Enter on a focused link is a click without a pointer: it offers the
 * link through `onLinkOffer` instead of selecting it under a pointer.
 *
 * ## Gestures are atomic
 *
 * A marquee collects every target its rectangle overlaps and emits **one**
 * `onSelectionChange` at pointer-up, with the press's own modifier merging into
 * what was selected. A drag on a mark carries **the whole selection**, previews
 * itself as dashed outlines in the page's own projection, and commits as one
 * `onMove` at pointer-up with the pointer's travel in page points; `pointercancel`,
 * `lostpointercapture` and a window blur discard it without touching anything.
 *
 * `useShortcuts.ts` owns every key binding. This layer listens to keys only to show,
 * while Ctrl or Cmd is held, that a click follows the link under the pointer.
 *
 * ## Resizing
 *
 * A single selected mark the shell calls `resizable` gets four corner handles. Dragging one moves
 * that corner about the opposite one, previews the new box as a dashed outline, and commits one
 * `onResize` at pointer-up; a picture keeps its aspect. The handles are buttons, so the keyboard
 * reaches them too: the arrow keys grow (→, ↑) or shrink (←, ↓) the box by a twentieth per press.
 */

import { useEffect, useRef, useState } from 'react';
import type { ViewerApi } from '../viewer/PdfViewerPane';
import {
  describeLinks,
  type LinkClick,
  type LinkDescription,
  linkKeyOf,
  watchFollowKey,
} from './link-labels';
import type { LinkTarget } from './link-target';
import {
  caretAt,
  clickSlop,
  clickSuppression,
  hitTargets,
  type MarkArea,
  type MarkPageFrame,
  type MarkPoint,
  type MarkRect,
  type MarkTarget,
  markPageFrameOf,
  marqueeTargets,
  overSelection,
  pageFramesAt,
  pageGestureAt,
  releaseFocusHolder,
  targetBounds,
} from './mark-interaction';

/**
 * What this surface arms. `select` picks, moves and resizes any mark. `adjust` stands beside a tool that
 * draws: it moves and resizes the selected marks, and every other press is the tool's.
 */
export type MarkInteractionMode = 'select' | 'adjust';

export interface MarkInteractionLayerProps {
  readonly viewer: ViewerApi;
  /**
   * The shell's layout revision: it moves each time the pages are laid out again. The selection
   * chrome is placed while the layer renders, and the viewer answers where a page is through
   * one long-lived object, so nothing else in the props says it has to be placed again.
   */
  readonly layout: number;
  /** The armed interaction; `null` renders the marks' selection only, and takes no pointer. */
  readonly mode: MarkInteractionMode | null;
  /** Every family's marks, in paint order. */
  readonly targets: readonly MarkTarget[];
  readonly selectedKeys: readonly string[];
  /** Suspends every listener; a gesture in flight is discarded. */
  readonly disabled?: boolean;
  readonly onSelectionChange: (keys: readonly string[]) => void;
  /**
   * One call per completed drag, with every key that moved and the distance the
   * pointer carried it, in page points (the space the core transforms in). Absent
   * means a press selects and never drags, so a read-only surface offers no drag it
   * could not commit.
   */
  readonly onMove?: (keys: readonly string[], dx: number, dy: number) => void;
  /**
   * One call per completed resize of a `resizable` mark, with its new box in page space.
   * Absent means no handles are offered.
   */
  readonly onResize?: (key: string, rect: MarkRect) => void;
  /** Already translated: the handles' accessible name. */
  readonly resizeLabel?: string;
  /** Enter on a focused link asks for what can be done with it: the link's key. */
  readonly onLinkOffer?: (key: string) => void;
  /** While no interaction is armed, a click on a link follows it (the hand tool). */
  readonly followsLinks?: boolean;
  /**
   * The already translated name and tooltip of a link. Another function describes every link again,
   * so it has to stay the same while the language does. Absent means the links are left as they are.
   */
  readonly describeLink?: (target: LinkTarget, click: LinkClick) => LinkDescription;
}

/**
 * The movement that turns a press into a drag rather than a click: a marquee on
 * blank page, a move on a mark. Below it the press is a click — a mark selects, an
 * empty press clears — so a shaky hand never moves a mark by a pixel.
 */
const DRAG_SLOP_PX = 3;
/** A page's own text run, as pdf.js writes it into `.textLayer`. */
const TEXT_RUN = '.textLayer span';
/**
 * A preview box: the outline of where the marks are being carried, never a fill —
 * it is a position, not a mark, and the paper under it has to stay readable.
 */
const PREVIEW_BOX_CLASS = 'absolute border border-dashed border-pdf-accent/70';

/** The space between a selected mark and its frame, in screen pixels. */
const FRAME_GAP = 5;
/** The smallest side a resized mark keeps, in page points. */
const MIN_RESIZE_SIDE = 8;
/** One arrow-key press scales a picture by this fraction of its size. */
const KEY_RESIZE_STEP = 0.05;

/** The four corners a handle can hold, as which edges of the box it sits on. */
const CORNERS = [
  { id: 'nw', right: false, bottom: false, cursor: 'nwse-resize' },
  { id: 'ne', right: true, bottom: false, cursor: 'nesw-resize' },
  { id: 'sw', right: false, bottom: true, cursor: 'nesw-resize' },
  { id: 'se', right: true, bottom: true, cursor: 'nwse-resize' },
] as const;

type ScreenBox = {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
};

/**
 * A box scaled about a fixed corner: `anchor` stays where it is, and the box reaches
 * toward `toward` by `scale` of its original extents, aspect kept, never smaller than
 * {@link MIN_RESIZE_SIDE} on its short side.
 */
export function scaledBox(bounds: MarkRect, anchor: MarkPoint, toward: MarkPoint, scale: number): MarkRect {
  const width = bounds[2] - bounds[0];
  const height = bounds[3] - bounds[1];
  const least = MIN_RESIZE_SIDE / Math.max(Math.min(width, height), 0.001);
  const factor = Math.max(scale, least);
  const x = anchor.x + Math.sign(toward.x - anchor.x || 1) * width * factor;
  const y = anchor.y + Math.sign(toward.y - anchor.y || 1) * height * factor;
  return [
    pagePoints(Math.min(anchor.x, x)),
    pagePoints(Math.min(anchor.y, y)),
    pagePoints(Math.max(anchor.x, x)),
    pagePoints(Math.max(anchor.y, y)),
  ];
}

/**
 * A box with the corner opposite `anchor` moved to `point`. An edge never crosses the anchor and no
 * side gets shorter than {@link MIN_RESIZE_SIDE}, or than it already is; a side without length (a
 * straight line's) has nothing to stretch and stays.
 */
export function stretchedBox(
  bounds: MarkRect,
  anchor: MarkPoint,
  held: MarkPoint,
  point: MarkPoint,
): MarkRect {
  const side = (low: number, high: number, fixed: number, from: number, to: number): [number, number] => {
    const length = high - low;
    if (length === 0) return [low, high];
    const direction = Math.sign(from - fixed);
    const reach = Math.max((to - fixed) * direction, Math.min(MIN_RESIZE_SIDE, length));
    const end = fixed + direction * reach;
    return [pagePoints(Math.min(fixed, end)), pagePoints(Math.max(fixed, end))];
  };
  const [x0, x1] = side(bounds[0], bounds[2], anchor.x, held.x, point.x);
  const [y0, y1] = side(bounds[1], bounds[3], anchor.y, held.y, point.y);
  return [x0, y0, x1, y1];
}

/** A mark with resize handles, and where it is. */
interface ResizeHold {
  readonly target: MarkTarget;
  readonly frame: MarkPageFrame;
  readonly bounds: MarkRect;
}

/** The page-space corner a screen corner of the box shows, and the one opposite it. */
function cornerPair(
  frame: MarkPageFrame,
  placed: ScreenBox,
  corner: (typeof CORNERS)[number],
): { readonly held: MarkPoint; readonly anchor: MarkPoint } {
  const heldX = placed.left + (corner.right ? placed.width : 0);
  const heldY = placed.top + (corner.bottom ? placed.height : 0);
  const anchorX = placed.left + (corner.right ? 0 : placed.width);
  const anchorY = placed.top + (corner.bottom ? 0 : placed.height);
  return { held: frame.toPage(heldX, heldY), anchor: frame.toPage(anchorX, anchorY) };
}

interface ResizeGesture {
  readonly pointerId: number;
  readonly key: string;
  readonly frame: MarkPageFrame;
  readonly bounds: MarkRect;
  readonly keepsAspect: boolean;
  readonly anchor: MarkPoint;
  /** The corner under the pointer at the press, in page space. */
  readonly held: MarkPoint;
  /** From the press to the corner itself: the handle is a little outside the mark. */
  readonly offset: MarkPoint;
  rect: MarkRect | null;
}

/**
 * `caretPositionFromPoint` is the standard (`Document.caretPositionFromPoint`);
 * Chromium shipped `caretRangeFromPoint` long before it. Either one answers the
 * question that matters: would the browser start selecting text here?
 *
 * They answer it in two shapes, and only the first is a text node. A press **on the
 * glyphs** resolves inside a text node — a caret however it is read, in a page's
 * text layer or in a rendered note. A press in the **leading of the same run** — a
 * pdf.js span is taller than the glyphs it holds, so the top and bottom of its own
 * box are leading, not blank — resolves to the *span*, and a press in the gap
 * between two runs resolves to the layer's own box. The first is still the text's:
 * it is where the browser anchors a selection and drags it across the words, so the
 * run's own box decides. The second is blank page, and blank page is the marquee's.
 */
function hasNativeCaret(x: number, y: number): boolean {
  const container = caretAt(x, y)?.node;
  if (container instanceof Text && container.data.trim() !== '') {
    // Caret APIs also return the nearest text node for blank space between lines.
    // Reserve only the run's actual painted box; otherwise a marquee cannot start there.
    const run = container.parentElement?.closest(TEXT_RUN);
    if (run !== null && run !== undefined) {
      const bounds = run.getBoundingClientRect();
      return x >= bounds.left && x <= bounds.right && y >= bounds.top && y <= bounds.bottom;
    }
  }
  // The caret's *element* (the leading of a run, or the layer's own box between
  // runs) and, on old engines, no caret at all: only a run's own box is text.
  const element = document.elementFromPoint(x, y);
  return Boolean(element?.closest(TEXT_RUN)?.textContent?.trim());
}

interface MarqueeGesture {
  readonly kind: 'marquee';
  readonly pointerId: number;
  readonly additive: boolean;
  /**
   * The press, in **content** pixels (client minus the scrolled content's origin), so a
   * wheel scroll during the drag keeps the anchored corner on the page it was pressed on.
   */
  readonly originX: number;
  readonly originY: number;
  /** The pointer, in client pixels; re-based on the content origin whenever it is read. */
  clientX: number;
  clientY: number;
}

/** One moving mark: the page-space box to preview and the frame it projects through. */
interface MoveBox {
  readonly frame: MarkPageFrame;
  readonly bounds: MarkRect;
}

interface MoveGesture {
  readonly kind: 'move';
  readonly pointerId: number;
  /** The mark was selected before this press, so a finger drags it instead of the page. */
  readonly held: boolean;
  /** Every key the drag carries: the whole selection, not just the mark under the pointer. */
  readonly keys: readonly string[];
  readonly moving: readonly MoveBox[];
  /**
   * The page the drag is anchored to: its frame turns the pointer's pixels into the
   * page points the commit is measured in, at every rotation.
   */
  readonly anchor: MarkPageFrame;
  /** The press point, in the anchor frame's page space. */
  readonly origin: MarkPoint;
  /** The press point in client pixels: what the drag threshold is measured against. */
  readonly clientX: number;
  readonly clientY: number;
  dx: number;
  dy: number;
  /** Cleared until the pointer passes the threshold: a press that never moved is a click. */
  started: boolean;
}

type Gesture = MarqueeGesture | MoveGesture;

/** What the handler closures read, so a listener registered once never goes stale. */
interface LatestMarkProps {
  readonly viewer: ViewerApi;
  readonly targets: readonly MarkTarget[];
  readonly selectedKeys: readonly string[];
  readonly mode: MarkInteractionMode | null;
  readonly onSelectionChange: (keys: readonly string[]) => void;
  readonly onMove?: ((keys: readonly string[], dx: number, dy: number) => void) | undefined;
  readonly disabled: boolean;
  readonly onLinkOffer?: ((key: string) => void) | undefined;
}

/**
 * A drag's distance is the inverse projection of the pointer's own travel, so it
 * arrives with float noise (`12.000000000000002`). A thousandth of a point is far
 * below anything a page can show, and the writer would otherwise stamp the noise
 * into the `/Rect` it translates.
 */
function pagePoints(value: number): number {
  return Math.round(value * 1000) / 1000;
}

export function MarkInteractionLayer({
  viewer,
  layout,
  mode,
  targets,
  selectedKeys,
  disabled = false,
  onSelectionChange,
  onMove,
  onResize,
  resizeLabel,
  onLinkOffer,
  followsLinks = false,
  describeLink,
}: MarkInteractionLayerProps) {
  const layerRef = useRef<HTMLDivElement | null>(null);
  const marqueeRef = useRef<HTMLSpanElement | null>(null);
  const previewRef = useRef<HTMLDivElement | null>(null);
  const gestureRef = useRef<Gesture | null>(null);
  const resizeRef = useRef<ResizeGesture | null>(null);
  /**
   * The click a handled press on a link owns. It is component state rather than
   * effect state on purpose: moving a persisted link makes the shell busy, which
   * disables or unmounts — and unmounting would take a listener registered inside
   * the gesture effect with it, letting the very click we consumed navigate.
   */
  const [click] = useState(clickSuppression);

  const latest = useRef<LatestMarkProps>({
    viewer,
    targets,
    selectedKeys,
    mode,
    onSelectionChange,
    onMove,
    disabled,
    onLinkOffer,
  });
  useEffect(() => {
    latest.current = {
      viewer,
      targets,
      selectedKeys,
      mode,
      onSelectionChange,
      onMove,
      disabled,
      onLinkOffer,
    };
  });

  // Mount lifetime, not armed-session lifetime: see `click` above.
  useEffect(() => {
    const onClick = (event: MouseEvent): void => {
      if (!click.consume()) {
        // Only a click the keyboard made has no count, and Ctrl or Cmd follows the link.
        const current = latest.current;
        if (event.detail !== 0 || event.ctrlKey || event.metaKey) return;
        if (current.mode !== 'select' || current.disabled || current.onLinkOffer === undefined) return;
        const key = linkKeyOf(event.target as Element);
        if (key === null || !current.targets.some((target) => target.key === key)) return;
        current.onLinkOffer(key);
      }
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener('click', onClick, true);
    return () => window.removeEventListener('click', onClick, true);
  }, [click]);

  // Without the select tool's hold on the page, the viewer's own links take the click.
  const linkClick: LinkClick =
    mode === 'select' ? (disabled ? 'follow' : 'select') : followsLinks ? 'follow' : 'none';
  useEffect(() => {
    // The layers are mounted in the overlay host, whose parent is the pane that scrolls the pages.
    const pane = layerRef.current?.closest('[data-viewer-overlay]')?.parentElement;
    if (pane == null || describeLink === undefined) return;
    const stopDescribing = describeLinks(pane, viewer.document, linkClick, describeLink);
    const stopWatching = linkClick === 'select' ? watchFollowKey(pane) : undefined;
    return () => {
      stopDescribing();
      stopWatching?.();
    };
  }, [viewer, linkClick, describeLink]);

  /**
   * The move preview outlives its gesture by exactly one render. A commit reaches
   * the marks asynchronously — the shell journals it, and a persisted mark's write
   * takes longer still — so the dashed outlines stand until the geometry they
   * preview arrives, and are cleared the moment it does. Clearing them at the drop
   * would flash the marks back where they started; a live drag keeps them, because
   * the pointer owns the preview until it lets go.
   *
   * No dependency array, on purpose: a render **is** the event here (the shell draws
   * new geometry, re-arms the tool, or disables the layer), and every one of them
   * retires a preview standing on its own.
   */
  useEffect(() => {
    if (gestureRef.current?.kind === 'move' || resizeRef.current !== null) return;
    previewRef.current?.replaceChildren();
  });

  useEffect(() => {
    if (mode === null || disabled) return;
    const layer = layerRef.current;
    // Both nodes are rendered unconditionally, so they are mounted by the time any effect runs.
    const marqueeNode = marqueeRef.current as HTMLSpanElement;
    const previewNode = previewRef.current as HTMLDivElement;

    marqueeNode.style.display = 'none';

    /** The marquee's two corners in content pixels, the frame the overlay draws in. */
    const marqueeBox = (gesture: MarqueeGesture) => {
      const container = latest.current.viewer.containerRect();
      const x = gesture.clientX - container.x;
      const y = gesture.clientY - container.y;
      return {
        minX: Math.min(x, gesture.originX),
        minY: Math.min(y, gesture.originY),
        maxX: Math.max(x, gesture.originX),
        maxY: Math.max(y, gesture.originY),
      };
    };

    const paintMarquee = (gesture: MarqueeGesture): void => {
      const box = marqueeBox(gesture);
      marqueeNode.style.display = 'block';
      marqueeNode.style.left = `${box.minX}px`;
      marqueeNode.style.top = `${box.minY}px`;
      marqueeNode.style.width = `${box.maxX - box.minX}px`;
      marqueeNode.style.height = `${box.maxY - box.minY}px`;
    };

    /**
     * The move's outline preview, one box per moving mark.
     *
     * The boxes are written straight into their own node rather than rendered: the
     * layer is mounted for the whole life of the document, `targets` is every mark
     * on every page, and a pointer move has to cost a style write and nothing else.
     * Children are reused across moves, so an element is created once per mark per
     * drag.
     */
    const paintMovePreview = (gesture: MoveGesture): void => {
      // A press empties the node and this is the only writer while the move lasts, so it never
      // holds more boxes than `moving` has marks (at least one: the mark that was pressed).
      gesture.moving.forEach((mark, index) => {
        const box = mark.frame.toScreenBox([
          mark.bounds[0] + gesture.dx,
          mark.bounds[1] + gesture.dy,
          mark.bounds[2] + gesture.dx,
          mark.bounds[3] + gesture.dy,
        ]);
        const existing = previewNode.children[index];
        let node: HTMLElement;
        if (existing instanceof HTMLElement) node = existing;
        else {
          node = previewNode.appendChild(document.createElement('span'));
          node.className = PREVIEW_BOX_CLASS;
          node.setAttribute('aria-hidden', 'true');
          node.dataset.markMovePreview = '';
        }
        // A hairline mark still gets a box the user can see, straddling its geometry.
        node.style.left = `${box.left - 1}px`;
        node.style.top = `${box.top - 1}px`;
        node.style.width = `${Math.max(box.width, 2)}px`;
        node.style.height = `${Math.max(box.height, 2)}px`;
      });
    };

    /**
     * The marquee's own rectangles, one per page any target lives on.
     *
     * `MarkPageFrame.toPage` answers in content pixels — the frame `marqueeBox` returns.
     * Feeding it client pixels would put every marquee a panel-width down and to the right of the
     * pointer, selecting marks the gesture never crosses and missing the ones it does.
     */
    const marqueeAreas = (gesture: MarqueeGesture): readonly MarkArea[] => {
      const { viewer: currentViewer, targets: currentTargets } = latest.current;
      const { minX, minY, maxX, maxY } = marqueeBox(gesture);
      const areas: MarkArea[] = [];
      const seen = new Set<number>();
      for (const target of currentTargets) {
        if (seen.has(target.pageIndex)) continue;
        seen.add(target.pageIndex);
        const frame = markPageFrameOf(currentViewer, target.pageIndex);
        if (frame === null) continue;
        const first = frame.toPage(minX, minY);
        const second = frame.toPage(maxX, maxY);
        areas.push({ pageIndex: target.pageIndex, rect: [first.x, first.y, second.x, second.y] });
      }
      return areas;
    };

    /**
     * Everything a drag needs, measured once at the press: the frames of every page
     * the selection touches (a page's own `/Rotate` is its own) and the page-space
     * box of every mark that will move. A pointer move then only projects and writes.
     */
    const moveBoxes = (
      keys: readonly string[],
      currentTargets: readonly MarkTarget[],
    ): { readonly boxes: readonly MoveBox[]; readonly frames: Map<number, MarkPageFrame> } => {
      const frames = new Map<number, MarkPageFrame>();
      const boxes: MoveBox[] = [];
      for (const key of keys) {
        const target = currentTargets.find((candidate) => candidate.key === key);
        if (target === undefined) continue;
        let frame = frames.get(target.pageIndex);
        if (frame === undefined) {
          const measured = markPageFrameOf(latest.current.viewer, target.pageIndex);
          if (measured === null) continue;
          frames.set(target.pageIndex, measured);
          frame = measured;
        }
        const bounds = targetBounds(target);
        if (bounds === null) continue;
        boxes.push({ frame, bounds });
      }
      return { boxes, frames };
    };

    /** Abandon an unfinished gesture: a canceled drag moves and resizes nothing, not even part of it. */
    const abandonGesture = (): void => {
      if (gestureRef.current === null && resizeRef.current === null) return;
      gestureRef.current = null;
      resizeRef.current = null;
      marqueeNode.style.display = 'none';
      previewNode.replaceChildren();
    };

    const onPointerDown = (event: PointerEvent): void => {
      if (event.button !== 0 || gestureRef.current !== null) return;
      const {
        viewer: currentViewer,
        targets: currentTargets,
        selectedKeys: currentSelection,
      } = latest.current;
      const point = currentViewer.pointToPage(event.clientX, event.clientY);
      // The gutter between pages is not a page: nothing to select, nothing to clear.
      if (point === null) return;
      const owner = pageGestureAt(event.clientX, event.clientY);
      if (!owner.available) return;
      if (
        mode === 'adjust' &&
        !overSelection(currentViewer, currentTargets, currentSelection, event.clientX, event.clientY)
      ) {
        return;
      }
      // A press this layer does not consume must leave the next click alone.
      click.reset();
      // The browser and the viewer follow the link.
      if (owner.onLink && (event.ctrlKey || event.metaKey)) return;
      // A preview left standing by the previous drag is stale the moment a new one
      // starts; a commit that lands clears it on its own render.
      previewNode.replaceChildren();
      const additive = mode === 'select' && (event.shiftKey || event.ctrlKey || event.metaKey);

      const hits = hitTargets(currentTargets, point, clickSlop(currentViewer, point.pageIndex)).filter(
        (target) => mode === 'select' || currentSelection.includes(target.key),
      );
      const hit = hits[hits.length - 1];
      if (hit !== undefined) {
        let keys: readonly string[];
        if (!additive) {
          // A press on a mark that is already selected keeps the selection as it is:
          // the drag that follows carries all of it, and collapsing to the mark
          // under the pointer first would silently drop the rest.
          keys = currentSelection.includes(hit.key) ? currentSelection : [hit.key];
        } else if (currentSelection.includes(hit.key)) {
          keys = currentSelection.filter((key) => key !== hit.key);
        } else {
          keys = [...currentSelection, hit.key];
        }
        if (keys !== currentSelection) latest.current.onSelectionChange(keys);
        // The click was aimed at the mark, so the text selection underneath it is stale.
        window.getSelection()?.removeAllRanges();
        event.preventDefault();
        releaseFocusHolder();
        // A link under the mark does not also navigate: this press was handled.
        if (owner.onLink) click.suppress();

        const { onMove: move } = latest.current;
        if (move === undefined || !keys.includes(hit.key)) return;
        const { boxes, frames } = moveBoxes(keys, currentTargets);
        const anchor = frames.get(point.pageIndex);
        if (anchor === undefined) return;
        const container = currentViewer.containerRect();
        gestureRef.current = {
          kind: 'move',
          pointerId: event.pointerId,
          held: currentSelection.includes(hit.key),
          keys,
          moving: boxes,
          anchor,
          origin: anchor.toPage(event.clientX - container.x, event.clientY - container.y),
          clientX: event.clientX,
          clientY: event.clientY,
          dx: 0,
          dy: 0,
          started: false,
        };
        try {
          layer?.setPointerCapture(event.pointerId);
        } catch {
          // Capture is a bonus (drags that leave the window); the window listeners
          // below deliver the gesture either way.
        }
        return;
      }

      // Text stays the text layer's: a drag across words selects words, and a link
      // nothing handled stays the link's.
      if (owner.onLink || hasNativeCaret(event.clientX, event.clientY)) return;

      const origin = currentViewer.containerRect();
      gestureRef.current = {
        kind: 'marquee',
        pointerId: event.pointerId,
        additive,
        originX: event.clientX - origin.x,
        originY: event.clientY - origin.y,
        clientX: event.clientX,
        clientY: event.clientY,
      };
      event.preventDefault();
      releaseFocusHolder();
      try {
        layer?.setPointerCapture(event.pointerId);
      } catch {
        // As above: the gesture does not depend on capture.
      }
    };

    /** The page whose pointer says "move" now: it is over a selected mark. */
    let hovered: Element | null = null;
    const showMoveCursor = (page: Element | null): void => {
      if (page === hovered) return;
      hovered?.removeAttribute('data-over-selection');
      page?.setAttribute('data-over-selection', '');
      hovered = page;
    };
    const hoverSelection = (event: PointerEvent): void => {
      const { viewer: currentViewer, targets: currentTargets, selectedKeys: keys } = latest.current;
      const over =
        event.buttons === 0 &&
        overSelection(currentViewer, currentTargets, keys, event.clientX, event.clientY);
      showMoveCursor(over && event.target instanceof Element ? event.target.closest('.page') : null);
    };

    const onPointerMove = (event: PointerEvent): void => {
      const gesture = gestureRef.current;
      if (gesture === null) hoverSelection(event);
      if (gesture === null || gesture.pointerId !== event.pointerId) return;

      if (gesture.kind === 'marquee') {
        gesture.clientX = event.clientX;
        gesture.clientY = event.clientY;
        paintMarquee(gesture);
        return;
      }

      if (!gesture.started) {
        const travel = Math.max(
          Math.abs(event.clientX - gesture.clientX),
          Math.abs(event.clientY - gesture.clientY),
        );
        if (travel < DRAG_SLOP_PX) return;
        gesture.started = true;
      }
      // Re-based on the content origin of this moment: a wheel scroll during the drag
      // moves the pages, and the anchor frame was measured in content pixels.
      const container = latest.current.viewer.containerRect();
      const point = gesture.anchor.toPage(event.clientX - container.x, event.clientY - container.y);
      gesture.dx = pagePoints(point.x - gesture.origin.x);
      gesture.dy = pagePoints(point.y - gesture.origin.y);
      paintMovePreview(gesture);
    };

    const onPointerUp = (event: PointerEvent): void => {
      const gesture = gestureRef.current;
      if (gesture === null || gesture.pointerId !== event.pointerId) return;
      gestureRef.current = null;

      if (gesture.kind === 'move') {
        // One gesture, one intent: the whole selection moves as one journalled step.
        // A press that never passed the threshold committed nothing and stays a click.
        if (gesture.started && (gesture.dx !== 0 || gesture.dy !== 0)) {
          latest.current.onMove?.(gesture.keys, gesture.dx, gesture.dy);
        } else {
          previewNode.replaceChildren();
        }
        return;
      }

      marqueeNode.style.display = 'none';
      const box = marqueeBox(gesture);
      const moved = Math.max(box.maxX - box.minX, box.maxY - box.minY) >= DRAG_SLOP_PX;
      if (!moved) {
        // An empty click clears, and a modifier-click keeps what was there.
        if (!gesture.additive) latest.current.onSelectionChange([]);
        return;
      }
      const hits = marqueeTargets(latest.current.targets, marqueeAreas(gesture)).map((hit) => hit.key);
      let keys: readonly string[];
      if (!gesture.additive) keys = hits;
      else {
        const merged = [...latest.current.selectedKeys];
        for (const key of hits) if (!merged.includes(key)) merged.push(key);
        keys = merged;
      }
      latest.current.onSelectionChange(keys);
    };

    const onPointerCancel = (event: PointerEvent): void => {
      if (gestureRef.current?.pointerId !== event.pointerId) return;
      abandonGesture();
    };
    const onLostPointerCapture = (): void => {
      abandonGesture();
    };

    /**
     * The window lost focus mid-gesture, so the pointerup is never coming: the
     * intent is discarded here rather than left to be committed by the next click.
     * An element's own `blur` does not bubble, so this is only the window's.
     */
    const onBlur = (): void => {
      abandonGesture();
    };

    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || (gestureRef.current === null && resizeRef.current === null)) return;
      // Taken here: the shell's own step back would clear the selection.
      event.preventDefault();
      abandonGesture();
    };

    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('pointermove', onPointerMove, true);
    window.addEventListener('pointerup', onPointerUp, true);
    window.addEventListener('pointercancel', onPointerCancel, true);
    window.addEventListener('blur', onBlur);
    window.addEventListener('keydown', onKeyDown);
    layer?.addEventListener('lostpointercapture', onLostPointerCapture);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('pointermove', onPointerMove, true);
      window.removeEventListener('pointerup', onPointerUp, true);
      window.removeEventListener('pointercancel', onPointerCancel, true);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('keydown', onKeyDown);
      layer?.removeEventListener('lostpointercapture', onLostPointerCapture);
      showMoveCursor(null);
      abandonGesture();
    };
  }, [click, disabled, mode]);

  /**
   * A finger that starts on a selected mark drags the mark: the browser would scroll the page
   * and cancel the pointer. Everywhere else a finger scrolls, so this listens only while there is
   * a selection, and a second finger still zooms.
   */
  const dragsByTouch = mode !== null && !disabled && onMove !== undefined && selectedKeys.length > 0;
  useEffect(() => {
    if (!dragsByTouch) return;
    const onTouchMove = (event: TouchEvent): void => {
      const gesture = gestureRef.current;
      if (gesture?.kind === 'move' && gesture.held && event.touches.length === 1) event.preventDefault();
    };
    window.addEventListener('touchmove', onTouchMove, { passive: false });
    return () => window.removeEventListener('touchmove', onTouchMove);
  }, [dragsByTouch]);

  // One reading of the pages per layout: a page with three marks on it is measured once, not
  // three times, and a new layout revision measures it again.
  const frames = pageFramesAt(viewer, layout);
  const selection = new Set(selectedKeys);

  /** The one mark that can have handles. */
  const handleKey =
    mode !== null && onResize !== undefined && selectedKeys.length === 1 ? selectedKeys[0] : undefined;
  const resizable =
    targets.find((target) => target.key === handleKey && target.resizable !== undefined) ?? null;
  const resizableFrame = resizable === null ? null : frames.of(resizable.pageIndex);
  const resizableBounds = resizable === null ? null : targetBounds(resizable);
  /** The mark as it is listed and laid out now. */
  const listed: ResizeHold | null =
    resizable === null || resizableFrame === null || resizableBounds === null
      ? null
      : { target: resizable, frame: resizableFrame, bounds: resizableBounds };
  /** A resize can start from the box on screen. */
  const settled = !disabled && listed !== null;

  /** The mark whose handle has the keyboard. */
  const [grippedKey, setGrippedKey] = useState<string | null>(null);
  /**
   * That mark as it was last listed. A resize is written into the file, which disables the layer
   * and leaves the mark unlisted for a moment: its handles stay for the keys that come meanwhile.
   */
  const [lastListed, setLastListed] = useState<ResizeHold | null>(null);
  const isGripped = grippedKey !== null && grippedKey === handleKey;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the frame is measured anew with the layout, and is another object each time
  useEffect(() => {
    if (isGripped && listed !== null) setLastListed(listed);
  }, [isGripped, resizable, viewer, layout]);
  const held = settled ? listed : isGripped ? (listed ?? lastListed) : null;
  const heldBox = held === null ? null : held.frame.toScreenBox(held.bounds);

  // The handles are gone with their mark or its selection: the focus they had is the pages'.
  useEffect(() => {
    if (grippedKey === null || isGripped) return;
    setGrippedKey(null);
    setLastListed(null);
    if (document.activeElement !== document.body) return;
    layerRef.current?.closest<HTMLElement>('[data-page-scroller]')?.focus({ preventScroll: true });
  }, [grippedKey, isGripped]);

  /**
   * The size last asked for, until the mark is listed with it: the next step starts from there,
   * so quick or held keys add up.
   */
  const askedRef = useRef<{ readonly key: string; readonly rect: MarkRect } | null>(null);
  useEffect(() => {
    if (settled) askedRef.current = null;
  });
  const askSize = (key: string, rect: MarkRect): void => {
    askedRef.current = { key, rect };
    onResize?.(key, rect);
  };

  /** The dashed outline of the box a resize would commit. */
  const paintResize = (frame: MarkPageFrame, rect: MarkRect): void => {
    // Rendered unconditionally, and a resize can only be dragged from a handle that is mounted with it.
    const node = previewRef.current as HTMLDivElement;
    const box = frame.toScreenBox(rect);
    const existing = node.firstElementChild;
    let outline: HTMLElement;
    if (existing instanceof HTMLElement && node.childElementCount === 1) outline = existing;
    else {
      node.replaceChildren();
      outline = node.appendChild(document.createElement('span'));
      outline.className = PREVIEW_BOX_CLASS;
      outline.setAttribute('aria-hidden', 'true');
    }
    outline.style.left = `${box.left - 1}px`;
    outline.style.top = `${box.top - 1}px`;
    outline.style.width = `${Math.max(box.width, 2)}px`;
    outline.style.height = `${Math.max(box.height, 2)}px`;
  };

  return (
    <div ref={layerRef} className="pointer-events-none absolute inset-0 z-20 overflow-hidden scheme-light">
      {/* Redaction intents are drawn whenever they exist, tools or no tools: the
          mark *is* the area that will be erased, so the page shows it, not only a panel row. Seeing
          the mark is what makes marking
          destructive-later-but-visible-now honest; applying it stays a separate,
          explicit step. */}
      {targets
        .filter((target) => target.family === 'redaction')
        .flatMap((target) => {
          const frame = frames.of(target.pageIndex);
          if (frame === null) return [];
          return target.boxes.map((box) => {
            const placed = frame.toScreenBox(box);
            if (placed.width <= 0 && placed.height <= 0) return null;
            return (
              <span
                key={`${target.key}:${box.join(',')}`}
                aria-hidden="true"
                data-mark-family={target.family}
                data-mark-key={target.key}
                className="absolute border border-kumo-danger bg-kumo-danger/20"
                style={placed}
              />
            );
          });
        })}

      {/* The selection's own bounds, for every family and every mark in it: a line clear of the
          mark, which stays as readable as it is without a selection. */}
      {targets.map((target) => {
        if (!selection.has(target.key)) return null;
        const frame = frames.of(target.pageIndex);
        const bounds = targetBounds(target);
        if (frame === null || bounds === null) return null;
        const placed = frame.toScreenBox(bounds);
        return (
          <span
            key={target.key}
            aria-hidden="true"
            data-mark-selection={target.family}
            data-mark-key={target.key}
            className="absolute border border-pdf-accent"
            style={{
              left: placed.left - FRAME_GAP,
              top: placed.top - FRAME_GAP,
              width: placed.width + FRAME_GAP * 2,
              height: placed.height + FRAME_GAP * 2,
            }}
          />
        );
      })}

      {/* A single selected mark's corner handles: drag to resize, or focus one and
          use the arrow keys. They are the only part of this layer that takes the
          pointer, and they sit outside the page surfaces, so the window listeners
          above leave their presses alone. */}
      {held !== null && heldBox !== null
        ? CORNERS.map((corner) => (
            <button
              // Another mark has handles of its own: the focus does not pass from mark to mark.
              key={`${held.target.key} ${corner.id}`}
              type="button"
              aria-label={resizeLabel}
              data-mark-resize={corner.id}
              aria-disabled={!settled || undefined}
              onFocus={() => setGrippedKey(held.target.key)}
              onBlur={() => setGrippedKey(null)}
              className="pointer-events-auto absolute flex size-6 touch-none items-center justify-center pointer-coarse:size-11"
              style={{
                left: heldBox.left + (corner.right ? heldBox.width + FRAME_GAP : -FRAME_GAP),
                top: heldBox.top + (corner.bottom ? heldBox.height + FRAME_GAP : -FRAME_GAP),
                translate: '-50% -50%',
                cursor: corner.cursor,
              }}
              onPointerDown={(event) => {
                if (event.button !== 0 || !settled) return;
                event.preventDefault();
                event.stopPropagation();
                event.currentTarget.setPointerCapture(event.pointerId);
                const { target, frame, bounds } = held;
                const pair = cornerPair(frame, heldBox, corner);
                const origin = viewer.containerRect();
                const press = frame.toPage(event.clientX - origin.x, event.clientY - origin.y);
                resizeRef.current = {
                  pointerId: event.pointerId,
                  key: target.key,
                  frame,
                  bounds,
                  keepsAspect: target.resizable === 'scaled',
                  ...pair,
                  offset: { x: pair.held.x - press.x, y: pair.held.y - press.y },
                  rect: null,
                };
              }}
              onPointerMove={(event) => {
                const gesture = resizeRef.current;
                if (gesture === null || gesture.pointerId !== event.pointerId) return;
                const container = viewer.containerRect();
                const at = gesture.frame.toPage(event.clientX - container.x, event.clientY - container.y);
                const point = { x: at.x + gesture.offset.x, y: at.y + gesture.offset.y };
                const width = gesture.bounds[2] - gesture.bounds[0];
                const height = gesture.bounds[3] - gesture.bounds[1];
                const scale = Math.max(
                  Math.abs(point.x - gesture.anchor.x) / Math.max(width, 0.001),
                  Math.abs(point.y - gesture.anchor.y) / Math.max(height, 0.001),
                );
                gesture.rect = gesture.keepsAspect
                  ? scaledBox(gesture.bounds, gesture.anchor, gesture.held, scale)
                  : stretchedBox(gesture.bounds, gesture.anchor, gesture.held, point);
                paintResize(gesture.frame, gesture.rect);
              }}
              onPointerUp={(event) => {
                const gesture = resizeRef.current;
                if (gesture === null || gesture.pointerId !== event.pointerId) return;
                resizeRef.current = null;
                if (gesture.rect === null) {
                  previewRef.current?.replaceChildren();
                  return;
                }
                askSize(gesture.key, gesture.rect);
              }}
              onPointerCancel={() => {
                resizeRef.current = null;
                previewRef.current?.replaceChildren();
              }}
              onKeyDown={(event) => {
                const grow = event.key === 'ArrowRight' || event.key === 'ArrowUp';
                const shrink = event.key === 'ArrowLeft' || event.key === 'ArrowDown';
                if (!grow && !shrink) return;
                event.preventDefault();
                event.stopPropagation();
                const { target, frame, bounds } = held;
                const asked = askedRef.current;
                // Something else holds the document: no size was asked for to go on from.
                if (!settled && asked?.key !== target.key) return;
                const from = settled || asked === null ? bounds : asked.rect;
                const { held: grip, anchor } = cornerPair(frame, frame.toScreenBox(from), corner);
                const scale = grow ? 1 + KEY_RESIZE_STEP : 1 - KEY_RESIZE_STEP;
                const stretched = {
                  x: anchor.x + (grip.x - anchor.x) * scale,
                  y: anchor.y + (grip.y - anchor.y) * scale,
                };
                askSize(
                  target.key,
                  target.resizable === 'scaled'
                    ? scaledBox(from, anchor, grip, scale)
                    : stretchedBox(from, anchor, grip, stretched),
                );
              }}
            >
              <span
                aria-hidden="true"
                className="size-2.75 rounded-xs border border-pdf-accent bg-pdf-paper"
              />
            </button>
          ))
        : null}

      {/* The move's own preview, and the rubber band. React renders the containers
          once and never touches their children or `style` again: the marquee's
          geometry and the preview's boxes are written straight into the DOM by the
          gesture, so a pointer move costs no reconciliation at all. */}
      <div ref={previewRef} />
      <span
        ref={marqueeRef}
        aria-hidden="true"
        data-mark-marquee=""
        className="absolute border border-kumo-focus bg-kumo-focus/10"
        style={{ display: 'none' }}
      />
    </div>
  );
}
