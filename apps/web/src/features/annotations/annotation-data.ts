/**
 * The review as a file (`ops/annotation-data.ts`). The session's marks leave as JSON
 * (lossless), FDF (the comment container Acrobat's own “export comments” writes: annotation
 * dictionaries under `/FDF /Annots`, in PDF user space) or XFDF, and come back the same way — a
 * mark the engine drew is in the engine's storage and a mark we own is in the session, so
 * neither travels inside the PDF until a save writes it.
 */

import type { AnnotationDataResult } from 'pdf-core/ops/annotation-data';
import type { ReviewRecordRequest } from 'pdf-core/ops/annotation-review';
import { commentThreads } from 'pdf-core/ops/annotation-threads';
import type { AnnotationMark, ExistingAnnotation } from 'pdf-core/ops/annotations';
import { workingPageCount } from 'pdf-model';
import { downloadFiles, pendingOverlays } from '../../operations';
import { handleFor } from '../core/handles';
import { showChange, showFailure, showProblem, showResult } from '../core/toast-store';
import type { WriteFileAnnotation } from '../marks/host';
import { writeAnnotations } from './annotation-marks';
import { knownExistingAnnotations } from './annotations-store';
import type { AnnotationHost } from './host';

type DataHost = Pick<AnnotationHost, 'session' | 't' | 'viewer'>;

/** An import also answers comments the file carries, which are written into it. */
export type ImportHost = DataHost & { readonly writeFileAnnotation: WriteFileAnnotation };

/** The media type each export format is delivered as. */
const MEDIA_TYPES = {
  json: 'application/json',
  fdf: 'application/vnd.fdf',
  xfdf: 'application/vnd.adobe.xfdf',
} as const;

export type AnnotationDataFormat = keyof typeof MEDIA_TYPES;

/**
 * Export the active tab's review in `format`; an empty review is said, not written. The caller
 * does not await this (a panel's button), so a failure ends here, as a notice.
 */
export async function exportAnnotationData(host: DataHost, format: AnnotationDataFormat): Promise<void> {
  try {
    await writeReview(host, format);
  } catch (error) {
    showFailure(error, host.t);
  }
}

/** The page tops the viewer measures; `null` for a page it cannot measure. */
const pageTopIn =
  (viewer: DataHost['viewer']) =>
  (pageIndex: number): number | null => {
    const geometry = viewer.current?.pageGeometry(pageIndex) ?? null;
    return geometry === null ? null : geometry.y + geometry.height;
  };

async function writeReview(host: DataHost, format: AnnotationDataFormat): Promise<void> {
  const { session, t } = host;
  const tab = session.active;
  if (tab === null) return;
  const marks = pendingOverlays(tab).annotations;
  const name = `${tab.name.replace(/\.pdf$/i, '')}-comments.${format}`;
  let bytes: Uint8Array;
  let message: string;
  // XFDF and FDF carry PDF user space, so a mark leaves through its page's top edge; a page the
  // viewer cannot measure is not guessed at.
  const pageTop = pageTopIn(host.viewer);
  if (format === 'xfdf') {
    // XFDF is the whole review: the file's own comments and their threads as well as the
    // session's marks, so it is loaded only when asked for.
    const { serializeXfdf } = await import('pdf-core/ops/annotation-xfdf');
    const exported = serializeXfdf({
      marks,
      existing: knownExistingAnnotations() ?? [],
      pageTop,
      fileName: tab.name,
    });
    if (exported.count === 0) {
      showResult(t('ann.data.empty'));
      return;
    }
    bytes = exported.bytes;
    message =
      exported.skipped === 0
        ? t('ann.data.xfdfExported', { count: exported.count, name })
        : `${t('ann.data.xfdfExported', { count: exported.count, name })} ${t('ann.data.xfdfSkipped', { count: exported.skipped })}`;
  } else if (format === 'fdf') {
    const data = await import('pdf-core/ops/annotation-data');
    // The file's own `/ID` goes into the FDF: the engine's fingerprints are its trailer `/ID`
    // when the file has one (the permanent half and the changing half). pdf.js leaves either
    // `null` (no second half), and the writer keeps out one that is not hex.
    const [first, second] = handleFor(tab.id)?.raw.fingerprints ?? [];
    const exported = data.serializeAnnotationsFdf({
      marks,
      pageTop,
      fileName: tab.name,
      ...(typeof first === 'string'
        ? { fileId: [first, typeof second === 'string' ? second : first] as const }
        : {}),
    });
    if (exported.count === 0) {
      showResult(t('ann.data.empty'));
      return;
    }
    bytes = exported.bytes;
    message =
      exported.skipped === 0
        ? t('ann.data.exported', { count: exported.count, name })
        : `${t('ann.data.exported', { count: exported.count, name })} ${t('ann.data.fdfSkipped', { count: exported.skipped })}`;
  } else {
    if (marks.length === 0) {
      showResult(t('ann.data.empty'));
      return;
    }
    const data = await import('pdf-core/ops/annotation-data');
    bytes = data.serializeAnnotationsJson(marks, workingPageCount(tab));
    message = t('ann.data.exported', { count: marks.length, name });
  }
  downloadFiles([{ name, bytes, mime: MEDIA_TYPES[format] }]);
  showResult(message);
}

