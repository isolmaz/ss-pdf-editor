/**
 * The bar under the document: the left panel, the page, the zoom and the view menu. In the page
 * organiser no single page is on screen, so only the view menu stays. The phone has no such bar;
 * `PageButton` takes its place there.
 */

import {
  ArrowsHorizontal,
  CaretLeft,
  CaretRight,
  FrameCorners,
  type Icon,
  Minus,
  Plus,
  Sidebar,
} from '@phosphor-icons/react';
import type { SessionStore, SessionTab } from 'pdf-model';
import { type DeviceTier, type Translator, ZOOM_MAX, ZOOM_MIN } from 'pdf-shared';
import type { Command } from 'pdf-ui';
import { Tooltip } from 'pdf-ui/ui';
import { ZoomMenu } from 'pdf-ui/zoom';
import type { PlacedId } from '../../task-table';
import { shortcutHint } from '../../useShortcuts';
import { useCore } from '../core/core-store';
import { currentViewer, useSave } from '../save/save-store';
import { commandOf } from './command-of';
import { PageField } from './PageField';
import { StatusNotices } from './StatusNotices';
import { useShell } from './shell-store';
import { useEditState } from './use-edit-state';
import { useRunningWork } from './use-running-work';
import { ViewMenu } from './ViewMenu';

export interface StatusBarProps {
  readonly session: SessionStore;
  readonly tier: DeviceTier;
  readonly t: Translator;
  readonly commands: readonly Command[];
}

const BUTTON =
  'flex min-h-pdf-control min-w-pdf-control shrink-0 items-center justify-center gap-2 rounded-pdf-control text-sm hover:bg-kumo-tint disabled:hover:bg-transparent aria-pressed:bg-kumo-tint';

export function StatusBar({ session, tier, t, commands }: StatusBarProps) {
  const { activeTab, pageCount, verdict } = useEditState(session, tier);
  const zoom = useSave((state) => state.zoom);
  const currentPage = useSave((state) => state.currentPage);
  const organising = useShell((state) => state.task === 'pages');
  const compact = useCore((state) => state.compactViewport);
  const working = useRunningWork(session, t);
  const goToPage = (page: number) => currentViewer()?.goToPage(page);
  return (
    <section
      aria-label={t('place.statusBar')}
      className="focus-inset grid h-pdf-statusbar shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-2 border-t border-kumo-line bg-kumo-base px-2 text-kumo-default max-phone:hidden"
    >
      <div className="flex min-w-0 items-center gap-3">
        {organising ? null : <CommandButton t={t} commands={commands} id="view.left-dock" icon={Sidebar} />}
        {/* The strip above has it in a narrow window. */}
        {compact ? null : working}
      </div>
      {organising ? (
        <span />
      ) : (
        <fieldset aria-label={t('nav.controls')} className="m-0 flex min-w-0 items-center border-0 p-0">
          <BarButton
            label={t('nav.prevPage')}
            shortcut={shortcutHint('page.previous')}
            icon={CaretLeft}
            mirrored
            disabled={currentPage <= 0}
            onClick={() => goToPage(currentPage - 1)}
          />
          <PageField t={t} currentPage={currentPage} pageCount={pageCount} onGoToPage={goToPage} />
          <BarButton
            label={t('nav.nextPage')}
            shortcut={shortcutHint('page.next')}
            icon={CaretRight}
            mirrored
            disabled={currentPage >= pageCount - 1}
            onClick={() => goToPage(currentPage + 1)}
          />
          <Rule />
          <CommandButton
            t={t}
            commands={commands}
            id="view.zoom-out"
            icon={Minus}
            disabled={zoom <= ZOOM_MIN}
          />
          <ZoomMenu
            t={t}
            zoom={zoom}
            onZoomChange={(next) => currentViewer()?.setZoom(next)}
            actualSizeShortcut={shortcutHint('view.zoom-reset')}
          />
          <CommandButton
            t={t}
            commands={commands}
            id="view.zoom-in"
            icon={Plus}
            disabled={zoom >= ZOOM_MAX}
          />
          <Rule />
          <CommandButton t={t} commands={commands} id="view.fit-width" icon={ArrowsHorizontal} worded />
          <CommandButton t={t} commands={commands} id="view.fit-page" icon={FrameCorners} worded />
        </fieldset>
      )}
      <div className="flex min-w-0 items-center justify-end gap-3">
        {/* The editor is on screen only with a document. */}
        <StatusNotices t={t} tab={activeTab as SessionTab} verdict={verdict} />
        <ViewMenu t={t} commands={commands} />
      </div>
    </section>
  );
}

function Rule() {
  return <span aria-hidden="true" className="mx-2 h-4.5 w-px bg-kumo-line max-compact:mx-1" />;
}

interface BarButtonProps {
  readonly label: string;
  readonly shortcut?: string | undefined;
  readonly icon: Icon;
  /** A direction glyph (previous/next) that turns over in a right-to-left interface. */
  readonly mirrored?: boolean;
  /** The name is written beside the icon where there is room. */
  readonly worded?: boolean;
  readonly pressed?: boolean | undefined;
  readonly disabled?: boolean | undefined;
  readonly onClick: () => void;
}

function BarButton({
  label,
  shortcut,
  icon: Glyph,
  mirrored = false,
  worded = false,
  pressed,
  disabled = false,
  onClick,
}: BarButtonProps) {
  return (
    <Tooltip label={shortcut === undefined ? label : `${label} (${shortcut})`} side="top">
      <button
        type="button"
        aria-label={label}
        aria-pressed={pressed}
        disabled={disabled}
        onClick={onClick}
        className={`${BUTTON} ${worded ? 'lg:px-2' : ''}`}
      >
        <Glyph aria-hidden="true" className={`size-4.5 ${mirrored ? 'rtl:-scale-x-100' : ''}`} />
        {worded ? <span className="hidden lg:inline">{label}</span> : null}
      </button>
    </Tooltip>
  );
}

function CommandButton({
  t,
  commands,
  id,
  disabled = false,
  ...look
}: Pick<StatusBarProps, 't' | 'commands'> &
  Pick<BarButtonProps, 'icon' | 'worded' | 'disabled'> & {
    readonly id: PlacedId;
  }) {
  const command = commandOf(commands, id);
  return (
    <BarButton
      {...look}
      label={t(command.labelKey)}
      shortcut={command.shortcut}
      pressed={command.checked}
      disabled={disabled || command.disabled === true}
      onClick={() => command.run()}
    />
  );
}
