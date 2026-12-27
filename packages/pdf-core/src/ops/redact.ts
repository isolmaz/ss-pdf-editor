/**
 * Redaction.
 *
 * Redaction erases rather than rasterising the touched page (which would lose the text
 * layer, the metadata and the neighbouring content): MuPDF redaction annotations over the marked
 * rectangles, a sweep of the annotations and form fields under the marks (`redact-annots.ts`),
 * `applyRedactions` for the text and the image pixels, a cut through the drawing (`redact-art.ts`),
 * the marked pages' thumbnails and tag text and, when asked, the attached files
 * (`redact-leaks.ts`), then a full (`garbage`) write.
 *
 * Measured behaviour this file depends on:
 * redaction is **glyph-level** — the glyph run inside the box goes, the
 * surrounding text of the same line stays; `canBeSavedIncrementally()` turns
 * false, so the produced bytes must be a full rewrite and the router must never
 * re-save them incrementally (the /Prev chain would keep the erased revision).
 *
 * Coordinates are **MuPDF page space**: origin top-left, y growing downward, in
 * points. That is the same orientation as the viewer's, so a rectangle drawn on
 * the canvas maps by dividing by the render scale and subtracting the page
 * offset — no y-flip anywhere. It is also the space `page.search()` and
 * `toStructuredText()` report in, which is what makes the verification below a
 * direct comparison; the page's own `/Rotate` is part of it (measured: an
 * annotation rect stored in PDF user space is accepted silently and removes **nothing**).
 */

import type { Image, Matrix, PDFAnnotation, PDFDocument, PDFObject, PDFPage, Quad, Rect } from 'mupdf';
import { ToolError } from 'pdf-shared';
import {
  loadMupdf,
  type Mupdf,
  mapMupdfError,
  openPdf,
  readPageBox,
  readPageRotation,
  rectToPageSpace,
  savePdf,
  topLeftRectToUserSpace,
} from '../engines/mupdf';
import { MUPDF_REWRITE_OPTIONS, removeXmpPacket } from '../engines/mupdf-write';
import type { Matrix as ArtMatrix } from './accessibility';
import { PRODUCER_LINE } from './metadata';
import {
  type AnnotationTally,
  annotationUnder,
  finishSweep,
  formHasXfa,
  newTally,
  sweepPage,
} from './redact-annots';
import { cornersOf, digits, eraseArt, polygonUnder } from './redact-art';
import {
  COPY_PLACES,
  copiesOf,
  drawnObjects,
  dropErasedOriginals,
  EMBEDDED_METADATA_KEYS,
  pageContent,
  paintResourcesShowText,
  purgeAttachments,
  scrubRedactedPages,
} from './redact-leaks';
import { settleForms } from './redact-state';
import { dictionaryUnder, forEachDictionary, keysOf } from './sanitize-graph';
import { note, type OperationContext, type OperationOutcome, throwIfAborted } from './types';

/** The XFA writers bring an XML parser with them: they load only for a form that has XFA. */
const loadXfa = () => import('./xfa');

export interface RedactRect {
  readonly pageIndex: number;
  /** Explicit stored geometry version; legacy mixed-space marks must be redrawn. */
  readonly space: 'app-v1';
  /** PDF user X; Y measured down from the unrotated CropBox top. */
  readonly rect: readonly [number, number, number, number];
}

export interface RedactOptions {
  readonly marks: readonly RedactRect[];
  /** 0 = leave images alone, 1 = remove whole images, 2 = clear the pixels inside the box. */
  readonly imageMethod: 0 | 1 | 2;
  readonly textMethod: 0 | 1;
  readonly cleanMetadata: boolean;
  /**
   * Remove the attached files of the embedded-file name tree, every `/AF` list on any object and
   * every file-attachment annotation,
   * with the file objects behind them.
   */
  readonly cleanAttachments: boolean;
}

export interface RedactVerification {
  /** True when no text, annotation or form field remains inside any mark. */
  readonly marksCleared: boolean;
  /** Page indices where a probe still found content (verification failure). */
  readonly remaining: readonly number[];
  /**
   * Page indices whose tiling patterns or soft-mask groups show text. Those streams are not edited
   * by the engine, so the text is still in the file whatever the marks covered.
   */
  readonly paintText: readonly number[];
  /** Page indices where an image still shows its pixels under a mark. */
  readonly imagesLeft: readonly number[];
}

