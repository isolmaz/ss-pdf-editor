/**
 * What a panel tool shows beside the page: the history, the comments, the forms, the document's facts
 * and the checks. Each arrives with its own chunk; a form of an operation is not among them.
 */

import type { OperationContext } from 'pdf-core/ops/types';
import type { SessionStore, SessionTab } from 'pdf-model';
import type { DeviceTier, Translator } from 'pdf-shared';
import { markTargetKey } from 'pdf-ui/tools';
import { Button, HistoryPanel, useLocale } from 'pdf-ui/ui';
import { lazy, Suspense } from 'react';
import { useAnnotationMarks } from '../annotations/annotation-marks';
import type { AnnotationActions } from '../annotations/use-annotation-actions';
import type { AttachmentActions } from '../attachments/attachments';
import { CommentsDock } from '../comments/CommentsDock';
import type { CommentReview } from '../comments/review';
import { showResult } from '../core/toast-store';
import { reportOpened, useDialogs, usePanelTyped } from '../dialogs/dialogs-store';
import { PropertiesFacts } from '../facts/PropertiesFacts';
import { RedactionAuditView } from '../facts/RedactionAuditView';
import { FormsPanel } from '../forms/FormsSurface';
import { retryInspection, useExistingAnnotations } from '../forms/forms-store';
import { useMarks } from '../marks/marks-store';
import { useVisibleMarks } from '../marks/overlays';
import { RedactionSettings } from '../marks/RedactionSurfaces';
import { erasedWordsOf } from '../marks/redaction-store';
import type { MarkActions } from '../marks/use-mark-actions';
import { AccessibilityDock, PdfADock } from '../results/ResultsSurfaces';
import type { ResultsActions } from '../results/results-actions';
import { DownloadDetails } from '../save/DownloadDetails';
import { currentViewer, useSave } from '../save/save-store';
import { clearMarkSelection, noteFieldOpened, selectMarks, useSelection } from '../selection/selection-store';
import type { ViewPanelId } from './right-panel';
import type { ShellActions } from './shell-actions';
import { useEditState } from './use-edit-state';

const ComparePanel = lazy(async () => {
  const module = await import('pdf-ui/panels');
  return { default: module.ComparePanel };
});

export type PanelViewActions = Pick<ShellActions, 'openDialog' | 'stepHistoryNow' | 'startFormDetect'> & {
  readonly removeTargets: MarkActions['removeTargets'];
  readonly annotationData: Pick<AnnotationActions, 'exportAnnotationData' | 'importAnnotationData'>;
  readonly commentReview: CommentReview;
  readonly attachments: AttachmentActions;
  readonly results: Pick<ResultsActions, 'applyAccessibility'>;
  readonly currentBytes: (operation: OperationContext) => Promise<Uint8Array>;
  readonly applyFormDetect: () => void;
  readonly fillField: (name: string, value: string | boolean) => Promise<boolean>;
};

export interface PanelViewProps {
  readonly view: ViewPanelId;
  readonly tab: SessionTab;
  readonly session: SessionStore;
  readonly tier: DeviceTier;
  readonly t: Translator;
  readonly actions: PanelViewActions;
}

const goToPage = (pageIndex: number) => currentViewer()?.goToPage(pageIndex);

function CommentsView({ view, tab: activeTab, session, tier, t, actions }: PanelViewProps) {
  const { typed, onTyped } = usePanelTyped(activeTab.id, view);
  const noteToWrite = useSelection((state) => state.noteToWrite);
  const { canEdit } = useEditState(session, tier);
  const selectedKeys = useSelection((state) => state.selectedKeys);
  const markTargets = useMarks((state) => state.targets);
  const visibleMarks = useVisibleMarks(activeTab);
  const existingAnnotations = useExistingAnnotations(activeTab);
  const { annotations, setAnnotations } = useAnnotationMarks(session);
  return (
    <CommentsDock
      key={activeTab.id}
      t={t}
      typed={typed}
      onTyped={onTyped}
      marks={visibleMarks.annotations}
      existing={existingAnnotations}
      // The panel's rows name marks by id; the selection is one key
      // space, so the highlighted row is derived from the target list
      // rather than by re-spelling a key.
      selectedId={
        markTargets.find((target) => target.family === 'annotation' && selectedKeys.includes(target.key))
          ?.id ?? null
      }
      onSelect={(id) => {
        // The panel toggles: a second click on the selected row
        // reports `null`, which is the empty selection.
        if (id === null) {
          clearMarkSelection();
          return;
        }
        const mark = annotations.find((item) => item.id === id);
        if (mark !== undefined) selectMarks([markTargetKey('annotation', mark.id, mark.pageIndex)]);
      }}
      onGoToPage={goToPage}
      onEdit={(id, contents) =>
        setAnnotations((marks) => marks.map((mark) => (mark.id === id ? { ...mark, contents } : mark)))
      }
      writeId={noteToWrite}
      onWriting={noteFieldOpened}
      // Panel removal is the same intent as selection Delete: one path,
      // one journal entry, the same undo.
      onRemove={(id) => void actions.removeTargets([markTargetKey('annotation', id, 0)])}
      onClear={() =>
        void actions.removeTargets(
          markTargets.filter((target) => target.family === 'annotation').map((target) => target.key),
        )
      }
      onExportData={(format) => void actions.annotationData.exportAnnotationData(format)}
      onImportData={(file) => void actions.annotationData.importAnnotationData(file)}
      onReply={actions.commentReview.onReply}
      onSetState={actions.commentReview.onSetState}
      onRemoveReply={actions.commentReview.onRemoveReply}
      disabled={!canEdit}
    />
  );
}

