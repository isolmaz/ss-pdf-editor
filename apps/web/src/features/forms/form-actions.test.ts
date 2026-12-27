// @vitest-environment happy-dom
/**
 * What the user does with a form: the exact calls each gesture makes into pdf-core and the
 * session, what the message says, and which gate refuses a busy document before anything
 * is read.
 */

import type { FormFieldInfo, OperationOutcome } from 'pdf-core';
import type { FieldCandidate, FormDetection } from 'pdf-core/ops/form-detect';
import { SessionStore, type SessionTab } from 'pdf-model';
import { createTranslator, ToolError } from 'pdf-shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { keepOpenText } from '../annotations/open-text-boxes';
import { cancelOperation, coreStore, initialCoreState, operationRunning, setBusy } from '../core/core-store';
import { adoptHandle, dropHandle, handleFor } from '../core/handles';
import { toastText } from '../core/toast.fixtures';
import { clearToasts } from '../core/toast-store';
import type { WriteFileAnnotation } from '../marks/host';
import { initialShellState, openRightPanel, shellStore } from '../shell/shell-store';
import {
  applyFormDetect,
  type FormsHost,
  fillField,
  openXfaForm,
  saveXfaForm,
  startFormDetect,
} from './form-actions';
import {
  candidateRemoved,
  currentDetect,
  detectFinished,
  detectStarted,
  type FormDetect,
  formInventoryKey,
  formInventoryRead,
  formsStore,
  initialFormsState,
  xfaFormOpened,
} from './forms-store';

const pdfCore = vi.hoisted(() => ({
  materializeBase: vi.fn(),
  applyProducedBytes: vi.fn(),
  fillFormFields: vi.fn(),
  inspectXfa: vi.fn(),
  detectFormFields: vi.fn(),
  createDetectedFields: vi.fn(),
}));
vi.mock('../../operations', () => ({
  materializeBase: pdfCore.materializeBase,
  applyProducedBytes: pdfCore.applyProducedBytes,
}));
vi.mock('../../lazy-ops', () => ({
  fillFormFields: pdfCore.fillFormFields,
  inspectXfa: pdfCore.inspectXfa,
}));
vi.mock('pdf-core/ops/form-detect', () => ({
  detectFormFields: pdfCore.detectFormFields,
  createDetectedFields: pdfCore.createDetectedFields,
}));

const t = createTranslator('en');
const base = new Uint8Array([1, 2, 3]);
const handle = { name: 'handle' } as never;
const produced = { name: 'produced' } as never;

let store: SessionStore;
let tab: SessionTab;
let host: FormsHost;

function bump(): SessionTab {
  store.applyOperation({
    tabId: tab.id,
    bytes: new Uint8Array([9]),
    pageCount: 1,
    labelKey: 'form.note.filled',
    engine: 'mupdf',
    steps: [],
    overlays: null,
  });
  return store.active as SessionTab;
}

function failure(error: ToolError): string {
  return `${t(error.messageKey)} ${t(error.hintKey)}`;
}

function outcome(changed = 2): OperationOutcome & { readonly changed: number } {
  return {
    bytes: new Uint8Array([7]),
    report: { engine: 'mupdf', steps: ['form.fill'], notes: [] },
    changed,
  } as never;
}

function field(name: string, value: FormFieldInfo['value']): FormFieldInfo {
  return {
    name,
    kind: 'text',
    value,
    readOnly: false,
    required: false,
    maxLength: null,
    options: null,
    pageIndex: 0,
  };
}

function candidate(id: string): FieldCandidate {
  return { id, name: id, kind: 'text', pageIndex: 0 } as unknown as FieldCandidate;
}

beforeEach(() => {
  coreStore.set(initialCoreState());
  clearToasts();
  shellStore.set(initialShellState());
  formsStore.set(initialFormsState());
  vi.clearAllMocks();
  store = new SessionStore();
  tab = store.openDocument({ name: 'a.pdf', bytes: base, sha256: 'a', pageCount: 1 });
  adoptHandle(tab.id, handle);
  host = { store, t };
  pdfCore.materializeBase.mockResolvedValue(base);
  pdfCore.applyProducedBytes.mockResolvedValue(produced);
});
afterEach(() => {
  dropHandle(tab.id);
});

