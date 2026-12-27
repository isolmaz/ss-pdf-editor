/**
 * The drawing under a redaction mark: lines, filled shapes, clip paths, shadings, soft masks and
 * patterns.
 *
 * MuPDF's `applyRedactions` can only keep or drop a whole path. Dropping every path a mark touches
 * takes the rest of a table, or the background of the page, along with one line; keeping it leaves
 * drawn content (outlined letters, a signature) under the mark. So the engine erases text and image
 * pixels, and this pass, run on the content the engine has rewritten, cuts the paths itself: what
 * lies outside the marks is drawn as before, and no coordinate of what lay under one is left.
 *
 *  - A filled path is split into its parts left, right, below and above of the mark, all in one path
 *    with one paint operator, so the parts meet without a seam. A stroked path loses the pieces that
 *    would put ink under the mark, half the line width included. A clip path is cut like a fill,
 *    but only when one of its edges runs under a mark: a clip around the mark says nothing.
 *    A thick line therefore ends up to half its width before the mark.
 *  - A shading is painted through a clip that leaves the marks out.
 *  - The group of a soft mask is content of its own that the engine does not edit: it is drawn on a
 *    temporary page, redacted there with the same marks, and put back as a copy.
 *  - A tiling pattern is repeated, so nothing in its cell lies in one place. A shape painted with a
 *    pattern that holds a picture and is only partly under a mark is reported (`pictureLeft`), as is one
 *    with a drawing that shows whole nowhere else, and a mesh shading, whose stream is a picture too.
 *  - A pattern or soft mask nothing paints with any more leaves the page's resources, or the file
 *    would still hold it.
 *
 * The content is MuPDF's own output here: every operator has its operands and its resource, a paint
 * operator has a path, `q` and `Q` match, and the forms are copies made for this page and this place,
 * so they are edited in place. Each starts from the default graphics state (`redact-state.ts`).
 */

import type { PDFDocument, PDFObject, Rect } from 'mupdf';
import { readName, readNumbers } from '../engines/mupdf-write';
import {
  concatMatrix,
  IDENTITY,
  type Instruction,
  type Matrix,
  nameToken,
  readInstructions,
  transformPoint,
} from './accessibility';
import { PATH_CONSTRUCTION } from './content-scan';
import { streamBytes } from './redact-leaks';
import { dictionaryUnder, keysOf } from './sanitize-graph';

type Point = readonly [number, number];

/** A subpath in the page's user space, its curves as short lines. */
interface Line {
  readonly points: readonly Point[];
  readonly closed: boolean;
}

/** How far a line that stands for a curve may lie from it, in points. */
const FLATNESS = 0.01;

/** Closer than this to the edge of a mark is on the edge. */
const EDGE = 1e-6;

/** What ends a path: the fill operator it stands for (`''` for none), and whether it strokes and closes. */
interface PathPaint {
  readonly fill: string;
  readonly stroke: boolean;
  readonly close: boolean;
}

const PAINT: Readonly<Record<string, PathPaint>> = {
  n: { fill: '', stroke: false, close: false },
  f: { fill: 'f', stroke: false, close: false },
  F: { fill: 'f', stroke: false, close: false },
  'f*': { fill: 'f*', stroke: false, close: false },
  S: { fill: '', stroke: true, close: false },
  s: { fill: '', stroke: true, close: true },
  B: { fill: 'f', stroke: true, close: false },
  'B*': { fill: 'f*', stroke: true, close: false },
  b: { fill: 'f', stroke: true, close: true },
  'b*': { fill: 'f*', stroke: true, close: true },
};

/** Text and stencil images: painted with the colour in force. */
const PAINT_WITH_COLOUR: ReadonlySet<string> = new Set(['Tj', 'TJ', "'", '"', 'BI']);
const FILL_COLOUR: ReadonlySet<string> = new Set(['cs', 'sc', 'scn', 'g', 'rg', 'k']);
const STROKE_COLOUR: ReadonlySet<string> = new Set(['CS', 'SC', 'SCN', 'G', 'RG', 'K']);

