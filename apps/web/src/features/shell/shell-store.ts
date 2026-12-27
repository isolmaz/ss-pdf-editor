/**
 * The window's own surfaces: the task on screen, the two side panels, the tool library, the settings
 * dialog and the tab being renamed. None of it is document data.
 */

import type { SessionStore } from 'pdf-model';
import type { LeftPanelView } from 'pdf-ui/left-panel';
import type { CanvasToolId } from 'pdf-ui/tools';
import type { PlacedId, TaskId } from '../../task-table';
import type { ShortcutTool } from '../../useShortcuts';
import { coreStore, pressTool, selectTool } from '../core/core-store';
import { COMPACT_QUERY, matchesMedia, ONE_PANEL_QUERY } from '../core/use-media-query';
import { createStore, type Equality, useStore } from '../store';

export type { LeftPanelView };

/** What the right panel can show: a command's own surface, or one that no command opens. */
export type RightPanelId = PlacedId | 'download.compressed' | 'download.details';

export interface ShellState {
  /** The task whose tools are in the tool row. In `pages` the canvas is the page organiser. */
  readonly task: TaskId;
  /** The task left for `pages`: where opening a page from the organiser goes. */
  readonly taskBeforePages: TaskId;
  readonly leftPanel: { readonly open: boolean; readonly view: LeftPanelView };
  /** The panel tool that is open. The active canvas tool or a selected object shows the panel too. */
  readonly rightPanel: { readonly command: RightPanelId | null };
  /** The user closed the settings of the armed tool or of the selected marks; another subject brings them back. */
  readonly settingsClosed: boolean;
  /** The tool library is open. */
  readonly libraryOpen: boolean;
  /** What had the focus when the library opened: where the user is once it closes. */
  readonly libraryTrigger: HTMLElement | null;
  /** Language, theme, privacy and offline preferences — one dialog. */
  readonly settingsOpen: boolean;
  /** The tab whose name is being edited in the header, or `null`. */
  readonly renamingId: string | null;
}

type TaskState = Pick<ShellState, 'task' | 'taskBeforePages'>;

const FIRST_TASK: TaskState = { task: 'edit', taskBeforePages: 'edit' };

const LEFT_PANEL_KEY = 'pdf_editor_left_panel_v1';

/** Whether the left panel starts open: the user's last choice, else wherever both panels fit. */
function leftPanelStartsOpen(): boolean {
  // Over the page it is open only when it was asked for.
  if (matchesMedia(COMPACT_QUERY)) return false;
  try {
    const stored = globalThis.localStorage.getItem(LEFT_PANEL_KEY);
    if (stored !== null) return stored === 'open';
  } catch {
    // A disabled `localStorage` costs the preference, never the application.
  }
  return !matchesMedia(ONE_PANEL_QUERY);
}

function rememberLeftPanel(open: boolean): void {
  if (matchesMedia(COMPACT_QUERY)) return;
  try {
    globalThis.localStorage.setItem(LEFT_PANEL_KEY, open ? 'open' : 'closed');
  } catch {
    // The session keeps the choice in memory; only persistence is lost.
  }
}

export const initialShellState = (): ShellState => ({
  ...FIRST_TASK,
  leftPanel: { open: leftPanelStartsOpen(), view: 'pages' },
  rightPanel: { command: null },
  settingsClosed: false,
  libraryOpen: false,
  libraryTrigger: null,
  settingsOpen: false,
  renamingId: null,
});

export const shellStore = createStore<ShellState>(initialShellState());

/** The part of the shell state a component reads (see `useStore` for the selector rules). */
export function useShell<T>(selector: (state: ShellState) => T, equality?: Equality<T>): T {
  return useStore(shellStore, selector, equality);
}

/** The task each open document was left in. */
const documentTasks = new Map<string, TaskState>();
let activeDocument: string | null = null;

/** Show the tools of task `id`. Another task puts the active tool away and closes its panel. */
export function setTask(id: TaskId): void {
  const { task, taskBeforePages } = shellStore.get();
  if (task === id) return;
  showTask({ task: id, taskBeforePages: id === 'pages' ? task : taskBeforePages });
}

function showTask(next: TaskState): void {
  if (activeDocument !== null) documentTasks.set(activeDocument, next);
  selectTool('select');
  shellStore.set({ ...next, rightPanel: { command: null } });
}

/** Go from the page organiser, which covers the pages, back to the task it was opened from. */
export function leavePages(): void {
  const { task, taskBeforePages } = shellStore.get();
  if (task === 'pages') setTask(taskBeforePages);
}

/**
 * Keep the task in step with the document on screen: a document opens in `edit` and comes back in
 * the task it was left in. Returns the stop function.
 */
