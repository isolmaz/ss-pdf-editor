// @vitest-environment happy-dom
/**
 * The search the viewer highlights with, against pdf.js's real find controller and event bus and
 * the real document search the result list is made from. Both read the same pages, given here as
 * the text runs pdf.js extracts.
 */

import type { PdfDocumentHandle } from 'pdf-core/engines/pdfjs-handle';
import { searchPdfText } from 'pdf-core/search';
import type { PDFLinkService } from 'pdfjs-dist/web/pdf_viewer.mjs';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { createPageFind, type FindReport } from './page-find';

let engine: typeof import('pdfjs-dist/web/pdf_viewer.mjs');
beforeAll(async () => {
  // The viewer classes read the core library from the global it leaves behind.
  await import('pdfjs-dist');
  engine = await import('pdfjs-dist/web/pdf_viewer.mjs');
});

/** A document whose pages are the given texts, one run per line. */
function documentOf(pages: readonly string[]) {
  const runs = (page: number) => {
    const lines = (pages[page] as string).split('\n');
    return lines.map((text, index) => ({ text, hasEOL: index < lines.length - 1 }));
  };
  const handle = {
    pageCount: pages.length,
    textContent: async (page: number) => ({ items: runs(page) }),
    raw: {
      getPage: async (number: number) => ({
        getTextContent: async () => ({
          items: runs(number - 1).map(({ text, hasEOL }) => ({ str: text, hasEOL })),
        }),
      }),
    },
  };
  return handle as unknown as PdfDocumentHandle;
}

/** The page find over `document`, with the reader on page `onPage`. */
function finder(document: PdfDocumentHandle, onPage = 0) {
  const eventBus = new engine.EventBus();
  const linkService = { page: onPage + 1, pagesCount: document.pageCount };
  const states: number[] = [];
  eventBus.on('updatefindcontrolstate', ({ state }: { state: number }) => states.push(state));
  const reports: FindReport[] = [];
  const container = globalThis.document.createElement('div');
  const find = createPageFind(engine.PDFFindController, {
    eventBus,
    linkService: linkService as unknown as PDFLinkService,
    container,
    onReport: (report) => reports.push(report),
  });
  find.controller.setDocument(document.raw);
  const { controller } = find;
  const marked = () =>
    Array.from({ length: document.pageCount }, (_unused, page) =>
      (controller.pageMatches[page] ?? []).map((index, at) => [
        index,
        controller.pageMatchesLength[page]?.[at],
      ]),
    );
  return { find, eventBus, states, reports, container, marked, selected: () => ({ ...controller.selected }) };
}

const TEXT = [
  'İstanbul ve istanbul, ISTANBUL; Isparta, ISPARTA ve ısparta.',
  'Şule Diyarbakır’da ağaç dikti. DİYARBAKIR\nharf harf, self-\nservice, kahve\nmolası ﬁlm',
  'Şule ağaçları İstanbul’da Diyarbakır'.normalize('NFD'),
];

