/**
 * The page organiser, the canvas of the Pages task: every page of the document as a large thumbnail
 * in a responsive grid, for putting a document in order at a glance. The task's tools are in the
 * tool row; above the grid is one line with the selection, the "move to" field and the size.
 *
 * It is the page list's bigger sibling and says the same things in the same way: selection is
 * the shell's state (`selectedPages` is a controlled prop), every change leaves as a
 * `PageMoveAction` the app journals, and the view never touches the document. What it adds is
 * the grid: a thumbnail size, arrow keys that walk rows as well as columns, and a drop
 * indicator between two cards instead of between two rows.
 *
 * Three behaviours are deliberate:
 *
 * 1. **One renderer, drawn on demand** — the thumbnails are the page list's own
 *    `PageThumbnail`: a card costs one placeholder until it scrolls near the window, and gives
 *    its canvas up when it leaves, so a 1000-page document is a thousand cheap boxes.
 * 2. **Events are delegated** — the grid listens once and finds the card under the event, so a
 *    card's props are values only (selected, current, dimmed, drop side) and a selection change
 *    redraws the cards it changed, not a thousand closures.
 * 3. **Drag is the pointer shortcut, never the only way** — a keyboard reorders with `Alt`/`Ctrl`
 *    and the arrows, a finger with the "move to" field, and a tap adds a page to the selection
 *    because a touch screen has no `Ctrl`.
 */

import { Check } from '@phosphor-icons/react';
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
import type { PageMoveAction } from './PagesPanel';
import { PageThumbnail } from './PageThumbnail';
import { NO_MARKS, pageCaption, useMarksByPage, usePageLabels } from './page-info';
import { arrowDelta, clickSelection, dropIndex, gridColumns, shiftIndex } from './page-select';
import { usePageMove } from './use-page-move';

export interface OrganizeViewProps {
  readonly document: PdfDocumentHandle;
  /** Which document this is, the same for all its versions; a picture stays only within it. */
  readonly documentId: string;
  readonly t: Translator;
  /** The page the reader was on (0-based): the view opens on it and marks it. */
  readonly currentPage: number;
  readonly selectedPages: readonly number[];
  readonly onSelectionChange: (pages: readonly number[]) => void;
  /** A double click or Enter on a page: show it in the document. */
  readonly onOpenPage: (pageIndex: number) => void;
  readonly onPageAction: (action: PageMoveAction) => void;
  /** False in viewing mode: selection stays available, every action is disabled. */
  readonly editing: boolean;
  /** Changes with the working version, so a rotated page is drawn again. */
  readonly version?: string;
  readonly marks?: readonly AnnotationMark[];
}

/** The thumbnail widths the size slider steps through. */
const THUMBNAIL_SIZES: readonly number[] = [112, 160, 212, 280];
/** A card's padding, around its thumbnail. */
const CARD_CHROME = 8;
/** The grid's own padding and gap, which `gridColumns` needs to count the columns it will make. */
const GRID_PADDING = 16;
const GRID_GAP = 16;
/** Below this width the view opens on a size that puts two columns on a phone. */
const NARROW = 600;

/** The step of the size slider the view opens on. */
function firstStep(): number {
  const { innerWidth } = globalThis;
  if (innerWidth >= NARROW) return 2;
  return gridColumns(innerWidth, (THUMBNAIL_SIZES[1] as number) + CARD_CHROME, GRID_GAP, GRID_PADDING) < 2
    ? 0
    : 1;
}
/** How much taller than wide a page may be drawn before its card stops growing: an A4 page fills it. */
const TALLEST = 1.42;

const LINE_BUTTON =
  'inline-flex min-h-pdf-control items-center rounded-pdf-control px-2 hover:bg-kumo-tint disabled:hover:bg-transparent';

/** The page index of the card an event happened in, or `null` for the grid's own space. */
function cardPage(target: EventTarget | null): number | null {
  const card = (target as Element | null)?.closest<HTMLElement>('[data-page-option]');
  return card === null || card === undefined ? null : Number(card.dataset.pageOption);
}

function isRtl(): boolean {
  return globalThis.document.documentElement.dir === 'rtl';
}

