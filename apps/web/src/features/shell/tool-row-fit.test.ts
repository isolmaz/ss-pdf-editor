/** Which tools the tool row shows for the room it has. */

import { describe, expect, it } from 'vitest';
import { shownTools } from './tool-row-fit';

const ROW = ['a', 'b', 'c', 'd'];
const buttons = new Map([
  ['a', 50],
  ['b', 50],
  ['c', 50],
  ['d', 50],
  ['wide', 90],
]);
const space = (width: number) => ({ width, gap: 10, buttons });
const NO_LIMIT = Number.POSITIVE_INFINITY;

describe('shownTools', () => {
  it('shows every tool that fits, counting the gaps between them', () => {
    expect(shownTools(ROW, null, NO_LIMIT, space(230))).toEqual(ROW);
    expect(shownTools(ROW, null, NO_LIMIT, space(229))).toEqual(['a', 'b', 'c']);
    expect(shownTools(ROW, null, NO_LIMIT, space(49))).toEqual([]);
  });

  it('shows no more than the limit of the layout, and all before the row is measured', () => {
    expect(shownTools(ROW, null, 3, space(1000))).toEqual(['a', 'b', 'c']);
    expect(shownTools(ROW, null, NO_LIMIT, null)).toEqual(ROW);
  });

  it('shows an active tool of "More" last, and takes out others only for its room', () => {
    expect(shownTools(ROW, 'wide', NO_LIMIT, space(330))).toEqual([...ROW, 'wide']);
    expect(shownTools(ROW, 'wide', NO_LIMIT, space(329))).toEqual(['a', 'b', 'c', 'wide']);
    expect(shownTools(ROW, 'wide', 3, space(1000))).toEqual(['a', 'b', 'wide']);
  });

  it('keeps the active tool in view when the row is too short for it, and in its place when not', () => {
    expect(shownTools(ROW, 'd', NO_LIMIT, space(170))).toEqual(['a', 'b', 'd']);
    expect(shownTools(ROW, 'b', NO_LIMIT, space(110))).toEqual(['a', 'b']);
  });
});
