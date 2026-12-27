// @vitest-environment happy-dom
/**
 * One operation's form, whichever surface hosts it: what it asks, what it refuses to run, what
 * it shows while running, after a failure or a cancel, and what the result step offers.
 */

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { OperationProgress, OperationReport } from 'pdf-core';
import { createTranslator, ToolError } from 'pdf-shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OperationForm } from './OperationForm';
import type {
  DialogParams,
  OperationDialogSpec,
  OperationRunContext,
  OpRunContext,
  OpRunResult,
} from './types';

const t = createTranslator('en');

const context: OperationRunContext = {
  bytes: new Uint8Array(),
  pageCount: 3,
  name: 'a.pdf',
  currentPage: 0,
  selectedPages: [],
  t,
};
const report: OperationReport = {
  engine: 'model',
  pageCount: 3,
  inputBytes: 10,
  outputBytes: 10,
  incremental: true,
  steps: [],
  notes: [],
};
const file = { name: 'out.pdf', bytes: new Uint8Array([1]), mime: 'application/pdf' };
const clean: OpRunResult = { files: [file], report };
const warned: OpRunResult = {
  files: [file],
  report: { ...report, notes: [{ kind: 'warning', key: 'op.note.stamp.noPrint' }] },
};

/** A run the test settles by hand; `runs` records the params and context each start saw. */
function job(overrides: Partial<OperationDialogSpec> = {}) {
  let tick: (progress: OperationProgress) => void = () => {};
  let resolve: (result: OpRunResult) => void = () => {};
  let reject: (cause: unknown) => void = () => {};
  const runs: { params: DialogParams; context: OpRunContext }[] = [];
  const spec: OperationDialogSpec = {
    id: 'probe',
    titleKey: 'op.result.title',
    confirmKey: 'op.apply',
    resultKind: 'replace',
    fields: [{ kind: 'text', id: 'label', labelKey: 'op.scope', defaultValue: 'plain' }],
    run: (params, runContext) => {
      runs.push({ params, context: runContext });
      tick = runContext.onProgress;
      return new Promise<OpRunResult>((ok, fail) => {
        resolve = ok;
        reject = fail;
      });
    },
    ...overrides,
  };
  return {
    spec,
    runs,
    tick: (progress: OperationProgress) => tick(progress),
    resolve: (result: OpRunResult) => resolve(result),
    reject: (cause: unknown) => reject(cause),
  };
}

function show(spec: OperationDialogSpec, overrides: Partial<OperationRunContext> = {}, typed?: DialogParams) {
  const handlers = {
    onClose: vi.fn(),
    onResult: vi.fn<(result: OpRunResult) => void | Promise<void>>(),
    onRunChange: vi.fn(),
    onTyped: vi.fn(),
    onDropped: vi.fn(),
  };
  const form = (onResult: typeof handlers.onResult, changes: Partial<OperationRunContext> = overrides) => (
    <OperationForm
      t={t}
      spec={spec}
      context={{ ...context, ...changes }}
      renderTitle={(text) => <h2>{text}</h2>}
      renderIntro={(text) => <p data-testid="intro">{text}</p>}
      {...handlers}
      typed={typed}
      onResult={onResult}
    />
  );
  const { rerender, unmount } = render(form(handlers.onResult));
  return {
    ...handlers,
    unmount,
    hostChanged: (onResult: typeof handlers.onResult) => rerender(form(onResult)),
    contextChanged: (changes: Partial<OperationRunContext>) =>
      rerender(form(handlers.onResult, { ...overrides, ...changes })),
  };
}

const click = (name: string) => userEvent.click(screen.getByRole('button', { name }));
const field = () => screen.getByRole('textbox', { name: 'Page range' });

afterEach(cleanup);

