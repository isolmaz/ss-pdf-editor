/**
 * What is under way, for the bars: work that shows its progress nowhere else on screen. The open form
 * in the right panel shows its own.
 */

import type { SessionStore } from 'pdf-model';
import type { Translator } from 'pdf-shared';
import { ProgressView, type ProgressViewProps, useLasting } from 'pdf-ui/progress';
import type { ReactNode } from 'react';
import { useCore } from '../core/core-store';
import { stopOperation } from '../core/stop-operation';
import { useDialogs } from '../dialogs/dialogs-store';
import { useOpen } from '../open/open-store';
import { useResults } from '../results/results-store';
import { usePanelSubject, useRightPanelOpen } from './right-panel';

type Work = Omit<ProgressViewProps, 't' | 'inline'>;

function useWork(session: SessionStore, t: Translator): Work | null {
  const opening = useOpen((state) => state.opening);
  const formRun = useDialogs((state) => state.dialogRun);
  const panelOpen = useRightPanelOpen();
  const formShown = usePanelSubject()?.kind === 'operation' && panelOpen;
  const running = useCore((state) => state.operation !== null);
  const stopping = useCore((state) => state.stopping);
  const progress = useResults((state) => state.progress);
  if (opening !== null) {
    return {
      label: t(opening.repairing ? 'start.repairing' : 'start.opening', { name: opening.name }),
      stopping: false,
      onStop: opening.cancel,
      stopLabel: t('op.cancel'),
    };
  }
  if (formRun !== null) {
    return formShown
      ? null
      : { progress: formRun.progress, stopping: formRun.stopping, onStop: formRun.stop };
  }
  return running ? { progress, stopping, onStop: () => stopOperation(session, t) } : null;
}

/** The work under way as one line for a bar, once it has taken long enough to be worth showing. */
export function useRunningWork(session: SessionStore, t: Translator): ReactNode {
  const work = useWork(session, t);
  const lasting = useLasting(work !== null);
  return lasting && work !== null ? <ProgressView t={t} {...work} inline /> : null;
}