describe('openXfaForm', () => {
  it('opens the dialog on the bytes of a dynamic XFA form, holding the document only while it reads', async () => {
    pdfCore.inspectXfa.mockResolvedValue({ kind: 'dynamic' });
    const opening = openXfaForm(host);
    expect(coreStore.get()).toMatchObject({ busy: true });
    await opening;
    expect(pdfCore.materializeBase).toHaveBeenCalledWith({ store, t, tab, handle });
    expect(pdfCore.inspectXfa).toHaveBeenCalledWith(base);
    expect(formsStore.get().xfaForm).toEqual({ tab, bytes: base });
    expect(coreStore.get().busy).toBe(false);
  });

  it('does nothing without a document or an engine handle', async () => {
    dropHandle(tab.id);
    await openXfaForm(host);
    store.closeTab(tab.id);
    await openXfaForm(host);
    expect(pdfCore.materializeBase).not.toHaveBeenCalled();
    expect(coreStore.get().busy).toBe(false);
  });

  it('refuses while an operation holds the document, or a cancellable one runs', async () => {
    setBusy(true);
    await openXfaForm(host);
    expect(toastText()).toBe(t('op.busy'));
    clearToasts();
    setBusy(false);
    coreStore.set({ operation: new AbortController() });
    await openXfaForm(host);
    expect(toastText()).toBe(t('op.busy'));
    expect(pdfCore.materializeBase).not.toHaveBeenCalled();
  });

  it('says there is no XFA to fill', async () => {
    pdfCore.inspectXfa.mockResolvedValue(null);
    await openXfaForm(host);
    expect(toastText()).toBe(failure(new ToolError('no-xfa', { engine: 'mupdf' })));
    expect(coreStore.get().busy).toBe(false);
    expect(formsStore.get().xfaForm).toBeNull();
  });

  it('says a static XFA cannot be filled here', async () => {
    pdfCore.inspectXfa.mockResolvedValue({ kind: 'static' });
    await openXfaForm(host);
    expect(toastText()).toBe(failure(new ToolError('xfa-static', { engine: 'mupdf' })));
    expect(formsStore.get().xfaForm).toBeNull();
  });

  it('words any other failure as an internal one and frees the document', async () => {
    pdfCore.materializeBase.mockRejectedValue(new Error('boom'));
    await openXfaForm(host);
    expect(toastText()).toBe(failure(new ToolError('internal', { engine: 'model' })));
    expect(coreStore.get().busy).toBe(false);
  });

  it('keeps the dialog shut when the version changed, the tab changed or the tab closed while the bytes were read', async () => {
    pdfCore.inspectXfa.mockResolvedValue({ kind: 'dynamic' });
    pdfCore.materializeBase.mockImplementationOnce(async () => {
      bump();
      return base;
    });
    await openXfaForm(host);

    const second = store.openDocument({ name: 'b.pdf', bytes: base, sha256: 'b', pageCount: 1 });
    adoptHandle(second.id, handle);
    store.setActive(tab.id);
    pdfCore.materializeBase.mockImplementationOnce(async () => {
      store.setActive(second.id);
      return base;
    });
    await openXfaForm(host);

    pdfCore.materializeBase.mockImplementationOnce(async () => {
      store.closeTab(second.id);
      store.closeTab(tab.id);
      return base;
    });
    await openXfaForm(host);
    expect(formsStore.get().xfaForm).toBeNull();
    expect(coreStore.get().busy).toBe(false);
    expect(pdfCore.materializeBase).toHaveBeenCalledTimes(3);
    dropHandle(second.id);
  });
});

describe('openXfaForm beside typed text', () => {
  it('stays shut while the page cannot take the text, and says so', async () => {
    keepOpenText(tab.id, {
      text: '→',
      pageIndex: 0,
      x: 1,
      y: 1,
      width: 220,
      refused: { chars: '→', below: 9 },
    });
    await openXfaForm(host);
    expect(formsStore.get().xfaForm).toBeNull();
    expect(pdfCore.inspectXfa).not.toHaveBeenCalled();
    expect(toastText()).toBe(t('ann.freetext.waiting', { page: 1 }));
    keepOpenText(tab.id, null);
  });
});

