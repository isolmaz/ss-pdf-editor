// @vitest-environment happy-dom
/**
 * What is being typed on a page while something writes the document. The writers are taken from the
 * source, so one that is added has to be run here beside a paragraph and a text box. The engines are
 * stand-ins; the session, its versions and the operation gate are real.
 */

import { readdirSync, readFileSync } from 'node:fs';
import type { PdfDocumentHandle } from 'pdf-core/engines/pdfjs-handle';
import type * as AnnotationTransform from 'pdf-core/ops/annotation-transform';
import type * as Annotations from 'pdf-core/ops/annotations';
import { type JsonValue, type SessionStore, type SessionTab, workingBytesKey } from 'pdf-model';
import { ToolError } from 'pdf-shared';
import type { ViewerApi } from 'pdf-ui/viewer';
import ts from 'typescript';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existingAnnotationsRead } from './features/annotations/annotations-store';
import { openText } from './features/annotations/open-text';
import { keepOpenText, openTextOf } from './features/annotations/open-text-boxes';
import { sweepOrphanAnnotations } from './features/annotations/orphans';
import { createAttachmentActions } from './features/attachments/attachments';
import { beginOperation, coreStore, isBusy, selectTool } from './features/core/core-store';
import { adoptHandle, dropHandle } from './features/core/handles';
import { initialToastState, toastStore } from './features/core/toast-store';
import { createDialogRuns } from './features/dialogs/dialog-actions';
import { dialogsStore, initialDialogsState, operationDialogOpened } from './features/dialogs/dialogs-store';
import { fillField, saveXfaForm } from './features/forms/form-actions';
import { xfaFormOpened } from './features/forms/forms-store';
import { writeFileAnnotation } from './features/marks/file-annotation';
import {
  deferred,
  existingTarget,
  fakeHandle,
  type MarksWorld,
  marksWorld,
  t,
  tick,
} from './features/marks/marks-fixtures';
import { removeTargets } from './features/marks/remove-targets';
import { transformTargets } from './features/marks/transform-targets';
import { applyWriterOutcome, writeLayers } from './features/marks/writer';
import { runPageAction, stepHistoryNow } from './features/pages/page-actions';
import { createResultsActions } from './features/results/results-actions';
import { viewerChanged } from './features/save/save-store';
import { applyTextEdit } from './features/selection/text-edit-actions';
import { openEdit } from './features/selection/text-edit-fixtures';
import { initialTextToolState, paragraphOpened, textToolStore } from './features/selection/text-tool-store';
import type * as Operations from './operations';

const report = { engine: 'mupdf', steps: [], notes: [], pageCount: 2, inputBytes: 1, outputBytes: 1 };
const outcome = { bytes: new Uint8Array([9]), report };
const engine = vi.hoisted(() => ({
  applyProducedBytes: vi.fn(),
  applyPageAction: vi.fn(),
  applyHistoryStep: vi.fn(),
  materializeBase: vi.fn(),
  removeMarkTargets: vi.fn(),
}));
vi.mock('./operations', async (importOriginal) => ({
  ...(await importOriginal<typeof Operations>()),
  ...engine,
  hasEngineEdits: () => false,
}));
const text = vi.hoisted(() => ({ runsOver: vi.fn(), writeTextEdit: vi.fn(), findParagraph: vi.fn() }));
vi.mock('pdf-ui/text-edit', () => text);
vi.mock('./features/save/document-ready', () => ({ documentReady: async () => {} }));
vi.mock('./lazy-ops', () => ({
  addAttachments: async () => ({ ...outcome, added: ['a.txt'] }),
  removeAttachments: async () => ({ ...outcome, removed: ['a.txt'], missing: [] }),
  applyLayerWrite: async () => outcome,
  fillFormFields: async () => outcome,
}));
vi.mock('pdf-core/ops/annotations', async (importOriginal) => ({
  ...(await importOriginal<typeof Annotations>()),
  readAnnotations: async () => [],
}));
vi.mock('pdf-core/ops/annotation-transform', async (importOriginal) => ({
  ...(await importOriginal<typeof AnnotationTransform>()),
  transformPdfAnnotations: async () => outcome,
}));

let world: MarksWorld;
let session: SessionStore;
let tab: SessionTab;
let scroller: HTMLElement;
let viewer: Pick<ViewerApi, 'pageRect' | 'goToPage'>;
const goToPage = vi.fn();
const front = () => session.active as SessionTab;
/** The steps in the document's history, by what each is called. */
const steps = () => front().journal.entries.map(({ labelKey }) => labelKey as string);
const typed = () => textToolStore.get().edit?.draft.text;
const said = () => toastStore.get().toast?.text;

