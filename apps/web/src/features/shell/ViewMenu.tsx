/**
 * How the document is shown: the menu at the end of the status bar and, on the phone, the sheet
 * behind the page button, which also holds what the status bar and the left panel offer elsewhere.
 * Both are lists of commands, so each entry has the name, key and state it has in the tool library.
 */

import { CaretDown, Eye, type Icon, Minus, Plus } from '@phosphor-icons/react';
import type { SessionStore } from 'pdf-model';
import { type DeviceTier, formatPercent, type Translator, ZOOM_MAX, ZOOM_MIN } from 'pdf-shared';
import type { Command } from 'pdf-ui';
import { Menu, MenuItem, MenuSeparator } from 'pdf-ui/menu';
import { PanelSurface } from 'pdf-ui/panel-surface';
import { useState } from 'react';
import type { PlacedId } from '../../task-table';
import { TOOL_ICONS } from '../../tool-icons';
import { currentViewer, useSave } from '../save/save-store';
import { PageField } from './PageField';
import { StatusNotices } from './StatusNotices';
import { useShell } from './shell-store';
import { useEditState } from './use-edit-state';

const LAYOUTS = ['view.single', 'view.book'] as const satisfies readonly PlacedId[];
const MODES = [
  'view.reading',
  'view.fullscreen',
  'view.magnifier',
  'view.snapshot',
] as const satisfies readonly PlacedId[];
const PHONE_ONLY = [
  'view.zoom-reset',
  'view.fit-width',
  'view.fit-page',
  'view.outline',
  'view.layers',
  'panel.attachments',
  'panel.signatures',
] as const satisfies readonly PlacedId[];

interface Entry {
  readonly command: Command;
  readonly icon: Icon;
}

function entries(commands: readonly Command[], ids: readonly PlacedId[]): readonly Entry[] {
  return ids.flatMap((id) => {
    const command = commands.find((item) => item.id === id);
    return command === undefined ? [] : [{ command, icon: TOOL_ICONS[id] }];
  });
}

/** Whether the layout command `id` is the one in force. The viewer owns the layout, so it is asked. */
function isLayoutOn(id: string): boolean {
  return (currentViewer()?.getSpreadMode() === 'single') === (id === 'view.single');
}

export interface ViewMenuProps {
  readonly t: Translator;
  readonly commands: readonly Command[];
}

export function ViewMenu({ t, commands }: ViewMenuProps) {
  // Controlled, so that the layout in force is read again each time the menu opens.
  const [open, setOpen] = useState(false);
  const item = ({ command, icon }: Entry, radio: boolean) => (
    <MenuItem
      key={command.id}
      label={t(command.labelKey)}
      icon={icon}
      shortcut={command.shortcut}
      kind={radio ? 'radio' : 'checkbox'}
      checked={radio ? isLayoutOn(command.id) : command.checked}
      disabled={command.disabled}
      disabledReason={command.disabledReason === undefined ? undefined : t(command.disabledReason)}
      onSelect={command.run}
    />
  );
  return (
    <Menu
      t={t}
      label={t('shell.menu.view')}
      side="top"
      align="end"
      open={open}
      onOpenChange={setOpen}
      trigger={
        <button
          type="button"
          className="flex min-h-pdf-control shrink-0 items-center gap-2 rounded-pdf-control px-2 text-sm hover:bg-kumo-tint"
        >
          <Eye aria-hidden="true" className="size-4.5" />
          {t('shell.menu.view')}
          <CaretDown aria-hidden="true" className="size-3 text-kumo-subtle" />
        </button>
      }
    >
      {open ? (
        <>
          {entries(commands, LAYOUTS).map((entry) => item(entry, true))}
          <MenuSeparator />
          {entries(commands, MODES).map((entry) => item(entry, false))}
          <MenuSeparator />
          {entries(commands, ['view.right-dock']).map((entry) => item(entry, false))}
        </>
      ) : null}
    </Menu>
  );
}

