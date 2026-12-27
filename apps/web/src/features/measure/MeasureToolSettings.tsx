import type { Translator } from 'pdf-shared';
import { lazy } from 'react';
import { DialogBoundary } from '../shell/SurfaceBoundaries';
import {
  armMeasure,
  setMeasureGrid,
  setMeasureScale,
  setMeasureSnapGrid,
  setMeasureSnapPoints,
  setMeasureSpacing,
  stopMeasure,
  useMeasure,
} from './measure-store';

/** The settings arrive with the tool: the ruler geometry is not first-paint code. */
const MeasureSettings = lazy(async () => {
  const module = await import('pdf-ui');
  return { default: module.MeasureSettings };
});

export interface MeasureToolSettingsProps {
  readonly t: Translator;
  /**
   * The ruler's own annotation style (colour, opacity, thickness); the author a mark carries is
   * the settings dialog's one global value.
   */
  readonly color: string;
  readonly onColor: (color: string) => void;
  readonly opacity: number;
  readonly onOpacity: (opacity: number) => void;
  readonly thickness: number;
  readonly onThickness: (thickness: number) => void;
}

/**
 * The measuring tool's settings, wired to the measure store: the live reading re-renders them and
 * not the panel around them.
 */
export function MeasureToolSettings({
  t,
  color,
  onColor,
  opacity,
  onOpacity,
  thickness,
  onThickness,
}: MeasureToolSettingsProps) {
  const mode = useMeasure((state) => state.subMode);
  const scale = useMeasure((state) => state.scale);
  const grid = useMeasure((state) => state.grid);
  const spacing = useMeasure((state) => state.spacing);
  const snapGrid = useMeasure((state) => state.snapGrid);
  const snapPoints = useMeasure((state) => state.snapPoints);
  const reading = useMeasure((state) => state.reading);
  return (
    <DialogBoundary t={t} onClose={stopMeasure}>
      <MeasureSettings
        t={t}
        mode={mode}
        onMode={armMeasure}
        scale={scale}
        onScale={setMeasureScale}
        grid={grid}
        onGrid={setMeasureGrid}
        gridSpacing={spacing}
        onGridSpacing={setMeasureSpacing}
        snapGrid={snapGrid}
        onSnapGrid={setMeasureSnapGrid}
        snapPoints={snapPoints}
        onSnapPoints={setMeasureSnapPoints}
        color={color}
        onColor={onColor}
        opacity={opacity}
        onOpacity={onOpacity}
        thickness={thickness}
        onThickness={onThickness}
        reading={reading}
      />
    </DialogBoundary>
  );
}
