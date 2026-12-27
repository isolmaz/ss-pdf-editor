/**
 * The page organiser, the canvas of the Pages task. The view itself is pdf-ui's `OrganizeView`,
 * fetched when it is first asked for; this is the part that knows the shell:
 * the selection and the page on screen, the viewer, and the page actions that journal a change.
 */

import type { SessionStore } from 'pdf-model';
import type { DeviceTier, Translator } from 'pdf-shared';
import { lazy, Suspense } from 'react';
import { useVisibleMarks } from '../marks/overlays';
import { selectPages, useOpen } from '../open/open-store';
import { currentViewer, useSave } from '../save/save-store';
import { PanelBoundary } from '../shell/SurfaceBoundaries';
import type { ShellActions } from '../shell/shell-actions';
import { leavePages, useShell } from '../shell/shell-store';
import { useEditState } from '../shell/use-edit-state';

const OrganizeView = lazy(async () => {
  const module = await import('pdf-ui/organize');
  return { default: module.OrganizeView };
});

export interface OrganizeSurfaceProps {
  readonly session: SessionStore;
  readonly tier: DeviceTier;
  readonly t: Translator;
  readonly actions: Pick<ShellActions, 'runPageAction'>;
}

export function OrganizeSurface({ session, tier, t, actions }: OrganizeSurfaceProps) {
  const { activeTab, activeHandle, canEdit } = useEditState(session, tier);
  const open = useShell((state) => state.task === 'pages');
  const currentPage = useSave((state) => state.currentPage);
  const selectedPages = useOpen((state) => state.selectedPages);
  const visibleMarks = useVisibleMarks(activeTab);
  if (!open || activeTab === null || activeHandle === null) return null;
  return (
    <PanelBoundary t={t}>
      <Suspense
        fallback={
          <p aria-busy="true" className="sr-only">
            {t('tools.group.pages')}
          </p>
        }
      >
        <OrganizeView
          document={activeHandle}
          t={t}
          currentPage={currentPage}
          selectedPages={selectedPages}
          onSelectionChange={selectPages}
          onOpenPage={(pageIndex) => {
            leavePages();
            currentViewer()?.goToPage(pageIndex);
          }}
          onPageAction={actions.runPageAction}
          editing={canEdit}
          version={activeTab.working.stateId}
          marks={visibleMarks.annotations}
        />
      </Suspense>
    </PanelBoundary>
  );
}
