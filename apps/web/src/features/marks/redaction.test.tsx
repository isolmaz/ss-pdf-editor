// @vitest-environment happy-dom
/**
 * Drawn redaction marks: the active tab's pending overlay, one undoable step per change, and the
 * refusal that keeps an unapplied mark from leaking into Print and Snapshot.
 */

import { act, cleanup, renderHook } from '@testing-library/react';
import { SessionStore, type SessionTab } from 'pdf-model';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { pendingOverlays } from '../../operations';
import { coreStore, initialCoreState } from '../core/core-store';
import { toastText } from '../core/toast.fixtures';
import { clearToasts, closeToast, showResult } from '../core/toast-store';
import { redactionMark, t } from './marks-fixtures';
import {
  refuseUnappliedRedactions,
  showPendingRedactions,
  useRedactionMarks,
  writeRedactions,
} from './redaction';

function openSession(): SessionStore {
  const session = new SessionStore();
  session.openDocument({ name: 'a.pdf', bytes: new Uint8Array([1]), sha256: 'hash', pageCount: 1 });
  return session;
}

beforeEach(() => {
  coreStore.set(initialCoreState());
  clearToasts();
});
afterEach(cleanup);

describe('writeRedactions', () => {
  it('stores the new list on the active tab as one journal step', () => {
    const session = openSession();
    writeRedactions(session, [redactionMark('a')]);
    expect(pendingOverlays(session.active).redactions.map((item) => item.id)).toEqual(['a']);
    expect(session.active?.journal.entries.map((entry) => entry.labelKey)).toEqual(['panel.redaction']);
  });

  it('takes a function of the current list', () => {
    const session = openSession();
    writeRedactions(session, [redactionMark('a')]);
    writeRedactions(session, (current) => [...current, redactionMark('b')]);
    expect(pendingOverlays(session.active).redactions.map((item) => item.id)).toEqual(['a', 'b']);
  });

  it('does nothing without a tab', () => {
    const session = new SessionStore();
    writeRedactions(session, [redactionMark('a')]);
    expect(pendingOverlays(session.active).redactions).toEqual([]);
  });
});

describe('useRedactionMarks', () => {
  it('shows the active tab`s marks and renders again when one is added', () => {
    const session = openSession();
    const { result } = renderHook(() => useRedactionMarks(session));
    expect(result.current.redactionMarks).toEqual([]);
    act(() => result.current.setRedactionMarks([redactionMark('a')]));
    expect(result.current.redactionMarks.map((item) => item.id)).toEqual(['a']);
  });

  it('hands out a setter that stays the same while the session does', () => {
    const session = openSession();
    const { result, rerender } = renderHook(() => useRedactionMarks(session));
    const first = result.current.setRedactionMarks;
    rerender();
    expect(result.current.setRedactionMarks).toBe(first);
  });
});

describe('showPendingRedactions', () => {
  const marked = (session: SessionStore, ...ids: string[]): SessionTab => {
    writeRedactions(session, ids.map(redactionMark));
    return session.active as SessionTab;
  };

  it.each([
    [
      'are erased',
      (session: SessionStore, tab: SessionTab) => {
        session.applyOperation({
          tabId: tab.id,
          bytes: new Uint8Array([2]),
          pageCount: 1,
          labelKey: 'tool.tools.redact.label',
          engine: 'mupdf',
          steps: [],
          overlays: null,
        });
      },
    ],
    ['are removed', (session: SessionStore) => writeRedactions(session, [])],
    ['are undone', (session: SessionStore, tab: SessionTab) => session.undo(tab.id)],
    ['are closed with their document', (session: SessionStore, tab: SessionTab) => session.closeTab(tab.id)],
  ])('is taken back as soon as the marks %s, also from under a later message', (_how, clear) => {
    const session = openSession();
    const tab = marked(session, 'a');
    showPendingRedactions({ session, t }, tab, 'download');
    expect(toastText()).toBe(t('redact.blocked', { count: 1 }));
    showResult('later');
    clear(session, tab);
    expect(toastText()).toBe('later');
    closeToast();
    expect(toastText()).toBeNull();
  });

  it('stays while one of the marks waits', () => {
    const session = openSession();
    showPendingRedactions({ session, t }, marked(session, 'a', 'b'), 'other');
    const said = toastText();
    writeRedactions(session, (current) => current.slice(1));
    expect(said).not.toBeNull();
    expect(toastText()).toBe(said);
    writeRedactions(session, []);
    expect(toastText()).toBeNull();
  });

  it('is taken back for its own document, and stays while it holds for another one it was said of', () => {
    const session = openSession();
    const first = marked(session, 'a');
    showPendingRedactions({ session, t }, first, 'download');
    session.openDocument({ name: 'b.pdf', bytes: new Uint8Array([2]), sha256: 'b', pageCount: 1 });
    const second = marked(session, 'b');
    showPendingRedactions({ session, t }, second, 'download');
    writeRedactions(session, []);
    expect(toastText()).toBe(t('redact.blocked', { count: 1 }));
    session.setActive(first.id);
    writeRedactions(session, []);
    expect(toastText()).toBeNull();
  });

  it('is not kept by the marks of a document it was not said of', () => {
    const session = openSession();
    const first = marked(session, 'a');
    showPendingRedactions({ session, t }, first, 'download');
    session.openDocument({ name: 'b.pdf', bytes: new Uint8Array([2]), sha256: 'b', pageCount: 1 });
    marked(session, 'b');
    session.closeTab(first.id);
    expect(toastText()).toBeNull();
  });

  it('is said again, and taken back again, when marks wait a second time', () => {
    const session = openSession();
    for (const id of ['a', 'b']) {
      const tab = marked(session, id);
      showPendingRedactions({ session, t }, tab, 'download');
      showPendingRedactions({ session, t }, tab, 'download');
      expect(toastText()).toBe(t('redact.blocked', { count: 1 }));
      writeRedactions(session, []);
      expect(toastText()).toBeNull();
    }
  });
});

describe('refuseUnappliedRedactions', () => {
  it('lets the action through when no mark is waiting', () => {
    expect(refuseUnappliedRedactions(openSession(), t)).toBe(false);
    expect(toastText()).toBeNull();
  });

  it('refuses with the same notice as Save while a mark is unapplied', () => {
    const session = openSession();
    writeRedactions(session, [redactionMark('a')]);
    expect(refuseUnappliedRedactions(session, t)).toBe(true);
    expect(toastText()).toBe(
      `${t('error.pending-redactions.message')} ${t('error.pending-redactions.hint')}`,
    );
  });
});