/** How far apart, in points, two tools may write the same corner of one comment. */
const SAME_PLACE = 1;

/**
 * Whether two marks are the same comment: by the same author, with the same words, in the same
 * place. The names files give their comments cannot decide this: this app writes the object number
 * there, and another file's comment may have the same one.
 */
function sameComment(mark: AnnotationMark, known: AnnotationMark): boolean {
  const corners = (item: AnnotationMark) => [...(item.rect ?? []), ...item.quads.flat()];
  const there = corners(known);
  return (
    mark.kind === known.kind &&
    mark.shape === known.shape &&
    mark.pageIndex === known.pageIndex &&
    mark.contents === known.contents &&
    mark.author === known.author &&
    corners(mark).every((value, index) => Math.abs(value - Number(there[index])) <= SAME_PLACE)
  );
}

/** The replies and the review state `mark` has and `known`, the file's comment `parentId`, lacks. */
function missingAnswers(
  mark: AnnotationMark,
  known: AnnotationMark,
  parentId: string,
): readonly ReviewRecordRequest[] {
  const record = (author: string, createdAt: string) => ({
    pageIndex: mark.pageIndex,
    parentId,
    id: crypto.randomUUID(),
    author,
    createdAt,
  });
  const replies = (mark.replies ?? [])
    .filter(
      (reply) =>
        known.replies?.some((item) => item.contents === reply.contents && item.author === reply.author) !==
        true,
    )
    .map((reply) => ({
      ...record(reply.author, reply.createdAt),
      kind: 'reply' as const,
      contents: reply.contents,
    }));
  const { review } = mark;
  // A state older than the one the comment has is its past, not an answer to add.
  const stated =
    review !== undefined &&
    review.state !== (known.review?.state ?? 'None') &&
    !(Date.parse(review.at) < Date.parse(known.review?.at ?? ''));
  return stated
    ? [...replies, { ...record(review.author, review.at), kind: 'state' as const, state: review.state }]
    : replies;
}

/**
 * `read` against the comments the open file already carries, each of which stands for one mark:
 * the marks that are not among them, and the answers that belong on the ones that are.
 */
async function againstFile(
  read: AnnotationDataResult,
  viewer: DataHost['viewer'],
): Promise<{
  readonly marks: readonly AnnotationMark[];
  readonly answers: readonly ReviewRecordRequest[];
}> {
  const { parseXfdf, serializeXfdf } = await import('pdf-core/ops/annotation-xfdf');
  const pageTop = pageTopIn(viewer);
  // Every side goes through the same writer and reader, so both are described alike.
  const described = async (
    review: Partial<Pick<Parameters<typeof serializeXfdf>[0], 'marks' | 'existing'>>,
  ): Promise<AnnotationMark | undefined> => {
    const { bytes, count } = serializeXfdf({ marks: [], existing: [], pageTop, ...review });
    return count === 0 ? undefined : (await parseXfdf(bytes)).marks[0];
  };

  const existing = knownExistingAnnotations() ?? [];
  const byId = new Map(existing.map((annotation) => [annotation.id, annotation]));
  const { threads, records } = commentThreads(existing);
  const pages = new Set(read.marks.map((mark) => mark.pageIndex));
  const comments: { readonly id: string; readonly mark: AnnotationMark }[] = [];
  for (const annotation of existing) {
    if (records.has(annotation.id) || !pages.has(annotation.pageIndex)) continue;
    const thread = (threads.get(annotation.id)?.records ?? []).map(
      (id) => byId.get(id) as ExistingAnnotation,
    );
    const mark = await described({ existing: [annotation, ...thread] });
    if (mark !== undefined) comments.push({ id: annotation.id, mark });
  }

  const marks: AnnotationMark[] = [];
  const answers: ReviewRecordRequest[] = [];
  for (const mark of read.marks) {
    const said = read.space === 'app' ? await described({ marks: [mark] }) : mark;
    // Of two comments that say the same, the one with most of the mark's answers is the mark's.
    const [match] = comments
      .flatMap((comment, index) =>
        said !== undefined && sameComment(said, comment.mark)
          ? [{ index, missing: missingAnswers(said, comment.mark, comment.id) }]
          : [],
      )
      .sort((a, b) => a.missing.length - b.missing.length);
    if (match === undefined) {
      marks.push(mark);
      continue;
    }
    comments.splice(match.index, 1);
    answers.push(...match.missing);
  }
  return { marks, answers };
}

