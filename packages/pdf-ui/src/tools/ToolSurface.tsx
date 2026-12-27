/**
 * The reader's tool overlays (reading mode, magnifier, snapshot, presentation).
 * Their own import path for the same reason as the shell surface:
 * the root barrel is not reducible by a bundler.
 *
 * The mark tools live here too — `MarkInteractionLayer` plus the `MarkTarget`
 * contract it consumes, and `StampPlacementLayer`, the click that places a picture — because selection, the marquee and the move are one
 * surface shared by every mark family, and the shell codes against exactly this
 * import (`pdf-ui/tools`). `ToolSettings` is re-exported from the same path so
 * there is one specifier for a tool's controls and its surface.
 */

export { FieldCandidateLayer, type FieldCandidateLayerProps } from '../ops/FieldCandidateLayer';
export type { LinkClick, LinkDescription } from '../ops/link-labels';
export { type LinkTarget, readLinkTargets } from '../ops/link-target';
export {
  MarkInteractionLayer,
  type MarkInteractionLayerProps,
  type MarkInteractionMode,
} from '../ops/MarkInteractionLayer';
export {
  type MarkFamily,
  type MarkRect,
  type MarkTarget,
  markAt,
  markTargetKey,
  overSelection,
  pageStep,
} from '../ops/mark-interaction';
export {
  type StampPlacement,
  StampPlacementLayer,
  type StampPlacementLayerProps,
  type StampPlacementSource,
} from '../ops/StampPlacementLayer';
export { selectionBoxes, type TextSelection } from '../ops/selection-boxes';
export { ReadingPane, type ReadingPaneProps } from '../reading/ReadingPane';
export { Magnifier, type MagnifierProps } from './Magnifier';
export { SnapshotMenu, type SnapshotMenuProps } from './SnapshotMenu';
export {
  type CanvasShapeKind,
  type CanvasToolId,
  type NudgeDirection,
  SelectedMarks,
  type SelectedMarksProps,
  SettingsGroup,
  type StyledMarkTool,
  ToolSettings,
  type ToolSettingsProps,
} from './ToolSettings';
export { isPresenting, usePresentation } from './usePresentation';