interface CardProps {
  readonly document: PdfDocumentHandle;
  readonly documentId: string;
  readonly page: number;
  readonly caption: string;
  readonly label: string;
  readonly hint: string | undefined;
  readonly selected: boolean;
  readonly current: boolean;
  readonly focusable: boolean;
  readonly dragging: boolean;
  readonly drop: 'before' | 'after' | null;
  readonly draggable: boolean;
  readonly size: number;
  readonly version: string | undefined;
  readonly marks: readonly AnnotationMark[];
}

const OrganizeCard = memo(function OrganizeCard({
  document,
  page,
  caption,
  label,
  hint,
  selected,
  current,
  focusable,
  dragging,
  drop,
  draggable,
  size,
  documentId,
  version,
  marks,
}: CardProps) {
  return (
    <div
      role="option"
      data-page-option={page}
      aria-selected={selected}
      aria-current={current ? 'page' : undefined}
      aria-label={label}
      tabIndex={focusable ? 0 : -1}
      draggable={draggable}
      title={hint}
      className={`relative cursor-pointer rounded-pdf-control p-1 text-center ${dragging ? 'opacity-40' : ''}`}
    >
      <PageThumbnail
        key={documentId}
        document={document}
        pageIndex={page}
        version={version}
        marks={marks}
        width={size}
        maxHeight={Math.round(size * TALLEST)}
        rootMargin="240px"
        edge={selected ? 'outline-3 outline-pdf-accent' : 'shadow-pdf-page'}
      >
        {selected ? (
          <span
            aria-hidden="true"
            className="absolute end-2 top-2 z-10 flex size-5.5 items-center justify-center rounded-sm bg-pdf-accent text-pdf-on-accent"
          >
            <Check size={14} weight="bold" />
          </span>
        ) : null}
      </PageThumbnail>
      <span className={`mt-2 block text-sm tabular-nums ${selected ? 'font-semibold' : 'text-kumo-subtle'}`}>
        {caption}
      </span>
      {drop === null ? null : (
        <span
          aria-hidden="true"
          data-drop={drop}
          className={`pointer-events-none absolute inset-y-0 z-20 w-0.5 bg-pdf-accent ${
            drop === 'before' ? '-start-[9px]' : '-end-[9px]'
          }`}
        />
      )}
    </div>
  );
});

