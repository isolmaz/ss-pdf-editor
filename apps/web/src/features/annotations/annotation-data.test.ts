// @vitest-environment happy-dom
/**
 * The review as a file: what the user downloads (name, type, content) and what they are told, and
 * what an imported file does to the session — new marks with ids that cannot collide, the tab
 * dirty, a notice that counts what came in and what could not be placed.
 */

import type { AnnotationMark } from 'pdf-core';
import type { PdfDocumentHandle } from 'pdf-core/engines/pdfjs-handle';
import { serializeAnnotationsFdf, serializeAnnotationsJson } from 'pdf-core/ops/annotation-data';
import { type JsonValue, SessionStore } from 'pdf-model';
import { createTranslator, ToolError } from 'pdf-shared';
import type { ViewerApi } from 'pdf-ui/viewer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pendingOverlays } from '../../operations';
import { coreStore, initialCoreState } from '../core/core-store';
import { adoptHandle, dropHandle } from '../core/handles';
import { toastText } from '../core/toast.fixtures';
import { clearToasts, showResult } from '../core/toast-store';
import type { WriteFileAnnotation } from '../marks/host';
import { exportAnnotationData, importAnnotationData } from './annotation-data';
import { writeAnnotations } from './annotation-marks';
import { annotationsStore, existingAnnotationsRead, initialAnnotationsState } from './annotations-store';

const t = createTranslator('en');
const notice = toastText;

const mark = (id: string, extra: Partial<AnnotationMark> = {}): AnnotationMark => ({
  id,
  kind: 'note',
  pageIndex: 0,
  quads: [[10, 10, 30, 30]],
  color: '#ffcc00',
  opacity: 1,
  contents: 'body',
  author: 'Ada',
  createdAt: '2026-01-01T00:00:00.000Z',
  ...extra,
});

let session: SessionStore;
const marksOf = () => pendingOverlays(session.active).annotations;

/** A viewer that measures every page 800 pt tall, except the pages in `unmeasured`. */
function viewerWith(unmeasured: readonly number[] = []): { readonly current: ViewerApi } {
  return {
    current: {
      pageGeometry: (index: number) =>
        unmeasured.includes(index) ? null : { x: 0, y: 0, width: 600, height: 800 },
    } as unknown as ViewerApi,
  };
}
const host = (viewer: { readonly current: ViewerApi | null } = { current: null }) => ({
  session,
  t,
  viewer,
  writeFileAnnotation,
});

const review = vi.hoisted(() => ({ writeCommentReview: vi.fn() }));
vi.mock('pdf-core/ops/annotation-review', async (importOriginal) => ({
  ...(await importOriginal<typeof import('pdf-core/ops/annotation-review')>()),
  writeCommentReview: review.writeCommentReview,
}));

/** The shell's write into the file: it runs the write, and says so once the change is in. */
const writeFileAnnotation = vi.fn<WriteFileAnnotation>((_label, write, done, _page, _written, pending) => {
  void write(new Uint8Array([1]), new AbortController().signal).then(
    () => {
      const tab = session.active;
      if (tab !== null && pending !== undefined) {
        const after = pending(pendingOverlays(tab));
        session.setOverlays(tab.id, after as unknown as JsonValue, 'ann.data.import');
      }
      showResult(done);
    },
    () => undefined,
  );
  return true;
});
/** The replies and states an import wrote to the file's own comments. */
const answersWritten = () => review.writeCommentReview.mock.calls.flatMap(([, records]) => records);

const downloads: { name: string; blob: Blob }[] = [];