/** The state of text a form starts with; MuPDF writes the page's next to its text, not at the form. */
const TEXT_DEFAULTS: Readonly<Record<string, number>> = { Tc: 0, Tw: 0, Tz: 100, Ts: 0, Tr: 0 };

const encoder = new TextEncoder();

const overlaps = (box: Rect, other: Rect): boolean =>
  box[0] < other[2] - EDGE &&
  box[2] > other[0] + EDGE &&
  box[1] < other[3] - EDGE &&
  box[3] > other[1] + EDGE;

const grown = (box: Rect, by: number): Rect => [box[0] - by, box[1] - by, box[2] + by, box[3] + by];

const intersection = (box: Rect, other: Rect): Rect => [
  Math.max(box[0], other[0]),
  Math.max(box[1], other[1]),
  Math.min(box[2], other[2]),
  Math.min(box[3], other[3]),
];

function boxOf(points: readonly Point[]): Rect {
  const box: Rect = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of points) {
    box[0] = Math.min(box[0], x);
    box[1] = Math.min(box[1], y);
    box[2] = Math.max(box[2], x);
    box[3] = Math.max(box[3], y);
  }
  return box;
}

export const cornersOf = ([x0, y0, x1, y1]: Rect): Point[] => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
];

function mapped(matrix: Matrix, x: number, y: number): Point {
  const point = transformPoint(matrix, x, y);
  return [point.x, point.y];
}

const mappedBox = (matrix: Matrix, box: Rect): Rect =>
  boxOf(cornersOf(box).map(([x, y]) => mapped(matrix, x, y)));

export function inverted([a, b, c, d, e, f]: Matrix): Matrix | null {
  const det = a * d - b * c;
  if (det === 0) return null;
  return [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det];
}

/** A `/Matrix` entry; the identity when there is none. */
export function matrixOf(owner: PDFObject): Matrix {
  const values = readNumbers(owner.get('Matrix'));
  return values.length === 6 ? (values as unknown as Matrix) : IDENTITY;
}

/** The corners of the `/BBox` of a form placed by `place`, in user space; none for a form without one. */
function boxPoints(form: PDFObject, place: Matrix): Point[] {
  const box = readNumbers(form.get('BBox'));
  return box.length === 4 ? cornersOf(box as unknown as Rect).map(([x, y]) => mapped(place, x, y)) : [];
}

/** The box around them, or `null`. */
function boxUnder(form: PDFObject, place: Matrix): Rect | null {
  const points = boxPoints(form, place);
  return points.length === 0 ? null : boxOf(points);
}

const numbersIn = (instruction: Instruction): number[] =>
  instruction.operands.map((operand) => (operand as { readonly number: number }).number);

/** The name an instruction ends its operands with (`/P1 scn`, `/GS1 gs`, `/Fm1 Do`), or `null`. */
function nameIn(instruction: Instruction): string | null {
  const operand = instruction.operands.at(-1);
  return operand?.kind === 'name' ? operand.name : null;
}

/** The points of a Bézier curve after its first one: its control points alone when a hull is enough. */
function curve(p0: Point, p1: Point, p2: Point, p3: Point, hull: boolean): Point[] {
  if (hull) return [p1, p2, p3];
  const bend = Math.max(
    Math.hypot(p0[0] - 2 * p1[0] + p2[0], p0[1] - 2 * p1[1] + p2[1]),
    Math.hypot(p1[0] - 2 * p2[0] + p3[0], p1[1] - 2 * p2[1] + p3[1]),
  );
  const steps = Math.max(1, Math.ceil(Math.sqrt((0.75 * bend) / FLATNESS)));
  return Array.from({ length: steps }, (_, index): Point => {
    const t = (index + 1) / steps;
    const u = 1 - t;
    const at = (axis: 0 | 1): number =>
      u * u * u * p0[axis] + 3 * u * u * t * p1[axis] + 3 * u * t * t * p2[axis] + t * t * t * p3[axis];
    return [at(0), at(1)];
  });
}

