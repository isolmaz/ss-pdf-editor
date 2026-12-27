/**
 * The paragraph being typed in, over its own place on the page: the size, line spacing, colour,
 * alignment and face it will be written with, at the page's zoom and turned as the page is.
 *
 * It is a text field, so typing, composition, the clipboard and the field's own undo are the
 * browser's, and what is pasted is plain text. Its width is the width the writer lays the lines out in
 * (`layoutDraft`), so a line breaks on screen where it will break in the file.
 */

import type { Translator } from 'pdf-shared';
import type { TextEditInsert } from 'pdf-text-engine';
import { type KeyboardEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ViewerApi } from '../viewer/PdfViewerPane';
import { displayedBox, surfaceOf } from './TextLayer';
import { layoutDraft, type TextDraft, type TextEditTarget } from './text-edit';

export interface ParagraphEditorProps {
  readonly t: Translator;
  readonly viewer: ViewerApi;
  /** The shell's layout revision, as `TextLayer` takes it. */
  readonly layout: number;
  readonly target: TextEditTarget;
  readonly draft: TextDraft;
  /** Where in the text the caret starts. */
  readonly caret: number;
  /** The text is being written to the file. */
  readonly busy: boolean;
  readonly onText: (text: string) => void;
  readonly onApply: () => void;
}

/** Room for the last glyph of a line that fills the width exactly, in points. */
const SLACK_PT = 0.5;

type Box = readonly [number, number, number, number];

/** The box the text is typed in, in the model's page space; its height is that of the original. */
function typingBox(target: TextEditTarget, draft: TextDraft): { readonly box: Box; readonly bold: boolean } {
  const { rect } = target.block;
  // An emptied paragraph keeps the place of its first line.
  const text = draft.text.trim() === '' ? 'x' : draft.text;
  const { face, metrics, request } = layoutDraft(target, { ...draft, text });
  const { lines } = request.insert[0] as TextEditInsert;
  const left = Math.min(rect[0], ...lines.map((line) => line.x));
  const right = Math.max(rect[2], ...lines.map((line) => line.x + line.width));
  // The writer sets the first ascent at the top of the box; a text field puts half the leading above it.
  const content = ((metrics.ascender - metrics.descender) * draft.fontSize) / metrics.unitsPerEm;
  const top = rect[1] - (draft.leading - content) / 2;
  return {
    box: [
      draft.align === 'left' || draft.align === 'justify' ? left : left - SLACK_PT,
      top,
      draft.align === 'right' ? right : right + SLACK_PT,
      Math.max(rect[3], top + draft.leading),
    ],
    bold: face.bold,
  };
}

/** The commonest colour of `area` (shares of the page as displayed) on the page's canvas. */
function paperBehind(editor: HTMLElement, pageIndex: number, area: Box): string | null {
  const canvas = editor
    .closest('[data-page-scroller]')
    ?.querySelector<HTMLCanvasElement>(`.page[data-page-number="${pageIndex + 1}"] canvas`);
  const sample = document.createElement('canvas');
  sample.width = 48;
  sample.height = 48;
  const pen = sample.getContext('2d');
  if (!canvas || canvas.width === 0 || pen === null) return null;
  pen.imageSmoothingEnabled = false;
  const [x0, y0, x1, y1] = area;
  const width = Math.max(1, (x1 - x0) * canvas.width);
  const height = Math.max(1, (y1 - y0) * canvas.height);
  pen.drawImage(canvas, x0 * canvas.width, y0 * canvas.height, width, height, 0, 0, 48, 48);
  const pixels = new Uint32Array(pen.getImageData(0, 0, 48, 48).data.buffer);
  const counts = new Map<number, number>();
  let paper = 0;
  for (const pixel of pixels) {
    const count = (counts.get(pixel) ?? 0) + 1;
    counts.set(pixel, count);
    if (count >= (counts.get(paper) ?? 0)) paper = pixel;
  }
  // Nothing is painted there yet.
  if (paper >>> 24 === 0) return null;
  return `rgb(${paper & 255} ${(paper >>> 8) & 255} ${(paper >>> 16) & 255})`;
}

