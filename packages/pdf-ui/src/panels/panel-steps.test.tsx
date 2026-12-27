// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { type PanelSteps, usePanelSteps } from './panel-steps';

it('starts with the steps the host kept, and hands back what is left of them after each step', () => {
  const kept = () => ['move', 'group'];
  const onChange = vi.fn();
  let offered: PanelSteps | null = null;
  const onSteps = (steps: PanelSteps | null) => {
    offered = steps;
  };
  const shell = () => offered as PanelSteps | null;
  const { result, rerender } = renderHook(({ busy }) => usePanelSteps(kept, { busy, onChange, onSteps }), {
    initialProps: { busy: false },
  });
  expect(result.current.steps).toEqual(['move', 'group']);
  expect(shell()?.pending).toBe(true);
  expect(onChange).not.toHaveBeenCalled();

  act(() => shell()?.undo?.());
  expect(onChange).toHaveBeenLastCalledWith(['move']);
  rerender({ busy: true });
  expect(shell()).toEqual({ pending: true, undo: null, redo: null });
  rerender({ busy: false });
  act(() => shell()?.redo?.());
  expect(onChange).toHaveBeenLastCalledWith(['move', 'group']);

  act(() => result.current.take([]));
  expect(onChange).toHaveBeenLastCalledWith([]);
  expect(shell()).toBeNull();
});
