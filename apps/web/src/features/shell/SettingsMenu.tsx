/** Settings and help: the gear of the top bar, and the same rows in the document menu of the phone. */

import { Code, DownloadSimple, GearSix, Keyboard, WifiSlash } from '@phosphor-icons/react';
import type { Translator } from 'pdf-shared';
import type { Command } from 'pdf-ui';
import { Menu, MenuGroup, MenuItem, MenuSeparator } from 'pdf-ui/menu';
import { commandOf } from './command-of';
import { openSettings } from './shell-store';

export interface SettingsMenuProps {
  readonly t: Translator;
  readonly commands: readonly Command[];
}

const HELP = [
  ['help.shortcuts', Keyboard],
  ['help.offline', WifiSlash],
  ['help.prepare-offline', DownloadSimple],
  ['help.source', Code],
] as const;

const THEMES = ['settings.theme.light', 'settings.theme.dark', 'settings.theme.system'] as const;

/** The rows after "Settings…". */
export function SettingsItems({ t, commands }: SettingsMenuProps) {
  return (
    <>
      <MenuGroup label={t('settings.theme')}>
        {THEMES.map((id) => {
          const { labelKey, checked, run } = commandOf(commands, id);
          return <MenuItem key={id} kind="radio" label={t(labelKey)} checked={checked} onSelect={run} />;
        })}
      </MenuGroup>
      <MenuSeparator />
      {HELP.map(([id, icon]) => {
        const { labelKey, run } = commandOf(commands, id);
        return <MenuItem key={id} icon={icon} label={t(labelKey)} onSelect={run} />;
      })}
    </>
  );
}

export function SettingsMenu({ t, commands }: SettingsMenuProps) {
  return (
    <Menu
      t={t}
      label={t('shell.settingsAndHelp')}
      align="end"
      trigger={
        <button
          type="button"
          aria-label={t('shell.settingsAndHelp')}
          title={t('shell.settingsAndHelp')}
          className="flex size-pdf-control shrink-0 items-center justify-center rounded-pdf-control hover:bg-kumo-tint"
        >
          <GearSix aria-hidden="true" className="size-4.5" />
        </button>
      }
    >
      <MenuItem icon={GearSix} label={t('settings.openDialog')} onSelect={openSettings} />
      <MenuSeparator />
      <SettingsItems t={t} commands={commands} />
    </Menu>
  );
}
