// @vitest-environment happy-dom
/**
 * The document search against a viewer that records what it is asked: when typing searches, what the
 * keys and buttons step through, what the counter says and how often, and where the focus goes.
 */

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createTranslator } from 'pdf-shared';
import type { FindReport, ViewerApi } from 'pdf-ui/viewer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { initialSaveState, saveStore, viewerChanged } from '../save/save-store';
import { initialShellState, setTask, shellStore } from '../shell/shell-store';
import { DocumentSearch } from './DocumentSearch';
import { closeFind, findInDocument, findReported, findStore, initialFindState, openFind } from './find-store';

const t = createTranslator('tr');

let asked: string[];
let compact: boolean;

beforeEach(() => {
  vi.useFakeTimers();
  asked = [];
  compact = false;
  vi.stubGlobal('matchMedia', () => ({
    matches: compact,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  findStore.set(initialFindState());
  shellStore.set(initialShellState());
  viewerChanged({
    find: (query: string, occurrence = 0) => asked.push(`find ${query} ${occurrence}`),
    findAgain: (previous: boolean) => asked.push(previous ? 'previous' : 'next'),
    stopFind: () => asked.push('stop'),
  } as unknown as ViewerApi);
});

afterEach(() => {
  cleanup();
  saveStore.set(initialSaveState());
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const field = () => screen.getByRole('textbox', { name: 'Belgede ara' }) as HTMLInputElement;
const type = (text: string) => fireEvent.change(field(), { target: { value: text } });
const press = (key: string, init: KeyboardEventInit = {}, target: Element | Window = window) =>
  fireEvent.keyDown(target, { key, ...init });
const pass = (ms: number) => act(() => vi.advanceTimersByTime(ms));
const report = (change: Partial<FindReport>) =>
  act(() => findReported({ status: 'found', matches: 0, current: 0, ...change }));
const counter = () => screen.getByRole('status').textContent;
const step = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;

describe('typing', () => {
  it('searches once, 150 ms after the last key', () => {
    render(<DocumentSearch t={t} />);
    act(() => field().focus());
    type('su');
    pass(149);
    type('sulama');
    pass(149);
    expect(asked).toEqual([]);
    pass(1);
    expect(asked).toEqual(['find sulama 0']);
  });

  it.each(['', '   '])('counts nothing once the field holds "%s", also when a report comes late', (left) => {
    render(<DocumentSearch t={t} />);
    act(() => field().focus());
    type('su');
    pass(150);
    report({ matches: 10, current: 1 });
    expect(counter()).toBe('1 / 10');
    type(left);
    report({ matches: 12, current: 1 });
    pass(1000);
    expect(counter()).toBe('');
    for (const button of screen.getAllByRole('button')) {
      expect(button.getAttribute('aria-label') ?? button.textContent).not.toBe('');
    }
  });

  it('leaves the page organiser, which covers the matches', () => {
    render(<DocumentSearch t={t} />);
    const inPages = (start: () => void) => {
      setTask('annotate');
      setTask('pages');
      act(start);
      return shellStore.get().task;
    };
    expect(inPages(() => press('f', { ctrlKey: true }))).toBe('annotate');
    expect(inPages(() => findInDocument('su'))).toBe('annotate');
    report({ matches: 2, current: 1 });
    expect(inPages(() => press('F3'))).toBe('annotate');
    setTask('pages');
    type('sulama');
    pass(150);
    expect(shellStore.get().task).toBe('annotate');
  });

  it('searches at once with Enter, and only once', () => {
    render(<DocumentSearch t={t} />);
    act(() => field().focus());
    type('sulama');
    press('Enter', {}, field());
    pass(1000);
    expect(asked).toEqual(['find sulama 0']);
  });

  it('drops the marks when the field is emptied, and searches for no blank text', () => {
    render(<DocumentSearch t={t} />);
    act(() => field().focus());
    type('');
    type('   ');
    pass(1000);
    expect(asked).toEqual(['stop']);
  });
});

describe('stepping', () => {
  it('walks with Enter, F3 and the arrows, backwards with Shift', () => {
    render(<DocumentSearch t={t} />);
    act(() => findInDocument('sulama'));
    report({ matches: 22, current: 1 });
    asked = [];
    press('Enter', {}, field());
    press('Enter', { shiftKey: true }, field());
    press('F3');
    press('F3', { shiftKey: true });
    fireEvent.click(step('Sonraki eşleşme'));
    fireEvent.click(step('Önceki eşleşme'));
    expect(asked).toEqual(['next', 'previous', 'next', 'previous', 'next', 'previous']);
  });

  it('starts a fresh search once a rewritten document has dropped the old one', () => {
    render(<DocumentSearch t={t} />);
    act(() => findInDocument('sulama'));
    report({ matches: 22, current: 1 });
    report({ status: 'idle' });
    expect(counter()).toBe('');
    asked = [];
    fireEvent.click(step('Sonraki eşleşme'));
    expect(asked).toEqual(['find sulama 0']);
  });

  it('drops the count of the document that has left the screen, and searches the next one for the same query', () => {
    render(<DocumentSearch t={t} />);
    act(() => findInDocument('sulama'));
    report({ matches: 22, current: 1 });
    asked = [];
    const next: string[] = [];
    act(() =>
      viewerChanged({
        find: (query: string) => next.push(`find ${query}`),
        findAgain: () => next.push('again'),
        stopFind: () => next.push('stop'),
      } as unknown as ViewerApi),
    );
    expect(counter()).toBe('');
    expect(field().value).toBe('sulama');
    press('Enter', {}, field());
    expect(next).toEqual(['find sulama']);
    expect(asked).toEqual([]);
  });

  it('has its arrows off with nothing to step through', () => {
    render(<DocumentSearch t={t} />);
    act(() => openFind());
    expect([step('Önceki eşleşme').disabled, step('Sonraki eşleşme').disabled]).toEqual([true, true]);
    act(() => findInDocument('yok'));
    report({ status: 'none' });
    expect([step('Önceki eşleşme').disabled, step('Sonraki eşleşme').disabled]).toEqual([true, true]);
    asked = [];
    press('F3');
    expect(asked).toEqual([]);
  });
});

describe('the counter', () => {
  it('says that it searches, where the reader is, and that there is nothing', () => {
    render(<DocumentSearch t={t} />);
    act(() => findInDocument('sulama'));
    expect(counter()).toBe('');
    report({ status: 'searching' });
    expect(counter()).toBe('Taranıyor…');
    report({ matches: 22, current: 2 });
    expect(counter()).toBe('2 / 22');
    report({ status: 'none' });
    expect(counter()).toBe('Eşleşme yok');
    expect(screen.getByRole('status').getAttribute('aria-live')).toBe('polite');
  });

  it('tells a total that grows at most once a second, and a step at once', () => {
    render(<DocumentSearch t={t} />);
    act(() => findInDocument('sulama'));
    report({ matches: 3, current: 1 });
    report({ matches: 9, current: 1 });
    pass(500);
    report({ matches: 14, current: 1 });
    expect(counter()).toBe('1 / 3');
    pass(499);
    expect(counter()).toBe('1 / 3');
    pass(1);
    expect(counter()).toBe('1 / 14');
    report({ matches: 20, current: 1 });
    expect(counter()).toBe('1 / 14');
    report({ matches: 20, current: 2 });
    expect(counter()).toBe('2 / 20');
  });

  it('opens the result list in the left panel from its menu', async () => {
    vi.useRealTimers();
    render(<DocumentSearch t={t} />);
    act(() => findInDocument('sulama'));
    report({ matches: 22, current: 1 });
    fireEvent.click(screen.getByRole('button', { name: '1 / 22' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Tümünü listele' }));
    expect(shellStore.get().leftPanel).toEqual({ open: true, view: 'searchResults' });
    expect(findStore.get().query).toBe('sulama');
  });
});

describe('opening and closing', () => {
  it('opens with Ctrl+F, selects what the field holds, and keeps the key from the browser', () => {
    render(<DocumentSearch t={t} />);
    act(() => findInDocument('sulama'));
    expect(press('f', { ctrlKey: true })).toBe(false);
    expect(document.activeElement).toBe(field());
    expect([field().selectionStart, field().selectionEnd]).toEqual([0, 6]);
  });

  it('leaves Ctrl+F alone in a dialog', () => {
    render(<DocumentSearch t={t} />);
    const dialog = document.body.appendChild(document.createElement('div'));
    dialog.setAttribute('role', 'dialog');
    expect(press('f', { ctrlKey: true }, dialog)).toBe(true);
    expect(findStore.get().open).toBe(false);
  });

  it('closes with Escape, forgets the word and gives the focus back', () => {
    render(
      <>
        <button type="button">sayfa</button>
        <DocumentSearch t={t} />
      </>,
    );
    act(() => screen.getByRole('button', { name: 'sayfa' }).focus());
    press('f', { ctrlKey: true });
    type('sulama');
    press('Escape', {}, field());
    expect(findStore.get()).toMatchObject({ open: false, query: '' });
    expect(asked).toEqual(['stop']);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'sayfa' }));
    pass(1000);
    expect(asked).toEqual(['stop']);
  });

  it('leaves the focus on a control the reader has gone on to', () => {
    render(
      <>
        <button type="button">sayfa</button>
        <button type="button">araç</button>
        <DocumentSearch t={t} />
      </>,
    );
    act(() => screen.getByRole('button', { name: 'sayfa' }).focus());
    press('f', { ctrlKey: true });
    type('sulama');
    act(() => screen.getByRole('button', { name: 'araç' }).focus());
    act(() => void closeFind());
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'araç' }));
  });

  it('says that nothing was open to a second close', () => {
    render(<DocumentSearch t={t} />);
    act(() => openFind());
    act(() => {
      expect(closeFind()).toBe(true);
      expect(closeFind()).toBe(false);
    });
  });

  it('is an icon in the compact layout, opens over the bar and returns the focus to the icon', () => {
    compact = true;
    render(<DocumentSearch t={t} />);
    expect(screen.queryByRole('textbox')).toBeNull();
    fireEvent.click(step('Belgede ara'));
    expect(document.activeElement).toBe(field());
    fireEvent.click(step('Aramayı kapat'));
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(document.activeElement).toBe(step('Belgede ara'));
  });

  it('hands the word to find and replace, which a read-only document does not offer', () => {
    const onReplace = vi.fn();
    const view = render(<DocumentSearch t={t} onReplace={onReplace} />);
    act(() => findInDocument('sulama'));
    fireEvent.click(step('Değiştir…'));
    expect(onReplace).toHaveBeenCalledExactlyOnceWith('sulama');
    view.rerender(<DocumentSearch t={t} />);
    expect(screen.queryByRole('button', { name: 'Değiştir…' })).toBeNull();
  });

  it('ends the search when the editor goes away', () => {
    const view = render(<DocumentSearch t={t} />);
    act(() => findInDocument('sulama'));
    view.unmount();
    expect(findStore.get().open).toBe(false);
  });
});