beforeEach(() => {
  coreStore.set(initialCoreState());
  clearToasts();
  annotationsStore.set(initialAnnotationsState());
  session = new SessionStore();
  session.openDocument({ name: 'report.pdf', bytes: new Uint8Array([1]), sha256: 'hash', pageCount: 3 });
  session.setDirty(session.active?.id ?? '', false);
  downloads.length = 0;
  writeFileAnnotation.mockClear();
  review.writeCommentReview.mockReset().mockResolvedValue({});
  URL.createObjectURL = (blob: Blob) => {
    downloads.push({ name: '', blob });
    return 'blob:review';
  };
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    const last = downloads[downloads.length - 1];
    if (last !== undefined) last.name = this.download;
  });
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('exporting the review', () => {
  it('does nothing without a document', async () => {
    session = new SessionStore();
    await exportAnnotationData(host(), 'json');
    expect(notice()).toBeNull();
    expect(downloads).toEqual([]);
  });

  it('says there is nothing to export instead of writing an empty file', async () => {
    await exportAnnotationData(host(), 'json');
    await exportAnnotationData(host(), 'fdf');
    await exportAnnotationData(host(), 'xfdf');
    expect(notice()).toBe(t('ann.data.empty'));
    expect(downloads).toEqual([]);
  });

  it('downloads the marks as JSON named for the file, and counts them', async () => {
    writeAnnotations(session, [mark('a'), mark('b')]);
    await exportAnnotationData(host(), 'json');
    expect(downloads).toHaveLength(1);
    expect(downloads[0]?.name).toBe('report-comments.json');
    expect(downloads[0]?.blob.type).toBe('application/json');
    const text = await downloads[0]?.blob.text();
    expect(text).toBe(new TextDecoder().decode(serializeAnnotationsJson([mark('a'), mark('b')], 3)));
    expect(notice()).toBe(t('ann.data.exported', { count: 2, name: 'report-comments.json' }));
  });

  it('downloads the marks as Acrobat’s comment FDF, in user space with the page height the viewer measures', async () => {
    writeAnnotations(session, [mark('a', { quads: [], rect: [10, 20, 30, 40] })]);
    await exportAnnotationData(host(viewerWith()), 'fdf');
    expect(downloads[0]?.name).toBe('report-comments.fdf');
    expect(downloads[0]?.blob.type).toBe('application/vnd.fdf');
    expect(notice()).toBe(t('ann.data.exported', { count: 1, name: 'report-comments.fdf' }));
    const text = (await downloads[0]?.blob.text()) ?? '';
    expect(text.startsWith('%FDF-1.2\n1 0 obj\n<< /FDF << /Annots [2 0 R 3 0 R]')).toBe(true);
    expect(text).toContain('/F (report.pdf)');
    expect(text).toContain('/Subtype /Text');
    // The note's box 10,20–30,40 from the top of an 800 pt page is 760,780 from the bottom.
    expect(text).toContain('/Rect [10 760 30 780]');
  });

  describe('the /ID of the FDF', () => {
    /** A handle whose pdf.js document reports `fingerprints`, registered for the active tab. */
    function openWith(fingerprints: readonly (string | null)[] | undefined): void {
      adoptHandle(session.active?.id ?? '', { raw: { fingerprints } } as unknown as PdfDocumentHandle);
    }
    const exportedText = async (): Promise<string> => {
      writeAnnotations(session, [mark('a', { rect: [10, 20, 30, 40] })]);
      await exportAnnotationData(host(viewerWith()), 'fdf');
      return (await downloads[0]?.blob.text()) ?? '';
    };

    afterEach(() => {
      dropHandle(session.active?.id ?? '');
    });

    it('is the two fingerprints pdf.js reports for the open file', async () => {
      openWith(['ab12cd34', 'ef567890']);
      expect(await exportedText()).toContain('/ID [<ab12cd34><ef567890>]');
    });

    it('repeats the first fingerprint when the file has no second one', async () => {
      openWith(['ab12cd34', null]);
      expect(await exportedText()).toContain('/ID [<ab12cd34><ab12cd34>]');
    });

    it('is left out when the file reports none, or none that is hex', async () => {
      openWith(undefined);
      expect(await exportedText()).not.toContain('/ID');
      downloads.length = 0;
      openWith([null, null]);
      expect(await exportedText()).not.toContain('/ID');
      downloads.length = 0;
      openWith(['not hex', 'ab12']);
      expect(await exportedText()).not.toContain('/ID');
    });
  });

  it('adds what it had to skip to the FDF notice: a page the viewer cannot measure', async () => {
    writeAnnotations(session, [mark('a', { rect: [10, 20, 30, 40] }), mark('b', { pageIndex: 1 })]);
    await exportAnnotationData(host(viewerWith([1])), 'fdf');
    expect(notice()).toBe(
      `${t('ann.data.exported', { count: 1, name: 'report-comments.fdf' })} ${t('ann.data.fdfSkipped', { count: 1 })}`,
    );
  });

  it('says the review is empty when no page can be measured for the FDF either', async () => {
    writeAnnotations(session, [mark('a')]);
    await exportAnnotationData(host(), 'fdf');
    expect(notice()).toBe(t('ann.data.empty'));
    expect(downloads).toEqual([]);
  });

  it('downloads the whole review as XFDF, placing marks with the page height the viewer measures', async () => {
    writeAnnotations(session, [mark('a')]);
    await exportAnnotationData(host(viewerWith()), 'xfdf');
    expect(downloads[0]?.name).toBe('report-comments.xfdf');
    expect(downloads[0]?.blob.type).toBe('application/vnd.adobe.xfdf');
    expect(await downloads[0]?.blob.text()).toContain('<xfdf');
    expect(notice()).toBe(t('ann.data.xfdfExported', { count: 1, name: 'report-comments.xfdf' }));
  });

  it('adds what it had to skip to the XFDF notice: a page the viewer cannot measure', async () => {
    writeAnnotations(session, [mark('a'), mark('b', { pageIndex: 1 })]);
    await exportAnnotationData(host(viewerWith([1])), 'xfdf');
    expect(notice()).toBe(
      `${t('ann.data.xfdfExported', { count: 1, name: 'report-comments.xfdf' })} ${t('ann.data.xfdfSkipped', { count: 1 })}`,
    );
  });

  it('says the review is empty when no page can be measured', async () => {
    writeAnnotations(session, [mark('a')]);
    await exportAnnotationData(host(), 'xfdf');
    expect(notice()).toBe(t('ann.data.empty'));
    expect(downloads).toEqual([]);
  });

  it('includes the file`s own comments, read at the moment of the export', async () => {
    existingAnnotationsRead([
      {
        id: 'own',
        pageIndex: 0,
        subtype: 'Text',
        rect: [10, 10, 30, 30],
        contents: 'from the file',
        author: 'Bob',
      },
    ] as never);
    await exportAnnotationData(host(), 'xfdf');
    expect(await downloads[0]?.blob.text()).toContain('from the file');
  });

  it('hands the blob URL back after ten seconds', async () => {
    writeAnnotations(session, [mark('a')]);
    await exportAnnotationData(host(), 'json');
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
    vi.advanceTimersByTime(10_000);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:review');
  });
});

