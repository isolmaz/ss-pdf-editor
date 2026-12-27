/**
 * The search behind the find bar and the highlights on the page: pdf.js's own find controller,
 * with the document search's comparison in place of its pattern.
 *
 * pdf.js folds case with a regular expression, which knows neither `İ` and `i` nor `I` and `ı` as
 * one letter, so the page would mark other words than the result list names.
 */

import { findText } from 'pdf-core/search';
import type { EventBus, PDFFindController, PDFLinkService } from 'pdfjs-dist/web/pdf_viewer.mjs';

// pdf.js `FindState` (pdf_viewer.mjs): FOUND 0 · NOT_FOUND 1 · WRAPPED 2 · PENDING 3.
const FIND_FOUND = 0;
export const FIND_NOT_FOUND = 1;
const FIND_PENDING = 3;

export interface PageFind {
  readonly controller: PDFFindController;
  /** Search the document and select match number `occurrence` (0-based) of the page being read. */
  start(query: string, occurrence: number): void;
  /** The controller reported `state` (`updatefindcontrolstate`). */
  settled(state: number): void;
}

export function createPageFind(
  Controller: typeof PDFFindController,
  options: { readonly eventBus: EventBus; readonly linkService: PDFLinkService },
): PageFind {
  // A search starts with Enter or a click, never while a query is being typed: nothing to wait for.
  const controller = new Controller({ ...options, delay: 0 });
  controller.match = (query, pageContent) => findText(pageContent, query);
  let target = { query: '', occurrence: 0 };
  // pdf.js semantics, read from `pdf_viewer.mjs#onFind`: the transport channel is always 'find';
  // '' starts a new search, 'again' walks the current matches.
  const dispatch = (type: '' | 'again', query: string) => {
    options.eventBus.dispatch('find', {
      type,
      query,
      caseSensitive: false,
      entireWord: false,
      highlightAll: true,
      matchDiacritics: true,
      phraseSearch: true,
      findPrevious: false,
    });
  };
  return {
    controller,
    start: (query, occurrence) => {
      if (query.length === 0) return;
      target = { query, occurrence };
      dispatch('', query);
    },
    settled: (state) => {
      if (state === FIND_PENDING) return;
      const { query, occurrence } = target;
      target = { query, occurrence: 0 };
      if (state !== FIND_FOUND || occurrence === 0) return;
      // A new search selects the first match of the page; one step from the match before the
      // asked one lands on it.
      controller._offset.matchIdx = occurrence - 1;
      dispatch('again', query);
    },
  };
}
