import { useEffect, useState } from 'react';

/**
 * The steps of a panel whose edits wait for its Apply button. A step of the document changes the
 * version those edits belong to and drops them, so the shell's Undo and Redo take these first.
 */
export interface PanelSteps {
  /** Edits wait to be applied: the document's own steps are held back. */
  readonly pending: boolean;
  /** `null` while there is no step to take, or while the edits are being applied. */
  readonly undo: (() => void) | null;
  readonly redo: (() => void) | null;
}

export interface PanelStepsOptions<T> {
  /** The steps are being applied: none is taken until that is over. */
  readonly busy: boolean;
  readonly onChange?: (steps: readonly T[]) => void;
  /** Told the steps whenever they change, and `null` once there are none or the panel closes. */
  readonly onSteps?: ((steps: PanelSteps | null) => void) | undefined;
}

export interface PanelStepList<T> {
  readonly steps: readonly T[];
  /** Replace the steps taken; what was undone before cannot be redone on top of them. */
  readonly take: (steps: readonly T[]) => void;
  readonly undo: () => void;
}

/** The steps the user takes in a panel, starting with `kept`, with those taken back held for Redo. */
export function usePanelSteps<T>(
  kept: () => readonly T[],
  { busy, onChange, onSteps }: PanelStepsOptions<T>,
): PanelStepList<T> {
  const [{ steps, undone }, setList] = useState(() => ({ steps: kept(), undone: [] as readonly T[] }));
  const change = (next: readonly T[], left: readonly T[]) => {
    setList({ steps: next, undone: left });
    onChange?.(next);
  };
  const undo = () => change(steps.slice(0, -1), [...undone, ...steps.slice(-1)]);
  const redo = () => change([...steps, ...undone.slice(-1)], undone.slice(0, -1));
  // biome-ignore lint/correctness/useExhaustiveDependencies: `undo` and `redo` are made of the steps listed.
  useEffect(() => {
    if (steps.length === 0 && undone.length === 0) onSteps?.(null);
    else
      onSteps?.({
        pending: steps.length > 0,
        undo: busy || steps.length === 0 ? null : undo,
        redo: busy || undone.length === 0 ? null : redo,
      });
  }, [steps, undone, busy, onSteps]);
  useEffect(() => () => onSteps?.(null), [onSteps]);
  return { steps, take: (next) => change(next, []), undo };
}
