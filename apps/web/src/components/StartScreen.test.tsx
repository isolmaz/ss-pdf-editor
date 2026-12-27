// @vitest-environment happy-dom
/**
 * The start screen: the open area in its states, the other ways to begin, and the recent list read
 * from `localStorage` with its search, sort, star, remove and clear controls.
 */

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createTranslator } from 'pdf-shared';
import type { ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OpenFileInput } from '../features/open/OpenSurfaces';
import { pickWithInput } from '../features/open/open-actions';
import { persistenceStore, resetPersistence } from '../features/persistence/persistence-store';
import { manifest, memoryStorage } from '../features/persistence/vault.fixtures';
import { loadRecentDocuments, type RecentDocumentItem, saveRecentDocuments } from '../recent';
import { StartScreen } from './StartScreen';

const handles = vi.hoisted(() => ({
  deleteRecentHandle: vi.fn(async (_id: string) => undefined),
  pruneRecentHandles: vi.fn(async (_keep: ReadonlySet<string>) => undefined),
}));
vi.mock('../recent-handles', () => handles);

const t = createTranslator('en');
const NOW = Date.now();

const item = (
  id: string,
  name: string,
  sizeBytes: number,
  openedAt: number,
  starred?: boolean,
): RecentDocumentItem => ({
  id,
  name,
  sizeBytes,
  openedAt,
  pageCount: 3,
  ...(starred === undefined ? {} : { starred }),
});

function screenFor(overrides: Partial<ComponentProps<typeof StartScreen>> = {}) {
  return (
    <StartScreen
      t={t}
      dropping={false}
      opening={null}
      failures={[]}
      busy={false}
      onChoose={vi.fn()}
      onRepair={vi.fn()}
      onSelectRecent={vi.fn()}
      onStart={vi.fn()}
      openIds={new Set()}
      {...overrides}
    />
  );
}

/** The rows of the recent list. */
const rows = (container: HTMLElement) =>
  [...container.querySelectorAll<HTMLElement>('li')].filter((row) => row.querySelector('[data-remove]'));

/** The recent list's file names, top to bottom. */
function names(container: HTMLElement): (string | null | undefined)[] {
  return rows(container).map((row) => row.querySelector('[title]')?.textContent);
}

beforeEach(() => {
  localStorage.clear();
  handles.deleteRecentHandle.mockClear();
  handles.pruneRecentHandles.mockClear();
  resetPersistence();
  persistenceStore.set({ draftStorage: memoryStorage() });
});
afterEach(cleanup);

describe('StartScreen open area', () => {
  it('opens the file picked from it after a document has taken the place of the start screen', async () => {
    const onFiles = vi.fn();
    const shell = (home: boolean) => (
      <>
        {home ? screenFor({ onChoose: () => pickWithInput({ multiple: true }) }) : null}
        <OpenFileInput onFiles={onFiles} />
      </>
    );
    const { rerender } = render(shell(true));
    // The browser hands the picked files to the input whose click opened its file dialog.
    let picking: HTMLInputElement | null = null;
    const opened = (event: Event) => {
      if (event.target instanceof HTMLInputElement) picking = event.target;
    };
    window.addEventListener('click', opened);
    await userEvent.click(screen.getByRole('button', { name: t('dialog.field.chooseFile') }));
    window.removeEventListener('click', opened);

    rerender(shell(false));
    const file = new File(['%PDF-'], 'a.pdf', { type: 'application/pdf' });
    fireEvent.change(picking as unknown as HTMLInputElement, { target: { files: [file] } });

    expect(onFiles).toHaveBeenCalledExactlyOnceWith([file]);
  });
});