describe('OperationForm settings step', () => {
  it('opens on the spec defaults, with the title and the intro', () => {
    const { spec } = job({ introKey: 'op.scope.empty' });
    show(spec);
    expect(screen.getByRole('heading', { name: 'Operation report' })).toBeTruthy();
    expect(screen.getByTestId('intro').textContent).toBe('No pages selected.');
    expect((field() as HTMLInputElement).value).toBe('plain');
    // No numbered step marker: the form is one screen, and a review only exists when one is due.
    expect(document.querySelector('[aria-current="step"]')).toBeNull();
  });

  it('lets the spec seed fields from the context, and the opener preset overrule both', () => {
    const { spec } = job({ initialValues: (runContext) => ({ label: runContext.name }) });
    show(spec);
    expect((field() as HTMLInputElement).value).toBe('a.pdf');
    cleanup();
    show(spec, { presets: { label: 'preset' } });
    expect((field() as HTMLInputElement).value).toBe('preset');
  });

  it('tells what the user sets, and opens on it again unless the opener or the document says otherwise', async () => {
    const options = [{ value: 'a', label: 'A' }];
    const { spec } = job({
      initialValues: (runContext) => ({ label: runContext.name }),
      fields: [
        { kind: 'text', id: 'label', labelKey: 'op.scope', defaultValue: 'plain' },
        { kind: 'choice', id: 'image', labelKey: 'image.target', options: () => options },
      ] as OperationDialogSpec['fields'],
    });
    const { onTyped } = show(spec);
    fireEvent.change(field(), { target: { value: 'mine' } });
    expect(onTyped).toHaveBeenCalledExactlyOnceWith('label', 'mine');
    cleanup();

    const typed = { label: 'mine', image: 'gone' };
    const again = show(spec, {}, typed);
    expect((field() as HTMLInputElement).value).toBe('mine');
    // It is the user's value: the context it was seeded from does not take it back.
    again.contextChanged({ name: 'b.pdf' });
    expect((field() as HTMLInputElement).value).toBe('mine');
    expect(screen.getByRole('combobox').textContent).not.toContain('gone');
    cleanup();
    show(spec, { presets: { label: 'preset' } }, typed);
    expect((field() as HTMLInputElement).value).toBe('preset');
    cleanup();
    show(spec, { presets: { label: '' } }, typed);
    expect((field() as HTMLInputElement).value).toBe('mine');
  });

  it('leaves the advanced options open while a value in them is corrected', async () => {
    const { spec } = job({
      fields: [
        {
          kind: 'number',
          id: 'margin',
          labelKey: 'op.scope',
          defaultValue: 5,
          min: 0,
          max: 50,
          advanced: true,
        },
      ] as OperationDialogSpec['fields'],
    });
    show(spec);
    const section = document.querySelector('details') as HTMLDetailsElement;
    await userEvent.click(section.querySelector('summary') as HTMLElement);
    const margin = screen.getByRole('spinbutton', { name: 'Page range' });
    await userEvent.clear(margin);
    expect(section.open).toBe(true);
    await userEvent.type(margin, '12');
    expect(section.open).toBe(true);
    expect((margin as HTMLInputElement).value).toBe('12');
  });

  it('opens a selection scope on the current page when nothing is selected, and on the selection otherwise', async () => {
    const probe = job({
      fields: [{ kind: 'pageScope', id: 'scope', labelKey: 'op.scope', default: 'selection' }],
    });
    show(probe.spec, { currentPage: 1, selectedPages: [] });
    expect(screen.getByRole('combobox', { name: 'Page range' }).textContent).toBe('Current page (2)');
    await click('Apply');
    expect(probe.runs[0]?.params.scope).toBe('current');
    cleanup();
    show(probe.spec, { currentPage: 1, selectedPages: [0, 2] });
    expect(screen.getByRole('combobox', { name: 'Page range' }).textContent).toBe('Selected pages (2)');
  });

  it('moves a field the user has not touched along with the context it was seeded from', () => {
    const { spec } = job({
      initialValues: (runContext) => ({ label: `page ${runContext.currentPage + 1}` }),
    });
    const { contextChanged } = show(spec, { currentPage: 4 });
    expect((field() as HTMLInputElement).value).toBe('page 5');
    contextChanged({ currentPage: 8 });
    expect((field() as HTMLInputElement).value).toBe('page 9');
  });

  it('keeps what the user typed when the context it was seeded from changes', async () => {
    const probe = job({
      initialValues: (runContext) => ({ label: `page ${runContext.currentPage + 1}` }),
    });
    const { contextChanged } = show(probe.spec, { currentPage: 4 });
    await userEvent.clear(field());
    await userEvent.type(field(), 'mine');
    contextChanged({ currentPage: 8 });
    expect((field() as HTMLInputElement).value).toBe('mine');
    await click('Apply');
    expect(probe.runs[0]?.params.label).toBe('mine');
    expect(probe.runs[0]?.context.currentPage).toBe(8);
  });

  it('takes a new preset into a field the user has not touched', () => {
    const { spec } = job();
    const { contextChanged } = show(spec, { presets: { label: 'first' } });
    expect((field() as HTMLInputElement).value).toBe('first');
    contextChanged({ presets: { label: 'second' } });
    expect((field() as HTMLInputElement).value).toBe('second');
  });

  it('moves an untouched selection scope between the current page and a new selection', () => {
    const { spec } = job({
      fields: [{ kind: 'pageScope', id: 'scope', labelKey: 'op.scope', default: 'selection' }],
    });
    const { contextChanged } = show(spec, { currentPage: 1, selectedPages: [] });
    const scope = () => screen.getByRole('combobox', { name: 'Page range' }).textContent;
    expect(scope()).toBe('Current page (2)');
    contextChanged({ currentPage: 1, selectedPages: [0, 2] });
    expect(scope()).toBe('Selected pages (2)');
    contextChanged({ currentPage: 1, selectedPages: [] });
    expect(scope()).toBe('Current page (2)');
  });

  it('runs with the values the user typed and the frozen context', async () => {
    const probe = job();
    show(probe.spec);
    await userEvent.clear(field());
    await userEvent.type(field(), 'typed');
    await click('Apply');
    expect(probe.runs).toHaveLength(1);
    expect(probe.runs[0]?.params).toEqual({ label: 'typed' });
    expect(probe.runs[0]?.context.name).toBe('a.pdf');
    expect(probe.runs[0]?.context.pageCount).toBe(3);
  });

  it('offers the options a document-derived field resolves from the frozen context', () => {
    const { spec } = job({
      fields: [
        {
          kind: 'choice',
          id: 'target',
          labelKey: 'op.scope',
          defaultValue: '0|Im0',
          options: (runContext) => [{ value: '0|Im0', label: `${runContext.name} image` }],
        },
        { kind: 'text', id: 'ignored', labelKey: 'op.scope.placeholder', defaultValue: '' },
      ],
    });
    show(spec);
    expect(screen.getByRole('combobox', { name: 'Page range' }).textContent).toBe('a.pdf image');
  });

  it('refuses to run while a field is wrong', async () => {
    const probe = job({
      fields: [{ kind: 'number', id: 'n', labelKey: 'op.scope', defaultValue: 5, min: 1, max: 10 }],
    });
    show(probe.spec);
    const input = screen.getByRole('spinbutton', { name: 'Page range' });
    await userEvent.clear(input);
    await userEvent.type(input, '99');
    const confirm = screen.getByRole('button', { name: 'Apply' }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    await userEvent.click(confirm);
    expect(probe.runs).toHaveLength(0);
  });

  it('closes without applying anything', async () => {
    const { spec } = job();
    const { onClose, onResult } = show(spec);
    await click('Cancel');
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onResult).not.toHaveBeenCalled();
  });
});

