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
import { createPageFind } from './page-find';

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

/** The page find over `document`, with the reader on page `onPage`; settles like the pane does. */
function finder(document: PdfDocumentHandle, onPage = 0) {
  const eventBus = new engine.EventBus();
  const linkService = { page: onPage + 1, pagesCount: document.pageCount };
  const find = createPageFind(engine.PDFFindController, {
    eventBus,
    linkService: linkService as unknown as PDFLinkService,
  });
  find.controller.setDocument(document.raw);
  const states: number[] = [];
  eventBus.on('updatefindcontrolstate', ({ state }: { state: number }) => {
    states.push(state);
    find.settled(state);
  });
  const { controller } = find;
  const marked = () =>
    Array.from({ length: document.pageCount }, (_unused, page) =>
      (controller.pageMatches[page] ?? []).map((index, at) => [
        index,
        controller.pageMatchesLength[page]?.[at],
      ]),
    );
  return { find, eventBus, states, marked, selected: () => ({ ...controller.selected }) };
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
});
