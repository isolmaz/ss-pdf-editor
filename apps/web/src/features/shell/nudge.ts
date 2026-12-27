/** Moving the selected marks a little, from the arrow keys and from the panel's buttons. */

import { type NudgeDirection, pageStep } from 'pdf-ui/tools';
import { currentMarkTargets } from '../marks/marks-store';
import type { MarkActions } from '../marks/use-mark-actions';
import { currentViewer } from '../save/save-store';
import { selectedMarkKeys } from '../selection/selection-store';
import { shellStore } from './shell-store';

/** One nudge, in points. */
const STEP = 5;

const DIRECTIONS: Readonly<Record<NudgeDirection, readonly [right: number, down: number]>> = {
  left: [-STEP, 0],
  up: [0, -STEP],
  down: [0, STEP],
  right: [STEP, 0],
};

/**
 * Move the whole selection one step in the direction the reader sees, whatever the page's rotation.
 * `false` when nothing is selected, the page organiser covers the marks or they cannot be moved now.
 */
export function nudgeSelection(
  direction: NudgeDirection,
  transformTargets: MarkActions['transformTargets'],
): boolean {
  if (shellStore.get().task === 'pages') return false;
  const keys = selectedMarkKeys();
  const viewer = currentViewer();
  const first = currentMarkTargets().find((target) => keys.includes(target.key));
  if (viewer === null || first === undefined) return false;
  const step = pageStep(viewer, first.pageIndex, ...DIRECTIONS[direction]);
  return step !== null && transformTargets(keys, { ...step, rotation: 0 });
}