describe('saveXfaForm', () => {
  it('makes the verified bytes the next working version, closes the dialog and says how many values were saved', async () => {
    xfaFormOpened({ tab, bytes: base });
    const saved = outcome(3);
    await saveXfaForm(saved, host);
    expect(pdfCore.applyProducedBytes).toHaveBeenCalledWith(
      { store, t, tab, handle },
      saved.bytes,
      1,
      { key: 'xfa.note.dataSaved', params: { count: 3 } },
      'mupdf',
      ['form.fill'],
      { signal: expect.any(AbortSignal) },
    );
    expect(handleFor(tab.id)).toBe(produced);
    expect(formsStore.get().xfaForm).toBeNull();
    expect(toastText()).toBe(t('xfa.fill.saved', { count: 3 }));
    expect(coreStore.get().busy).toBe(false);
  });

  it('gives its dialog the reason, and keeps the form open, when the bytes do not get in', async () => {
    xfaFormOpened({ tab, bytes: base });
    const refused = new ToolError('page-limit', { engine: 'model' });
    pdfCore.applyProducedBytes.mockRejectedValueOnce(refused);
    await expect(saveXfaForm(outcome(1), host)).rejects.toBe(refused);
    expect(formsStore.get().xfaForm).not.toBeNull();

    store.setOverlays(tab.id, { annotations: ['later'] }, 'ann.transform');
    await expect(saveXfaForm(outcome(1), host)).rejects.toMatchObject({ code: 'document-changed' });
    expect(pdfCore.applyProducedBytes).toHaveBeenCalledTimes(1);
  });

  it('writes nothing when no form is open, and rejects when its document is gone, so the dialog stays', async () => {
    await saveXfaForm(outcome(), host);
    xfaFormOpened({ tab, bytes: base });
    dropHandle(tab.id);
    await expect(saveXfaForm(outcome(), host)).rejects.toMatchObject({ code: 'document-changed' });
    expect(pdfCore.applyProducedBytes).not.toHaveBeenCalled();
    expect(formsStore.get().xfaForm).not.toBeNull();
  });
});

