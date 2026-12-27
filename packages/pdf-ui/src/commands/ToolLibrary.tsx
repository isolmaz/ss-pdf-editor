/**
 * The tool library (`Ctrl+K`, "All tools"): every tool in its group while the field is empty, one
 * list with the best match first once something is typed.
 *
 * The focus stays in the field; the highlighted row is announced through `aria-activedescendant`.
 * A tool that cannot be used now keeps its row and its place in the keyboard order and says why.
 * A word that names no tool is never searched in the document by itself: a button carries it over.
 */

import { Dialog } from '@cloudflare/kumo/primitives/dialog';
import { type Icon, ListMagnifyingGlass, MagnifyingGlass, Prohibit, X } from '@phosphor-icons/react';
import type { Translator } from 'pdf-shared';
import { type KeyboardEvent, useId, useMemo, useRef, useState } from 'react';

/** One tool, with its words already in the interface language. */
export interface LibraryTool {
  readonly id: string;
  readonly icon: Icon;
  readonly name: string;
  readonly description?: string | undefined;
  /** Where the tool is outside the library, for example "Pages › More". */
  readonly place: string;
  readonly shortcut?: string | undefined;
  /** Other words the tool is found by. */
  readonly keywords: readonly string[];
  /** Why the tool cannot be used now; absent when it can. */
  readonly unavailable?: string | undefined;
}

export interface LibraryGroup {
  readonly id: string;
  readonly label: string;
  readonly tools: readonly LibraryTool[];
}

export interface ToolLibraryProps {
  readonly t: Translator;
  readonly groups: readonly LibraryGroup[];
  /** Tools without a row of their own: only a search lists them. */
  readonly typed: readonly LibraryTool[];
  /** The key that opens the library, shown in its field. */
  readonly shortcut?: string | undefined;
  readonly onClose: () => void;
  /** A tool that can be used was chosen. The caller closes the library. */
  readonly onChoose: (id: string) => void;
  /** Search the document for a word that names no tool; absent when there is no document. */
  readonly onFindInDocument?: ((word: string) => void) | undefined;
}

/** Lower case the Turkish way, without diacritics and with `ı` as `i`, so `KUCULT` finds "küçült". */
function fold(text: string): string {
  return text.toLocaleLowerCase('tr').normalize('NFD').replace(/\p{M}/gu, '').replace(/ı/g, 'i');
}

const wordStarts = (text: string, needle: string) =>
  text.startsWith(needle) || text.split(/[^\p{L}\p{N}]+/u).some((word) => word.startsWith(needle));

/** How well a tool answers `needle`, 0 for not at all: its name first, then its keywords. */
function rank(tool: LibraryTool, needle: string): number {
  const name = fold(tool.name);
  if (name.startsWith(needle)) return 4;
  if (wordStarts(name, needle)) return 3;
  if (name.includes(needle)) return 2;
  return tool.keywords.some((keyword) => wordStarts(fold(keyword), needle)) ? 1 : 0;
}