/** What the real function does last: the version that was written to must still be the document's. */
async function land({ tab: from }: { tab: SessionTab }, labelKey: string, signal?: AbortSignal) {
  // An engine is at work for a while.
  await tick();
  if (signal?.aborted) throw new ToolError('aborted', { engine: 'model' });
  if (front().id !== from.id || front().working.id !== from.working.id)
    throw new ToolError('document-changed', { engine: 'model' });
  session.applyOperation({
    tabId: from.id,
    bytes: new Uint8Array([steps().length]),
    pageCount: 2,
    labelKey: labelKey as never,
    engine: 'mupdf',
    steps: [],
    overlays: from.working.overlays ?? null,
  });
  return shown();
}

/** A handle for the version on screen, which the viewer shows. */
function shown(): PdfDocumentHandle {
  const handle = fakeHandle();
  viewerChanged({ ...viewer, document: handle } as unknown as ViewerApi);
  return handle;
}

const pages = () => ({
  session,
  t,
  selectedPages: { current: [0] },
  currentPage: { current: 0 },
  setProgress: vi.fn(),
  holdEngineValues: vi.fn(),
  orphanSweepInFlight: () => null,
  settleNativeEditors: () => false,
  sweepOrphanAnnotations: async () => {},
  checkpointEngineValues: async () => false,
});
const attachments = () =>
  createAttachmentActions({
    session,
    t,
    applyWriterOutcome: (write, result, label) => applyWriterOutcome(world.host, write, result, label),
  });
const madeFrom = () => ({ tabId: tab.id, workingId: front().working.id });

interface Writer {
  readonly run: () => unknown;
  /** What its step is called in the history. */
  readonly step: string;
  /** The result was made from the document as it was, so typed text cannot go in before it. */
  readonly fromResult?: true;
}

/** Every function that writes the document, as `file function`. */
const WRITERS: Readonly<Record<string, Writer>> = {
  'features/annotations/orphans.ts materializeOrphanAnnotations': {
    run: () => sweepOrphanAnnotations({ session, t, viewer: { current: null } }),
    step: 'ann.engineEdit',
  },
  'features/attachments/attachments.ts addToDocument': {
    run: () => attachments().addToDocument([new File(['a'], 'a.txt')]),
    step: 'props.attach.added',
  },
  'features/attachments/attachments.ts removeFromDocument': {
    run: () => attachments().removeFromDocument('a.txt'),
    step: 'props.attach.removed',
  },
  'features/dialogs/dialog-actions.ts replaceDocument': {
    run: () => {
      const spec = { id: 'compress', titleKey: 'op.compress.title', resultKind: 'replace' };
      operationDialogOpened(
        { ...madeFrom(), name: 'a.pdf', pageCount: 2, bytes: new Uint8Array([1]) },
        spec as never,
      );
      return createDialogRuns({
        session,
        t,
        openProducedTab: vi.fn(),
        dialogContext: null,
        lockedTabs: new Map(),
      }).dialogResult({ files: [{ name: 'a.pdf', bytes: outcome.bytes, mime: '' }], report } as never);
    },
    step: 'op.compress.title',
    fromResult: true,
  },
  'features/forms/form-actions.ts fillField': {
    run: () => fillField('Name', 'Ada', { store: session, t }),
    step: 'form.note.filled',
  },
  'features/forms/form-actions.ts saveXfaForm': {
    run: () => {
      xfaFormOpened({ tab: front(), bytes: new Uint8Array([1]) });
      return saveXfaForm({ ...outcome, changed: 1 } as never, { store: session, t }).catch(() => undefined);
    },
    step: 'xfa.note.dataSaved',
    fromResult: true,
  },
  'features/marks/file-annotation.ts writeFileAnnotation': {
    run: () => writeFileAnnotation(world.host, { key: 'sig.placed' }, async () => outcome as never, 'done'),
    step: 'sig.placed',
  },
  'features/marks/remove-targets.ts removeTargets': {
    run: () => removeTargets(world.host, [existingTarget('e1').key]),
    step: 'ann.remove',
  },
  'features/marks/transform-targets.ts transformTargets': {
    run: () => transformTargets(world.host, [existingTarget('e1').key], { dx: 5, dy: 0, rotation: 0 }),
    step: 'ann.transform',
  },
  'features/marks/writer.ts applyWriterOutcome': {
    run: () => writeLayers(world.host, { order: ['a'] } as never),
    step: 'panel.layers',
  },
  'features/pages/page-actions.ts runPageAction': {
    run: () => runPageAction(pages(), { kind: 'rotate', direction: 'right' }),
    step: 'pages.rotated',
  },
  'features/pages/page-actions.ts stepHistory': {
    run: () => stepHistoryNow(pages(), 'undo'),
    step: 'undone',
  },
  'features/results/results-actions.ts applyAccessibility': {
    run: () =>
      createResultsActions({ session, t } as never).applyAccessibility(
        { bytes: outcome.bytes, notes: [], steps: [] },
        front().working.id,
      ),
    step: 'a11y.applied',
    fromResult: true,
  },
  'features/selection/text-edit-actions.ts write': {
    run: () => applyTextEdit({ session, t }),
    step: 'textedit.title',
  },
};
const others = Object.entries(WRITERS).filter(([name]) => !name.includes('text-edit-actions'));
const settling = others.filter(([, writer]) => writer.fromResult === undefined);
const results = others.filter(([, writer]) => writer.fromResult === true);

