/** The editor's top bar: the document, its history, the search for words in it, settings and Download. */

import { ArrowUUpLeft, ArrowUUpRight, House, type Icon } from '@phosphor-icons/react';
import type { SessionStore, SessionTab } from 'pdf-model';
import type { DeviceTier, Translator } from 'pdf-shared';
import type { Command } from 'pdf-ui';
import { stepLabel } from 'pdf-ui/ui';
import { withShortcut } from '../../useShortcuts';
import { useOpenPanelSteps } from '../core/panel-steps';
import { PHONE_QUERY, useMediaQuery } from '../core/use-media-query';
import { showStartScreen } from '../open/open-store';
import { useSave } from '../save/save-store';
import { DocumentSearch } from '../search/DocumentSearch';
import { commandOf } from './command-of';
import { DocumentMenu } from './DocumentMenu';
import { DownloadButton } from './DownloadButton';
import { SettingsMenu } from './SettingsMenu';
import type { ShellActions } from './shell-actions';
import { useEditState } from './use-edit-state';

export interface TopBarProps {
  readonly session: SessionStore;
  readonly tier: DeviceTier;
  readonly t: Translator;
  readonly commands: readonly Command[];
  readonly actions: Pick<ShellActions, 'openViaPicker' | 'saveActive' | 'closeTab' | 'openDialog'>;
}

const ICON_BUTTON =
  'flex size-pdf-control shrink-0 items-center justify-center rounded-pdf-control hover:bg-kumo-tint';

export function TopBar({ session, tier, t, commands, actions }: TopBarProps) {
  const { activeTab: tab, tabs, canEdit } = useEditState(session, tier);
  // The editor is on screen only with a document.
  const activeTab = tab as SessionTab;
  const phone = useMediaQuery(PHONE_QUERY);
  const downloaded = useSave((state) => state.downloaded);
  const panelSteps = useOpenPanelSteps();
  const { entries, cursor } = activeTab.journal;
  const notDownloaded = activeTab.dirty && downloaded.get(activeTab.id) !== activeTab.working.stateId;
  const undone = entries[cursor - 1];
  const redone = entries[cursor];
  // The step of a panel with edits that are not applied goes first, and it has no name.
  const undoesInPanel = panelSteps?.pending === true;
  const redoesInPanel = (panelSteps?.redo ?? null) !== null;
  return (
    <header className="relative grid h-pdf-topbar shrink-0 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-4 bg-kumo-base ps-2 pe-3 text-kumo-default select-none max-phone:grid-cols-[minmax(0,1fr)_auto_auto] max-phone:gap-0 max-phone:border-b max-phone:border-kumo-line max-phone:px-1">
      <div className="flex min-w-0 items-center gap-1">
        {phone ? null : (
          <button
            type="button"
            aria-label={t('shell.home')}
            title={t('shell.home')}
            onClick={showStartScreen}
            className={ICON_BUTTON}
          >
            <House aria-hidden="true" className="size-4.5" />
          </button>
        )}
        <DocumentMenu
          session={session}
          t={t}
          tab={activeTab}
          tabs={tabs}
          notDownloaded={notDownloaded}
          commands={commands}
          actions={actions}
        />
        {notDownloaded ? (
          <span className="hidden truncate text-xs text-kumo-subtle xl:block">
            {t('shell.notDownloaded')}
          </span>
        ) : null}
      </div>
      <div className="flex items-center gap-1 max-phone:gap-0">
        <StepButton
          t={t}
          icon={ArrowUUpLeft}
          command={commandOf(commands, 'edit.undo')}
          step={undone === undefined || undoesInPanel ? null : stepLabel(t, undone)}
        />
        <StepButton
          t={t}
          icon={ArrowUUpRight}
          command={commandOf(commands, 'edit.redo')}
          step={redone === undefined || redoesInPanel ? null : stepLabel(t, redone)}
        />
        <DocumentSearch
          t={t}
          onReplace={canEdit ? (query) => actions.openDialog('find-replace', { find: query }) : undefined}
        />
      </div>
      <div className="flex items-center justify-end gap-2">
        {phone ? null : <SettingsMenu t={t} commands={commands} />}
        <DownloadButton
          t={t}
          commands={commands}
          hasFile={activeTab.source.handle !== undefined}
          actions={actions}
        />
      </div>
    </header>
  );
}

/**
 * Undo or redo, with the step it takes in the tooltip. With no step left it says so with
 * `aria-disabled`: `disabled` would take the focus from the reader whose press used the last step up.
 */
function StepButton({
  t,
  icon: Glyph,
  command,
  step,
}: {
  readonly t: Translator;
  readonly icon: Icon;
  readonly command: Command;
  readonly step: string | null;
}) {
  const name = t(command.labelKey);
  const off = command.disabled === true;
  const title =
    off && command.disabledReason !== undefined
      ? t(command.disabledReason)
      : withShortcut(step === null ? name : `${name}: ${step.replace(/\.$/, '')}`, command.shortcut);
  return (
    <button
      type="button"
      aria-label={name}
      aria-disabled={off}
      title={title}
      onClick={off ? undefined : command.run}
      className={`${ICON_BUTTON} aria-disabled:cursor-default aria-disabled:opacity-45 aria-disabled:hover:bg-transparent`}
    >
      <Glyph aria-hidden="true" className="size-4.5" />
    </button>
  );
}