export function ParagraphEditor({
  t,
  viewer,
  layout,
  target,
  draft,
  caret,
  busy,
  onText,
  onApply,
}: ParagraphEditorProps) {
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const [paper, setPaper] = useState<string | null>(null);
  const { box, bold } = useMemo(() => typingBox(target, draft), [target, draft]);
  const { page, view, container } = surfaceOf(viewer, target.pageIndex, layout);
  const { model, block } = target;
  const placed = page !== null && view !== null;

  // biome-ignore lint/correctness/useExhaustiveDependencies: the caret is set once, where the paragraph was clicked
  useEffect(() => {
    const field = fieldRef.current;
    if (field === null || page === null || view === null) return;
    field.focus({ preventScroll: true });
    field.setSelectionRange(caret, caret);
    // A paragraph that is brought back can be anywhere in the document; one that is clicked is in view.
    const shownIn = field.closest('[data-page-scroller]')?.getBoundingClientRect();
    const { top: from, bottom: to } = field.getBoundingClientRect();
    if (shownIn !== undefined && (to <= shownIn.top || from >= shownIn.bottom))
      field.scrollIntoView({ block: 'center' });
    const shown = displayedBox(
      block.rect,
      { ...view, width: model.width, height: model.height },
      view.rotation,
    );
    const quarter = view.rotation === 90 || view.rotation === 270;
    const [width, height] = quarter ? [model.height, model.width] : [model.width, model.height];
    const area: Box = [shown[0] / width, shown[1] / height, shown[2] / width, shown[3] / height];
    setPaper(paperBehind(field, target.pageIndex, area));
  }, [placed]);

  const scale =
    page === null || view === null
      ? 1
      : page.width / (view.rotation === 90 || view.rotation === 270 ? model.height : model.width);
  // The field is as tall as its text.
  // biome-ignore lint/correctness/useExhaustiveDependencies: everything that can move a line
  useLayoutEffect(() => {
    const field = fieldRef.current;
    if (field === null) return;
    field.style.height = '0';
    field.style.height = `${field.scrollHeight}px`;
  }, [draft, box, scale]);

  if (page === null || view === null) return null;
  const [left, top] = displayedBox(
    [box[0], box[1], box[0], box[1]],
    { ...view, width: model.width, height: model.height },
    view.rotation,
  );

  const onKeyDown = (event: KeyboardEvent) => {
    // Enter and Escape of a composition belong to the input method.
    if (event.nativeEvent.isComposing) event.stopPropagation();
    else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      onApply();
    }
  };

  return (
    <div className="pointer-events-none absolute inset-0 z-30 scheme-light">
      <textarea
        ref={fieldRef}
        data-paragraph-editor={block.id}
        aria-label={t('text.title')}
        value={draft.text}
        readOnly={busy}
        aria-busy={busy}
        // A browser's checker may send what is typed to its maker.
        spellCheck={false}
        autoComplete="off"
        onChange={(event) => onText(event.target.value)}
        onKeyDown={onKeyDown}
        className="pointer-events-auto absolute m-0 block origin-top-left resize-none overflow-hidden rounded-xs border-0 bg-pdf-paper p-0 whitespace-pre-wrap outline-2 outline-offset-4 outline-pdf-accent [--pdf-focus-offset:4px]"
        style={{
          left: `${page.x - container.x + left * scale}px`,
          top: `${page.y - container.y + top * scale}px`,
          width: `${(box[2] - box[0]) * scale}px`,
          minHeight: `${(box[3] - box[1]) * scale}px`,
          transform: `rotate(${view.rotation}deg)`,
          fontFamily: '"Pdf Noto Sans", sans-serif',
          fontWeight: bold ? 600 : 400,
          fontSize: `${draft.fontSize * scale}px`,
          lineHeight: `${draft.leading * scale}px`,
          // The writer sets each glyph by its advance alone.
          fontKerning: 'none',
          fontVariantLigatures: 'none',
          textRendering: 'geometricPrecision',
          textAlign: draft.align,
          color: draft.color,
          caretColor: draft.color,
          ...(paper === null ? {} : { backgroundColor: paper }),
        }}
      />
    </div>
  );
}
