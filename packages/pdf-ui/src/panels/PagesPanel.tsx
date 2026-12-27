/**
 * Page list of the left dock.
 *
 * Page management: the thumbnails are selectable (click, `Ctrl`/`Cmd`
 * toggle, `Shift` range, `Ctrl+A` while the list owns focus, `Escape`), movable
 * (drag, arrow keys, or an explicit "move to" field) and rotatable/deletable/
 * duplicatable/extractable as a set. Every one of those leaves the panel as a
 * `PageMoveAction` — the panel never touches the document or the engine, and selection is the shell's state
 * (`selectedPages` is a controlled prop), so the list and the commands that act
 * on it cannot disagree about what is selected.
 *
 * Four behaviours are deliberate:
 *
 * 1. **Laziness** — a 2000-page document must not start 2000 render tasks when
 *    the dock opens; each item observes itself and only then asks the engine for
 *    its page.
 * 2. **A fresh canvas per attempt, and an observer that stays attached** — a
 *    superseded render task writing into a reused node shows pages upside down,
 *    and disconnecting the observer after its first hit leaves aborted thumbnails
 *    black forever.
 * 3. **No hover-only affordance** — a per-card toolbar shown by `group-hover:flex` is
 *    unreachable on touch, and drag reordering needs a keyboard equivalent. The
 *    selection toolbar is always in flow when something is selected, and every reorder
 *    has two non-drag equivalents: `Alt`/`Ctrl` + arrows, and the "move to page" field.
 * 4. **One announcement** — the live region reports the selection only; the
 *    action's own sentence is announced by the app when the action lands,
 *    so a click that both selects and moves cannot be
 *    announced twice.
 */

import {
  ArrowBendDownRight,
  ArrowClockwise,
  ArrowCounterClockwise,
  ArrowDown,
  ArrowUp,
  Copy,
  Export,
  Trash,
} from '@phosphor-icons/react';
import type { PdfDocumentHandle } from 'pdf-core';
import type { AnnotationMark } from 'pdf-core/ops/annotations';
import type { Translator } from 'pdf-shared';
import {
  memo,
  type DragEvent as ReactDragEvent,
  type FormEvent as ReactFormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Button } from '../components/Button';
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
      /** The pages to act on, when the control names them (a thumbnail's own button); else the selection. */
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
  /**
   * Opens the extract-pages dialog. Optional: a shell without a dialog host
   * leaves the button disabled instead of shipping a control that does nothing.
   */
  readonly onExtract?: () => void;
  readonly version?: string;
  /**
   * The session's marks the file does not hold yet. The main view draws them over the
   * page; a thumbnail without them would show a marked page as clean.
   */
  readonly marks?: readonly AnnotationMark[];
}

/** Thumbnail width; the page's own aspect ratio supplies the height. */
const THUMBNAIL_WIDTH = 104;

/**
 * The drop indicator is a real element between two rows, in flow and always
 * present, so highlighting a gap cannot move the rows under the pointer while a
 * drag is in flight.
 */
const GAP_CLASS = 'my-1 h-0.5 rounded-full';

const INPUT_CLASS =
  'h-6 w-14 rounded-sm border border-kumo-line bg-kumo-base px-1 text-xs text-kumo-default tabular-nums outline-none focus:ring-1 focus:ring-kumo-focus disabled:opacity-50';

const gapClass = (active: boolean) => `${GAP_CLASS} ${active ? 'bg-pdf-accent' : 'bg-transparent'}`;

const QUICK_ACTION_CLASS =
  'pointer-events-auto flex size-6 items-center justify-center rounded text-kumo-default hover:bg-kumo-recessed transition-colors';

/** The page an event of the list is on, `null` on the list's own space. A drag can start on a text node. */
function pageAt(target: EventTarget): { readonly page: number; readonly row: Element } | null {
  const element = target instanceof Element ? target : ((target as Node).parentElement as Element);
  const row = element.closest('[data-page-option]');
  return row === null ? null : { page: Number(row.getAttribute('data-page-option')), row };
}