describe('importing a review', () => {
  const fileOf = (content: Uint8Array | string, name = 'review') =>
    new File([typeof content === 'string' ? content : (content as unknown as BlobPart)], name);

  it('adds the marks of a JSON review, marks the tab dirty and says how many came in', async () => {
    await importAnnotationData(host(), fileOf(serializeAnnotationsJson([mark('a'), mark('b')], 3)));
    expect(marksOf().map((m) => m.contents)).toEqual(['body', 'body']);
    expect(session.active?.dirty).toBe(true);
    expect(notice()).toBe(t('ann.data.imported', { count: 2 }));
  });

  /** The parser mints one id per mark; `ids` are the next draws, then every draw is `fresh`. */
  function drawIds(...ids: string[]) {
    const draw = vi.fn().mockReturnValue('fresh');
    for (const id of ids) draw.mockReturnValueOnce(id);
    vi.stubGlobal('crypto', { randomUUID: draw });
    return draw;
  }

  it('remints an id the session already holds, so one erase never deletes two marks', async () => {
    const bytes = serializeAnnotationsJson([mark('x')], 3);
    drawIds('dup', 'dup');
    await importAnnotationData(host(), fileOf(bytes));
    await importAnnotationData(host(), fileOf(bytes));
    expect(marksOf().map((m) => m.id)).toEqual(['dup', 'fresh']);
  });

  it('keeps minting until the new id is unused', async () => {
    const bytes = serializeAnnotationsJson([mark('x')], 3);
    // The parser draws `perImport` ids for one file; the second import then draws the colliding id once more.
    const probe = drawIds();
    await importAnnotationData(host(), fileOf(bytes));
    const perImport = probe.mock.calls.length;
    session.closeTab(session.active?.id ?? '');
    session.openDocument({ name: 'report.pdf', bytes: new Uint8Array([1]), sha256: 'hash', pageCount: 3 });
    drawIds(...Array.from({ length: 2 * perImport + 1 }, () => 'dup'));
    await importAnnotationData(host(), fileOf(bytes));
    await importAnnotationData(host(), fileOf(bytes));
    expect(marksOf().map((m) => m.id)).toEqual(['dup', 'fresh']);
  });

  it('gives two marks that arrive with the same id different ids', async () => {
    drawIds('dup', 'dup');
    await importAnnotationData(host(), fileOf(serializeAnnotationsJson([mark('x'), mark('y')], 3)));
    expect(marksOf().map((m) => m.id)).toEqual(['dup', 'fresh']);
  });

  it('imports nothing into the document the user went to while the file was being read', async () => {
    const slow = fileOf(serializeAnnotationsJson([mark('a')], 3));
    const read = slow.arrayBuffer.bind(slow);
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    slow.arrayBuffer = async () => {
      await gate;
      return read();
    };
    const importing = importAnnotationData(host(), slow);
    session.openDocument({ name: 'other.pdf', bytes: new Uint8Array([2]), sha256: 'other', pageCount: 3 });
    release();
    await importing;

    for (const tab of session.getSnapshot().tabs) expect(pendingOverlays(tab).annotations).toEqual([]);
    expect(notice()).toBe(t('ann.data.otherDocument'));
  });

  describe('an XFDF of the document’s own comments', () => {
    const note = {
      id: '7R',
      pageIndex: 0,
      subtype: 'Text',
      rect: [10, 700, 30, 720],
      contents: 'Saved note',
      author: 'Bob',
      marker: null,
      modified: null,
      kind: null,
    };
    const reply = { ...note, id: '8R', contents: 'Agreed', author: 'Ada', inReplyTo: '7R', replyType: 'R' };
    const accepted = {
      ...reply,
      id: '11R',
      contents: 'Accepted set by Ada',
      state: 'Accepted',
      stateModel: 'Review',
    };
    const box = { ...note, id: '9R', subtype: 'Square', contents: '', thickness: 1, color: '#ff0000' };
    const marker = {
      ...note,
      id: '12R',
      subtype: 'Highlight',
      quadPoints: [10, 720, 30, 720, 10, 700, 30, 700],
    };

    /** The review of the open document, exported and handed back as a file. */
    async function exported(comments: readonly unknown[]): Promise<File> {
      existingAnnotationsRead(comments as never);
      await exportAnnotationData(host(viewerWith()), 'xfdf');
      return new File([(await downloads.at(-1)?.blob.arrayBuffer()) as ArrayBuffer], 'review.xfdf');
    }

    it('adds nothing the document already has, and says how many that were', async () => {
      const file = await exported([note, reply, accepted, box, marker]);
      await importAnnotationData(host(viewerWith()), file);
      expect(marksOf()).toEqual([]);
      expect(session.active?.dirty).toBe(false);
      expect(notice()).toBe(
        `${t('ann.data.imported', { count: 0 })} ${t('ann.data.alreadyThere', { count: 3 })}`,
      );
    });

    it.each([
      ['the text', { contents: 'Reworded' }],
      ['the author', { author: 'Eve' }],
      ['the place', { rect: [60, 700, 80, 720] }],
      ['the page', { pageIndex: 1 }],
      ['the kind', { subtype: 'FreeText' }],
    ])('adds a comment that differs in %s', async (_, change) => {
      const file = await exported([{ ...note, ...change }]);
      existingAnnotationsRead([note] as never);
      await importAnnotationData(host(viewerWith()), file);
      expect(marksOf()).toHaveLength(1);
    });

    it('writes the answers the document does not have to the comment it has, and adds no second one', async () => {
      const file = await exported([note, reply, accepted, box]);
      existingAnnotationsRead([box, note] as never);
      await importAnnotationData(host(viewerWith()), file);
      await vi.waitFor(() => expect(answersWritten()).toHaveLength(2));
      expect(answersWritten()).toEqual([
        expect.objectContaining({
          kind: 'reply',
          parentId: '7R',
          pageIndex: 0,
          author: 'Ada',
          contents: 'Agreed',
        }),
        expect.objectContaining({
          kind: 'state',
          parentId: '7R',
          pageIndex: 0,
          author: 'Ada',
          state: 'Accepted',
        }),
      ]);
      expect(new Set(answersWritten().map((record) => record.id)).size).toBe(2);
      expect(marksOf()).toEqual([]);
      await vi.waitFor(() =>
        expect(notice()).toBe(
          [
            t('ann.data.imported', { count: 0 }),
            t('ann.data.repliesImported', { count: 2 }),
            t('ann.data.alreadyThere', { count: 2 }),
          ].join(' '),
        ),
      );
    });

    it('writes only the answer that is missing from a thread', async () => {
      const second = { ...reply, id: '13R', contents: 'Done' };
      const file = await exported([note, reply, accepted, second]);
      existingAnnotationsRead([note, reply, accepted] as never);
      await importAnnotationData(host(viewerWith()), file);
      await vi.waitFor(() => expect(answersWritten()).toHaveLength(1));
      expect(answersWritten()[0]).toMatchObject({ kind: 'reply', parentId: '7R', contents: 'Done' });
    });

    it('leaves a review state alone that is older than the one the comment has', async () => {
      const file = await exported([note, { ...accepted, modified: 'D:20260101000000Z' }]);
      existingAnnotationsRead([
        note,
        { ...accepted, state: 'Rejected', modified: 'D:20260301000000Z' },
      ] as never);
      await importAnnotationData(host(viewerWith()), file);
      expect(writeFileAnnotation).not.toHaveBeenCalled();
      expect(marksOf()).toEqual([]);
    });

    it('writes a review state that is newer than the one the comment has', async () => {
      const file = await exported([note, { ...accepted, modified: 'D:20260301000000Z' }]);
      existingAnnotationsRead([
        note,
        { ...accepted, state: 'Rejected', modified: 'D:20260101000000Z' },
      ] as never);
      await importAnnotationData(host(viewerWith()), file);
      await vi.waitFor(() => expect(answersWritten()).toHaveLength(1));
      expect(answersWritten()[0]).toMatchObject({ state: 'Accepted', createdAt: '2026-03-01T00:00:00.000Z' });
    });

    it('gives an answer to the one of two like comments that already has the rest of the thread', async () => {
      const twin = { ...note, id: '20R' };
      const answered = { ...reply, id: '21R', inReplyTo: '20R' };
      const file = await exported([twin, answered, { ...answered, id: '22R', contents: 'Done' }]);
      existingAnnotationsRead([note, twin, answered] as never);
      await importAnnotationData(host(viewerWith()), file);
      await vi.waitFor(() => expect(answersWritten()).toHaveLength(1));
      expect(answersWritten()[0]).toMatchObject({ parentId: '20R', contents: 'Done' });
    });

    it('adds the comments the document lacks in the step of the answers, and none when the write fails', async () => {
      const file = await exported([note, reply, marker]);
      existingAnnotationsRead([note] as never);
      review.writeCommentReview.mockRejectedValueOnce(new Error('refused'));
      await importAnnotationData(host(viewerWith()), file);
      await vi.waitFor(() => expect(answersWritten()).toHaveLength(1));
      await Promise.resolve();
      expect(marksOf()).toEqual([]);

      await importAnnotationData(host(viewerWith()), file);
      await vi.waitFor(() => expect(marksOf().map((item) => item.kind)).toEqual(['highlight']));
      session.undo(session.active?.id ?? '');
      expect(marksOf()).toEqual([]);
    });

    describe.each([
      [
        'FDF',
        (marks: readonly AnnotationMark[]) =>
          serializeAnnotationsFdf({ marks, pageTop: () => 800, fileName: 'report.pdf' }).bytes,
      ],
      ['JSON', (marks: readonly AnnotationMark[]) => serializeAnnotationsJson(marks, 3)],
    ])('as %s', (_, written) => {
      /** The saved note as the session held it before the save. */
      const held = (extra: Partial<AnnotationMark> = {}) =>
        mark('held', {
          contents: 'Saved note',
          author: 'Bob',
          quads: [],
          rect: [10, 80, 30, 100],
          ...extra,
        });

      it('adds nothing the document already has', async () => {
        const link = { ...note, id: '3R', subtype: 'Link', contents: '' };
        existingAnnotationsRead([link, note] as never);
        await importAnnotationData(host(viewerWith()), fileOf(written([held()])));
        expect(marksOf()).toEqual([]);
        expect(writeFileAnnotation).not.toHaveBeenCalled();
        expect(notice()).toBe(
          `${t('ann.data.imported', { count: 0 })} ${t('ann.data.alreadyThere', { count: 1 })}`,
        );
      });

      it('writes a new answer to the comment the document has', async () => {
        existingAnnotationsRead([note] as never);
        const at = '2026-02-01T00:00:00.000Z';
        const file = fileOf(
          written([
            held({
              replies: [{ id: 'r', author: 'Ada', contents: 'Agreed', createdAt: at }],
              review: { state: 'Accepted', author: 'Ada', at },
            }),
          ]),
        );
        await importAnnotationData(host(viewerWith()), file);
        await vi.waitFor(() => expect(answersWritten()).toHaveLength(2));
        expect(answersWritten()).toEqual([
          expect.objectContaining({ kind: 'reply', parentId: '7R', contents: 'Agreed', createdAt: at }),
          expect.objectContaining({ kind: 'state', parentId: '7R', state: 'Accepted', createdAt: at }),
        ]);
        expect(marksOf()).toEqual([]);
      });
    });

    it('adds a second comment that says the same in the same place as many times as the file has more', async () => {
      const file = await exported([note, { ...note, id: '10R' }]);
      existingAnnotationsRead([note] as never);
      await importAnnotationData(host(viewerWith()), file);
      expect(marksOf()).toHaveLength(1);
    });
  });

  it('says so when the exporter’s code cannot be loaded', async () => {
    writeAnnotations(session, [mark('a')]);
    vi.doMock('pdf-core/ops/annotation-xfdf', () => {
      throw new Error('offline');
    });
    await expect(exportAnnotationData(host(viewerWith()), 'xfdf')).resolves.toBeUndefined();
    vi.doUnmock('pdf-core/ops/annotation-xfdf');
    const failure = new ToolError('internal', { engine: 'model' });
    expect(notice()).toBe(`${t(failure.messageKey)} ${t(failure.hintKey)}`);
    expect(downloads).toEqual([]);
  });

  const xfdf = (inner: string) =>
    `<?xml version="1.0" encoding="UTF-8"?><xfdf xmlns="http://ns.adobe.com/xfdf/"><annots>${inner}</annots></xfdf>`;

  it('turns Acrobat`s page space into the app`s with the page height the viewer measures', async () => {
    await importAnnotationData(
      host(viewerWith()),
      fileOf(xfdf('<square page="0" name="s" rect="10,20,14,40" width="1"/>')),
    );
    expect(marksOf()).toHaveLength(1);
    expect(marksOf()[0]?.quads[0]).toEqual([10.5, 760.5, 13.5, 779.5]);
  });

  it('counts a comment on a page it cannot measure as skipped instead of landing it mirrored', async () => {
    await importAnnotationData(
      host(viewerWith([1])),
      fileOf(
        xfdf(
          '<square page="0" name="s" rect="10,20,14,40" width="1"/><square page="1" name="u" rect="10,20,14,40" width="1"/>',
        ),
      ),
    );
    expect(marksOf()).toHaveLength(1);
    expect(notice()).toBe(
      `${t('ann.data.imported', { count: 1 })} ${t('ann.data.importSkipped', { count: 1 })}`,
    );
  });

  it('skips every comment when there is no viewer to measure with, and writes nothing', async () => {
    await importAnnotationData(
      host(),
      fileOf(xfdf('<square page="0" name="s" rect="10,20,14,40" width="1"/>')),
    );
    expect(marksOf()).toEqual([]);
    expect(session.active?.dirty).toBe(false);
    expect(notice()).toBe(
      `${t('ann.data.imported', { count: 0 })} ${t('ann.data.importSkipped', { count: 1 })}`,
    );
  });

  it('counts the replies and review states that came with the comments', async () => {
    await importAnnotationData(
      host(viewerWith()),
      fileOf(
        xfdf(
          '<text page="0" rect="1,1,21,21" name="a" title="X"><contents>kept</contents></text>' +
            '<text page="0" rect="1,1,21,21" name="r" inreplyto="a" title="Y"><contents>Cevap</contents></text>' +
            '<text page="0" rect="1,1,21,21" name="s" inreplyto="a" state="Rejected" statemodel="Review"/>',
        ),
      ),
    );
    expect(notice()).toBe(
      `${t('ann.data.imported', { count: 1 })} ${t('ann.data.repliesImported', { count: 2 })}`,
    );
  });

  it('adds nothing for a valid review that carries no marks', async () => {
    await importAnnotationData(host(), fileOf(serializeAnnotationsJson([], 3)));
    expect(marksOf()).toEqual([]);
    expect(session.active?.dirty).toBe(false);
    expect(notice()).toBe(t('ann.data.imported', { count: 0 }));
  });

  it('parses without a document, but has no tab to put the marks in', async () => {
    session = new SessionStore();
    await importAnnotationData(host(), fileOf(serializeAnnotationsJson([mark('a')], 3)));
    expect(notice()).toBe(t('ann.data.imported', { count: 1 }));
  });

  it('says why a file that is not a review was refused', async () => {
    await importAnnotationData(host(), fileOf('not a review'));
    expect(notice()).not.toBeNull();
    expect(notice()).not.toBe(t('ann.data.imported', { count: 0 }));
    expect(marksOf()).toEqual([]);
  });

  it('says that a file the disk does not give up could not be read', async () => {
    const unreadable = { arrayBuffer: () => Promise.reject(new Error('disk')) } as unknown as File;
    await importAnnotationData(host(), unreadable);
    expect(notice()).toBe(`${t('error.data-file-invalid.message')} ${t('error.data-file-invalid.hint')}`);
  });
});
