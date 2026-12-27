/**
 * What typing in a paragraph does to the file.
 *
 * The paragraph is reflowed inside its own box, the layout becomes the writer's serializable request
 * (`planTextEdit`), and the writer erases the old glyphs for real and draws the new ones with a
 * freshly embedded font. The paragraph and its page model come from the click (`TextLayer`) and hold
 * for the bytes they were read from; in later bytes the paragraph is found again by its words
 * (`findParagraph`), never by its number.
 */

import { note, type OperationContext, type OperationOutcome } from 'pdf-core';
import { applyTextEdit } from 'pdf-core/ops/text-edit';
import { loadTextFonts, readPageText, TEXT_FONT_FILES } from 'pdf-core/text-source';
import { ToolError } from 'pdf-shared';
import type {
  FontCandidate,
  FontCatalog,
  FontMetrics,
  TextAlign,
  TextBlock,
  TextEditRequest,
  TextPage,
} from 'pdf-text-engine';
import { buildTextPage, matchFont, measureEditability, planTextEdit } from 'pdf-text-engine';

/** The paragraph the user pointed at, with the page model and the fonts an edit of it is planned on. */
export interface TextEditTarget {
  readonly pageIndex: number;
  readonly block: TextBlock;
  readonly model: TextPage;
  readonly fonts: {
    readonly catalog: FontCatalog;
    readonly metrics: Readonly<Record<string, FontMetrics>>;
  };
}

/** `auto` is the face closest to the paragraph's own; the others are the faces the app embeds. */
export type TextFontChoice = 'auto' | 'noto-sans' | 'noto-sans-semibold';

/** The paragraph as the user wants it. Sizes are in points. */
export interface TextDraft {
  readonly text: string;
  readonly align: TextAlign;
  readonly fontSize: number;
  readonly leading: number;
  readonly font: TextFontChoice;
  readonly color: string;
  readonly hyphenate: boolean;
}

export interface TextDraftLayout {
  readonly face: FontCandidate;
  readonly metrics: FontMetrics;
  readonly request: TextEditRequest & { readonly overflow?: true };
}

/** The lines `draft` takes and the face they are drawn with. Without text there is only the erase. */
export function layoutDraft(target: TextEditTarget, draft: TextDraft): TextDraftLayout {
  const { block, model, fonts } = target;
  const face =
    fonts.catalog.candidates.find((candidate) => candidate.id === draft.font) ??
    matchFont(block.style, draft.text, fonts.catalog).font;
  const metrics = fonts.metrics[face.id];
  if (metrics === undefined) {
    throw new ToolError('font-missing', {
      engine: 'pdf-text-engine',
      engineMessage: `no metric table for face ${face.id}`,
    });
  }
  const page = {
    ...model,
    blocks: model.blocks.map((item) =>
      item.id === block.id ? { ...item, style: { ...item.style, color: draft.color } } : item,
    ),
  };
  const request = planTextEdit(
    {
      page,
      blockId: block.id,
      replacement: draft.text.trim(),
      options: {
        align: draft.align,
        fontSize: draft.fontSize,
        leading: draft.leading,
        hyphenate: draft.hyphenate,
      },
      font: face,
    },
    metrics,
  );
  return { face, metrics, request };
}

/** The paragraphs of a page of `bytes`, and the fonts an edit of one is planned on. */
export async function readParagraphs(
  bytes: Uint8Array,
  pageIndex: number,
  context: OperationContext,
): Promise<Pick<TextEditTarget, 'model' | 'fonts'>> {
  const [source, fonts] = await Promise.all([readPageText(bytes, pageIndex, context), loadTextFonts()]);
  return { model: buildTextPage(source), fonts };
}

/**
 * The paragraph of `target` in `bytes`, another version of its document: the same words on the same
 * page, nearest to where they stood. `null`: that page has no such paragraph that can be edited.
 */
export async function findParagraph(
  bytes: Uint8Array,
  { pageIndex, block }: TextEditTarget,
  context: OperationContext,
): Promise<TextEditTarget | null> {
  const { model, fonts } = await readParagraphs(bytes, pageIndex, context);
  const { blocks } = measureEditability(model);
  const away = ({ rect }: TextBlock) => Math.hypot(rect[0] - block.rect[0], rect[1] - block.rect[1]);
  const [found] = model.blocks
    .filter((item, index) => item.text === block.text && blocks[index]?.verdict !== 'not-editable')
    .sort((one, other) => away(one) - away(other));
  return found === undefined ? null : { pageIndex, block: found, model, fonts };
}

/** Whether `draft` runs over what stands below the paragraph. */
export const runsOver = (target: TextEditTarget, draft: TextDraft): boolean =>
  layoutDraft(target, draft).request.overflow === true;

/** Write `draft` in place of the paragraph; `lines` is how many lines it takes, `0` for a deletion. */
export async function writeTextEdit(
  bytes: Uint8Array,
  target: TextEditTarget,
  draft: TextDraft,
  context: OperationContext,
): Promise<OperationOutcome & { readonly lines: number }> {
  context.onProgress?.({ phase: 'reflow', labelKey: 'op.progress.textEdit.layout' });
  const { request } = layoutDraft(target, draft);
  const lines = request.insert[0]?.lines ?? [];
  // A line below the page is drawn where nobody can see it.
  if (lines.some((line) => line.y >= target.model.height)) {
    throw new ToolError('text-overflow', {
      engine: 'pdf-text-engine',
      pageIndex: target.pageIndex,
      engineMessage: `${lines.length} lines run below the page`,
    });
  }
  const outcome = await applyTextEdit(bytes, { ...request, fonts: TEXT_FONT_FILES }, context);
  const report =
    request.overflow === true
      ? { ...outcome.report, notes: [...outcome.report.notes, note('warning', 'op.note.textEdit.overflow')] }
      : outcome.report;
  return { bytes: outcome.bytes, report, lines: lines.length };
}

/** Where in the paragraph's text the caret goes for a click at `x`, `y` of the page (points, as the model). */
export function caretAt(block: TextBlock, x: number, y: number): number {
  let start = 0;
  let best = { distance: Number.POSITIVE_INFINITY, offset: 0 };
  for (const line of block.lines) {
    const distance = Math.max(line.rect[1] - y, y - line.rect[3], 0);
    if (distance < best.distance) {
      let offset = 0;
      let at = 0;
      // A line's text is its words with one space between them.
      for (const word of line.words) {
        for (const glyph of word.glyphs) {
          if (x > (glyph.rect[0] + glyph.rect[2]) / 2) offset = at + glyph.ch.length;
          else if (x > glyph.rect[0]) offset = at;
          at += glyph.ch.length;
        }
        at += 1;
      }
      best = { distance, offset: start + offset };
    }
    start += line.text.length + 1;
  }
  return best.offset;
}
