/**
 * The command list the menus and the tool library read, and the library's way of running one.
 *
 * The list is built from the stores (what is armed, which docks are open, the
 * selection) and from the feature handlers the shell hands in, so it is rebuilt exactly when
 * one of those changes.
 */

import type { SessionStore } from 'pdf-model';
import type { DeviceTier } from 'pdf-shared';
import type { Command } from 'pdf-ui';
import { useTheme } from 'pdf-ui/ui';
import { useCallback, useEffect, useMemo } from 'react';
import { buildCommands, STANDALONE_COMMAND_IDS } from '../../commands';
import {
  openLeftPanel,
  openOrganize,
  openRightPanel,
  selectTool,
  showNotice,
  toggleLeftDock,
  toggleRightDock,
  useCore,
} from '../core/core-store';
import { openBatchDialog } from '../dialogs/dialogs-store';
import { useCurrentFacts } from '../facts/facts-store';
import { currentForms, useForms } from '../forms/forms-store';
import { armMeasure, useMeasureMode } from '../measure/measure-store';
import {
  awaitHomeCommand,
  clearPageSelection,
  dropHomeCommand,
  hideStartScreen,
  openStore,
  selectAllPages,
  useOpen,
} from '../open/open-store';
import { toggleMagnifier, toggleReading, useReading } from '../reading/reading-store';
import { saveModeFor } from '../save/save-mode';
import { currentViewer, saveStore, useSave } from '../save/save-store';
import { useSelection } from '../selection/selection-store';
import type { ShellActions } from './shell-actions';
import { openLibrary, openSettings, renameTab } from './shell-store';
import { useEditState } from './use-edit-state';

/** Enter fullscreen, or leave it when the window already is. */
export async function toggleFullscreen(): Promise<void> {
  if (document.fullscreenElement === null) await document.documentElement.requestFullscreen();
  else await document.exitFullscreen();
}

export interface ShellCommands {
  readonly commands: readonly Command[];
  /**
   * Runs a tool chosen in the library. One that needs no document (blank document, merge, batch,
   * settings) runs at once; with a document open the tool runs on it; with none, the file is asked
   * for first and the tool waits for its tab.
   */
  readonly runTool: (commandId: string) => void;
}