export function OrganizeView({
  document,
  t,
  currentPage,
  selectedPages,
  onSelectionChange,
  onOpenPage,
  onPageAction,
  editing,
  documentId,
  version,
  marks,
}: OrganizeViewProps) {
  const listRef = useRef<HTMLDivElement | null>(null);
  const labels = usePageLabels(document);
  const marksByPage = useMarksByPage(marks);
  const moveToId = useId();
  const sizeId = useId();
  const helpId = useId();
  /** The roving tab stop: exactly one card carries `tabIndex={0}`. */
  const [focusPage, setFocusPage] = useState(currentPage);
  /** Anchor of a `Shift` range — the last page clicked or toggled. */
  const [anchor, setAnchor] = useState<number | null>(null);
  const [step, setStep] = useState(firstStep);
  const [dragPages, setDragPages] = useState<readonly number[] | null>(null);
  const [dropTarget, setDropTarget] = useState<{ readonly page: number; readonly after: boolean } | null>(
    null,
  );
  const [moveTo, setMoveTo] = useState('');
  const [announcement, setAnnouncement] = useState('');
  /** A page was reached with the keyboard: the keys that move it are on screen. */
  const [keyed, setKeyed] = useState(false);

  const size = THUMBNAIL_SIZES[step] as number;
  const pageCount = document.pageCount;
  const pages = useMemo(() => Array.from({ length: pageCount }, (_unused, page) => page), [pageCount]);
  const selection = useMemo(() => [...selectedPages].sort((a, b) => a - b), [selectedPages]);
  const selected = useMemo(() => new Set(selection), [selection]);
  const dragged = useMemo(() => new Set(dragPages ?? []), [dragPages]);
  const firstSelected = selection[0] ?? 0;
  /** How many positions exist once the selection is taken out of the document. */
  const remaining = pageCount - selection.length;
  const focusStop = Math.min(focusPage, pageCount - 1);

  // The view opens on the page the reader was looking at, and a focus that was on the pages it covers goes
  // there. Only at mount: the page on screen then.
  // biome-ignore lint/correctness/useExhaustiveDependencies: see above
  useEffect(() => {
    const list = listRef.current as HTMLDivElement;
    const card = list.querySelector<HTMLElement>(`[data-page-option="${currentPage}"]`);
    card?.scrollIntoView({ block: 'nearest' });
    if (globalThis.document.activeElement?.contains(list) === true) card?.focus({ preventScroll: true });
  }, []);

  const focusCard = useCallback((page: number) => {
    listRef.current?.querySelector<HTMLElement>(`[data-page-option="${page}"]`)?.focus();
  }, []);

  // A change that is being made turns the "move to" field off, and one that removes pages takes their
  // cards away: either way the focus falls to the document, and the arrows start from nowhere. Once
  // the view can be edited again the focus goes back to where it was, or to the card now in its place.
  // A focus that left for a control outside the view is not the view's to give back.
  const lastFocus = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const last = lastFocus.current;
    if (!editing || last === null || globalThis.document.activeElement !== globalThis.document.body) return;
    if (last.isConnected && !(last as HTMLButtonElement).disabled) last.focus();
    else focusCard(focusStop);
  }, [editing, focusStop, focusCard]);

  // A page that no longer exists (a delete landed, an undo shortened the document) must not
  // stay selected: the indices are the shell's, and it cannot know the page count changed.
  useEffect(() => {
    if (selection.some((page) => page >= pageCount)) {
      onSelectionChange(selection.filter((page) => page < pageCount));
    }
  }, [pageCount, selection, onSelectionChange]);

  const applySelection = (next: readonly number[]) => {
    const sorted = [...new Set(next)].sort((a, b) => a - b);
    forgetMove();
    onSelectionChange(sorted);
    setAnnouncement(t('pages.selected', { count: sorted.length }));
  };

  /** How many cards the grid has in a row right now. */
  const columns = () =>
    gridColumns((listRef.current as HTMLElement).clientWidth, size + CARD_CHROME, GRID_GAP, GRID_PADDING);

  const { move: movePages, forget: forgetMove } = usePageMove(selection, onPageAction, (toIndex) => {
    setAnnouncement(t('organize.movedTo', { position: toIndex + 1 }));
    setFocusPage(toIndex);
    // The field turns off while pages move, and its focus falls to the document.
    const { activeElement, body } = globalThis.document;
    const inView = lastFocus.current !== null && activeElement === body;
    if (inView || activeElement?.closest('[data-organize-view]') != null) focusCard(toIndex);
  });

  /** The block moves `delta` places: one for an arrow, a row for up and down. */
  const moveBy = (delta: number) => {
    const to = shiftIndex(firstSelected, delta, remaining);
    if (!editing || selection.length === 0 || to === null) return;
    movePages(to, selection);
  };

  const onClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    const page = cardPage(event.target);
    if (page === null) {
      // The grid's own space, never a card, clears the selection.
      setAnchor(null);
      applySelection([]);
      return;
    }
    const next = clickSelection({
      selection,
      anchor,
      page,
      shift: event.shiftKey,
      toggle: event.ctrlKey || event.metaKey || (event.nativeEvent as PointerEvent).pointerType === 'touch',
    });
    setAnchor(next.anchor);
    setFocusPage(page);
    applySelection(next.selection);
  };

  /**
   * Keys arrive from the focused card, the only thing in the grid that takes focus. `Escape`
   * belongs to the whole view and is handled where it is mounted; a key in the toolbar's own
   * controls never reaches the grid.
   */
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const page = cardPage(event.target) as number;
    const { key, altKey, ctrlKey, metaKey } = event;
    const accel = ctrlKey || metaKey;

    if (accel && (key === 'a' || key === 'A')) {
      event.preventDefault();
      applySelection(pages);
      return;
    }

    const delta = arrowDelta(key, columns(), isRtl());
    if (delta !== null) {
      event.preventDefault();
      if (altKey || accel) {
        moveBy(delta);
        return;
      }
      const next = Math.min(pageCount - 1, Math.max(0, focusStop + delta));
      setFocusPage(next);
      focusCard(next);
      return;
    }

    switch (key) {
      case 'Home':
      case 'End': {
        event.preventDefault();
        const next = key === 'Home' ? 0 : pageCount - 1;
        setFocusPage(next);
        focusCard(next);
        return;
      }
      case ' ':
      case 'Spacebar': {
        event.preventDefault();
        setAnchor(page);
        applySelection(selected.has(page) ? selection.filter((item) => item !== page) : [...selection, page]);
        return;
      }
      case 'Enter': {
        event.preventDefault();
        onOpenPage(page);
        return;
      }
      case 'Delete':
      case 'Backspace': {
        // The selected pages, never every page; with nothing selected the key does nothing.
        event.preventDefault();
        if (editing && selection.length > 0 && selection.length < pageCount) {
          onPageAction({ kind: 'delete', pages: selection });
        }
        return;
      }
      default:
        return;
    }
  };

  const onDragStart = (event: ReactDragEvent<HTMLDivElement>) => {
    const page = cardPage(event.target);
    if (page === null) return;
    if (!editing) {
      event.preventDefault();
      return;
    }
    // Dragging an unselected page drags that page: the drag is a selection gesture
    // first, which is what a user pointing at one thumbnail expects.
    const moving = selected.has(page) ? selection : [page];
    if (!selected.has(page)) {
      setAnchor(page);
      applySelection([page]);
    }
    setDragPages(moving);
    event.dataTransfer.effectAllowed = 'move';
    // Firefox refuses to start a drag without payload; the text is also what a
    // drop into another application should read.
    event.dataTransfer.setData('text/plain', moving.map((index) => index + 1).join(', '));
  };

  /** Which side of a card the pointer is on decides before or after it. */
  const onDragOver = (event: ReactDragEvent<HTMLDivElement>) => {
    // A file dragged in from outside is not a reorder: the shell's own drop zone has it.
    if (dragPages === null) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    const page = cardPage(event.target);
    if (page === null) return;
    const rect = event.currentTarget
      .querySelector(`[data-page-option="${page}"]`)
      ?.getBoundingClientRect() as DOMRect;
    const right = event.clientX > rect.left + rect.width / 2;
    const after = right !== isRtl();
    setDropTarget((previous) =>
      previous?.page === page && previous.after === after ? previous : { page, after },
    );
  };

  const onDrop = (event: ReactDragEvent<HTMLDivElement>) => {
    event.preventDefault();
    const moving = dragPages;
    const gap = dropTarget === null ? pageCount : dropTarget.page + (dropTarget.after ? 1 : 0);
    setDragPages(null);
    setDropTarget(null);
    if (moving === null) return;
    movePages(dropIndex(moving, gap, remaining), moving);
  };

  const submitMoveTo = (event: ReactFormEvent<HTMLFormElement>) => {
    event.preventDefault();
    // The field's own `min`/`max` hold the value inside 1…remaining + 1 (the browser refuses to
    // submit anything else), and the button is off while the field is empty.
    const to = Number.parseInt(moveTo, 10) - 1;
    setMoveTo('');
    movePages(to, selection);
  };

  const none = selection.length === 0;

  return (
    <section
      aria-label={t('tools.group.pages')}
      data-organize-view=""
      // The shell's Ctrl+A and Delete are about marks on the page; here they are about pages.
      data-owns-select-keys=""
      className="absolute inset-0 z-10 flex min-h-0 flex-col bg-pdf-surround"
      onFocus={(event) => {
        lastFocus.current = event.target as HTMLElement;
      }}
      onBlur={(event) => {
        const next = event.relatedTarget;
        if (next !== null && !event.currentTarget.contains(next)) lastFocus.current = null;
      }}
    >
      <p aria-live="polite" className="sr-only">
        {announcement}
      </p>

      <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 px-4 pt-1.5 text-sm">
        <span className="px-2 font-semibold tabular-nums">
          {t('pages.selected', { count: selection.length })}
        </span>
        <button type="button" className={LINE_BUTTON} onClick={() => applySelection(pages)}>
          {t('pages.selectAll')}
        </button>
        <button
          type="button"
          className={LINE_BUTTON}
          disabled={none}
          onClick={() => {
            applySelection([]);
            focusCard(focusStop);
          }}
        >
          {t('pages.clearSelection')}
        </button>
        {/* The touch and keyboard path to a far reorder, beside the drag the pointer has. */}
        <form
          className={`flex items-center gap-2 ps-2 ${none ? 'max-phone:hidden' : ''}`}
          onSubmit={submitMoveTo}
        >
          <label className="text-kumo-subtle" htmlFor={moveToId}>
            {t('pages.moveTo')}
          </label>
          <input
            id={moveToId}
            type="number"
            min={1}
            max={Math.max(1, remaining + 1)}
            className="h-pdf-control w-13 rounded-pdf-control border border-pdf-control-line bg-kumo-base px-2 tabular-nums disabled:opacity-45"
            value={moveTo}
            disabled={!editing || none}
            onChange={(event) => setMoveTo(event.target.value)}
          />
          <button
            type="submit"
            disabled={!editing || none || moveTo.trim() === ''}
            className={`${LINE_BUTTON} min-w-pdf-control justify-center border border-pdf-control-line`}
          >
            {t('pages.move')}
          </button>
        </form>
        <label
          htmlFor={sizeId}
          className="ms-auto flex min-h-pdf-control items-center gap-3 px-2 text-kumo-subtle max-phone:hidden"
        >
          {t('organize.size')}
          <input
            id={sizeId}
            type="range"
            min={0}
            max={THUMBNAIL_SIZES.length - 1}
            step={1}
            value={step}
            aria-valuetext={`${size} px`}
            className="h-pdf-control w-32 accent-pdf-accent"
            onChange={(event) => setStep(Number(event.target.value))}
          />
        </label>
      </div>

      <p id={helpId} className="sr-only">
        {t('organize.help')}
      </p>

      <div
        ref={listRef}
        role="listbox"
        aria-multiselectable="true"
        aria-label={t('tools.group.pages')}
        aria-describedby={helpId}
        className="focus-inset grid min-h-0 flex-1 touch-manipulation scroll-pb-12 content-start gap-4 overflow-y-auto px-4 pt-2.5 pb-12"
        style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${size + CARD_CHROME}px, 1fr))` }}
        onClick={onClick}
        onDoubleClick={(event) => {
          const page = cardPage(event.target);
          if (page !== null) onOpenPage(page);
        }}
        onKeyDown={onKeyDown}
        onFocus={(event) => {
          setFocusPage(cardPage(event.target) as number);
          setKeyed(event.target.matches(':focus-visible'));
        }}
        onBlur={() => setKeyed(false)}
        onDragStart={onDragStart}
        onDragOver={onDragOver}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropTarget(null);
        }}
        onDragEnd={() => {
          setDragPages(null);
          setDropTarget(null);
        }}
        onDrop={onDrop}
      >
        {pages.map((page) => (
          <OrganizeCard
            key={page}
            document={document}
            documentId={documentId}
            page={page}
            caption={pageCaption(labels?.[page], page)}
            label={t('organize.page', { page: page + 1 })}
            hint={editing ? t('pages.dragHandle', { page: page + 1 }) : undefined}
            selected={selected.has(page)}
            current={page === currentPage}
            focusable={page === focusStop}
            dragging={dragged.has(page)}
            drop={dropTarget?.page === page ? (dropTarget.after ? 'after' : 'before') : null}
            draggable={editing}
            size={size}
            version={version}
            marks={marksByPage.get(page) ?? NO_MARKS}
          />
        ))}
      </div>
      {/* The sentence above says it to a screen reader. The grid keeps this height free at its end. */}
      {keyed && editing ? (
        <p
          aria-hidden="true"
          data-organize-keys=""
          className="pointer-events-none absolute inset-x-0 bottom-0 border-t border-kumo-line bg-kumo-base px-4 py-2 text-sm text-kumo-default"
        >
          {t(none ? 'organize.keys.select' : 'organize.keys.move')}
        </p>
      ) : null}
    </section>
  );
}
