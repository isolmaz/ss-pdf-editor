/**
 * The annotation tool surface.
 *
 * One component, two jobs, because they share the only thing that is hard here —
 * the geometry:
 *
 *  - **input**: the armed tool draws a mark. Text-selection tools (highlight,
 *    underline, strikeout, squiggly) measure the real selection in the text
 *    layer, so a mark covers exactly the words the user selected; ink and the
 *    shapes are pointer gestures in page points; a note is a single click. A shape
 *    or a link area is a drag, or a click on each of two opposite corners (a press that
 *    moves is a drag of its own, whatever was clicked before it). Enter
 *    places a text box, a note, a shape or a link area in the middle of the visible
 *    part of the page.
 *  - **review**: the marks the session has not written to the file yet are drawn
 *    on top of the page, in the same space the writer converts from, so what the
 *    user sees before saving is what the file will contain afterwards.
 *
 * **Every kind is created here.** The engine's own annotation editors are not used.
 * A hand-off from an engine editor (pdf.js's `InkEditor`) that read the sampled path as
 * one stroke **per point** would turn a continuous pen stroke into a trail of round
 * dots on screen and in the file, and arming an editor switches the whole viewer into
 * an editing mode: the editor layer is rebuilt and the base canvas repainted per mark.
 * Creating every kind here means one flat, sampled path per gesture, no editor layers,
 * no mode switches. The engine still *displays* the file's
 * annotations, forms and widgets; its editing modes are simply never entered
 * (`PdfViewerPane` builds the stack with `annotationEditorMode: DISABLE`). So the
 * four text tools measure the browser's own selection in the text layer, ink and the
 * shapes are pointer gestures in page points, and a note is a single click.
 *
 * Selection, marquee and movement answer for every mark family at once —
 * measurements and redaction intents included — so `MarkInteractionLayer` owns
 * them. Deletion is a selection action, not a separate eraser.
 * What stays is `data-ann` on the visuals, because consumers look marks up by it.
 *
 * ## Two things the overlay has to get right
 *
 * A highlight is a **tint over the page's own pixels**, not a cover over them: in
 * the file it is a `/Highlight` with `/BM /Multiply`, so the overlay paints it in
 * the same blend mode (`mix-blend-mode: multiply`). A solid fill hides the words it marks at every
 * opacity; multiplied, the glyphs stay dark and
 * the tint darkens them the way a real marker does, at opacity 1 and where two
 * highlights overlap. The blend reaches the page only while nothing between them
 * isolates it, so the blended marks live in their **own root with no `z-index`**: a
 * positioned element with a z-index is a stacking context, a stacking context is an
 * isolated group, and an isolated group's backdrop stops at its own edge — the
 * multiply would then blend against nothing and paint solid again.
 *
 * A highlight has **two creators, and one press decides which**: the browser's own
 * text selection when the press began on the text layer and produced one (the mark
 * carries the selected lines as `quads`), and a freehand marker
 * stroke over everything else — a scan, an image, an area that is not text — where
 * there is nothing to select. Both produce the same kind, so selecting, moving,
 * rotating and deleting need no special case, and the freehand variant is one flat
 * run (`strokes: [[x, y, …]]`, the shape ink already carries) drawn as a single
 * continuous path rather than a trail of dots.
 *
 * An optional `AnnotationMark.rotation` is honored exactly as the writer stores it:
 * the geometry stays unrotated and the mark turns **clockwise about the centre of
 * `annotationBounds`** (`pdf-core/ops/annotation-transform.ts`, the same call the
 * writer and the hit tests use). Turning the stored corners in page space before the
 * projection is the same as turning them in the projected space, because the
 * projection is orientation-preserving at every zoom and for all four page
 * rotations — so a turned mark's outline is the geometry the file will carry.
 *
 * ## Geometry, once
 *
 * `mark-interaction.ts` owns the projection and the layer uses nothing else: a
 * mark's stored box goes through the same `appToDisplayPoint` × page scale pair
 * `MeasureLayer` draws with, at every zoom and for all four rotations.
 *
 * ## No interception surface
 *
 * The layer never covers the page: its root is `pointer-events-none` and it
 * listens on `window` while a tool is armed, starting a gesture only on a page and
 * never on a widget or on the shell's chrome (`pageGestureAt`). A transparent box
 * across the canvas would swallow every hover under it and — worse — the text
 * selection the four text tools have to measure, so the browser would have nothing
 * to select and no mark could ever be drawn over words.
 *
 * Drawing over a link is allowed (a mark covers what the user drew on), and a drag
 * that produced one cancels the click that follows it, so the link does not also
 * open (`clickSuppression` in `mark-interaction.ts`). A click that produced nothing
 * stays the link's.
 */

