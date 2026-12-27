/**
 * The page organiser, the canvas of the Pages task. The view itself is pdf-ui's `OrganizeView`,
 * fetched when it is first asked for; this is the part that knows the shell:
 * the selection and the page on screen, the viewer, and the page actions that journal a change.
 */

import { Warning } from '@phosphor-icons/react';
import type { SessionStore } from 'pdf-model';
import { type DeviceTier, failureLine, type Translator } from 'pdf-shared';
import { lazy, Suspense, useEffect, useState } from 'react';
import { ErrorBoundary } from '../../recovery';
import { useVisibleMarks } from '../marks/overlays';
import { selectPages, useOpen } from '../open/open-store';
import { currentViewer, useSave } from '../save/save-store';
import { focusCanvas } from '../shell/canvas-focus';
import type { ShellActions } from '../shell/shell-actions';
import { leavePages, useShell } from '../shell/shell-store';
import { useEditState } from '../shell/use-edit-state';

const loadView = () =>
  lazy(async () => {
    const module = await import('pdf-ui/organize');
    return { default: module.OrganizeView };
  });
/** Kept for the next visit. A view that did not load stays failed, so a new try asks for a new one. */
let loadedView = loadView();

export interface OrganizeSurfaceProps {
  readonly session: SessionStore;
  readonly tier: DeviceTier;
  readonly t: Translator;
  readonly actions: Pick<ShellActions, 'runPageAction'>;
}

const BUTTON = 'flex h-pdf-control items-center rounded-pdf-control px-4 text-sm font-semibold';

/** The organiser did not load (offline, a replaced file): it is said where the pages would be. */
function Failed({ t, error, onRetry }: { t: Translator; error: unknown; onRetry: () => void }) {
  return (
    <section
      aria-label={t('tools.group.pages')}
      className="absolute inset-0 z-10 flex flex-col items-center justify-center overflow-y-auto bg-pdf-surround p-6 text-center text-kumo-default"
    >
      <div role="alert" className="flex flex-col items-center">
        <Warning aria-hidden="true" className="mb-2 size-7 text-kumo-danger" />
        <h2 className="text-xl font-semibold text-balance">{t('organize.failed')}</h2>
        <p className="mt-2 max-w-[40rem] text-base text-balance">{failureLine(error, t)}</p>
      </div>
      <div className="mt-6 flex flex-wrap justify-center gap-2">
        <button
          type="button"
          onClick={onRetry}
          className={`${BUTTON} bg-pdf-accent text-pdf-on-accent hover:bg-pdf-accent-hover`}
        >
          {t('organize.retry')}
        </button>
        <button
          type="button"
          onClick={leavePages}
          className={`${BUTTON} border border-pdf-control-line bg-kumo-base hover:bg-kumo-tint`}
        >
          {t('organize.back')}
        </button>
      </div>
    </section>
  );
}

export function OrganizeSurface({ session, tier, t, actions }: OrganizeSurfaceProps) {
  const [OrganizeView, setView] = useState(() => loadedView);
  const [attempt, setAttempt] = useState(0);
  const { activeTab, activeHandle, canEdit } = useEditState(session, tier);
  const open = useShell((state) => state.task === 'pages');
  const currentPage = useSave((state) => state.currentPage);
  const selectedPages = useOpen((state) => state.selectedPages);
  const visibleMarks = useVisibleMarks(activeTab);
  // The page or button that closed the organiser is gone with it: the focus goes to the pages.
  useEffect(() => {
    if (!open) return undefined;
    return () => {
      if (document.activeElement === document.body) focusCanvas();
    };
  }, [open]);
  if (!open || activeTab === null || activeHandle === null) return null;
  const retry = () => {
    loadedView = loadView();
    setView(() => loadedView);
    setAttempt((count) => count + 1);
  };
  return (
    <ErrorBoundary key={attempt} fallback={(error) => <Failed t={t} error={error} onRetry={retry} />}>
      <Suspense
        fallback={
          <p aria-busy="true" className="sr-only">
            {t('tools.group.pages')}
          </p>
        }
      >
        <OrganizeView
          document={activeHandle}
          documentId={activeTab.id}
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
    </ErrorBoundary>
  );
}
