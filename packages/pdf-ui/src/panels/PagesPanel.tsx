/**
 * Page list of the left panel.
 *
 * The thumbnails are selectable (click, `Ctrl`/`Cmd` toggle, `Shift` range, `Ctrl+A` while the list
 * owns focus, `Escape`), movable (drag, `Alt`/`Ctrl` and an arrow) and removable (`Delete`). Every
 * change leaves the panel as a `PageMoveAction` — the panel never touches the document or the engine,
 * and selection is the shell's state (`selectedPages` is a controlled prop), so the list and the
 * commands that act on it cannot disagree about what is selected.
 *
 * Three behaviours are deliberate:
 *
 * 1. **Laziness** — a 2000-page document must not start 2000 render tasks when
 *    the panel opens; each item observes itself and only then asks the engine for
 *    its page.
 * 2. **A fresh canvas per attempt, and an observer that stays attached** — a
 *    superseded render task writing into a reused node shows pages upside down,
 *    and disconnecting the observer after its first hit leaves aborted thumbnails
 *    black forever.
 * 3. **One announcement** — the live region reports the selection only; the
 *    action's own sentence is announced by the app when the action lands,
 *    so a click that both selects and moves cannot be
 *    announced twice.
 */

import { Check } from '@phosphor-icons/react';
import type { PdfDocumentHandle } from 'pdf-core';
import type { AnnotationMark } from 'pdf-core/ops/annotations';
import type { Translator } from 'pdf-shared';
import {
  memo,
  type DragEvent as ReactDragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { PageThumbnail } from './PageThumbnail';
import { NO_MARKS, pageCaption, useMarksByPage, usePageLabels } from './page-info';
import { clickSelection, dropIndex } from './page-select';

/**
 * What the page list asks the app to do with the selection.
 *
 * Declared here, in the component that knows the page order, because the
 * dependency only ever runs one way: `pdf-ui` is a library the app consumes, so
 * the app widens this union with the members only it can perform (`insert`
 * carries replacement bytes) rather than the panel reaching into `apps/web`.
 *
 * `toIndex` is a 0-based **insertion position into the page order that remains
 * after the selected pages are removed** — the index the moved block lands at,
 * not the index it left. The app clamps it to the remaining page count.
 */
export type PageMoveAction =
  | {
      readonly kind: 'rotate';
      readonly direction: 'left' | 'right';
      /** The pages to act on, when the control names them; else the selection. */
      readonly pages?: readonly number[];
    }
  | { readonly kind: 'delete'; readonly pages?: readonly number[] }
  | { readonly kind: 'duplicate' }
  | { readonly kind: 'move'; readonly toIndex: number };

export interface PagesPanelProps {
  readonly document: PdfDocumentHandle;
  readonly t: Translator;
  /** Current page (0-based) — the list follows it. */
  readonly currentPage: number;
  readonly selectedPages: readonly number[];
  readonly onSelectionChange: (pages: readonly number[]) => void;
  readonly onGoToPage: (pageIndex: number) => void;
  readonly onPageAction: (action: PageMoveAction) => void;
  /** False in viewing mode: selection stays available, every action is disabled. */
  readonly editing: boolean;
  /** A click adds or removes a page, as `Ctrl` does for a mouse: a finger has no `Ctrl`. */
  readonly several?: boolean;
  readonly version?: string;
  /**
   * The session's marks the file does not hold yet. The main view draws them over the
   * page; a thumbnail without them would show a marked page as clean.
   */
  readonly marks?: readonly AnnotationMark[];
}

/** Thumbnail width; the page's own aspect ratio supplies the height. */
const THUMBNAIL_WIDTH = 112;

/**
 * The drop indicator is a real element between two rows, in flow and always
 * present, so highlighting a gap cannot move the rows under the pointer while a
 * drag is in flight.
 */
const GAP_CLASS = 'h-0.5 rounded-full';

const gapClass = (active: boolean) => `${GAP_CLASS} ${active ? 'bg-pdf-accent' : 'bg-transparent'}`;

/** The page an event of the list is on, `null` on the list's own space. A drag can start on a text node. */
function pageAt(target: EventTarget): { readonly page: number; readonly row: Element } | null {
  const element = target instanceof Element ? target : ((target as Node).parentElement as Element);
  const row = element.closest('[data-page-option]');
  return row === null ? null : { page: Number(row.getAttribute('data-page-option')), row };
}

/**
 * One page of the list with the gap above it. It takes no callbacks: the list handles every event
 * (`data-page-option`), so a page change, a selection or a drag draws again
 * only the rows whose own state it changes, and not every row of a long document.
 */
const PageRow = memo(function PageRow({
  page,
  document,
  t,
  version,
  marks,
  caption,
  isSelected,
  isActive,
  isTabStop,
  isDropGap,
  editing,
}: {
  readonly page: number;
  readonly document: PdfDocumentHandle;
  readonly t: Translator;
  readonly version: string | undefined;
  readonly marks: readonly AnnotationMark[];
  readonly caption: string;
  readonly isSelected: boolean;
  readonly isActive: boolean;
  readonly isTabStop: boolean;
  readonly isDropGap: boolean;
  readonly editing: boolean;
}) {
  return (
    <>
      <div data-gap={page} aria-hidden="true" className={gapClass(isDropGap)} />
      <div
        role="option"
        data-page-option={page}
        // The browser verification scripts
        // select thumbnails by this attribute; it stays a stable hook.
        data-thumb={page}
        aria-selected={isSelected}
        aria-current={isActive ? 'page' : undefined}
        aria-label={t('panel.goToPage', { page: page + 1 })}
        tabIndex={isTabStop ? 0 : -1}
        draggable={editing}
        title={editing ? t('pages.dragHandle', { page: page + 1 }) : undefined}
        className={`relative block w-full cursor-pointer rounded-pdf-control pt-1.5 pb-0.5 text-center ${
          isSelected && !isActive ? 'bg-pdf-accent-tint' : ''
        }`}
      >
        <PageThumbnail
          key={`${page}-${version ?? ''}`}
          document={document}
          pageIndex={page}
          marks={marks}
          width={THUMBNAIL_WIDTH}
          edge={
            isActive
              ? 'rounded-sm outline-2 outline-offset-2 outline-pdf-accent'
              : 'outline-1 outline-kumo-line'
          }
        >
          {isSelected ? (
            <span
              aria-hidden="true"
              className="absolute end-1 top-1 z-10 flex size-4.5 items-center justify-center rounded-sm bg-pdf-accent text-pdf-on-accent"
            >
              <Check size={12} weight="bold" />
            </span>
          ) : null}
        </PageThumbnail>
        <span
          className={`mt-1.5 block text-xs tabular-nums ${
            isSelected || isActive ? 'font-semibold' : 'text-kumo-subtle'
          }`}
        >
          {caption}
        </span>
      </div>
    </>
  );
});

export function PagesPanel({
  document,
  t,
  currentPage,
  selectedPages,
  onSelectionChange,
  onGoToPage,
  onPageAction,
  editing,
  several = false,
  version,
  marks,
}: PagesPanelProps) {
  const listRef = useRef<HTMLDivElement | null>(null);
  const labels = usePageLabels(document);
  const marksByPage = useMarksByPage(marks);
  /**
   * The roving tab stop: exactly one option carries `tabIndex={0}`. It is the page the reader is
   * looking at, so tabbing into the dock lands there, until the focus moves inside the list — and
   * the reader's page again as soon as that changes.
   */
  const [moved, setMoved] = useState({ page: currentPage, from: currentPage });
  // Forgotten while the reader is elsewhere, so coming back to the page does not bring it back.
  if (moved.from !== currentPage) setMoved({ page: currentPage, from: currentPage });
  const focusPage = moved.from === currentPage ? moved.page : currentPage;
  const setFocusPage = (page: number) => setMoved({ page, from: currentPage });
  /** Anchor of a `Shift` range — the last page clicked or toggled. */
  const [anchor, setAnchor] = useState<number | null>(null);
  const [dragPages, setDragPages] = useState<readonly number[] | null>(null);
  const [dropGap, setDropGap] = useState<number | null>(null);

  const pageCount = document.pageCount;
  const pages = useMemo(() => Array.from({ length: pageCount }, (_unused, page) => page), [pageCount]);
  // Sorted, and deduplicated by the set below: every calculation here (ranges,
  // move targets) is order-dependent.
  const selection = useMemo(() => [...selectedPages].sort((a, b) => a - b), [selectedPages]);
  const selected = useMemo(() => new Set(selection), [selection]);
  const firstSelected = selection[0] ?? 0;
  /** How many positions exist once the selection is taken out of the document. */
  const remaining = pageCount - selection.length;

  // A page that no longer exists (a delete landed) must not stay selected: the
  // indices are the shell's, and it cannot know the page count changed.
  useEffect(() => {
    if (selection.some((page) => page >= pageCount)) {
      onSelectionChange(selection.filter((page) => page < pageCount));
    }
  }, [pageCount, selection, onSelectionChange]);

  const applySelection = useCallback(
    (next: readonly number[]) => {
      onSelectionChange([...new Set(next)].sort((a, b) => a - b));
    },
    [onSelectionChange],
  );

  const focusItem = useCallback((page: number) => {
    listRef.current?.querySelector<HTMLElement>(`[data-page-option="${page}"]`)?.focus();
  }, []);

  // Deleting the last pages takes the focused item away: the focus goes to the one now in its place.
  const hadFocus = useRef(false);
  useEffect(() => {
    if (hadFocus.current && globalThis.document.activeElement === globalThis.document.body) {
      focusItem(Math.min(focusPage, pageCount - 1));
    }
  }, [pageCount, focusPage, focusItem]);

  /**
   * Move `moving` to `toIndex` and keep the highlight on those pages. The shell's
   * selection is index-based, so an action without the new indices would leave the
   * outline on whichever pages slid into the old positions.
   */
  const moveSelection = useCallback(
    (toIndex: number, moving: readonly number[]) => {
      onPageAction({ kind: 'move', toIndex });
      onSelectionChange(Array.from({ length: moving.length }, (_unused, offset) => toIndex + offset));
    },
    [onPageAction, onSelectionChange],
  );

  /** One position up or down; the block swaps with exactly one neighbour, and the focus goes along. */
  const moveBy = (direction: -1 | 1) => {
    const toIndex = firstSelected + direction;
    if (!editing || selection.length === 0 || toIndex < 0 || toIndex > remaining) return;
    moveSelection(toIndex, selection);
    setFocusPage(toIndex);
    focusItem(toIndex);
  };

  /** A thumbnail is selected, the list's own space clears. */
  const onListClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    const hit = pageAt(event.target);
    if (hit === null) {
      setAnchor(null);
      applySelection([]);
      return;
    }
    selectPage(hit.page, event);
  };

  const selectPage = (page: number, event: ReactMouseEvent<HTMLDivElement>) => {
    const next = clickSelection({
      selection,
      anchor,
      page,
      shift: event.shiftKey,
      toggle: event.ctrlKey || event.metaKey || several,
    });
    setAnchor(next.anchor);
    if (next.plain) setFocusPage(page);
    applySelection(next.selection);
    if (next.plain) onGoToPage(page);
  };

  /**
   * Keys arrive from the focused option — the only tab stop the list has — and are answered on
   * the listbox, because `Escape`, `Ctrl+A` and the page moves belong to the list as a whole.
   */
  const onListKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const { key, altKey, ctrlKey, metaKey } = event;

    if (key === 'Escape') {
      event.preventDefault();
      setAnchor(null);
      applySelection([]);
      return;
    }

    // `data-owns-select-keys` on the listbox keeps the shell's own Ctrl+A, which selects marks,
    // off this key while the page list has the focus.
    if ((ctrlKey || metaKey) && (key === 'a' || key === 'A')) {
      event.preventDefault();
      applySelection(pages);
      return;
    }

    if ((altKey || ctrlKey || metaKey) && (key === 'ArrowUp' || key === 'ArrowDown')) {
      event.preventDefault();
      moveBy(key === 'ArrowUp' ? -1 : 1);
      return;
    }

    switch (key) {
      case 'ArrowUp':
      case 'ArrowDown': {
        event.preventDefault();
        const next = Math.min(pageCount - 1, Math.max(0, focusPage + (key === 'ArrowDown' ? 1 : -1)));
        setFocusPage(next);
        focusItem(next);
        return;
      }
      case 'Home':
      case 'End': {
        event.preventDefault();
        const next = key === 'Home' ? 0 : pageCount - 1;
        setFocusPage(next);
        focusItem(next);
        return;
      }
      case ' ':
      case 'Spacebar': {
        event.preventDefault();
        setAnchor(focusPage);
        applySelection(
          selected.has(focusPage)
            ? selection.filter((page) => page !== focusPage)
            : [...selection, focusPage],
        );
        return;
      }
      case 'Enter': {
        event.preventDefault();
        onGoToPage(focusPage);
        return;
      }
      case 'Delete':
      case 'Backspace': {
        // The selected pages, never every page; with nothing selected the key does nothing.
        event.preventDefault();
        if (editing && selection.length > 0 && selection.length < pageCount) onPageAction({ kind: 'delete' });
        return;
      }
      default:
        return;
    }
  };

  const startDrag = (event: ReactDragEvent<HTMLDivElement>) => {
    // Only an option is draggable, so a drag starts on one.
    const { page } = pageAt(event.target) as { readonly page: number };
    if (!editing) {
      event.preventDefault();
      return;
    }
    // Dragging an unselected page drags that page: the drag is a selection gesture
    // first, which is what a user pointing at one thumbnail expects.
    const dragging = selected.has(page) ? selection : [page];
    if (!selected.has(page)) {
      setAnchor(page);
      applySelection([page]);
    }
    setDragPages(dragging);
    event.dataTransfer.effectAllowed = 'move';
    // Firefox refuses to start a drag without payload; the text is also what a
    // drop into another application should read.
    event.dataTransfer.setData('text/plain', dragging.map((index) => index + 1).join(', '));
  };

  /** Which gap the pointer is over: the half of the row decides before/after; between rows the gap stays. */
  const onListDragOver = (event: ReactDragEvent<HTMLDivElement>) => {
    if (dragPages === null) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    const hit = pageAt(event.target);
    if (hit === null) return;
    const rect = hit.row.getBoundingClientRect();
    setDropGap(event.clientY > rect.top + rect.height / 2 ? hit.page + 1 : hit.page);
  };

  const dropOnGap = (gap: number) => {
    const dragging = dragPages;
    setDragPages(null);
    setDropGap(null);
    if (dragging === null) return;
    moveSelection(dropIndex(dragging, gap, remaining), dragging);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/*
        Selection changes only: an action's own sentence is announced by the app
        when it lands, and two regions reporting one click is two interruptions.
      */}
      <p aria-live="polite" className="sr-only">
        {t('pages.selected', { count: selection.length })}
      </p>

      <div
        ref={listRef}
        role="listbox"
        aria-multiselectable="true"
        aria-label={t('panel.pages')}
        data-owns-select-keys=""
        className="focus-inset min-h-0 flex-1 overflow-y-auto px-2 pb-2"
        onClick={onListClick}
        onKeyDown={onListKeyDown}
        onBlur={() => {
          hadFocus.current = false;
        }}
        onFocus={(event) => {
          hadFocus.current = true;
          const hit = pageAt(event.target);
          if (hit !== null) setFocusPage(hit.page);
        }}
        onDragStart={startDrag}
        onDragOver={onListDragOver}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropGap(null);
        }}
        onDragEnd={() => {
          setDragPages(null);
          setDropGap(null);
        }}
        onDrop={(event) => {
          event.preventDefault();
          dropOnGap(dropGap ?? pageAt(event.target)?.page ?? pageCount);
        }}
      >
        {pages.map((page) => (
          <PageRow
            key={page}
            page={page}
            document={document}
            t={t}
            version={version}
            marks={marksByPage.get(page) ?? NO_MARKS}
            caption={pageCaption(labels?.[page], page)}
            isSelected={selected.has(page)}
            isActive={page === currentPage}
            isTabStop={page === focusPage}
            isDropGap={dropGap === page}
            editing={editing}
          />
        ))}
        <div data-gap={pageCount} aria-hidden="true" className={gapClass(dropGap === pageCount)} />
      </div>
    </div>
  );
}