/**
 * The subpaths a run of path-construction instructions draws, in user space. With `hull` a curve is
 * its control points, which is all a bounding box needs.
 */
function linesOf(instructions: readonly Instruction[], ctm: Matrix, hull: boolean): Line[] {
  const lines: { points: Point[]; closed: boolean }[] = [];
  let open: Point[] | null = null;
  let start: Point = [0, 0];
  let current: Point = [0, 0];
  const begin = (at: Point): Point[] => {
    const points = [at];
    lines.push({ points, closed: false });
    start = at;
    current = at;
    return points;
  };
  for (const instruction of instructions) {
    const values = numbersIn(instruction);
    const at = (index: number): Point => mapped(ctm, values[index] as number, values[index + 1] as number);
    switch (instruction.operator) {
      case 'm':
        open = begin(at(0));
        break;
      case 're': {
        const [x, y, w, h] = values as [number, number, number, number];
        lines.push({
          points: cornersOf([x, y, x + w, y + h]).map(([px, py]) => mapped(ctm, px, py)),
          closed: true,
        });
        start = at(0);
        current = start;
        open = null;
        break;
      }
      case 'h':
        (lines.at(-1) as { closed: boolean }).closed = true;
        current = start;
        open = null;
        break;
      case 'l':
      case 'c':
      case 'v':
      case 'y': {
        // A segment right after a closed subpath starts a new one at the point that one started at.
        open ??= begin(start);
        const end = at(values.length - 2);
        if (instruction.operator === 'l') open.push(end);
        else {
          const first = instruction.operator === 'v' ? current : at(0);
          const second = instruction.operator === 'y' ? end : at(values.length - 4);
          open.push(...curve(current, first, second, end, hull));
        }
        current = end;
        break;
      }
    }
  }
  return lines;
}

/** The part of a polygon on one side of the line `x = limit` or `y = limit` (`sign` 1: below it). */
function halfOf(points: readonly Point[], axis: 0 | 1, limit: number, sign: 1 | -1): Point[] {
  const kept: Point[] = [];
  points.forEach((point, index) => {
    const before = points.at(index - 1) as Point;
    const side = (limit - point[axis]) * sign;
    const sideBefore = (limit - before[axis]) * sign;
    if ((side > 0 && sideBefore < 0) || (side < 0 && sideBefore > 0)) {
      const t = sideBefore / (sideBefore - side);
      const other = axis === 0 ? 1 : 0;
      const across = before[other] + t * (point[other] - before[other]);
      kept.push(axis === 0 ? [limit, across] : [across, limit]);
    }
    if (side >= 0) kept.push(point);
  });
  return kept;
}

/** A polygon without the part under `mark`: what is left, right, below and above of it. */
function polygonOutside(points: readonly Point[], [x0, y0, x1, y1]: Rect): Point[][] {
  const middle = halfOf(halfOf(points, 0, x0, -1), 0, x1, 1);
  return [
    halfOf(points, 0, x0, 1),
    halfOf(points, 0, x1, -1),
    halfOf(middle, 1, y0, 1),
    halfOf(middle, 1, y1, -1),
  ].filter((part) => part.length > 2);
}

/** Whether a polygon covers any of `mark`. */
export function polygonUnder(points: readonly Point[], [x0, y0, x1, y1]: Rect): boolean {
  const inside = halfOf(halfOf(halfOf(halfOf(points, 0, x0, -1), 0, x1, 1), 1, y0, -1), 1, y1, 1);
  const box = boxOf(inside);
  return box[2] - box[0] > EDGE && box[3] - box[1] > EDGE;
}

/** The stretch of the segment `from`–`to` inside `mark`, as two shares of its length, or `null`. */
function stretchUnder(from: Point, to: Point, mark: Rect): readonly [number, number] | null {
  let first = 0;
  let last = 1;
  for (const axis of [0, 1] as const) {
    const delta = to[axis] - from[axis];
    const low = mark[axis] + EDGE - from[axis];
    const high = (mark[axis + 2] as number) - EDGE - from[axis];
    if (delta === 0) {
      if (low > 0 || high < 0) return null;
      continue;
    }
    first = Math.max(first, Math.min(low / delta, high / delta));
    last = Math.min(last, Math.max(low / delta, high / delta));
  }
  return first < last ? [first, last] : null;
}