import {
  FREETEXT_DEFAULT_SIZE,
  FREETEXT_LINE_HEIGHT,
  FREETEXT_PADDING,
  freeTextSize,
  loadFreeTextCheck,
} from 'pdf-core/ops/annotation-freetext';
import { annotationBounds, type MarkTransform, transformPoint } from 'pdf-core/ops/annotation-transform';
import type { AnnotationKind, AnnotationMark, MarkBox } from 'pdf-core/ops/annotations';
import { annotationKindKey } from 'pdf-core/ops/annotations';
import type { LinkTargetRect } from 'pdf-core/ops/link-edit';
import { appToDisplayPoint } from 'pdf-core/ops/measure';
import type { MessageKey, Translator } from 'pdf-shared';
import { type Ref, useCallback, useEffect, useId, useImperativeHandle, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import type { ViewerApi } from '../viewer/PdfViewerPane';
import { selectTextUnderLinks } from './link-text-drag';
import {
  clickSuppression,
  KEYBOARD_BOX,
  MARK_DRAG_PX,
  type MarkPageFrame,
  type MarkPoint,
  markPageFrameOf,
  pageFramesAt,
  pageGestureAt,
  placesMark,
  readPagesAt,
  releaseFocusHolder,
  visibleMiddle,
} from './mark-interaction';
import { selectionBoxes } from './selection-boxes';

/**
 * The armed tool. Every annotation kind plus one tool that is **not** an annotation
 * kind: a link is an annotation in the file, but it is not a markup mark the session
 * holds — it is written straight to the file by `ops/link-edit.ts`, so it never
 * enters `AnnotationMark` and never travels the save path. Keeping it out of
 * `AnnotationKind` is what keeps those two models apart.
 *
 * Selection and movement are not creators: `MarkInteractionLayer` owns them
 * across all mark families, with one pointer owner per mode.
 */
export type AnnotationTool = AnnotationKind | 'link';

/** The kinds `markStyle` paints with one styled box per line: ink, shapes and typed text have their own branches. */
type MarkupKind = Exclude<AnnotationKind, 'ink' | 'shapes' | 'freetext'>;

/** What a command that writes the document asks of the text box being typed. */
export interface OpenText {
  /** Put the typed text on the page. `false`: it is refused, and its box stays and says why. */
  readonly commit: () => boolean;
}

/** A text box being typed: its words, and where its top-left corner is, in page points. */
export interface OpenTextBox {
  readonly text: string;
  readonly pageIndex: number;
  /** The clicked point, in page points: the box's top-left corner **as the reader sees it**. */
  readonly x: number;
  readonly y: number;
  /**
   * The box's width in points along the screen's horizontal: to the page's visible right
   * edge, at most {@link TEXT_BOX_WIDTH}. On a turned page that is not the page's own x.
   */
  readonly width: number;
  /**
   * Why the text could not be committed: the characters the writer cannot draw, and how far under
   * the box's top edge (in points) the message goes. `null` while nothing is wrong with it.
   */
  readonly refused: { readonly chars: string; readonly below: number } | null;
}

/** Holds the open text box of the document on screen while the layer that shows it is gone. */
export interface OpenTextKeeper {
  /** The document on screen: the one the box is typed on. */
  readonly documentId: string;
  /** The box a layer that is mounted shows again. */
  readonly read: () => OpenTextBox | null;
  /** The box as it is now; `null` once it holds no words, is on the page or is cancelled. */
  readonly keep: (box: OpenTextBox | null) => void;
}

export interface AnnotationLayerProps {
  readonly t: Translator;
  /** The armed tool; `null` renders only the marks the session already holds. */
  readonly tool: AnnotationTool | null;
  /**
   * The document takes no marks for now (an operation holds it): the tool draws nothing, and a text
   * box being typed waits as it is.
   */
  readonly suspended?: boolean;
  /** The text box being typed, for a command that writes the document while the caret is in it. */
  readonly openText?: Ref<OpenText>;
  /** Where the words of that box outlive the layer, which another document or a reload takes away. */
  readonly openTextKeeper?: OpenTextKeeper;
  readonly viewer: ViewerApi;
  /** The page a mark placed from the keyboard goes on (0-based). */
  readonly currentPage: number;
  /**
   * The shell's layout revision: it moves each time the pages are laid out again. The marks
   * are placed while the layer renders, and the viewer answers where a page is through one
   * long-lived object, so nothing else in the props says they have to be placed again.
   */
  readonly layout: number;
  /** Marks not yet written to the file — the overlay half. */
  readonly marks: readonly AnnotationMark[];
  readonly onCreate: (mark: AnnotationMark) => void;
  /** A press on the page starts another mark. */
  readonly onStart?: () => void;
  /** Whether the press at this point of the window belongs to a mark that is selected: nothing is drawn. */
  readonly isTaken?: (clientX: number, clientY: number) => boolean;
  /** A click of the shape or text tool, not a drag: whether it selected a mark there, so that nothing is started. */
  readonly onPick?: (clientX: number, clientY: number) => boolean;
  /**
   * A dragged rectangle for a tool that is not a mark — only the link tool. The rect
   * is converted to the space `ops/link-edit.ts` documents (`LinkTargetRect`): points
   * on the displayed page, which on a turned or cropped page is not the marks' own space.
   */
  readonly onRegion?: (region: LinkTargetRect) => void;
  /** Colour and opacity new marks inherit from the tool settings. */
  readonly color: string;
  readonly opacity: number;
  readonly thickness: number;
  readonly author: string;
  /** The shape the shapes tool draws; the property strip picks it. */
  readonly shape?: 'square' | 'circle' | 'line';
  /** Typed text: its colour and its size in points. */
  readonly textColor?: string;
  readonly fontSize?: number;
}

/** The width a new text box starts with, in points; it wraps inside it. */
const TEXT_BOX_WIDTH = 220;

/** The face the writer embeds, so the box on screen wraps where the file will. */
const TEXT_FACE = '"Pdf Noto Sans", "Noto Sans", sans-serif';

interface DragState {
  readonly pointerId: number;
  /**
   * The button is down. `false` once a click placed the first corner of a shape or a link
   * area: the box then follows the pointer until the click that places the opposite corner.
   */
  readonly held: boolean;
  /** The press places the opposite corner of a waiting box. */
  readonly closing: boolean;
  readonly pageIndex: number;
  /** Where the box starts: the press, or the first corner an earlier click placed. */
  startX: number;
  startY: number;
  /** Where this press began, and whether it has moved: a press that moves is a drag of its own. */
  readonly pressX: number;
  readonly pressY: number;
  readonly pressClientX: number;
  readonly pressClientY: number;
  moved: boolean;
  /** The press landed on a link: drawing over one must not also open it. */
  readonly onLink: boolean;
  currentX: number;
  currentY: number;
  /** Ink's live stroke, flat `[x, y, …]`, in the format the mark itself carries. */
  points: number[] | null;
}

/** A box or a line smaller than this, in page points, is none. */
const MIN_MARK_POINTS = 3;

/** The side of a note placed with a click, in page points. */
const NOTE_SIZE = 24;

/** The four tools that measure the browser's own text selection instead of dragging. */
function isTextTool(
  tool: AnnotationTool | null,
): tool is 'highlight' | 'underline' | 'strikeout' | 'squiggly' {
  return tool === 'highlight' || tool === 'underline' || tool === 'strikeout' || tool === 'squiggly';
}

/**
 * The boxes a mark paints: one quad per line for the text kinds, and `rect` for the
 * kinds that carry a single box (shapes, notes, and anything an importer rebuilt
 * from a `/Rect` alone).
 */
function markBoxes(mark: AnnotationMark): readonly MarkBox[] {
  if (mark.quads.length > 0) return mark.quads;
  return mark.rect === undefined ? [] : [mark.rect];
}

/** The note's box around the clicked point, kept whole inside the page. */
function noteBox(viewer: ViewerApi, pageIndex: number, point: MarkPoint): MarkBox {
  const geometry = viewer.pageGeometry(pageIndex);
  if (geometry === null) return [point.x, point.y, point.x + NOTE_SIZE, point.y + NOTE_SIZE];
  return [
    Math.min(Math.max(point.x - NOTE_SIZE / 2, geometry.x), geometry.x + geometry.width - NOTE_SIZE),
    Math.min(Math.max(point.y - NOTE_SIZE / 2, 0), geometry.height - NOTE_SIZE),
    Math.min(Math.max(point.x + NOTE_SIZE / 2, geometry.x + NOTE_SIZE), geometry.x + geometry.width),
    Math.min(Math.max(point.y + NOTE_SIZE / 2, NOTE_SIZE), geometry.height),
  ];
}

/** A stored `0 … 1` opacity, as CSS wants it. */
function cssOpacity(value: number): number {
  return Math.min(1, Math.max(0, value));
}

/** The least of a text box, in points, that stays on a page it is moved to. */
const REACHABLE = 40;

/** A box where it can be reached: on its own page, or on the nearest one left when that page is gone. */
function reachable(
  geometryOf: (pageIndex: number) => ReturnType<ViewerApi['pageGeometry']>,
  box: OpenTextBox,
): OpenTextBox {
  let { pageIndex } = box;
  while (pageIndex > 0 && geometryOf(pageIndex) === null) pageIndex -= 1;
  const page = geometryOf(pageIndex);
  if (pageIndex === box.pageIndex || page === null) return box;
  const inside = (at: number, start: number, size: number): number =>
    Math.min(Math.max(at, start + REACHABLE), start + size - REACHABLE);
  return { ...box, pageIndex, x: inside(box.x, page.x, page.width), y: inside(box.y, 0, page.height) };
}

/** Give the text box's field the height of its lines. */
function fitToText(field: HTMLTextAreaElement): void {
  field.style.height = 'auto';
  field.style.height = `${field.scrollHeight}px`;
}

export function AnnotationLayer({
  t,
  tool: armed,
  suspended = false,
  openText,
  openTextKeeper,
  viewer,
  currentPage,
  layout,
  marks,
  onCreate,
  onStart,
  isTaken,
  onPick,
  onRegion,
  color,
  opacity,
  thickness,
  author,
  shape = 'square',
  textColor = '#000000',
  fontSize = FREETEXT_DEFAULT_SIZE,
}: AnnotationLayerProps) {
  const tool = suspended ? null : armed;
  const layerRef = useRef<HTMLDivElement | null>(null);
  /** The text box being typed, and its field: one at a time, committed on blur. */
  const [draft, setDraft] = useState<OpenTextBox | null>(() => openTextKeeper?.read() ?? null);
  /** The same box for the handlers, which run before the next render. */
  const boxRef = useRef(draft);
  /**
   * The keeper of the document this layer is mounted over. The next document is in front one render
   * before the layer goes, so the props name that one while the box still belongs to this one.
   */
  const [home] = useState(openTextKeeper);
  /** The one way the box changes: a command that asks for its words right after finds them as they are. */
  const changeDraft = useCallback(
    (box: OpenTextBox | null) => {
      boxRef.current = box;
      setDraft(box);
      home?.keep(box === null || box.text.trim() === '' ? null : box);
    },
    [home],
  );
  const draftRef = useRef<HTMLTextAreaElement | null>(null);
  const attachField = useCallback((field: HTMLTextAreaElement | null) => {
    draftRef.current = field;
    // A box that is shown again has its lines already.
    if (field !== null && field.value !== '') fitToText(field);
  }, []);
  /** Commits the open box, if there is one; whether nothing stands in the way of writing the document. */
  const commitRef = useRef<(() => boolean) | null>(null);
  const refusalId = useId();
  const dragRef = useRef<DragState | null>(null);
  /**
   * The click a press that produced a mark owns, when that press landed on a link:
   * navigation is the *click's* default action, so canceling the pointerdown does
   * not cancel it. Component state rather than effect state because creating a mark
   * re-renders the shell, and an effect-scoped listener would be gone before the
   * click arrives.
   */
  const [click] = useState(clickSuppression);
  /** The ink stroke being drawn: one flat `[x, y, …]` list, the format the mark carries. */
  const [live, setLive] = useState<{ readonly pageIndex: number; readonly points: readonly number[] } | null>(
    null,
  );
  const [preview, setPreview] = useState<{ readonly pageIndex: number; readonly rect: MarkBox } | null>(null);
  // Parent renders (including scroll/history completion) may replace callbacks,
  // but must not cancel an in-flight stroke. Only tool/geometry changes do that.
  // The page being read changes while the reader scrolls, so it is read the same way.
  const callbacks = useRef({ onCreate, onStart, isTaken, onPick, onRegion, currentPage, openTextKeeper });
  useEffect(() => {
    callbacks.current = { onCreate, onStart, isTaken, onPick, onRegion, currentPage, openTextKeeper };
  });

  // Mount lifetime, not armed-session lifetime: see `click` above.
  useEffect(() => {
    const onClick = (event: MouseEvent): void => {
      if (!click.consume()) return;
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener('click', onClick, true);
    return () => window.removeEventListener('click', onClick, true);
  }, [click]);

  // A drag that starts on a link selects the words under it, like any other drag of these tools.
  // Declared before the gestures: the release that makes the mark may put the tool away.
  useEffect(() => (isTextTool(tool) ? selectTextUnderLinks(click) : undefined), [click, tool]);

  const finishMark = useCallback(
    (kind: AnnotationKind, pageIndex: number, boxes: readonly MarkBox[], extra?: Partial<AnnotationMark>) => {
      const now = new Date().toISOString();
      callbacks.current.onCreate({
        id: crypto.randomUUID(),
        kind,
        pageIndex,
        quads: boxes,
        color,
        opacity,
        contents: '',
        author,
        createdAt: now,
        thickness,
        ...extra,
      });
    },
    [author, color, opacity, thickness],
  );

  useEffect(() => {
    // Nothing of ours to listen for: no tool is armed.
    if (tool === null) return;
    const layer = layerRef.current as HTMLDivElement;

    /**
     * The pointer of the press a text tool is waiting to see released: the press that
     * began on a page with the primary button, whose drag is the browser's own selection.
     * It is what ties a release to a selection (see `commitSelection`).
     */
    let textPress: number | null = null;

    const resetGesture = (): void => {
      dragRef.current = null;
      textPress = null;
      setLive(null);
      setPreview(null);
    };

    /**
     * The text tools fire on release: the browser has finished the selection by
     * then, and the measured boxes are the ones the user can see. A selection made
     * earlier must not be re-committed, so only the release of a press that itself
     * started on a page (`textPress`, primary button) counts — never a right click,
     * a press that began on the chrome, or a gesture the browser cancelled.
     */
    const commitSelection = (kind: AnnotationKind): void => {
      const selections = selectionBoxes(viewer);
      if (selections.length === 0) return;
      for (const selection of selections) finishMark(kind, selection.pageIndex, selection.boxes);
      window.getSelection()?.removeAllRanges();
    };

    /** Open the text box with its top-left corner, as the reader sees the page, at this point. */
    const openDraft = (pageIndex: number, corner: MarkPoint): void => {
      const frame = markPageFrameOf(viewer, pageIndex);
      const room =
        frame === null ? TEXT_BOX_WIDTH : (frame.left + frame.width - frame.toScreen(corner).x) / frame.scale;
      changeDraft({
        text: '',
        pageIndex,
        x: corner.x,
        y: corner.y,
        width: Math.max(Math.min(TEXT_BOX_WIDTH, room), 40),
        refused: null,
      });
    };

    /** The shape or the link area between two opposite corners, in app space. */
    const finishBox = (pageIndex: number, from: MarkPoint, to: MarkPoint): void => {
      const rect: MarkBox = [
        Math.min(from.x, to.x),
        Math.min(from.y, to.y),
        Math.max(from.x, to.x),
        Math.max(from.y, to.y),
      ];
      if (tool === 'link') {
        const frame = markPageFrameOf(viewer, pageIndex);
        if (frame === null) return;
        const first = appToDisplayPoint(frame.geometry, { x: rect[0], y: rect[1] });
        const second = appToDisplayPoint(frame.geometry, { x: rect[2], y: rect[3] });
        // The rectangle is the whole gesture; what it links to is the shell's dialog.
        callbacks.current.onRegion?.({ pageIndex, rect: [first.u, first.v, second.u, second.v] });
        return;
      }
      // A line's `rect` is its two ends in the direction it was drawn: the file's `/L`
      // (`annotation-shapes.ts` `lineEndpoints`) and the overlay both read them from there.
      // The hit test gets the same two ends as a path, next to the rectangle around them: a
      // click on either selects the line. The writer ignores `strokes` for shapes.
      const ends: MarkBox = [from.x, from.y, to.x, to.y];
      finishMark('shapes', pageIndex, [rect], {
        shape,
        ...(shape === 'line' ? { rect: ends, strokes: [[...ends]] } : {}),
      });
    };

    const onPointerDown = (event: PointerEvent): void => {
      if (event.button !== 0 || dragRef.current?.held === true) return;
      const point = viewer.pointToPage(event.clientX, event.clientY);
      if (point === null) return;
      // A link is not protected — a mark has to be drawable over one — but a press
      // that produces a mark consumes the click, so the link does not also open.
      const owner = pageGestureAt(event.clientX, event.clientY);
      if (!owner.available || callbacks.current.isTaken?.(event.clientX, event.clientY) === true) return;
      click.reset();

      // The text tools must not take the pointer: the browser's own selection is what
      // measures the text they mark. `highlight` is the one of the four that can also be
      // drawn **freehand** — over a scan, or any page area with no text to select — so
      // its press starts sampling instead of returning, and its release decides between
      // the two: the selection when the browser made one, the stroke when it did not.
      if (isTextTool(tool) && tool !== 'highlight') {
        textPress = event.pointerId;
        return;
      }
      const typing = draftRef.current !== null && document.activeElement === draftRef.current;
      if (!isTextTool(tool)) {
        releaseFocusHolder();
        event.preventDefault();
      }
      const stroke = tool === 'ink' || tool === 'highlight';

      if (tool === 'freetext') {
        // A press inside the open box is the box's own (a protected target, filtered
        // above); a press anywhere else first blurs it, which commits it. The next box
        // starts only once the current one is gone.
        if (draftRef.current !== null) {
          // Letting go of the focus above committed a box that had it; one without it is committed here.
          if (!typing) commitRef.current?.();
          return;
        }
        if (callbacks.current.onPick?.(event.clientX, event.clientY) === true) {
          if (owner.onLink) click.suppress();
          return;
        }
        callbacks.current.onStart?.();
        openDraft(point.pageIndex, point);
        if (owner.onLink) click.suppress();
        return;
      }

      if (tool === 'note') {
        finishMark('note', point.pageIndex, [], { rect: noteBox(viewer, point.pageIndex, point) });
        if (owner.onLink) click.suppress();
        return;
      }

      try {
        if (!isTextTool(tool)) layer.setPointerCapture(event.pointerId);
      } catch {
        // Capture only keeps a drag that leaves the window; the window listeners
        // deliver the rest of the gesture either way.
      }
      // A click after a first corner places the opposite one; on another page it is a new first corner.
      const waiting = dragRef.current;
      const closing = waiting?.pageIndex === point.pageIndex;
      const { startX, startY } = closing ? waiting : { startX: point.x, startY: point.y };
      dragRef.current = {
        pointerId: event.pointerId,
        held: true,
        closing,
        pageIndex: point.pageIndex,
        startX,
        startY,
        pressX: point.x,
        pressY: point.y,
        pressClientX: event.clientX,
        pressClientY: event.clientY,
        moved: false,
        onLink: owner.onLink,
        currentX: point.x,
        currentY: point.y,
        points: stroke ? [point.x, point.y] : null,
      };
      if (!isTextTool(tool)) callbacks.current.onStart?.();
      setLive(stroke ? { pageIndex: point.pageIndex, points: [point.x, point.y] } : null);
      // A stroke draws itself; only the rectangle tools show a rectangle while dragging.
      setPreview(stroke ? null : { pageIndex: point.pageIndex, rect: [startX, startY, point.x, point.y] });
    };

    const onPointerMove = (event: PointerEvent): void => {
      const drag = dragRef.current;
      if (drag === null || drag.pointerId !== event.pointerId) return;
      const point = viewer.pointToPage(event.clientX, event.clientY);
      const away = point === null || point.pageIndex !== drag.pageIndex;
      if (
        drag.held &&
        !drag.moved &&
        (away ||
          Math.hypot(event.clientX - drag.pressClientX, event.clientY - drag.pressClientY) >= MARK_DRAG_PX)
      ) {
        // A drag, not the click that places a corner: its box starts where it was pressed.
        drag.moved = true;
        drag.startX = drag.pressX;
        drag.startY = drag.pressY;
      }
      if (away) return;
      drag.currentX = point.x;
      drag.currentY = point.y;

      const points = drag.points;
      if (points !== null) {
        points.push(point.x, point.y);
        setLive({ pageIndex: drag.pageIndex, points: [...points] });
        return;
      }
      setPreview({ pageIndex: drag.pageIndex, rect: [drag.startX, drag.startY, point.x, point.y] });
    };

    const onPointerUp = (event: PointerEvent): void => {
      const drag = dragRef.current;
      if (drag === null || !drag.held || drag.pointerId !== event.pointerId) {
        // The release of a text tool's press: it ends that press, and commits only as the
        // primary button's (a chord's last release is another button's).
        const pressed = textPress === event.pointerId;
        if (pressed) textPress = null;
        if (pressed && event.button === 0 && isTextTool(tool)) commitSelection(tool);
        return;
      }
      dragRef.current = null;
      const points = drag.points;
      setLive(null);
      setPreview(null);

      if (points !== null) {
        // A selection the browser made is the better answer for a text mark — and a
        // press that never moved can still have made one (a double click selects a
        // word) — so it is measured first. The stroke is the fallback that keeps the
        // marker working where there is no text to select at all: a scan, an image, a
        // blank area.
        const selections = isTextTool(tool) ? selectionBoxes(viewer) : [];
        if (selections.length > 0 && isTextTool(tool)) {
          for (const selection of selections) finishMark(tool, selection.pageIndex, selection.boxes);
          window.getSelection()?.removeAllRanges();
          if (drag.onLink) click.suppress();
          return;
        }
        if (points.length < 4) return; // a dot is not a stroke
        // The stroke's own bounding box, in the same space the writer converts.
        let minX = Number.POSITIVE_INFINITY;
        let minY = Number.POSITIVE_INFINITY;
        let maxX = Number.NEGATIVE_INFINITY;
        let maxY = Number.NEGATIVE_INFINITY;
        for (let index = 0; index + 1 < points.length; index += 2) {
          const x = points[index] as number;
          const y = points[index + 1] as number;
          minX = Math.min(minX, x);
          maxX = Math.max(maxX, x);
          minY = Math.min(minY, y);
          maxY = Math.max(maxY, y);
        }
        // One stroke, **flat**: `strokes` is a list of strokes, each a flat
        // `[x, y, …]` run. One two-number array per point would be read by the writer as
        // a separate single-point stroke, and a continuous pen stroke would reach the
        // screen and the file as a trail of dots. The bbox quad is the mark's fallback geometry
        // for every consumer that reads quads alone (a `highlight` is a `/Highlight`
        // with an `/InkList`, `annotation-shapes.ts`).
        const strokeKind = tool === 'highlight' ? 'highlight' : 'ink';
        finishMark(strokeKind, drag.pageIndex, [[minX, minY, maxX, maxY]], { strokes: [[...points]] });
        if (drag.onLink) click.suppress();
        return;
      }

      // Only the shapes and link tools press into a rectangle drag (the text tools
      // return, ink and the marker sample a stroke, text and notes finish on the press).
      const width = Math.abs(drag.currentX - drag.startX);
      const height = Math.abs(drag.currentY - drag.startY);
      // A line has a length and no area: straight across the page it is 0 points high.
      const size =
        tool === 'shapes' && shape === 'line' ? Math.hypot(width, height) : Math.min(width, height);
      const drawn = (drag.moved || drag.closing) && size >= MIN_MARK_POINTS;
      if (drag.moved && !drawn) return; // too flat to be a box
      // Both a first corner and a finished box are this press's, so a link under it stays shut.
      if (drag.onLink) click.suppress();
      if (!drawn) {
        // A click on a drawn mark selects it, unless it is the one that closes a waiting box.
        if (!drag.closing && callbacks.current.onPick?.(event.clientX, event.clientY) === true) return;
        // A click placed the first corner: the box waits for the opposite one.
        dragRef.current = { ...drag, held: false };
        setPreview({
          pageIndex: drag.pageIndex,
          rect: [drag.startX, drag.startY, drag.currentX, drag.currentY],
        });
        return;
      }
      finishBox(drag.pageIndex, { x: drag.startX, y: drag.startY }, { x: drag.currentX, y: drag.currentY });
    };

    /** Enter places what the armed tool makes on the page being read; Escape drops a first corner. */
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && dragRef.current !== null) {
        event.preventDefault();
        resetGesture();
      }
      if (!placesMark(event, layer)) return;
      const place = (
        size: { readonly width: number; readonly height: number },
        at: (pageIndex: number, from: MarkPoint, to: MarkPoint) => void,
      ): void => {
        const pageIndex = callbacks.current.currentPage;
        const middle = visibleMiddle(viewer, pageIndex, layer, size);
        if (middle === null) return;
        event.preventDefault();
        at(pageIndex, ...middle);
      };
      if (tool === 'freetext') {
        // As with a press, the open box is dealt with first, and the next Enter opens a new one.
        if (boxRef.current !== null) {
          event.preventDefault();
          commitRef.current?.();
          return;
        }
        place(
          { width: TEXT_BOX_WIDTH, height: fontSize * FREETEXT_LINE_HEIGHT + 2 * FREETEXT_PADDING },
          openDraft,
        );
      } else if (tool === 'note') {
        place({ width: 0, height: 0 }, (pageIndex, point) =>
          finishMark('note', pageIndex, [], { rect: noteBox(viewer, pageIndex, point) }),
        );
      } else if (tool === 'link' || tool === 'shapes') {
        const level = tool === 'shapes' && shape === 'line';
        place(level ? { ...KEYBOARD_BOX, height: 0 } : KEYBOARD_BOX, finishBox);
      }
    };

    const cancel = (event: PointerEvent): void => {
      // A text press the browser took over (dragging the selected words, a system gesture)
      // never produces the release that would commit, and must not be committed by the
      // release of whatever press comes next.
      if (textPress === event.pointerId) textPress = null;
      if (dragRef.current?.pointerId !== event.pointerId) return;
      resetGesture();
    };

    /**
     * The window lost focus mid-drag, so the pointerup is never coming: the partial
     * mark is discarded rather than left to be committed by the next click. An
     * element's own `blur` does not bubble, so this is only the window's.
     */
    const onBlur = (): void => {
      resetGesture();
    };

    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('pointermove', onPointerMove, true);
    window.addEventListener('pointerup', onPointerUp, true);
    window.addEventListener('pointercancel', cancel, true);
    window.addEventListener('blur', onBlur);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('pointermove', onPointerMove, true);
      window.removeEventListener('pointerup', onPointerUp, true);
      window.removeEventListener('pointercancel', cancel, true);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('keydown', onKeyDown);
      resetGesture();
    };
  }, [changeDraft, click, finishMark, fontSize, shape, tool, viewer]);

  // Putting the tool away drops the box the caret is in, but not a text that was refused: the
  // press on another tool is what tried to commit it, and the words are still the user's. So are
  // those of a box without the caret, which waits for an operation or is back with its document.
  // The tool that another document comes to the front with is no answer to the box of this one.
  useEffect(() => {
    if (armed === 'freetext' || callbacks.current.openTextKeeper?.documentId !== home?.documentId) return;
    const box = boxRef.current;
    if (box === null || box.refused !== null) return;
    if (document.activeElement === draftRef.current || box.text.trim() === '') changeDraft(null);
  }, [armed, changeDraft, home]);

  /** Names the characters of a text the writer cannot draw; `null` until its font is read. */
  const checkRef = useRef<((text: string) => string) | null>(null);
  // A box that is back with its document is there without the tool.
  const checks = tool === 'freetext' || draft !== null;
  useEffect(() => {
    if (!checks || checkRef.current !== null) return;
    loadFreeTextCheck().then(
      (check) => {
        checkRef.current = check;
      },
      // Without the font nothing can be checked here; the writer needs it too and says so.
      () => undefined,
    );
  }, [checks]);

  /**
   * Text selected **before** a text-markup tool was armed — from the context menu, the
   * menu bar, the tool library or the rail — is marked at once. The tool does not wait for a
   * new selection: otherwise "select, right-click, Highlight" would arm the tool and mark nothing.
   * Read through refs: this runs on arming only, not on every style change.
   */
  const armingRef = useRef({ viewer, finishMark });
  // Declared first: effects run in order, so the arming effect reads this render's values.
  useEffect(() => {
    armingRef.current = { viewer, finishMark };
  });
  useEffect(() => {
    if (!isTextTool(tool)) return;
    const { viewer: current, finishMark: finish } = armingRef.current;
    const selections = selectionBoxes(current);
    if (selections.length === 0) return;
    for (const selection of selections) finish(tool, selection.pageIndex, selection.boxes);
    window.getSelection()?.removeAllRanges();
  }, [tool]);

  /**
   * Commit the typed box: an empty one is no mark at all. The rectangle keeps the
   * corner the user clicked and the width it offered; its height is what the text
   * measured, which is also what the writer's own layout arrives at. A text with characters
   * the writer cannot draw stays in its box, which names them: as a mark it would stop every
   * save of the document. So does any text while the tool is suspended: a mark added while an
   * operation holds the document would miss what that operation writes. Returns whether no words
   * are left in the box.
   */
  const commitDraft = useCallback(
    (box: OpenTextBox, field: HTMLTextAreaElement, focusMoved: boolean): boolean => {
      if (suspended) return box.text.trim() === '';
      const current = reachable((pageIndex) => viewer.pageGeometry(pageIndex), box);
      const text = current.text.replace(/\s+$/u, '');
      if (text.trim() === '') {
        changeDraft(null);
        return true;
      }
      const frame = markPageFrameOf(viewer, current.pageIndex);
      // A page that is not laid out takes no mark: the words stay in the box.
      if (frame === null) return false;
      // Text that was refused and is unchanged stays refused, also before the font is read again.
      const chars = current.refused?.chars ?? checkRef.current?.(text) ?? '';
      if (chars !== '') {
        changeDraft({ ...current, refused: { chars, below: field.offsetHeight / frame.scale } });
        // Ctrl+Enter and a press on the page leave the focus nowhere: it goes back to the text.
        if (!focusMoved) field.focus();
        return false;
      }
      changeDraft(null);
      const size = Math.min(Math.max(fontSize, 1), 200);
      const lines = Math.max(
        1,
        Math.round((field.scrollHeight / frame.scale - 2 * FREETEXT_PADDING) / (size * FREETEXT_LINE_HEIGHT)),
      );
      const height = lines * size * FREETEXT_LINE_HEIGHT + 2 * FREETEXT_PADDING;
      // The box the reader typed into is upright on screen. On a page with its own
      // `/Rotate` that is a *turned* box in page space, so the mark stores the box
      // unturned about the same centre and carries the counter-turn as its own
      // rotation — the writer turns geometry and appearance together
      // (`annotation-transform.ts`), and the file then shows the text the way it was typed.
      const corner = frame.toScreen({ x: current.x, y: current.y });
      const centre = frame.toPage(
        corner.x + (current.width * frame.scale) / 2,
        corner.y + (height * frame.scale) / 2,
      );
      const turn = ((360 - frame.geometry.rotation) % 360) as 0 | 90 | 180 | 270;
      finishMark('freetext', current.pageIndex, [], {
        rect: [
          centre.x - current.width / 2,
          centre.y - height / 2,
          centre.x + current.width / 2,
          centre.y + height / 2,
        ],
        contents: text,
        color: textColor,
        opacity: 1,
        fontSize: size,
        ...(turn === 0 ? {} : { rotation: turn }),
      });
      return true;
    },
    [changeDraft, finishMark, fontSize, suspended, textColor, viewer],
  );
  useEffect(() => {
    commitRef.current = () => {
      if (draft === null) return true;
      // A box whose page is not laid out has no field, and its words are not on the page.
      if (draftRef.current === null) return draft.text.trim() === '';
      return commitDraft(draft, draftRef.current, false);
    };
  });
  useImperativeHandle(openText, () => ({ commit: () => commitRef.current?.() !== false }), []);

  // One reading of the pages per layout: three marks on a page are measured once, and a
  // new layout revision measures them again.
  const frames = pageFramesAt(viewer, layout);
  const geometries = readPagesAt(layout, (pageIndex) => viewer.pageGeometry(pageIndex));
  const shown = draft === null ? null : reachable(geometries.of, draft);

  const renderMark = (mark: AnnotationMark): React.ReactNode => {
    const frame = frames.of(mark.pageIndex);
    return frame === null ? null : markVisual(mark, frame);
  };

  /**
   * The stroke being drawn: ink's, or a freehand highlight's — the same path with the
   * mark's own blend. It is built once and placed in whichever root it belongs to, so a
   * marker drag is drawn *multiplied* while it happens and the words under it stay
   * readable during the gesture and not only after the release. Nothing else about the
   * two is different: the geometry is exactly what the committed mark will carry.
   */
  const liveStroke =
    live === null
      ? null
      : (() => {
          const frame = frames.of(live.pageIndex);
          if (frame === null) return null;
          return (
            <svg
              aria-hidden="true"
              className="pointer-events-none absolute overflow-visible z-10"
              style={{
                left: 0,
                top: 0,
                width: 1,
                height: 1,
                mixBlendMode: tool === 'highlight' ? 'multiply' : undefined,
              }}
            >
              <polyline
                points={strokePath(live.points, frame, null)}
                fill="none"
                stroke={color}
                strokeOpacity={cssOpacity(opacity)}
                strokeWidth={Math.max(1, thickness * frame.scale)}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          );
        })();

  return (
    <>
      {/*
        The blended half first, in a root **without a z-index**.

        `mix-blend-mode: multiply` blends with what is painted behind the element, and
        the group it can reach ends at the nearest isolated ancestor — which a
        positioned element with a `z-index` is, because a stacking context is an
        isolated group. A multiply inside the `z-20` root below would therefore blend
        against an empty backdrop: the tint would paint solid and hide the words it
        marks. So a highlight lives here instead: above the
        page's own canvas by document order (this layer is mounted after the viewer),
        below every other mark and below the shell's chrome (`z-30` and up). Nothing in
        this root may set `opacity`, `transform`, `filter`, `isolation`, `will-change`
        or `contain: paint` — each of them would isolate it again and turn the tint
        back into a cover.
      */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden">
        {marks.filter((mark) => mark.kind === 'highlight').map(renderMark)}
        {/* A freehand marker drag is the same tint as the mark it will become. */}
        {tool === 'highlight' ? liveStroke : null}
      </div>

      <div
        ref={layerRef}
        className="pointer-events-none absolute inset-0 z-20 overflow-hidden scheme-light"
        // The pen, the marker, shapes and the link region are drags across the page, and the
        // finger that drags must not scroll the document (which cancels the pointer): the
        // viewer's scroll container answers this mark with `touch-action: none`
        // (`PdfViewerPane`). The page, not this inert layer, is what the finger touches.
        // The other tools are a tap or the browser's own selection, and keep touch scrolling.
        data-touch-draw={
          tool === 'ink' || tool === 'shapes' || tool === 'link' || tool === 'highlight' ? '' : undefined
        }
      >
        {/* The armed tool's name, for assistive tech. It is a status, not a control:
            every binding stays in `useShortcuts.ts`. */}
        {tool === null ? null : (
          <p className="sr-only" aria-live="polite">
            {t(toolLabelKey(tool))}
          </p>
        )}

        {/* The review half: marks the session holds but the file does not yet. Each
            mark's visuals sit under one `data-ann` node, the identity consumers look
            marks up by. The highlights are the one family drawn in the root above. */}
        {marks.filter((mark) => mark.kind !== 'highlight').map(renderMark)}

        {shown === null
          ? null
          : (() => {
              const frame = frames.of(shown.pageIndex);
              if (frame === null) return null;
              // The field is upright on screen whatever the page's own turn: it is
              // placed at the clicked point in screen space, never rotated.
              const corner = frame.toScreen({ x: shown.x, y: shown.y });
              const placed = {
                left: corner.x,
                top: corner.y,
                width: shown.width * frame.scale,
                height: (fontSize * FREETEXT_LINE_HEIGHT + 2 * FREETEXT_PADDING) * frame.scale,
              };
              const { refused } = shown;
              return (
                <>
                  <textarea
                    ref={attachField}
                    // The box exists to be typed into: focusing it on open is the point. One that is
                    // shown again leaves the focus where the user is.
                    // biome-ignore lint/a11y/noAutofocus: the field was opened by this click
                    autoFocus={shown.text === ''}
                    value={shown.text}
                    aria-label={t('ann.freetext.editor')}
                    aria-invalid={refused === null ? undefined : true}
                    aria-describedby={refused === null ? undefined : refusalId}
                    placeholder={t('ann.freetext.placeholder')}
                    readOnly={suspended}
                    rows={1}
                    onChange={(event) => {
                      fitToText(event.currentTarget);
                      changeDraft({ ...shown, text: event.currentTarget.value, refused: null });
                    }}
                    onBlur={(event) => commitDraft(shown, event.currentTarget, event.relatedTarget !== null)}
                    onKeyDown={(event) => {
                      const pages = event.currentTarget.closest<HTMLElement>('[data-page-scroller]');
                      if (event.key === 'Escape') {
                        event.preventDefault();
                        event.stopPropagation();
                        // The box is gone before the focus moves: a blur would commit its text.
                        flushSync(() => changeDraft(null));
                      } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                        event.preventDefault();
                        event.currentTarget.blur();
                      } else return;
                      // The keyboard goes on from the pages, unless refused text took the focus back.
                      if (document.activeElement === document.body) pages?.focus({ preventScroll: true });
                    }}
                    className="pointer-events-auto absolute resize-none overflow-hidden border border-dashed border-kumo-focus bg-kumo-base/70 outline-none"
                    style={{
                      ...placed,
                      height: undefined,
                      minHeight: placed.height,
                      color: textColor,
                      fontFamily: TEXT_FACE,
                      fontSize: fontSize * frame.scale,
                      lineHeight: FREETEXT_LINE_HEIGHT,
                      padding: FREETEXT_PADDING * frame.scale,
                    }}
                  />
                  {refused === null ? null : (
                    <p
                      id={refusalId}
                      role="alert"
                      className="shadow-pdf-overlay absolute w-max max-w-72 rounded-sm bg-kumo-base px-2 py-1 text-xs text-kumo-danger"
                      style={{ left: placed.left, top: placed.top + refused.below * frame.scale + 4 }}
                    >
                      {t('error.glyph-missing.message', { chars: refused.chars })}
                    </p>
                  )}
                </>
              );
            })()}

        {/* Ink's live stroke, then the shapes' and the link's live rectangle. */}
        {tool === 'highlight' ? null : liveStroke}
        {preview !== null
          ? (() => {
              const frame = frames.of(preview.pageIndex);
              if (frame === null) return null;
              const placed = frame.toScreenBox(preview.rect);
              if (placed.width <= 4 && placed.height <= 4) return null;
              // A shape is drawn as the mark its release makes, stroke and all.
              if (tool === 'shapes') {
                const visual = markVisual(
                  {
                    id: 'preview',
                    kind: 'shapes',
                    pageIndex: preview.pageIndex,
                    quads: [],
                    rect: preview.rect,
                    shape,
                    color,
                    opacity,
                    thickness,
                    contents: '',
                    author,
                    createdAt: '',
                  },
                  frame,
                  false,
                );
                return (
                  <div className="contents" data-shape-preview="">
                    {visual}
                  </div>
                );
              }
              return (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute border border-kumo-focus"
                  style={{ ...placed, background: color, opacity: Math.min(cssOpacity(opacity), 0.35) }}
                />
              );
            })()
          : null}
      </div>
    </>
  );
}