function bestFirst(tools: readonly LibraryTool[], needle: string): readonly LibraryTool[] {
  return tools
    .map((tool) => ({ tool, score: rank(tool, needle) }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)
    .map(({ tool }) => tool);
}

/** The row at the same height in the nearest column on the side `key` points to. */
function acrossColumns(
  rows: readonly HTMLElement[],
  from: HTMLElement,
  key: string,
): HTMLElement | undefined {
  const start = from.getBoundingClientRect();
  const right = key === 'ArrowRight';
  const beside = rows
    .map((row) => ({ row, box: row.getBoundingClientRect() }))
    .filter(({ box }) => (right ? box.left >= start.right : box.right <= start.left));
  const edges = beside.map(({ box }) => box.left);
  const edge = right ? Math.min(...edges) : Math.max(...edges);
  return beside
    .filter(({ box }) => Math.abs(box.left - edge) < 2)
    .sort((a, b) => Math.abs(a.box.top - start.top) - Math.abs(b.box.top - start.top))[0]?.row;
}

interface RowProps {
  readonly t: Translator;
  readonly id: string;
  readonly tool: LibraryTool;
  readonly active: boolean;
  /** In the search list, where a row also shows its description and place. */
  readonly ranked: boolean;
  readonly onPoint: () => void;
  readonly onChoose: () => void;
}

function ToolRow({ t, id, tool, active, ranked, onPoint, onChoose }: RowProps) {
  const ToolIcon = tool.icon;
  const unavailable = tool.unavailable !== undefined;
  const detail = unavailable
    ? t('library.unavailable', { reason: tool.unavailable ?? '' })
    : tool.description;
  return (
    <button
      type="button"
      role="option"
      id={id}
      data-tool={tool.id}
      tabIndex={-1}
      aria-label={tool.name}
      aria-selected={active}
      aria-disabled={unavailable || undefined}
      aria-describedby={detail === undefined ? undefined : `${id}-detail`}
      // The focus belongs to the field.
      onPointerDown={(event) => event.preventDefault()}
      onPointerMove={active ? undefined : onPoint}
      onClick={onChoose}
      className={`flex min-h-pdf-row w-full scroll-mt-8 break-inside-avoid items-center gap-2.5 rounded-pdf-control ps-3 pe-2 text-start text-sm max-phone:min-h-13 max-phone:px-2 max-phone:py-1 ${
        active ? 'bg-pdf-accent-tint ring-1 ring-pdf-accent ring-inset' : ''
      } ${unavailable ? 'cursor-default' : 'cursor-pointer'}`}
    >
      <ToolIcon
        aria-hidden="true"
        className={`size-4.5 shrink-0 ${active && !unavailable ? 'text-pdf-accent' : 'text-kumo-subtle'}`}
      />
      <span className="min-w-0 flex-1 leading-tight">
        <span
          className={`max-phone:block ${
            unavailable
              ? 'text-kumo-subtle'
              : `font-medium ${active ? 'text-pdf-accent' : 'text-kumo-default'}`
          }`}
        >
          {tool.name}
        </span>
        {detail === undefined ? null : (
          <span
            id={`${id}-detail`}
            className={`text-xs text-kumo-subtle max-phone:block ${ranked ? 'phone:ms-2' : 'phone:hidden'}`}
          >
            {detail}
          </span>
        )}
      </span>
      {ranked ? (
        <span className="shrink-0 text-xs text-kumo-subtle max-phone:hidden">{tool.place}</span>
      ) : null}
      {unavailable && !ranked ? (
        <Prohibit aria-hidden="true" className="size-3.5 shrink-0 text-kumo-subtle" />
      ) : null}
      {tool.shortcut === undefined && !ranked ? null : (
        <kbd
          className={`shrink-0 text-end font-sans text-xs text-kumo-subtle pointer-coarse:hidden max-phone:hidden ${ranked ? 'min-w-22' : ''}`}
        >
          {tool.shortcut}
        </kbd>
      )}
    </button>
  );
}

export function ToolLibrary({
  t,
  groups,
  typed,
  shortcut,
  onClose,
  onChoose,
  onFindInDocument,
}: ToolLibraryProps) {
  const [query, setQuery] = useState('');
  const [activeId, setActiveId] = useState<string | null>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const fieldRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const base = useId();
  const optionId = (id: string) => `${base}-${id}`;

  const word = query.trim();
  const needle = fold(word);
  const listed = useMemo(() => groups.flatMap((group) => group.tools), [groups]);
  const shown = useMemo(
    () => (needle === '' ? listed : bestFirst([...listed, ...typed], needle)),
    [listed, typed, needle],
  );
  const active = shown.find((tool) => tool.id === activeId) ?? (needle === '' ? undefined : shown[0]);

  const choose = (tool: LibraryTool) => {
    if (tool.unavailable === undefined) onChoose(tool.id);
    else setActiveId(tool.id);
  };

  const move = (key: string) => {
    const rows = [...(listRef.current as HTMLElement).querySelectorAll<HTMLElement>('[role="option"]')];
    const at = rows.findIndex((row) => row.dataset.tool === active?.id);
    const from = rows[Math.max(at, 0)];
    if (from === undefined) return;
    const next =
      key === 'ArrowDown'
        ? rows[Math.min(at + 1, rows.length - 1)]
        : key === 'ArrowUp'
          ? rows[Math.max(at - 1, 0)]
          : acrossColumns(rows, from, key);
    if (next?.dataset.tool === undefined) return;
    setActiveId(next.dataset.tool);
    next.scrollIntoView({ block: 'nearest' });
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Enter') {
      // The same key press would activate the button that gets the focus back.
      event.preventDefault();
      if (active !== undefined) choose(active);
      return;
    }
    const sideways = event.key === 'ArrowLeft' || event.key === 'ArrowRight';
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || (sideways && query === '')) {
      event.preventDefault();
      move(event.key);
    }
  };

  const row = (tool: LibraryTool, ranked: boolean) => (
    <ToolRow
      key={tool.id}
      t={t}
      id={optionId(tool.id)}
      tool={tool}
      active={tool === active}
      ranked={ranked}
      onPoint={() => setActiveId(tool.id)}
      onChoose={() => choose(tool)}
    />
  );

  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-pdf-scrim" />
        <Dialog.Popup
          ref={popupRef}
          // With a finger the field would bring up the keyboard over the list.
          initialFocus={() =>
            window.matchMedia('(pointer: coarse)').matches ? popupRef.current : fieldRef.current
          }
          // Whoever closes it decides where the focus goes, before the next surface opens.
          finalFocus={false}
          className="fixed inset-x-4 top-20 z-50 mx-auto flex max-h-[calc(100dvh-6rem)] max-w-pdf-library flex-col rounded-pdf-panel border border-kumo-line bg-kumo-elevated text-kumo-default shadow-pdf-overlay outline-none max-phone:inset-x-0 max-phone:top-6 max-phone:bottom-0 max-phone:max-h-none max-phone:rounded-b-none max-phone:border-x-0 max-phone:border-b-0 max-phone:transition-transform max-phone:duration-180 max-phone:ease-out max-phone:data-starting-style:translate-y-full"
        >
          <div className="flex items-center gap-4 ps-6 pe-3 pt-3 pb-2 max-phone:flex-wrap max-phone:gap-x-2 max-phone:gap-y-0 max-phone:ps-4 max-phone:pe-2 max-phone:pt-0">
            <Dialog.Title className="text-lg font-semibold whitespace-nowrap max-phone:flex-1">
              {t('library.title')}
            </Dialog.Title>
            <div className="focus-frame flex h-9 min-w-0 flex-1 items-center gap-2 rounded-pdf-control border border-pdf-control-line px-2.5 pointer-coarse:h-11 max-phone:order-last max-phone:h-11 max-phone:me-2 max-phone:basis-full">
              <MagnifyingGlass aria-hidden="true" className="size-4.5 shrink-0 text-kumo-subtle" />
              <input
                ref={fieldRef}
                type="text"
                role="combobox"
                aria-label={t('library.title')}
                aria-expanded="true"
                aria-autocomplete="list"
                aria-controls={`${base}-list`}
                aria-activedescendant={active === undefined ? undefined : optionId(active.id)}
                autoComplete="off"
                spellCheck={false}
                placeholder={t('library.placeholder')}
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setActiveId(null);
                  if (listRef.current !== null) listRef.current.scrollTop = 0;
                }}
                onKeyDown={onKeyDown}
                className="h-full min-w-0 flex-1 bg-transparent text-base placeholder:text-kumo-subtle"
              />
              {shortcut === undefined ? null : (
                <kbd className="shrink-0 font-sans text-xs text-kumo-subtle pointer-coarse:hidden max-phone:hidden">
                  {shortcut}
                </kbd>
              )}
            </div>
            <Dialog.Close
              aria-label={t('op.close')}
              className="flex size-pdf-control shrink-0 items-center justify-center rounded-pdf-control hover:bg-kumo-tint max-phone:size-11"
            >
              <X aria-hidden="true" className="size-4.5" />
            </Dialog.Close>
          </div>
          <p role="status" className="sr-only">
            {needle === '' ? '' : t('library.count', { count: shown.length })}
          </p>
          <div
            ref={listRef}
            className="min-h-0 flex-1 overflow-y-auto px-3 pb-3 max-phone:px-2 max-phone:pb-4"
          >
            <div
              id={`${base}-list`}
              role="listbox"
              aria-label={t('library.title')}
              className={needle === '' ? 'gap-x-1 phone:columns-2 phone:max-xl:gap-x-4 xl:columns-5' : ''}
            >
              {needle === ''
                ? groups.map((group) => (
                    // biome-ignore lint/a11y/useSemanticElements: a listbox owns groups of options, not a fieldset
                    <div
                      key={group.id}
                      role="group"
                      aria-labelledby={`${base}-group-${group.id}`}
                      className="break-inside-avoid max-xl:pb-2"
                    >
                      <div
                        id={`${base}-group-${group.id}`}
                        className="px-3 pt-2 pb-1 text-xs font-semibold text-kumo-subtle max-phone:sticky max-phone:top-0 max-phone:z-10 max-phone:bg-kumo-elevated max-phone:p-2"
                      >
                        {group.label}
                      </div>
                      {group.tools.map((tool) => row(tool, false))}
                    </div>
                  ))
                : shown.map((tool) => row(tool, true))}
            </div>
            {shown.length > 0 ? null : (
              <div className="flex flex-col items-start gap-3 px-3 py-6 text-sm">
                <p>{t('library.none', { word })}</p>
                {onFindInDocument === undefined ? null : (
                  <button
                    type="button"
                    onClick={() => onFindInDocument(word)}
                    className="-ms-2.5 flex min-h-pdf-control items-center gap-1.5 rounded-pdf-control px-2.5 font-semibold text-pdf-accent hover:bg-kumo-tint"
                  >
                    <ListMagnifyingGlass aria-hidden="true" className="size-4.5" />
                    {t('library.findInstead')}
                  </button>
                )}
              </div>
            )}
          </div>
          {/* The rows carry the same words as their description, so this line is for the eye only. */}
          <p
            aria-hidden="true"
            className="flex min-h-9.5 items-center gap-3 border-t border-kumo-line px-6 text-sm text-kumo-subtle max-phone:hidden"
          >
            {active === undefined ? (
              <>
                <span className="pointer-coarse:hidden">{t('library.keys')}</span>
                <span className="hidden pointer-coarse:inline">{t('library.touch')}</span>
              </>
            ) : (
              <>
                <span className="font-semibold whitespace-nowrap text-kumo-default">{active.name}</span>
                <span>
                  {active.unavailable === undefined
                    ? active.description
                    : t('library.unavailable', { reason: active.unavailable })}
                </span>
              </>
            )}
          </p>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
