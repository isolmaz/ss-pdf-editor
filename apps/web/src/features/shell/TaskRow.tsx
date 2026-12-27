/** The six tasks as tabs, and the entry to every tool. The tab on chooses what the tool row holds. */

import {
  EyeSlash,
  Files,
  Highlighter,
  type Icon,
  PencilSimple,
  Signature,
  SquaresFour,
  Wrench,
} from '@phosphor-icons/react';
import type { Translator } from 'pdf-shared';
import { Tooltip } from 'pdf-ui/ui';
import { type KeyboardEvent, useRef } from 'react';
import { TASKS, type TaskId } from '../../task-table';
import { shortcutHint, withShortcut } from '../../useShortcuts';
import { openLibrary, setTask, useShell } from './shell-store';

/** The tool row, which the tabs control. */
export const TOOL_ROW_ID = 'tool-row';

const TASK_ICONS: Readonly<Record<TaskId, Icon>> = {
  edit: PencilSimple,
  annotate: Highlighter,
  pages: Files,
  fill: Signature,
  protect: EyeSlash,
  document: Wrench,
};

/** Words in a row; on the phone an icon over the word, all of the same width. */
const ENTRY_CLASS =
  'flex h-full shrink-0 cursor-pointer items-center justify-center gap-1.5 text-base font-medium whitespace-nowrap max-compact:min-w-11 pointer-coarse:min-w-11 max-phone:min-w-12 max-phone:flex-1 max-phone:basis-0 max-phone:flex-col max-phone:gap-0.5 max-phone:text-xs';

/** The accent line under the word; over the icon on the phone, where the row is at the bottom. */
const SELECTED_CLASS =
  "relative font-semibold text-kumo-default after:absolute after:inset-x-0 after:-bottom-px after:h-0.5 after:bg-pdf-accent after:content-[''] max-phone:text-pdf-accent max-phone:after:-top-px max-phone:after:bottom-auto";

const IDLE_CLASS = 'text-kumo-subtle hover:text-kumo-default';

export function TaskRow({ t }: { readonly t: Translator }) {
  const task = useShell((state) => state.task);
  const libraryOpen = useShell((state) => state.libraryOpen);
  const tabs = useRef(new Map<TaskId, HTMLButtonElement>());
  const libraryKey = shortcutHint('help.palette');

  const onKeyDown = (event: KeyboardEvent) => {
    const at = TASKS.findIndex(({ id }) => id === task);
    const next = {
      ArrowRight: (at + 1) % TASKS.length,
      ArrowLeft: (at - 1 + TASKS.length) % TASKS.length,
      Home: 0,
      End: TASKS.length - 1,
    }[event.key];
    const target = next === undefined ? undefined : TASKS[next];
    if (target === undefined) return;
    event.preventDefault();
    setTask(target.id);
    tabs.current.get(target.id)?.focus();
  };

  return (
    <div className="focus-inset flex h-pdf-tasks shrink-0 items-center border-b border-kumo-line bg-kumo-base ps-4.5 pe-2 select-none max-phone:h-14 max-phone:border-t max-phone:border-b-0 max-phone:px-0 max-[21rem]:overflow-x-auto">
      <div
        role="tablist"
        aria-label={t('shell.tasks')}
        className="flex h-full gap-5.5 max-phone:contents"
        onKeyDown={onKeyDown}
      >
        {TASKS.map(({ id, labelKey, shortLabelKey }) => {
          const TaskIcon = TASK_ICONS[id];
          const selected = id === task;
          return (
            <button
              key={id}
              ref={(element) => {
                if (element === null) tabs.current.delete(id);
                else tabs.current.set(id, element);
              }}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-controls={TOOL_ROW_ID}
              tabIndex={selected ? 0 : -1}
              onClick={() => setTask(id)}
              className={`${ENTRY_CLASS} ${selected ? SELECTED_CLASS : IDLE_CLASS}`}
            >
              <TaskIcon aria-hidden="true" className="size-5 phone:hidden" />
              <span className="max-md:hidden">{t(labelKey)}</span>
              <span className="md:hidden">{t(shortLabelKey)}</span>
            </button>
          );
        })}
      </div>
      <span aria-hidden="true" className="ms-5.5 me-3.5 h-4.5 w-px shrink-0 bg-kumo-line max-phone:hidden" />
      <Tooltip label={withShortcut(t('library.title'), libraryKey)} side="bottom">
        <button
          type="button"
          aria-haspopup="dialog"
          aria-expanded={libraryOpen}
          aria-keyshortcuts={libraryKey}
          onClick={openLibrary}
          className={`${ENTRY_CLASS} ${libraryOpen ? 'text-pdf-accent' : IDLE_CLASS}`}
        >
          <SquaresFour aria-hidden="true" className="size-4 max-phone:size-5" />
          <span className="max-md:hidden">{t('library.title')}</span>
          <span className="md:hidden">{t('library.title.short')}</span>
        </button>
      </Tooltip>
    </div>
  );
}