/**
 * One mark's visuals in `frame`, under the single `data-ann` node consumers look it up
 * by. One function rather than JSX copies, because the layer's two roots and the page
 * thumbnails all draw from it and they have to agree on the geometry down to the pixel.
 * `identity` is off for a copy (a thumbnail): `data-ann` must name one node per mark.
 */
export function markVisual(mark: AnnotationMark, frame: MarkPageFrame, identity = true): React.ReactNode {
  const turn = markTurn(mark);
  // The centre every visual of this mark turns about: the projected `annotationBounds`
  // centre, which is the point the writer bakes its rotation around as well.
  const centre =
    turn === null
      ? null
      : frame.toScreen({
          x: (turn.bounds[0] + turn.bounds[2]) / 2,
          y: (turn.bounds[1] + turn.bounds[3]) / 2,
        });
  const kind = mark.kind;
  if (kind === 'freetext' || kind === 'shapes') {
    return (
      // The box is placed whole and only its painting is cut off at the page's edge: a box
      // shortened to the page has another centre, and a turned one would be drawn elsewhere.
      <div
        key={mark.id}
        className="pointer-events-none absolute inset-0 z-10"
        style={{ clipPath: pageClip(frame) }}
        data-ann={identity ? mark.id : undefined}
      >
        {kind === 'freetext' ? textVisual(mark, frame) : shapeVisual(mark, frame, turn, centre)}
      </div>
    );
  }
  return (
    <div key={mark.id} className="contents" data-ann={identity ? mark.id : undefined}>
      {kind === 'ink' || (kind === 'highlight' && (mark.strokes?.length ?? 0) > 0)
        ? (mark.strokes ?? []).map((strokePoints) => (
            <svg
              key={`${mark.id}:${strokePoints.join(',')}`}
              aria-hidden="true"
              className="pointer-events-none absolute overflow-visible z-10"
              style={{
                left: 0,
                top: 0,
                width: 1,
                height: 1,
                mixBlendMode: kind === 'highlight' ? 'multiply' : undefined,
              }}
            >
              <polyline
                points={strokePath(strokePoints, frame, turn)}
                fill="none"
                stroke={mark.color}
                strokeOpacity={cssOpacity(mark.opacity)}
                // Points are in page points → screen pixels; the stroke has to
                // scale with them, or a 2 pt line stays 2 px at 250 % zoom.
                strokeWidth={Math.max(1, (mark.thickness ?? 2) * frame.scale)}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          ))
        : markBoxes(mark).map((box) => (
            <span
              key={`${mark.id}:${box.join(',')}`}
              aria-hidden="true"
              className="pointer-events-none absolute z-10"
              style={markStyle(kind, mark, box, frame, turn, centre)}
            />
          ))}
    </div>
  );
}