describe('OperationForm destructive confirmation', () => {
  it('asks twice, puts the way out first and runs only on the second answer', async () => {
    const probe = job({ destructive: true });
    show(probe.spec);
    await click('Apply');
    expect(probe.runs).toHaveLength(0);
    expect(screen.getByRole('alert').textContent).toBe(
      'This operation may permanently delete content. Continue?',
    );
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }));

    await click('Continue');
    expect(probe.runs).toHaveLength(1);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('OperationForm while running', () => {
  const bar = (name: string) => screen.findByRole('progressbar', { name });

  it('keeps the fields for work that is over soon, then shows the step, its count and the bar', async () => {
    const probe = job();
    const { onRunChange } = show(probe.spec);
    await click('Apply');
    expect(onRunChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ progress: null, stopping: false, stop: expect.any(Function) }),
    );
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(screen.getByRole('textbox')).toBeTruthy();

    expect((await bar('Processing…')).hasAttribute('aria-valuenow')).toBe(false);
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Stop' }));

    const tick: OperationProgress = { phase: 'render', labelKey: 'op.running', done: 2, total: 5 };
    probe.tick(tick);
    await waitFor(() => expect(screen.getByText('2 of 5 done')).toBeTruthy());
    expect((await bar('Processing…')).getAttribute('aria-valuenow')).toBe('40');
    expect(onRunChange).toHaveBeenLastCalledWith(expect.objectContaining({ progress: tick }));
  });

  it('fills a phase sentence`s own counters with whole numbers instead of printing {done} or a fraction', async () => {
    const probe = job();
    show(probe.spec);
    await click('Apply');

    // OCR reports `position + fraction`: 2.4 is the third page, part-way through.
    probe.tick({ phase: 'ocr', labelKey: 'ocr.running', done: 2.4, total: 10 });
    expect(await bar('Reading page 3')).toBeTruthy();
    expect(screen.getByText('2 of 10 done')).toBeTruthy();

    probe.tick({ phase: 'ocr', labelKey: 'ocr.running', done: 10, total: 10 });
    expect(await bar('Reading page 10')).toBeTruthy();
    expect(screen.getByText('10 of 10 done')).toBeTruthy();
  });

  it('stops the job on request, waits for it to let go, then says so and keeps the fields for a retry', async () => {
    const probe = job();
    const { onRunChange, onClose } = show(probe.spec);
    await click('Apply');
    await bar('Processing…');
    // The one button while it runs.
    expect(screen.getAllByRole('button')).toHaveLength(1);
    await click('Stop');

    expect(probe.runs[0]?.context.signal.aborted).toBe(true);
    expect((screen.getByRole('button', { name: 'Stopping…' }) as HTMLButtonElement).disabled).toBe(true);
    expect(onRunChange).toHaveBeenLastCalledWith(expect.objectContaining({ stopping: true }));
    probe.reject(new DOMException('stopped', 'AbortError'));
    expect(await screen.findByText('Stopped. The document was not changed.')).toBeTruthy();
    expect((field() as HTMLInputElement).value).toBe('plain');
    expect(onRunChange).toHaveBeenLastCalledWith(null);
    expect(onClose).not.toHaveBeenCalled();

    await click('Apply');
    expect(probe.runs).toHaveLength(2);
  });

  it('cancels a running job when the form goes away, and tells the host the run was dropped', async () => {
    const probe = job();
    const { onDropped, onRunChange, unmount } = show(probe.spec);
    await click('Apply');
    unmount();
    expect(probe.runs[0]?.context.signal.aborted).toBe(true);
    expect(onDropped).toHaveBeenCalledTimes(1);
    expect(onRunChange).toHaveBeenLastCalledWith(null);
  });

  it('applies nothing when Cancel is pressed behind work that has just finished', async () => {
    const probe = job();
    const { onResult } = show(probe.spec);
    await click('Apply');
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    // The press waits behind the engine's last block of work and is handled right after it.
    await act(async () => {
      probe.resolve(clean);
      await Promise.resolve().then(() => undefined);
      fireEvent.click(cancel);
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getByRole('status').textContent).toBe('Stopped. The document was not changed.');
    expect(onResult).not.toHaveBeenCalled();
  });
});

