// @vitest-environment happy-dom
/**
 * A dialog whose code cannot be loaded closes with a notice and leaves everything beside it
 * mounted. A dialog that asks something is answered the safe way: no document is closed, no file
 * is written over and no locked file is opened.
 */

import { act, cleanup, render, screen } from '@testing-library/react';
import { SessionStore, type SessionTab } from 'pdf-model';
import { createTranslator, loadLocale } from 'pdf-shared';
import type { ReactNode } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { coreStore, initialCoreState } from '../core/core-store';
import {
  BatchDialogHost,
  ReportDialogHost,
  ShortcutsDialogHost,
  StartDialogHost,
} from '../dialogs/DialogSurfaces';
import {
  dialogsStore,
  initialDialogsState,
  openBatchDialog,
  reportOpened,
  shortcutsClosed,
  shortcutsOpened,
  startDialogOpened,
} from '../dialogs/dialogs-store';
import { ExportDialogHost } from '../export/ExportSurfaces';
import { exportStore, initialExportState, openExportDialog } from '../export/export-store';
import { SignatureWarningPrompt } from '../facts/SignatureWarningPrompt';
import { confirmSignature, signaturePrompt } from '../facts/signature-prompt';
import { XfaFormDialogHost } from '../forms/FormsSurface';
import { formsStore, initialFormsState, xfaFormOpened } from '../forms/forms-store';
import { MeasureSettingsStrip } from '../measure/MeasureSettingsStrip';
import { chooseMeasureMode, initialMeasureState, measureStore } from '../measure/measure-store';
import { PasswordPromptHost } from '../open/OpenSurfaces';
import { askPassword, initialOpenState, openStore } from '../open/open-store';
import { PrintDialogHost, ScanDialogHost } from '../results/ResultsSurfaces';
import { initialResultsState, openPrintDialog, openScanDialog, resultsStore } from '../results/results-store';
import { CloseDocumentHost, SaveConflictHost } from '../save/SaveSurfaces';
import { closeRequested, conflictFound, initialSaveState, saveStore } from '../save/save-store';
import { SignatureDialogHost } from '../stamps/StampSurface';
import { initialStampsState, openSignatureDialog, stampsStore } from '../stamps/stamps-store';
import { PaletteHost, SettingsHost } from './ShellOverlays';
import { initialShellState, openPalette, openSettings, shellStore } from './shell-store';

/** Every lazily loaded surface: rendering it throws what a chunk the browser cannot fetch throws. */
const failing = vi.hoisted(() => (names: readonly string[]) => {
  const Unloadable = () => {
    throw new TypeError('Failed to fetch dynamically imported module: /editor/assets/dialog-1.js');
  };
  return Object.fromEntries(names.map((name) => [name, Unloadable]));
});
vi.mock('pdf-ui/dialog', () =>
  failing([
    'BatchDialog',
    'CloseDocumentDialog',
    'ExportDialog',
    'PasswordDialog',
    'ReportDialog',
    'SaveConflictDialog',
    'SettingsDialog',
    'ShortcutsDialog',
    'SignatureDialog',
    'SignatureWarningDialog',
    'StartDialog',
    'XfaFormDialog',
  ]),
);
vi.mock('pdf-ui/palette', () => failing(['CommandPalette']));
vi.mock('pdf-ui/printing', () => failing(['PrintDialog']));
vi.mock('pdf-ui/scan', () => failing(['ScanDialog']));
vi.mock('pdf-ui', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...failing(['MeasureSettings']),
}));

const t = createTranslator('en');
const OFFLINE = `${t('error.asset-offline.message')} ${t('error.asset-offline.hint')}`;

let session: SessionStore;
let tab: SessionTab;

beforeAll(async () => {
  await loadLocale('en');
  // The ruler's settings live in a dynamic chunk: resolve it up front so no test races its first import.
  await import('pdf-ui');
}, 120_000);

beforeEach(() => {
  coreStore.set(initialCoreState());
  dialogsStore.set(initialDialogsState());
  exportStore.set(initialExportState());
  formsStore.set(initialFormsState());
  measureStore.set(initialMeasureState());
  openStore.set(initialOpenState());
  resultsStore.set(initialResultsState());
  saveStore.set(initialSaveState());
  shellStore.set(initialShellState());
  stampsStore.set(initialStampsState());
  signaturePrompt.set({ warning: null });
  // React logs a caught render error; the dialogs here throw on purpose.
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
  session = new SessionStore();
  tab = session.openDocument({ name: 'a.pdf', bytes: new Uint8Array([1]), sha256: 'a', pageCount: 1 });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Reflect.deleteProperty(navigator, 'onLine');
});

/** Mounts `host` beside the document, opens its dialog and waits for the notice. */
async function openUnloadable(host: ReactNode, open: () => void): Promise<void> {
  render(
    <div>
      <p>the document</p>
      {host}
    </div>,
  );
  act(open);
  await vi.waitFor(() => expect(coreStore.get().notice).toBe(OFFLINE));
  expect(screen.getByText('the document')).toBeTruthy();
}

const unused = vi.fn();