/** The armed tool's own dictionary key; the link tool is the one kind that is not an annotation kind. */
function toolLabelKey(tool: AnnotationTool): MessageKey {
  if (tool === 'link') return 'link.tool';
  return annotationKindKey(tool);
}

/**
 * A mark's own rotation, as the writer stores and applies it: the turn is **clockwise
 * in a y-down space about the centre of the mark's own bounds**, and the stored
 * geometry stays unrotated (`pdf-core/ops/annotation-transform.ts`).
 *
 * The turn is carried as the core's own request against the core's own bounds, so the
 * overlay turns its points through `transformPoint` — the *same* function the writer
 * paints with and the hit tests measure with. One implementation of the turn, not
 * three that agree until one of them is edited.
 *
 * `null` for the marks that carry no turn — every mark the tools create, and every
 * mark stored before rotate existed — which keeps the common path a single comparison
 * and allocates nothing. A mark with a turn but no geometry is also `null`:
 * `annotationBounds` refuses to guess a centre for it.
 */
interface Turn {
  readonly bounds: MarkBox;
  readonly transform: MarkTransform;
}

function markTurn(mark: AnnotationMark): Turn | null {
  const rotation = mark.rotation ?? 0;
  if (rotation === 0) return null;
  if (mark.rect === undefined && mark.quads.length === 0 && (mark.strokes?.length ?? 0) === 0) return null;
  return { bounds: annotationBounds(mark), transform: { dx: 0, dy: 0, rotation } };
}

