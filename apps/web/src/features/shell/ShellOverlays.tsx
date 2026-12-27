/** The tool library and the settings dialog: both mount when they open, so neither reaches the entry chunk. */

import type { SessionStore } from 'pdf-model';
import type { DeviceTier, Translator } from 'pdf-shared';
import type { Command } from 'pdf-ui';
import { lazy } from 'react';
import { flushSync } from 'react-dom';
import { chooseAuthor, useAnnotationAuthor } from '../annotations/annotations-store';
import { useCore } from '../core/core-store';
import { currentViewer } from '../save/save-store';
import { DialogBoundary } from './SurfaceBoundaries';
import type { ShellActions } from './shell-actions';
import { closeLibrary, closeSettings, useShell } from './shell-store';
import { useEditState } from './use-edit-state';

/** `main.tsx` fetches it while the browser is idle, so the first `Ctrl+K` is not a visible wait. */
const LibrarySurface = lazy(async () => {
  const module = await import('./LibrarySurface');
  return { default: module.LibrarySurface };
});

const SettingsDialog = lazy(async () => {
  const module = await import('pdf-ui/dialog');
  return { default: module.SettingsDialog };
});

export interface LibraryHostProps {
  readonly session: SessionStore;
  readonly tier: DeviceTier;
  readonly t: Translator;
  readonly commands: readonly Command[];
  /** Runs a chosen tool, asking for a file first when it needs one (`useShellCommands`). */
  readonly runTool: (commandId: string) => void;
}

export function LibraryHost({ session, tier, t, commands, runTool }: LibraryHostProps) {
  const libraryOpen = useShell((state) => state.libraryOpen);
  const libraryTrigger = useShell((state) => state.libraryTrigger);
  const { isHome } = useEditState(session, tier);
  if (!libraryOpen) return null;
  return (
    <DialogBoundary t={t} onClose={closeLibrary}>
      <LibrarySurface
        t={t}
        commands={commands}
        onClose={closeLibrary}
        onChoose={(id) => {
          // The library is gone and the focus back where the user was before the tool starts: a
          // dialog it opens returns the focus to what has it now.
          flushSync(closeLibrary);
          libraryTrigger?.focus();
          runTool(id);
        }}
        onFindInDocument={
          isHome
            ? undefined
            : (word) => {
                flushSync(closeLibrary);
                currentViewer()?.find(word);
                currentViewer()?.openFind();
              }
        }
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
