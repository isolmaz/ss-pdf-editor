// @vitest-environment happy-dom
/** The message on screen: how long it stays, what stops its time, its role and its "Undo". */

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { SessionStore } from 'pdf-model';
import { createTranslator, type MessageKey } from 'pdf-shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { coreStore, initialCoreState } from '../features/core/core-store';
import { panelStepsChanged } from '../features/core/panel-steps';
import { toastText } from '../features/core/toast.fixtures';
import { clearToasts, showChange, showProblem, showResult } from '../features/core/toast-store';
import { ToastHost } from './Toast';

const t = createTranslator('en');
const onUndo = vi.fn();
let session: SessionStore;

const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));
const mark = (labelKey: MessageKey) =>
  session.setOverlays(session.active?.id ?? '', { annotations: [labelKey] }, labelKey);
const undo = () => screen.queryByRole('button', { name: t('op.undo') });

beforeEach(() => {
  vi.useFakeTimers();
  onUndo.mockClear();
  coreStore.set(initialCoreState());
  clearToasts();
  panelStepsChanged(null);
  session = new SessionStore();
  session.openDocument({ name: 'a.pdf', bytes: new Uint8Array([1]), sha256: 'a', pageCount: 1 });
  render(<ToastHost t={t} session={session} onUndo={onUndo} />);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('how long a message stays', () => {
  it('is 6 seconds for a result, 8 for a change and no limit for a problem', () => {
    act(() => showResult('downloaded'));
    wait(5900);
    expect(toastText()).toBe('downloaded');
    wait(200);
    expect(toastText()).toBeNull();

    act(() => showChange('moved', session));
    wait(7900);
    expect(toastText()).toBe('moved');
    wait(200);
    expect(toastText()).toBeNull();

    act(() => showProblem('broken'));
    wait(600_000);
    expect(toastText()).toBe('broken');
  });

  it.each([
    ['the pointer', fireEvent.pointerEnter, fireEvent.pointerLeave],
    ['the focus', fireEvent.focusIn, fireEvent.focusOut],
  ])('stops counting while %s is on it and goes on with what was left', (_what, enter, leave) => {
    act(() => showResult('downloaded'));
    const card = screen.getByText('downloaded').parentElement as HTMLElement;
    wait(4000);
    enter(card);
    wait(60_000);
    expect(toastText()).toBe('downloaded');
    leave(card);
    wait(1900);
    expect(toastText()).toBe('downloaded');
    wait(200);
    expect(toastText()).toBeNull();
  });

  it('stays while the focus goes from one of its buttons to another', () => {
    act(() => showResult('downloaded', { label: 'Details', run: vi.fn() }));
    const details = screen.getByRole('button', { name: 'Details' });
    const close = screen.getByRole('button', { name: t('op.close') });
    fireEvent.focusIn(details);
    fireEvent.focusOut(details, { relatedTarget: close });
    wait(60_000);
    expect(toastText()).toBe('downloaded');
    fireEvent.focusOut(close, { relatedTarget: document.body });
    wait(6100);
    expect(toastText()).toBeNull();
  });

  it('starts anew for the message that takes its place', () => {
    act(() => showResult('first'));
    wait(5000);
    act(() => showResult('second'));
    wait(5000);
    expect(toastText()).toBe('second');
  });
});

describe('how a message is told', () => {
  it('is a status, or an alert for a problem, and takes no focus', () => {
    act(() => showResult('downloaded'));
    expect(screen.getByRole('status').textContent).toContain('downloaded');
    expect(screen.getByRole('alert').textContent).toBe('');

    act(() => showProblem('broken'));
    expect(screen.getByRole('alert').textContent).toContain('broken');
    expect(screen.getByRole('status').textContent).toBe('');
    expect(document.activeElement).toBe(document.body);
  });

  it('closes and runs its action', () => {
    const run = vi.fn();
    act(() => showProblem('blocked', { label: 'Review', run }));
    fireEvent.click(screen.getByRole('button', { name: 'Review' }));
    expect(run).toHaveBeenCalledOnce();
    expect(toastText()).toBeNull();
  });

  it('leaves the page once it has faded', () => {
    act(() => showResult('downloaded'));
    fireEvent.click(screen.getByRole('button', { name: t('op.close') }));
    expect(screen.queryByText('downloaded')).not.toBeNull();
    wait(200);
    expect(screen.queryByText('downloaded')).toBeNull();
  });
});

describe('Undo in the message', () => {
  it('is the history step, and closes the message', () => {
    act(() => {
      mark('ann.engineEdit');
      showChange('1 mark added.', session);
    });
    fireEvent.click(undo() as HTMLElement);
    expect(onUndo).toHaveBeenCalledOnce();
    expect(toastText()).toBeNull();
  });

  it('goes when another change makes it wrong, and the message stays', () => {
    act(() => {
      mark('ann.engineEdit');
      showChange('1 mark added.', session);
    });
    expect(undo()).not.toBeNull();
    act(() => mark('ann.transform'));
    expect(undo()).toBeNull();
    expect(toastText()).toBe('1 mark added.');
  });

  it('goes when the step was taken back or another document came to the front', () => {
    act(() => {
      mark('ann.engineEdit');
      showChange('1 mark added.', session);
    });
    const id = session.active?.id ?? '';
    act(() => void session.undo(id));
    expect(undo()).toBeNull();
    act(() => void session.redo(id));
    expect(undo()).not.toBeNull();
    act(
      () =>
        void session.openDocument({ name: 'b.pdf', bytes: new Uint8Array([2]), sha256: 'b', pageCount: 1 }),
    );
    expect(undo()).toBeNull();
  });

  it('waits while an open panel has edits that are not applied: Undo would take those back', () => {
    act(() => {
      mark('ann.engineEdit');
      showChange('1 mark added.', session);
      panelStepsChanged({ pending: true, undo: vi.fn(), redo: null });
    });
    expect(undo()).toBeNull();
    expect(toastText()).toBe('1 mark added.');
    act(() => panelStepsChanged({ pending: false, undo: null, redo: vi.fn() }));
    expect(undo()).not.toBeNull();
  });

  it('waits while an operation holds the document', () => {
    act(() => {
      mark('ann.engineEdit');
      showChange('1 mark added.', session);
      coreStore.set({ busy: true });
    });
    expect(undo()).toBeNull();
    act(() => coreStore.set({ busy: false }));
    expect(undo()).not.toBeNull();
  });
});