/**
 * A mark's turn, as a CSS transform **about the mark's own centre**: the visual turns
 * where it is, instead of being re-drawn into the turned bounding box.
 *
 * That difference is the whole point for the directional marks. An underline is a bar
 * *under* its line, a strikeout crosses the middle of it and a squiggle runs along the
 * baseline, so painting them into the axis-aligned box of a turned mark would leave them lying flat
 * under turned text; a note's box and a diagonal `/Line` have to turn with the
 * geometry too. For a quarter turn the turned rectangle and the axis-aligned one cover
 * the same pixels, so nothing here is an approximation of the file's own appearance —
 * it is the same rotation the writer bakes, about the same centre.
 *
 * `offsetTop` is the visual's own top edge against the box it was placed in — the
 * highlight and the note *are* their box, a bar sits below or inside it — because the
 * origin is measured from the element's own border box.
 */
function turnVisual(
  placed: { readonly left: number; readonly top: number },
  offsetTop: number,
  centre: { readonly x: number; readonly y: number } | null,
  turn: Turn | null,
): React.CSSProperties {
  if (turn === null || centre === null) return {};
  return {
    transform: `rotate(${turn.transform.rotation}deg)`,
    transformOrigin: `${centre.x - placed.left}px ${centre.y - (placed.top + offsetTop)}px`,
  };
}

