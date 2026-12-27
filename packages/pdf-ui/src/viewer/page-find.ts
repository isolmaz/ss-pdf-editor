/**
 * The search behind the document search field and the highlights on the page: pdf.js's own find
 * controller, with the document search's comparison in place of its pattern.
 *
 * pdf.js folds case with a regular expression, which knows neither `İ` and `i` nor `I` and `ı` as
 * one letter, so the page would mark other words than the result list names.
 */

import { findText } from 'pdf-core/search';
import type { EventBus, PDFFindController, PDFLinkService } from 'pdfjs-dist/web/pdf_viewer.mjs';

// pdf.js `FindState` (pdf_viewer.mjs): FOUND 0 · NOT_FOUND 1 · WRAPPED 2 · PENDING 3.
const FIND_FOUND = 0;
const FIND_NOT_FOUND = 1;
const FIND_PENDING = 3;

/** What the search knows: `idle` when the document on screen has not been searched. */
export interface FindReport {
  readonly status: 'idle' | 'searching' | 'found' | 'none';
  /** Matches found so far; it grows while the rest of the document is read. */
  readonly matches: number;
  /** The selected match, 1-based; 0 when there is none. */
  readonly current: number;
}

export const NO_SEARCH: FindReport = { status: 'idle', matches: 0, current: 0 };

export interface PageFind {
  readonly controller: PDFFindController;
  /** Search the document and select match number `occurrence` (0-based) of the page being read. */
  start(query: string, occurrence: number): void;
  /** Select the next match of the running search, or the previous one. */
  again(previous: boolean): void;
  /** Drop the search and its highlights. */
  stop(): void;
  /** The engine dropped the document that was searched. */
  reset(): void;
  dispose(): void;
}

type MatchPlace = Parameters<PDFFindController['scrollMatchIntoView']>[0];

export function createPageFind(
  Controller: typeof PDFFindController,
  options: {
    readonly eventBus: EventBus;
    readonly linkService: PDFLinkService;
    /** The element that scrolls the pages. */
    readonly container: HTMLElement;
    readonly onReport: (report: FindReport) => void;
  },
): PageFind {
  const { eventBus, linkService, container, onReport } = options;
  // Whoever takes the typed text waits for the pause in it: a search that arrives here starts at once.
  const controller = new Controller({ eventBus, linkService, delay: 0 });
  controller.match = (query, pageContent) => findText(pageContent, query);

  let target = { query: '', occurrence: 0 };
  let report = NO_SEARCH;
  /** The search moved to another match, which is not on screen yet. */
  let arriving = false;

  // pdf.js puts a match 50 px below the upper edge; the middle keeps the lines around it readable.
  controller.scrollMatchIntoView = ({ element = null, pageIndex = -1, matchIndex = -1 }: MatchPlace) => {
    const selected = controller._selected;
    if (!arriving || !element || matchIndex === -1) return;
    if (matchIndex !== selected.matchIdx || pageIndex !== selected.pageIdx) return;
    arriving = false;
    const match = element.getBoundingClientRect();
    const view = container.getBoundingClientRect();
    container.scrollTop += match.top + match.height / 2 - (view.top + view.height / 2);
    if (match.left < view.left || match.right > view.right) {
      container.scrollLeft += match.left + match.width / 2 - (view.left + view.width / 2);
    }
  };

  const say = (change: Partial<FindReport>) => {
    report = { ...report, ...change };
    onReport(report);
  };

  // pdf.js semantics, read from `pdf_viewer.mjs#onFind`: the transport channel is always 'find';
  // '' starts a new search, 'again' walks the current matches.
  const dispatch = (type: '' | 'again', findPrevious: boolean) => {
    arriving = true;
    eventBus.dispatch('find', {
      type,
      query: target.query,
      caseSensitive: false,
      entireWord: false,
      highlightAll: true,
      matchDiacritics: true,
      phraseSearch: true,
      findPrevious,
    });
  };

  const onMatches = ({ matchesCount }: { matchesCount: { total: number; current: number } }) => {
    say({ matches: matchesCount.total, current: matchesCount.current });
  };
  // The settled state and the count arrive together here; `updatefindmatchescount` only tells of
  // a count that grew.
  const onControlState = ({
    state,
    matchesCount,
  }: {
    state: number;
    matchesCount?: { total: number; current: number };
  }) => {
    say({
      status: state === FIND_PENDING ? 'searching' : state === FIND_NOT_FOUND ? 'none' : 'found',
      ...(matchesCount === undefined ? {} : { matches: matchesCount.total, current: matchesCount.current }),
    });
    if (state === FIND_PENDING) return;
    const { query, occurrence } = target;
    target = { query, occurrence: 0 };
    if (state !== FIND_FOUND || occurrence === 0) return;
    // A new search selects the first match of the page; one step from the match before the
    // asked one lands on it.
    controller._offset.matchIdx = occurrence - 1;
    dispatch('again', false);
  };
  eventBus.on('updatefindmatchescount', onMatches);
  eventBus.on('updatefindcontrolstate', onControlState);

  return {
    controller,
    start: (query, occurrence) => {
      if (query.length === 0) return;
      target = { query, occurrence };
      dispatch('', false);
    },
    again: (previous) => {
      if (target.query.length > 0) dispatch('again', previous);
    },
    stop: () => {
      target = { query: '', occurrence: 0 };
      eventBus.dispatch('findbarclose', { query: '' });
      report = NO_SEARCH;
      onReport(report);
    },
    reset: () => {
      report = NO_SEARCH;
      onReport(report);
    },
    dispose: () => {
      eventBus.off('updatefindmatchescount', onMatches);
      eventBus.off('updatefindcontrolstate', onControlState);
    },
  };
}