describe('OperationForm after a failure', () => {
  it('shows what happened, what to do and the engine text, and keeps the fields for a retry', async () => {
    const probe = job();
    show(probe.spec);
    await click('Apply');
    probe.reject(new Error('kaboom'));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(
      'Something unexpected went wrong.Try again; report it if it keeps happening.',
    );
    expect(alert.querySelector('[data-dialog-diagnostic]')?.getAttribute('data-dialog-diagnostic')).toBe(
      'kaboom',
    );
    expect((field() as HTMLInputElement).value).toBe('plain');

    await click('Apply');
    expect(probe.runs).toHaveLength(2);
  });

  describe('a refusal about one field', () => {
    const scrolled = vi.fn<(this: Element, options?: unknown) => void>();
    const original = Element.prototype.scrollIntoView;
    beforeEach(() => {
      scrolled.mockReset();
      Element.prototype.scrollIntoView = scrolled;
    });
    afterEach(() => {
      Element.prototype.scrollIntoView = original;
    });

    const fields: OperationDialogSpec['fields'] = [
      { kind: 'text', id: 'first', labelKey: 'op.scope', defaultValue: 'plain' },
      { kind: 'multiline', id: 'lines', labelKey: 'watermark.text', defaultValue: '' },
      { kind: 'files', id: 'data', labelKey: 'form.dialog.file', accept: '.json', multiple: false },
      { kind: 'text', id: 'extra', labelKey: 'stamp.format', defaultValue: '', advanced: true },
    ];
    it.each([
      { field: 'first', named: () => screen.getByRole('textbox', { name: 'Page range' }) },
      { field: 'lines', named: () => screen.getByRole('textbox', { name: 'Text' }) },
      { field: 'data', named: () => document.querySelector('input[type="file"]') as HTMLElement },
      { field: 'extra', named: () => screen.getByRole('textbox', { name: 'Format' }) },
    ])('marks $field as wrong, says why there, focuses it and brings the alert into view', async (target) => {
      const probe = job({ fields });
      show(probe.spec);
      await click('Apply');
      probe.reject(new ToolError('text-empty', { engine: 'model', path: target.field }));
      const alert = await screen.findByRole('alert');
      const input = target.named();
      expect(input.getAttribute('aria-invalid')).toBe('true');
      const described = (input.getAttribute('aria-describedby') ?? '')
        .split(' ')
        .map((id) => document.getElementById(id)?.textContent ?? '');
      expect(described).toContain('There is no text to put on the page.');
      expect(document.activeElement).toBe(input);
      expect(input.closest('details')?.open ?? true).toBe(true);
      expect(scrolled.mock.contexts).toContain(alert);
      // The field is wrong for what it held, not for good: the same values can run again.
      expect((screen.getByRole('button', { name: 'Apply' }) as HTMLButtonElement).disabled).toBe(false);
      expect(document.querySelectorAll('[aria-invalid="true"]')).toHaveLength(1);
    });

    it('takes the field from the dialog when the failure names none, and forgets it once it is changed', async () => {
      const probe = job({ fields, refusalFields: { 'text-empty': 'lines' } });
      show(probe.spec);
      await click('Apply');
      probe.reject(new ToolError('text-empty', { engine: 'model', path: 'request.elsewhere' }));
      await screen.findByRole('alert');
      const box = screen.getByRole('textbox', { name: 'Text' });
      expect(document.activeElement).toBe(box);
      await userEvent.type(screen.getByRole('textbox', { name: 'Page range' }), 'x');
      expect(box.getAttribute('aria-invalid')).toBe('true');
      await userEvent.type(box, 'x');
      expect(box.getAttribute('aria-invalid')).not.toBe('true');
    });

    it('marks no field and moves no focus for a failure that is about none', async () => {
      const probe = job({ fields });
      show(probe.spec);
      await click('Apply');
      probe.reject(new ToolError('internal', { engine: 'model' }));
      const alert = await screen.findByRole('alert');
      expect(document.querySelector('[aria-invalid="true"]')).toBeNull();
      expect(scrolled.mock.contexts).toContain(alert);
    });
  });

  it('shows no diagnostic when the engine gave no text', async () => {
    const probe = job();
    show(probe.spec);
    await click('Apply');
    probe.reject(new ToolError('internal', { engine: 'test' }));
    const alert = await screen.findByRole('alert');
    expect(alert.querySelector('[data-dialog-diagnostic]')).toBeNull();
  });
});