/**
 * The engine leaves line art alone (`REDACT_LINE_ART_NONE`): it can only keep or drop a whole path,
 * and a table's grid or the page's background is often one. `eraseArt` cuts the paths afterwards.
 */
const LINE_ART_METHOD_NONE = 0;

export async function redactDocument(
  bytes: Uint8Array,
  options: RedactOptions,
  context: OperationContext,
): Promise<OperationOutcome & { readonly verification: RedactVerification }> {
  throwIfAborted(context.signal);
  if (options.marks.length === 0) {
    throw new ToolError('selection-empty', {
      engine: 'mupdf',
      engineMessage: 'redaction needs at least one mark',
    });
  }

  const byPage = groupMarksByPage(options.marks);
  const mupdf = await loadMupdf();
  throwIfAborted(context.signal);

  const doc = openPdf(mupdf, bytes);
  // `applyRedactions` consumes each annotation inside the document, but the JS
  // wrapper still holds a wasm pointer; they are released after the save so a failed
  // save cannot leave the annotations dangling.
  const annotations: PDFAnnotation[] = [];
  const removed = newTally();
  const run: RedactionRun = { mupdf, doc, options, annotations, removed };
  /** Pages on which a picture under a mark could not be erased. */
  const picturePages: number[] = [];
  const words = new Set<string>();
  /** Images and forms a marked page drew and draws no more: what the marks erased is still in them. */
  const erased = new Set<number>();
  /** Per page: which of that page's marks covered nothing drawable. */
  const emptyMarks: number[] = [];
  let cleanedAttachments = 0;
  let scrubbed = { tagText: 0, privateData: 0 };
  let cleanedMetadata = false;
  let xfaDropped = false;
  let copies: ReturnType<typeof copiesOf>;
  let pageCount: number;
  let produced: Uint8Array;
  try {
    pageCount = doc.countPages();
    let done = 0;
    for (const [pageIndex, rects] of byPage) {
      await nextTask();
      throwIfAborted(context.signal);
      if (pageIndex < 0 || pageIndex >= pageCount) {
        throw new ToolError('range-invalid', {
          engine: 'mupdf',
          pageIndex,
          engineMessage: `page index ${pageIndex} outside 0..${pageCount - 1}`,
        });
      }
      const marked = doc.findPage(pageIndex);
      const before = drawnObjects(marked, pageContent(marked));
      const page = applyMarks(run, pageIndex, rects);
      if (!page.touched) emptyMarks.push(pageIndex);
      if (page.pictureLeft) picturePages.push(pageIndex);
      for (const word of page.words) words.add(word);
      for (const number of before ?? []) erased.add(number);
      done += rects.length;
      context.onProgress?.({
        phase: 'redact',
        labelKey: 'op.progress.redact',
        done,
        total: options.marks.length,
      });
    }
    for (const pageIndex of byPage.keys()) {
      for (const number of drawnObjects(doc.findPage(pageIndex)) ?? []) erased.delete(number);
    }
    dropErasedOriginals(doc, erased);
    // The widgets leave the form and every removed object is deleted once all pages are swept.
    finishSweep(doc, removed);
    // A static XFA form keeps each field's value in its datasets packet too, and an XFA reader
    // paints the field from there at the marked spot, widget or not: the XFA goes with the
    // widgets, and the saved file does not carry the packets (nothing references them).
    if (removed.widgets > 0 && formHasXfa(doc)) {
      xfaDropped = (await loadXfa()).removeXfaEntries(doc);
    }
    throwIfAborted(context.signal);

    // The marked pages' thumbnails, private data and tag text: `applyRedactions` leaves them there
    // (`redact-leaks.ts`).
    scrubbed = scrubRedactedPages(doc, [...byPage.keys()]);

    if (options.cleanMetadata) {
      cleanedMetadata = cleanInfoAndXmp(doc);
    }
    if (options.cleanAttachments) cleanedAttachments = purgeAttachments(doc);
    copies = copiesOf(doc, words);

    context.onProgress?.({ phase: 'redact', labelKey: 'op.progress.redact.save', done: 0, total: 1 });
    // Never `garbage=compact` here: renumbering loses streams and points references at the wrong
    // object when two dictionaries share a direct one, on pages without a mark too.
    produced = savePdf(doc, MUPDF_REWRITE_OPTIONS);
  } catch (error) {
    throw mapMupdfError(error, 'redact');
  } finally {
    for (const annotation of annotations) annotation.destroy();
    doc.destroy();
  }
  throwIfAborted(context.signal);

  const verification = await verifyRedaction(produced, options.marks, context.signal, options.imageMethod);
  const imagesLeft = [...new Set([...picturePages, ...verification.imagesLeft])].sort((a, b) => a - b);
  if (!verification.marksCleared) {
    // A failed check never hands back a file to write: the session stays dirty and
    // the original survives. The page list is in the
    // engine message for the report and the bug report.
    throw new ToolError('verification-failed', {
      engine: 'mupdf',
      engineMessage:
        verification.remaining.length > 0
          ? `redaction left text or annotations inside marks on page(s) ${verification.remaining.join(', ')}`
          : `a tiling pattern or soft-mask group of page(s) ${verification.paintText.join(', ')} shows text that redaction does not erase`,
    });
  }
  if (options.imageMethod !== 0 && imagesLeft.length > 0) {
    throw new ToolError('redaction-incomplete', {
      engine: 'mupdf',
      engineMessage: `an image under a mark on page(s) ${imagesLeft.join(', ')} cannot be erased`,
    });
  }
  context.onProgress?.({ phase: 'redact', labelKey: 'op.progress.redact.save', done: 1, total: 1 });

  return {
    bytes: produced,
    verification: { ...verification, imagesLeft },
    report: {
      engine: 'mupdf',
      steps: [
        'open',
        'annotate(Redact)',
        'applyRedactions',
        ...(removed.widgets + removed.annotations > 0 ? ['clean(annotations+fields)'] : []),
        ...(xfaDropped ? ['xfa.remove'] : []),
        ...(cleanedMetadata ? ['clean(Info+XMP)'] : []),
        ...(cleanedAttachments > 0 ? ['clean(attachments)'] : []),
        'save(garbage,compress)',
        'verify',
      ],
      notes: [
        note('lost', 'op.note.redact.contentErased', {
          marks: options.marks.length,
          pages: byPage.size,
        }),
        ...(removed.fields > 0
          ? [note('lost', 'op.note.redact.fieldsRemoved', { count: removed.fields })]
          : []),
        ...(xfaDropped ? [note('lost', 'op.note.redact.xfaDropped')] : []),
        ...(removed.annotations > 0
          ? [note('lost', 'op.note.redact.annotationsRemoved', { count: removed.annotations })]
          : []),
        ...(scrubbed.tagText > 0
          ? [note('lost', 'op.note.redact.tagTextRemoved', { count: scrubbed.tagText })]
          : []),
        ...(scrubbed.privateData > 0
          ? [note('lost', 'op.note.redact.privateDataRemoved', { count: scrubbed.privateData })]
          : []),
        // An empty mark erases nothing while the count still claims a redaction:
        // state it instead of letting a clean verification speak for it.
        ...(emptyMarks.length > 0
          ? [note('warning', 'op.note.redact.emptyMarks', { pages: pageList(emptyMarks) })]
          : []),
        note('preserved', 'op.note.redact.singleRevision'),
        // An image left alone under a mark is content that remains there: the run says so
        // instead of calling the areas empty.
        imagesLeft.length === 0
          ? note('preserved', 'op.note.redact.verified')
          : note('warning', 'op.note.redact.imagesLeft', { pages: pageList(imagesLeft) }),
        ...(options.imageMethod === 0 ? [note('warning', 'op.note.redact.imagesUntouched')] : []),
        ...(cleanedMetadata ? [note('lost', 'op.note.redact.metadataCleared')] : []),
        ...(cleanedAttachments > 0
          ? [note('lost', 'op.note.redact.attachmentsRemoved', { count: cleanedAttachments })]
          : []),
        ...COPY_PLACES.filter((place) => copies[place] > 0).map((place) =>
          note('warning', `op.note.redact.copies.${place}`, { count: copies[place] }),
        ),
        note('preserved', 'op.note.redact.producerKept', { producer: PRODUCER_LINE }),
      ],
      inputBytes: bytes.byteLength,
      outputBytes: produced.byteLength,
      // Measured: `canBeSavedIncrementally()` is false once redactions are applied,
      // and an incremental write would keep the pre-redaction revision reachable
      // through `/Prev` — the erased bytes must not travel at all.
      incremental: false,
      pageCount,
    },
  };
}