/** The segments of a subpath, the closing one included. */
function segmentsOf(line: Line): (readonly [Point, Point])[] {
  const points = line.closed ? [...line.points, line.points[0] as Point] : line.points;
  return points.slice(1).map((point, index) => [points[index] as Point, point] as const);
}

/** A stroked subpath without the stretches under `mark`; the subpath itself when there are none. */
function lineOutside(line: Line, mark: Rect): readonly Line[] {
  const between = ([from, to]: readonly [Point, Point], t: number): Point => [
    from[0] + t * (to[0] - from[0]),
    from[1] + t * (to[1] - from[1]),
  ];
  let piece: Point[] = [line.points[0] as Point];
  const pieces = [piece];
  let cut = false;
  for (const segment of segmentsOf(line)) {
    const under = stretchUnder(segment[0], segment[1], mark);
    if (under === null) {
      piece.push(segment[1]);
      continue;
    }
    cut = true;
    if (under[0] > 0) piece.push(between(segment, under[0]));
    piece = under[1] < 1 ? [between(segment, under[1]), segment[1]] : [];
    pieces.push(piece);
  }
  if (!cut) return [line];
  // A closed subpath starts somewhere on its outline: the last piece runs on into the first one.
  if (line.closed) pieces[0] = [...piece, ...(pieces[0] as Point[]).slice(piece.length > 0 ? 1 : 0)];
  const open = line.closed ? pieces.slice(0, -1) : pieces;
  return open.filter((points) => points.length > 1).map((points) => ({ points, closed: false }));
}

/** A number as a content stream writes it: no exponent, no trailing zeros. */
export const digits = (value: number): string => value.toFixed(9).replace(/\.?0+$/, '');

interface GraphicsState {
  ctm: Matrix;
  /** The box of the clip in force, in user space, and the paths that make it up. */
  clip: Rect;
  clipPaths: readonly Area[];
  lineWidth: number;
  /** The patterns that fill and stroke, and the graphics state whose soft mask is in force, by name. */
  fill: string | null;
  stroke: string | null;
  mask: string | null;
  /** The operators that set the state of text to something else than its default. */
  text: ReadonlySet<string>;
}

/** A replacement for the bytes `start`–`end` of a content stream. */
interface Edit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

