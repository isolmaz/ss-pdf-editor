// @vitest-environment happy-dom
/**
 * What becomes of a produced result: the exact calls the accessibility, scanner and print
 * handlers make into the session, the tab opener, the busy gate and the status line.
 */

import type { PdfDocumentHandle } from 'pdf-core/engines/pdfjs-handle';
import { SessionStore, type SessionTab } from 'pdf-model';
import { ToolError, type Translator } from 'pdf-shared';
import type { ScannedDocument } from 'pdf-ui/scan';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cancelOperation, coreStore, initialCoreState, operationRunning, setBusy } from '../core/core-store';
import { adoptHandle, dropHandle, handleFor } from '../core/handles';
import { toastText } from '../core/toast.fixtures';
import { clearToasts } from '../core/toast-store';
import { createResultsActions } from './results-actions';
import { initialResultsState, openPrintDialog, openScanDialog, resultsStore } from './results-store';

const mocks = vi.hoisted(() => ({ applyProducedBytes: vi.fn() }));
vi.mock('../../operations', () => ({ applyProducedBytes: mocks.applyProducedBytes }));

const t = ((key: string, params?: Record<string, unknown>) =>
  params === undefined ? key : `${key} ${JSON.stringify(params)}`) as unknown as Translator;

const handle = { name: 'handle' } as unknown as PdfDocumentHandle;
const produced = { name: 'produced' } as unknown as PdfDocumentHandle;
const notice = toastText;
const busy = () => coreStore.get().busy;

let session: SessionStore;
let tab: SessionTab;
const openProducedTab =
  vi.fn<
    (name: string, bytes: Uint8Array, signal?: AbortSignal, sensitive?: boolean) => Promise<string | null>
  >();
const currentBytes = vi.fn(async () => new Uint8Array([7]));
const openDialog = vi.fn();
const refuseUnappliedRedactions = vi.fn(() => false);

function actions() {
  return createResultsActions({
    session,
    t,
    openProducedTab,
    currentBytes,
    openDialog,
    refuseUnappliedRedactions,
  });
}

const scanned: ScannedDocument = {
  name: 'scan.pdf',
  bytes: new Uint8Array([1, 2]),
  pageCount: 3,
  report: {
    engine: 'mupdf',
    steps: [],
    notes: [],
    inputBytes: 2,
    outputBytes: 2,
    pageCount: 3,
    incremental: false,
  },
  offerOcr: false,
};
const printed = { name: 'booklet.pdf', bytes: new Uint8Array([9]) };

beforeEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
  coreStore.set(initialCoreState());
  clearToasts();
  resultsStore.set(initialResultsState());
  session = new SessionStore();
  session.openDocument({ name: 'a.pdf', bytes: new Uint8Array([1, 2, 3]), sha256: 'hash', pageCount: 4 });
  tab = session.active as SessionTab;
  adoptHandle(tab.id, handle);
  mocks.applyProducedBytes.mockResolvedValue(produced);
  openProducedTab.mockResolvedValue(null);
});
afterEach(() => {
  dropHandle(tab.id);
});

