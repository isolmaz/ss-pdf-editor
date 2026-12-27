// @vitest-environment happy-dom
/**
 * The tool library: groups without a word, a ranked list with one, what the keyboard does while the
 * focus stays in the field, tools that cannot be used now, and a word that names no tool.
 */

import { File as FileIcon } from '@phosphor-icons/react';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createTranslator, loadLocale } from 'pdf-shared';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { type LibraryTool, ToolLibrary, type ToolLibraryProps } from './ToolLibrary';

const t = createTranslator('en');

beforeAll(async () => {
  await loadLocale('en');
});
afterEach(cleanup);

function tool(id: string, name: string, more: Partial<LibraryTool> = {}): LibraryTool {
  return { id, name, icon: FileIcon, place: 'Pages', keywords: [], ...more };
}

const GROUPS: ToolLibraryProps['groups'] = [
  {
    id: 'pages',
    label: 'Pages',
    tools: [
      tool('insert', 'Insert page', { description: 'Place a blank page.' }),
      tool('split', 'Split document', { place: 'Pages › More', shortcut: 'S' }),
    ],
  },
  {
    id: 'document',
    label: 'Document tools',
    tools: [
      tool('shrink', 'Dosyayı küçült', { keywords: ['compress', 'page size'] }),
      tool('xfa', 'Fill XFA form', { unavailable: 'This document has no XFA form.' }),
    ],
  },
];
const TYPED = [tool('fit', 'Fit page')];

function show(overrides: Partial<ToolLibraryProps> = {}) {
  const handlers = { onClose: vi.fn(), onChoose: vi.fn(), onFindInDocument: vi.fn() };
  render(<ToolLibrary t={t} groups={GROUPS} typed={TYPED} {...handlers} {...overrides} />);
  return handlers;
}

const field = () => screen.getByRole<HTMLInputElement>('combobox');
const names = () => screen.queryAllByRole('option').map((row) => row.getAttribute('aria-label'));
const active = () => {
  const id = field().getAttribute('aria-activedescendant');
  return id === null ? null : (document.getElementById(id)?.getAttribute('aria-label') ?? 'no such row');
};

describe('without a word', () => {
  it('lists each group under its name, without the tools only a search lists', () => {
    show();
    const listbox = screen.getByRole('listbox');
    expect(listbox.id).toBe(field().getAttribute('aria-controls'));
    const group = (name: string) =>
      within(within(listbox).getByRole('group', { name }))
        .getAllByRole('option')
        .map((row) => row.getAttribute('aria-label'));
    expect(group('Pages')).toEqual(['Insert page', 'Split document']);
    expect(group('Document tools')).toEqual(['Dosyayı küçült', 'Fill XFA form']);
    expect(names()).not.toContain('Fit page');
  });

  it('highlights nothing until the user moves, so Enter alone runs nothing', async () => {
    const { onChoose } = show();
    expect(active()).toBeNull();
    await userEvent.type(field(), '{Enter}');
    expect(onChoose).not.toHaveBeenCalled();
  });

  it('walks the rows across the groups with the focus in the field, and stops at both ends', async () => {
    const { onChoose } = show();
    await userEvent.type(field(), '{ArrowDown}');
    expect(active()).toBe('Insert page');
    await userEvent.type(field(), '{ArrowUp}');
    expect(active()).toBe('Insert page');
    await userEvent.type(field(), '{ArrowDown}{ArrowDown}');
    expect(active()).toBe('Dosyayı küçült');
    await userEvent.type(field(), '{ArrowDown}{ArrowDown}{ArrowDown}');
    expect(active()).toBe('Fill XFA form');
    expect(document.activeElement).toBe(field());
    await userEvent.type(field(), '{ArrowUp}{Enter}');
    expect(onChoose.mock.calls).toEqual([['shrink']]);
  });
});

describe('the columns', () => {
  /** Two columns: the groups side by side, 100 px wide, their rows 20 px high. */
  function layOut() {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const at = ['insert', 'split', 'shrink', 'xfa'].indexOf(this.dataset.tool ?? '');
      return new DOMRect(at < 2 ? 0 : 110, (at % 2) * 20, 100, 20);
    });
  }
  afterEach(() => void vi.restoreAllMocks());

  it('are crossed at the same height, and end at the first and the last', async () => {
    layOut();
    show();
    await userEvent.type(field(), '{ArrowDown}{ArrowDown}');
    const at = [active()];
    for (const key of ['{ArrowLeft}', '{ArrowRight}', '{ArrowRight}', '{ArrowLeft}']) {
      await userEvent.type(field(), key);
      at.push(active());
    }
    expect(at).toEqual([
      'Split document',
      'Split document',
      'Fill XFA form',
      'Fill XFA form',
      'Split document',
    ]);
  });
});