/** The page's own rectangle as a clip, in the coordinates the marks are placed in. */
function pageClip({ left, top, width, height }: MarkPageFrame): string {
  const [right, bottom] = [left + width, top + height];
  return `polygon(${left}px ${top}px, ${right}px ${top}px, ${right}px ${bottom}px, ${left}px ${bottom}px)`;
}

/** A line between two points in container pixels, with the round ends the file's line has. */
function lineVisual(
  from: MarkPoint,
  to: MarkPoint,
  paint: { readonly color: string; readonly opacity: number; readonly stroke: number },
): React.ReactNode {
  return (
    <svg
      aria-hidden="true"
      className="pointer-events-none absolute overflow-visible z-10"
      style={{ left: 0, top: 0, width: 1, height: 1 }}
    >
      <line
        x1={from.x}
        y1={from.y}
        x2={to.x}
        y2={to.y}
        stroke={paint.color}
        strokeOpacity={paint.opacity}
        strokeWidth={paint.stroke}
        strokeLinecap="round"
      />
    </svg>
  );
}

/**
 * A shape in the page's own pixels: a rectangle, an ellipse or a line, its stroke centred on the
 * outline as the file paints it.
 */
function shapeVisual(
  mark: AnnotationMark,
  frame: MarkPageFrame,
  turn: Turn | null,
  centre: { readonly x: number; readonly y: number } | null,
): React.ReactNode {
  const stored = mark.rect ?? mark.quads[0];
  if (stored === undefined) return null;
  const stroke = Math.max(1, (mark.thickness ?? 2) * frame.scale);
  const opacity = cssOpacity(mark.opacity);
  const from = { x: stored[0], y: stored[1] };
  const to = { x: stored[2], y: stored[3] };

  if (mark.shape === 'line') {
    // `/Line` is written from the stored rect's first corner to its last
    // (`annotation-shapes.ts` `lineEndpoints`), so the overlay draws that same
    // diagonal — a box around it would show a line the file does not contain. Both
    // corners are turned before the projection, so a rotated line keeps its own ends
    // rather than the corners of the turned bounding box.
    return lineVisual(
      frame.toScreen(turn === null ? from : transformPoint(from, turn.bounds, turn.transform)),
      frame.toScreen(turn === null ? to : transformPoint(to, turn.bounds, turn.transform)),
      { color: mark.color, opacity, stroke },
    );
  }
  const first = frame.toScreen(from);
  const second = frame.toScreen(to);
  const width = Math.abs(second.x - first.x);
  const height = Math.abs(second.y - first.y);
  const placed = {
    left: Math.min(first.x, second.x) - stroke / 2,
    top: Math.min(first.y, second.y) - stroke / 2,
    width: width + stroke,
    height: height + stroke,
  };
  const paint = { fill: 'none', stroke: mark.color, strokeOpacity: opacity, strokeWidth: stroke };
  return (
    <svg
      aria-hidden="true"
      className="pointer-events-none absolute z-10"
      // A box or a circle is its own centre's shape, so it turns about the mark's.
      style={{ ...placed, ...turnVisual(placed, 0, centre, turn) }}
    >
      {mark.shape === 'circle' ? (
        <ellipse cx={placed.width / 2} cy={placed.height / 2} rx={width / 2} ry={height / 2} {...paint} />
      ) : (
        <rect x={stroke / 2} y={stroke / 2} width={width} height={height} {...paint} />
      )}
    </svg>
  );
}