/**
 * Check that the marks are actually empty in the *produced* bytes — the
 * "targeted occurrence removed" contract of redaction, measured rather than assumed.
 * Empty means no text **and** no annotation or form field under a mark: a field's value
 * is content too, and it is not in the text layer. The images under the marks are decoded as well,
 * and one that still shows different pixels there is listed in `imagesLeft`. When the images were not
 * to be touched (`imageMethod` 0), every one that reaches under a mark is.
 *
 * The probe is a character walk over `toStructuredText()` (the callback shape is
 * `onChar(c, origin, font, size, quad)`, quad in page space) and a quad/rect
 * overlap test. `page.search()` cannot be used here: verification knows *where* the
 * content was, not *what* it said. A character counts as remaining when half or
 * more of its quad lies inside the mark; a partially overlapping neighbour is
 * tolerated by design — measured on a test fixture, the space that ends
 * `"Kimlik: "` keeps its own quad (x 75.33–78.66) against a mark starting at 78.66,
 * i.e. zero overlap, while the erased run that followed it is gone entirely.
 */
export async function verifyRedaction(
  bytes: Uint8Array,
  marks: readonly RedactRect[],
  signal?: AbortSignal,
  imageMethod: RedactOptions['imageMethod'] = 2,
): Promise<RedactVerification> {
  const byPage = groupMarksByPage(marks);
  const mupdf = await loadMupdf();
  const doc = openPdf(mupdf, bytes);
  try {
    const pageCount = doc.countPages();
    const remaining: number[] = [];
    const paintText: number[] = [];
    const imagesLeft: number[] = [];
    for (const [pageIndex, rects] of byPage) {
      await nextTask();
      if (signal !== undefined) throwIfAborted(signal);
      if (pageIndex < 0 || pageIndex >= pageCount) {
        remaining.push(pageIndex);
        continue;
      }
      const page = doc.loadPage(pageIndex);
      try {
        // Invert the engine's actual page matrix rather than reusing the writer's
        // quarter-turn conversion. Compare in the stored, unrotated mark space.
        const inverse = mupdf.Matrix.invert(page.getTransform());
        const box = readPageBox(page);
        const rotation = readPageRotation(page);
        const top = box.y + box.height;
        const text = page.toStructuredText('preserve-whitespace');
        try {
          let leftover = false;
          text.walk({
            onChar(c: string, _origin, _font, _size, quad: Quad) {
              if (leftover || c.trim().length === 0) return;
              const user = mupdf.Rect.transform(
                [
                  Math.min(quad[0], quad[2], quad[4], quad[6]),
                  Math.min(quad[1], quad[3], quad[5], quad[7]),
                  Math.max(quad[0], quad[2], quad[4], quad[6]),
                  Math.max(quad[1], quad[3], quad[5], quad[7]),
                ],
                inverse,
              );
              const app: Quad = [
                user[0],
                top - user[3],
                user[2],
                top - user[1],
                user[0],
                top - user[1],
                user[2],
                top - user[3],
              ];
              leftover = rects.some((rect) => quadCoverage(app, rect) >= HALF_COVERED);
            },
          });
          // An annotation or form field under a mark is content that is still there, whatever
          // the text says: its rectangle is read in the page box's user space.
          const annotated = annotationUnder(
            page.getObject(),
            rects.map((rect) => topLeftRectToUserSpace(box, rect)),
            rotation,
          );
          if (leftover || annotated) remaining.push(pageIndex);
          if (paintResourcesShowText(page.getObject())) paintText.push(pageIndex);
        } finally {
          text.destroy();
        }
        const pageRects = rects.map((rect) => rectToPageSpace(box, rotation, rect));
        const images = imagesUnder(mupdf, page, pageRects);
        try {
          const isLeft = (placed: PlacedImage): boolean =>
            imageMethod === 0 ? reachesUnder(placed, pageRects) : showsPixels(mupdf, placed, pageRects);
          if (images.some(isLeft)) imagesLeft.push(pageIndex);
        } finally {
          for (const { image } of images) image.destroy();
        }
      } finally {
        page.destroy();
      }
    }
    return {
      marksCleared: remaining.length === 0 && paintText.length === 0,
      remaining,
      paintText,
      imagesLeft,
    };
  } catch (error) {
    throw mapMupdfError(error, 'verify-redaction');
  } finally {
    doc.destroy();
  }
}

