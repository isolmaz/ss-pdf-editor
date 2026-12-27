/** The left panel of the open document: the panel is pdf-ui's, the stores and the viewer are the shell's. */

import type { SessionStore } from 'pdf-model';
import type { DeviceTier, Translator } from 'pdf-shared';
import { LeftPanel } from 'pdf-ui/left-panel';
import type { AttachmentActions } from '../attachments/attachments';
import { showProblem } from '../core/toast-store';
import { COMPACT_QUERY, useMediaQuery } from '../core/use-media-query';
import { useVisibleMarks } from '../marks/overlays';
import type { WriterActions } from '../marks/use-mark-actions';
import { selectPages, useOpen } from '../open/open-store';
import { currentViewer, useSave } from '../save/save-store';
import { findInDocument, useFind } from '../search/find-store';
import type { ShellActions } from './shell-actions';
import { closeLeftPanel, openLeftPanel, useShell } from './shell-store';
import { useEditState } from './use-edit-state';

export interface LeftPanelSurfaceProps {
  readonly session: SessionStore;
  readonly tier: DeviceTier;
  readonly t: Translator;
  readonly actions: Pick<ShellActions, 'runPageAction' | 'openDialog'> & {
    readonly writeLayers: WriterActions['writeLayers'];
    readonly attachments: AttachmentActions;
  };
}

export function LeftPanelSurface({ session, tier, t, actions }: LeftPanelSurfaceProps) {
  const { activeTab, activeHandle, canEdit } = useEditState(session, tier);
  const { open, view } = useShell((state) => state.leftPanel);
  const organising = useShell((state) => state.task === 'pages');
  const overlay = useMediaQuery(COMPACT_QUERY);
  const currentPage = useSave((state) => state.currentPage);
  const selectedPages = useOpen((state) => state.selectedPages);
  const searchQuery = useFind((state) => state.query);
  const visibleMarks = useVisibleMarks(activeTab);
  if (!open || activeTab === null || activeHandle === null) return null;
  // The organiser covers the panel beside the page, which keeps its place there; a surface over
  // the page would cover the organiser.
  if (overlay && organising) return null;
  /** Show something on the page: a panel that lies over the page makes way for it. */
  const reveal = (show: () => void) => {
    if (overlay) closeLeftPanel();
    show();
  };
  return (
    <LeftPanel
      document={activeHandle}
      documentId={activeTab.id}
      t={t}
      view={view}
      onViewChange={openLeftPanel}
      overlay={overlay}
      onClose={closeLeftPanel}
      currentPage={currentPage}
      onGoToPage={(pageIndex) => reveal(() => currentViewer()?.goToPage(pageIndex))}
      selectedPages={selectedPages}
      onSelectionChange={selectPages}
      onPageAction={actions.runPageAction}
      editing={canEdit}
      version={activeTab.working.stateId}
      marks={visibleMarks.annotations}
      onNotice={showProblem}
      searchQuery={searchQuery}
      onHighlightQuery={findInDocument}
      onLayersChanged={() => void currentViewer()?.refreshOptionalContent()}
      onEditOutline={() => reveal(() => actions.openDialog('outline-edit'))}
      onWriteLayers={(request) => void actions.writeLayers(request)}
      onAddAttachments={(files) => void actions.attachments.write({ add: files })}
      onRemoveAttachments={(ids) => void actions.attachments.write({ remove: ids })}
    />
  );
}
