/** What is on screen when several messages are said, and which history step a change offers to undo. */

import { SessionStore } from 'pdf-model';
import { createTranslator, ToolError } from 'pdf-shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { toastText } from './toast.fixtures';
import {
  addToToast,
  clearToasts,
  closeToast,
  forgetSettled,
  historyPlace,
  problemStands,
  showChange,
  showFailure,
  showProblem,
  showResult,
  showResultIfQuiet,
  showStanding,
  takeBackMessage,
  toastStore,
} from './toast-store';

const t = createTranslator('en');
beforeEach(clearToasts);

describe('one message at a time', () => {
  it('keeps the same words about two documents apart, and has one state of each', () => {
    const over = new Set<string>();
    const restore = { label: 'Restore', run: vi.fn() };
    const say = (tabId: string, text: string) => showStanding(tabId, text, () => !over.has(tabId), restore);
    say('first', 'The text of x.pdf waits.');
    say('second', 'The text of x.pdf waits.');
    say('second', 'The text of x.pdf did not fit.');
    expect(toastText()).toBe('The text of x.pdf did not fit.');
    over.add('second');
    forgetSettled();
    expect(toastText()).toBe('The text of x.pdf waits.');
    over.add('first');
    forgetSettled();
    expect(toastStore.get()).toEqual({ toast: null, waiting: [] });
  });

  it('gives the same words the button of what is said now', () => {
    const run = vi.fn();
    const older = vi.fn();
    showProblem('Your text is kept.', { label: 'Copy', run: older });
    showProblem('Your text is kept.', { label: 'Copy', run });
    const { toast, waiting } = toastStore.get();
    if (toast?.kind === 'problem') toast.actions[0]?.run();
    expect(run).toHaveBeenCalledOnce();
    expect(older).not.toHaveBeenCalled();
    expect(waiting).toEqual([]);
  });

  it('keeps a problem that is a state through another try, and lets it go once it is over', () => {
    let over = false;
    showStanding('a', 'kept', () => !over);
    showProblem('failed');
    clearToasts();
    expect(toastText()).toBe('kept');
    showResult('downloaded');
    closeToast();
    expect(toastText()).toBe('kept');
    showResult('copied');
    over = true;
    closeToast();
    expect(toastStore.get().toast).toBeNull();

    over = false;
    showStanding('a', 'kept', () => !over);
    over = true;
    forgetSettled();
    expect(toastStore.get().toast).toBeNull();
  });

  it('replaces a result with whatever is said next', () => {
    showResult('first');
    showResult('second');
    expect(toastStore.get()).toEqual({ toast: { kind: 'result', text: 'second', actions: [] }, waiting: [] });
    showProblem('broken');
    expect(toastStore.get()).toMatchObject({ toast: { kind: 'problem', text: 'broken' }, waiting: [] });
  });

  it('shows what was said last, and brings every problem back until it is closed itself', () => {
    showProblem('one');
    showResult('replaced');
    showProblem('two');
    showResult('latest');

    const seen = [toastText()];
    for (let count = 0; count < 3; count += 1) {
      closeToast();
      seen.push(toastText());
    }
    expect(seen).toEqual(['latest', 'two', 'one', null]);
  });

  it('shows a change with its step over a problem', () => {
    const session = new SessionStore();
    session.openDocument({ name: 'a.pdf', bytes: new Uint8Array([1]), sha256: 'a', pageCount: 1 });
    session.setOverlays(session.active?.id ?? '', { annotations: [] }, 'ann.engineEdit');
    showProblem('broken');
    showChange('1 page rotated.', session);
    expect(toastStore.get()).toMatchObject({
      toast: { kind: 'change', text: '1 page rotated.', step: historyPlace(session.active) },
      waiting: [{ kind: 'problem', text: 'broken' }],
    });
  });

  it('brings a covered problem that is said again forward, and never lists it twice', () => {
    showProblem('one');
    showProblem('two');
    showResult('saved');
    showProblem('one');
    showProblem('one');
    expect(toastText()).toBe('one');
    expect(toastStore.get().waiting.map(({ text }) => text)).toEqual(['two']);
  });

  it('takes a message back from the screen, or from under the one that covers it', () => {
    showProblem('offline');
    showProblem('broken');
    takeBackMessage('offline');
    expect(toastStore.get()).toMatchObject({ toast: { text: 'broken' }, waiting: [] });
    showProblem('offline');
    takeBackMessage('offline');
    expect(toastStore.get()).toMatchObject({ toast: { text: 'broken' }, waiting: [] });
  });

  it('knows a problem that stands, covered or not, from a result with the same words', () => {
    showResult('full');
    expect(problemStands('full')).toBe(false);
    showProblem('full');
    expect(problemStands('full')).toBe(true);
    showResult('done');
    expect(problemStands('full')).toBe(true);
    closeToast();
    closeToast();
    expect(problemStands('full')).toBe(false);
  });

  it('keeps a done line that already carries the problem, and lets it stay like a problem', () => {
    const action = { label: 'Details', run: () => undefined };
    showResult('Converted. The copy could not be stored.', action);
    showProblem('The copy could not be stored.');
    showProblem('The copy could not be stored.');
    expect(toastStore.get()).toEqual({
      toast: { kind: 'problem', text: 'Converted. The copy could not be stored.', actions: [action] },
      waiting: [],
    });
  });

  it('puts a footnote on an empty screen only', () => {
    showResultIfQuiet('restored');
    expect(toastText()).toBe('restored');
    showResultIfQuiet('something else');
    expect(toastText()).toBe('restored');
  });

  it('adds a sentence without taking the action away', () => {
    const action = { label: 'Details', run: () => undefined };
    showResult('Saved.', action);
    addToToast('More.');
    expect(toastStore.get().toast).toEqual({ kind: 'result', text: 'Saved. More.', actions: [action] });
    clearToasts();
    addToToast('Alone.');
    expect(toastText()).toBe('Alone.');
  });
});

describe('failures', () => {
  it('says why, and nothing for work that was stopped', () => {
    showFailure(new ToolError('aborted', { engine: 'model' }), t);
    expect(toastText()).toBeNull();
    showFailure(new Error('raw'), t, 'write-failed');
    expect(toastStore.get().toast).toMatchObject({
      kind: 'problem',
      text: `${t('error.write-failed.message')} ${t('error.write-failed.hint')}`,
    });
  });
});

describe('a change', () => {
  it('remembers the last step of the document it was made in, not of the one in front', () => {
    const session = new SessionStore();
    const open = (name: string) =>
      session.openDocument({ name, bytes: new Uint8Array([1]), sha256: name, pageCount: 1 });
    const first = open('a.pdf');
    session.setOverlays(first.id, { annotations: [] }, 'ann.engineEdit');
    const step = historyPlace(session.active);
    expect(step?.tabId).toBe(first.id);
    open('b.pdf');

    showChange('1 mark added.', session, first.id);
    expect(toastStore.get().toast).toEqual({ kind: 'change', text: '1 mark added.', step });
    showChange('Nothing in the history yet.', session);
    expect(toastStore.get().toast).toMatchObject({ step: null });
  });
});