/** Let the browser paint and take input before the next page. */
const nextTask = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/** Page numbers as the reader counts them. */
const pageList = (pages: readonly number[]): string => pages.map((page) => page + 1).join(', ');

/** Share of a glyph quad's box that lies inside the mark (0 … 1). */
const HALF_COVERED = 0.5;

function quadCoverage(quad: Quad, rect: readonly [number, number, number, number]): number {
  const xs = [quad[0], quad[2], quad[4], quad[6]];
  const ys = [quad[1], quad[3], quad[5], quad[7]];
  const glyphX0 = Math.min(...xs);
  const glyphX1 = Math.max(...xs);
  const glyphY0 = Math.min(...ys);
  const glyphY1 = Math.max(...ys);
  const width = glyphX1 - glyphX0;
  const height = glyphY1 - glyphY0;
  if (width <= 0 || height <= 0) return 0;
  const overlapX = Math.min(glyphX1, rect[2]) - Math.max(glyphX0, rect[0]);
  const overlapY = Math.min(glyphY1, rect[3]) - Math.max(glyphY0, rect[1]);
  if (overlapX <= 0 || overlapY <= 0) return 0;
  return (overlapX * overlapY) / (width * height);
}

/** `pageIndex -> [x0, y0, x1, y1]`, ascending by page so the wasm pages load in order. */
function groupMarksByPage(marks: readonly RedactRect[]): Map<number, Rect[]> {
  const byPage = new Map<number, Rect[]>();
  for (const mark of marks) {
    if (mark.space !== 'app-v1') {
      throw new ToolError('redaction-geometry-unknown', { engine: 'model' });
    }
    if (!Number.isInteger(mark.pageIndex)) {
      throw new ToolError('range-invalid', { engine: 'model' });
    }
    const [x0, y0, x1, y1] = mark.rect;
    if (!Number.isFinite(x0 + y0 + x1 + y1) || x1 <= x0 || y1 <= y0) {
      throw new ToolError('range-invalid', {
        engine: 'mupdf',
        pageIndex: mark.pageIndex,
        engineMessage: `mark rect [${x0}, ${y0}, ${x1}, ${y1}] is not a positive rectangle`,
      });
    }
    const rects = byPage.get(mark.pageIndex);
    if (rects === undefined) byPage.set(mark.pageIndex, [[x0, y0, x1, y1]]);
    else rects.push([x0, y0, x1, y1]);
  }
  return new Map([...byPage].sort(([a], [b]) => a - b));
}

