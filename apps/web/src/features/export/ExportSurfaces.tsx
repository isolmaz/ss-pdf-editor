/** The canvas context menu, wired to the export store: it acts on the pointer's place in the document. */

import type { RedactRect } from 'pdf-core/ops/redact';
import type { Translator } from 'pdf-shared';
import { selectionBoxes } from 'pdf-ui/tools';
import { ContextMenu } from 'pdf-ui/ui';
import type { ViewerApi } from 'pdf-ui/viewer';
import type { MarkedRedaction } from '../../annotation-interaction';
import type { PageAction } from '../../operations';
import { selectTool } from '../core/core-store';
import type { OverlayChange } from '../core/overlays';
import { useSave } from '../save/save-store';
import { startCanvasTool } from '../shell/shell-store';
import { closeContextMenu, useExport } from './export-store';

/**
 * The browser's text selection as pending redaction areas, one per selected line, in
 * the redaction writer's own space. The words the user selected are exactly the words
 * the areas cover, so "select, right-click, Redact" marks what was selected instead of
 * only arming a tool that then waits for a drag.
 */
function selectionRedactAreas(viewer: ViewerApi): readonly RedactRect[] {
  return selectionBoxes(viewer).flatMap((selection) =>
    selection.boxes.map((box) => ({ pageIndex: selection.pageIndex, space: 'app-v1' as const, rect: box })),
  );
}

export interface ContextMenuHostProps {
  readonly t: Translator;
  readonly canEdit: boolean;
  /** The viewer API, read when an entry is chosen. */
  readonly viewer: { readonly current: ViewerApi | null };
  /** Change the active tab's pending redaction marks. */
  readonly setRedactionMarks: (change: OverlayChange<readonly MarkedRedaction[]>) => void;
  readonly onPageAction: (action: PageAction) => void;
}

/** Mounted only while the store holds a menu to show. */
export function ContextMenuHost({
  t,
  canEdit,
  viewer,
  setRedactionMarks,
  onPageAction,
}: ContextMenuHostProps) {
  const contextMenu = useExport((state) => state.contextMenu);
  const currentPage = useSave((state) => state.currentPage);
  if (contextMenu === null) return null;
  // "This page" is the one the menu was opened on, whatever pages are selected in the page list.
  const pages = [contextMenu.pageIndex ?? currentPage];
  return (
    <ContextMenu
      x={contextMenu.x}
      y={contextMenu.y}
      t={t}
      hasSelection={contextMenu.hasSelection}
      selectedText={contextMenu.selectedText}
      canEdit={canEdit}
      onHighlight={() => selectTool('highlight')}
      onUnderline={() => selectTool('underline')}
      onStrikeout={() => selectTool('strikeout')}
      onCopy={() => {
        if (contextMenu.selectedText) void navigator.clipboard.writeText(contextMenu.selectedText);
      }}
      onRedact={() => {
        // The selected words become pending redaction areas at once; the tool stays
        // armed so its settings offer the explicit Apply.
        const viewerNow = viewer.current;
        if (viewerNow !== null) {
          const areas = selectionRedactAreas(viewerNow);
          if (areas.length > 0) {
            setRedactionMarks((marks) => [
              ...marks,
              ...areas.map((mark) => ({ id: crypto.randomUUID(), mark })),
            ]);
            window.getSelection()?.removeAllRanges();
          }
        }
        startCanvasTool('redact');
      }}
      onAddNote={() => startCanvasTool('note')}
      onRotateRight={() => onPageAction({ kind: 'rotate', direction: 'right', pages })}
      onRotateLeft={() => onPageAction({ kind: 'rotate', direction: 'left', pages })}
      onDeletePage={() => onPageAction({ kind: 'delete', pages })}
      onAddText={() => startCanvasTool('freetext')}
      onEditText={() => startCanvasTool('text')}
      onDrawInk={() => startCanvasTool('ink')}
      onFitWidth={() => viewer.current?.setZoom('page-width')}
      onClose={closeContextMenu}
    />
  );
}
