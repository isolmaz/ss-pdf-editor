/**
 * The one message at the bottom of the window. There are three kinds: a **change** the user can
 * take back, a **result**, and a **problem**. Every message is one sentence that says what happened,
 * and has at most one action; only a file that did not open offers two.
 *
 * What was said last is on screen, so no message keeps another one, or its Undo, from being seen. A
 * problem stays until the user closes it: covered by a later message, it comes back after that one.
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
  | {
      readonly kind: 'result' | 'problem';
      readonly text: string;
      readonly actions: readonly ToastAction[];
      /** A problem that is a state: it is said as long as this answers `true`, whatever is tried meanwhile. */
      readonly holds?: () => boolean;
      /** The document (its tab) such a state is one of. It has one at a time; two can have the same name. */
      readonly tabId?: string;
    };

export interface ToastState {
  readonly toast: Toast | null;
  /** The problems later messages cover, the last one first. They come back when the message on screen goes. */
  readonly waiting: readonly Toast[];
}

export const initialToastState = (): ToastState => ({ toast: null, waiting: [] });

export const toastStore = createStore<ToastState>(initialToastState());

/** The part of the toast state a component reads (see `useStore` for the selector rules). */
export function useToast<T>(selector: (state: ToastState) => T, equality?: Equality<T>): T {
  return useStore(toastStore, selector, equality);
}

/** Whether what `item` says is true still, as far as it can tell. */
const stands = (item: Toast): boolean => item.kind === 'change' || item.holds?.() !== false;

const documentOf = (item: Toast): string | undefined => (item.kind === 'change' ? undefined : item.tabId);

/** Whether `item` says again what `other` says: the state of the same document, or the same words. */
function repeats(item: Toast, other: Toast): boolean {
  const tabId = documentOf(item);
  return tabId === documentOf(other) && (tabId !== undefined || item.text === other.text);
}

function show(next: Toast): void {
  toastStore.set(({ toast, waiting }) => {
    // A done line can carry the problem already (a file opened, its copy not stored): it stays, as a problem does.
    const ownAction = next.kind !== 'change' && next.actions.length > 0;
    if (next.kind === 'problem' && !ownAction && toast?.kind === 'result' && toast.text.includes(next.text)) {
      return { toast: { ...toast, kind: 'problem' } };
    }
    const problems = (toast?.kind === 'problem' ? [toast, ...waiting] : waiting).filter(stands);
    // A problem said again comes forward instead of standing there twice. The buttons are those of what is
    // said now: the same words can be about something else.
    const again =
      next.kind === 'problem' && !ownAction
        ? problems.find((item) => item.text.includes(next.text))
        : undefined;
    const shown = again ?? next;
    return { toast: shown, waiting: problems.filter((item) => item !== shown && !repeats(item, shown)) };
  });
}

/** Whether the problem `text` is on screen or covered: work that repeats by itself does not say it again. */
export function problemStands(text: string): boolean {
  const { toast, waiting } = toastStore.get();
  return [toast, ...waiting].some((item) => item?.kind === 'problem' && item.text.includes(text));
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

/** Say what is wrong in document `tabId` for as long as `holds` answers `true`. */
export function showStanding(
  tabId: string,
  text: string,
  holds: () => boolean,
  ...actions: readonly ToastAction[]
): void {
  show({ kind: 'problem', text, actions, holds, tabId });
}

function keep(kept: (item: Toast) => boolean): void {
  toastStore.set(({ toast, waiting }) => {
    const [first = null, ...rest] = [...(toast === null ? [] : [toast]), ...waiting].filter(kept);
    return { toast: first, waiting: rest };
  });
}

/** An action is tried again: what was said about the last attempt no longer holds. What is a state stays. */
export function clearToasts(): void {
  keep((item) => item.kind !== 'change' && item.holds?.() === true);
}

/** Something a message can be about has changed: those that no longer hold go. */
export function forgetSettled(): void {
  keep(stands);
}

/** What `text` says no longer holds: it leaves the screen, or does not come back to it. */
export function takeBackMessage(text: string): void {
  toastStore.set(({ toast, waiting }) => {
    const rest = waiting.filter((item) => item.text !== text);
    return toast?.text === text ? { toast: rest[0] ?? null, waiting: rest.slice(1) } : { waiting: rest };
  });
}

/** Close the message; the problem it covered comes back. */
export function closeToast(): void {
  toastStore.set(({ waiting }) => {
    const [first = null, ...rest] = waiting.filter(stands);
    return { toast: first, waiting: rest };
  });
}