/**
 * Page points → container pixels for one box of a text mark, in the mark's own colour.
 *
 * The box is projected **unrotated** and the element then turns about the mark's centre
 * (`turnVisual`), which is what keeps an underline under its line and a strikeout
 * through it after a rotation; the highlight multiplies (see the header), so the glyphs
 * stay readable under it at any opacity, which a solid fill never did.
 */
function markStyle(
  kind: MarkupKind,
  mark: AnnotationMark,
  box: MarkBox,
  frame: MarkPageFrame,
  turn: Turn | null,
  centre: { readonly x: number; readonly y: number } | null,
): React.CSSProperties {
  const { left, top, width, height } = frame.toScreenBox(box);
  const base = { left, top, width, height } as const;
  const opacity = cssOpacity(mark.opacity);
  const bar = Math.max(1, (mark.thickness ?? 1.5) * frame.scale);
  switch (kind) {
    case 'highlight':
      // The file's own blend mode for `/Highlight`. `multiply` over the page's dark
      // glyphs leaves them dark, over white leaves the tint, and two overlapping
      // highlights multiply the way two `/Highlight` annotations do.
      return {
        ...base,
        background: mark.color,
        opacity,
        mixBlendMode: 'multiply',
        ...turnVisual(base, 0, centre, turn),
      };
    case 'underline':
      return {
        ...base,
        height: bar,
        marginTop: height,
        background: mark.color,
        opacity: Math.max(opacity, 0.6),
        ...turnVisual(base, height, centre, turn),
      };
    case 'strikeout':
      return {
        ...base,
        height: bar,
        marginTop: height / 2,
        background: mark.color,
        opacity: Math.max(opacity, 0.6),
        ...turnVisual(base, height / 2, centre, turn),
      };
    case 'squiggly':
      return {
        ...base,
        height: bar * 1.5,
        marginTop: height,
        background: `repeating-linear-gradient(90deg, ${mark.color} 0 3px, transparent 3px 6px)`,
        opacity: Math.max(opacity, 0.8),
        ...turnVisual(base, height, centre, turn),
      };
    case 'note':
      // A note is a place on the page with a comment attached, so it is drawn as a
      // filled mark even at a low opacity: an invisible note is an unfindable one.
      return {
        ...base,
        background: mark.color,
        border: `1px solid ${mark.color}`,
        opacity: Math.max(opacity, 0.35),
        ...turnVisual(base, 0, centre, turn),
      };
  }
}

