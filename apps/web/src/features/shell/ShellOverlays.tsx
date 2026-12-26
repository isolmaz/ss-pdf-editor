/** The palette and the settings dialog: both mount when they open, so neither reaches the entry chunk. */

import type { SessionStore } from 'pdf-model';
import type { DeviceTier, Translator } from 'pdf-shared';
import type { Command } from 'pdf-ui';
import { lazy } from 'react';
import { flushSync } from 'react-dom';
import { isCommandVisible, visibleCommands } from '../../commands';
import { chooseAuthor, useAnnotationAuthor } from '../annotations/annotations-store';
import { useCore } from '../core/core-store';
import { DialogBoundary } from './SurfaceBoundaries';
import type { ShellActions } from './shell-actions';
import { closePalette, closeSettings, useShell } from './shell-store';
import { useEditState } from './use-edit-state';

/**
 * The command palette is the only consumer of Kumo's command palette, which held the entry
 * chunk over the budget. It is reached by a gesture, so it loads on demand — and `main.tsx`
 * prefetches it while the browser is idle, so the first `Ctrl+K` is not a visible wait.
 */
const CommandPalette = lazy(async () => {
  const module = await import('pdf-ui/palette');
  return { default: module.CommandPalette };
});

const SettingsDialog = lazy(async () => {
  const module = await import('pdf-ui/dialog');
  return { default: module.SettingsDialog };
});

export interface PaletteHostProps {
  readonly t: Translator;
  readonly commands: readonly Command[];
  readonly changeMode: ShellActions['changeMode'];
}

export function PaletteHost({ t, commands, changeMode }: PaletteHostProps) {
  const paletteOpen = useShell((state) => state.paletteOpen);
  const paletteTrigger = useShell((state) => state.paletteTrigger);
  const mode = useCore((state) => state.mode);
  if (!paletteOpen) return null;
  const visible = mode === 'simple' ? visibleCommands(commands, 'simple') : commands;
  const hidden = mode === 'simple' ? commands.filter((command) => !isCommandVisible(command, 'simple')) : [];
  return (
    <DialogBoundary t={t} onClose={closePalette}>
      <CommandPalette
        t={t}
        commands={visible}
        open={paletteOpen}
        onClose={closePalette}
        onRun={(command) => {
          // The palette is gone and the focus back where the user was before the command runs: a
          // dialog it opens returns the focus to what has it now.
          flushSync(closePalette);
          paletteTrigger?.focus();
          command.run();
        }}
        hiddenCommands={hidden}
        onUseAdvanced={() => changeMode('advanced')}
      />
    </DialogBoundary>
  );
}

export interface SettingsHostProps {
  readonly session: SessionStore;
  readonly tier: DeviceTier;
  readonly t: Translator;
  readonly actions: Pick<
    ShellActions,
    | 'changeMode'
    | 'toggleSensitiveSession'
    | 'purgeActiveDocument'
    | 'deleteLocalData'
    | 'prepareOfflinePackages'
    | 'checkOffline'
    | 'showShortcuts'
  >;
}

export function SettingsHost({ session, tier, t, actions }: SettingsHostProps) {
  const settingsOpen = useShell((state) => state.settingsOpen);
  const mode = useCore((state) => state.mode);
  const author = useAnnotationAuthor();
  const { activeTab } = useEditState(session, tier);
  if (!settingsOpen) return null;
  return (
    <DialogBoundary t={t} onClose={closeSettings}>
      <SettingsDialog
        t={t}
        onClose={closeSettings}
        mode={mode}
        onModeChange={actions.changeMode}
        author={author}
        onAuthorChange={chooseAuthor}
        sensitive={activeTab === null ? null : activeTab.sensitive}
        onToggleSensitive={actions.toggleSensitiveSession}
        onPurgeDocument={() => void actions.purgeActiveDocument()}
        onDeleteLocalData={() => void actions.deleteLocalData()}
        onPrepareOffline={(extra) => void actions.prepareOfflinePackages(extra)}
        onCheckOffline={() => void actions.checkOffline()}
        onShowShortcuts={() => {
          closeSettings();
          actions.showShortcuts();
        }}
      />
    </DialogBoundary>
  );
}
