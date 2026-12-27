/** The document canvas: the viewer, every mark layer drawn over its pages. */

import type { PdfDocumentHandle } from 'pdf-core/engines/pdfjs-handle';
import type { LinkTargetRect } from 'pdf-core/ops/link-edit';
import type { SessionStore } from 'pdf-model';
import type { DeviceTier, Translator } from 'pdf-shared';
import {
  type CanvasToolId,
  type LinkClick,
  type LinkTarget,
  MarkInteractionLayer,
  markAt,
  markTargetKey,
  overSelection,
  type StampPlacement,
} from 'pdf-ui/tools';
import { AnnotationLayer, type AnnotationTool } from 'pdf-ui/ui';
import { PdfViewerPane, type ViewerApi } from 'pdf-ui/viewer';
import { Suspense, useCallback } from 'react';
import { adjustsSelection, afterDrawing } from '../annotations/after-drawing';
import { useAnnotationMarks } from '../annotations/annotation-marks';
import { styledToolOf } from '../annotations/annotation-style';
import { useAnnotationAuthor, useToolStyle } from '../annotations/annotations-store';
import { openText } from '../annotations/open-text';
import { keepOpenText, openTextOf } from '../annotations/open-text-boxes';
import { selectTool, useCore } from '../core/core-store';
import { FieldCandidateHost } from '../forms/FormsSurface';
import { useExistingAnnotations } from '../forms/forms-store';
import { currentMarkTargets, useMarks } from '../marks/marks-store';
import { useVisibleMarks } from '../marks/overlays';
import { RedactionMarkLayer } from '../marks/RedactionSurfaces';
import type { MarkActions } from '../marks/use-mark-actions';
import { MeasureOverlay } from '../measure/MeasureOverlay';
import { ReadingOrderLayer } from '../reading/ReadingOrderLayer';
import { currentPageChanged, layoutChanged, useSave, zoomChanged } from '../save/save-store';
import { findReported } from '../search/find-store';
import { openNote } from '../selection/selection-actions';
import {
  clearMarkSelection,
  offerLink,
  selectedMarkKeys,
  selectMarks,
  useSelection,
} from '../selection/selection-store';
import { TextToolSurface } from '../selection/TextToolSurface';
import { StampPlacementHost } from '../stamps/StampSurface';
import { focusCanvas, focusTools } from './canvas-focus';
import { describeLink } from './LinkActions';
import { showSelectedMarks } from './right-panel';
import { LayerBoundary } from './SurfaceBoundaries';
import type { ShellActions } from './shell-actions';
import { useShell } from './shell-store';
import { useEditState } from './use-edit-state';

/**
 * The canonical tool → the overlay's creation gesture. Selection belongs to the common
 * interaction layer. Every annotation creator stays controlled by the shell; arming pdf.js's
 * separate editors would repaint the base canvas and introduce a second selection and history owner.
 */
const ANNOTATION_LAYER_TOOLS: Readonly<Partial<Record<CanvasToolId, AnnotationTool>>> = {
  highlight: 'highlight',
  underline: 'underline',
  strikeout: 'strikeout',
  squiggly: 'squiggly',
  ink: 'ink',
  shapes: 'shapes',
  note: 'note',
  link: 'link',
  freetext: 'freetext',
};

export interface ViewerAreaProps {
  readonly session: SessionStore;
  readonly tier: DeviceTier;
  readonly t: Translator;
  readonly actions: Pick<ShellActions, 'openDialog'> & {
    readonly transformTargets: MarkActions['transformTargets'];
    readonly onReady: (api: ViewerApi | null) => void;
    readonly onDocumentReleased: (handle: PdfDocumentHandle) => void;
    readonly onModifiedChange: () => void;
    readonly onPlaceStamp: (placement: StampPlacement) => void;
    readonly onResizeMark: (key: string, rect: readonly [number, number, number, number]) => void;
    /** The link tool dragged a region: it is held for the dialog that asks where it should point. */
    readonly onLinkRegion: (region: LinkTargetRect) => void;
  };
}