/**
 * A text box's unrotated placement: its own width and height in pixels, centred where
 * the page's projection puts the box. The page's `/Rotate` (and the mark's own turn)
 * then rotate the element about that centre, the way pdf.js draws the file's
 * appearance on a rotated page.
 */
function textBoxPlacement(
  frame: MarkPageFrame,
  box: MarkBox,
  extraTurn = 0,
): { left: number; top: number; width: number; height: number; transform?: string } {
  const width = Math.abs(box[2] - box[0]) * frame.scale;
  const height = Math.abs(box[3] - box[1]) * frame.scale;
  const centre = frame.toScreen({ x: (box[0] + box[2]) / 2, y: (box[1] + box[3]) / 2 });
  const turn = (frame.geometry.rotation + extraTurn) % 360;
  return {
    left: centre.x - width / 2,
    top: centre.y - height / 2,
    width,
    height,
    ...(turn === 0 ? {} : { transform: `rotate(${turn}deg)` }),
  };
}

/** Typed text as the page will show it: the writer's face, size, pitch and padding. */
function textVisual(mark: AnnotationMark, frame: MarkPageFrame): React.ReactNode {
  const box = mark.rect ?? mark.quads[0];
  if (box === undefined) return null;
  const size = freeTextSize(mark);
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute z-10 overflow-hidden whitespace-pre-wrap break-words"
      style={{
        ...textBoxPlacement(frame, box, mark.rotation ?? 0),
        color: mark.color,
        opacity: cssOpacity(mark.opacity),
        fontFamily: TEXT_FACE,
        fontSize: size * frame.scale,
        lineHeight: FREETEXT_LINE_HEIGHT,
        padding: FREETEXT_PADDING * frame.scale,
      }}
    >
      {mark.contents}
    </div>
  );
}

/** A flat stroke's points, in container pixels, with the mark's own rotation applied. */
function strokePath(points: readonly number[], frame: MarkPageFrame, turn: Turn | null): string {
  const path: string[] = [];
  for (let index = 0; index + 1 < points.length; index += 2) {
    const point = { x: points[index] as number, y: points[index + 1] as number };
    const placed = frame.toScreen(turn === null ? point : transformPoint(point, turn.bounds, turn.transform));
    path.push(`${placed.x},${placed.y}`);
  }
  return path.join(' ');
}
