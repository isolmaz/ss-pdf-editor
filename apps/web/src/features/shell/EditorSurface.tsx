/**
 * The editor of an open document: the bars, and between them the panels and the canvas. It is the
 * lazy half of `ShellBody` and is reached through `editor.ts` (`editor-store.ts` loads it), never
 * imported by the home path.
 */

import type { SessionStore } from 'pdf-model';
import type { DeviceTier, Translator } from 'pdf-shared';
import type { Command } from 'pdf-ui';
import { useLocale } from 'pdf-ui/ui';
import { useEffect, useRef } from 'react';
import { PHONE_QUERY, useMediaQuery } from '../core/use-media-query';
import { showContextMenu } from '../export/export-actions';
import { DropTarget } from '../open/DropTarget';
import { OrganizeSurface } from '../pages/OrganizeSurface';
import { ReadingLayers } from '../reading/ReadingLayers';
import { PrintDialogHost } from '../results/ResultsSurfaces';
import type { ResultsActions } from '../results/results-actions';
import { useSave, viewerRef } from '../save/save-store';
import { CANVAS_ID, focusCanvas } from './canvas-focus';
import { LeftPanelSurface, type LeftPanelSurfaceProps } from './LeftPanelSurface';
import { NoticeRow, type NoticeRowProps } from './NoticeRow';
import { SidePanel, type SidePanelProps } from './SidePanel';
import { StatusBar } from './StatusBar';
import { useShell } from './shell-store';
import { TaskRow } from './TaskRow';
import { ToolRow } from './ToolRow';
import { ToolStrip, type ToolStripProps } from './ToolStrip';
import { TopBar, type TopBarProps } from './TopBar';
import { ViewerArea, type ViewerAreaProps } from './ViewerArea';
import { PageButton } from './ViewMenu';

export interface EditorSurfaceProps {
  readonly session: SessionStore;
  readonly tier: DeviceTier;
  readonly t: Translator;
  readonly commands: readonly Command[];
  /** Starts a tool (`useShellCommands`). */
  readonly runTool: (commandId: string) => void;
  readonly dialogContext: SidePanelProps['dialogContext'];
  readonly bar: TopBarProps['actions'];
  readonly notices: NoticeRowProps['actions'];
  readonly dock: LeftPanelSurfaceProps['actions'];
  readonly viewer: ViewerAreaProps['actions'];
  readonly right: SidePanelProps['actions'];
  readonly strip: ToolStripProps['actions'];
  readonly results: Pick<ResultsActions, 'readForPrint' | 'printProduced'>;
}

export function EditorSurface({
  session,
  tier,
  t,
  commands,
  runTool,
  dialogContext,
  bar,
  notices,
  dock,
  viewer,
  right,
  strip,
  results,
}: EditorSurfaceProps) {
  const { locale } = useLocale();
  const handle = useSave((state) => state.viewer);
  const currentPage = useSave((state) => state.currentPage);
  const organizing = useShell((state) => state.task === 'pages');
  const phone = useMediaQuery(PHONE_QUERY);
  // The start screen took the focus with it; the pages of a document have it as soon as they are there.
  // A new version of the same document leaves it alone: the control that made it takes it back.
  const shownTab = useRef<string | null>(null);
  useEffect(() => {
    const id = session.active?.id ?? null;
    if (handle === null || id === shownTab.current) return;
    shownTab.current = id;
    if (document.activeElement === document.body) focusCanvas();
  }, [handle, session]);
  const tasks = <TaskRow t={t} />;
  const tools = <ToolRow t={t} commands={commands} runTool={runTool} />;
  return (
    <div className="flex h-full flex-col">
      <button
        type="button"
        onClick={focusCanvas}
        className="fixed start-2 top-2 z-50 flex h-pdf-control -translate-y-16 items-center rounded-pdf-control border border-pdf-control-line bg-kumo-elevated px-3 text-sm font-medium text-kumo-default focus:translate-y-0 focus:shadow-pdf-overlay"
      >
        {t('shell.skipToDocument')}
      </button>
      <TopBar session={session} tier={tier} t={t} commands={commands} actions={bar} />
      {/* The tab order follows what is on screen: on the phone the tools and the tasks are below the page. */}
      {phone ? null : (
        <>
          {tasks}
          {tools}
        </>
      )}
      <NoticeRow session={session} tier={tier} t={t} actions={notices} />
      <div className="flex min-h-0 flex-1">
        <main id={CANVAS_ID} tabIndex={-1} className="relative flex min-h-0 min-w-0 flex-1 outline-none">
          {/* The organiser covers these; under it they keep their place and take no focus. */}
          <div inert={organizing} className="flex min-w-0 flex-1">
            <LeftPanelSurface session={session} tier={tier} t={t} actions={dock} />
            {/* biome-ignore lint/a11y/noStaticElementInteractions: context menu listener on the document canvas container */}
            <div
              className="relative isolate min-h-0 min-w-80 flex-1 overflow-hidden max-phone:min-w-0"
              onContextMenu={showContextMenu}
            >
              <ViewerArea session={session} tier={tier} t={t} actions={viewer} />
              <PageButton session={session} tier={tier} t={t} commands={commands} />
              <ReadingLayers
                t={t}
                locale={locale}
                viewer={handle}
                viewerRef={viewerRef}
                pageNumber={currentPage}
                read={right.currentBytes}
              />
            </div>
          </div>
          <OrganizeSurface session={session} tier={tier} t={t} actions={dock} />
          <DropTarget t={t} />
        </main>
        <SidePanel session={session} tier={tier} t={t} dialogContext={dialogContext} actions={right} />
      </div>
      <ToolStrip session={session} tier={tier} t={t} actions={strip} />
      {phone ? (
        <>
          {tools}
          {tasks}
        </>
      ) : null}
      <StatusBar session={session} tier={tier} t={t} commands={commands} />
      <PrintDialogHost t={t} viewer={handle} read={results.readForPrint} onProduced={results.printProduced} />
    </div>
  );
}
