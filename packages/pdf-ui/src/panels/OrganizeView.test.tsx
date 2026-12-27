// @vitest-environment happy-dom
/**
 * The page organiser: selection by click, modifier-click, a tap and the keyboard; reordering by drag,
 * by Alt/Ctrl+arrows (a row for up and down) and by the "move to" field; the size slider; and opening
 * a page. Like the page list, the view never touches the document: every change leaves as a callback.
 */

import { act, cleanup, createEvent, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { PdfDocumentHandle } from 'pdf-core';
import type { AnnotationMark } from 'pdf-core/ops/annotations';
import { createTranslator } from 'pdf-shared';
import { useCallback, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';
import { OrganizeView, type OrganizeViewProps } from './OrganizeView';

const t = createTranslator('en');

/* The lazy-thumbnail seam: an IntersectionObserver the tests can fire. */

class FakeObserver {
  static instances: FakeObserver[] = [];
  readonly targets: Element[] = [];
  disconnected = false;
  constructor(
    readonly callback: (entries: { isIntersecting: boolean }[]) => void,
    readonly options: { rootMargin?: string },
  ) {
    FakeObserver.instances.push(this);
  }
  observe(target: Element) {
    this.targets.push(target);
  }
  disconnect() {
    this.disconnected = true;
  }
}

function reveal(holder: Element, isIntersecting = true) {
  for (const observer of FakeObserver.instances) {
    if (!observer.disconnected && observer.targets.includes(holder)) {
      act(() => observer.callback([{ isIntersecting }]));
    }
  }
}

/** The grid is 740 px wide: with the 212 px size it makes three columns. */
const GRID_WIDTH = 740;
const COLUMNS = 3;

beforeEach(() => {
  FakeObserver.instances = [];
  vi.stubGlobal('IntersectionObserver', FakeObserver);
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(GRID_WIDTH);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.documentElement.dir = '';
});

interface FakeDocument {
  readonly handle: PdfDocumentHandle;
  readonly getPageSize: Mock;
  readonly renderPage: Mock;
}

function fakeDocument(
  pageCount: number,
  labels: Promise<readonly string[] | null> | null = null,
): FakeDocument {
  const getPageSize = vi.fn(async () => ({
    width: 200,
    height: 300,
    rotation: 0,
    viewBox: [0, 0, 200, 300],
  }));
  const renderPage = vi.fn(async () => {});
  return {
    handle: {
      pageCount,
      fingerprint: null,
      getPageLabels: vi.fn(() => labels ?? Promise.resolve(null)),
      getPageSize,
      renderPage,
    } as unknown as PdfDocumentHandle,
    getPageSize,
    renderPage,
  };
}

interface Spies {
  readonly onSelectionChange: Mock;
  readonly onOpenPage: Mock;
  readonly onPageAction: Mock;
}

function newSpies(): Spies {
  return {
    onSelectionChange: vi.fn(),
    onOpenPage: vi.fn(),
    onPageAction: vi.fn(),
  };
}

/** Where the pages of a move stand once it has run. */
const shifted = ({ toIndex, pages = [] }: { toIndex: number; pages?: readonly number[] }) =>
  pages.map((_page, offset) => toIndex + offset);

function Host({
  spies,
  initial,
  movesRun = true,
  ...props
}: Partial<OrganizeViewProps> & {
  readonly document: PdfDocumentHandle;
  readonly spies: Spies;
  readonly initial: readonly number[];
  /** As the shell does, a move that runs selects the moved pages at their new place. */
  readonly movesRun?: boolean;
}) {
  const [selected, setSelected] = useState(initial);
  const onSelectionChange = useCallback(
    (pages: readonly number[]) => {
      spies.onSelectionChange(pages);
      setSelected(pages);
    },
    [spies],
  );
  const onPageAction: OrganizeViewProps['onPageAction'] = (action) => {
    spies.onPageAction(action);
    if (movesRun && action.kind === 'move') setSelected(shifted(action));
  };
  return (
    <OrganizeView
      documentId="a"
      t={t}
      currentPage={0}
      selectedPages={selected}
      onSelectionChange={onSelectionChange}
      onOpenPage={spies.onOpenPage}
      onPageAction={onPageAction}
      editing
      {...props}
    />
  );
}

function show(
  props: Partial<OrganizeViewProps> & {
    readonly initial?: readonly number[];
    readonly movesRun?: boolean;
  } = {},
) {
  const spies = newSpies();
  const { initial = [], document: given, ...rest } = props;
  const doc = fakeDocument(7);
  const document = given ?? doc.handle;
  const view = render(<Host spies={spies} initial={initial} document={document} {...rest} />);
  const again = (next: Partial<OrganizeViewProps>) =>
    view.rerender(<Host spies={spies} initial={initial} document={document} {...rest} {...next} />);
  return { ...spies, doc, user: userEvent.setup(), again, ...view };
}

const grid = () => screen.getByRole('listbox', { name: 'Organize pages' });
const card = (page: number) => screen.getByRole('option', { name: `Page ${page}` });
const selectedCards = () =>
  screen
    .getAllByRole('option')
    .filter((item) => item.getAttribute('aria-selected') === 'true')
    .map((item) => Number(item.getAttribute('data-page-option')) + 1);
const holderOf = (page: number) => card(page).querySelector('[data-thumbnail-page] > div') as HTMLElement;
const button = (name: string) => screen.getByRole('button', { name });
const isDisabled = (name: string) => button(name).hasAttribute('disabled');
const tabStop = () =>
  screen
    .getAllByRole('option')
    .filter((item) => item.getAttribute('tabindex') === '0')
    .map((item) => Number(item.getAttribute('data-page-option')) + 1);
const live = () => (document.querySelector('[aria-live="polite"]') as HTMLElement).textContent;

describe('OrganizeView grid', () => {
  it('lists every page as an option, marks the current one and says how many are selected', () => {
    show({ currentPage: 2, initial: [1, 3] });
    expect(screen.getAllByRole('option')).toHaveLength(7);
    expect(card(3).getAttribute('aria-current')).toBe('page');
    expect(card(1).hasAttribute('aria-current')).toBe(false);
    expect(selectedCards()).toEqual([2, 4]);
    expect(screen.getByText('2 page(s) selected')).toBeTruthy();
    expect(grid().getAttribute('aria-multiselectable')).toBe('true');
    expect(grid().getAttribute('aria-describedby')).toBe(screen.getByText(/Select pages, then drag/).id);
  });

  it('opens on the page that was on screen: it is in view and holds the one tab stop, and the focus stays', () => {
    const scrolled: unknown[] = [];
    vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) {
      scrolled.push(this);
    });
    const tab = document.createElement('button');
    document.body.append(tab);
    tab.focus();
    show({ currentPage: 4 });
    expect(tabStop()).toEqual([5]);
    expect(scrolled).toEqual([card(5)]);
    // The task row walks its tabs with the arrows: the organiser must not take the focus from it.
    expect(document.activeElement).toBe(tab);
    tab.remove();
  });

  it('captions each page with its number, and with the file label in front when it differs', async () => {
    const doc = fakeDocument(3, Promise.resolve(['i', '2', 'A-3']));
    show({ document: doc.handle });
    await act(async () => {});
    expect(card(1).textContent).toBe('i (1)');
    expect(card(2).textContent).toBe('2');
    expect(card(3).textContent).toBe('A-3 (3)');
  });

  it('keeps the numbers when the labels cannot be read', async () => {
    const doc = fakeDocument(2, Promise.reject(new Error('no labels')));
    show({ document: doc.handle });
    await act(async () => {});
    expect(card(2).textContent).toBe('2');
  });

  it('leaves the pages after the last one out of the selection when the document gets shorter', () => {
    const view = show({ initial: [1, 6] });
    expect(view.onSelectionChange).not.toHaveBeenCalled();
    view.again({ document: fakeDocument(5).handle });
    expect(view.onSelectionChange).toHaveBeenLastCalledWith([1]);
  });

  it('draws nothing until a card is near the window, and fits a tall page to its cell', async () => {
    const doc = fakeDocument(3);
    show({ document: doc.handle });
    expect(doc.getPageSize).not.toHaveBeenCalled();
    const observer = FakeObserver.instances.find((item) => item.targets.includes(holderOf(2)));
    expect((observer as FakeObserver).options.rootMargin).toBe('240px');
    reveal(holderOf(2));
    await act(async () => {});
    expect(doc.getPageSize).toHaveBeenCalledExactlyOnceWith(1, 1);
    // A 200 × 300 page in a 212 px cell that is at most 301 px tall: 301 / 300 of its size.
    const options = (doc.renderPage.mock.calls[0] as unknown as [number, unknown, { scale: number }])[2];
    expect(options.scale).toBeCloseTo(301 / 300);
    const box = card(2).querySelector('[data-thumbnail-page]') as HTMLElement;
    expect(box.style.width).toBe('201px');
    expect(box.style.height).toBe('301px');
    expect(card(1).querySelector('canvas')).toBeNull();
  });

  it('draws the session marks of a page over its thumbnail', async () => {
    const mark: AnnotationMark = {
      id: 'm',
      kind: 'highlight',
      pageIndex: 1,
      quads: [[10, 10, 100, 30]],
      color: '#ffee00',
      opacity: 0.4,
      contents: '',
      author: '',
      createdAt: '2026-05-01T10:00:00.000Z',
    };
    show({ marks: [mark] });
    reveal(holderOf(2));
    reveal(holderOf(1));
    await act(async () => {});
    expect(card(2).querySelectorAll('[data-thumbnail-marks] > div')).toHaveLength(1);
    expect(card(1).querySelector('[data-thumbnail-marks]')).toBeNull();
  });

  it('draws a page again when the document version changes', async () => {
    const doc = fakeDocument(2);
    const view = show({ document: doc.handle, version: 'a' });
    reveal(holderOf(1));
    await act(async () => {});
    expect(doc.renderPage).toHaveBeenCalledTimes(1);
    const pressed = card(1).querySelector('[data-thumbnail-page]');
    view.again({ version: 'b' });
    expect(card(1).querySelector('[data-thumbnail-page]')).toBe(pressed);
    reveal(holderOf(1));
    await act(async () => {});
    expect(doc.renderPage).toHaveBeenCalledTimes(2);
  });
});

