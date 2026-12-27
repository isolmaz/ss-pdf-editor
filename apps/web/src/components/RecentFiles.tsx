/**
 * The files opened lately. Nothing here holds document bytes: the list is metadata in
 * `localStorage` (`recent.ts`); whether an entry is open in a tab is told by the shell, which owns
 * the tabs.
 */

import { FilePdf, Info, Star, X } from '@phosphor-icons/react';
import { formatBytes, type Translator } from 'pdf-shared';
import { Button } from 'pdf-ui/ui';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { readInventory } from '../features/persistence/draft-vault';
import {
  clearRecentDocuments,
  loadRecentDocuments,
  type RecentDocumentItem,
  removeRecentDocument,
  toggleStarRecentDocument,
} from '../recent';
import { deleteRecentHandle, pruneRecentHandles } from '../recent-handles';

/** How many files are listed until all are asked for. */
const SHORT_LIST = 5;

/**
 * After the list is cleared, forget the file handles nothing else needs. A tab open now and a
 * draft the vault still holds both reopen their file through the handle — a restored tab
 * without it could only be downloaded — so those stay. An inventory that could not be read completely
 * prunes nothing: the same refusal the vault's own cleanup makes, because not knowing what is
 * referenced is not the same as nothing being referenced.
 */
async function forgetUnneededHandles(openIds: ReadonlySet<string>): Promise<void> {
  const inventory = await readInventory();
  if (inventory.enumerationFailed === true || inventory.unreadable.length > 0) return;
  await pruneRecentHandles(new Set([...openIds, ...inventory.drafts.map((draft) => draft.id)]));
}

export interface RecentFilesProps {
  readonly t: Translator;
  readonly onSelect: (item: RecentDocumentItem) => void;
  /** Recent entries open in a tab right now, by id. */
  readonly openIds: ReadonlySet<string>;
  readonly busy: boolean;
}

const SORT_KEYS = ['date', 'name', 'size'] as const;
type SortKey = (typeof SORT_KEYS)[number];

/** "Today 14:20", "Yesterday" or a date, in the interface language. */
function formatOpened(timestamp: number, locale: string, now = new Date()): string {
  const opened = new Date(timestamp);
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const day = (offset: number) => {
    const word = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(offset, 'day');
    return word.charAt(0).toLocaleUpperCase(locale) + word.slice(1);
  };
  if (timestamp >= midnight) {
    return `${day(0)} ${opened.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })}`;
  }
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).getTime();
  if (timestamp >= yesterday) return day(-1);
  return opened.toLocaleDateString(locale, {
    day: 'numeric',
    month: 'long',
    ...(opened.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  });
}

function fold(text: string): string {
  return text.toLocaleLowerCase('tr').normalize('NFD').replace(/\p{M}/gu, '').replace(/ı/g, 'i');
}

const ICON_BUTTON =
  'flex size-7 shrink-0 items-center justify-center rounded-pdf-control text-kumo-subtle hover:bg-kumo-tint pointer-coarse:size-11 max-phone:size-11';
const FIELD =
  'h-pdf-control rounded-pdf-control border border-pdf-control-line bg-kumo-base px-2 text-sm text-kumo-default placeholder:text-kumo-subtle';

