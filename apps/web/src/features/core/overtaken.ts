import { type SessionStore, type SessionTab, workingBytesKey } from 'pdf-model';
import { ToolError } from 'pdf-shared';

/** Whether a write into `tab` failed only because of a step that left the document's bytes as they were. */
export function overtaken(error: unknown, store: SessionStore, tab: SessionTab): boolean {
  if (!(error instanceof ToolError) || error.code !== 'document-changed') return false;
  const now = store.getSnapshot().tabs.find((item) => item.id === tab.id);
  return (
    now !== undefined && now.working.id !== tab.working.id && workingBytesKey(now) === workingBytesKey(tab)
  );
}
