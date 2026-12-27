/**
 * The one message at the bottom of the window. There are three kinds: a **change** the user can
 * take back, a **result**, and a **problem**. Every message is one sentence that says what happened,
 * and has at most one action; only a file that did not open offers two.
 *
 * A message takes the place of the one before it. A problem stays until the user closes it, and
 * what is said meanwhile waits behind it.
 */

import type { SessionStore, SessionTab } from 'pdf-model';
import { failureLine, isToolError, type ToolErrorCode, type Translator } from 'pdf-shared';
import { createStore, type Equality, useStore } from '../store';

/** The button of a message: what it says (in the interface language) and what it does. */
export interface ToastAction {
  readonly label: string;
  readonly run: () => void;
}

/** One step of one document's history: the step "Undo" takes back. */
export interface HistoryPlace {
  readonly tabId: string;
  readonly entryId: string;
}

export type Toast =
  | { readonly kind: 'change'; readonly text: string; readonly step: HistoryPlace | null }
  | { readonly kind: 'result' | 'problem'; readonly text: string; readonly actions: readonly ToastAction[] };

export interface ToastState {
  readonly toast: Toast | null;
  /** What is shown once the problem on screen is closed: further problems, then the last message. */
  readonly waiting: readonly Toast[];
}

export const initialToastState = (): ToastState => ({ toast: null, waiting: [] });

export const toastStore = createStore<ToastState>(initialToastState());

/** The part of the toast state a component reads (see `useStore` for the selector rules). */
export function useToast<T>(selector: (state: ToastState) => T, equality?: Equality<T>): T {
  return useStore(toastStore, selector, equality);
}

function show(next: Toast): void {
  toastStore.set(({ toast, waiting }) => {
    // A done line can carry the problem already (a file opened, its copy not stored): it stays, as a problem does.
    if (next.kind === 'problem' && toast?.kind === 'result' && toast.text.includes(next.text)) {
      return { toast: { ...toast, kind: 'problem' } };
    }
    if (toast?.kind !== 'problem') return { toast: next };
    // A failure that repeats on every change (a full store refusing a draft) is said once.
    const said = [toast, ...waiting].some((item) => item.kind === 'problem' && item.text.includes(next.text));
    if (next.kind === 'problem' && said) return {};
    return { waiting: [...waiting.filter((item) => item.kind === 'problem'), next] };
  });
}

/** The step Undo would take back in `tab` now. */
export function historyPlace(tab: SessionTab | null | undefined): HistoryPlace | null {
  const entry = tab?.journal.entries[tab.journal.cursor - 1];
  return tab == null || entry === undefined ? null : { tabId: tab.id, entryId: entry.id };
}

/**
 * Say that a document was changed, with "Undo". Call it **after** the change is in the history of
 * `tabId` (default: the document in front): Undo takes back the step that is the last one now, and
 * is offered only as long as it still is.
 */
export function showChange(text: string, session: SessionStore, tabId = session.active?.id): void {
  const tab = session.getSnapshot().tabs.find((item) => item.id === tabId);
  show({ kind: 'change', text, step: historyPlace(tab) });
}

/** Say what came of an action: a file downloaded, a setting saved, nothing to do. */
export function showResult(text: string, action?: ToastAction): void {
  show({ kind: 'result', text, actions: action === undefined ? [] : [action] });
}

/** Say what went wrong. It stays until it is closed. */
export function showProblem(text: string, ...actions: readonly ToastAction[]): void {
  show({ kind: 'problem', text, actions });
}

/** Say why `error` stopped an action. Work the user stopped did not fail (`stopOperation` speaks for it). */
export function showFailure(error: unknown, t: Translator, fallback?: ToolErrorCode): void {
  if (isToolError(error) && error.code === 'aborted') return;
  showProblem(failureLine(error, t, fallback));
}

/** Say it only when nothing is on screen: a message already showing wins over a footnote. */
export function showResultIfQuiet(text: string): void {
  if (toastStore.get().toast === null) showResult(text);
}

/** Add a sentence to the message on screen, which keeps its action, or say it alone. */
export function addToToast(text: string): void {
  const { toast } = toastStore.get();
  if (toast === null) showResult(text);
  else toastStore.set({ toast: { ...toast, text: `${toast.text} ${text}` } });
}

/** An action is tried again: what was said about the last attempt no longer holds. */
export function clearToasts(): void {
  toastStore.set(initialToastState());
}

/** Close the message; what waited behind it is shown next. */
export function closeToast(): void {
  toastStore.set(({ waiting }) => ({ toast: waiting[0] ?? null, waiting: waiting.slice(1) }));
}
