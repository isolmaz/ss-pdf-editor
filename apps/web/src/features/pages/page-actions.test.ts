// @vitest-environment happy-dom
/**
 * What the user does to a document's pages and history. The session is the real
 * `SessionStore` and the core store is the real one; the only fakes are the engine handles (a
 * handle is a pdf.js worker) and the two operations that would drive them, so every assertion is
 * about the exact calls the handlers make into the session, the operations and the shell.
 */

import { act, cleanup, renderHook } from '@testing-library/react';
import type { PdfDocumentHandle } from 'pdf-core/engines/pdfjs-handle';
import type { EngineValuesDraft, JsonValue } from 'pdf-model';
import { draftFor, SessionStore } from 'pdf-model';
import { createTranslator, ToolError } from 'pdf-shared';
import type { ViewerApi } from 'pdf-ui/viewer';
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';
import type * as Operations from '../../operations';
import { applyHistoryStep, applyPageAction } from '../../operations';
import {
  beginOperation,
  cancelOperation,
  coreStore,
  initialCoreState,
  isBusy,
  operationRunning,
  setBusy,
} from '../core/core-store';
import { adoptHandle, dropHandle, handleFor } from '../core/handles';
import { panelStepsChanged } from '../core/panel-steps';
import { clearToasts, initialToastState, toastStore } from '../core/toast-store';
import { initialOpenState, lockTab, openStore } from '../open/open-store';
import { viewerChanged } from '../save/save-store';
import {
  type ActionHost,
  type PressHost,
  runPageAction,
  stepHistory,
  stepHistoryNow,
  usePageActions,
} from './page-actions';

vi.mock('../../operations', async (importOriginal) => ({
  ...(await importOriginal<typeof Operations>()),
  applyPageAction: vi.fn(),
  applyHistoryStep: vi.fn(),
}));

const { applyHistoryStep: actualApplyHistoryStep } =
  await vi.importActual<typeof Operations>('../../operations');

const t = createTranslator('en');
const pageAction = vi.mocked(applyPageAction);
const historyStep = vi.mocked(applyHistoryStep);

function fakeHandle(pageCount = 3): PdfDocumentHandle {
  return { pageCount, destroy: vi.fn(async () => undefined) } as unknown as PdfDocumentHandle;
}

/** A promise the test settles by hand. */
function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

/** One macrotask: every microtask the code under test queued has run. */
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/**
 * Wait for the history chain to drain: every step the tests queue settles on mocked promises,
 * so a few macrotasks run every link of the chain.
 */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 5; turn += 1) await tick();
}

/** The message on screen. */
const said = () => toastStore.get().toast?.text ?? null;

let session: SessionStore;
let tabId: string;
let handle: PdfDocumentHandle;
const opened: string[] = [];

function openTab(name = 'doc.pdf', pageCount = 3): { id: string; handle: PdfDocumentHandle } {
  const tab = session.openDocument({ name, bytes: new Uint8Array([1]), sha256: name, pageCount });
  const made = fakeHandle(pageCount);
  adoptHandle(tab.id, made);
  opened.push(tab.id);
  return { id: tab.id, handle: made };
}

type ActionMocks = ActionHost & {
  readonly setProgress: Mock;
};

function actionHost(overrides: Partial<ActionHost> = {}): ActionMocks {
  return {
    session,
    t,
    selectedPages: { current: [] },
    currentPage: { current: 0 },
    setProgress: vi.fn(),
    ...overrides,
  } as ActionMocks;
}