/** Everything the run set off is over. */
const over = async () => {
  for (let turn = 0; turn < 12; turn += 1) await tick();
  expect(isBusy()).toBe(false);
};
function type(words = 'New words') {
  selectTool('text');
  paragraphOpened(openEdit(front(), words));
}

beforeEach(() => {
  vi.clearAllMocks();
  world = marksWorld();
  ({ session, tab } = world);
  // The reader has scrolled past both pages.
  scroller = document.body.appendChild(document.createElement('div'));
  scroller.dataset.pageScroller = '';
  scroller.getBoundingClientRect = () => new DOMRect(0, 0, 900, 600);
  const pageRect = (page: number) => ({ x: 0, y: -2000 + page * 800, width: 600, height: 800 });
  viewer = { pageRect, goToPage };
  viewerChanged({ ...viewer, document: world.handle } as unknown as ViewerApi);
  existingAnnotationsRead([]);
  toastStore.set(initialToastState());
  dialogsStore.set(initialDialogsState());
  textToolStore.set(initialTextToolState());
  text.runsOver.mockReturnValue(false);
  text.findParagraph.mockImplementation(async (_bytes, target) => target);
  text.writeTextEdit.mockResolvedValue({ ...outcome, lines: 1 });
  engine.materializeBase.mockResolvedValue(new Uint8Array([1]));
  engine.removeMarkTargets.mockResolvedValue({ ...outcome, ...report });
  engine.applyProducedBytes.mockImplementation((context, _bytes, _count, label, _engine, _steps, operation) =>
    land(context, label.key, operation?.signal),
  );
  engine.applyPageAction.mockImplementation(async (context, _pages, _action, operation) => ({
    handle: await land(context, 'pages.rotated', operation.signal),
    lost: [],
  }));
  engine.applyHistoryStep.mockImplementation(async (context, _direction, operation) => ({
    handle: await land(context, 'undone', operation.signal),
    entry: { labelKey: 'textedit.title' },
  }));
});
afterEach(() => {
  scroller.remove();
  openText.current = null;
  keepOpenText(tab.id, null);
  dropHandle(tab.id);
});

/** The calls in the web app's own source that write a document, and the function each stands in. */
function writersInSource(): string[] {
  const root = import.meta.dirname;
  const found = new Set<string>();
  for (const entry of readdirSync(root, { recursive: true, encoding: 'utf8' })) {
    const file = entry.replaceAll('\\', '/');
    if (!/\.tsx?$/.test(file) || /\.(test|fixtures)\.|-fixtures\./.test(file)) continue;
    const source = readFileSync(`${root}/${file}`, 'utf8');
    if (!/applyProducedBytes|applyPageAction|applyHistoryStep|applyOperation|as WriteContext/.test(source))
      continue;
    const visit = (node: ts.Node, name: string): void => {
      const inside = ts.isFunctionDeclaration(node) && node.name !== undefined ? node.name.text : name;
      if (ts.isCallExpression(node)) {
        const called = ts.isPropertyAccessExpression(node.expression)
          ? node.expression.name.text
          : ts.isIdentifier(node.expression)
            ? node.expression.text
            : '';
        if (/^apply(ProducedBytes|PageAction|HistoryStep|Operation)$/.test(called))
          found.add(`${file} ${inside}`);
      }
      // A write context made by hand is a way past the gate.
      if (ts.isAsExpression(node) && node.type.getText() === 'WriteContext') found.add(`${file} ${inside}`);
      ts.forEachChild(node, (child) => visit(child, inside));
    };
    visit(ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true), '');
  }
  return [...found].filter((name) => !name.startsWith('operations.ts ')).sort();
}