describe('applyAccessibility', () => {
  const outcome = {
    bytes: new Uint8Array([5, 6]),
    notes: [
      { code: 'a', message: 'x' },
      { code: 'b', message: 'y' },
    ] as never,
    steps: ['tagged'],
  };

  it('journals the writer’s bytes on the working version, swaps the handle and counts the notes', async () => {
    const applying = actions().applyAccessibility(outcome, tab.working.id);
    expect(busy()).toBe(true);
    expect(operationRunning()).toBe(true);
    await expect(applying).resolves.toBe(true);

    expect(mocks.applyProducedBytes).toHaveBeenCalledWith(
      { store: session, t, tab, handle },
      outcome.bytes,
      4,
      { key: 'a11y.applied', params: { count: 2 } },
      'mupdf',
      ['tagged'],
      { signal: expect.any(AbortSignal) },
    );
    expect(handleFor(tab.id)).toBe(produced);
    expect(notice()).toBe('a11y.applied {"count":2}');
    expect(busy()).toBe(false);
    expect(operationRunning()).toBe(false);
  });

  it('is refused while another operation holds the document, and writes nothing', async () => {
    setBusy(true);
    await actions().applyAccessibility(outcome, tab.working.id);
    expect(notice()).toBe('op.busy');
    expect(mocks.applyProducedBytes).not.toHaveBeenCalled();
    expect(busy()).toBe(true);
  });

  it('is refused with the reason when the document is not the version it was made from', async () => {
    session.setOverlays(tab.id, { annotations: ['later'] }, 'ann.transform');
    await expect(actions().applyAccessibility(outcome, tab.working.id)).resolves.toBe(false);
    expect(notice()).toBe('op.runDropped');
    expect(mocks.applyProducedBytes).not.toHaveBeenCalled();
  });

  it('never rejects: a failed journal step is a notice, and the document is released', async () => {
    const failure = new ToolError('write-failed', { engine: 'mupdf' });
    mocks.applyProducedBytes.mockRejectedValue(failure);

    await expect(actions().applyAccessibility(outcome, tab.working.id)).resolves.toBe(false);

    expect(notice()).toBe(`${failure.messageKey} ${failure.hintKey}`);
    expect(handleFor(tab.id)).not.toBe(produced);
    expect(busy()).toBe(false);
  });

  it('reports a failure that is not a tool error as an internal one', async () => {
    mocks.applyProducedBytes.mockRejectedValue(new Error('boom'));
    const internal = new ToolError('internal', { engine: 'model' });

    await actions().applyAccessibility(outcome, tab.working.id);

    expect(notice()).toBe(`${internal.messageKey} ${internal.hintKey}`);
  });

  it('is stopped by Cancel, and the stop is not reported as a failure', async () => {
    mocks.applyProducedBytes.mockImplementation((...args: unknown[]) => {
      const operation = args[6] as { signal: AbortSignal };
      cancelOperation();
      expect(operation.signal.aborted).toBe(true);
      return Promise.reject(new ToolError('aborted', { engine: 'model' }));
    });

    await actions().applyAccessibility(outcome, tab.working.id);

    expect(notice()).toBeNull();
    expect(handleFor(tab.id)).not.toBe(produced);
    expect(busy()).toBe(false);
    expect(operationRunning()).toBe(false);
  });

  it('does nothing without an active tab', async () => {
    session.closeTab(tab.id);
    await actions().applyAccessibility(outcome, tab.working.id);
    expect(mocks.applyProducedBytes).not.toHaveBeenCalled();
    expect(notice()).toBeNull();
  });

  it('does nothing when the active tab has no engine handle', async () => {
    dropHandle(tab.id);
    await actions().applyAccessibility(outcome, tab.working.id);
    expect(mocks.applyProducedBytes).not.toHaveBeenCalled();
    expect(handleFor(tab.id)).not.toBe(produced);
  });
});

describe('scanDocument', () => {
  it('opens the scanned pages as a tab, closes the scanner and says how many pages', async () => {
    openScanDialog();
    await expect(actions().scanDocument(scanned)).resolves.toBeUndefined();

    expect(openProducedTab).toHaveBeenCalledWith('scan.pdf', scanned.bytes, expect.any(AbortSignal));
    expect(resultsStore.get().scanOpen).toBe(false);
    expect(notice()).toBe('scan.opened {"count":3,"name":"scan.pdf"}');
    expect(busy()).toBe(false);
    expect(operationRunning()).toBe(false);
    expect(openDialog).not.toHaveBeenCalled();
  });

  it('appends the stored-copy warning to the success line', async () => {
    openProducedTab.mockResolvedValue('copy not stored');
    await actions().scanDocument(scanned);
    expect(notice()).toBe('scan.opened {"count":3,"name":"scan.pdf"} copy not stored');
  });

  it('offers OCR on the new tab once the busy gate is released', async () => {
    vi.useFakeTimers();
    await actions().scanDocument({ ...scanned, offerOcr: true });

    expect(openDialog).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(openDialog).toHaveBeenCalledWith('ocr');
  });

  it('returns the busy sentence to the dialog while another operation holds the gate', async () => {
    setBusy(true);
    await expect(actions().scanDocument(scanned)).resolves.toBe('op.busy');
    expect(openProducedTab).not.toHaveBeenCalled();
    expect(busy()).toBe(true);
  });

  it('returns the busy sentence while a run owns the abort controller', async () => {
    coreStore.set({ operation: new AbortController() });
    await expect(actions().scanDocument(scanned)).resolves.toBe('op.busy');
    expect(openProducedTab).not.toHaveBeenCalled();
  });

  it('returns the failure to the dialog, keeps the scanner open and releases the gate', async () => {
    openScanDialog();
    openProducedTab.mockRejectedValue(new ToolError('file-too-large', { engine: 'model' }));

    const failure = await actions().scanDocument({ ...scanned, offerOcr: true });

    expect(failure).toBe('error.file-too-large.message error.file-too-large.hint');
    expect(resultsStore.get().scanOpen).toBe(true);
    expect(notice()).toBeNull();
    expect(busy()).toBe(false);
    expect(openDialog).not.toHaveBeenCalled();
  });

  it('says nothing when the run was cancelled while the tab was opening', async () => {
    openProducedTab.mockImplementation(async () => {
      cancelOperation();
      throw new ToolError('aborted', { engine: 'model' });
    });
    await expect(actions().scanDocument(scanned)).resolves.toBeUndefined();
    expect(notice()).toBeNull();
    expect(busy()).toBe(false);
  });

  it('leaves the gate to whoever took the controller over', async () => {
    openProducedTab.mockImplementation(async () => {
      coreStore.set({ operation: null });
      return null;
    });
    await actions().scanDocument(scanned);
    expect(busy()).toBe(true);
  });
});