function pressHost(
  target: SessionStore,
  options: {
    sweep?: Promise<void> | null;
    settle?: boolean;
    checkpoint?: () => Promise<boolean>;
    cancel?: { current: AbortController | null };
  } = {},
) {
  if (options.cancel?.current) coreStore.set({ operation: options.cancel.current });
  const setCurrentPage = vi.fn();
  const sweepOrphanAnnotations = vi.fn(async () => undefined);
  const settleNativeEditors = vi.fn(() => options.settle ?? false);
  const checkpointEngineValues = vi.fn(options.checkpoint ?? (async () => true));
  const held = new Map<string, EngineValuesDraft>();
  const host: PressHost = {
    session: target,
    t,
    holdEngineValues: (tabId, values) => {
      if (values === undefined) held.delete(tabId);
      else held.set(tabId, values);
    },
    orphanSweepInFlight: () => options.sweep ?? null,
    setCurrentPage,
    settleNativeEditors,
    sweepOrphanAnnotations,
    checkpointEngineValues,
  };
  return Object.assign(host, {
    held,
    mocks: { setCurrentPage, sweepOrphanAnnotations },
  });
}

/** Two journalled steps with the cursor between them: a press in either direction has a step to take. */
function giveHistory(): void {
  session.setOverlays(tabId, { marks: ['a'] } as unknown as JsonValue, 'ann.engineEdit');
  session.setOverlays(tabId, { marks: ['a', 'b'] } as unknown as JsonValue, 'ann.engineEdit');
  session.undo(tabId);
}

beforeEach(() => {
  coreStore.set(initialCoreState());
  clearToasts();
  toastStore.set(initialToastState());
  openStore.set(initialOpenState());
  session = new SessionStore();
  ({ id: tabId, handle } = openTab());
  viewerChanged({ document: handle } as unknown as ViewerApi);
  pageAction.mockReset();
  historyStep.mockReset();
  panelStepsChanged(null);
});

afterEach(async () => {
  cleanup();
  await settle();
  for (const id of opened.splice(0)) dropHandle(id);
});