export function RecentFiles({ t, onSelect, openIds, busy }: RecentFilesProps) {
  const [items, setItems] = useState<RecentDocumentItem[]>(() => loadRecentDocuments());
  // Another window, or Settings over this screen, can change the stored list.
  useEffect(() => {
    const reload = () => setItems(loadRecentDocuments());
    window.addEventListener('storage', reload);
    return () => window.removeEventListener('storage', reload);
  }, []);
  const [starredOnly, setStarredOnly] = useState(false);
  const [all, setAll] = useState(false);
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<SortKey>('date');
  const [confirmClear, setConfirmClear] = useState(false);
  const [showStored, setShowStored] = useState(false);
  const titleId = useId();
  const storedId = useId();
  const factsId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const locale = t.locale;

  const pool = useMemo(
    () => (starredOnly ? items.filter((item) => item.starred === true) : items),
    [items, starredOnly],
  );
  const long = pool.length > SHORT_LIST;
  const expanded = all && long;
  const shown = useMemo(() => {
    const needle = expanded ? fold(query.trim()) : '';
    const by = expanded ? sort : 'date';
    const sorted = pool
      .filter((item) => fold(item.name).includes(needle))
      .sort((a, b) =>
        by === 'name'
          ? a.name.localeCompare(b.name, locale)
          : by === 'size'
            ? b.sizeBytes - a.sizeBytes
            : b.openedAt - a.openedAt,
      );
    return expanded ? sorted : sorted.slice(0, SHORT_LIST);
  }, [expanded, locale, pool, query, sort]);

  const remove = (item: RecentDocumentItem) => {
    const at = shown.indexOf(item);
    setItems(removeRecentDocument(item.id));
    void deleteRecentHandle(item.id);
    // The row and its button are gone: the next one takes the focus, or the list's own name.
    requestAnimationFrame(() => {
      const next = listRef.current?.querySelectorAll<HTMLElement>('[data-remove]');
      (next?.[Math.min(at, next.length - 1)] ?? heading.current)?.focus();
    });
  };

  return (
    <section aria-labelledby={titleId} className="min-w-0">
      <div className="flex min-h-[calc(var(--spacing-pdf-control)+0.625rem)] items-center gap-1 border-b border-kumo-line pb-1.5">
        <h2 ref={heading} id={titleId} tabIndex={-1} className="text-lg font-semibold outline-none">
          {t('start.recent')}
        </h2>
        <button
          type="button"
          aria-expanded={showStored}
          aria-controls={storedId}
          aria-label={t('home.recent.about')}
          title={t('home.recent.about')}
          onClick={() => setShowStored((open) => !open)}
          className={ICON_BUTTON}
        >
          <Info aria-hidden="true" className="size-4" />
        </button>
        {items.length === 0 ? null : (
          <div className="focus-inset ms-auto flex overflow-hidden rounded-pdf-control border border-pdf-control-line text-sm">
            <Filter pressed={!starredOnly} onPress={() => setStarredOnly(false)}>
              {t('start.recentAll')}
            </Filter>
            <Filter pressed={starredOnly} onPress={() => setStarredOnly(true)}>
              {t('home.starredTab')}
            </Filter>
          </div>
        )}
      </div>
      {showStored ? (
        <p id={storedId} className="pt-3 text-sm text-kumo-subtle">
          {t('home.recent.stores')}
        </p>
      ) : null}

      {expanded ? (
        <div className="flex flex-wrap items-center gap-2 py-3">
          <input
            type="search"
            aria-label={t('home.recent.search')}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t('home.recent.search')}
            className={`${FIELD} min-w-40 flex-1`}
          />
          <label className="flex items-center gap-2 text-sm text-kumo-subtle">
            {t('home.recent.sort')}
            <select
              value={sort}
              onChange={(event) => setSort(event.target.value as SortKey)}
              className={FIELD}
            >
              {SORT_KEYS.map((key) => (
                <option key={key} value={key}>
                  {t(`home.recent.sort.${key}`)}
                </option>
              ))}
            </select>
          </label>
        </div>
      ) : null}

      {shown.length === 0 ? (
        <p className="pt-4 text-base text-kumo-subtle">
          {t(pool.length > 0 ? 'home.noMatch' : items.length > 0 ? 'home.noStarred' : 'start.recentEmpty')}
        </p>
      ) : (
        <ul ref={listRef} className="divide-y divide-kumo-line text-sm">
          {shown.map((item) => (
            <li
              key={item.id}
              className="flex min-h-12 items-center gap-1 hover:bg-kumo-tint max-phone:min-h-13.5"
            >
              <button
                type="button"
                disabled={busy}
                aria-label={t('home.openRecent', { name: item.name })}
                aria-describedby={`${factsId}-${item.id}`}
                onClick={() => onSelect(item)}
                className="flex min-w-0 flex-1 items-center gap-3 self-stretch rounded-pdf-control text-start"
              >
                <FilePdf aria-hidden="true" className="size-4.5 shrink-0 text-kumo-subtle" />
                <span className="flex min-w-0 flex-1 items-center gap-x-3 max-phone:flex-col max-phone:items-start">
                  <span className="flex max-w-full min-w-0 flex-1 items-center gap-2 text-base max-phone:flex-none">
                    <span className="truncate" title={item.name}>
                      {item.name}
                    </span>
                    {openIds.has(item.id) ? (
                      <span className="shrink-0 rounded-sm border border-kumo-line px-1.5 text-xs">
                        {t('home.badge.open')}
                      </span>
                    ) : null}
                  </span>
                  <span
                    id={`${factsId}-${item.id}`}
                    className="flex shrink-0 gap-x-3 text-kumo-subtle tabular-nums"
                  >
                    <span className="w-32 max-phone:w-auto">
                      {item.pageCount === undefined
                        ? ''
                        : `${t('op.result.pages', { count: item.pageCount })} · `}
                      {formatBytes(item.sizeBytes, locale)}
                    </span>
                    <time dateTime={new Date(item.openedAt).toISOString()} className="w-24 max-phone:sr-only">
                      {formatOpened(item.openedAt, locale)}
                    </time>
                  </span>
                </span>
              </button>
              <button
                type="button"
                aria-pressed={item.starred === true}
                aria-label={`${t('home.star')}: ${item.name}`}
                title={t(item.starred === true ? 'home.unstar' : 'home.star')}
                onClick={() => setItems(toggleStarRecentDocument(item.id))}
                className={`${ICON_BUTTON} ${item.starred === true ? 'text-pdf-accent' : ''}`}
              >
                <Star
                  aria-hidden="true"
                  className="size-4"
                  weight={item.starred === true ? 'fill' : 'regular'}
                />
              </button>
              <button
                type="button"
                data-remove
                aria-label={`${t('home.removeFromList')}: ${item.name}`}
                title={t('home.removeFromList')}
                onClick={() => remove(item)}
                className={ICON_BUTTON}
              >
                <X aria-hidden="true" className="size-4" />
              </button>
            </li>
          ))}
        </ul>
      )}

      {items.length === 0 ? null : (
        <div className="flex min-h-pdf-control flex-wrap items-center gap-2 border-t border-kumo-line pt-2">
          {long ? (
            <Button
              variant="ghost"
              size="base"
              aria-expanded={expanded}
              onClick={() => setAll((open) => !open)}
            >
              {expanded ? t('start.recentLess') : t('start.recentMore', { count: pool.length })}
            </Button>
          ) : null}
          {confirmClear ? (
            <span role="alert" className="ms-auto flex flex-wrap items-center gap-2 text-sm">
              {t('home.clearConfirm')}
              <Button
                variant="outline"
                size="base"
                onClick={() => {
                  setItems(clearRecentDocuments());
                  void forgetUnneededHandles(openIds);
                  setConfirmClear(false);
                  heading.current?.focus();
                }}
              >
                {t('home.clearYes')}
              </Button>
              <Button variant="ghost" size="base" onClick={() => setConfirmClear(false)}>
                {t('home.clearNo')}
              </Button>
            </span>
          ) : (
            <Button variant="ghost" size="base" className="ms-auto" onClick={() => setConfirmClear(true)}>
              {t('home.clearList')}
            </Button>
          )}
        </div>
      )}
    </section>
  );
}

function Filter({
  pressed,
  onPress,
  children,
}: {
  readonly pressed: boolean;
  readonly onPress: () => void;
  readonly children: string;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onPress}
      className="min-h-pdf-control px-2.5 text-kumo-subtle not-first:border-s not-first:border-kumo-line hover:bg-kumo-tint aria-pressed:bg-pdf-accent-tint aria-pressed:font-semibold aria-pressed:text-pdf-accent"
    >
      {children}
    </button>
  );
}