/**
 * One page of the list with the gap above it. It takes no callbacks: the list handles every event
 * (`data-page-option`, `data-page-action`), so a page change, a selection or a drag draws again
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
  deletable,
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
  readonly deletable: boolean;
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
        className={`group relative block w-full cursor-pointer rounded-sm border p-1 text-center outline-none focus-visible:ring-2 focus-visible:ring-kumo-focus ${
          isSelected
            ? 'border-pdf-accent bg-kumo-tint'
            : isActive
              ? 'border-kumo-strong/60 bg-kumo-recessed/60 font-medium'
              : 'border-kumo-line hover:border-kumo-subtle'
        }`}
      >
        {/* Floating quick-action pill on hover (Image #2) */}
        {editing ? (
          <div className="pointer-events-none absolute end-1.5 top-1.5 z-20 hidden group-hover:flex group-focus-within:flex flex-col items-center gap-0.5 rounded-md border border-kumo-line/80 bg-kumo-base/95 p-0.5 shadow-md backdrop-blur-xs">
            <button
              type="button"
              data-page-action="right"
              title={t('context.rotateCW')}
              aria-label={t('pages.rotate.right')}
              className={`${QUICK_ACTION_CLASS} hover:text-kumo-strong`}
            >
              <ArrowClockwise size={13} weight="bold" />
            </button>
            <button
              type="button"
              data-page-action="left"
              title={t('context.rotateCCW')}
              aria-label={t('pages.rotate.left')}
              className={`${QUICK_ACTION_CLASS} hover:text-kumo-strong`}
            >
              <ArrowCounterClockwise size={13} weight="bold" />
            </button>
            <button
              type="button"
              data-page-action="delete"
              title={t('pages.delete')}
              aria-label={t('pages.delete')}
              disabled={!deletable}
              className={`${QUICK_ACTION_CLASS} hover:text-kumo-danger disabled:opacity-30`}
            >
              <Trash size={13} weight="bold" />
            </button>
          </div>
        ) : null}

        <PageThumbnail
          key={`${page}-${version ?? ''}`}
          document={document}
          pageIndex={page}
          marks={marks}
          width={THUMBNAIL_WIDTH}
        />
        <span
          className={`mt-1 block text-xs tabular-nums ${
            isSelected || isActive ? 'font-medium text-kumo-strong' : 'text-kumo-subtle'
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
  onExtract,
  version,
  marks,
}: PagesPanelProps) {
  const listRef = useRef<HTMLDivElement | null>(null);
  const labels = usePageLabels(document);
  const marksByPage = useMarksByPage(marks);
  const moveToId = useId();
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
  const [moveTo, setMoveTo] = useState('');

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

  /** One position up or down; the block swaps with exactly one neighbour. */
  const moveBy = useCallback(
    (direction: -1 | 1) => {
      if (selection.length === 0) return;
      const toIndex = firstSelected + direction;
      if (toIndex < 0 || toIndex > remaining) return;
      moveSelection(toIndex, selection);
    },
    [firstSelected, moveSelection, remaining, selection],
  );

  /** A thumbnail's own button acts on that page alone, a thumbnail is selected, the list's own space clears. */
  const onListClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    const hit = pageAt(event.target);
    if (hit === null) {
      setAnchor(null);
      applySelection([]);
      return;
    }
    const action = (event.target as Element).closest('[data-page-action]')?.getAttribute('data-page-action');
    if (action === undefined) {
      selectPage(hit.page, event);
      return;
    }
    // The page travels with the action: the selection set here is not committed yet when the
    // action runs, so it would act on the old one.
    const own = [hit.page];
    onSelectionChange(own);
    onPageAction(
      action === 'delete'
        ? { kind: 'delete', pages: own }
        : { kind: 'rotate', direction: action as 'left' | 'right', pages: own },
    );
  };

  const selectPage = (page: number, event: ReactMouseEvent<HTMLDivElement>) => {
    const next = clickSelection({
      selection,
      anchor,
      page,
      shift: event.shiftKey,
      toggle: event.ctrlKey || event.metaKey,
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

  const submitMoveTo = (event: ReactFormEvent<HTMLFormElement>) => {
    event.preventDefault();
    // The field's own `min`/`max` hold the value inside 1…remaining + 1 (the browser refuses to
    // submit anything else), and the button is off while the field is empty.
    setMoveTo('');
    moveSelection(Number.parseInt(moveTo, 10) - 1, selection);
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

      {selection.length > 0 ? (
        <div
          role="toolbar"
          aria-label={t('panel.pages.selection', { count: selection.length })}
          className="flex shrink-0 flex-col gap-1 border-b border-kumo-line bg-kumo-tint px-1.5 py-1"
        >
          <div className="flex flex-wrap items-center gap-1">
            <Button
              shape="square"
              variant="secondary"
              icon={ArrowCounterClockwise}
              disabled={!editing}
              aria-label={t('pages.rotate.left')}
              title={t('pages.rotate.left')}
              onClick={() => onPageAction({ kind: 'rotate', direction: 'left' })}
            />
            <Button
              shape="square"
              variant="secondary"
              icon={ArrowClockwise}
              disabled={!editing}
              aria-label={t('pages.rotate.right')}
              title={t('pages.rotate.right')}
              onClick={() => onPageAction({ kind: 'rotate', direction: 'right' })}
            />
            <Button
              shape="square"
              variant="secondary"
              icon={Copy}
              disabled={!editing}
              aria-label={t('pages.duplicate')}
              title={t('pages.duplicate')}
              onClick={() => onPageAction({ kind: 'duplicate' })}
            />
            <Button
              shape="square"
              variant="secondary-destructive"
              icon={Trash}
              // Deleting every page would leave no document, so the button never offers it.
              disabled={!editing || selection.length >= pageCount}
              aria-label={t('pages.delete')}
              title={t('pages.delete')}
              onClick={() => onPageAction({ kind: 'delete' })}
            />
            <Button
              shape="square"
              variant="secondary"
              icon={Export}
              disabled={!editing || onExtract === undefined}
              aria-label={t('pages.extract.title')}
              title={t('pages.extract.title')}
              onClick={() => onExtract?.()}
            />
            <Button
              shape="square"
              variant="secondary"
              icon={ArrowUp}
              disabled={!editing || firstSelected === 0}
              aria-label={t('pages.moveUp')}
              title={t('pages.moveUp')}
              onClick={() => moveBy(-1)}
            />
            <Button
              shape="square"
              variant="secondary"
              icon={ArrowDown}
              disabled={!editing || firstSelected + 1 > remaining}
              aria-label={t('pages.moveDown')}
              title={t('pages.moveDown')}
              onClick={() => moveBy(1)}
            />
          </div>
          {/*
            The touch and keyboard path to a reorder: drag is the pointer shortcut,
            this field is the one that works with a finger, a stylus or a keyboard
            alone.
          */}
          <form className="flex items-center gap-1" onSubmit={submitMoveTo}>
            <label className="text-xs text-kumo-subtle" htmlFor={moveToId}>
              {t('pages.moveTo')}
            </label>
            <input
              id={moveToId}
              type="number"
              min={1}
              max={Math.max(1, remaining + 1)}
              className={INPUT_CLASS}
              value={moveTo}
              disabled={!editing}
              onChange={(event) => setMoveTo(event.target.value)}
            />
            <Button
              type="submit"
              shape="square"
              variant="secondary"
              icon={ArrowBendDownRight}
              disabled={!editing || moveTo.trim() === ''}
              aria-label={t('pages.moveTo')}
              title={t('pages.moveTo')}
            />
          </form>
        </div>
      ) : null}

      <div
        ref={listRef}
        role="listbox"
        aria-multiselectable="true"
        aria-label={t('panel.pages')}
        data-owns-select-keys=""
        className="min-h-0 flex-1 overflow-y-auto p-2"
        onClick={onListClick}
        onKeyDown={onListKeyDown}
        onFocus={(event) => {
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
            deletable={pageCount > 1}
          />
        ))}
        <div data-gap={pageCount} aria-hidden="true" className={gapClass(dropGap === pageCount)} />
      </div>
    </div>
  );
}
