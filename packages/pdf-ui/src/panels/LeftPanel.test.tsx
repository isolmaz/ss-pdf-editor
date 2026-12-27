// @vitest-environment happy-dom
/**
 * The left panel: the title menu and its views, the head's actions on the pages, the panel beside the
 * page and over it, and each view wired to the shell's callbacks. The views run for real over a
 * stand-in document; only the engine readers they call (attachments, layers, signature fields, text
 * search) are answered by hand, as their own suites cover them.
 */

import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { PdfDocumentHandle } from 'pdf-core';
import { createTranslator, ToolError } from 'pdf-shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LeftPanel, type LeftPanelProps } from './LeftPanel';
import type { OutlineEntry } from './OutlinePanel';

const engine = vi.hoisted(() => ({
  listPdfAttachments: vi.fn(),
  readPdfAttachment: vi.fn(),
  searchPdfText: vi.fn(),
  listPdfLayers: vi.fn(),
  setPdfLayerVisibility: vi.fn(),
  listPdfSignatureFields: vi.fn(),
}));
vi.mock('pdf-core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('pdf-core')>()),
  listPdfAttachments: engine.listPdfAttachments,
  readPdfAttachment: engine.readPdfAttachment,
  searchPdfText: engine.searchPdfText,
}));
vi.mock('pdf-core/layers', () => ({
  listPdfLayers: engine.listPdfLayers,
  setPdfLayerVisibility: engine.setPdfLayerVisibility,
}));
vi.mock('pdf-core/signature-fields', () => ({ listPdfSignatureFields: engine.listPdfSignatureFields }));

const t = createTranslator('en');

function documentOf(outline: Promise<readonly OutlineEntry[]> | readonly OutlineEntry[] = []) {
  return {
    pageCount: 2,
    getPageLabels: async () => null,
    getOutline: () => Promise.resolve(outline),
    getPageSize: async () => ({ width: 100, height: 200 }),
    renderPage: async () => undefined,
  } as unknown as PdfDocumentHandle;
}

beforeEach(() => {
  for (const fn of Object.values(engine)) fn.mockReset();
  engine.listPdfAttachments.mockResolvedValue([]);
  engine.listPdfLayers.mockResolvedValue([]);
  engine.listPdfSignatureFields.mockResolvedValue([]);
  engine.searchPdfText.mockResolvedValue([]);
});
afterEach(cleanup);

function show(props: Partial<LeftPanelProps> = {}) {
  const handlers = {
    onGoToPage: vi.fn(),
    onSelectionChange: vi.fn(),
    onPageAction: vi.fn(),
    onAddAttachments: vi.fn(),
    onRemoveAttachments: vi.fn(),
    onViewChange: vi.fn(),
    onClose: vi.fn(),
    onNotice: vi.fn(),
    onHighlightQuery: vi.fn(),
    onLayersChanged: vi.fn(),
    onEditOutline: vi.fn(),
    onWriteLayers: vi.fn(),
  };
  const document = props.document ?? documentOf();
  const view = render(
    <LeftPanel
      document={document}
      documentId="a"
      t={t}
      view="pages"
      overlay={false}
      searchQuery=""
      currentPage={0}
      selectedPages={[]}
      editing
      {...handlers}
      {...props}
    />,
  );
  const again = (next: Partial<LeftPanelProps>) =>
    view.rerender(
      <LeftPanel
        document={document}
        documentId="a"
        t={t}
        view="pages"
        overlay={false}
        searchQuery=""
        currentPage={0}
        selectedPages={[]}
        editing
        {...handlers}
        {...props}
        {...next}
      />,
    );
  return { ...handlers, ...view, again, user: userEvent.setup() };
}

const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;