describe('runPageAction', () => {
  it('rotates the page on screen when nothing is selected, and says what happened', async () => {
    const next = fakeHandle();
    pageAction.mockResolvedValue({ handle: next, lost: [] });
    const host = actionHost({ currentPage: { current: 2 } });

    runPageAction(host, { kind: 'rotate', direction: 'right' });

    expect(isBusy()).toBe(true);
    expect(coreStore.get().operation).toBeInstanceOf(AbortController);
    expect(host.setProgress).toHaveBeenNthCalledWith(1, {
      phase: 'pages',
      labelKey: 'op.step.pages',
      total: 1,
      done: 0,
    });
    await vi.waitFor(() => expect(isBusy()).toBe(false));
    const [context, selection, action, operation] = pageAction.mock.calls[0] ?? [];
    expect(context).toMatchObject({ store: session, handle });
    expect(context?.tab.id).toBe(tabId);
    expect(selection).toEqual([2]);
    expect(action).toEqual({ kind: 'rotate', direction: 'right' });
    expect(operation?.signal.aborted).toBe(false);
    expect(operation?.onProgress).toBe(host.setProgress);
    expect(handleFor(tabId)).toBe(next);
    expect(said()).toBe(t('pages.rotate.done', { count: 1 }));
    expect(host.setProgress).toHaveBeenLastCalledWith(null);
    expect(operationRunning()).toBe(false);
  });

  it('acts on the page panel’s selection, and a control that names its pages wins over it', async () => {
    pageAction.mockResolvedValue({ handle: fakeHandle(), lost: [] });
    const host = actionHost({ selectedPages: { current: [0, 1] } });

    runPageAction(host, { kind: 'delete' });
    await vi.waitFor(() => expect(isBusy()).toBe(false));
    // The viewer shows the version the first action produced.
    viewerChanged({ document: handleFor(tabId) } as unknown as ViewerApi);
    runPageAction(host, { kind: 'rotate', direction: 'left', pages: [2] });
    await vi.waitFor(() => expect(pageAction).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(isBusy()).toBe(false));

    expect(pageAction.mock.calls.map((call) => call[1])).toEqual([[0, 1], [2]]);
    expect(said()).toBe(t('pages.rotate.done', { count: 1 }));
  });

  it('offers to undo the step it made, in the document it made it in', async () => {
    const running = deferred<Operations.AppliedPageAction | null>();
    pageAction.mockReturnValue(running.promise);

    runPageAction(actionHost(), { kind: 'move', toIndex: 0 });
    session.setOverlays(tabId, { marks: ['a'] } as unknown as JsonValue, 'ann.engineEdit');
    openTab('other.pdf');
    running.resolve({ handle: fakeHandle(), lost: [] });
    await vi.waitFor(() => expect(isBusy()).toBe(false));

    const entries = session.getSnapshot().tabs.find((tab) => tab.id === tabId)?.journal.entries ?? [];
    expect(entries).toHaveLength(1);
    expect(toastStore.get().toast).toMatchObject({
      kind: 'change',
      step: { tabId, entryId: entries[0]?.id },
    });
  });

  it('clears the selection once its pages are deleted, and keeps it for every other action', async () => {
    pageAction.mockImplementation(async () => ({ handle: fakeHandle(), lost: [] }));
    const act = async (kind: 'rotate' | 'delete') => {
      runPageAction(
        actionHost({ selectedPages: { current: [0, 1] } }),
        kind === 'delete' ? { kind } : { kind, direction: 'left' },
      );
      await vi.waitFor(() => expect(isBusy()).toBe(false));
      viewerChanged({ document: handleFor(tabId) } as unknown as ViewerApi);
      return openStore.get().selectedPages;
    };
    openStore.set({ selectedPages: [0, 1] });
    expect(await act('rotate')).toEqual([0, 1]);
    expect(await act('delete')).toEqual([]);
  });

  it('selects moved pages at their new place once the move has run, not before', async () => {
    const running = deferred<Operations.AppliedPageAction | null>();
    pageAction.mockReturnValue(running.promise);
    openStore.set({ selectedPages: [1, 2] });

    runPageAction(actionHost(), { kind: 'move', toIndex: 0, pages: [1, 2] });
    await tick();
    expect(openStore.get().selectedPages).toEqual([1, 2]);
    running.resolve({ handle: fakeHandle(), lost: [] });
    await vi.waitFor(() => expect(isBusy()).toBe(false));
    expect(openStore.get().selectedPages).toEqual([0, 1]);
  });

  it('leaves the selection alone when a move changed nothing or its document is no longer in front', async () => {
    openStore.set({ selectedPages: [2] });
    pageAction.mockResolvedValue(null);
    runPageAction(actionHost(), { kind: 'move', toIndex: 0, pages: [2] });
    await vi.waitFor(() => expect(isBusy()).toBe(false));
    expect(openStore.get().selectedPages).toEqual([2]);

    const running = deferred<Operations.AppliedPageAction | null>();
    pageAction.mockReturnValue(running.promise);
    runPageAction(actionHost(), { kind: 'move', toIndex: 0, pages: [2] });
    openTab('other.pdf');
    running.resolve({ handle: fakeHandle(), lost: [] });
    await vi.waitFor(() => expect(isBusy()).toBe(false));
    expect(openStore.get().selectedPages).toEqual([2]);
  });

  it('says so when the action changed nothing, and keeps the handle', async () => {
    pageAction.mockResolvedValue(null);
    const host = actionHost();

    runPageAction(host, { kind: 'delete' });
    await vi.waitFor(() => expect(isBusy()).toBe(false));

    expect(said()).toBe(t('op.result.noChangePages'));
    expect(handleFor(tabId)).toBe(handle);
  });

  it('says what the document could not keep after the action', async () => {
    pageAction.mockResolvedValue({
      handle: fakeHandle(),
      lost: [{ kind: 'lost', key: 'op.note.compose.catalog' }],
    });

    runPageAction(actionHost(), { kind: 'delete' });
    await vi.waitFor(() => expect(isBusy()).toBe(false));

    const done = t('pages.delete.done', { count: 1 });
    expect(said()).toBe(`${done} ${t('op.note.compose.catalog')}`);
  });

  it('reports a tool error in the tool’s own words and releases the document', async () => {
    const error = new ToolError('no-text', { engine: 'model' });
    pageAction.mockRejectedValue(error);
    const host = actionHost();

    runPageAction(host, { kind: 'delete' });
    await vi.waitFor(() => expect(isBusy()).toBe(false));

    expect(said()).toBe(`${t(error.messageKey)} ${t(error.hintKey)}`);
    expect(operationRunning()).toBe(false);
    expect(host.setProgress).toHaveBeenLastCalledWith(null);
  });

  it('says nothing more about an action the user stopped, and releases the document', async () => {
    pageAction.mockRejectedValue(new ToolError('aborted', { engine: 'model' }));

    runPageAction(actionHost(), { kind: 'delete' });
    await vi.waitFor(() => expect(isBusy()).toBe(false));

    expect(said()).toBeNull();
    expect(operationRunning()).toBe(false);
  });

  it('reports anything else as an internal error', async () => {
    pageAction.mockRejectedValue(new TypeError('sendWithPromise'));
    const host = actionHost();
    const internal = new ToolError('internal', { engine: 'model' });

    runPageAction(host, { kind: 'delete' });
    await vi.waitFor(() => expect(isBusy()).toBe(false));

    expect(said()).toBe(`${t(internal.messageKey)} ${t(internal.hintKey)}`);
  });

  it('keeps the document until the action is over', async () => {
    const running = deferred<Operations.AppliedPageAction | null>();
    pageAction.mockReturnValue(running.promise);
    const host = actionHost();

    runPageAction(host, { kind: 'delete' });
    expect(beginOperation()).toBeNull();
    running.resolve(null);
    await vi.waitFor(() => expect(said()).toBe(t('op.result.noChangePages')));

    await vi.waitFor(() => expect(isBusy()).toBe(false));
    expect(coreStore.get().operation).toBeNull();
    expect(host.setProgress).toHaveBeenLastCalledWith(null);
  });

  it('says a protected document is read-only, not that it is busy', () => {
    lockTab(tabId, 'pw');
    setBusy(true);
    const host = actionHost();

    runPageAction(host, { kind: 'delete' });

    expect(said()).toBe(t('locked.banner'));
    expect(host.setProgress).not.toHaveBeenCalled();
    expect(pageAction).not.toHaveBeenCalled();
  });

  it('does nothing with no document or with no engine handle', () => {
    const closed = actionHost({ session: new SessionStore() });
    runPageAction(closed, { kind: 'delete' });

    dropHandle(tabId);
    const noHandle = actionHost();
    runPageAction(noHandle, { kind: 'delete' });
    adoptHandle(tabId, handle);

    for (const host of [closed, noHandle]) {
      expect(said()).not.toBe(t('op.busy'));
      expect(host.setProgress).not.toHaveBeenCalled();
    }
    expect(pageAction).not.toHaveBeenCalled();
  });

  it('refuses out loud while an operation already holds a controller', () => {
    coreStore.set({ operation: new AbortController() });
    const host = actionHost();

    runPageAction(host, { kind: 'delete' });

    expect(said()).toBe(t('op.busy'));
    expect(pageAction).not.toHaveBeenCalled();
  });

  it('refuses out loud while the document is busy', () => {
    setBusy(true);
    const host = actionHost();

    runPageAction(host, { kind: 'delete' });

    expect(said()).toBe(t('op.busy'));
    expect(pageAction).not.toHaveBeenCalled();
    expect(operationRunning()).toBe(false);
  });
});