describe('createPageFind', () => {
  it.each([
    'istanbul',
    'İSTANBUL',
    'ISTANBUL',
    'ısparta',
    'ISPARTA',
    'diyarbakır',
    'şule',
    'ağaç'.normalize('NFD'),
    "istanbul'da",
    'selfservice',
    'kahve molası',
    'film',
    'harf',
  ])('marks on the pages exactly the words the result list names for %s', async (query) => {
    const document = documentOf(TEXT);
    const list = await searchPdfText(document, query);
    expect(list.length).toBeGreaterThan(0);
    const { find, marked } = finder(document);

    find.start(query, 0);

    await vi.waitFor(() => expect(marked().flat()).toHaveLength(list.length));
    // pdf.js counts a page's text without its line breaks.
    const bare = (text: string) => text.replaceAll('\n', '').length;
    expect(marked()).toEqual(
      TEXT.map((text, page) =>
        list
          .filter((match) => match.pageIndex === page)
          .map(({ index, length }) => [bare(text.slice(0, index)), bare(text.slice(index, index + length))]),
      ),
    );
  });

  it.each([0, 1, 3])('selects the asked occurrence (%s) on the page the reader is on', async (occurrence) => {
    const document = documentOf(['harf', 'harf bir harf iki harf üç harf']);
    const { find, states, selected } = finder(document, 1);
    find.start('harf', occurrence);
    await vi.waitFor(() => expect(selected()).toEqual({ pageIdx: 1, matchIdx: occurrence }));
    // Nothing is left to walk to: the next match is the reader's own step.
    const settled = states.length;
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(states).toHaveLength(settled);
    expect(selected()).toEqual({ pageIdx: 1, matchIdx: occurrence });
  });

  it('stays where pdf.js found the word when the page the reader is on does not have it', async () => {
    const { find, states, selected } = finder(documentOf(['bir', 'iki harf iki harf']));
    find.start('harf', 1);
    await vi.waitFor(() => expect(selected().pageIdx).toBe(1));
    expect(states).toContain(0);
  });

  it('searches nothing for an empty query', () => {
    const { find, eventBus } = finder(documentOf(['harf']));
    const started = vi.fn();
    eventBus.on('find', started);
    find.start('', 0);
    expect(started).not.toHaveBeenCalled();
  });

  it('reports the matches it counts, the one it is on, and a word that is nowhere', async () => {
    const { find, reports } = finder(documentOf(['harf bir harf', 'harf']));
    find.start('harf', 0);
    expect(reports[0]).toEqual({ status: 'searching', matches: 0, current: 0 });
    await vi.waitFor(() => expect(reports.at(-1)).toEqual({ status: 'found', matches: 3, current: 1 }));
    find.again(false);
    await vi.waitFor(() => expect(reports.at(-1)).toMatchObject({ status: 'found', current: 2 }));
    find.again(true);
    await vi.waitFor(() => expect(reports.at(-1)).toMatchObject({ status: 'found', current: 1 }));
    find.start('yok', 0);
    await vi.waitFor(() => expect(reports.at(-1)).toEqual({ status: 'none', matches: 0, current: 0 }));
  });

  it('forgets the word when it is stopped, and steps no further', async () => {
    const { find, reports, eventBus } = finder(documentOf(['harf harf']));
    find.start('harf', 0);
    await vi.waitFor(() => expect(reports.at(-1)?.matches).toBe(2));
    const closed = vi.fn();
    eventBus.on('findbarclose', closed);
    find.stop();
    expect(closed).toHaveBeenCalledOnce();
    expect(reports.at(-1)).toEqual({ status: 'idle', matches: 0, current: 0 });
    const asked = vi.fn();
    eventBus.on('find', asked);
    find.again(false);
    expect(asked).not.toHaveBeenCalled();
  });

  it('puts the match it goes to in the middle of the view, once, and leaves the others alone', async () => {
    const { find, selected, container } = finder(documentOf(['harf harf']));
    vi.spyOn(container, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 100, 400, 600));
    const element = globalThis.document.createElement('span');
    vi.spyOn(element, 'getBoundingClientRect').mockReturnValue(new DOMRect(50, 900, 40, 20));
    find.start('harf', 0);
    await vi.waitFor(() => expect(selected()).toEqual({ pageIdx: 0, matchIdx: 0 }));
    const { controller } = find;
    controller.scrollMatchIntoView({ element, pageIndex: 0, matchIndex: 1 });
    expect(container.scrollTop).toBe(0);
    controller.scrollMatchIntoView({ element, pageIndex: 0, matchIndex: 0 });
    // The middle of the match (910) moves to the middle of the view (400).
    expect(container.scrollTop).toBe(510);
    // Drawing the page again (a zoom) is no reason to take the reader back to it.
    controller.scrollMatchIntoView({ element, pageIndex: 0, matchIndex: 0 });
    expect(container.scrollTop).toBe(510);
  });

  it.each([
    ['beyond the right edge', 380, 1200],
    ['beyond the left edge', -20, 800],
    ['in view', 300, 1000],
  ])('scrolls sideways only as far as a match %s needs', async (_name, left, to) => {
    const { find, selected, container } = finder(documentOf(['harf']));
    vi.spyOn(container, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 100, 400, 600));
    container.scrollLeft = 1000;
    const element = globalThis.document.createElement('span');
    vi.spyOn(element, 'getBoundingClientRect').mockReturnValue(new DOMRect(left, 390, 40, 20));
    find.start('harf', 0);
    await vi.waitFor(() => expect(selected()).toEqual({ pageIdx: 0, matchIdx: 0 }));
    find.controller.scrollMatchIntoView({ element, pageIndex: 0, matchIndex: 0 });
    expect(container.scrollLeft).toBe(to);
  });
});