describe('LeftPanel: the title menu', () => {
  it('names the view, and offers the five views of a document with the open one marked', async () => {
    const { user, onViewChange } = show({ view: 'layers' });
    await user.click(button('Layers'));
    const menu = await screen.findByRole('menu', { name: 'Left panel' });
    const items = within(menu).getAllByRole('menuitemradio');
    expect(items.map((item) => item.textContent)).toEqual([
      'Pages',
      'Outline',
      'Layers',
      'Attachments',
      'Signatures',
    ]);
    expect(items.map((item) => item.getAttribute('aria-checked'))).toEqual([
      'false',
      'false',
      'true',
      'false',
      'false',
    ]);
    await user.click(within(menu).getByRole('menuitemradio', { name: 'Outline' }));
    expect(onViewChange).toHaveBeenCalledExactlyOnceWith('outline');
  });

  it('has the results of a search in the menu while they are on screen', async () => {
    const { user } = show({ view: 'searchResults' });
    await user.click(button('Results'));
    const menu = await screen.findByRole('menu', { name: 'Left panel' });
    expect(within(menu).getByRole('menuitemradio', { name: 'Results' }).getAttribute('aria-checked')).toBe(
      'true',
    );
  });
});

describe('LeftPanel: pages', () => {
  it('goes to a page when its thumbnail is chosen, and selects it', async () => {
    const { user, onGoToPage, onSelectionChange } = show();
    await user.click(screen.getByRole('option', { name: 'Go to page 2' }));
    expect(onGoToPage).toHaveBeenCalledExactlyOnceWith(1);
    expect(onSelectionChange).toHaveBeenCalledExactlyOnceWith([1]);
  });

  it('rotates and deletes from the head without naming pages, so the shell takes the selection or the page on screen', async () => {
    const { user, onPageAction } = show();
    await user.click(button('Rotate right'));
    await user.click(button('Delete pages'));
    expect(onPageAction.mock.calls).toEqual([[{ kind: 'rotate', direction: 'right' }], [{ kind: 'delete' }]]);
  });

  it('never offers to delete every page, and offers no change while viewing', () => {
    const { again } = show({ selectedPages: [0, 1] });
    expect(button('Delete pages').getAttribute('aria-disabled')).toBe('true');
    expect(button('Rotate right').getAttribute('aria-disabled')).toBe('false');
    again({ selectedPages: [0], editing: false });
    expect(button('Delete pages').getAttribute('aria-disabled')).toBe('true');
    expect(button('Rotate right').getAttribute('aria-disabled')).toBe('true');
  });

  it('keeps the focus on the button whose change is being written, and ignores it until then', async () => {
    const { again, user, onPageAction } = show();
    await user.click(button('Rotate right'));
    onPageAction.mockClear();
    again({ editing: false });
    expect(document.activeElement).toBe(button('Rotate right'));
    await user.keyboard('{Enter}');
    expect(onPageAction).not.toHaveBeenCalled();
  });

  it('chooses several pages by click while its button is on', async () => {
    const { user, onSelectionChange, onGoToPage } = show({ selectedPages: [0] });
    await user.click(button('Select several'));
    expect(button('Select several').getAttribute('aria-pressed')).toBe('true');
    await user.click(screen.getByRole('option', { name: 'Go to page 2' }));
    expect(onSelectionChange).toHaveBeenCalledExactlyOnceWith([0, 1]);
    expect(onGoToPage).not.toHaveBeenCalled();
  });

  it('has the page actions in the pages view only', () => {
    show({ view: 'outline' });
    expect(screen.queryByRole('button', { name: 'Rotate right' })).toBeNull();
  });
});

