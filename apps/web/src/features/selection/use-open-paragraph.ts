import type { SessionStore } from 'pdf-model';
import type { Translator } from 'pdf-shared';
import { useEffect, useSyncExternalStore } from 'react';
import { useCore } from '../core/core-store';
import { showProblem } from '../core/toast-store';
import { applyLeftParagraph, leaveParagraph, openWaiting } from './text-edit-actions';
import {
  discardedForgotten,
  isChanged,
  paragraphClosed,
  textToolStore,
  useTextTool,
  waitingOver,
} from './text-tool-store';

/**
 * Keep the paragraph being typed in with its document and its tool. It follows the session and not the
 * page, which is gone while another document opens: whichever way a document comes to the front, the
 * text of the one before goes into the one before.
 */
export function useOpenParagraph(session: SessionStore, t: Translator): void {
  const armed = useCore((state) => state.canvasTool === 'text');
  const applying = useTextTool((state) => state.applying);
  const { activeId, tabs } = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const workingId = tabs.find((tab) => tab.id === activeId)?.working.id;

  useEffect(() => {
    const { waiting, discarded } = textToolStore.get();
    const closed = (id: string) => !tabs.some((tab) => tab.id === id);
    Object.keys(waiting).filter(closed).forEach(waitingOver);
    Object.keys(discarded).filter(closed).forEach(discardedForgotten);
  }, [tabs]);

  useEffect(() => {
    if (applying) return;
    const { edit } = textToolStore.get();
    if (edit !== null && edit.tabId !== activeId) leaveParagraph({ session, t });
    else if (edit !== null && edit.workingId !== workingId) {
      paragraphClosed();
      if (isChanged(edit)) showProblem(t('op.runDropped'));
    }
    openWaiting({ session, t });
  }, [activeId, workingId, applying, session, t]);

  // Another tool keeps what was typed, as a click outside the paragraph does.
  useEffect(() => {
    if (armed) return;
    if (textToolStore.get().edit === null) paragraphClosed();
    else void applyLeftParagraph({ session, t });
  }, [armed, session, t]);
}