describe('fillField', () => {
  function inventory(fields: readonly FormFieldInfo[]) {
    formInventoryRead({ tabId: tab.id, key: formInventoryKey(tab), fields });
  }

  it('writes one value through the fill operation and makes the produced bytes the working version', async () => {
    inventory([field('Name', 'Ada')]);
    pdfCore.fillFormFields.mockResolvedValue(outcome());
    const filling = fillField('Name', 'Grace', host);
    expect(coreStore.get().busy).toBe(true);
    expect(operationRunning()).toBe(true);
    await expect(filling).resolves.toBe(true);
    // The registered controller's signal reaches every step, so Cancel stops whichever is running.
    const signal = pdfCore.materializeBase.mock.calls[0]?.[1].signal;
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(pdfCore.materializeBase).toHaveBeenCalledWith({ store, t, tab, handle }, { signal }, []);
    expect(pdfCore.fillFormFields).toHaveBeenCalledWith(base, [{ name: 'Name', value: 'Grace' }], { signal });
    expect(pdfCore.applyProducedBytes).toHaveBeenCalledWith(
      { store, t, tab, handle },
      expect.any(Uint8Array),
      1,
      { key: 'form.note.filled', params: { count: 1 } },
      'mupdf',
      ['form.fill'],
      { signal },
    );
    expect(handleFor(tab.id)).toBe(produced);
    expect(toastText()).toBe(t('op.result.applied', { label: t('panel.forms') }));
    expect(coreStore.get().busy).toBe(false);
    expect(operationRunning()).toBe(false);
  });

  it('says which characters of the value, and of one typed on the page before it, show as boxes', async () => {
    inventory([field('Name', 'Ada')]);
    pdfCore.materializeBase.mockImplementation(async (_context, _options, executed: unknown[]) => {
      executed.push({
        id: 'pdfjs.saveDocument',
        engine: 'pdfjs',
        warnings: [{ kind: 'warning', key: 'form.note.glyphsMissing', params: { chars: '中' } }],
      });
      return base;
    });
    const filled = outcome();
    const note = { kind: 'warning', key: 'form.note.glyphsMissing', params: { chars: 'ع' } } as const;
    pdfCore.fillFormFields.mockResolvedValue({
      ...filled,
      report: { ...filled.report, notes: [{ kind: 'preserved', key: 'form.note.structure' }, note] },
    });
    await fillField('Name', 'ع', host);
    expect(toastText()).toBe(
      [
        t('op.result.applied', { label: t('panel.forms') }),
        t('form.note.glyphsMissing', { chars: '中' }),
        t('form.note.glyphsMissing', { chars: 'ع' }),
      ].join(' '),
    );
  });

  it('is stopped by Cancel: nothing is journaled and the stop is not reported as a failure', async () => {
    let signal: AbortSignal | undefined;
    pdfCore.fillFormFields.mockImplementation(
      (_bytes: Uint8Array, _values: unknown, operation: { signal: AbortSignal }) => {
        signal = operation.signal;
        const { promise, reject } = Promise.withResolvers<never>();
        operation.signal.addEventListener('abort', () =>
          reject(new ToolError('aborted', { engine: 'model' })),
        );
        return promise;
      },
    );

    const filling = fillField('Name', 'Grace', host);
    await vi.waitFor(() => expect(pdfCore.fillFormFields).toHaveBeenCalled());
    cancelOperation();
    await filling;

    expect(signal?.aborted).toBe(true);
    expect(pdfCore.applyProducedBytes).not.toHaveBeenCalled();
    expect(toastText()).toBeNull();
    expect(coreStore.get().busy).toBe(false);
    expect(operationRunning()).toBe(false);
  });

  it('writes a field the inventory does not list, and one with no inventory at all', async () => {
    pdfCore.fillFormFields.mockResolvedValue(outcome());
    await fillField('Other', true, host);
    inventory([field('Name', 'Ada')]);
    await fillField('Other', true, host);
    expect(pdfCore.fillFormFields).toHaveBeenCalledTimes(2);
  });

  it('drops a write that repeats the value the document already holds', async () => {
    inventory([field('Name', 'Ada'), field('Pets', ['cat', 'dog']), field('Empty', null)]);
    await expect(fillField('Name', 'Ada', host)).resolves.toBe(true);
    await fillField('Pets', 'cat, dog', host);
    await fillField('Empty', '', host);
    expect(pdfCore.materializeBase).not.toHaveBeenCalled();
    expect(coreStore.get().busy).toBe(false);
  });

  it('does nothing without a document or an engine handle', async () => {
    dropHandle(tab.id);
    await fillField('Name', 'x', host);
    store.closeTab(tab.id);
    await fillField('Name', 'x', host);
    expect(pdfCore.materializeBase).not.toHaveBeenCalled();
  });

  it('refuses while an operation holds the document', async () => {
    setBusy(true);
    await expect(fillField('Name', 'x', host)).resolves.toBe(false);
    expect(toastText()).toBe(t('op.busy'));
    expect(pdfCore.materializeBase).not.toHaveBeenCalled();
  });

  it('says why the write failed and frees the document', async () => {
    const error = new ToolError('write-failed', { engine: 'mupdf' });
    pdfCore.fillFormFields.mockRejectedValue(error);
    await expect(fillField('Name', 'x', host)).resolves.toBe(false);
    expect(toastText()).toBe(failure(error));
    expect(coreStore.get().busy).toBe(false);
    expect(handleFor(tab.id)).toBe(handle);
  });
});

