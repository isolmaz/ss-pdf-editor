/**
 * The text tool's canvas layer: an outline around every paragraph of the page.
 *
 * The block model comes from **MuPDF's structured text** (`pdf-core/text-source`),
 * which is the engine that already answers block → line → character with quads and
 * already knows the page's `/Rotate`; segmenting pdf.js's flat text items into
 * blocks would mean inventing gap thresholds the engine already answers. The model is then built by the pure
 * `pdf-text-engine` package, so what this layer paints and what the writer erases
 * come from one source of truth.
 *
 * Two honesty rules are implemented here rather than left to the writer:
 * a block that cannot be re-rendered is **marked with a red frame** (never skipped
 * silently), and a block that will need a substituted face says so — the product
 * copy is explicit that a subset font does not carry the glyphs for new characters.
 *
 * The layer is an overlay, not a second viewer: it shows block boxes over the pages
 * the viewer has already painted, and a click, or Enter on a paragraph reached with Tab, hands
 * the paragraph and the place of the caret to the app. It never touches the document.
 */

import type { OperationContext } from 'pdf-core';
import type { MessageKey, Translator } from 'pdf-shared';
import { toToolError } from 'pdf-shared';
import type { BlockEditability } from 'pdf-text-engine';
import { measureEditability } from 'pdf-text-engine';
import { type MouseEvent, useEffect, useRef, useState } from 'react';
import type { ViewerApi } from '../viewer/PdfViewerPane';
import { caretAt, readParagraphs, type TextEditTarget } from './text-edit';

export interface TextBlockSelection extends TextEditTarget {
  readonly editable: boolean;
  readonly substitutionRequired: boolean;
  /** What an edit can do to the paragraph, or why there can be none. */
  readonly reasonKey: MessageKey;
  /** Where in the text the click fell; the end for the keyboard. */
  readonly caret: number;
}

export interface TextLayerProps {
  readonly t: Translator;
  readonly viewer: ViewerApi;
  /**
   * The shell's layout revision: it moves each time the pages are laid out again. The blocks are placed while the layer renders,
   * and the viewer answers where a page is through one long-lived object, so nothing else in
   * the props says it has to be placed again.
   */
  readonly layout: number;
  /** The bytes of the working version: the model must describe what the user sees. */
  readonly bytes: Uint8Array;
  readonly pageIndex: number;
  /** The paragraph being typed in: its editor lies in its place. */
  readonly editing: string | null;
  /** A paragraph was pointed at, also one that cannot be edited. */
  readonly onSelect: (selection: TextBlockSelection) => void;
}

interface PaintedBlock {
  readonly id: string;
  /** The block's box in the model's page space; placed on screen at every render. */
  readonly rect: readonly [number, number, number, number];
  readonly selection: Omit<TextBlockSelection, 'caret'>;
}

/**
 * A model rect → the same rect on the page as displayed (`u` right, `v` down from the
 * turned page's top-left corner, points): the forward turn of the one `toUserX` /
 * `toUserY` in `pdf-core/text-source.ts` undo, against the same unrotated page box.
 *
 * The model's `x` is user-space (`box.x` included) and its `y` is the distance below the
 * box's top edge (`box.y` is already taken out of it), so only `x` has the box origin
 * to subtract; `y` is used as it comes.
 */
export function displayedBox(
  rect: readonly [number, number, number, number],
  box: { readonly x: number; readonly y: number; readonly width: number; readonly height: number },
  rotation: number,
): readonly [number, number, number, number] {
  const corner = (x: number, y: number): readonly [number, number] => {
    switch (rotation) {
      case 90:
        return [box.height - y, x - box.x];
      case 180:
        return [box.x + box.width - x, box.height - y];
      case 270:
        return [y, box.x + box.width - x];
      default:
        return [x - box.x, y];
    }
  };
  const [u0, v0] = corner(rect[0], rect[1]);
  const [u1, v1] = corner(rect[2], rect[3]);
  return [Math.min(u0, u1), Math.min(v0, v1), Math.max(u0, u1), Math.max(v0, v1)];
}

