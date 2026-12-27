import { type SessionStore, workingBytesKey } from 'pdf-model';
import type { Translator } from 'pdf-shared';
import { useEffect, useSyncExternalStore } from 'react';
import { useCore } from '../core/core-store';
import { applyLeftParagraph, followParagraph, leaveParagraph, openWaiting } from './text-edit-actions';
import {
  discardedForgotten,
  paragraphClosed,
  textToolStore,
  useTextTool,
  waitingOver,
} from './text-tool-store';

/**
 * Keep the paragraph being typed in with its document and its tool. It follows the session and not the
 * page, which is gone while another document opens: whichever way a document comes to the front, the
 * text of the one before goes into the one before. Within its document it follows the bytes.
 */
export function useOpenParagraph(session: SessionStore, t: Translator): void {
  const armed = useCore((state) => state.canvasTool === 'text');
  const applying = useTextTool((state) => state.applying);
  const { activeId, tabs } = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const editing = useTextTool((state) => state.edit?.version);
  const active = tabs.find((tab) => tab.id === activeId);
  const version = active === undefined ? undefined : workingBytesKey(active);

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
    else if (editing !== undefined && editing !== version) void followParagraph({ session, t });
    void openWaiting({ session, t });
  }, [activeId, version, editing, applying, session, t]);

  // Another tool keeps what was typed, as a click outside the paragraph does.
  useEffect(() => {
    if (armed) return;
    if (textToolStore.get().edit === null) paragraphClosed();
    else void applyLeftParagraph({ session, t });
  }, [armed, session, t]);
}