describe('OperationForm result step', () => {
  async function finished(
    result: OpRunResult,
    overrides: Partial<OperationDialogSpec> = {},
    delivery: () => void | Promise<void> = () => new Promise<void>(() => undefined),
  ) {
    const probe = job({ introKey: 'op.scope.empty', ...overrides });
    const handlers = show(probe.spec);
    handlers.onResult.mockImplementation(delivery);
    await click('Apply');
    probe.resolve(result);
    return handlers;
  }
  const review = () => screen.findByRole('heading', { level: 3, name: 'Review the result' });

  it('hands a clean result to the host at once: no report, no second button, no way out mid-delivery', async () => {
    const { onResult, onClose, onRunChange } = await finished(clean);
    await waitFor(() => expect(onResult).toHaveBeenCalledExactlyOnceWith(clean));
    expect(screen.queryByRole('heading', { level: 3 })).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('Processing…');
    expect(screen.queryByRole('button')).toBeNull();
    expect(onRunChange).toHaveBeenLastCalledWith({ progress: null, stopping: false, stop: null });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('hands the result over once however often the host renders the form with a new handler', async () => {
    const { onResult, hostChanged } = await finished(clean);
    await waitFor(() => expect(onResult).toHaveBeenCalledTimes(1));
    const other = vi.fn<(result: OpRunResult) => void | Promise<void>>();
    hostChanged(other);
    hostChanged(onResult);
    expect(onResult).toHaveBeenCalledTimes(1);
    expect(other).not.toHaveBeenCalled();
  });

  it('falls back to the review when the host ends its delivery and the form is still there', async () => {
    const { onResult, onRunChange } = await finished(clean, {}, async () => undefined);
    await review();
    expect(screen.getByText('3 page(s)')).toBeTruthy();
    await waitFor(() => expect(onRunChange).toHaveBeenLastCalledWith(null));

    await click('Apply to document');
    expect(onResult).toHaveBeenCalledTimes(2);
    expect(onResult).toHaveBeenLastCalledWith(clean);
  });

  it('falls back to the review when the host rejects its delivery, instead of staying on Processing', async () => {
    const { onResult, onRunChange } = await finished(clean, {}, () => Promise.reject(new Error('refused')));
    await review();
    expect(screen.queryByText('Processing…')).toBeNull();
    await waitFor(() => expect(onRunChange).toHaveBeenLastCalledWith(null));
    const failed = 'Something unexpected went wrong. Try again; report it if it keeps happening.';
    expect(screen.getByRole('alert').textContent).toBe(failed);

    await click('Apply to document');
    expect(onResult).toHaveBeenCalledTimes(2);
    expect((await screen.findByRole('alert')).textContent).toBe(failed);
  });

  it('says why the host could not take a reviewed result, and keeps it for another try', async () => {
    const refused = new ToolError('measurement-refused', { engine: 'model', params: { page: 3 } });
    const { onResult, onDropped, unmount } = await finished(warned, {}, () => Promise.reject(refused));
    await review();
    await click('Apply to document');
    expect((await screen.findByRole('alert')).textContent).toContain(
      'The measurement on page 3 cannot be saved.',
    );

    // The next try starts clean, and a result nobody took is still told as dropped.
    onResult.mockImplementation(async () => undefined);
    await click('Apply to document');
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(onResult).toHaveBeenCalledTimes(2);
    unmount();
    expect(onDropped).toHaveBeenCalledTimes(1);
  });

  it('keeps the review for a result with a warning, and applies only through the one button', async () => {
    const { onResult, onClose } = await finished(warned);
    await review();
    expect(screen.queryByTestId('intro')).toBeNull();
    expect(onResult).not.toHaveBeenCalled();

    await click('Apply to document');
    expect(onResult).toHaveBeenCalledExactlyOnceWith(warned);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('ignores a press made before the review was on screen', async () => {
    const { onResult } = await finished(warned);
    await review();
    const apply = screen.getByRole('button', { name: 'Apply to document' });
    const early = new MouseEvent('click', { bubbles: true, cancelable: true });
    Object.defineProperty(early, 'timeStamp', { value: 1 });
    fireEvent(apply, early);
    expect(onResult).not.toHaveBeenCalled();

    await userEvent.click(apply);
    expect(onResult).toHaveBeenCalledExactlyOnceWith(warned);
  });

  it('tells the host when the form goes away with a result nobody decided about', async () => {
    const { onDropped, unmount } = await finished(warned);
    await review();
    unmount();
    expect(onDropped).toHaveBeenCalledTimes(1);
  });

  it('says nothing was dropped when the result was applied, refused by the user or never asked for', async () => {
    const applied = await finished(warned);
    await review();
    await click('Apply to document');
    applied.unmount();
    expect(applied.onDropped).not.toHaveBeenCalled();

    const closed = await finished(warned);
    await review();
    await click('Close');
    closed.unmount();
    expect(closed.onDropped).not.toHaveBeenCalled();

    const idle = show(job().spec);
    idle.unmount();
    expect(idle.onDropped).not.toHaveBeenCalled();
  });

  it('still counts the result as undecided when the host could not take it', async () => {
    const { onDropped, unmount } = await finished(warned, {}, async () => undefined);
    await review();
    await click('Apply to document');
    await waitFor(() => screen.getByRole('button', { name: 'Apply to document' }));
    unmount();
    expect(onDropped).toHaveBeenCalledTimes(1);
  });

  it('keeps the review for a result that has no file to apply, since its report is the answer', async () => {
    const { onResult } = await finished({ files: [], report });
    await review();
    expect(onResult).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Apply to document' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Close' })).toBeTruthy();
  });

  it('drops nothing when the form goes away with a result that has no file to apply', async () => {
    const { onDropped, unmount } = await finished({ files: [], report });
    await review();
    unmount();
    expect(onDropped).not.toHaveBeenCalled();
  });

  it('discards the result on Close', async () => {
    const { onResult, onClose } = await finished(warned);
    await review();
    await click('Close');
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onResult).not.toHaveBeenCalled();
  });

  it('names the review action after what the result becomes', async () => {
    await finished(warned, { resultKind: 'new-tab' });
    await review();
    expect(screen.getByRole('button', { name: 'Open in new tab' })).toBeTruthy();
  });

  it('lets a run overrule the spec: a replace dialog that produced data offers a download', async () => {
    const { onResult } = await finished({ ...warned, deliver: 'download' });
    await review();
    await click('Download');
    expect(onResult).toHaveBeenCalledTimes(1);
  });

  it('still asks once before a destructive run, and delivers its clean result without asking again', async () => {
    const probe = job({ destructive: true });
    const { onResult } = show(probe.spec);
    await click('Apply');
    await click('Continue');
    probe.resolve(clean);
    await waitFor(() => expect(onResult).toHaveBeenCalledExactlyOnceWith(clean));
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