/** Where the viewer has laid one page out, as it was at one layout. */
export interface PageSurface {
  readonly layout: number;
  readonly page: ReturnType<ViewerApi['pageRect']>;
  readonly view: ReturnType<ViewerApi['pageGeometry']>;
  readonly container: ReturnType<ViewerApi['containerRect']>;
}

/**
 * Read where the viewer has put page `pageIndex` at `layout`. The revision is an argument, and part
 * of what comes back, because the React Compiler memoizes a call on its arguments: `viewer` is the
 * same object across layouts, so without it the first reading would be kept for good.
 */
export function surfaceOf(viewer: ViewerApi, pageIndex: number, layout: number): PageSurface {
  return {
    layout,
    page: viewer.pageRect(pageIndex),
    view: viewer.pageGeometry(pageIndex),
    container: viewer.containerRect(),
  };
}

export function TextLayer({ t, viewer, layout, bytes, pageIndex, editing, onSelect }: TextLayerProps) {
  const layerRef = useRef<HTMLDivElement>(null);
  const [painted, setPainted] = useState<readonly PaintedBlock[]>([]);
  /** Where the paragraph stands that has the focus or is typed in, until the user goes somewhere else. */
  const focusedRef = useRef<{ readonly page: number; readonly rect: PaintedBlock['rect'] } | null>(null);
  /** The model's page size, the space `PaintedBlock.rect` is measured in. */
  const [modelSize, setModelSize] = useState<{ readonly width: number; readonly height: number } | null>(
    null,
  );
  const [loading, setLoading] = useState(true);
  const [failure, setFailure] = useState<{ readonly code: string; readonly detail: string } | null>(null);

  /**
   * Reading the page is async and the viewer keeps painting underneath it, so the
   * effect re-runs on page change and on a viewer resize. A stale run is aborted — the
   * reader stops at its next checkpoint instead of finishing a page nobody will see — and
   * what it still delivers is dropped rather than painted against a viewport that moved.
   */
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const context: OperationContext = { signal };
    // What the layer holds belongs to the page it read: the next read starts from nothing, so no box
    // of the previous page is placed on this one and its failure is not shown for it.
    setPainted([]);
    setModelSize(null);
    setFailure(null);
    setLoading(true);
    void (async () => {
      try {
        const { model, fonts } = await readParagraphs(bytes, pageIndex, context);
        if (signal.aborted) return;
        const report = measureEditability(model);
        // One verdict per block, in the block order (`measureEditability` maps the blocks).
        const rows = model.blocks.map((block, index): PaintedBlock => {
          const info = report.blocks[index] as BlockEditability;
          return {
            id: block.id,
            rect: block.rect,
            selection: {
              pageIndex,
              block,
              model,
              fonts,
              editable: info.verdict !== 'not-editable',
              substitutionRequired: info.substitutionRequired,
              reasonKey: `textedit.reason.${info.reason}`,
            },
          };
        });
        setPainted(rows);
        setModelSize({ width: model.width, height: model.height });
        setLoading(false);
      } catch (error) {
        if (signal.aborted) return;
        setLoading(false);
        // The reader failing is a real failure: say so on the page rather than
        // leaving an empty overlay that looks like "there is no text here". The
        // engine's own message goes to the diagnostic attribute, never to the UI
        // (raw engine text is diagnostics, the dictionary is the text).
        const toolError = toToolError(error);
        setFailure({ code: toolError.code, detail: toolError.message });
      }
    })();
    return () => controller.abort();
  }, [bytes, pageIndex]);

  // An outline goes away with the focus on it when its editor opens, when the page is read again and
  // while the viewer has no place for the page. Whatever render brings the outlines back, the paragraph
  // that stands where the focus was gets it, so Tab goes on from there.
  useEffect(() => {
    if (editing !== null) {
      const open = painted.find(({ id }) => id === editing);
      if (open !== undefined) focusedRef.current = { page: pageIndex, rect: open.rect };
      return;
    }
    const was = focusedRef.current;
    const layer = layerRef.current;
    if (was === null || layer === null) return;
    const elsewhere = document.activeElement !== document.body && !layer.contains(document.activeElement);
    if (elsewhere || was.page !== pageIndex) focusedRef.current = null;
    else if (document.activeElement === document.body) {
      const away = ({ rect }: PaintedBlock) => Math.hypot(rect[0] - was.rect[0], rect[1] - was.rect[1]);
      const [nearest] = [...painted].sort((one, other) => away(one) - away(other));
      layer.querySelector<HTMLElement>(`[data-text-block="${nearest?.id}"]`)?.focus({ preventScroll: true });
    }
  });

  const select = (event: MouseEvent<HTMLElement>, { selection }: PaintedBlock) => {
    const { block } = selection;
    event.currentTarget.focus({ preventScroll: true });
    // A click made with the keyboard has no place.
    const point = event.detail === 0 ? null : viewer.pointToPage(event.clientX, event.clientY);
    onSelect({ ...selection, caret: point === null ? block.text.length : caretAt(block, point.x, point.y) });
  };

  /**
   * The blocks are placed **at render**, against the page as it is laid out now. Placed
   * once, when the page's text arrived, a zoom, a resize or a scroll
   * afterwards would leave every box where the page had been, so a click on a paragraph
   * would open whichever one had stood under that spot when the text arrived. The model is the *unrotated* page
   * (`text-source.ts`); the page on screen is turned by its `/Rotate`, so each box is
   * turned the same way (`displayedBox`) before it is scaled onto the page rect —
   * scaled straight across, the boxes of a turned page would sit where its text would be without
   * the turn.
   */
  const { page, view, container } = surfaceOf(viewer, pageIndex, layout);
  const place = (rect: PaintedBlock['rect']) => {
    if (page === null || view === null || modelSize === null) return null;
    const box = { x: view.x, y: view.y, width: modelSize.width, height: modelSize.height };
    const shown = displayedBox(rect, box, view.rotation);
    const quarter = view.rotation === 90 || view.rotation === 270;
    const scale = page.width / Math.max(1, quarter ? box.height : box.width);
    return {
      left: page.x - container.x + shown[0] * scale,
      top: page.y - container.y + shown[1] * scale,
      width: Math.max(1, (shown[2] - shown[0]) * scale),
      height: Math.max(1, (shown[3] - shown[1]) * scale),
    };
  };

  return (
    <div
      ref={layerRef}
      data-text-layer="true"
      className="pointer-events-none absolute inset-0 z-10 scheme-light"
      aria-busy={loading}
    >
      {painted.map((entry) => {
        const { block, editable, substitutionRequired, reasonKey } = entry.selection;
        const box = entry.id === editing ? null : place(entry.rect);
        if (box === null) return null;
        return (
          <button
            key={entry.id}
            type="button"
            data-text-block={entry.id}
            data-editability={editable ? (substitutionRequired ? 'substituted' : 'editable') : 'not-editable'}
            data-block-rect={JSON.stringify(block.rect)}
            data-block-text={block.text}
            aria-label={`${block.text.slice(0, 80)} — ${t(reasonKey)}`}
            title={t(reasonKey)}
            onMouseDown={(event) => event.preventDefault()}
            onFocus={() => {
              focusedRef.current = { page: pageIndex, rect: entry.rect };
            }}
            // Not sent for an outline that React takes away: only the user moves the focus on.
            onBlur={() => {
              focusedRef.current = null;
            }}
            onClick={(event) => select(event, entry)}
            className={`pointer-events-auto absolute rounded-xs outline-offset-3 ${
              editable
                ? 'cursor-text outline-1 outline-dashed outline-pdf-control-line hover:outline-pdf-accent'
                : 'cursor-help outline-1 outline-kumo-danger'
            }`}
            style={{
              left: `${box.left}px`,
              top: `${box.top}px`,
              width: `${box.width}px`,
              height: `${box.height}px`,
            }}
          />
        );
      })}
      {failure === null ? null : (
        <p
          data-text-layer-error={failure.code}
          data-text-layer-reason={failure.detail}
          title={failure.detail}
          className="pointer-events-auto absolute bottom-2 start-2 max-w-[60ch] rounded-sm border border-kumo-line bg-kumo-base px-2 py-1 text-xs text-kumo-default"
        >
          {t('textedit.readFailed')}
        </p>
      )}
    </div>
  );
}