/** What the marks of one page came to. */
interface PageErasure {
  /** Something lay under a mark. */
  touched: boolean;
  /** A picture under a mark that cannot be taken apart is still in the file. */
  pictureLeft: boolean;
  /** The words under the marks, long enough to be looked for elsewhere in the document. */
  readonly words: readonly string[];
}

/** Shorter words stand in too many places to say anything about a copy of the erased text. */
const WORD_LENGTH = 4;

/** What a redaction run keeps while it goes through the pages. */
interface RedactionRun {
  readonly mupdf: Mupdf;
  readonly doc: PDFDocument;
  readonly options: RedactOptions;
  readonly annotations: PDFAnnotation[];
  /** The run's count of removed annotations and form fields. */
  readonly removed: AnnotationTally;
}

/**
 * One page's marks: remove the annotations and form fields under them, annotate, then apply — MuPDF
 * erases the text and the image pixels under everything annotated so far — and cut the drawing
 * (`eraseArt`).
 */
function applyMarks(run: RedactionRun, pageIndex: number, rects: readonly Rect[]): PageErasure {
  const { mupdf, doc, options } = run;
  let page = doc.loadPage(pageIndex);
  try {
    const box = readPageBox(page);
    const rotation = readPageRotation(page);
    const userRects = rects.map((rect) => topLeftRectToUserSpace(box, rect));
    // `applyRedactions` deletes some of the annotations it touches (links, free text) without a
    // word and leaves the rest: they go first, so the report counts every one.
    const swept = sweepPage(page.getObject(), userRects, rotation, run.removed);
    if (!settleForms(doc, page.getObject())) {
      throw new ToolError('redaction-incomplete', {
        engine: 'mupdf',
        pageIndex,
        engineMessage: `the content of page ${pageIndex} cannot be read as far as the forms it draws`,
      });
    }
    page.destroy();
    page = doc.loadPage(pageIndex);
    const pageRects = rects.map((rect) => rectToPageSpace(box, rotation, rect));
    for (const rect of pageRects) {
      const annotation = page.createAnnotation('Redact');
      annotation.setRect(rect);
      annotation.update();
      run.annotations.push(annotation);
    }
    // A mark that covers nothing drawable erases nothing while looking like it did — the false
    // success redaction must never report.
    const text = textUnder(page, pageRects);
    const images = imagesUnder(mupdf, page, pageRects);
    for (const { image } of images) image.destroy();
    // `black_boxes: false` — the erase is a content operation, not a painted
    // rectangle; painting would leave a black bar that advertises the redaction and
    // cannot be lifted, and redaction wants the content gone, not covered.
    page.applyRedactions(false, options.imageMethod, LINE_ART_METHOD_NONE, options.textMethod);

    let pictureLeft = false;
    const visible: Rect = [box.x, box.y, box.x + box.width, box.y + box.height];
    // The group of a soft mask is drawn on a page of its own with the same box and the same marks.
    const redactGroup = (group: PDFObject, ctm: ArtMatrix): PDFObject => {
      const index = doc.countPages();
      const resources = doc.addObject({ XObject: { Fm: group } });
      const content = `q ${ctm.map(digits).join(' ')} cm /Fm Do Q`;
      doc.insertPage(-1, doc.addPage(visible, 0, resources, content));
      if (applyMarks(run, index, rects).pictureLeft) pictureLeft = true;
      let redacted = group;
      doc
        .findPage(index)
        .get('Resources')
        .get('XObject')
        .forEach((form) => {
          redacted = form;
        });
      doc.deletePage(index);
      return redacted;
    };
    const art = eraseArt(doc, page.getObject(), userRects, visible, redactGroup);
    return {
      touched: text.touched || images.length > 0 || art.touched || swept,
      pictureLeft: pictureLeft || art.pictureLeft,
      words: text.words,
    };
  } finally {
    page.destroy();
  }
}