export interface PageButtonProps {
  readonly session: SessionStore;
  readonly tier: DeviceTier;
  readonly t: Translator;
  readonly commands: readonly Command[];
}

/** The phone's place of the status bar: the page on screen, on a button that opens the view sheet. */
export function PageButton({ session, tier, t, commands }: PageButtonProps) {
  const { activeTab, pageCount, verdict } = useEditState(session, tier);
  const currentPage = useSave((state) => state.currentPage);
  const zoom = useSave((state) => state.zoom);
  const organising = useShell((state) => state.task === 'pages');
  const [open, setOpen] = useState(false);
  // The page organiser has no page on screen, and the button would lie over its pages.
  if (activeTab === null || organising) return null;
  const rows = (ids: readonly PlacedId[], pressed: (command: Command) => boolean | undefined) =>
    entries(commands, ids).map(({ command, icon: Glyph }) => {
      const on = pressed(command);
      return (
        <button
          key={command.id}
          type="button"
          aria-pressed={on}
          disabled={command.disabled}
          onClick={() => {
            setOpen(false);
            command.run();
          }}
          className="flex min-h-11 w-full items-center gap-3 rounded-pdf-control px-2 text-start text-sm hover:bg-kumo-tint"
        >
          <Glyph aria-hidden="true" className="size-4.5 shrink-0" />
          <span className="flex-1">{t(command.labelKey)}</span>
          {on === true ? <span aria-hidden="true" className="size-1.5 rounded-full bg-pdf-accent" /> : null}
        </button>
      );
    });
  // The sheet stays open for these: a zoom is found in steps.
  const step = (id: PlacedId, Glyph: Icon, atEnd: boolean) =>
    entries(commands, [id]).map(({ command }) => (
      <button
        key={id}
        type="button"
        aria-label={t(command.labelKey)}
        disabled={atEnd || command.disabled}
        onClick={command.run}
        className="flex size-11 items-center justify-center rounded-pdf-control hover:bg-kumo-tint"
      >
        <Glyph aria-hidden="true" className="size-4.5" />
      </button>
    ));
  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        aria-label={t('nav.pageButton', { page: currentPage + 1, count: pageCount })}
        onClick={() => setOpen(true)}
        className="absolute end-3 bottom-4 z-20 flex min-h-11 min-w-14 items-center justify-center rounded-pdf-control border border-pdf-control-line bg-kumo-elevated px-3 text-sm tabular-nums shadow-pdf-page phone:hidden"
      >
        {currentPage + 1} / {pageCount}
      </button>
      {open ? (
        <PanelSurface t={t} title={t('shell.menu.view')} sheet takesFocus onClose={() => setOpen(false)}>
          <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
            <div className="flex flex-wrap gap-x-4 gap-y-1 px-2 text-kumo-subtle empty:hidden">
              <StatusNotices t={t} tab={activeTab} verdict={verdict} />
            </div>
            <div className="flex items-center justify-between px-2 pb-1">
              <span>{t('nav.goToPage')}</span>
              <PageField
                t={t}
                currentPage={currentPage}
                pageCount={pageCount}
                onGoToPage={(page) => {
                  setOpen(false);
                  currentViewer()?.goToPage(page);
                }}
              />
            </div>
            <div className="flex items-center px-2 pb-1">
              <span className="flex-1">{t('nav.zoomMenu')}</span>
              {step('view.zoom-out', Minus, zoom <= ZOOM_MIN)}
              <span aria-live="polite" className="min-w-12 text-center tabular-nums">
                {formatPercent(zoom, t.locale)}
              </span>
              {step('view.zoom-in', Plus, zoom >= ZOOM_MAX)}
            </div>
            {rows(PHONE_ONLY, () => undefined)}
            <hr className="my-1 border-kumo-line" />
            {rows(LAYOUTS, (command) => isLayoutOn(command.id))}
            <hr className="my-1 border-kumo-line" />
            {rows(MODES, (command) => command.checked)}
          </div>
        </PanelSurface>
      ) : null}
    </>
  );
}
