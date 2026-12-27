import { type PdfDocumentHandle, type PdfSearchMatch, searchPdfText } from 'pdf-core';
import { failureWords, type ToolError, type Translator, toToolError } from 'pdf-shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { PanelLoading, PanelMessage } from './PanelParts';

/**
 * Every match of the current query ("Sonuçlar"), as a flat
 * list of the pages it sits on. The scan runs in `pdf-core` over the text the reader
 * already extracts (no second extractor), page by page, cancellable and yielding to
 * the event loop — a 500-page document fills the list without freezing the panel.
 *
 * Clicking a result owns the destination: the jump happens first, and only then the
 * viewer's find layer is asked to highlight the query, because pdf.js's find
 * controller starts its next match walk from the page the viewer is on. Reversed, the
 * engine's own navigation would carry the user away from the result they clicked.
 */

export interface SearchResultsPanelProps {
  readonly document: PdfDocumentHandle;
  readonly t: Translator;
  /** The word to start with: the one the list was asked for from the document search. */
  readonly initialQuery?: string;
  /** Current page (0-based) — the result it sits on is marked as current. */
  readonly currentPage: number;
  /** 0-based page navigation, shared with the panel's other views. */
  readonly onGoToPage: (pageIndex: number) => void;
  /**
   * The viewer's find layer, when the shell can reach it — `viewerApi.find(query, occurrence)`
   * highlights every match the viewer has rendered and selects that one (0-based) of the page.
   */
  readonly onHighlightQuery?: (query: string, occurrence: number) => void;
  /** Says it in a message of the shell; receives already-translated text. */
  readonly onNotice?: (message: string) => void;
}

/** Typing pause before the scan starts — one scan per settled query, not per key. */
const SEARCH_DEBOUNCE_MS = 250;

/** Queries whose results are kept; a common letter over a long document is big. */
const MEMO_LIMIT = 4;

/** What the last search gave. It is shown under its own query only. */
interface Answer {
  readonly query: string;
  readonly matches: readonly PdfSearchMatch[];
  readonly failure: ToolError | null;
}

export function SearchResultsPanel({
  document,
  t,
  initialQuery = '',
  currentPage,
  onGoToPage,
  onHighlightQuery,
  onNotice,
}: SearchResultsPanelProps) {
  const [query, setQuery] = useState(initialQuery);
  /** The query that is searched for: the debounced, trimmed input. */
  const [submitted, setSubmitted] = useState(initialQuery.trim());
  // Asked for again with another word while the list is open.
  const [asked, setAsked] = useState(initialQuery);
  if (asked !== initialQuery) {
    setAsked(initialQuery);
    setQuery(initialQuery);
  }
  const [last, setLast] = useState<Answer | null>(null);
  /** The kept answers belong to one document: a query means other matches in the next one. */
  const memo = useRef({ document, answers: new Map<string, readonly PdfSearchMatch[]>() });
  const handlers = useRef({ onNotice, t });
  useEffect(() => {
    handlers.current = { onNotice, t };
  });

  const report = useCallback((error: ToolError) => {
    const { onNotice: notify, t: translate } = handlers.current;
    notify?.(failureWords(error, translate).message);
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => setSubmitted(query.trim()), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    if (memo.current.document !== document) {
      memo.current = { document, answers: new Map() };
      setLast(null);
    }
    if (submitted.length === 0) return undefined;
    const cached = memo.current.answers.get(submitted);
    if (cached !== undefined) {
      setLast({ query: submitted, matches: cached, failure: null });
      return undefined;
    }

    const controller = new AbortController();
    void (async () => {
      try {
        const matches = await searchPdfText(document, submitted, { signal: controller.signal });
        if (controller.signal.aborted) return;
        const { answers } = memo.current;
        answers.set(submitted, matches);
        if (answers.size > MEMO_LIMIT) {
          // Over the limit the map is not empty, and its keys are the non-empty queries.
          answers.delete(answers.keys().next().value as string);
        }
        setLast({ query: submitted, matches, failure: null });
      } catch (error) {
        // The abort is this effect's own cleanup, not a failure to report.
        if (controller.signal.aborted) return;
        const failure = toToolError(error, 'ui');
        setLast({ query: submitted, matches: [], failure });
        report(failure);
      }
    })();

    return () => controller.abort();
  }, [submitted, document, report]);

  const word = query.trim();
  // From the first keystroke on, the answer to another query is neither listed nor counted.
  const answer = last?.query === word ? last : null;
  const header =
    word === ''
      ? ''
      : answer === null
        ? t('panel.search.running')
        : t('panel.search.count', { count: answer.matches.length });

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 px-3 pb-1">
        <input
          type="text"
          value={query}
          aria-label={t('viewer.find.label')}
          placeholder={t('viewer.find.placeholder')}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter') return;
            setSubmitted(event.currentTarget.value.trim());
          }}
          className="h-pdf-control w-full rounded-pdf-control border border-pdf-control-line bg-kumo-base px-2 text-sm"
        />
      </div>
      <p role="status" className="shrink-0 px-3 py-1 text-xs text-kumo-subtle">
        {header}
      </p>
      {word === '' ? (
        <PanelMessage text={t('panel.search.start')} />
      ) : answer === null ? (
        <PanelLoading />
      ) : answer.failure !== null ? (
        <PanelMessage text={failureWords(answer.failure, t).message} />
      ) : answer.matches.length === 0 ? (
        <PanelMessage text={t('panel.search.empty')} />
      ) : (
        <ul className="min-h-0 flex-1 overflow-y-auto p-1" aria-label={t('panel.search')}>
          {answer.matches.map((match) => {
            const before = match.snippet.slice(0, match.snippetOffset);
            const hit = match.snippet.slice(match.snippetOffset, match.snippetOffset + match.length);
            const after = match.snippet.slice(match.snippetOffset + match.length);
            return (
              <li key={`${match.pageIndex}-${match.index}`}>
                <button
                  type="button"
                  title={t('panel.goToPage', { page: match.pageIndex + 1 })}
                  aria-current={match.pageIndex === currentPage ? 'page' : undefined}
                  onClick={() => {
                    onGoToPage(match.pageIndex);
                    onHighlightQuery?.(answer.query, match.occurrence);
                  }}
                  className="w-full rounded-pdf-control px-2 py-1 text-start text-sm hover:bg-kumo-tint pointer-coarse:min-h-11"
                >
                  <span className="me-1 tabular-nums text-kumo-subtle">{match.pageIndex + 1}</span>
                  <span className="break-words">
                    {before}
                    <strong className="font-semibold">{hit}</strong>
                    {after}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