/** The text under `rects` (page space): whether a glyph touches one, and the longer words they cover. */
function textUnder(
  page: PDFPage,
  rects: readonly Rect[],
): { readonly touched: boolean; readonly words: readonly string[] } {
  const words: string[] = [];
  let touched = false;
  let word = '';
  const endWord = (): void => {
    if (word.length >= WORD_LENGTH) words.push(word);
    word = '';
  };
  const structured = page.toStructuredText('preserve-whitespace');
  try {
    structured.walk({
      onChar(c, _origin, _font, _size, quad: Quad) {
        const covered = Math.max(...rects.map((rect) => quadCoverage(quad, rect)));
        if (covered > 0) touched = true;
        if (covered >= HALF_COVERED && c.trim() !== '') word += c;
        else endWord();
      },
      endLine: endWord,
    });
  } finally {
    structured.destroy();
  }
  return { touched, words };
}

/** An image a page draws, and the matrix that places its unit square on the page. */
interface PlacedImage {
  readonly image: Image;
  readonly ctm: Matrix;
}

/**
 * The images a page draws under any of `rects` (page space), those in forms, soft masks and patterns
 * included. The caller destroys them.
 */
function imagesUnder(mupdf: Mupdf, page: PDFPage, rects: readonly Rect[]): PlacedImage[] {
  const placed: PlacedImage[] = [];
  const keep = (image: Image, ctm: Matrix): void => {
    const box = mupdf.Rect.transform([0, 0, 1, 1], ctm);
    if (rects.some((r) => box[0] < r[2] && box[2] > r[0] && box[1] < r[3] && box[3] > r[1])) {
      placed.push({ image, ctm });
    } else image.destroy();
  };
  const device = new mupdf.Device({ fillImage: keep, fillImageMask: keep, clipImageMask: keep });
  try {
    page.runPageContents(device, mupdf.Matrix.identity);
    device.close();
  } finally {
    device.destroy();
  }
  return placed;
}