describe('a dialog that cannot be loaded', () => {
  it.each<[string, () => ReactNode, () => void, () => unknown]>([
    [
      'the signature dialog',
      () => <SignatureDialogHost t={t} canRemember />,
      openSignatureDialog,
      () => stampsStore.get().signatureOpen,
    ],
    [
      'the command palette',
      () => <PaletteHost t={t} commands={[]} changeMode={unused} />,
      openPalette,
      () => shellStore.get().paletteOpen,
    ],
    [
      'the settings dialog',
      () => <SettingsHost session={session} tier="desktop" t={t} actions={{} as never} />,
      openSettings,
      () => shellStore.get().settingsOpen,
    ],
    [
      'the start dialog',
      () => <StartDialogHost t={t} onResult={unused} />,
      () => startDialogOpened({ id: 'images-to-pdf' } as never),
      () => dialogsStore.get().startSpec !== null,
    ],
    [
      'the report dialog',
      () => <ReportDialogHost t={t} />,
      () => reportOpened('Report', { engine: 'mupdf', steps: [], warnings: [] } as never),
      () => dialogsStore.get().reportView !== null,
    ],
    [
      'the batch dialog',
      () => <BatchDialogHost t={t} />,
      openBatchDialog,
      () => dialogsStore.get().batchOpen,
    ],
    [
      'the shortcuts dialog',
      () => <ShortcutsDialogHost t={t} onClose={shortcutsClosed} />,
      () => shortcutsOpened(null),
      () => dialogsStore.get().shortcutsOpen,
    ],
    [
      'the export dialog',
      () => <ExportDialogHost t={t} tab={tab} onExport={unused} />,
      openExportDialog,
      () => exportStore.get().exportOpen,
    ],
    [
      'the form dialog',
      () => <XfaFormDialogHost t={t} onSave={unused} />,
      () => xfaFormOpened({ tab, bytes: new Uint8Array([1]) }),
      () => formsStore.get().xfaForm !== null,
    ],
    [
      'the print dialog',
      () => <PrintDialogHost t={t} viewer={null} read={unused} onProduced={unused} />,
      openPrintDialog,
      () => resultsStore.get().printOpen,
    ],
    [
      'the camera scanner',
      () => <ScanDialogHost t={t} onDocument={unused} />,
      openScanDialog,
      () => resultsStore.get().scanOpen,
    ],
  ])('closes %s with a notice and keeps the document', async (_name, host, open, isOpen) => {
    await openUnloadable(host(), open);
    expect(isOpen()).toBe(false);
  });

  it('puts the ruler away when its settings cannot be loaded', async () => {
    await openUnloadable(
      <MeasureSettingsStrip
        t={t}
        color="#000000"
        onColor={unused}
        opacity={1}
        onOpacity={unused}
        thickness={1}
        onThickness={unused}
      />,
      () => chooseMeasureMode('distance'),
    );
    expect(coreStore.get().canvasTool).toBe('select');
  });

  it('answers the signature warning with no', async () => {
    let answer: Promise<boolean> | undefined;
    await openUnloadable(<SignatureWarningPrompt t={t} />, () => {
      answer = confirmSignature([{ signer: 'Ada', fieldName: 'Sig1' }] as never, false, t);
    });
    expect(await answer).toBe(false);
    expect(signaturePrompt.get().warning).toBeNull();
  });

  it('writes over nothing when the file-changed question cannot be asked', async () => {
    const saveActive = vi.fn(async () => true);
    const discardTab = vi.fn();
    await openUnloadable(
      <SaveConflictHost t={t} session={session} discardTab={discardTab} saveActive={saveActive} />,
      () => conflictFound(tab.id, {} as FileSystemFileHandle),
    );
    expect(saveStore.get().conflict).toBeNull();
    expect(saveActive).not.toHaveBeenCalled();
    expect(discardTab).not.toHaveBeenCalled();
  });

  it('keeps the tab when the close question cannot be asked', async () => {
    const saveActive = vi.fn(async () => true);
    const discardTab = vi.fn();
    await openUnloadable(
      <CloseDocumentHost
        t={t}
        session={session}
        discardTab={discardTab}
        saveActive={saveActive}
        exportActive={vi.fn(async () => undefined)}
      />,
      () => closeRequested(tab.id, null),
    );
    expect(saveStore.get().closeRequest).toBeNull();
    expect(discardTab).not.toHaveBeenCalled();
    expect(saveActive).not.toHaveBeenCalled();
    expect(session.getSnapshot().tabs).toHaveLength(1);
  });

  it('opens no locked file when its password cannot be asked for', async () => {
    const onSubmit = vi.fn();
    await openUnloadable(<PasswordPromptHost t={t} onSubmit={onSubmit} />, () =>
      askPassword({ file: new File(['x'], 'locked.pdf'), incorrect: false }),
    );
    expect(openStore.get().passwordPrompt).toBeNull();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('answers the question of every locked file when none can be asked', async () => {
    await openUnloadable(<PasswordPromptHost t={t} onSubmit={unused} />, () => {
      askPassword({ file: new File(['x'], 'one.pdf'), incorrect: false });
      askPassword({ file: new File(['x'], 'two.pdf'), incorrect: false });
    });
    await vi.waitFor(() =>
      expect(openStore.get()).toMatchObject({ passwordPrompt: null, waitingPrompts: [] }),
    );
  });
});