describe('stepHistory', () => {
  const entry = { labelKey: 'pages.rotate.done', labelParams: { count: 1 } };
  beforeEach(giveHistory);

  it('undoes a mark-only step without replacing the live handle', async () => {
    historyStep.mockResolvedValue({ handle, entry } as never);
    const host = pressHost(session);

    await stepHistory(host, 'undo');

    const [context, direction, operation] = historyStep.mock.calls[0] ?? [];
    expect(context).toMatchObject({ store: session, handle });
    expect(direction).toBe('undo');
    expect(operation?.signal.aborted).toBe(false);
    expect(handleFor(tabId)).toBe(handle);
    expect(said()).toBe(t('op.undo.done', { label: t('pages.rotate.done', { count: 1 }) }));
    expect(isBusy()).toBe(false);
    expect(operationRunning()).toBe(false);
  });

  it('mounts the bytes a byte step restored: new handle, carried engine values, clamped page', async () => {
    const restored = fakeHandle(2);
    const values = { fields: { city: 'Ankara' } };
    session.setOverlays(
      tabId,
      { annotations: [], measures: [], redactions: [], engineValues: values } as unknown as JsonValue,
      'ann.engineEdit',
    );
    historyStep.mockResolvedValue({ handle: restored, entry } as never);
    const host = pressHost(session);

    await stepHistory(host, 'undo');

    expect(host.held.get(tabId)).toEqual(values);
    expect(handleFor(tabId)).toBe(restored);
    const update = host.mocks.setCurrentPage.mock.calls[0]?.[0] as (page: number) => number;
    expect([update(0), update(1), update(5)]).toEqual([0, 1, 1]);
    expect(said()).toBe(t('op.undo.done', { label: t('pages.rotate.done', { count: 1 }) }));
  });

  it('forgets the carried values when the restored step has none', async () => {
    historyStep.mockResolvedValue({ handle: fakeHandle(), entry } as never);
    const host = pressHost(session);
    host.held.set(tabId, { stale: true } as never);

    await stepHistory(host, 'undo');

    expect(host.held.has(tabId)).toBe(false);
  });

  it('says so when the step is there but the session no longer holds its data', async () => {
    const earlier = new SessionStore();
    const original = earlier.openDocument({
      name: 'doc.pdf',
      bytes: new Uint8Array([1]),
      sha256: 'a',
      pageCount: 1,
    });
    for (const byte of [2, 3]) {
      earlier.applyOperation({
        tabId: original.id,
        bytes: new Uint8Array([byte]),
        pageCount: 1,
        labelKey: 'ann.engineEdit',
        engine: 'mupdf',
        steps: [],
        overlays: null,
      });
    }
    const journal = earlier.getSnapshot().tabs[0]?.journal;
    const restored = draftFor({
      id: tabId,
      name: 'doc.pdf',
      pageCount: 1,
      size: 1,
      dirty: true,
      sourceKey: 'src-a',
      journal: journal?.entries ?? [],
      now: 1,
    });
    session.restoreHistory(tabId, restored, []);
    historyStep.mockImplementation(actualApplyHistoryStep);

    await stepHistory(pressHost(session), 'undo');

    expect(historyStep).toHaveBeenCalledOnce();
    expect(said()).toBe(t('op.undo.unavailable'));
    expect(isBusy()).toBe(false);
  });

  it.each(['undo', 'redo'] as const)(
    'does nothing, and says nothing, when there is no step left to %s',
    async (direction) => {
      // The cursor sits between two steps; moving it once that way leaves none on that side.
      session[direction](tabId);
      historyStep.mockImplementation(actualApplyHistoryStep);

      await stepHistory(pressHost(session), direction);

      expect(said()).toBeNull();
      expect(historyStep).not.toHaveBeenCalled();
      expect(isBusy()).toBe(false);
      expect(operationRunning()).toBe(false);
    },
  );

  it('keeps quiet about nothing to step to when the user already left the tab', async () => {
    const answer = deferred<null>();
    historyStep.mockReturnValue(answer.promise);
    const run = stepHistory(pressHost(session), 'undo');
    openTab('other.pdf');
    answer.resolve(null);
    await run;

    expect(said()).toBeNull();
  });

  it('reports a failure in the tool’s words, and releases the document', async () => {
    const error = new ToolError('no-text', { engine: 'model' });
    historyStep.mockRejectedValue(error);
    const host = pressHost(session);

    await stepHistory(host, 'undo');

    expect(said()).toBe(`${t(error.messageKey)} ${t(error.hintKey)}`);
    expect(isBusy()).toBe(false);
    expect(operationRunning()).toBe(false);
  });

  it('says nothing for a failure on a tab the user left, or one the user cancelled', async () => {
    const left = deferred<never>();
    historyStep.mockReturnValueOnce(left.promise);
    const leaving = stepHistory(pressHost(session), 'undo');
    openTab('other.pdf');
    left.reject(new Error('gone'));
    await leaving;
    expect(said()).toBeNull();

    session.setActive(tabId);
    const cancelled = deferred<never>();
    historyStep.mockReturnValueOnce(cancelled.promise);
    const host = pressHost(session);
    const cancelling = stepHistory(host, 'undo');
    cancelOperation();
    cancelled.reject(new ToolError('aborted', { engine: 'model' }));
    await cancelling;
    expect(said()).toBeNull();
  });

  it('leaves the document to a newer operation that took it while the step ran', async () => {
    const answer = deferred<null>();
    historyStep.mockReturnValue(answer.promise);
    const host = pressHost(session);
    const run = stepHistory(host, 'undo');
    const newer = new AbortController();
    coreStore.set({ operation: newer });
    answer.resolve(null);
    await run;

    expect(coreStore.get().operation).toBe(newer);
    expect(isBusy()).toBe(true);
  });

  it('does nothing with no document or no handle, and refuses while an operation holds a controller', async () => {
    await stepHistory(pressHost(new SessionStore()), 'undo');
    dropHandle(tabId);
    await stepHistory(pressHost(session), 'undo');
    adoptHandle(tabId, handle);
    expect(said()).toBeNull();
    const held = pressHost(session, { cancel: { current: new AbortController() } });
    await stepHistory(held, 'undo');

    expect(historyStep).not.toHaveBeenCalled();
    expect(said()).toBe(t('op.busy'));
  });

  it('refuses out loud while the document is busy', async () => {
    setBusy(true);
    const host = pressHost(session);

    await stepHistory(host, 'undo');

    expect(said()).toBe(t('op.busy'));
    expect(historyStep).not.toHaveBeenCalled();
  });
});

