/**
 * What the shell shows while documents are being opened: the start screen, the file being read, the
 * files that did not open, the password question, which tabs were opened with a password, the pages ticked in
 * the page panel, and the tool a start-screen pick is waiting to run. None of it is document
 * data — it belongs to the window, so a tab switch leaves it alone. Only the ticked pages go with
 * the document they are pages of (`followPageSelection`).
 */

import type { SessionStore } from 'pdf-model';
import type { ToastAction } from '../core/toast-store';
import { createStore, type Equality, useStore } from '../store';

/** A protected file waiting for its open password. */
export interface PasswordPrompt {
  readonly file: File;
  /** Kept so the retry opens the same file and in-place save still works. */
  readonly handle?: FileSystemFileHandle;
  /** The last password was refused. */
  readonly incorrect: boolean;
}

/** What there is to say about a file that opened: a warning, a note on how it was opened. */
export interface OpenNote {
  readonly name: string;
  readonly text: string;
  readonly action?: ToastAction;
}

/** A file that did not open. */
export interface OpenFailure {
  readonly name: string;
  /** Why, in the interface language. */
  readonly reason: string;
  /** The file itself when it is damaged and a repair may help. */
  readonly damaged?: File;
}

/** The file being opened now. */
export interface Opening {
  readonly name: string;
  readonly repairing: boolean;
  /** Gives it up; `null` once its document is on screen. */
  readonly cancel: (() => void) | null;
}

/** The files being opened: one at a time, a later one waiting for the one before it. */
export interface OpenQueue {
  /** Settles when the last file in the queue has been handled. */
  readonly tail: Promise<void>;
  readonly fileCount: number;
  readonly notes: readonly OpenNote[];
  readonly failures: readonly OpenFailure[];
}

export interface OpenState {
  /** The start screen covers the editor (it always does while no document is open). */
  readonly showHomeScreen: boolean;
  readonly opening: Opening | null;
  /** The files of the last open that failed, shown by the start screen until the next one. */
  readonly failures: readonly OpenFailure[];
  /** Files are being dragged over the window. */
  readonly dropping: boolean;
  /** A protected file waiting for its open password, and whether the last one was refused. */
  readonly passwordPrompt: PasswordPrompt | null;
  /** The protected files whose password is asked for after `passwordPrompt`'s, in order. */
  readonly waitingPrompts: readonly PasswordPrompt[];
  /** Counts the questions answered, so each question gets a fresh dialog. */
  readonly promptsAnswered: number;
  /** The open in progress, or `null` while no file is being opened. */
  readonly queue: OpenQueue | null;
  /** What the last open said when it ended with a password question: the answer's own note joins it. */
  readonly unanswered: Pick<OpenQueue, 'fileCount' | 'notes'> | null;
  /**
   * Tabs opened with a password, and that password — **in memory only**, never in a draft.
   * Such a tab is read-only: a protected file cannot be rewritten without dropping or
   * re-applying its protection, a decision the user makes with "create unlocked copy".
   */
  readonly lockedTabs: ReadonlyMap<string, string>;
  /** The pages ticked in the page panel, in document order of the user's gestures. */
  readonly selectedPages: readonly number[];
  /**
   * The command a start-screen tool promised to run once its document is open: the tool was
   * picked first and the file asked for after, so the command waits for the tab.
   */
  readonly pendingHomeCommand: string | null;
}

const NO_PAGES: readonly number[] = [];

export const initialOpenState = (): OpenState => ({
  showHomeScreen: true,
  opening: null,
  failures: [],
  dropping: false,
  passwordPrompt: null,
  waitingPrompts: [],
  promptsAnswered: 0,
  queue: null,
  unanswered: null,
  lockedTabs: new Map(),
  selectedPages: NO_PAGES,
  pendingHomeCommand: null,
});

export const openStore = createStore<OpenState>(initialOpenState());

/** The part of the open state a component reads (see `useStore` for the selector rules). */
export function useOpen<T>(selector: (state: OpenState) => T, equality?: Equality<T>): T {
  return useStore(openStore, selector, equality);
}

/** The start screen is shown again (the header's Home). */
export function showStartScreen(): void {
  openStore.set({ showHomeScreen: true });
}

/** A document is on screen: the start screen steps aside. */
export function hideStartScreen(): void {
  openStore.set({ showHomeScreen: false, failures: [] });
}

/** A file is being read. */
export function beginOpening(opening: Opening): void {
  openStore.set({ opening });
}

export function endOpening(): void {
  openStore.set({ opening: null });
}

/** These files did not open. */
export function openingFailed(failures: readonly OpenFailure[]): void {
  openStore.set({ failures });
}

/** Files entered (`true`) or left (`false`) the window in a drag. */
export function filesDragged(dropping: boolean): void {
  if (openStore.get().dropping !== dropping) openStore.set({ dropping });
}

/** Ask for `file`'s open password, after the questions already waiting; `incorrect` when the last one was refused. */
export function askPassword(prompt: PasswordPrompt): void {
  openStore.set((state) =>
    state.passwordPrompt === null
      ? { passwordPrompt: prompt }
      : { waitingPrompts: [...state.waitingPrompts, prompt] },
  );
}

/** The question on screen is answered or dismissed: the next one waiting takes its place. */
export function dismissPasswordPrompt(): void {
  openStore.set(({ waitingPrompts, promptsAnswered }) => ({
    passwordPrompt: waitingPrompts[0] ?? null,
    waitingPrompts: waitingPrompts.slice(1),
    promptsAnswered: promptsAnswered + 1,
  }));
}

/** `tabId` was opened with `password`: it stays read-only. */
export function lockTab(tabId: string, password: string): void {
  openStore.set((state) => ({ lockedTabs: new Map(state.lockedTabs).set(tabId, password) }));
}

/** `tabId` closed: the password it was opened with goes with it. */
export function lockedTabForgotten(tabId: string): void {
  openStore.set((state) => {
    if (!state.lockedTabs.has(tabId)) return {};
    const lockedTabs = new Map(state.lockedTabs);
    lockedTabs.delete(tabId);
    return { lockedTabs };
  });
}

/** The page panel's ticked pages. */
export function selectPages(pages: readonly number[]): void {
  openStore.set({ selectedPages: pages });
}

export function selectAllPages(pageCount: number): void {
  openStore.set({ selectedPages: Array.from({ length: pageCount }, (_page, index) => index) });
}

export function clearPageSelection(): void {
  openStore.set({ selectedPages: NO_PAGES });
}

/**
 * The ticked pages belong to the document in front: another one that comes there, on whichever way,
 * starts with none. Returns the stop function.
 */
export function followPageSelection(session: Pick<SessionStore, 'subscribe' | 'getSnapshot'>): () => void {
  let front = session.getSnapshot().activeId;
  return session.subscribe(() => {
    const { activeId } = session.getSnapshot();
    if (activeId === front) return;
    front = activeId;
    clearPageSelection();
  });
}

/**
 * The page selection as a handler reads it: always the current value, never the one a render
 * captured (a control rendered in an earlier commit holds that commit's closure).
 */
export const selectedPagesNow: { readonly current: readonly number[] } = {
  get current() {
    return openStore.get().selectedPages;
  },
};

/** A start-screen tool waits for the file that is about to be asked for. */
export function awaitHomeCommand(commandId: string): void {
  openStore.set({ pendingHomeCommand: commandId });
}

/** No document comes of the pick: the waiting tool must not run on a later one. */
export function dropHomeCommand(): void {
  openStore.set({ pendingHomeCommand: null });
}
