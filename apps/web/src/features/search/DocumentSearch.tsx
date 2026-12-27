/**
 * "Find in document": the field in the top bar. At rest it is a short field; while a search is open it
 * holds the counter and the steps too, and where the bar is too narrow for a field it opens over it.
 * It never covers the page and never finds a tool.
 */

import { CaretDown, CaretUp, ListBullets, MagnifyingGlass, X } from '@phosphor-icons/react';
import type { Translator } from 'pdf-shared';
import { Menu, MenuItem } from 'pdf-ui/menu';
import type { FindReport } from 'pdf-ui/viewer';
import { type FocusEvent, type KeyboardEvent, useEffect, useRef, useState } from 'react';
import { chordLabel, dialogOwnsKey, withShortcut } from '../../useShortcuts';
import { COMPACT_QUERY, useMediaQuery } from '../core/use-media-query';
import { currentViewer, saveStore } from '../save/save-store';
import { openLeftPanel } from '../shell/shell-store';
import {
  closeFind,
  findStore,
  openFind,
  searchedDocumentLeft,
  showFind,
  stepFind,
  typeFindQuery,
  useFind,
} from './find-store';

const FIND_KEYS = chordLabel({ key: 'f', accel: true });

const ICON_BUTTON =
  'flex size-7 shrink-0 items-center justify-center rounded-pdf-control text-kumo-default hover:bg-kumo-tint pointer-coarse:size-11';

/** While the rest of the document is read its total grows; it is said at most this often. */
const COUNT_EVERY_MS = 1000;

/** `report`, with a total that only grew held back to one change a second. */
function useSteadyReport(report: FindReport): FindReport {
  const [shown, setShown] = useState(report);
  const shownAt = useRef(0);
  const { status, matches, current } = report;
  const grew = status === shown.status && current === shown.current && matches > shown.matches;
  useEffect(() => {
    const show = () => {
      shownAt.current = performance.now();
      setShown({ status, matches, current });
    };
    const wait = grew ? COUNT_EVERY_MS - (performance.now() - shownAt.current) : 0;
    if (wait <= 0) {
      show();
      return undefined;
    }
    const timer = setTimeout(show, wait);
    return () => clearTimeout(timer);
  }, [status, matches, current, grew]);
  return shown;
}

export interface DocumentSearchProps {
  readonly t: Translator;
  /** Opens find and replace with the word; absent while the document cannot be edited. */
  readonly onReplace?: ((query: string) => void) | undefined;
}

