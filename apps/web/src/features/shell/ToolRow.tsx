/**
 * The tools of the task on screen: Select and Pan, the task's tools, and "More" with the rest. The
 * row neither wraps nor scrolls: what does not fit is in "More". The compact layouts show a few tools
 * and hold every tool of the task in one sheet, so nobody has to remember which ones were in the row.
 */

import { CaretDown, DotsThree, DownloadSimple, type Icon } from '@phosphor-icons/react';
import type { MessageKey, Translator } from 'pdf-shared';
import type { Command } from 'pdf-ui';
import { Menu, MenuTool } from 'pdf-ui/menu';
import { Tooltip } from 'pdf-ui/ui';
import { type KeyboardEvent, type RefObject, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { type PlacedId, TASKS, type Task, type ToolKind } from '../../task-table';
import { TOOL_ICONS } from '../../tool-icons';
import { withShortcut } from '../../useShortcuts';
import { useCore } from '../core/core-store';
import { COMPACT_QUERY, NARROW_QUERY, PHONE_QUERY, useMediaQuery } from '../core/use-media-query';
import { useReading } from '../reading/reading-store';
import { TOOL_ROW_ID } from './canvas-focus';
import { putToolAway, useShell } from './shell-store';
import { type RowSpace, shownTools } from './tool-row-fit';

const SELECT = 'tools.select';
const HAND = 'tools.hand';

/** The space between two buttons of the row, in pixels (`gap-0.5` at the default font size). */
const gapOf = (row: HTMLElement) => Number.parseFloat(getComputedStyle(row).columnGap) || 0;

/** One tool, ready to draw. */
interface RowTool {
  readonly id: string;
  readonly kind: ToolKind;
  readonly name: string;
  readonly description: string;
  readonly hintKey?: MessageKey | undefined;
  readonly icon: Icon;
  readonly shortcut: string | undefined;
  readonly unavailable: string | undefined;
  /** Its tool is armed. An action never is: a press always runs it. */
  readonly armed: boolean;
  /** Its tool is armed, or its panel is open: a press puts it away. */
  readonly active: boolean;
  /** Whether the setting an action switches is on. */
  readonly checked?: boolean | undefined;
}

/**
 * The room for the tools, measured on a copy of the row nobody sees: a button that is not shown has
 * no width of its own. `null` until it is measured.
 */
function useRowSpace(
  row: RefObject<HTMLElement | null>,
  copy: RefObject<HTMLElement | null>,
): RowSpace | null {
  const [space, setSpace] = useState<RowSpace | null>(null);
  useLayoutEffect(() => {
    const [shown, measured] = [row.current, copy.current];
    if (shown === null || measured === null) return;
    const measure = () => {
      const style = getComputedStyle(shown);
      const gap = gapOf(shown);
      const inner =
        shown.clientWidth - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight);
      const buttons = new Map<string, number>();
      let width = inner;
      for (const element of measured.children) {
        const box = element.getBoundingClientRect().width;
        const id = (element as HTMLElement).dataset.tool;
        if (id === undefined) width -= box + gap;
        else buttons.set(id, box);
      }
      setSpace(inner > 0 ? { width, gap, buttons } : null);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(shown);
    // The copy changes with the task, the language and the font.
    observer.observe(measured);
    measure();
    return () => observer.disconnect();
  }, [row, copy]);
  return space;
}

const TOOL_CLASS =
  'inline-flex h-pdf-tool shrink-0 cursor-pointer items-center gap-1.75 rounded-pdf-control px-2.5 text-sm whitespace-nowrap max-phone:h-14 max-phone:w-full max-phone:flex-col max-phone:gap-0.5 max-phone:px-1 max-phone:pt-1 max-phone:text-center max-phone:text-xs max-phone:leading-tight max-phone:whitespace-normal';
const ACTIVE_CLASS = 'bg-pdf-accent-tint font-semibold text-pdf-accent ring-1 ring-pdf-accent ring-inset';
const IDLE_CLASS = 'font-medium text-kumo-default hover:bg-kumo-tint aria-expanded:bg-kumo-tint';
/** The tools share the width of the phone equally. */
const CELL_CLASS = 'inline-flex max-phone:min-w-0 max-phone:flex-1 max-phone:basis-0';

function ToolGlyph({ icon: Glyph }: { readonly icon: Icon }) {
  return <Glyph aria-hidden="true" className="size-4.5 shrink-0 max-phone:size-5" />;
}

export interface ToolRowProps {
  readonly t: Translator;
  readonly commands: readonly Command[];
  /** Starts a tool (`useShellCommands`). */
  readonly runTool: (commandId: string) => void;
}

export function ToolRow({ t, commands, runTool }: ToolRowProps) {
  const taskId = useShell((state) => state.task);
  const openPanel = useShell((state) => state.rightPanel.command);
  const canvasTool = useCore((state) => state.canvasTool);
  const reading = useReading((state) => state.reading);
  const compact = useMediaQuery(COMPACT_QUERY);
  const narrow = useMediaQuery(NARROW_QUERY);
  const phone = useMediaQuery(PHONE_QUERY);
  const rowRef = useRef<HTMLDivElement>(null);
  const copyRef = useRef<HTMLDivElement>(null);
  const space = useRowSpace(rowRef, copyRef);
  const [focused, setFocused] = useState<string | null>(null);

  const task = TASKS.find(({ id }) => id === taskId) as Task;
  const onPages = taskId === 'pages';

  const { select, hand, tools } = useMemo(() => {
    const byId = new Map(commands.map((command) => [command.id, command]));
    const toolOf = (
      id: string,
      kind: ToolKind,
      descriptionKey?: MessageKey,
      hintKey?: MessageKey,
    ): RowTool => {
      const command = byId.get(id) as Command;
      const armed = kind !== 'action' && command.checked === true;
      return {
        id,
        kind,
        name: t(command.labelKey),
        description: descriptionKey === undefined ? t(command.labelKey) : t(descriptionKey),
        hintKey,
        icon: TOOL_ICONS[id as PlacedId],
        shortcut: command.shortcut,
        unavailable:
          command.disabled === true ? t(command.disabledReason ?? 'cmd.reason.notReady') : undefined,
        armed,
        // Beside an armed tool the panel holds its settings, under the name of one of its commands.
        active: armed || (openPanel === id && (kind === 'panel' || canvasTool === 'select')),
        checked: kind === 'action' ? command.checked : undefined,
      };
    };
    return {
      select: toolOf(SELECT, 'page'),
      hand: toolOf(HAND, 'page'),
      tools: task.tools.map((tool) => toolOf(tool.id, tool.kind, tool.descriptionKey, tool.hintKey)),
    };
  }, [canvasTool, commands, openPanel, t, task]);

  // Below 900 px Pan is one of the tools in the sheet.
  const all = compact && !onPages ? [...tools, hand] : tools;
  const levels = new Map(task.tools.map(({ id, level }) => [id, level]));
  const active = all.find((tool) => tool.active) ?? null;
  const shownIds = shownTools(
    all.filter(({ id }) => levels.get(id) === 'row').map(({ id }) => id),
    active?.id ?? null,
    compact ? (narrow && !onPages ? 3 : 4) : Number.POSITIVE_INFINITY,
    phone ? null : space,
  );
  const shown = shownIds.map((id) => all.find((tool) => tool.id === id) as RowTool);
  const inMenu = compact ? all : all.filter(({ id }) => levels.get(id) === 'more' || !shownIds.includes(id));
  const selecting = { ...select, active: canvasTool === 'select' && active === null };
  const fixed = onPages ? [] : compact ? [selecting] : [selecting, hand];

  const press = (tool: RowTool) => {
    if (tool === selecting || tool.active) putToolAway();
    else runTool(tool.id);
  };

  // One tab stop: the button that had the focus last, else the first that can be used.
  const usable = [...fixed, ...shown].filter((tool) => tool.unavailable === undefined).map(({ id }) => id);
  const stop =
    focused !== null && (usable.includes(focused) || focused === 'more') ? focused : (usable[0] ?? 'more');

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const row = event.currentTarget;
    // The keys of an open menu reach here through its portal.
    if (!(event.target instanceof Node) || !row.contains(event.target)) return;
    const buttons = [...row.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
    const at = buttons.indexOf(event.target as HTMLButtonElement);
    const next = {
      ArrowRight: (at + 1) % buttons.length,
      ArrowLeft: (at - 1 + buttons.length) % buttons.length,
      Home: 0,
      End: buttons.length - 1,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    buttons[next]?.focus();
  };

  const button = (tool: RowTool) => (
    <Tooltip
      key={tool.id}
      label={tool.unavailable ?? withShortcut(tool.name, tool.shortcut)}
      side={phone ? 'top' : 'bottom'}
    >
      {/* A disabled button gets no pointer events, so the tooltip with the reason hangs on this. */}
      <span className={CELL_CLASS}>
        <button
          type="button"
          tabIndex={tool.id === stop ? 0 : -1}
          // The one used last keeps the focus while the change it made is written, for the next press.
          disabled={tool.unavailable !== undefined && focused !== tool.id}
          aria-disabled={tool.unavailable !== undefined}
          {...(tool.kind === 'action' ? {} : { 'aria-pressed': tool.active })}
          {...(tool.unavailable === undefined ? {} : { 'aria-description': tool.unavailable })}
          {...(tool.shortcut === undefined ? {} : { 'aria-keyshortcuts': tool.shortcut })}
          onFocus={() => setFocused(tool.id)}
          onClick={tool.unavailable === undefined ? () => press(tool) : undefined}
          className={`${TOOL_CLASS} disabled:pointer-events-none aria-disabled:opacity-45 ${tool.active ? ACTIVE_CLASS : IDLE_CLASS}`}
        >
          <ToolGlyph icon={tool.icon} />
          {tool.name}
        </button>
      </span>
    </Tooltip>
  );

  const moreLabel = compact ? t('shell.moreCount', { count: all.length - shown.length }) : t('shell.more');
  // An open panel waits for nothing on the page.
  const awaited = active === null ? task.hintKey : active.armed ? active.hintKey : undefined;
  const hint = [
    // Reading mode covers the pages the hint is about.
    ...(awaited === undefined || canvasTool === 'hand' || reading ? [] : [t(awaited)]),
    ...(canvasTool === 'select' ? [] : [t('shell.escToSelect')]),
  ].join(' · ');

  return (
    <div className="relative shrink-0">
      <div
        ref={rowRef}
        id={TOOL_ROW_ID}
        role="toolbar"
        aria-label={t(task.labelKey)}
        onKeyDown={onKeyDown}
        className="flex h-pdf-tools items-center gap-0.5 border-b border-kumo-line bg-kumo-base px-2 select-none max-phone:h-14.5 max-phone:border-t max-phone:border-b-0 max-phone:px-1"
      >
        {fixed.map(button)}
        {onPages ? null : (
          <span aria-hidden="true" className="mx-1 h-4.5 w-px shrink-0 bg-kumo-line max-phone:hidden" />
        )}
        {shown.map(button)}
        <span className={CELL_CLASS}>
          <Menu
            t={t}
            align="end"
            label={t('shell.taskTools', { task: t(task.labelKey), count: inMenu.length })}
            trigger={
              <button
                type="button"
                tabIndex={stop === 'more' ? 0 : -1}
                onFocus={() => setFocused('more')}
                className={`${TOOL_CLASS} ${IDLE_CLASS}`}
              >
                <DotsThree aria-hidden="true" className="size-5 phone:hidden" />
                {moreLabel}
                <CaretDown aria-hidden="true" className="size-3 text-kumo-subtle max-phone:hidden" />
              </button>
            }
          >
            <div className="grid grid-cols-2 gap-x-1 gap-y-0.5 phone:w-[41rem] phone:max-compact:w-[calc(100vw-1.75rem)] max-phone:grid-cols-4">
              {inMenu.map((tool) => (
                <MenuTool
                  key={tool.id}
                  label={tool.name}
                  icon={tool.icon}
                  description={tool.description}
                  shortcut={tool.shortcut}
                  active={tool.active}
                  checked={tool.checked}
                  unavailable={tool.unavailable}
                  onSelect={() => press(tool)}
                />
              ))}
            </div>
            {task.noteKey === undefined ? null : (
              <p className="mt-1.5 flex items-center gap-2 border-t border-kumo-line px-2.5 pt-3 pb-1.5 text-xs text-kumo-subtle">
                <DownloadSimple aria-hidden="true" className="size-4 shrink-0" />
                {t(task.noteKey)}
              </p>
            )}
          </Menu>
        </span>
        <p className="min-w-0 flex-1 truncate ps-4 pe-2 text-end text-xs text-kumo-subtle max-xl:hidden">
          {hint}
        </p>
      </div>
      {phone ? null : (
        <div aria-hidden="true" className="invisible absolute inset-x-0 top-0 h-0 overflow-hidden">
          <div ref={copyRef} className="flex w-max gap-0.5">
            {fixed.map((tool) => (
              <span key={tool.id} className={`${TOOL_CLASS} font-semibold`}>
                <ToolGlyph icon={tool.icon} />
                {tool.name}
              </span>
            ))}
            {onPages ? null : <span className="mx-1 w-px" />}
            {all.map((tool) => (
              <span key={tool.id} data-tool={tool.id} className={`${TOOL_CLASS} font-semibold`}>
                <ToolGlyph icon={tool.icon} />
                {tool.name}
              </span>
            ))}
            <span className={`${TOOL_CLASS} font-semibold`}>
              {moreLabel}
              <CaretDown className="size-3" />
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