export function ViewerArea({ session, tier, t, actions }: ViewerAreaProps) {
  const { activeTab, activeHandle, canEdit, locked, viewingOnly } = useEditState(session, tier);
  const canvasTool = useCore((state) => state.canvasTool);
  const shape = useCore((state) => state.shape);
  const readingOrder = useShell((state) => state.rightPanel.command === 'tools.accessibility');
  const viewer = useSave((state) => state.viewer);
  const currentPage = useSave((state) => state.currentPage);
  // The overlays follow the pages' layout, which they can only be placed on once the viewer is there:
  // a layout the viewer reports before it has handed back its API has nothing to redraw.
  // The revision is a value the overlays depend on, handed to every layer that reads the pages'
  // geometry as it renders: the compiler keeps an overlay's element while its props are the
  // same, and the viewer object it holds is the same across layouts.
  const layout = useSave((state) => (state.viewer === null ? 0 : state.layoutRevision));
  const selectedKeys = useSelection((state) => state.selectedKeys);
  const markTargets = useMarks((state) => state.targets);
  const visibleMarks = useVisibleMarks(activeTab);
  const existingAnnotations = useExistingAnnotations(activeTab);
  const { setAnnotations } = useAnnotationMarks(session);
  const author = useAnnotationAuthor();
  const { color, opacity, thickness, fontSize } = useToolStyle(styledToolOf(canvasTool));
  const measureStyle = useToolStyle('measure');
  const annotationLayerTool = ANNOTATION_LAYER_TOOLS[canvasTool] ?? null;
  /** Text is written inside a drawn shape, so the text tool reaches the marks that are text and no others. */
  const isReached = (key: string) =>
    canvasTool !== 'freetext' ||
    visibleMarks.annotations.some(
      (mark) => mark.kind === 'freetext' && markTargetKey('annotation', mark.id, mark.pageIndex) === key,
    ) ||
    existingAnnotations?.some(
      (item) => item.subtype === 'FreeText' && markTargetKey('existing', item.id, item.pageIndex) === key,
    ) === true;
  const adjusts = adjustsSelection(canvasTool) && selectedKeys.every(isReached);
  const markMode = canvasTool === 'select' ? 'select' : adjusts ? 'adjust' : null;
  const describe = useCallback((target: LinkTarget, click: LinkClick) => describeLink(t, target, click), [t]);
  if (activeHandle === null) return null;
  const isLink = (key: string) =>
    existingAnnotations?.some(
      (item) => item.subtype === 'Link' && markTargetKey('existing', item.id, item.pageIndex) === key,
    ) === true;
  return (
    <PdfViewerPane
      document={activeHandle}
      documentKey={activeTab?.id}
      t={t}
      handTool={canvasTool === 'hand'}
      formsLocked={locked || viewingOnly}
      onReady={actions.onReady}
      onDocumentReleased={actions.onDocumentReleased}
      onCurrentPageChange={currentPageChanged}
      onScaleChange={zoomChanged}
      onModifiedChange={actions.onModifiedChange}
      onLayoutChange={layoutChanged}
      onFindReport={findReported}
      onLeave={focusTools}
      // The mark layers live inside the viewer's scroll content, so the browser
      // scrolls them with the pages; outside it they would be re-placed only on the next render
      // and slide over the text while the reader scrolls.
      overlay={
        viewer === null || activeTab === null ? null : (
          <>
            {/* A protected tab is read-only: no area can be marked on it. */}
            <RedactionMarkLayer
              t={t}
              viewer={viewer}
              session={session}
              enabled={!locked && !viewingOnly}
              suspended={!canEdit}
            />
            {/* Measurements remain visible after switching to selection. Only creation
                  and the settings follow the armed tool, not the marks themselves. */}
            <LayerBoundary t={t}>
              <MeasureOverlay
                t={t}
                session={session}
                viewer={viewer}
                layout={layout}
                marks={visibleMarks.measures}
                canEdit={canEdit}
                color={measureStyle.color}
                opacity={measureStyle.opacity}
                thickness={measureStyle.thickness}
                author={author}
              />
            </LayerBoundary>
            {/* The visual layer survives transient edit locks. Only its creator is
                  suspended: unmounting the marks during a checkpoint would make them flash. */}
            <AnnotationLayer
              t={t}
              viewer={viewer}
              currentPage={currentPage}
              layout={layout}
              tool={annotationLayerTool}
              suspended={!canEdit}
              openText={openText}
              openTextKeeper={{
                documentId: activeTab.id,
                read: () => openTextOf(activeTab.id),
                keep: (box) => keepOpenText(activeTab.id, box),
              }}
              marks={visibleMarks.annotations}
              color={color}
              opacity={opacity}
              thickness={thickness}
              author={author}
              shape={shape}
              textColor={color}
              fontSize={fontSize}
              onCreate={(mark) => {
                setAnnotations((marks) => [...marks, mark]);
                session.setDirty(activeTab.id, true);
                const next = afterDrawing(mark.kind);
                if (next === 'write') openNote(mark);
                else if (next === 'adjust') {
                  selectMarks([markTargetKey('annotation', mark.id, mark.pageIndex)]);
                }
              }}
              onStart={clearMarkSelection}
              isTaken={(clientX, clientY) =>
                adjusts && overSelection(viewer, currentMarkTargets(), selectedMarkKeys(), clientX, clientY)
              }
              onPick={(clientX, clientY) => {
                if (!adjustsSelection(canvasTool)) return false;
                const drawn = currentMarkTargets().filter(
                  (target) => target.family === 'annotation' && isReached(target.key),
                );
                const mark = markAt(viewer, drawn, clientX, clientY);
                if (mark === undefined) return false;
                selectMarks([mark.key]);
                focusCanvas();
                return true;
              }}
              onRegion={(region) => {
                // The rectangle is already in the writer's own space; the dialog
                // only asks where it should point.
                selectTool('select');
                actions.onLinkRegion(region);
                actions.openDialog('link-add');
              }}
            />
            {/* The common layer: one identity space, one hit test, one selection across
                  every mark family — the session's annotations, its measurements, its
                  redaction intents and the annotations the file already carries. It is
                  mounted whenever the viewer is, with `mode={null}` when no tool of its
                  own is armed, because a layer that unmounted would drop the selection
                  chrome with it. */}
            <MarkInteractionLayer
              viewer={viewer}
              layout={layout}
              mode={markMode}
              targets={markTargets}
              selectedKeys={selectedKeys}
              // Saved marks become editable only when their current inventory
              // is ready; unread does not mean the PDF contains no annotations.
              disabled={!canEdit || existingAnnotations === null}
              onSelectionChange={(keys) => {
                selectMarks(keys);
                // The arrow keys and Delete are the selection's now, not the control's used before.
                if (keys.length > 0) focusCanvas();
                // A click on a link asks where it leads.
                const [key] = keys;
                if (keys.length === 1 && key !== undefined && isLink(key)) showSelectedMarks();
              }}
              onMove={(keys, dx, dy) => void actions.transformTargets(keys, { dx, dy, rotation: 0 })}
              onResize={actions.onResizeMark}
              resizeLabel={t('stamp.resize')}
              onLinkOffer={(key) => {
                offerLink(key);
                showSelectedMarks();
              }}
              followsLinks={canvasTool === 'hand'}
              describeLink={describe}
            />
            <StampPlacementHost viewer={viewer} canEdit={canEdit} t={t} onPlace={actions.onPlaceStamp} />
            <FieldCandidateHost t={t} tab={activeTab} viewer={viewer} layout={layout} canEdit={canEdit} />
            <LayerBoundary t={t}>
              <TextToolSurface
                session={session}
                viewer={viewer}
                layout={layout}
                currentPage={currentPage}
                t={t}
              />
            </LayerBoundary>
            {/* The accessibility panel's numbered reading-order boxes. */}
            {readingOrder ? (
              <LayerBoundary t={t}>
                <Suspense fallback={null}>
                  <ReadingOrderLayer t={t} viewer={viewer} layout={layout} />
                </Suspense>
              </LayerBoundary>
            ) : null}
          </>
        )
      }
    />
  );
}