describe('stepHistoryNow', () => {
  const entry = { labelKey: 'pages.rotate.done', labelParams: { count: 1 } };
  beforeEach(giveHistory);

  it('declines the key with no document, with nothing said', () => {
    const host = pressHost(new SessionStore());

    expect(stepHistoryNow(host, 'undo')).toBe(false);
    dropHandle(tabId);
    expect(stepHistoryNow(pressHost(session), 'undo')).toBe(false);
    adoptHandle(tabId, handle);

    expect(said()).not.toBe(t('op.busy'));
    expect(said()).toBeNull();
  });

  it('steps the edits of an open panel first, and the document once there are none', async () => {
    historyStep.mockImplementation(actualApplyHistoryStep);
    const cursor = () => session.active?.journal.cursor;
    const before = cursor() ?? 0;
    const undo = vi.fn();
    panelStepsChanged({ pending: true, undo, redo: null });
    expect(stepHistoryNow(pressHost(session), 'undo')).toBe(true);
    await settle();
    expect(undo).toHaveBeenCalledOnce();
    expect(cursor()).toBe(before);

    panelStepsChanged(null);
    expect(stepHistoryNow(pressHost(session), 'undo')).toBe(true);
    await vi.waitFor(() => expect(cursor()).toBe(before - 1));
    expect(undo).toHaveBeenCalledOnce();
  });

  it('declines and refuses while an operation is running', () => {
    setBusy(true);
    const host = pressHost(session);

    expect(stepHistoryNow(host, 'undo')).toBe(false);
    expect(said()).toBe(t('op.busy'));
    expect(host.checkpointEngineValues).not.toHaveBeenCalled();
  });

  it('checkpoints the engine, then steps, in that order', async () => {
    const order: string[] = [];
    historyStep.mockImplementation(async () => {
      order.push('step');
      return { handle, entry } as never;
    });
    const host = pressHost(session, {
      checkpoint: async () => {
        order.push('checkpoint');
        return true;
      },
    });

    expect(stepHistoryNow(host, 'undo')).toBe(true);
    await settle();

    expect(order).toEqual(['checkpoint', 'step']);
    expect(host.sweepOrphanAnnotations).not.toHaveBeenCalled();
    expect(said()).toBe(t('op.undo.done', { label: t('pages.rotate.done', { count: 1 }) }));
  });

  it('sweeps the orphans the engine’s pending gesture left, before it steps', async () => {
    historyStep.mockResolvedValue({ handle, entry } as never);
    const host = pressHost(session, { settle: true });

    stepHistoryNow(host, 'redo');
    await settle();

    expect(host.sweepOrphanAnnotations).toHaveBeenCalledOnce();
    expect(historyStep.mock.calls[0]?.[1]).toBe('redo');
  });

  it('waits for a sweep in flight, and accepts the press even though the sweep holds the document', async () => {
    const sweep = deferred();
    historyStep.mockResolvedValue({ handle, entry } as never);
    setBusy(true);
    const host = pressHost(session, { sweep: sweep.promise });

    expect(stepHistoryNow(host, 'undo')).toBe(true);
    await tick();
    expect(host.checkpointEngineValues).not.toHaveBeenCalled();

    setBusy(false);
    sweep.resolve();
    await settle();

    expect(host.checkpointEngineValues).toHaveBeenCalledOnce();
    expect(historyStep).toHaveBeenCalledOnce();
  });

  it('refuses when an operation took the document while the sweep was settling', async () => {
    const sweep = deferred();
    const host = pressHost(session, { sweep: sweep.promise });

    stepHistoryNow(host, 'undo');
    setBusy(true);
    sweep.resolve();
    await vi.waitFor(() => expect(said()).toBe(t('op.busy')));
    setBusy(false);
    await settle();

    expect(host.checkpointEngineValues).not.toHaveBeenCalled();
    expect(historyStep).not.toHaveBeenCalled();
  });

  it('refuses when a controller was registered while the sweep was settling', async () => {
    const sweep = deferred();
    const host = pressHost(session, { sweep: sweep.promise });

    stepHistoryNow(host, 'undo');
    coreStore.set({ operation: new AbortController() });
    sweep.resolve();
    await settle();

    expect(said()).toBe(t('op.busy'));
    expect(historyStep).not.toHaveBeenCalled();
  });

  it('drops the step when the user left the tab, or the handle was replaced, after the press', async () => {
    const host = pressHost(session);
    stepHistoryNow(host, 'undo');
    openTab('other.pdf');
    await settle();
    expect(host.checkpointEngineValues).not.toHaveBeenCalled();

    session.setActive(tabId);
    const sweep = deferred();
    const replaced = pressHost(session, { sweep: sweep.promise });
    stepHistoryNow(replaced, 'undo');
    await tick();
    adoptHandle(tabId, fakeHandle());
    sweep.resolve();
    await settle();
    expect(replaced.checkpointEngineValues).not.toHaveBeenCalled();

    adoptHandle(tabId, handle);
    const gone = pressHost(session);
    stepHistoryNow(gone, 'undo');
    dropHandle(tabId);
    await settle();
    expect(gone.checkpointEngineValues).not.toHaveBeenCalled();
    expect(historyStep).not.toHaveBeenCalled();
  });

  it('drops the step when the document moved while the engine was checkpointed', async () => {
    const checkpoint = deferred<boolean>();
    const host = pressHost(session, { checkpoint: () => checkpoint.promise });

    stepHistoryNow(host, 'undo');
    await vi.waitFor(() => expect(host.checkpointEngineValues).toHaveBeenCalledOnce());
    adoptHandle(tabId, fakeHandle());
    checkpoint.resolve(true);
    await settle();

    expect(historyStep).not.toHaveBeenCalled();
  });

  it('queues a second press behind the first instead of losing it', async () => {
    const first = deferred<boolean>();
    const calls: string[] = [];
    historyStep.mockImplementation(async (_context, direction) => {
      calls.push(direction);
      return { handle, entry } as never;
    });
    const host = pressHost(session, { checkpoint: () => first.promise });

    expect(stepHistoryNow(host, 'undo')).toBe(true);
    // The first is still in flight and holds nothing yet; a busy gate would refuse a lone press.
    setBusy(true);
    expect(stepHistoryNow(host, 'redo')).toBe(true);
    setBusy(false);
    expect(said()).not.toBe(t('op.busy'));
    first.resolve(true);
    await settle();

    expect(calls).toEqual(['undo', 'redo']);
  });

  it('reports a failure of the engine checkpoint in the tool’s words', async () => {
    const error = new ToolError('no-text', { engine: 'model' });
    const host = pressHost(session, { checkpoint: () => Promise.reject(error) });

    stepHistoryNow(host, 'undo');
    await settle();

    expect(said()).toBe(`${t(error.messageKey)} ${t(error.hintKey)}`);
    expect(historyStep).not.toHaveBeenCalled();
  });

  it('says nothing about a failure on a tab the user already left', async () => {
    const checkpoint = deferred<boolean>();
    const host = pressHost(session, { checkpoint: () => checkpoint.promise });

    stepHistoryNow(host, 'undo');
    await vi.waitFor(() => expect(host.checkpointEngineValues).toHaveBeenCalledOnce());
    openTab('other.pdf');
    checkpoint.reject(new Error('gone'));
    await settle();

    expect(said()).toBeNull();
  });
});