describe('startFormDetect', () => {
  it('opens the form fields panel, scans the working bytes and shows the candidates for review', async () => {
    const found = { candidates: [candidate('c1')] } as unknown as FormDetection;
    pdfCore.detectFormFields.mockResolvedValue(found);
    openRightPanel('panel.history');
    const scanning = startFormDetect(host);
    expect(shellStore.get().rightPanel.command).toBe('tools.form-detect');
    expect(formsStore.get().formDetect).toMatchObject({ phase: 'scanning', version: tab.working.id });
    await scanning;
    expect(pdfCore.detectFormFields).toHaveBeenCalledWith(base, { signal: expect.any(AbortSignal) });
    expect(formsStore.get().formDetect).toMatchObject({ phase: 'review', detection: found });
    expect(toastText()).toBeNull();
  });

  it('says so when the detector finds nothing', async () => {
    pdfCore.detectFormFields.mockResolvedValue({ candidates: [] });
    await startFormDetect(host);
    expect(toastText()).toBe(t('formDetect.panel.none'));
  });

  it('shows no review for a version that landed while the detector read the old one', async () => {
    pdfCore.materializeBase.mockImplementationOnce(async () => {
      bump();
      return base;
    });
    pdfCore.detectFormFields.mockResolvedValue({ candidates: [candidate('c1')] });
    await startFormDetect(host);
    expect(currentDetect(store.active)).toBeNull();
    expect(formsStore.get().formDetect).toMatchObject({ phase: 'review', version: tab.working.id });
  });

  it('ends the review and says why when the detector fails', async () => {
    const error = new ToolError('write-failed', { engine: 'mupdf' });
    pdfCore.detectFormFields.mockRejectedValue(error);
    await startFormDetect(host);
    expect(formsStore.get().formDetect).toBeNull();
    expect(toastText()).toBe(failure(error));
  });

  it('does nothing without a document or an engine handle', async () => {
    dropHandle(tab.id);
    await startFormDetect(host);
    store.closeTab(tab.id);
    await startFormDetect(host);
    expect(pdfCore.materializeBase).not.toHaveBeenCalled();
    expect(formsStore.get().formDetect).toBeNull();
  });

  it('refuses while an operation holds the document, without opening the panel', async () => {
    setBusy(true);
    await startFormDetect(host);
    expect(toastText()).toBe(t('op.busy'));
    expect(shellStore.get().rightPanel.command).toBeNull();
    expect(formsStore.get().formDetect).toBeNull();
  });
});

describe('applyFormDetect', () => {
  const write = vi.fn<WriteFileAnnotation>(() => true);
  const apply = () => applyFormDetect({ store, t, writeFileAnnotation: write });

  function review(...candidates: string[]) {
    detectStarted(tab.id, tab.working.id);
    detectFinished(tab.id, tab.working.id, {
      candidates: candidates.map(candidate),
    } as unknown as FormDetection);
  }

  it('creates the candidates the user kept as one journaled write, then shows the form panel', async () => {
    review('c1', 'c2', 'c3');
    candidateRemoved('c2');
    openRightPanel('panel.history');
    apply();

    expect(shellStore.get().rightPanel.command).toBe('tools.form-detect');
    expect(write).toHaveBeenCalledWith(
      { key: 'formDetect.note.created', params: { count: 2 } },
      expect.any(Function),
      t('formDetect.done', { count: 2 }),
    );
    const created = { bytes: new Uint8Array([5]) };
    pdfCore.createDetectedFields.mockResolvedValue(created);
    const signal = new AbortController().signal;
    const run = write.mock.calls[0]?.[1];
    await expect(run?.(base, signal)).resolves.toBe(created);
    expect(pdfCore.createDetectedFields).toHaveBeenCalledWith(base, [candidate('c1'), candidate('c3')], {
      signal,
    });
  });

  it('writes nothing without a finished review or once every candidate was taken out', () => {
    apply();
    detectStarted(tab.id, tab.working.id);
    apply();
    review('c1');
    candidateRemoved('c1');
    apply();
    formsStore.set({
      formDetect: {
        ...(formsStore.get().formDetect as unknown as FormDetect),
        phase: 'scanning',
        removed: new Set(),
      },
    });
    apply();
    expect(write).not.toHaveBeenCalled();
    expect(shellStore.get().rightPanel.command).toBeNull();
  });
});
