/**
 * What fills the window: the start screen under its header, or the editor, with the dialogs and the
 * message that mount beside either.
 *
 * The editor layout is its own chunk (`editor.ts`). It is requested as soon as a document is
 * opening and the start screen stands in until it has arrived, saying what is being opened as it
 * does while a file is read, so the switch never paints an empty frame.
 */

import type { SessionStore } from 'pdf-model';
import type { DeviceTier, Translator } from 'pdf-shared';
import type { OpRunResult } from 'pdf-ui/ui';
import { useEffect, useMemo, useRef } from 'react';
import { StartScreen, type StartWay } from '../../components/StartScreen';
import { ToastHost } from '../../components/Toast';
import type { RecentDocumentItem } from '../../recent';
import { useCore } from '../core/core-store';
import { BatchDialogHost, ReportDialogHost, StartDialogHost } from '../dialogs/DialogSurfaces';
import { openBatchDialog } from '../dialogs/dialogs-store';
import { useOpen } from '../open/open-store';
import { ScanDialogHost } from '../results/ResultsSurfaces';
import type { ResultsActions } from '../results/results-actions';
import { openScanDialog } from '../results/results-store';
import { focusScreenIfLost } from './canvas-focus';
import type { EditorSurfaceProps } from './EditorSurface';
import { requestEditor, useEditorSurfaces } from './editor-store';
import { useEditState } from './use-edit-state';

export interface ShellBodyProps {
  readonly session: SessionStore;
  readonly tier: DeviceTier;
  readonly t: Translator;
  readonly home: {
    readonly openStart: (id: string) => void;
    readonly openViaPicker: () => Promise<void>;
    readonly selectRecent: (item: RecentDocumentItem) => void;
    readonly repairAndOpen: (file: File) => Promise<void>;
  };
  /** The history step behind Ctrl+Z. */
  readonly onUndo: () => void;
  readonly editor: Omit<EditorSurfaceProps, 'session' | 'tier' | 't'>;
  readonly scanDocument: ResultsActions['scanDocument'];
  readonly startResult: (result: OpRunResult) => Promise<void>;
}

/** The operation each way to begin opens; the scanner and the batch run have dialogs of their own. */
const START_DIALOGS: Readonly<Record<Exclude<StartWay, 'file.scan' | 'file.batch'>, string>> = {
  'file.new': 'new-document',
  'file.convert': 'convert-to-pdf',
  'file.create-images': 'images-to-pdf',
  'file.merge': 'merge-files',
};

export function ShellBody(props: ShellBodyProps) {
  const { session, tier, t } = props;
  const { activeTab, tabs, isHome } = useEditState(session, tier);
  const editor = useEditorSurfaces();
  const busy = useCore((state) => state.busy);
  const opening = useOpen((state) => state.opening);
  const failures = useOpen((state) => state.failures);
  const dropping = useOpen((state) => state.dropping);
  const openIds = useMemo(() => new Set(tabs.map((tab) => tab.id)), [tabs]);
  const wantsEditor = opening !== null || activeTab !== null;
  useEffect(() => {
    if (wantsEditor) requestEditor(t);
  }, [wantsEditor, t]);
  const wasHome = useRef(isHome);
  useEffect(() => {
    // The editor leaves with the control that had the focus.
    if (isHome && !wasHome.current) focusScreenIfLost();
    wasHome.current = isHome;
  }, [isHome]);
  // A document is open and its handle is ready, but the editor chunk is still on its way.
  const editorPending = !isHome && editor === null;
  return (
    <div className="relative min-h-0 flex-1">
      {isHome || activeTab === null || editor === null ? (
        <StartScreen
          t={t}
          dropping={dropping}
          opening={
            opening ??
            (editorPending ? { name: activeTab?.name ?? '', repairing: false, cancel: null } : null)
          }
          failures={failures}
          onChoose={() => void props.home.openViaPicker()}
          onRepair={(file) => void props.home.repairAndOpen(file)}
          onStart={(way) => {
            if (way === 'file.batch') openBatchDialog();
            else if (way === 'file.scan') openScanDialog();
            else props.home.openStart(START_DIALOGS[way]);
          }}
          openIds={openIds}
          onSelectRecent={props.home.selectRecent}
          busy={busy}
        />
      ) : (
        <editor.EditorSurface session={session} tier={tier} t={t} {...props.editor} />
      )}
      {/* Mounted outside the home/editor split: the batch dialog starts from files on disk, so it
          has to open with no document too. Each host mounts only while its dialog is open: a static
          import here would put Kumo's dialog primitives on the first-paint graph, and a
          `lazy` boundary that is mounted unconditionally still fetches immediately. */}
      <StartDialogHost t={t} onResult={props.startResult} />
      <ReportDialogHost t={t} />
      <ScanDialogHost t={t} onDocument={props.scanDocument} />
      <BatchDialogHost t={t} />
      <ToastHost t={t} session={session} onUndo={props.onUndo} />
    </div>
  );
}
