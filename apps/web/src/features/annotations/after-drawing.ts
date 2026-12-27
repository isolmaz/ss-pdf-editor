/**
 * What a finished mark leaves on screen: the one rule for every tool that draws. The tool stays armed, so
 * the next mark needs no trip to the tool row, and the mark is selected when moving or resizing it is the
 * likely next step. Placing a picture or a signature and drawing a link area are one gesture each; they end
 * in `select` where they are placed.
 */

import type { AnnotationKind } from 'pdf-core';
import type { CanvasToolId } from 'pdf-ui/tools';

/**
 * - `draw`: the tool goes on with nothing selected.
 * - `adjust`: the tool goes on; the mark is selected, and a press on it moves or resizes it. A click on
 *   another mark selects that one; a drag draws.
 * - `write`: the tool is put away and the words of the mark are asked for.
 */
type AfterDrawing = 'draw' | 'adjust' | 'write';

const AFTER_DRAWING: Readonly<Record<AnnotationKind, AfterDrawing>> = {
  highlight: 'draw',
  underline: 'draw',
  strikeout: 'draw',
  squiggly: 'draw',
  // Handwriting is many strokes, and each starts on or beside the one before.
  ink: 'draw',
  shapes: 'adjust',
  freetext: 'adjust',
  // The click that ends the typing must not leave a second note.
  note: 'write',
};

export function afterDrawing(kind: AnnotationKind): AfterDrawing {
  return AFTER_DRAWING[kind];
}

/** Whether a press on a selected mark is the mark's while `tool` is armed. */
export function adjustsSelection(tool: CanvasToolId): boolean {
  return tool in AFTER_DRAWING && AFTER_DRAWING[tool as AnnotationKind] === 'adjust';
}