function applyEdits(content: Uint8Array, edits: readonly Edit[]): Uint8Array {
  const parts: Uint8Array[] = [];
  let at = 0;
  for (const edit of [...edits].sort((left, right) => left.start - right.start)) {
    parts.push(content.subarray(at, edit.start), encoder.encode(edit.text));
    at = edit.end;
  }
  parts.push(content.subarray(at));
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/** What the pass did to one page. */
export interface ArtErasure {
  /** A line, a shape, a clip or a shading lay under a mark. */
  touched: boolean;
  /** Something the pass cannot take apart still holds what lay under a mark. */
  pictureLeft: boolean;
}

/** Shading types 4 to 7 are meshes: a stream of points and colours, as good as a picture. */
function isMesh(shading: PDFObject | null): boolean {
  const type = shading?.get('ShadingType');
  return type?.isNumber() === true && type.asNumber() >= 4;
}

/** Whether a pattern is a cell that repeats, not a colour gradient. */
const isTiling = (pattern: PDFObject): boolean => {
  const type = pattern.get('PatternType');
  return type.isNumber() && type.asNumber() === 1;
};

/** Whether a tiling pattern, a shading pattern or a form holds an image or a mesh, however deep. */
function holdsPicture(entry: PDFObject, seen: Set<number>): boolean {
  if (isMesh(dictionaryUnder(entry, 'Shading'))) return true;
  if (!entry.isStream()) return false;
  const number = entry.asIndirect();
  if (seen.has(number)) return false;
  seen.add(number);
  if (readName(entry.get('Subtype')) === 'Image') return true;
  // Content this reader cannot delimit may hold an inline image it cannot see.
  const instructions = readInstructions(streamBytes(entry));
  let found = instructions === null || instructions.some((instruction) => instruction.operator === 'BI');
  const resources = dictionaryUnder(entry, 'Resources');
  for (const group of ['XObject', 'Pattern']) {
    dictionaryUnder(resources, group)?.forEach((child) => {
      found ||= holdsPicture(child, seen);
    });
  }
  dictionaryUnder(resources, 'Shading')?.forEach((child) => {
    found ||= isMesh(child);
  });
  return found;
}

/** A filled shape or a clip, worked out only when a pattern under a mark asks for it. */
type Area = () => readonly Line[];

/** Cells looked at along each side of a shape: enough to find one that shows, few for fine hatching. */
const CELLS_PER_SIDE = 64;

/** Whether all of `box` lies in one part of `area`, clear of its outline. */
function fullyIn(area: readonly Line[], box: Rect): boolean {
  const outline = area.flatMap((line) => segmentsOf({ ...line, closed: true }));
  if (outline.some(([from, to]) => stretchUnder(from, to, box) !== null)) return false;
  // No outline runs through the box: a part covers all of it or none. In two parts at once it can be a hole.
  return area.filter((line) => polygonUnder(line.points, box)).length === 1;
}

/**
 * Whether a tiling pattern shows a whole cell away from the marks, in every one of `areas` (the shape
 * and the clips it is painted through). The drawing in the cell is then on the page to be seen, and
 * says nothing about what lay under a mark. Otherwise the mark may have covered the one place that
 * showed it, and the cell would keep it.
 */
function showsElsewhere(
  pattern: PDFObject,
  base: Matrix,
  areas: readonly Area[],
  marks: readonly Rect[],
): boolean {
  const place = concatMatrix(matrixOf(pattern), base);
  const back = inverted(place);
  const cell = readNumbers(pattern.get('BBox'));
  const steps = [pattern.get('XStep').asNumber(), pattern.get('YStep').asNumber()] as const;
  if (back === null || cell.length !== 4 || steps[0] === 0 || steps[1] === 0) return false;
  const outlines = areas.map((area) => area());
  const [x0, y0, x1, y1] = boxOf(cornersOf(cell as unknown as Rect));
  const shape = mappedBox(back, boxOf((outlines[0] as readonly Line[]).flatMap((line) => line.points)));
  /** The offsets along one axis at which a cell fits in the shape's box. */
  const offsets = (from: number, to: number, step: number): number[] => {
    const size = Math.abs(step);
    const first = Math.ceil(from / size);
    const count = Math.floor(to / size) - first + 1;
    const stride = Math.max(1, Math.ceil(count / CELLS_PER_SIDE));
    const looked = Math.max(0, Math.ceil(count / stride));
    return Array.from({ length: looked }, (_, at) => (first + at * stride) * size);
  };
  const down = offsets(shape[1] - y0, shape[3] - y1, steps[1]);
  return offsets(shape[0] - x0, shape[2] - x1, steps[0]).some((x) =>
    down.some((y) => {
      const box = mappedBox(place, [x0 + x, y0 + y, x1 + x, y1 + y]);
      return !marks.some((mark) => overlaps(box, mark)) && outlines.every((outline) => fullyIn(outline, box));
    }),
  );
}

/** `source` as a new dictionary without the entries `keys`. */
export function copyWithout(doc: PDFDocument, source: PDFObject, ...keys: readonly string[]): PDFObject {
  const copy = doc.newDictionary();
  source.forEach((value, name) => {
    if (!keys.includes(String(name))) copy.put(name, value);
  });
  return copy;
}

/** A copy of the form `group`, drawn under `ctm`, redacted with the marks of the page. */
export type RedactGroup = (group: PDFObject, ctm: Matrix) => PDFObject;

/**
 * Take what lies under `marks` (boxes in PDF user space) out of the drawing of a page the engine has
 * already redacted. `visible` is the page's box, `redactGroup` the way back into the whole redaction
 * for the group of a soft mask.
 */
export function eraseArt(
  doc: PDFDocument,
  page: PDFObject,
  marks: readonly Rect[],
  visible: Rect,
  redactGroup: RedactGroup,
): ArtErasure {
  const result: ArtErasure = { touched: false, pictureLeft: false };
  const underMark = (box: Rect): boolean => marks.some((mark) => overlaps(box, mark));

  /** The state to use instead of `state` when its soft mask reaches under a mark; `null` when it does not. */
  const redactedState = (state: PDFObject, mask: PDFObject, ctm: Matrix): PDFObject | null => {
    const group = mask.get('G');
    if (!group.isStream()) return null;
    const box = boxUnder(group, concatMatrix(matrixOf(group), ctm));
    if (box !== null && !underMark(box)) return null;
    const ownMask = copyWithout(doc, mask, 'G');
    ownMask.put('G', redactGroup(group, ctm));
    const own = copyWithout(doc, state, 'SMask');
    own.put('SMask', ownMask);
    return own;
  };

  /** One content stream, the resources it draws from, and where: the bytes to write instead, or `null`. */
  const eraseStream = (
    content: Uint8Array,
    owner: PDFObject,
    base: Matrix,
    clip: Rect,
    clipPaths: readonly Area[],
  ): Uint8Array | null => {
    const instructions = readInstructions(content);
    if (instructions === null) {
      result.pictureLeft = true;
      return null;
    }
    const resources = dictionaryUnder(owner, 'Resources');
    // The engine drops an operator whose resource is missing: a name in the content is always there.
    const resource = (group: string, name: string): PDFObject =>
      (dictionaryUnder(resources, group) as PDFObject).get(name);
    const edits: Edit[] = [];
    const usedPatterns = new Set<string>();
    const usedMasks = new Set<string>();
    const selections: { readonly pattern: string; readonly instruction: Instruction }[] = [];
    let state: GraphicsState = {
      ctm: base,
      clip,
      clipPaths,
      lineWidth: 1,
      fill: null,
      stroke: null,
      mask: null,
      text: new Set(),
    };
    const stack: GraphicsState[] = [];
    let pathStart = -1;
    let clipRule: string | null = null;

    const replace = (first: Instruction, last: Instruction, text: string): void => {
      edits.push({ start: first.start, end: last.end, text });
    };
    const selectPattern = (instruction: Instruction): string | null => {
      const pattern = /^scn$/i.test(instruction.operator) ? nameIn(instruction) : null;
      if (pattern !== null) selections.push({ pattern, instruction });
      return pattern;
    };
    /** Something is painted, with these patterns and through the mask in force. */
    const painted = (...patterns: readonly (string | null)[]): void => {
      for (const pattern of patterns) if (pattern !== null) usedPatterns.add(pattern);
      if (state.mask !== null) usedMasks.add(state.mask);
    };
    const pathText = (lines: readonly Line[], paint: string): string => {
      const inverse = inverted(state.ctm);
      if (lines.length === 0 || inverse === null) return '';
      const at = ([x, y]: Point): string => mapped(inverse, x, y).map(digits).join(' ');
      const drawn = lines.map(({ points, closed }) => {
        const [first, ...rest] = points as [Point, ...Point[]];
        return `${at(first)} m ${rest.map((point) => `${at(point)} l `).join('')}${closed ? 'h ' : ''}`;
      });
      return `${drawn.join('')}${paint} `;
    };
    const outside = (lines: readonly Line[]): Line[] =>
      marks
        .reduce<readonly (readonly Point[])[]>(
          (parts, mark) =>
            parts.flatMap((part) => (overlaps(boxOf(part), mark) ? polygonOutside(part, mark) : [part])),
          lines.map((line) => line.points),
        )
        .map((points) => ({ points, closed: true }));
    /** A shape is painted with `pattern` and part of it lay under a mark; `null` is a stroke's shape. */
    const checkPattern = (pattern: string | null, shape: Area | null): void => {
      if (pattern === null) return;
      const entry = resource('Pattern', pattern);
      const shown = (): boolean =>
        shape !== null && showsElsewhere(entry, base, [shape, ...state.clipPaths], marks);
      if (holdsPicture(entry, new Set()) || (isTiling(entry) && !shown())) result.pictureLeft = true;
    };

    const paintPath = (paint: PathPaint, index: number): void => {
      const from = pathStart;
      const run = instructions.slice(from, index);
      const rule = clipRule;
      pathStart = -1;
      clipRule = null;
      const { ctm } = state;
      const scale = Math.max(Math.hypot(ctm[0], ctm[1]), Math.hypot(ctm[2], ctm[3]));
      const half = paint.stroke ? (state.lineWidth * scale) / 2 : 0;
      const box = boxOf(linesOf(run, ctm, true).flatMap((line) => line.points));
      let fillLeft = paint.fill !== '';
      let strokeLeft = paint.stroke;
      if (underMark(grown(box, half))) {
        const lines = linesOf(run, ctm, false);
        const last = lines.at(-1) as Line;
        if (paint.close) lines[lines.length - 1] = { ...last, closed: true };
        const strokeMarks = marks.map((mark) => grown(mark, half));
        const crosses = (line: Line, against: readonly Rect[]): boolean =>
          segmentsOf(line).some(([a, b]) => against.some((mark) => stretchUnder(a, b, mark) !== null));
        const filled =
          fillLeft && lines.some((line) => marks.some((mark) => polygonUnder(line.points, mark)));
        const stroked = strokeLeft && lines.some((line) => crosses(line, strokeMarks));
        const clipped = rule !== null && lines.some((line) => crosses({ ...line, closed: true }, marks));
        if (filled || stroked || clipped) {
          result.touched = true;
          const fill = fillLeft ? pathText(outside(lines), paint.fill) : '';
          const stroke = strokeLeft
            ? pathText(
                strokeMarks.reduce<readonly Line[]>(
                  (parts, mark) => parts.flatMap((part) => lineOutside(part, mark)),
                  lines,
                ),
                'S',
              )
            : '';
          fillLeft = fill !== '';
          strokeLeft = stroke !== '';
          if (filled && fillLeft) checkPattern(state.fill, () => lines);
          if (stroked && strokeLeft) checkPattern(state.stroke, null);
          // A clip that lay wholly under a mark leaves nothing to draw in.
          const clipPath =
            rule === null ? '' : pathText(outside(lines), `${rule} n`) || `0 0 0 0 re ${rule} n `;
          replace(
            instructions[from] as Instruction,
            instructions[index] as Instruction,
            `${fill}${stroke}${clipPath}`.trimEnd(),
          );
        }
      }
      if (fillLeft || strokeLeft) painted(fillLeft ? state.fill : null, strokeLeft ? state.stroke : null);
      if (rule !== null) {
        state.clip = intersection(state.clip, box);
        state.clipPaths = [...state.clipPaths, () => linesOf(run, ctm, false)];
      }
    };

    const paintShading = (instruction: Instruction): void => {
      painted();
      if (!underMark(state.clip)) return;
      const name = nameIn(instruction) as string;
      result.touched = true;
      if (isMesh(resource('Shading', name))) result.pictureLeft = true;
      const around = pathText(outside([{ points: cornersOf(state.clip), closed: true }]), 'W n');
      replace(instruction, instruction, around === '' ? '' : `q ${around}${nameToken(name)} sh Q`);
    };

    const useState = (instruction: Instruction): void => {
      const name = nameIn(instruction) as string;
      const entry = resource('ExtGState', name);
      if (entry.get('SMask').isNull()) return;
      const mask = dictionaryUnder(entry, 'SMask');
      state.mask = mask === null ? null : name;
      const redacted = mask === null ? null : redactedState(entry, mask, state.ctm);
      if (redacted === null) return;
      // The same state can be set again under another matrix: each use gets a mask of its own.
      state.mask = `${name}-${instruction.start}`;
      (dictionaryUnder(resources, 'ExtGState') as PDFObject).put(state.mask, redacted);
      replace(instruction, instruction, `${nameToken(state.mask)} gs`);
    };

    const drawObject = (instruction: Instruction): void => {
      const entry = resource('XObject', nameIn(instruction) as string);
      // A stencil image is painted with the fill colour; a form starts by setting its own (`settleForms`).
      painted(entry.get('ImageMask').isNull() ? null : state.fill);
      if (readName(entry.get('Subtype')) !== 'Form') return;
      const place = concatMatrix(matrixOf(entry), state.ctm);
      const box = boxUnder(entry, place);
      const inner = box === null ? state.clip : intersection(state.clip, box);
      const edge: Area = () => [{ points: boxPoints(entry, place), closed: true }];
      const paths = box === null ? state.clipPaths : [...state.clipPaths, edge];
      const erased = eraseStream(streamBytes(entry), entry, place, inner, paths);
      if (erased !== null) entry.writeStream(erased);
      if (state.text.size === 0) return;
      const resets = [...state.text].map((operator) => `${TEXT_DEFAULTS[operator]} ${operator} `).join('');
      const name = nameToken(nameIn(instruction) as string);
      replace(instruction, instruction, `q ${resets}${name} Do Q`);
    };

    for (const [index, instruction] of instructions.entries()) {
      const { operator } = instruction;
      const paint = PAINT[operator];
      if (paint !== undefined) paintPath(paint, index);
      else if (PATH_CONSTRUCTION.has(operator)) pathStart = pathStart < 0 ? index : pathStart;
      else if (PAINT_WITH_COLOUR.has(operator)) painted(state.fill, state.stroke);
      else if (FILL_COLOUR.has(operator)) state.fill = selectPattern(instruction);
      else if (STROKE_COLOUR.has(operator)) state.stroke = selectPattern(instruction);
      else if (operator === 'q') stack.push({ ...state });
      else if (operator === 'Q') state = stack.pop() as GraphicsState;
      else if (operator === 'cm') {
        state.ctm = concatMatrix(numbersIn(instruction) as unknown as Matrix, state.ctm);
      } else if (operator === 'w') state.lineWidth = numbersIn(instruction)[0] as number;
      else if (operator === 'W' || operator === 'W*') clipRule = operator;
      else if (operator in TEXT_DEFAULTS) {
        const text = new Set(state.text);
        if (numbersIn(instruction)[0] === TEXT_DEFAULTS[operator]) text.delete(operator);
        else text.add(operator);
        state.text = text;
      } else if (operator === 'gs') useState(instruction);
      else if (operator === 'sh') paintShading(instruction);
      else if (operator === 'Do') drawObject(instruction);
    }

    // A pattern nothing is painted with goes, and the instructions that select it.
    const patterns = dictionaryUnder(resources, 'Pattern');
    for (const { pattern, instruction } of selections) {
      if (usedPatterns.has(pattern)) continue;
      replace(instruction, instruction, '');
      patterns?.delete(pattern);
    }
    // A graphics state nothing is painted under can still set other parameters: only its mask goes.
    const states = dictionaryUnder(resources, 'ExtGState');
    for (const name of states === null ? [] : keysOf(states)) {
      const entry = resource('ExtGState', name);
      if (usedMasks.has(name) || dictionaryUnder(entry, 'SMask') === null) continue;
      states?.put(name, copyWithout(doc, entry, 'SMask'));
    }
    return edits.length === 0 ? null : applyEdits(content, edits);
  };

  // The engine leaves a page exactly one content stream, its own.
  const contents = page.get('Contents');
  const erased = eraseStream(streamBytes(contents), page, IDENTITY, visible, [
    () => [{ points: cornersOf(visible), closed: true }],
  ]);
  if (erased !== null) contents.writeStream(erased);
  return result;
}