export function PanelView(props: PanelViewProps) {
  const { view, tab: activeTab, session, tier, t, actions } = props;
  const { locale } = useLocale();
  const { reach, canEdit } = useEditState(session, tier);
  const currentPage = useSave((state) => state.currentPage);
  const applied = useDialogs((state) => state.applied);
  const { typed, onTyped } = usePanelTyped(activeTab.id, view);
  switch (view) {
    case 'panel.history':
      return (
        <>
          <HistoryPanel
            t={t}
            entries={activeTab.journal.entries}
            cursor={activeTab.journal.cursor}
            undoable={reach.undo}
            redoable={reach.redo}
            onUndo={() => void actions.stepHistoryNow('undo')}
            onRedo={() => void actions.stepHistoryNow('redo')}
          />
          {applied?.tabId === activeTab.id ? (
            <div className="px-4 py-3">
              <Button
                variant="outline"
                size="base"
                onClick={() => reportOpened(applied.title, applied.report)}
              >
                {t('panel.history.report')}
              </Button>
            </div>
          ) : null}
        </>
      );
    case 'panel.comments':
      return <CommentsView {...props} />;
    case 'download.details':
      return <DownloadDetails t={t} />;
    case 'tools.properties':
      return (
        <PropertiesFacts
          t={t}
          tab={activeTab}
          disabled={!canEdit}
          onRetry={retryInspection}
          onAddAttachments={(files) => void actions.attachments.addToDocument(files)}
          onRemoveAttachment={(name) => void actions.attachments.removeFromDocument(name)}
          onReadAttachment={(name) => void actions.attachments.readOut(name)}
        />
      );
    case 'tools.redact':
      return <RedactionSettings t={t} session={session} canEdit={canEdit} actions={actions} />;
    case 'tools.redaction-audit':
      return (
        <RedactionAuditView
          key={activeTab.working.id}
          store={session}
          t={t}
          erasedTerms={erasedWordsOf}
          workingId={activeTab.working.id}
        />
      );
    case 'tools.compare':
      return (
        <Suspense
          fallback={
            <p aria-busy="true" className="p-2 text-xs text-kumo-subtle">
              {t('panel.compare')}
            </p>
          }
        >
          <ComparePanel
            key={activeTab.working.id}
            t={t}
            // The shell's one route from the session to bytes: a mark drawn a
            // moment ago is part of what is compared.
            readDocument={() => actions.currentBytes({ signal: new AbortController().signal })}
            onGoToPage={goToPage}
            onNotice={showResult}
            disabled={!canEdit}
            typed={typed}
            onTyped={onTyped}
          />
        </Suspense>
      );
    case 'tools.accessibility':
      return (
        <AccessibilityDock
          key={activeTab.working.id}
          t={t}
          read={actions.currentBytes}
          language={locale}
          currentPage={currentPage}
          canEdit={canEdit}
          onGoToPage={goToPage}
          onWritten={actions.results.applyAccessibility}
          version={activeTab.working.id}
          typed={typed}
          onTyped={onTyped}
        />
      );
    case 'tools.pdfa-check':
      return (
        <PdfADock
          key={activeTab.working.id}
          t={t}
          read={actions.currentBytes}
          onConvert={() => actions.openDialog('pdfa')}
          typed={typed}
          onTyped={onTyped}
        />
      );
    default:
      return (
        <>
          <FormsPanel
            t={t}
            tab={activeTab}
            canEdit={canEdit}
            goToPage={goToPage}
            onDetect={actions.startFormDetect}
            onApply={actions.applyFormDetect}
            onFill={(name, value) => actions.fillField(name, value)}
          />
          <div className="border-t border-kumo-line px-4 py-3">
            <Button
              variant="outline"
              size="base"
              disabled={!canEdit}
              onClick={() => actions.openDialog('form-fields')}
            >
              {t('form.dialog.fields.title')}
            </Button>
          </div>
        </>
      );
  }
}