describe('LeftPanel: over the page', () => {
  it('is a modal surface that closes with its button and with Escape', async () => {
    const { user, onClose } = show({ overlay: true });
    const surface = await screen.findByRole('dialog', { name: 'Left panel' });
    await user.click(within(surface).getByRole('button', { name: 'Close panel' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('is a plain region without a close button beside the page', () => {
    show();
    expect(screen.getByRole('region', { name: 'Left panel' })).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Close panel' })).toBeNull();
  });
});

describe('LeftPanel: outline', () => {
  const OUTLINE: OutlineEntry[] = [
    {
      title: 'Chapter 1',
      pageIndex: 0,
      children: [{ title: 'Section 1.1', pageIndex: 1, children: [] }],
    },
    { title: 'Appendix', pageIndex: null, children: [] },
  ];

  it('says it is reading the outline until the document answers, then lists it', async () => {
    let resolve: (entries: OutlineEntry[]) => void = () => {};
    const outline = new Promise<OutlineEntry[]>((done) => {
      resolve = done;
    });
    show({ document: documentOf(outline), view: 'outline' });
    expect(screen.getByText('Reading the outline…')).toBeTruthy();
    await act(async () => {
      resolve(OUTLINE);
      await outline;
    });
    expect(screen.getByRole('navigation', { name: 'Outline' })).toBeTruthy();
  });

  it('says the document has no outline', async () => {
    show({ view: 'outline' });
    expect(await screen.findByText('This document has no outline.')).toBeTruthy();
  });

  it('says the outline could not be read when the document refuses it, instead of reading for good', async () => {
    const refusing = {
      ...documentOf(),
      getOutline: () => Promise.reject(new Error('outline stream broke')),
    } as unknown as PdfDocumentHandle;
    show({ document: refusing, view: 'outline' });
    expect(await screen.findByText('Something unexpected went wrong.')).toBeTruthy();
    expect(screen.queryByText('Reading the outline…')).toBeNull();
    expect(screen.queryByRole('navigation', { name: 'Outline' })).toBeNull();
  });

  it('opens a web bookmark in a new tab, and says why one without a target does nothing', async () => {
    const entries: OutlineEntry[] = [
      { title: 'Our site', pageIndex: null, url: 'https://example.com/a', children: [] },
      { title: 'Appendix', pageIndex: null, children: [] },
    ];
    show({ document: documentOf(entries), view: 'outline' });
    const link = await screen.findByRole('link', { name: 'Our site' });
    expect(link.getAttribute('href')).toBe('https://example.com/a');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toContain('noopener');
    // The address is shown before it is followed.
    expect(link.getAttribute('title')).toBe('https://example.com/a');

    const dead = screen.getByRole('button', { name: 'Appendix' }) as HTMLButtonElement;
    expect(dead.disabled).toBe(true);
    expect(dead.title).toBe(t('panel.outline.noTarget', { title: 'Appendix' }));
  });

  it('drops a refusal that arrives after the document was replaced', async () => {
    const { promise: late, reject: refuse } = Promise.withResolvers<never>();
    const refusing = { ...documentOf(), getOutline: () => late } as unknown as PdfDocumentHandle;
    const { again } = show({ document: refusing, view: 'outline' });
    again({ document: documentOf([{ title: 'Current', pageIndex: 0, children: [] }]) });
    expect(await screen.findByRole('button', { name: 'Current' })).toBeTruthy();
    await act(async () => {
      refuse(new Error('too late'));
      await late.catch(() => undefined);
    });
    expect(screen.getByRole('button', { name: 'Current' })).toBeTruthy();
    expect(screen.queryByText('Something unexpected went wrong.')).toBeNull();
  });

  it('lists siblings that share a title and a page, each once, without a repeated key', async () => {
    const twins: OutlineEntry[] = [
      { title: 'Untitled', pageIndex: 0, children: [] },
      { title: 'Untitled', pageIndex: 0, children: [] },
      { title: 'Untitled', pageIndex: 1, children: [] },
    ];
    const problems = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const { user, onGoToPage } = show({ document: documentOf(twins), view: 'outline' });
      const nav = await screen.findByRole('navigation', { name: 'Outline' });
      const entries = within(nav).getAllByRole('button');
      expect(entries.map((entry) => entry.textContent)).toEqual(['Untitled', 'Untitled', 'Untitled']);
      expect(problems).not.toHaveBeenCalled();
      await user.click(entries[1] as HTMLElement);
      expect(onGoToPage).toHaveBeenCalledExactlyOnceWith(0);
    } finally {
      problems.mockRestore();
    }
  });

  it('lists the outline with nesting, marks the current page, and walks to a page', async () => {
    const { user, onGoToPage } = show({ document: documentOf(OUTLINE), currentPage: 1, view: 'outline' });
    const nav = await screen.findByRole('navigation', { name: 'Outline' });
    const entries = within(nav).getAllByRole('button');
    expect(entries.map((entry) => entry.textContent)).toEqual(['Chapter 1', 'Section 1.1', 'Appendix']);
    expect(entries.map((entry) => entry.getAttribute('aria-current'))).toEqual([null, 'page', null]);
    expect(entries.map((entry) => (entry as HTMLButtonElement).disabled)).toEqual([false, false, true]);
    expect(entries[1]?.closest('ul')?.parentElement?.closest('ul')).not.toBeNull();

    await user.click(entries[1] as HTMLElement);
    expect(onGoToPage).toHaveBeenCalledExactlyOnceWith(1);
    await user.click(entries[2] as HTMLElement);
    expect(onGoToPage).toHaveBeenCalledOnce();
  });

  it('offers to edit the outline while editing', async () => {
    const { user, onEditOutline, again } = show({ view: 'outline' });
    await user.click(button('Edit outline'));
    expect(onEditOutline).toHaveBeenCalledOnce();
    again({ editing: false });
    expect(button('Edit outline').disabled).toBe(true);
  });

  it('shows the outline of the open document when an earlier one answers late', async () => {
    let resolveFirst: (entries: OutlineEntry[]) => void = () => {};
    const first = new Promise<OutlineEntry[]>((done) => {
      resolveFirst = done;
    });
    const { again } = show({ document: documentOf(first), view: 'outline' });
    again({ document: documentOf([{ title: 'Current', pageIndex: 0, children: [] }]) });
    expect(await screen.findByRole('button', { name: 'Current' })).toBeTruthy();
    await act(async () => {
      resolveFirst([{ title: 'Stale', pageIndex: 0, children: [] }]);
      await first;
    });
    expect(screen.queryByRole('button', { name: 'Stale' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Current' })).toBeTruthy();
  });
});

describe('LeftPanel: attachments', () => {
  const ATTACHMENT = { id: 'a', filename: 'report.csv', description: '', content: null };

  it('hands picked files and the keys of the attachments to remove to the shell', async () => {
    engine.listPdfAttachments.mockResolvedValue([ATTACHMENT]);
    engine.readPdfAttachment.mockResolvedValue(new Uint8Array(1));
    const { user, container, onAddAttachments, onRemoveAttachments } = show({ view: 'attachments' });
    await user.click(await screen.findByRole('button', { name: 'Remove attachment: report.csv' }));
    expect(onRemoveAttachments).toHaveBeenCalledExactlyOnceWith(['a']);

    const file = new File(['x'], 'x.txt');
    await user.upload(container.querySelector('input[data-attachment-picker]') as HTMLInputElement, file);
    expect(onAddAttachments).toHaveBeenCalledExactlyOnceWith([file]);
  });

  it('takes no writes in viewing mode', async () => {
    engine.listPdfAttachments.mockResolvedValue([ATTACHMENT]);
    engine.readPdfAttachment.mockResolvedValue(new Uint8Array(1));
    show({ view: 'attachments', editing: false });
    expect(((await screen.findByRole('button', { name: 'Add file' })) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(
      (screen.getByRole('button', { name: 'Remove attachment: report.csv' }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it('hands a failure to the shell for its message', async () => {
    engine.listPdfAttachments.mockImplementation(async () => {
      throw new ToolError('internal', { engine: 'pdfjs' });
    });
    const onNotice = vi.fn();
    show({ view: 'attachments', onNotice });
    const failure = new ToolError('internal', { engine: 'pdfjs' });
    expect(await screen.findByText(t(failure.messageKey))).toBeTruthy();
    expect(onNotice).toHaveBeenCalledExactlyOnceWith(t(failure.messageKey));
  });
});

describe('LeftPanel: layers', () => {
  const LAYER = { kind: 'group', id: 'A', name: 'Layer A', visible: true, children: [] };

  it('passes the layer state to write to the shell', async () => {
    engine.listPdfLayers.mockResolvedValue([LAYER]);
    const { user, onWriteLayers } = show({ view: 'layers' });
    await user.click(await screen.findByRole('button', { name: 'Write layer state to the document' }));
    expect(onWriteLayers).toHaveBeenCalledExactlyOnceWith({
      states: [{ name: 'Layer A', visible: true }],
      order: ['Layer A'],
    });
  });

  it('stops writing in viewing mode', async () => {
    engine.listPdfLayers.mockResolvedValue([LAYER]);
    show({ view: 'layers', editing: false });
    const button = await screen.findByRole('button', { name: 'Write layer state to the document' });
    expect((button as HTMLButtonElement).disabled).toBe(true);
  });

  it('tells the viewer to repaint after a layer is switched', async () => {
    engine.listPdfLayers.mockResolvedValue([LAYER]);
    engine.setPdfLayerVisibility.mockResolvedValue([{ ...LAYER, visible: false }]);
    const onLayersChanged = vi.fn();
    const { user } = show({ view: 'layers', onLayersChanged });
    await user.click(await screen.findByRole('checkbox', { name: 'Layer A' }));
    await vi.waitFor(() => expect(onLayersChanged).toHaveBeenCalledOnce());
  });
});

describe('LeftPanel: signatures and search', () => {
  it('walks to the page of a signature field', async () => {
    engine.listPdfSignatureFields.mockResolvedValue([{ name: 'Sig1', id: '1R', pageIndex: 1, signed: true }]);
    const { user, onGoToPage } = show({ view: 'signatures' });
    await user.click(await screen.findByRole('button', { name: /Sig1/ }));
    expect(onGoToPage).toHaveBeenCalledExactlyOnceWith(1);
  });

  it('hands a signature read failure to the shell for its message', async () => {
    engine.listPdfSignatureFields.mockImplementation(async () => {
      throw new ToolError('internal', { engine: 'pdfjs' });
    });
    const onNotice = vi.fn();
    show({ view: 'signatures', onNotice });
    await vi.waitFor(() => expect(onNotice).toHaveBeenCalledOnce());
  });

  it('goes to the page of a search result and asks the viewer to highlight the query', async () => {
    engine.searchPdfText.mockResolvedValue([
      { pageIndex: 1, index: 0, length: 3, occurrence: 4, snippet: 'fox den', snippetOffset: 0 },
    ]);
    const onHighlightQuery = vi.fn();
    const { user, onGoToPage } = show({ view: 'searchResults', onHighlightQuery });
    await user.type(screen.getByRole('textbox', { name: 'Find in document' }), 'fox{Enter}');
    await user.click(await screen.findByRole('button', { name: /fox den/ }));
    expect(onGoToPage).toHaveBeenCalledExactlyOnceWith(1);
    expect(onHighlightQuery).toHaveBeenCalledExactlyOnceWith('fox', 4);
  });

  it('starts with the word the document search hands over, and follows the next one', async () => {
    const { again } = show({ view: 'searchResults', searchQuery: 'fox' });
    const field = screen.getByRole('textbox', { name: 'Find in document' }) as HTMLInputElement;
    expect(field.value).toBe('fox');
    await vi.waitFor(() => expect(engine.searchPdfText.mock.calls.map((call) => call[1])).toEqual(['fox']));
    again({ searchQuery: 'den' });
    expect(field.value).toBe('den');
    await vi.waitFor(() =>
      expect(engine.searchPdfText.mock.calls.map((call) => call[1])).toEqual(['fox', 'den']),
    );
  });

  it('asks for a word before it says that nothing matches', async () => {
    const { user } = show({ view: 'searchResults' });
    expect(screen.getByText('Type the word you are looking for.')).toBeTruthy();
    await user.type(screen.getByRole('textbox', { name: 'Find in document' }), 'fox{Enter}');
    expect(await screen.findByText('No matches.')).toBeTruthy();
  });

  it('hands a search failure to the shell for its message', async () => {
    engine.searchPdfText.mockImplementation(async () => {
      throw new ToolError('internal', { engine: 'pdfjs' });
    });
    const onNotice = vi.fn();
    const { user } = show({ view: 'searchResults', onNotice });
    await user.type(screen.getByRole('textbox', { name: 'Find in document' }), 'fox{Enter}');
    await vi.waitFor(() => expect(onNotice).toHaveBeenCalledOnce());
  });
});