describe('StartScreen states of the open area', () => {
  const damaged = new File(['%PDF-'], 'broken.pdf');

  it('has one real button, and says what a file dropped on it can be and that it stays here', () => {
    render(screenFor());
    expect(screen.getByRole('heading', { level: 1 }).textContent).toContain(t('start.heading'));
    // CSS shows the wording without dropping where nothing can be dragged.
    expect(screen.getByRole('heading', { level: 1 }).textContent).toContain(t('start.headingTouch'));
    expect(screen.getByText(t('start.other'))).toBeTruthy();
    expect(screen.getByText(t('start.private'))).toBeTruthy();
    expect(document.querySelector('input[type="file"], label')).toBeNull();
  });

  it('gives a damaged file its reason and two ways on, with the focus on the repair', async () => {
    const onRepair = vi.fn();
    const onChoose = vi.fn();
    const failures = [{ name: 'broken.pdf', reason: 'It is damaged.', damaged }];
    render(screenFor({ failures, onRepair, onChoose }));

    expect(screen.getByRole('alert').textContent).toBe('broken.pdf could not be openedIt is damaged.');
    expect(screen.queryByRole('button', { name: t('dialog.field.chooseFile') })).toBeNull();
    const repair = screen.getByRole('button', { name: t('start.repair') });
    expect(document.activeElement).toBe(repair);
    await userEvent.click(repair);
    expect(onRepair).toHaveBeenCalledExactlyOnceWith(damaged);
    await userEvent.click(screen.getByRole('button', { name: t('start.chooseOther') }));
    expect(onChoose).toHaveBeenCalledOnce();
  });

  it('offers no repair for a file that is not damaged, nor for several at once', () => {
    const { rerender } = render(screenFor({ failures: [{ name: 'a.txt', reason: 'Not a PDF.' }] }));
    expect(screen.queryByRole('button', { name: t('start.repair') })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: t('start.chooseOther') }));

    const failures = [
      { name: 'broken.pdf', reason: 'It is damaged.', damaged },
      { name: 'b.txt', reason: 'Not a PDF.' },
    ];
    rerender(screenFor({ failures }));
    expect(screen.getByRole('alert').textContent).toContain('2 files could not be opened');
    expect(screen.getByRole('alert').textContent).toContain('b.txt: Not a PDF.');
    expect(screen.queryByRole('button', { name: t('start.repair') })).toBeNull();
  });

  it('names the file being opened after a moment, with the way to give it up', async () => {
    const cancel = vi.fn();
    render(screenFor({ opening: { name: 'big.pdf', repairing: false, cancel } }));
    expect(screen.queryByRole('progressbar')).toBeNull();

    expect(await screen.findByRole('progressbar', { name: 'Opening big.pdf' })).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: t('op.cancel') }));
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('says that a file is being repaired, not opened', async () => {
    render(screenFor({ opening: { name: 'broken.pdf', repairing: true, cancel: vi.fn() } }));
    expect(
      await screen.findByRole('progressbar', { name: t('start.repairing', { name: 'broken.pdf' }) }),
    ).toBeTruthy();
  });

  it('asks for the drop while files are over the window, whatever it showed', () => {
    render(screenFor({ dropping: true, failures: [{ name: 'a.txt', reason: 'Not a PDF.' }] }));
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(t('start.dropNow'));
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('StartScreen other ways to begin', () => {
  it('offers the six of them, in order, and is off while an operation runs', async () => {
    const onStart = vi.fn();
    const { rerender } = render(screenFor({ onStart }));
    const ways = () => within(screen.getByRole('region', { name: t('start.ways') })).getAllByRole('button');
    for (const way of ways()) await userEvent.click(way);
    expect(onStart.mock.calls.flat()).toEqual([
      'file.new',
      'file.convert',
      'file.create-images',
      'file.scan',
      'file.merge',
      'file.batch',
    ]);
    rerender(screenFor({ onStart, busy: true }));
    expect(ways().every((way) => (way as HTMLButtonElement).disabled)).toBe(true);
  });
});

describe('StartScreen recent list', () => {
  const seed = () =>
    saveRecentDocuments([
      item('a', 'Zebra report.pdf', 3_000, NOW - 3 * 3_600_000),
      item('b', 'Apple invoice.pdf', 5_000_000, NOW - 60_000, true),
      item('c', 'Mango notes.pdf', 2_000, NOW - 2 * 86_400_000),
    ]);
  /** Enough entries for the short list to leave some out. */
  const seedMany = () =>
    saveRecentDocuments([
      ...loadRecentDocuments(),
      ...['one', 'two', 'three'].map((name, index) =>
        item(name, `${name}.pdf`, index + 1, NOW - (index + 3) * 86_400_000),
      ),
    ]);
  const showAll = () => userEvent.click(screen.getByRole('button', { name: /^Show all/ }));

  it('lists the stored entries newest first and says nothing is recent when none are stored', () => {
    const empty = render(screenFor());
    expect(empty.getByText(t('start.recentEmpty'))).toBeTruthy();
    cleanup();

    seed();
    const { container } = render(screenFor());
    expect(names(container)).toEqual(['Apple invoice.pdf', 'Zebra report.pdf', 'Mango notes.pdf']);
  });

  it('marks the entries that are open and reopens the one chosen', async () => {
    seed();
    const onSelectRecent = vi.fn();
    const user = userEvent.setup();
    const { container } = render(screenFor({ onSelectRecent, openIds: new Set(['c']) }));

    expect(rows(container)[2]?.textContent).toContain(t('home.badge.open'));
    expect(screen.getAllByText(t('home.badge.open'))).toHaveLength(1);

    await user.click(
      screen.getByRole('button', { name: t('home.openRecent', { name: 'Zebra report.pdf' }) }),
    );
    expect(onSelectRecent).toHaveBeenCalledExactlyOnceWith(
      item('a', 'Zebra report.pdf', 3_000, NOW - 3 * 3_600_000),
    );
  });

  it('filters by the search text, folding case, and says when nothing matches', async () => {
    seed();
    seedMany();
    const user = userEvent.setup();
    const { container } = render(screenFor());
    expect(screen.queryByRole('searchbox')).toBeNull();
    await showAll();
    const search = screen.getByPlaceholderText(t('home.recent.search'));

    await user.type(search, 'MANGO');
    expect(names(container)).toEqual(['Mango notes.pdf']);

    await user.clear(search);
    await user.type(search, 'nothing like this');
    expect(names(container)).toEqual([]);
    expect(screen.getByText(t('home.noMatch'))).toBeTruthy();
  });

  it('sorts by name and by size', async () => {
    seed();
    seedMany();
    const user = userEvent.setup();
    const { container } = render(screenFor());
    expect(names(container)).toHaveLength(5);
    await showAll();
    const sort = screen.getByRole('combobox');

    await user.selectOptions(sort, 'name');
    expect(names(container)).toEqual([
      'Apple invoice.pdf',
      'Mango notes.pdf',
      'one.pdf',
      'three.pdf',
      'two.pdf',
      'Zebra report.pdf',
    ]);

    await user.selectOptions(sort, 'size');
    expect(names(container).slice(0, 3)).toEqual([
      'Apple invoice.pdf',
      'Zebra report.pdf',
      'Mango notes.pdf',
    ]);
  });

  it('stars an entry, lists it among the starred, and unstars it', async () => {
    seed();
    const user = userEvent.setup();
    const { container } = render(screenFor());
    const row = (name: string) => rows(container)[names(container).indexOf(name)] as HTMLElement;

    await user.click(within(row('Mango notes.pdf')).getByRole('button', { name: /^Star:/ }));
    expect(
      loadRecentDocuments()
        .filter((entry) => entry.starred === true)
        .map((entry) => entry.id),
    ).toEqual(['b', 'c']);

    await user.click(screen.getByRole('button', { name: t('home.starredTab') }));
    expect(names(container)).toEqual(['Apple invoice.pdf', 'Mango notes.pdf']);

    await user.click(within(row('Apple invoice.pdf')).getByRole('button', { name: /^Star:/, pressed: true }));
    expect(names(container)).toEqual(['Mango notes.pdf']);
  });

  it('keeps what the list stores behind an info button', async () => {
    seed();
    const user = userEvent.setup();
    render(screenFor());
    const about = screen.getByRole('button', { name: t('home.recent.about') });

    expect(about.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText(t('home.recent.stores'))).toBeNull();

    await user.click(about);
    expect(about.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText(t('home.recent.stores')).id).toBe(about.getAttribute('aria-controls'));

    await user.click(about);
    expect(screen.queryByText(t('home.recent.stores'))).toBeNull();
  });

  it('says nothing is starred when no entry is', async () => {
    saveRecentDocuments([item('a', 'one.pdf', 1, NOW)]);
    const user = userEvent.setup();
    render(screenFor());

    await user.click(screen.getByRole('button', { name: t('home.starredTab') }));
    expect(screen.getByText(t('home.noStarred'))).toBeTruthy();
  });

  it('follows a list that was emptied from Settings or another window', () => {
    seed();
    const { container, unmount } = render(screenFor());
    expect(names(container)).toHaveLength(3);
    saveRecentDocuments([]);
    act(() => void window.dispatchEvent(new Event('storage')));
    expect(names(container)).toEqual([]);
    unmount();
  });

  it('gives the focus to the next row when one is removed', async () => {
    seed();
    render(screenFor());
    const removes = (name: string) =>
      screen.getByRole('button', { name: `${t('home.removeFromList')}: ${name}` });
    await userEvent.click(removes('Zebra report.pdf'));
    await vi.waitFor(() => expect(document.activeElement).toBe(removes('Mango notes.pdf')));
  });

  it('removes one entry and forgets its file handle', async () => {
    seed();
    const user = userEvent.setup();
    const { container } = render(screenFor());

    await user.click(screen.getByRole('button', { name: `${t('home.removeFromList')}: Zebra report.pdf` }));

    expect(names(container)).toEqual(['Apple invoice.pdf', 'Mango notes.pdf']);
    expect(loadRecentDocuments().map((entry) => entry.id)).toEqual(['b', 'c']);
    expect(handles.deleteRecentHandle).toHaveBeenCalledExactlyOnceWith('a');
    // An earlier opening of the same file left a handle no entry names: it goes as well.
    await vi.waitFor(() =>
      expect(handles.pruneRecentHandles).toHaveBeenCalledExactlyOnceWith(new Set(['b', 'c'])),
    );
  });

  it('clears the list only after the confirmation, and prunes every handle nothing else needs', async () => {
    seed();
    const user = userEvent.setup();
    const { container } = render(screenFor());

    await user.click(screen.getByRole('button', { name: t('home.clearList') }));
    await user.click(screen.getByRole('button', { name: t('home.clearNo') }));
    expect(names(container)).toHaveLength(3);
    expect(screen.queryByRole('alert')).toBeNull();

    await user.click(screen.getByRole('button', { name: t('home.clearList') }));
    await user.click(screen.getByRole('button', { name: t('home.clearYes') }));
    expect(names(container)).toEqual([]);
    expect(loadRecentDocuments()).toEqual([]);
    await vi.waitFor(() => expect(handles.pruneRecentHandles).toHaveBeenCalledExactlyOnceWith(new Set()));
  });

  it('keeps the handle of a document that is open and of one the vault holds a draft for', async () => {
    seed();
    const storage = memoryStorage();
    storage.drafts.set('drafted', manifest('drafted'));
    persistenceStore.set({ draftStorage: storage });
    const user = userEvent.setup();
    render(screenFor({ openIds: new Set(['b']) }));

    await user.click(screen.getByRole('button', { name: t('home.clearList') }));
    await user.click(screen.getByRole('button', { name: t('home.clearYes') }));

    await vi.waitFor(() =>
      expect(handles.pruneRecentHandles).toHaveBeenCalledExactlyOnceWith(new Set(['b', 'drafted'])),
    );
    expect(loadRecentDocuments()).toEqual([]);
  });

  it('keeps the handle of a draft that cannot be read: its file name says whose it is', async () => {
    seed();
    const storage = memoryStorage();
    storage.inventory = { drafts: [manifest('drafted')], unreadable: ['broken.json'] };
    persistenceStore.set({ draftStorage: storage });
    const user = userEvent.setup();
    render(screenFor());

    await user.click(screen.getByRole('button', { name: t('home.clearList') }));
    await user.click(screen.getByRole('button', { name: t('home.clearYes') }));

    await vi.waitFor(() =>
      expect(handles.pruneRecentHandles).toHaveBeenCalledExactlyOnceWith(new Set(['drafted', 'broken'])),
    );
  });

  it('prunes no handle when the drafts cannot be listed', async () => {
    seed();
    const storage = memoryStorage();
    storage.inventory = { drafts: [], unreadable: [], enumerationFailed: true };
    persistenceStore.set({ draftStorage: storage });
    const user = userEvent.setup();
    render(screenFor());

    await user.click(screen.getByRole('button', { name: t('home.clearList') }));
    await user.click(screen.getByRole('button', { name: t('home.clearYes') }));

    expect(loadRecentDocuments()).toEqual([]);
    // The inventory read is a few microtasks; let them all run before asserting nothing happened.
    const { promise: settled, resolve } = Promise.withResolvers<void>();
    setTimeout(resolve, 0);
    await settled;
    expect(handles.pruneRecentHandles).not.toHaveBeenCalled();
  });
});
