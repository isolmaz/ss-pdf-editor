import type { PanelSteps } from 'pdf-ui/panels';
import { createStore, useStore } from '../store';

/** The steps of the open panel whose edits are not applied, or `null`. */
export const panelStepsStore = createStore<{ readonly steps: PanelSteps | null }>({ steps: null });

export function panelStepsChanged(steps: PanelSteps | null): void {
  panelStepsStore.set({ steps });
}

export function useOpenPanelSteps(): PanelSteps | null {
  return useStore(panelStepsStore, (state) => state.steps);
}

/**
 * Take a step of the open panel. `false` leaves the press to the document: while the panel has
 * edits that are not applied, a step of the document would drop them.
 */
export function stepPanel(direction: 'undo' | 'redo'): boolean {
  const { steps } = panelStepsStore.get();
  const step = steps?.[direction] ?? null;
  step?.();
  return step !== null || steps?.pending === true;
}
