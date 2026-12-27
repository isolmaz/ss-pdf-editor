// @vitest-environment happy-dom
/**
 * The open store: what each action writes, that the page selection a handler reads is always
 * the current one, and that a component reading one field renders for that field only.
 */

import { act, cleanup, render, screen } from '@testing-library/react';
import { SessionStore } from 'pdf-model';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  askPassword,
  awaitHomeCommand,
  beginOpening,
  clearPageSelection,
  dismissPasswordPrompt,
  dropHomeCommand,
  endOpening,
  followPageSelection,
  hideStartScreen,
  initialOpenState,
  lockedTabForgotten,
  lockTab,
  openStore,
  selectAllPages,
  selectedPagesNow,
  selectPages,
  showStartScreen,
  useOpen,
} from './open-store';

beforeEach(() => openStore.set(initialOpenState()));
afterEach(cleanup);

describe('the open store', () => {
  it('starts on the start screen with nothing opening, asked, locked, ticked or waiting', () => {
    expect(openStore.get()).toEqual({
      showHomeScreen: true,
      opening: null,
      failures: [],
      dropping: false,
      passwordPrompt: null,
      waitingPrompts: [],
      promptsAnswered: 0,
      queue: null,
      unanswered: null,
      lockedTabs: new Map(),
      selectedPages: [],
      pendingHomeCommand: null,
    });
  });

  it('hides the start screen when a document is on screen and shows it again on Home', () => {
    hideStartScreen();
    expect(openStore.get().showHomeScreen).toBe(false);
    showStartScreen();
    expect(openStore.get().showHomeScreen).toBe(true);
  });

  it('marks a file as being opened until the open ends', () => {
    const file = { name: 'a.pdf', repairing: false, cancel: null };
    beginOpening(file);
    expect(openStore.get().opening).toBe(file);
    endOpening();
    expect(openStore.get().opening).toBeNull();
  });

  it('keeps the file and handle a password is asked for, and forgets them on dismissal', () => {
    const file = new File(['x'], 'locked.pdf');
    askPassword({ file, incorrect: true });
    expect(openStore.get().passwordPrompt).toEqual({ file, incorrect: true });
    dismissPasswordPrompt();
    expect(openStore.get().passwordPrompt).toBeNull();
  });

  it('remembers each password-opened tab with its password, replacing the map each time', () => {
    const before = openStore.get().lockedTabs;
    lockTab('a', 'one');
    lockTab('b', 'two');
    const locked = openStore.get().lockedTabs;
    expect(locked).not.toBe(before);
    expect([...locked]).toEqual([
      ['a', 'one'],
      ['b', 'two'],
    ]);
    expect(before.size).toBe(0);
  });

  it('forgets a closed tab’s password, replacing the map, and leaves the others and an unknown tab alone', () => {
    lockTab('a', 'one');
    lockTab('b', 'two');
    const both = openStore.get().lockedTabs;

    lockedTabForgotten('a');
    const remaining = openStore.get().lockedTabs;
    expect(remaining).not.toBe(both);
    expect([...remaining]).toEqual([['b', 'two']]);
    expect(both.get('a')).toBe('one');

    lockedTabForgotten('missing');
    expect(openStore.get().lockedTabs).toBe(remaining);
    lockedTabForgotten('b');
    expect(openStore.get().lockedTabs.size).toBe(0);
  });

  it('ticks pages, ticks all of them, and clears them', () => {
    selectPages([2, 0]);
    expect(openStore.get().selectedPages).toEqual([2, 0]);
    selectAllPages(3);
    expect(openStore.get().selectedPages).toEqual([0, 1, 2]);
    clearPageSelection();
    expect(openStore.get().selectedPages).toEqual([]);
  });

  it('does not notify when an empty selection is cleared again', () => {
    let notified = 0;
    const stop = openStore.subscribe(() => {
      notified += 1;
    });
    clearPageSelection();
    stop();
    expect(notified).toBe(0);
  });

  it('hands handlers the selection as it is now, not as it was when they were made', () => {
    const view = selectedPagesNow;
    expect(view.current).toEqual([]);
    selectPages([4]);
    expect(view.current).toEqual([4]);
  });

  it('holds the start-screen tool that waits for a file, and drops it', () => {
    awaitHomeCommand('rotate');
    expect(openStore.get().pendingHomeCommand).toBe('rotate');
    dropHomeCommand();
    expect(openStore.get().pendingHomeCommand).toBeNull();
  });
});

describe('followPageSelection', () => {
  it('drops the ticked pages when another document comes to the front, and only then', () => {
    const session = new SessionStore();
    const open = (name: string) =>
      session.openDocument({ name, bytes: new Uint8Array([1]), sha256: name, pageCount: 5 }).id;
    const first = open('a.pdf');
    const stop = followPageSelection(session);
    const afterTicking = (act: () => void) => {
      selectPages([3]);
      act();
      return openStore.get().selectedPages;
    };
    expect(afterTicking(() => session.setDirty(first, true))).toEqual([3]);
    let second = '';
    expect(
      afterTicking(() => {
        second = open('b.pdf');
      }),
    ).toEqual([]);
    expect(afterTicking(() => session.setActive(first))).toEqual([]);
    expect(afterTicking(() => session.closeTab(second))).toEqual([3]);
    expect(afterTicking(() => session.closeTab(first))).toEqual([]);
    stop();
    expect(afterTicking(() => open('c.pdf'))).toEqual([3]);
  });
});

describe('useOpen', () => {
  function Opening() {
    const opening = useOpen((state) => state.opening);
    return <p>{opening ? 'opening' : 'idle'}</p>;
  }

  it('re-renders the component when the field it selected changes', () => {
    render(<Opening />);
    expect(screen.getByText('idle')).toBeTruthy();
    act(() => beginOpening({ name: 'a.pdf', repairing: false, cancel: null }));
    expect(screen.getByText('opening')).toBeTruthy();
  });
});