describe('OrganizeView documents', () => {
  it('shows no picture of the document before when another one takes its place', async () => {
    const view = show({ document: fakeDocument(2).handle, documentId: 'a', version: 'source' });
    reveal(holderOf(1));
    await waitFor(() => expect(holderOf(1).querySelector('canvas')).not.toBeNull());

    view.again({ document: fakeDocument(2).handle, documentId: 'b', version: 'source' });
    expect(holderOf(1).querySelector('canvas')).toBeNull();
  });
});

describe('OrganizeView size', () => {
  it('opens on the second size on a narrow screen and the third on a wide one', () => {
    // Two of these cells and the space around them fit: 2 × 168 + 48, or 2 × 120 + 48.
    for (const [width, cell] of [
      [390, 168],
      [375, 120],
      [320, 120],
    ] as const) {
      vi.stubGlobal('innerWidth', width);
      const narrow = show();
      expect(grid().style.gridTemplateColumns).toBe(`repeat(auto-fill, minmax(${cell}px, 1fr))`);
      narrow.unmount();
    }
    vi.stubGlobal('innerWidth', 1440);
    show();
    expect(grid().style.gridTemplateColumns).toBe('repeat(auto-fill, minmax(220px, 1fr))');
  });

  it('follows the slider: the cells and the thumbnails are drawn at the chosen width', async () => {
    const doc = fakeDocument(2);
    show({ document: doc.handle });
    const slider = screen.getByRole('slider', { name: 'Thumbnail size' });
    expect(slider.getAttribute('max')).toBe('3');
    fireEvent.change(slider, { target: { value: '3' } });
    expect(grid().style.gridTemplateColumns).toBe('repeat(auto-fill, minmax(288px, 1fr))');
    reveal(holderOf(1));
    await act(async () => {});
    // 280 px wide, at most 398 px tall: the page's 1.5 ratio is taller than 1.42, so the height decides.
    const options = (doc.renderPage.mock.calls.at(-1) as unknown as [number, unknown, { scale: number }])[2];
    expect(options.scale).toBeCloseTo(398 / 300);
    fireEvent.change(slider, { target: { value: '0' } });
    expect(grid().style.gridTemplateColumns).toBe('repeat(auto-fill, minmax(120px, 1fr))');
  });
});