export function followDocumentTask(session: Pick<SessionStore, 'subscribe' | 'getSnapshot'>): () => void {
  const follow = () => {
    const { activeId, tabs } = session.getSnapshot();
    for (const id of documentTasks.keys()) {
      if (!tabs.some((tab) => tab.id === id)) documentTasks.delete(id);
    }
    if (activeId === activeDocument) return;
    activeDocument = activeId;
    showTask((activeId === null ? undefined : documentTasks.get(activeId)) ?? FIRST_TASK);
  };
  follow();
  const stop = session.subscribe(follow);
  return () => {
    stop();
    activeDocument = null;
    documentTasks.clear();
  };
}

/** The task of each canvas tool; selecting and panning belong to all of them. */
const TOOL_TASKS: Readonly<Record<Exclude<ShortcutTool, 'select' | 'hand'>, TaskId>> = {
  text: 'edit',
  freetext: 'edit',
  link: 'edit',
  markup: 'annotate',
  highlight: 'annotate',
  underline: 'annotate',
  strikeout: 'annotate',
  squiggly: 'annotate',
  ink: 'annotate',
  shapes: 'annotate',
  note: 'annotate',
  measure: 'annotate',
  redact: 'protect',
};

/**
 * Press a canvas tool by its letter: start it, or put it away when it is the active one. Its task
 * comes on screen with it, so the button of the active tool is always in view.
 */
export function pressToolLetter(tool: ShortcutTool): void {
  if (tool !== 'select' && tool !== 'hand') setTask(TOOL_TASKS[tool]);
  closeRightPanel();
  pressTool(tool);
}

/** Start a canvas tool from outside the tool row (the context menu), with its task on screen. */
export function startCanvasTool(tool: Exclude<CanvasToolId, 'select' | 'hand' | 'stamp'>): void {
  setTask(TOOL_TASKS[tool]);
  closeRightPanel();
  selectTool(tool);
}

/** Back to selecting: no tool active and no panel of one open. Whether there was anything to put away. */
export function putToolAway(): boolean {
  if (coreStore.get().canvasTool === 'select' && shellStore.get().rightPanel.command === null) return false;
  selectTool('select');
  closeRightPanel();
  return true;
}

/** Open the left panel, on `view` when one is named. The page organiser has none, so it is left. */
export function openLeftPanel(view?: LeftPanelView): void {
  leavePages();
  rememberLeftPanel(true);
  shellStore.set((state) => ({ leftPanel: { open: true, view: view ?? state.leftPanel.view } }));
}

/**
 * The window became compact, or wide again. Over the page the panel is open only when it was asked
 * for; beside the page it is as the user left it.
 */
export function compactLayoutChanged(): void {
  shellStore.set((state) => ({ leftPanel: { ...state.leftPanel, open: leftPanelStartsOpen() } }));
}

export function closeLeftPanel(): void {
  rememberLeftPanel(false);
  shellStore.set((state) => ({ leftPanel: { ...state.leftPanel, open: false } }));
}

export function toggleLeftPanel(): void {
  const { task, leftPanel } = shellStore.get();
  if (leftPanel.open && task !== 'pages') closeLeftPanel();
  else openLeftPanel();
}

/** Show the surface of `command` in the right panel. */
export function openRightPanel(command: RightPanelId): void {
  shellStore.set({ rightPanel: { command } });
}

export function closeRightPanel(): void {
  shellStore.set({ rightPanel: { command: null } });
}

/**
 * The right panel came on screen. Where only one panel fits beside the page it takes the place of
 * the left one, which comes back when the returned function says that the right panel has gone,
 * unless the user opened or closed it in between. Neither changes the choice the user is remembered by.
 */
export function rightPanelShown(): () => void {
  const { leftPanel } = shellStore.get();
  if (!leftPanel.open || !matchesMedia(ONE_PANEL_QUERY)) return () => {};
  const gaveWay = { ...leftPanel, open: false };
  shellStore.set({ leftPanel: gaveWay });
  return () => {
    // Over the page a panel is open only when it was asked for.
    if (shellStore.get().leftPanel === gaveWay && !matchesMedia(COMPACT_QUERY)) {
      shellStore.set({ leftPanel });
    }
  };
}

/**
 * Open the tool library. The armed tool is put away first, so that the tool chosen in it always
 * starts, also when it is the one that was armed.
 */
export function openLibrary(): void {
  // Opened over itself (its own shortcut), it keeps the place it was opened from.
  if (shellStore.get().libraryOpen) return;
  selectTool('select');
  shellStore.set({ libraryOpen: true, libraryTrigger: document.activeElement as HTMLElement });
}

export function closeLibrary(): void {
  shellStore.set({ libraryOpen: false });
}

export function openSettings(): void {
  shellStore.set({ settingsOpen: true });
}

export function closeSettings(): void {
  shellStore.set({ settingsOpen: false });
}

/** Start editing the name of tab `id` (`null` stops). */
export function renameTab(id: string | null): void {
  shellStore.set({ renamingId: id });
}