describe('printProduced', () => {
  it('opens the imposed file as a tab and closes the dialog without a notice', async () => {
    openPrintDialog();
    await actions().printProduced(printed);

    expect(openProducedTab).toHaveBeenCalledWith(
      'booklet.pdf',
      printed.bytes,
      expect.any(AbortSignal),
      false,
    );
    expect(resultsStore.get().printOpen).toBe(false);
    expect(notice()).toBeNull();
    expect(busy()).toBe(false);
    expect(operationRunning()).toBe(false);
  });

  it('hands the print dialog the working bytes of the tab in front', async () => {
    const operation = { signal: new AbortController().signal };
    await expect(actions().readForPrint(operation)).resolves.toEqual(new Uint8Array([7]));
    expect(currentBytes).toHaveBeenCalledWith(operation);
  });

  it('opens the pages imposed from a document opened with its password as sensitive', async () => {
    session.setSensitive(tab.id, true);
    const results = actions();
    await results.readForPrint({ signal: new AbortController().signal });
    await results.printProduced(printed);
    expect(openProducedTab).toHaveBeenCalledWith('booklet.pdf', printed.bytes, expect.any(AbortSignal), true);
  });

  it('takes the sensitivity of the tab the pages were read from, not of the tab in front when they arrive', async () => {
    session.setSensitive(tab.id, true);
    const results = actions();
    await results.readForPrint({ signal: new AbortController().signal });
    // Another file opened while the pages were imposed.
    session.openDocument({ name: 'b.pdf', bytes: new Uint8Array([4]), sha256: 'other', pageCount: 1 });
    await results.printProduced(printed);
    expect(openProducedTab).toHaveBeenLastCalledWith(
      'booklet.pdf',
      printed.bytes,
      expect.any(AbortSignal),
      true,
    );

    await results.readForPrint({ signal: new AbortController().signal });
    session.setActive(tab.id);
    await results.printProduced(printed);
    expect(openProducedTab).toHaveBeenLastCalledWith(
      'booklet.pdf',
      printed.bytes,
      expect.any(AbortSignal),
      false,
    );
  });

  it('says the stored-copy warning when there is one', async () => {
    openProducedTab.mockResolvedValue('copy not stored');
    await actions().printProduced(printed);
    expect(notice()).toBe('copy not stored');
  });

  it('refuses with the busy notice while another operation holds the gate', async () => {
    setBusy(true);
    await actions().printProduced(printed);
    expect(toastText()).toBe(t('op.busy'));
    expect(openProducedTab).not.toHaveBeenCalled();
  });

  it('refuses with the busy notice while a run owns the abort controller', async () => {
    coreStore.set({ operation: new AbortController() });
    await actions().printProduced(printed);
    expect(toastText()).toBe(t('op.busy'));
    expect(openProducedTab).not.toHaveBeenCalled();
  });

  it('opens nothing while a redaction mark is unapplied', async () => {
    refuseUnappliedRedactions.mockReturnValueOnce(true);
    openPrintDialog();
    await actions().printProduced(printed);
    expect(openProducedTab).not.toHaveBeenCalled();
    expect(toastText()).toBeNull();
    expect(resultsStore.get().printOpen).toBe(true);
    expect(busy()).toBe(false);
  });

  it('reports a failure on the notice line, keeps the dialog open and releases the gate', async () => {
    openPrintDialog();
    openProducedTab.mockRejectedValue(new Error('boom'));

    await actions().printProduced(printed);

    expect(notice()).toBe('error.internal.message error.internal.hint');
    expect(resultsStore.get().printOpen).toBe(true);
    expect(busy()).toBe(false);
  });

  it('says nothing when the run was cancelled while the tab was opening', async () => {
    openProducedTab.mockImplementation(async () => {
      cancelOperation();
      throw new ToolError('aborted', { engine: 'model' });
    });
    await actions().printProduced(printed);
    expect(notice()).toBeNull();
    expect(busy()).toBe(false);
  });

  it('leaves the gate to whoever took the controller over', async () => {
    openProducedTab.mockImplementation(async () => {
      coreStore.set({ operation: null });
      return null;
    });
    await actions().printProduced(printed);
    expect(busy()).toBe(true);
  });
});