describe('OrganizeView selection', () => {
  it('selects the page clicked, Ctrl toggles, Shift takes a range, the grid’s own space clears', () => {
    const { onOpenPage } = show();
    fireEvent.click(card(2));
    expect(selectedCards()).toEqual([2]);
    expect(screen.getAllByText('1 page(s) selected')).toBeTruthy();
    fireEvent.click(card(5), { ctrlKey: true });
    expect(selectedCards()).toEqual([2, 5]);
    fireEvent.click(card(2), { metaKey: true });
    expect(selectedCards()).toEqual([5]);
    // The anchor is the page last toggled, even when the toggle took it out.
    fireEvent.click(card(7), { shiftKey: true });
    expect(selectedCards()).toEqual([2, 3, 4, 5, 6, 7]);
    fireEvent.click(grid());
    expect(selectedCards()).toEqual([]);
    // Shift with no anchor is a plain click.
    fireEvent.click(card(4), { shiftKey: true });
    expect(selectedCards()).toEqual([4]);
    // A click selects; it never opens the page.
    expect(onOpenPage).not.toHaveBeenCalled();
  });

  it('toggles a page with a tap, because a finger has no Ctrl', () => {
    show();
    const tap = (page: number) => {
      const event = createEvent.click(card(page));
      Object.defineProperty(event, 'pointerType', { value: 'touch' });
      fireEvent(card(page), event);
    };
    tap(1);
    tap(3);
    expect(selectedCards()).toEqual([1, 3]);
    tap(1);
    expect(selectedCards()).toEqual([3]);
  });

  it('takes the focus of the pages it covers to the card of the page that was read, and no other focus', () => {
    // The body holds the grid, as the page area does in the shell.
    const first = show({ currentPage: 2 });
    expect(document.activeElement).toBe(card(3));
    first.unmount();
    const tab = document.body.appendChild(document.createElement('button'));
    tab.focus();
    show({ currentPage: 2 });
    expect(document.activeElement).toBe(tab);
    tab.remove();
  });

  it('takes all and none from the line above the grid, and hands the focus back to the page', async () => {
    const { user } = show();
    expect(isDisabled('Clear selection')).toBe(true);
    await user.click(button('Select all'));
    expect(selectedCards()).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(live()).toBe('7 page(s) selected');
    await user.click(button('Clear selection'));
    expect(selectedCards()).toEqual([]);
    // The button is off now, so it cannot keep the focus.
    expect(document.activeElement).toBe(card(1));
  });

  it('walks the grid with the arrows: a page left and right, a row up and down, and stops at the ends', async () => {
    const { user } = show();
    card(1).focus();
    await user.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(card(2));
    expect(tabStop()).toEqual([2]);
    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(card(2 + COLUMNS));
    await user.keyboard('{ArrowDown}{ArrowDown}');
    expect(document.activeElement).toBe(card(7));
    await user.keyboard('{ArrowUp}');
    expect(document.activeElement).toBe(card(4));
    await user.keyboard('{ArrowLeft}');
    expect(document.activeElement).toBe(card(3));
    await user.keyboard('{Home}');
    expect(document.activeElement).toBe(card(1));
    await user.keyboard('{ArrowUp}{ArrowLeft}');
    expect(document.activeElement).toBe(card(1));
    await user.keyboard('{End}');
    expect(document.activeElement).toBe(card(7));
    // Walking does not select.
    expect(selectedCards()).toEqual([]);
  });

  it('walks the other way with the left and right arrows in a right-to-left interface', async () => {
    document.documentElement.dir = 'rtl';
    const { user } = show();
    card(3).focus();
    await user.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(card(2));
    await user.keyboard('{ArrowLeft}{ArrowLeft}');
    expect(document.activeElement).toBe(card(4));
  });

  it('selects with Space, takes all with Ctrl+A, and leaves other keys alone', async () => {
    const { user } = show();
    card(2).focus();
    await user.keyboard(' ');
    expect(selectedCards()).toEqual([2]);
    await user.keyboard('{ArrowRight} ');
    expect(selectedCards()).toEqual([2, 3]);
    await user.keyboard(' ');
    expect(selectedCards()).toEqual([2]);
    await user.keyboard('{Control>}a{/Control}');
    expect(selectedCards()).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(live()).toBe('7 page(s) selected');
    await user.keyboard('x');
    expect(selectedCards()).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it('opens the page with Enter or a double click', async () => {
    const { user, onOpenPage } = show();
    card(3).focus();
    await user.keyboard('{Enter}');
    expect(onOpenPage).toHaveBeenLastCalledWith(2);
    fireEvent.doubleClick(card(5));
    expect(onOpenPage).toHaveBeenLastCalledWith(4);
    // Between the cards there is nothing to open.
    fireEvent.doubleClick(grid());
    expect(onOpenPage).toHaveBeenCalledTimes(2);
  });

  it('deletes the selection with Delete or Backspace, but never every page', async () => {
    const { user, onPageAction } = show({ initial: [0, 1] });
    card(2).focus();
    await user.keyboard('{Delete}');
    expect(onPageAction).toHaveBeenLastCalledWith({ kind: 'delete', pages: [0, 1] });
    await user.keyboard('{Backspace}');
    expect(onPageAction).toHaveBeenCalledTimes(2);
    await user.keyboard('{Control>}a{/Control}{Delete}');
    expect(onPageAction).toHaveBeenCalledTimes(2);
  });

  it('does not delete with nothing selected or while viewing', async () => {
    const empty = show();
    card(1).focus();
    await empty.user.keyboard('{Delete}');
    expect(empty.onPageAction).not.toHaveBeenCalled();
    cleanup();
    const viewing = show({ initial: [0], editing: false });
    card(1).focus();
    await viewing.user.keyboard('{Delete}');
    expect(viewing.onPageAction).not.toHaveBeenCalled();
  });

  it('answers keys only for the cards: the field above the grid keeps its own', async () => {
    const { user, onPageAction } = show({ initial: [0, 1] });
    const field = screen.getByRole('spinbutton', { name: 'Move to position' });
    await user.click(field);
    await user.keyboard('{Delete}{Control>}a{/Control}');
    expect(onPageAction).not.toHaveBeenCalled();
    expect(selectedCards()).toEqual([1, 2]);
  });

  it('announces the selection in a live region', async () => {
    const { user } = show();
    await user.click(card(1));
    expect(live()).toBe('1 page(s) selected');
  });
});

describe('OrganizeView reordering', () => {
  it('moves the selection a page with Alt+arrows, keeps it on the moved page and says where it went', async () => {
    const { user, onPageAction, onSelectionChange } = show({ initial: [1] });
    card(2).focus();
    await user.keyboard('{Alt>}{ArrowRight}{/Alt}');
    expect(onPageAction).toHaveBeenLastCalledWith({ kind: 'move', toIndex: 2, pages: [1] });
    expect(selectedCards()).toEqual([3]);
    // The focus follows the page.
    expect(document.activeElement).toBe(card(3));
    expect(tabStop()).toEqual([3]);
    expect(live()).toBe('Moved to position 3.');
    await user.keyboard('{Control>}{ArrowLeft}{/Control}');
    expect(onPageAction).toHaveBeenLastCalledWith({ kind: 'move', toIndex: 1, pages: [2] });
    // The shell selects the moved pages; the view only asks for the move.
    expect(onSelectionChange).not.toHaveBeenCalled();
  });

  it('says and shows nothing of a move that waits or was refused', async () => {
    const { user } = show({ initial: [1], movesRun: false });
    card(2).focus();
    await user.keyboard('{Alt>}{ArrowRight}{/Alt}');
    expect(selectedCards()).toEqual([2]);
    expect(document.activeElement).toBe(card(2));
    expect(live()).toBe('');
    // Choosing the page at that place later is no move.
    await user.click(card(3));
    expect(live()).toBe('1 page(s) selected');
  });

  it('moves a whole row with Alt+Up and Alt+Down, and clamps to the ends', async () => {
    const { user, onPageAction } = show({ initial: [2, 4] });
    card(3).focus();
    await user.keyboard('{Alt>}{ArrowDown}{/Alt}');
    // The block's first page moves down a row of three: 2 → 5.
    expect(onPageAction).toHaveBeenLastCalledWith({ kind: 'move', toIndex: 2 + COLUMNS, pages: [2, 4] });
    await user.keyboard('{Alt>}{ArrowDown}{/Alt}');
    expect(onPageAction).toHaveBeenCalledTimes(1);
    await user.keyboard('{Alt>}{ArrowUp}{/Alt}');
    expect(onPageAction).toHaveBeenLastCalledWith({ kind: 'move', toIndex: 2, pages: [5, 6] });
    await user.keyboard('{Alt>}{ArrowUp}{/Alt}');
    expect(onPageAction).toHaveBeenLastCalledWith({ kind: 'move', toIndex: 0, pages: [2, 3] });
  });

  it('does nothing at the start, with no selection or while viewing', async () => {
    const { user, onPageAction } = show({ initial: [0] });
    card(1).focus();
    await user.keyboard('{Alt>}{ArrowLeft}{/Alt}');
    expect(onPageAction).not.toHaveBeenCalled();
    cleanup();
    const none = show();
    card(2).focus();
    await none.user.keyboard('{Alt>}{ArrowRight}{/Alt}');
    expect(none.onPageAction).not.toHaveBeenCalled();
    cleanup();
    const viewing = show({ initial: [1], editing: false });
    card(2).focus();
    await viewing.user.keyboard('{Alt>}{ArrowRight}{/Alt}');
    expect(viewing.onPageAction).not.toHaveBeenCalled();
  });

  it('moves to a typed position, clearing the field, and the focus goes along', async () => {
    const { user, onPageAction } = show({ initial: [0, 1] });
    const field = screen.getByRole('spinbutton', { name: 'Move to position' }) as HTMLInputElement;
    expect(isDisabled('Move')).toBe(true);
    expect(field.max).toBe('6');
    await user.type(field, '4');
    await user.click(button('Move'));
    expect(onPageAction).toHaveBeenLastCalledWith({ kind: 'move', toIndex: 3, pages: [0, 1] });
    expect(selectedCards()).toEqual([4, 5]);
    expect(field.value).toBe('');
    expect(document.activeElement).toBe(card(4));
  });

  it('leaves the focus where the user took it when a move runs later', async () => {
    const { user, again } = show({ initial: [1], movesRun: false });
    const outside = document.body.appendChild(document.createElement('button'));
    card(2).focus();
    await user.keyboard('{Alt>}{ArrowRight}{/Alt}');
    outside.focus();
    again({ selectedPages: [2] });
    expect(live()).toBe('Moved to position 3.');
    expect(document.activeElement).toBe(outside);
    outside.remove();
  });

  it('says a move ran when it did, not when the one before it did', async () => {
    const { user, again } = show({ initial: [1], movesRun: false });
    card(2).focus();
    await user.keyboard('{Alt>}{ArrowRight}{/Alt}');
    await user.click(card(6));
    await user.keyboard('{Alt>}{ArrowLeft}{/Alt}');
    again({ selectedPages: [2] });
    expect(live()).not.toContain('Moved');
    expect(document.activeElement).toBe(card(6));
    again({ selectedPages: [4] });
    expect(live()).toBe('Moved to position 5.');
    expect(document.activeElement).toBe(card(5));
  });

  it('offers no move with nothing selected or while viewing, where pages can still be selected', async () => {
    const field = () => screen.getByRole('spinbutton', { name: 'Move to position' });
    show();
    expect(field().hasAttribute('disabled')).toBe(true);
    cleanup();
    const { user } = show({ editing: false });
    await user.click(card(1));
    expect(selectedCards()).toEqual([1]);
    expect(field().hasAttribute('disabled')).toBe(true);
  });

  describe('by dragging', () => {
    interface DragInit {
      readonly clientX?: number;
      readonly relatedTarget?: Element | null;
      readonly dataTransfer?: object;
    }
    const send = (
      name: 'dragStart' | 'dragOver' | 'dragLeave' | 'dragEnd' | 'drop',
      target: Element,
      init: DragInit = {},
    ) => {
      const event = createEvent[name](target);
      for (const [key, value] of Object.entries(init)) Object.defineProperty(event, key, { value });
      return fireEvent(target, event);
    };
    const transfer = () => ({ setData: vi.fn(), effectAllowed: '', dropEffect: '' });
    /** The card occupies x = 100 … 200: its first half is left of x = 150. */
    const frame = (page: number) => {
      card(page).getBoundingClientRect = () => new DOMRect(100, 0, 100, 100);
    };
    const indicators = () =>
      [...grid().querySelectorAll('[data-drop]')].map((item) => [
        item.getAttribute('data-drop'),
        Number(item.parentElement?.getAttribute('data-page-option')) + 1,
      ]);

    it('refuses to start a drag while viewing, and ignores one that did not start in a card', () => {
      show({ editing: false });
      expect(send('dragStart', card(1), { dataTransfer: transfer() })).toBe(false);
      expect(card(1).getAttribute('draggable')).toBe('false');
      expect(card(1).hasAttribute('title')).toBe(false);
      cleanup();
      show();
      expect(send('dragStart', grid(), { dataTransfer: transfer() })).toBe(true);
    });

    it('drags the page under the pointer, selecting it, with its number as the payload', () => {
      const { onSelectionChange } = show({ initial: [3] });
      const data = transfer();
      send('dragStart', card(2), { dataTransfer: data });
      expect(onSelectionChange).toHaveBeenLastCalledWith([1]);
      expect(data.effectAllowed).toBe('move');
      expect(data.setData).toHaveBeenCalledExactlyOnceWith('text/plain', '2');
      expect(card(2).className).toContain('opacity-40');
    });

    it('drags the whole selection when a selected page is dragged', () => {
      const { onSelectionChange } = show({ initial: [1, 4] });
      const data = transfer();
      send('dragStart', card(2), { dataTransfer: data });
      expect(onSelectionChange).not.toHaveBeenCalled();
      expect(data.setData).toHaveBeenCalledExactlyOnceWith('text/plain', '2, 5');
      expect(card(5).className).toContain('opacity-40');
      expect(card(3).className).not.toContain('opacity-40');
    });

    it('shows the line on the side of the card the pointer is on, and the other side right to left', () => {
      show();
      send('dragStart', card(1), { dataTransfer: transfer() });
      frame(4);
      send('dragOver', card(4), { clientX: 120, dataTransfer: transfer() });
      expect(indicators()).toEqual([['before', 4]]);
      send('dragOver', card(4), { clientX: 180, dataTransfer: transfer() });
      expect(indicators()).toEqual([['after', 4]]);
      // The same place again changes nothing.
      send('dragOver', card(4), { clientX: 190, dataTransfer: transfer() });
      expect(indicators()).toEqual([['after', 4]]);
      document.documentElement.dir = 'rtl';
      send('dragOver', card(4), { clientX: 180, dataTransfer: transfer() });
      expect(indicators()).toEqual([['before', 4]]);
    });

    it('accepts the drag over the grid’s own space, and leaves a file dragged in alone', () => {
      show();
      expect(send('dragOver', grid(), { dataTransfer: transfer() })).toBe(true);
      send('dragStart', card(1), { dataTransfer: transfer() });
      const data = transfer();
      expect(send('dragOver', grid(), { dataTransfer: data })).toBe(false);
      expect(data.dropEffect).toBe('move');
      expect(indicators()).toEqual([]);
    });

    it('drops the dragged page where the line is, counting the order that remains', () => {
      const { onPageAction } = show();
      send('dragStart', card(1), { dataTransfer: transfer() });
      frame(4);
      send('dragOver', card(4), { clientX: 180, dataTransfer: transfer() });
      expect(send('drop', card(4), { dataTransfer: transfer() })).toBe(false);
      // After page 4, with page 1 out of the way: the third place.
      expect(onPageAction).toHaveBeenLastCalledWith({ kind: 'move', toIndex: 3, pages: [0] });
      expect(selectedCards()).toEqual([4]);
      expect(indicators()).toEqual([]);
    });

    it('drops several selected pages as one block before the card', () => {
      const { onPageAction } = show({ initial: [4, 5] });
      send('dragStart', card(6), { dataTransfer: transfer() });
      frame(2);
      send('dragOver', card(2), { clientX: 120, dataTransfer: transfer() });
      send('drop', card(2), { dataTransfer: transfer() });
      expect(onPageAction).toHaveBeenLastCalledWith({ kind: 'move', toIndex: 1, pages: [4, 5] });
      expect(selectedCards()).toEqual([2, 3]);
    });

    it('drops on the grid’s own space after the last page', () => {
      const { onPageAction } = show();
      send('dragStart', card(2), { dataTransfer: transfer() });
      send('drop', grid(), { dataTransfer: transfer() });
      expect(onPageAction).toHaveBeenLastCalledWith({ kind: 'move', toIndex: 6, pages: [1] });
    });

    it('ignores a drop that no drag in the view started', () => {
      const { onPageAction } = show();
      expect(send('drop', grid(), { dataTransfer: transfer() })).toBe(false);
      expect(onPageAction).not.toHaveBeenCalled();
    });

    it('takes the line away when the pointer leaves the grid or the drag ends, and moves nothing', () => {
      const { onPageAction } = show();
      send('dragStart', card(1), { dataTransfer: transfer() });
      frame(3);
      send('dragOver', card(3), { clientX: 120, dataTransfer: transfer() });
      expect(indicators()).toHaveLength(1);
      // Moving between two cards stays inside the grid.
      send('dragLeave', card(3), { relatedTarget: card(2) });
      expect(indicators()).toHaveLength(1);
      send('dragLeave', card(3), { relatedTarget: document.body });
      expect(indicators()).toEqual([]);
      send('dragOver', card(3), { clientX: 120, dataTransfer: transfer() });
      send('dragEnd', card(1));
      expect(indicators()).toEqual([]);
      expect(card(1).className).not.toContain('opacity-40');
      expect(onPageAction).not.toHaveBeenCalled();
    });
  });
});

describe('OrganizeView keys on screen', () => {
  it('says how a page is moved while one has the keyboard, for what is selected now', async () => {
    const { user, again } = show();
    const hint = () => document.querySelector('[data-organize-keys]')?.textContent ?? null;
    act(() => card(1).focus());
    expect(hint()).toBe('Space selects this page, then Alt + an arrow key moves it.');
    await user.keyboard(' ');
    expect(hint()).toBe('Alt + an arrow key moves the selected pages.');
    // Nothing can be moved in a document that cannot be edited.
    again({ editing: false });
    expect(hint()).toBeNull();
    again({ editing: true });
    act(() => button('Select all').focus());
    expect(hint()).toBeNull();
  });
});

describe('OrganizeView focus while a change is made', () => {
  it('puts the focus back on a field that kept its element', () => {
    const view = show({ initial: [1] });
    const field = screen.getByRole('spinbutton', { name: 'Move to position' });
    field.focus();
    // The browser drops the focus of a field that turns off; the test does it where it can.
    field.blur();
    expect(document.activeElement).toBe(document.body);
    view.again({ editing: false });
    view.again({ editing: true });
    expect(document.activeElement).toBe(field);
  });

  it('puts the focus on the last page when the one that had it was deleted', () => {
    const view = show({ initial: [6] });
    card(7).focus();
    view.again({ document: fakeDocument(6).handle });
    expect(document.activeElement).toBe(card(6));
  });

  it('does not take the focus when it left for a control outside the view', () => {
    const view = show({ initial: [1] });
    const outside = document.body.appendChild(document.createElement('button'));
    button('Select all').focus();
    outside.focus();
    // That control turns off while its work runs, which drops the focus.
    outside.blur();
    view.again({ editing: false });
    view.again({ editing: true });
    expect(document.activeElement).toBe(document.body);
    outside.remove();
  });

  it('leaves the focus alone when it is still somewhere in the view', () => {
    const view = show({ initial: [1] });
    card(4).focus();
    view.again({ editing: false });
    view.again({ editing: true });
    expect(document.activeElement).toBe(card(4));
  });
});