export function useShellCommands(
  session: SessionStore,
  tier: DeviceTier,
  actions: ShellActions,
): ShellCommands {
  const { theme, setTheme } = useTheme();
  const { activeTab, activeHandle, reach, locked, canEdit, canPrepareWrite, pageCount } = useEditState(
    session,
    tier,
  );
  const viewerReady = useSave((state) => state.viewer !== null);
  const selectedPages = useOpen((state) => state.selectedPages);
  const magnifier = useReading((state) => state.magnifierOn);
  const reading = useReading((state) => state.reading);
  const leftDock = useCore((state) => state.leftDock);
  const rightDock = useCore((state) => state.rightDock);
  const canvasTool = useCore((state) => state.canvasTool);
  const busy = useCore((state) => state.busy);
  const selectedMarkCount = useSelection((state) => state.selectedKeys.length);
  const measureMode = useMeasureMode();
  const {
    t,
    openViaPicker,
    saveActive,
    exportActive,
    closeTab,
    openDialog,
    showShortcuts,
    runPageAction,
    stepHistoryNow,
    openPrint,
    openSnapshotMenu,
    openXfaForm,
    startFormDetect,
    openSignature,
    pickImage,
    deleteMarkSelection,
    selectAllMarks,
    toggleSensitiveSession,
    purgeActiveDocument,
    checkOffline,
    prepareOfflinePackages,
    unlockActiveCopy,
  } = actions;

  const facts = useCurrentFacts(activeTab);
  // Until the facts are read the document may be protected; the unlock dialog copes with one that is not.
  const restricted = activeTab !== null && (facts === null || facts.security.encrypted);
  const protection = locked ? 'password' : restricted ? 'permissions' : 'none';
  // `xfa` is `null` once the file is known to have none; an inventory still being read says nothing.
  const hasXfa = useForms(() => currentForms(activeTab)?.xfa !== null);

  const canUndo = reach.undo > 0;
  const canRedo = reach.redo > 0;

  const commands = useMemo(
    () =>
      buildCommands({
        t,
        hasDocument: activeTab !== null,
        canEdit,
        protection,
        hasXfa,
        unlockCopy: () => void unlockActiveCopy(),
        canUndo,
        canRedo,
        // The header's Save button, decided by the same `saveModeFor`: a tab with no file handle
        // saves too when the browser can ask where, and where it cannot there is no Save at all
        // (the download is Export; Ctrl+S downloads as well).
        canSave: canPrepareWrite && saveModeFor(activeTab?.source.handle !== undefined) !== 'none',
        canExport: canPrepareWrite,
        selectedPages,
        zoom: () => saveStore.get().zoom,
        magnifier,
        reading,
        leftDock,
        rightDock,
        openFile: () => void openViaPicker(),
        save: () => void saveActive(),
        exportDocument: () => void exportActive(),
        print: openPrint,
        openBatch: openBatchDialog,
        openSignature,
        addImage: pickImage,
        measure: armMeasure,
        measureMode,
        detectFormFields: startFormDetect,
        showRightTab: openRightPanel,
        undo: () => stepHistoryNow('undo'),
        redo: () => stepHistoryNow('redo'),
        rename: () => renameTab(activeTab?.id ?? null),
        closeTab: () => {
          if (activeTab !== null) closeTab(activeTab.id);
        },
        openDialog,
        openXfaForm,
        showShortcuts,
        openSettings,
        pageAction: runPageAction,
        setZoom: (value) => currentViewer()?.setZoom(value),
        setSpread: (spread) => currentViewer()?.setSpreadMode(spread),
        toggleFullscreen: () => void toggleFullscreen(),
        toggleReading,
        toggleMagnifier,
        openSnapshot: openSnapshotMenu,
        toggleLeftDock,
        toggleRightDock,
        selectAllPages: () => selectAllPages(pageCount),
        clearSelection: clearPageSelection,
        openLibrary,
        openLeftTab: openLeftPanel,
        openOrganize,
        activeTool: canvasTool,
        armTool: selectTool,
        selectedMarkCount,
        deleteMarkSelection: () => void deleteMarkSelection(),
        selectAllMarks: () => void selectAllMarks(),
        showRedactionAudit: () => openRightPanel('redaction-audit'),
        theme,
        setTheme,
        sensitiveSession: activeTab?.sensitive ?? false,
        toggleSensitiveSession,
        purgeActiveDocument: () => void purgeActiveDocument(),
        checkOffline: () => void checkOffline(),
        prepareOfflinePackages: () => void prepareOfflinePackages(),
      }),
    [
      t,
      activeTab,
      canEdit,
      protection,
      hasXfa,
      unlockActiveCopy,
      canUndo,
      canRedo,
      canPrepareWrite,
      selectedPages,
      magnifier,
      reading,
      leftDock,
      rightDock,
      openViaPicker,
      saveActive,
      exportActive,
      openPrint,
      openSignature,
      pickImage,
      measureMode,
      startFormDetect,
      stepHistoryNow,
      closeTab,
      openDialog,
      openXfaForm,
      showShortcuts,
      runPageAction,
      openSnapshotMenu,
      pageCount,
      canvasTool,
      selectedMarkCount,
      deleteMarkSelection,
      selectAllMarks,
      theme,
      setTheme,
      toggleSensitiveSession,
      purgeActiveDocument,
      checkOffline,
      prepareOfflinePackages,
    ],
  );

  const runTool = useCallback(
    (commandId: string) => {
      const command = commands.find((item) => item.id === commandId);
      if (command === undefined) return;
      if (STANDALONE_COMMAND_IDS.has(commandId)) {
        command.run();
        return;
      }
      if (activeTab !== null && activeHandle !== null) {
        if (command.disabled === true) return;
        hideStartScreen();
        command.run();
        return;
      }
      awaitHomeCommand(commandId);
      void openViaPicker();
    },
    [activeHandle, activeTab, commands, openViaPicker],
  );

  useEffect(() => {
    const pending = openStore.get().pendingHomeCommand;
    // The open that brought the document is still holding the busy gate until it settles:
    // a dialog asked for before then is refused as "another operation is running".
    if (pending === null || !viewerReady || activeHandle === null || busy) return;
    const command = commands.find((item) => item.id === pending);
    // A document that is still being read answers a moment later: the commands change with it.
    if (command?.disabledReason === 'cmd.reason.notReady') return;
    dropHomeCommand();
    if (command === undefined) return;
    if (command.disabled !== true) command.run();
    else if (command.disabledReason !== undefined) {
      showNotice(t('library.unavailable', { reason: t(command.disabledReason) }));
    }
  }, [viewerReady, activeHandle, busy, commands, t]);

  return { commands, runTool };
}
