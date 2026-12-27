/** What is on screen when several messages are said, and which history step a change offers to undo. */

import { SessionStore } from 'pdf-model';
import { createTranslator, ToolError } from 'pdf-shared';
import { beforeEach, describe, expect, it } from 'vitest';
import { toastText } from './toast.fixtures';
import {
  addToToast,
  clearToasts,
  closeToast,
  historyPlace,
  showChange,
  showFailure,
  showProblem,
  showResult,
  showResultIfQuiet,
  toastStore,
} from './toast-store';

const t = createTranslator('en');
beforeEach(clearToasts);

describe('one message at a time', () => {
  it('replaces a result with whatever is said next', () => {
    showResult('first');
    showResult('second');
    expect(toastStore.get()).toEqual({ toast: { kind: 'result', text: 'second', actions: [] }, waiting: [] });
    showProblem('broken');
    expect(toastStore.get()).toMatchObject({ toast: { kind: 'problem', text: 'broken' }, waiting: [] });
  });

  it('keeps a problem until it is closed, then shows the other problems and the last result', () => {
    showProblem('one');
    showResult('skipped');
    showProblem('two');
    showResult('latest');

    const seen = [toastText()];
    for (let count = 0; count < 3; count += 1) {
      closeToast();
      seen.push(toastText());
    }
    expect(seen).toEqual(['one', 'two', 'latest', null]);
  });

  it('says a repeated problem once, on screen or waiting', () => {
    showProblem('one');
    showProblem('two');
    showProblem('one');
    showProblem('two');
    expect(toastStore.get().waiting.map(({ text }) => text)).toEqual(['two']);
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