/** Whether an image covers any of `rects` where it is drawn, which can be at an angle. */
function reachesUnder({ ctm: [a, b, c, d, e, f] }: PlacedImage, rects: readonly Rect[]): boolean {
  const outline = cornersOf([0, 0, 1, 1]).map(([x, y]) => [a * x + c * y + e, b * x + d * y + f] as const);
  return rects.some((rect) => polygonUnder(outline, rect));
}

/**
 * Whether an image still shows something under one of `rects`: erased pixels all have one value, in
 * the image and in its mask. An area that had one colour to begin with holds nothing to find.
 */
function showsPixels(mupdf: Mupdf, { image, ctm }: PlacedImage, rects: readonly Rect[]): boolean {
  const mask = image.getMask();
  try {
    return [image, mask].some((plane) => plane !== null && pixelsVary(mupdf, plane, ctm, rects));
  } finally {
    mask?.destroy();
  }
}

function pixelsVary(mupdf: Mupdf, image: Image, ctm: Matrix, rects: readonly Rect[]): boolean {
  const pixmap = image.toPixmap();
  try {
    const width = pixmap.getWidth();
    const height = pixmap.getHeight();
    const stride = pixmap.getStride();
    const components = pixmap.getNumberOfComponents();
    const pixels = pixmap.getPixels();
    const [a, b, c, d, e, f] = mupdf.Matrix.concat(mupdf.Matrix.scale(1 / width, 1 / height), ctm);
    const toImage = mupdf.Matrix.invert([a, b, c, d, e, f]);
    return rects.some((rect) => {
      const area = mupdf.Rect.transform(rect, toImage);
      const right = Math.min(width, Math.ceil(area[2]));
      const bottom = Math.min(height, Math.ceil(area[3]));
      let first = -1;
      for (let row = Math.max(0, Math.floor(area[1])); row < bottom; row += 1) {
        for (let column = Math.max(0, Math.floor(area[0])); column < right; column += 1) {
          // The middle of the pixel on the page: an image can be turned against the mark.
          const x = a * (column + 0.5) + c * (row + 0.5) + e;
          const y = b * (column + 0.5) + d * (row + 0.5) + f;
          if (x <= rect[0] || x >= rect[2] || y <= rect[1] || y >= rect[3]) continue;
          const at = row * stride + column * components;
          if (first < 0) first = at;
          for (let component = 0; component < components; component += 1) {
            if (pixels[at + component] !== pixels[first + component]) return true;
          }
        }
      }
      return false;
    });
  } finally {
    pixmap.destroy();
  }
}

/**
 * Drop every Info entry but the producer line, the XMP packet of the catalog, every other `/Metadata`
 * packet (a page's, a form's or an image's) and every `/PieceInfo` (the private data an application
 * keeps on the catalog, a page or an object), then re-stamp the producer line. Returns whether
 * anything was there to clean.
 */
function cleanInfoAndXmp(doc: PDFDocument): boolean {
  let cleaned = false;
  const info = dictionaryUnder(doc.getTrailer(), 'Info');
  for (const key of info === null ? [] : keysOf(info)) {
    if (key === 'Producer') continue;
    info?.delete(key);
    cleaned = true;
  }
  if (removeXmpPacket(doc)) cleaned = true;
  forEachDictionary(doc, (dictionary) => {
    for (const key of EMBEDDED_METADATA_KEYS) {
      if (dictionary.get(key).isNull()) continue;
      dictionary.delete(key);
      cleaned = true;
    }
  });
  // Product policy: the producer line is merged back, never stripped.
  doc.setMetaData('info:Producer', PRODUCER_LINE);
  return cleaned;
}
