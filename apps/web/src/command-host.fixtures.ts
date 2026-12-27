import type { Translator } from 'pdf-shared';
import type { CommandHost } from './commands';

export type Call = readonly [string, ...unknown[]];

const t = ((key: string) => key) as unknown as Translator;

/** A host whose every callback records its name and arguments; the state is overridable. */
export function recordingHost(overrides: Partial<CommandHost> = {}) {
  const calls: Call[] = [];
  const rec =
    (name: string) =>
    (...args: unknown[]) => {
      calls.push([name, ...args]);
    };
  const host: CommandHost = {
    t,
    hasDocument: true,
    canEdit: true,
    protection: 'permissions',
    hasXfa: true,
    unlockCopy: rec('unlockCopy'),
    canUndo: true,
    canRedo: true,
    canSave: true,
    canExport: true,
    selectedPages: [0],
    zoom: () => 1,
    magnifier: false,
    reading: false,
    leftDock: true,
    rightDock: false,
    openFile: rec('openFile'),
    save: rec('save'),
    exportDocument: rec('exportDocument'),
    print: rec('print'),
    undo: rec('undo'),
    redo: rec('redo'),
    rename: rec('rename'),
    closeTab: rec('closeTab'),
    openDialog: rec('openDialog'),
    openXfaForm: rec('openXfaForm'),
    showShortcuts: rec('showShortcuts'),
    openSettings: rec('openSettings'),
    openBatch: rec('openBatch'),
    openSignature: rec('openSignature'),
    addImage: rec('addImage'),
    measure: rec('measure'),
    measureMode: null,
    showRightTab: rec('showRightTab'),
    detectFormFields: rec('detectFormFields'),
    openLeftTab: rec('openLeftTab'),
    openOrganize: rec('openOrganize'),
    pageAction: rec('pageAction'),
    setZoom: rec('setZoom'),
    setSpread: rec('setSpread'),
    toggleFullscreen: rec('toggleFullscreen'),
    toggleReading: rec('toggleReading'),
    toggleMagnifier: rec('toggleMagnifier'),
    openSnapshot: rec('openSnapshot'),
    toggleLeftDock: rec('toggleLeftDock'),
    toggleRightDock: rec('toggleRightDock'),
    selectAllPages: rec('selectAllPages'),
    clearSelection: rec('clearSelection'),
    openLibrary: rec('openLibrary'),
    activeTool: 'select',
    armTool: rec('armTool'),
    selectedMarkCount: 2,
    deleteMarkSelection: rec('deleteMarkSelection'),
    selectAllMarks: rec('selectAllMarks'),
    showRedactionAudit: rec('showRedactionAudit'),
    theme: 'system',
    setTheme: rec('setTheme'),
    sensitiveSession: false,
    toggleSensitiveSession: rec('toggleSensitiveSession'),
    purgeActiveDocument: rec('purgeActiveDocument'),
    checkOffline: rec('checkOffline'),
    prepareOfflinePackages: rec('prepareOfflinePackages'),
    ...overrides,
  };
  return { host, calls };
}