describe('with a word', () => {
  it.each(['KUCULT', 'küçült', 'Küçült', 'KÜÇÜLT', 'dosyayi'])(
    'finds "Dosyayı küçült" for %s',
    async (word) => {
      show();
      await userEvent.type(field(), word);
      expect(names()).toEqual(['Dosyayı küçült']);
      expect(active()).toBe('Dosyayı küçült');
    },
  );

  it('puts a name that starts with the word first, then a later word of a name, then a keyword', async () => {
    show({
      groups: [
        {
          id: 'all',
          label: 'All',
          tools: [
            tool('keyword', 'Shrink', { keywords: ['page size'] }),
            tool('inside', 'Subpages'),
            tool('later', 'Insert page'),
            tool('first', 'Page labels'),
            tool('none', 'Print'),
          ],
        },
      ],
    });
    await userEvent.type(field(), 'page');
    expect(names()).toEqual(['Page labels', 'Insert page', 'Fit page', 'Subpages', 'Shrink']);
  });

  it('shows where the tool is beside it, and runs the first row on Enter', async () => {
    const { onChoose } = show();
    await userEvent.type(field(), 'split');
    expect(within(screen.getByRole('option')).getByText('Pages › More')).toBeTruthy();
    await userEvent.type(field(), '{Enter}');
    expect(onChoose.mock.calls).toEqual([['split']]);
  });

  it('starts from the best match again when the word changes', async () => {
    show();
    await userEvent.type(field(), 'page{ArrowDown}');
    expect(active()).not.toBe(names()[0]);
    await userEvent.type(field(), '{Backspace}');
    expect(active()).toBe(names()[0]);
  });

  it('runs the row that is pressed, and leaves the focus in the field', async () => {
    const { onChoose } = show();
    await userEvent.click(field());
    await userEvent.click(screen.getByRole('option', { name: 'Split document' }));
    expect(onChoose.mock.calls).toEqual([['split']]);
    expect(document.activeElement).toBe(field());
  });
});

describe('a tool that cannot be used now', () => {
  it('keeps its row, says why, and does not run from the keyboard or the pointer', async () => {
    const { onChoose, onClose } = show();
    await userEvent.type(field(), 'xfa');
    const row = screen.getByRole('option', { name: 'Fill XFA form' });
    expect(row.getAttribute('aria-disabled')).toBe('true');
    const detail = document.getElementById(row.getAttribute('aria-describedby') ?? '');
    expect(detail?.textContent).toContain('This document has no XFA form.');
    expect(active()).toBe('Fill XFA form');

    await userEvent.type(field(), '{Enter}');
    await userEvent.click(row);
    expect(onChoose).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('a tool that removes something', () => {
  const groups = [
    {
      id: 'pages',
      label: 'Pages',
      tools: [tool('delete', 'Delete', { keywords: ['erase'], removes: true })],
    },
  ];

  it('runs on Enter when its name is typed', async () => {
    const { onChoose } = show({ groups });
    await userEvent.type(field(), 'delete{Enter}');
    expect(onChoose.mock.calls).toEqual([['delete']]);
  });

  it('waits for an arrow key when another word found it', async () => {
    const { onChoose } = show({ groups });
    await userEvent.type(field(), 'erase{Enter}');
    expect(names()).toEqual(['Delete']);
    expect(active()).toBeNull();
    expect(onChoose).not.toHaveBeenCalled();
    await userEvent.type(field(), '{ArrowDown}{Enter}');
    expect(onChoose.mock.calls).toEqual([['delete']]);
  });
});

describe('a word that names no tool', () => {
  it('offers to look for it in the document, and does so only when asked', async () => {
    const { onChoose, onFindInDocument } = show();
    await userEvent.type(field(), ' quarterly{Enter}');
    expect(names()).toEqual([]);
    await userEvent.type(field(), '{ArrowDown}{Enter}');
    expect(active()).toBeNull();
    expect(onChoose).not.toHaveBeenCalled();
    expect(onFindInDocument).not.toHaveBeenCalled();
    expect(screen.getByText(t('library.none', { word: 'quarterly' }))).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: t('library.findInstead') }));
    expect(onFindInDocument.mock.calls).toEqual([['quarterly']]);
  });

  it('offers nothing to search without a document', async () => {
    show({ onFindInDocument: undefined });
    await userEvent.type(field(), 'quarterly');
    expect(screen.getByText(t('library.none', { word: 'quarterly' }))).toBeTruthy();
    expect(screen.queryByRole('button', { name: t('library.findInstead') })).toBeNull();
  });
});

describe('closing', () => {
  it('closes on Escape, whether or not something is typed, and from its button', async () => {
    const { onClose } = show();
    await userEvent.type(field(), 'page{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole('button', { name: t('op.close') }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