describe('every function that writes the document', () => {
  it('is run here', () => {
    // `writeDocument` hands the context of a write to all of them.
    expect(writersInSource()).toEqual(
      [...Object.keys(WRITERS), 'features/core/write-document.ts runWrite'].sort(),
    );
  });

  it.each(settling)('%s: a typed paragraph is written first, and then it goes on', async (_name, writer) => {
    const before = steps();
    type();
    writer.run();
    await over();
    expect(steps().slice(before.length)).toEqual(['textedit.title', writer.step]);
    expect(textToolStore.get()).toMatchObject({ edit: null, waiting: {} });
  });

  it.each(settling)('%s: nothing is written while the paragraph is refused', async (_name, writer) => {
    text.writeTextEdit.mockRejectedValue(new ToolError('text-overflow', { engine: 'pdf-text-engine' }));
    const before = steps();
    type();
    writer.run();
    await over();
    expect(steps()).toEqual(before);
    expect(typed()).toBe('New words');
    expect(said()).toContain(t('error.text-overflow.message'));
    expect(goToPage).toHaveBeenCalledWith(0);
  });

  it.each(others)('%s: nothing is written while a text box is refused', async (_name, writer) => {
    keepOpenText(tab.id, {
      text: '→',
      pageIndex: 1,
      x: 1,
      y: 1,
      width: 9,
      refused: { chars: '→', below: 9 },
    });
    openText.current = { commit: () => false };
    const before = steps();
    writer.run();
    await over();
    expect(steps()).toEqual(before);
    expect(openTextOf(tab.id)?.text).toBe('→');
    expect(said()).toBe(t('ann.freetext.unfinished'));
    expect(goToPage).toHaveBeenCalledWith(1);
  });

  it.each(results)('%s: waits while a paragraph is typed that it was made without', async (_name, writer) => {
    const before = steps();
    type();
    writer.run();
    await over();
    expect(steps()).toEqual(before);
    expect(typed()).toBe('New words');
    expect(said()).toBe(t('text.unfinished'));

    // Without words of its own the paragraph stops nothing.
    type('Old words');
    writer.run();
    await over();
    expect(steps().slice(before.length)).toEqual([writer.step]);
  });

  it.each(settling.filter(([, { step }]) => step !== 'undone'))(
    '%s: is made again when a form value comes in meanwhile',
    async (_name, writer) => {
      const before = steps();
      let once = () => {
        once = () => {};
        session.setOverlays(tab.id, { engineValues: 'Ada' } as unknown as JsonValue, 'ann.engineEdit');
      };
      for (const work of [engine.applyProducedBytes, engine.applyPageAction]) {
        const real = work.getMockImplementation() as (...args: unknown[]) => unknown;
        work.mockImplementation((...args: unknown[]) => {
          once();
          return real(...args);
        });
      }
      writer.run();
      await over();
      expect(steps().slice(before.length)).toEqual(['ann.engineEdit', writer.step]);
    },
  );

  it.each(settling)('%s: is refused, and stops nothing, while an operation runs', async (_name, writer) => {
    const running = beginOperation();
    const before = steps();
    writer.run();
    await tick();
    expect(steps()).toEqual(before);
    expect(coreStore.get().operation).toBe(running);
    expect(running?.signal.aborted).toBe(false);
  });
});

describe('what was asked for in one document', () => {
  it('does not happen in another that came to the front while the text was written', async () => {
    type();
    const writing = deferred<unknown>();
    text.writeTextEdit.mockReturnValue(writing.promise);
    runPageAction(pages(), { kind: 'rotate', direction: 'right' });
    await vi.waitFor(() => expect(text.writeTextEdit).toHaveBeenCalled());
    const second = session.openDocument({
      name: 'b.pdf',
      bytes: new Uint8Array([2]),
      sha256: 'b',
      pageCount: 1,
    });
    adoptHandle(second.id, fakeHandle());
    writing.resolve({ ...outcome, lines: 1 });
    await over();
    expect(engine.applyPageAction).not.toHaveBeenCalled();
    expect(second.id).toBe(front().id);
    expect(workingBytesKey(front())).toBe('source');
    dropHandle(second.id);
  });
});