/**
 * Import a review file into the active tab as new marks. Ids are reminted at the boundary
 * where a foreign file becomes session state. The readers give every mark a fresh id, but a
 * name a file carries is not unique across documents — two imports of the same review, or an
 * import over a session that already holds the mark, would produce duplicate identities.
 * Duplicate ids break React keys and make one erase delete several marks.
 *
 * The comments belong to the tab that is active when the import starts: they go nowhere when the
 * user is on another one by the time the file is read. A comment the PDF itself already carries
 * is not added again: the answers it lacks are written to it, and the new marks come with them in
 * the same journal step, so one undo takes the import back and one that fails leaves nothing behind.
 */
export async function importAnnotationData(host: ImportHost, file: File): Promise<void> {
  const { session, t } = host;
  const target = session.active;
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    // XFDF is XML; everything else this reads is JSON or FDF. The XML reader is loaded only
    // for a file that starts like one.
    const head = new TextDecoder('utf-8').decode(bytes.slice(0, 64)).trimStart();
    // Both readers are their own chunks: an import is a user action, not first paint.
    const data = await import('pdf-core/ops/annotation-data');
    const read: AnnotationDataResult = head.startsWith('<')
      ? await (await import('pdf-core/ops/annotation-xfdf')).parseXfdf(bytes)
      : data.parseAnnotationData(bytes);
    // A mark on a page this document does not have cannot be written, and one such mark in the
    // session would fail every save after it: it is counted as skipped here. With no tab there
    // is no document to hold the marks and nothing to check them against.
    const onPages = target === null ? read : data.keepMarksOnPages(read, workingPageCount(target));
    const { marks, answers } = await againstFile(onPages, host.viewer);
    const parsed = { ...onPages, marks };
    if (session.active?.id !== target?.id) {
      showProblem(t('ann.data.otherDocument'));
      return;
    }
    const alreadyThere = onPages.marks.length - marks.length;
    // Acrobat's comments are in PDF user space; the page's own top edge turns them into the
    // app's space. A page the viewer cannot measure is not guessed at: its comments are
    // counted as skipped instead of landing mirrored.
    let unplaced = 0;
    const placed =
      parsed.space === 'app'
        ? parsed.marks
        : parsed.marks.flatMap((mark) => {
            const geometry = host.viewer.current?.pageGeometry(mark.pageIndex) ?? null;
            if (geometry === null) {
              unplaced += 1;
              return [];
            }
            return [data.toAppSpace(mark, geometry.y + geometry.height)];
          });
    const result = { ...parsed, marks: placed, skipped: parsed.skipped + unplaced };
    const withImported = (current: readonly AnnotationMark[]): readonly AnnotationMark[] => {
      const used = new Set(current.map((mark) => mark.id));
      const imported = result.marks.map((mark) => {
        if (!used.has(mark.id)) {
          used.add(mark.id);
          return mark;
        }
        let id = crypto.randomUUID();
        while (used.has(id)) id = crypto.randomUUID();
        used.add(id);
        return { ...mark, id };
      });
      return [...current, ...imported];
    };
    const answered = result.marks.reduce(
      (sum, mark) => sum + (mark.replies?.length ?? 0) + (mark.review === undefined ? 0 : 1),
      answers.length,
    );
    const text = [
      t('ann.data.imported', { count: result.marks.length }),
      ...(answered === 0 ? [] : [t('ann.data.repliesImported', { count: answered })]),
      ...(alreadyThere === 0 ? [] : [t('ann.data.alreadyThere', { count: alreadyThere })]),
      ...(result.skipped === 0 ? [] : [t('ann.data.importSkipped', { count: result.skipped })]),
    ].join(' ');
    if (answers.length > 0) {
      host.writeFileAnnotation(
        { key: 'ann.data.import' },
        async (base, signal) => {
          const { writeCommentReview } = await import('pdf-core/ops/annotation-review');
          return writeCommentReview(base, answers, { signal });
        },
        text,
        undefined,
        undefined,
        (before) => ({ ...before, annotations: withImported(before.annotations) }),
      );
      return;
    }
    if (result.marks.length === 0) {
      showResult(text);
      return;
    }
    writeAnnotations(session, withImported);
    showChange(text, session);
  } catch (error) {
    showFailure(error, t, 'data-file-invalid');
  }
}