describe('usePageActions', () => {
  type HookHost = Parameters<typeof usePageActions>[0];
  function bound() {
    const host = pressHost(session);
    const actions = actionHost();
    const input = {
      ...host,
      selectedPages: actions.selectedPages,
      currentPage: { current: 1 },
      setProgress: actions.setProgress,
    } as HookHost;
    const rendered = renderHook((props: HookHost) => usePageActions(props), {
      initialProps: input,
    });
    return { host, actions, input, rendered };
  }

  it('runs a page action over the shell’s refs', async () => {
    pageAction.mockResolvedValue({ handle: fakeHandle(), lost: [] });
    const { actions, rendered } = bound();

    act(() => rendered.result.current.runPageAction({ kind: 'delete' }));
    await vi.waitFor(() => expect(isBusy()).toBe(false));

    expect(pageAction.mock.calls[0]?.[1]).toEqual([1]);
    expect(actions.setProgress).toHaveBeenCalledWith(null);
  });

  it('steps history, now and queued, through the same host', async () => {
    const entry = { labelKey: 'pages.rotate.done', labelParams: { count: 1 } };
    giveHistory();
    historyStep.mockResolvedValue({ handle, entry } as never);
    const { host, rendered } = bound();

    await act(() => rendered.result.current.stepHistory('undo'));
    expect(historyStep.mock.calls[0]?.[1]).toBe('undo');

    let pressed = false;
    act(() => {
      pressed = rendered.result.current.stepHistoryNow('redo');
    });
    await settle();
    expect(pressed).toBe(true);
    expect(historyStep.mock.calls[1]?.[1]).toBe('redo');
    expect(host.checkpointEngineValues).toHaveBeenCalledOnce();
  });

  it('keeps each handler’s identity while the host is unchanged, and renews it with the host', () => {
    const { input, rendered } = bound();
    const first = rendered.result.current;

    rendered.rerender({ ...input });
    expect(rendered.result.current.runPageAction).toBe(first.runPageAction);
    expect(rendered.result.current.stepHistory).toBe(first.stepHistory);
    expect(rendered.result.current.stepHistoryNow).toBe(first.stepHistoryNow);

    rendered.rerender({ ...input, t: createTranslator('en') });
    expect(rendered.result.current.runPageAction).not.toBe(first.runPageAction);
    expect(rendered.result.current.stepHistoryNow).not.toBe(first.stepHistoryNow);
  });
});