export function DocumentSearch({ t, onReplace }: DocumentSearchProps) {
  const open = useFind((state) => state.open);
  const query = useFind((state) => state.query);
  const focusRequests = useFind((state) => state.focusRequests);
  const status = useFind((state) => state.status);
  const matches = useFind((state) => state.matches);
  const current = useFind((state) => state.current);
  const compact = useMediaQuery(COMPACT_QUERY);
  const regionRef = useRef<HTMLElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const iconRef = useRef<HTMLButtonElement | null>(null);
  /** Where the focus was when the search opened: it goes back there. */
  const openerRef = useRef<Element | null>(null);

  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (dialogOwnsKey(event.target)) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
        event.preventDefault();
        openFind();
      } else if (event.key === 'F3' && findStore.get().open) {
        event.preventDefault();
        stepFind(event.shiftKey);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      closeFind();
    };
  }, []);

  useEffect(() => {
    let searched = currentViewer();
    return saveStore.subscribe(() => {
      if (currentViewer() === searched) return;
      searched = currentViewer();
      searchedDocumentLeft();
    });
  }, []);

  useEffect(() => {
    if (focusRequests === 0 || !findStore.get().open) return;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [focusRequests]);

  useEffect(() => {
    if (!open) return undefined;
    return () => {
      const { activeElement } = document;
      if (activeElement !== document.body && regionRef.current?.contains(activeElement) !== true) return;
      const opener = openerRef.current;
      openerRef.current = null;
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
      else if (iconRef.current !== null) iconRef.current.focus();
      else inputRef.current?.blur();
    };
  }, [open]);

  const shown = useSteadyReport({ status, matches, current });
  const asked = query.trim() !== '';
  const found = asked && shown.status === 'found' && shown.matches > 0;
  const count =
    shown.status === 'idle' || !asked
      ? ''
      : found
        ? t('viewer.find.matches', { current: shown.current, total: shown.matches })
        : shown.status === 'none'
          ? t('viewer.find.noMatches')
          : t('viewer.find.scanning');
  const steppable = asked && (status === 'idle' || matches > 0);
  // "No matches" leaves the word no room beside the arrows on a phone, and they do nothing then.
  const stepButton = shown.status === 'none' ? `${ICON_BUTTON} max-phone:hidden` : ICON_BUTTON;

  const onFocus = (event: FocusEvent) => {
    if (regionRef.current?.contains(event.relatedTarget) !== true) openerRef.current ??= event.relatedTarget;
    showFind();
  };
  const onBlur = (event: FocusEvent) => {
    // A window that loses the focus keeps the field: the reader comes back to it.
    if (!document.hasFocus() || regionRef.current?.contains(event.relatedTarget) === true) return;
    if (findStore.get().query === '') {
      openerRef.current = null;
      closeFind();
    }
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && closeFind()) {
      event.preventDefault();
      event.stopPropagation();
    }
  };

  if (compact && !open) {
    return (
      <button
        ref={iconRef}
        type="button"
        aria-label={t('viewer.find.label')}
        title={withShortcut(t('viewer.find.label'), FIND_KEYS)}
        onClick={openFind}
        className="flex size-pdf-control shrink-0 items-center justify-center rounded-pdf-control hover:bg-kumo-tint"
      >
        <MagnifyingGlass aria-hidden="true" className="size-4.5" />
      </button>
    );
  }
  return (
    <search
      ref={regionRef}
      onKeyDown={onKeyDown}
      className={
        compact
          ? 'focus-frame absolute inset-0 z-10 flex items-center gap-1 bg-kumo-base ps-4 pe-2'
          : `focus-frame ms-2 flex h-pdf-control items-center gap-1 rounded-pdf-control border border-pdf-control-line bg-kumo-base ps-2.5 pe-1 ${
              open ? 'w-100 xl:w-108' : 'w-60'
            }`
      }
    >
      <MagnifyingGlass aria-hidden="true" className="size-4 shrink-0 text-kumo-subtle" />
      <input
        ref={inputRef}
        type="text"
        value={query}
        aria-label={t('viewer.find.label')}
        placeholder={t('viewer.find.label')}
        autoComplete="off"
        spellCheck={false}
        onFocus={onFocus}
        onBlur={onBlur}
        onChange={(event) => typeFindQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
          event.preventDefault();
          stepFind(event.shiftKey);
        }}
        className="-my-px h-pdf-control min-w-0 flex-1 bg-transparent px-1 text-sm text-kumo-default outline-none"
      />
      {open ? (
        <>
          <span role="status" aria-live="polite" className="sr-only">
            {count}
          </span>
          {found ? (
            <Menu
              t={t}
              label={t('viewer.find.label')}
              trigger={
                <button
                  type="button"
                  className="h-7 shrink-0 rounded-pdf-control px-2 text-sm whitespace-nowrap text-kumo-subtle tabular-nums hover:bg-kumo-tint pointer-coarse:h-11"
                >
                  {count}
                </button>
              }
            >
              <MenuItem
                icon={ListBullets}
                label={t('find.listAll')}
                onSelect={() => openLeftPanel('searchResults')}
              />
            </Menu>
          ) : (
            <span aria-hidden="true" className="shrink-0 px-2 text-sm whitespace-nowrap text-kumo-subtle">
              {count}
            </span>
          )}
          <button
            type="button"
            aria-label={t('viewer.find.previous')}
            title={withShortcut(t('viewer.find.previous'), 'Shift+F3')}
            disabled={!steppable}
            onClick={() => stepFind(true)}
            className={stepButton}
          >
            <CaretUp aria-hidden="true" className="size-4" />
          </button>
          <button
            type="button"
            aria-label={t('viewer.find.next')}
            title={withShortcut(t('viewer.find.next'), 'F3')}
            disabled={!steppable}
            onClick={() => stepFind(false)}
            className={stepButton}
          >
            <CaretDown aria-hidden="true" className="size-4" />
          </button>
          {onReplace === undefined ? null : (
            <button
              type="button"
              onClick={() => onReplace(query)}
              className="h-7 shrink-0 rounded-pdf-control px-2 text-sm whitespace-nowrap hover:bg-kumo-tint pointer-coarse:h-11"
            >
              {t('findReplace.fromFindBar')}
            </button>
          )}
          <button
            type="button"
            aria-label={t('viewer.find.close')}
            title={withShortcut(t('viewer.find.close'), 'Esc')}
            onClick={() => closeFind()}
            className={ICON_BUTTON}
          >
            <X aria-hidden="true" className="size-4" />
          </button>
        </>
      ) : (
        <kbd className="shrink-0 px-1.5 font-sans text-xs text-kumo-subtle pointer-coarse:hidden">
          {FIND_KEYS}
        </kbd>
      )}
    </search>
  );
}
