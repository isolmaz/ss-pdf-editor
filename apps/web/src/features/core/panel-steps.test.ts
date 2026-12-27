import { beforeEach, describe, expect, it, vi } from 'vitest';
import { panelStepsChanged, stepPanel } from './panel-steps';

describe('stepPanel', () => {
  beforeEach(() => panelStepsChanged(null));

  it('leaves the press to the document while no panel has steps', () => {
    expect([stepPanel('undo'), stepPanel('redo')]).toEqual([false, false]);
  });

  it('takes the step of the panel in the direction asked for', () => {
    const undo = vi.fn();
    const redo = vi.fn();
    panelStepsChanged({ pending: true, undo, redo });
    expect(stepPanel('undo')).toBe(true);
    expect([undo.mock.calls.length, redo.mock.calls.length]).toEqual([1, 0]);
    expect(stepPanel('redo')).toBe(true);
    expect([undo.mock.calls.length, redo.mock.calls.length]).toEqual([1, 1]);
  });

  it('keeps the press from the document while edits wait, also where the panel has no such step', () => {
    panelStepsChanged({ pending: true, undo: null, redo: null });
    expect([stepPanel('undo'), stepPanel('redo')]).toEqual([true, true]);
  });

  it('undoes the document once every edit is taken back, and still redoes the panel', () => {
    const redo = vi.fn();
    panelStepsChanged({ pending: false, undo: null, redo });
    expect([stepPanel('undo'), stepPanel('redo')]).toEqual([false, true]);
    expect(redo).toHaveBeenCalledTimes(1);
  });
});
