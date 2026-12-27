import type { PdfDocumentHandle } from 'pdf-core';
import { failureWords, type ToolError, type Translator, toToolError } from 'pdf-shared';
import { useEffect, useState } from 'react';
import { Button } from '../components/Button';
import { PanelLoading, PanelMessage } from './PanelParts';

export interface OutlineEntry {
  readonly title: string;
  readonly pageIndex: number | null;
  /** The web address the entry opens instead of a page. */
  readonly url?: string;
  readonly children: readonly OutlineEntry[];
}

/**
 * What the outline shows: `null` entries while the document has not answered, the list
 * once it has, or the reason it could not be read.
 */
interface OutlineState {
  readonly entries: readonly OutlineEntry[] | null;
  readonly failure: ToolError | null;
}

const OUTLINE_PENDING: OutlineState = { entries: null, failure: null };

export interface OutlinePanelProps {
  readonly document: PdfDocumentHandle;
  readonly t: Translator;
  /** Current page (0-based): the entries that lead to it are marked. */
  readonly currentPage: number;
  readonly onGoToPage: (pageIndex: number) => void;
  /**
   * Opens the outline editor (`ops/outline-edit.ts`). The list is the reader's navigation surface;
   * editing it is a file write, so it is the shell's to run.
   */
  readonly onEdit: () => void;
  /** The host is not taking writes right now. */
  readonly disabled: boolean;
}

/** The bookmarks of the document ("İçindekiler"), each one a way to its page or web address. */
export function OutlinePanel({ document, t, currentPage, onGoToPage, onEdit, disabled }: OutlinePanelProps) {
  const [outline, setOutline] = useState<OutlineState>(OUTLINE_PENDING);

  useEffect(() => {
    let disposed = false;
    // A document whose outline cannot be read says so here: without the second handler the
    // rejection is unhandled and the panel says "reading" for good.
    void document.getOutline().then(
      (entries) => {
        if (!disposed) setOutline({ entries, failure: null });
      },
      (error: unknown) => {
        if (!disposed) setOutline({ entries: [], failure: toToolError(error, 'ui') });
      },
    );
    return () => {
      disposed = true;
    };
  }, [document]);

  const { entries, failure } = outline;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 px-3 pb-2">
        <Button variant="outline" disabled={disabled} onClick={onEdit}>
          {t('panel.outline.edit')}
        </Button>
      </div>
      {failure !== null ? (
        <PanelMessage text={failureWords(failure, t).message} />
      ) : entries === null ? (
        <PanelLoading text={t('panel.outline.loading')} />
      ) : entries.length === 0 ? (
        <PanelMessage text={t('panel.outline.empty')} />
      ) : (
        <nav className="focus-inset min-h-0 flex-1 overflow-y-auto px-2 pb-2" aria-label={t('panel.outline')}>
          <OutlineLevel t={t} entries={entries} depth={0} currentPage={currentPage} onGoToPage={onGoToPage} />
        </nav>
      )}
    </div>
  );
}

/**
 * The entries of one level with a key each. A title and a page do not identify an entry
 * (documents carry several "Untitled" or "Figure" bookmarks to the same page), so a repeat
 * of the same pair is numbered: two siblings never share a key, and an entry keeps its key
 * for as long as the list is the same.
 */
function keyed(entries: readonly OutlineEntry[]): (readonly [string, OutlineEntry])[] {
  const seen = new Map<string, number>();
  return entries.map((entry) => {
    const base = `${entry.title}-${entry.pageIndex ?? -1}`;
    const repeats = seen.get(base) ?? 0;
    seen.set(base, repeats + 1);
    return [repeats === 0 ? base : `${base}#${repeats}`, entry] as const;
  });
}

const OUTLINE_ENTRY =
  'min-h-7 w-full truncate rounded-pdf-control px-2 py-1 text-start text-sm pointer-coarse:min-h-11';

function OutlineLevel({
  t,
  entries,
  depth,
  currentPage,
  onGoToPage,
}: {
  t: Translator;
  entries: readonly OutlineEntry[];
  depth: number;
  currentPage: number;
  onGoToPage: (pageIndex: number) => void;
}) {
  return (
    <ul className={depth === 0 ? '' : 'ms-3 border-s border-kumo-line ps-2'}>
      {keyed(entries).map(([key, entry]) => {
        const { pageIndex, url } = entry;
        return (
          <li key={key} className="my-0.5">
            {pageIndex === null && url !== undefined ? (
              <a
                href={url}
                target="_blank"
                rel="noopener noreferrer nofollow"
                className={`flex items-center hover:bg-kumo-tint ${OUTLINE_ENTRY}`}
                title={url}
              >
                {entry.title}
              </a>
            ) : (
              <button
                type="button"
                disabled={pageIndex === null}
                onClick={pageIndex === null ? undefined : () => onGoToPage(pageIndex)}
                aria-current={pageIndex === currentPage ? 'page' : undefined}
                className={`${OUTLINE_ENTRY} ${
                  pageIndex === currentPage ? 'bg-pdf-accent-tint font-semibold' : 'hover:bg-kumo-tint'
                } disabled:text-kumo-subtle`}
                title={pageIndex === null ? t('panel.outline.noTarget', { title: entry.title }) : entry.title}
              >
                {entry.title}
              </button>
            )}
            {entry.children.length > 0 ? (
              <OutlineLevel
                t={t}
                entries={entry.children}
                depth={depth + 1}
                currentPage={currentPage}
                onGoToPage={onGoToPage}
              />
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
