/**
 * The state every feature of the shell shares: the busy gate, the armed
 * canvas tool, and the version counter that says an engine handle was swapped. (The tabs themselves are `SessionStore`'s — `pdf-model` owns
 * them and nothing here duplicates them; the engine handles are `handles.ts`.)
 *
 * **Components** read it with `useCore(selector)`. **Handlers** read it with
 * `coreStore.get()` or `isBusy()` at the moment they run — never from a value captured at
 * render, so no `busyRef` / `canvasToolRef` mirror is needed — and write it through the actions below, which are named for what the user did, not for the field
 * they happen to touch. A write that is one intent but several fields (arming the stamp tool
 * *with* its picture) is one action and one notification.
 */

import type { Translator } from 'pdf-shared';
import type { StampSource } from 'pdf-ui/dialog';
import type { CanvasShapeKind, CanvasToolId } from 'pdf-ui/tools';
import { createStore, type Equality, useStore } from '../store';
import { showResult } from './toast-store';
import { isMarkupTool, type MarkupTool } from './tools';
import { COMPACT_QUERY, matchesMedia } from './use-media-query';

export interface CoreState {
  /** An operation holds the document: every other gesture is refused until it settles. */
  readonly busy: boolean;
  /** An operation form is at work on the document, on screen or not: nothing else may change it. */
  readonly formRunning: boolean;
  /**
   * The controller of the operation holding the document ("Stop" aborts it); `null` when none
   * runs.
   */
  readonly operation: AbortController | null;
  /** The user stopped the running operation, and it has not let go of the document yet. */
  readonly stopping: boolean;
  /** Counts engine-handle swaps, so a component that reads a tab's handle re-renders on one. */
  readonly handleVersion: number;
  /**
   * **The one canvas tool.** Every surface that can arm or stop a tool writes this value and
   * nothing else — the tool row, its letters, the tool library, the right panel, the context menu, the
   * text/link/redaction routes and the engine's own mode reset. The id is the armed state;
   * nothing else is. The redaction and text tools are derived from it (`'redact'`, `'text'`).
   */
  readonly canvasTool: CanvasToolId;
  /** The text-markup look the letter `U` arms: the one used last, from any route. */
  readonly markupTool: MarkupTool;
  /** The picture the `stamp` tool places with the next click on a page. */
  readonly pendingStamp: StampSource | null;
  /** The shape subtype the next shape mark carries. */
  readonly shape: CanvasShapeKind;
  readonly compactViewport: boolean;
}

/** Whether the panels cover the canvas instead of sharing the row with it; `false` with no window. */
export function isCompactViewport(): boolean {
  return matchesMedia(COMPACT_QUERY);
}

/** The state a fresh page starts in. */
export function initialCoreState(): CoreState {
  const compact = isCompactViewport();
  return {
    busy: false,
    formRunning: false,
    operation: null,
    stopping: false,
    handleVersion: 0,
    canvasTool: 'select',
    markupTool: 'highlight',
    pendingStamp: null,
    shape: 'square',
    compactViewport: compact,
  };
}

export const coreStore = createStore<CoreState>(initialCoreState());

/** The part of the core state a component reads (see `useStore` for the selector rules). */
export function useCore<T>(selector: (state: CoreState) => T, equality?: Equality<T>): T {
  return useStore(coreStore, selector, equality);
}

// ── The busy gate ───────────────────────────────────────────────────────────────────────────

/** An operation took (`true`) or released (`false`) the document. */
export function setBusy(busy: boolean): void {
  coreStore.set({ busy });
}

/** Whether an operation holds the document **now** — the synchronous half of the gate. */
export function isBusy(): boolean {
  const { busy, formRunning } = coreStore.get();
  return busy || formRunning;
}

/** The form in the right panel started (`true`) or finished (`false`) its work. */
export function formRunChanged(formRunning: boolean): void {
  coreStore.set({ formRunning });
}

/**
 * A gesture the synchronous gate refuses says so. The gate itself stays synchronous — this
 * only speaks when it closes, because an inert control and a refused action must not look the
 * same.
 */
export function refuseBusy(t: Translator): void {
  showResult(t('op.busy'));
}

// ── The running operation ───────────────────────────────────────────────────────────────────

/**
 * Take the document for an operation: the busy gate closes and the controller "Stop" aborts is
 * registered, in one step. `null`: the document is held already. A running operation is never
 * replaced, so whoever comes second refuses or waits.
 */
export function beginOperation(): AbortController | null {
  if (isBusy() || operationRunning()) return null;
  const operation = new AbortController();
  coreStore.set({ operation, stopping: false, busy: true });
  return operation;
}

/** The operation `controller` belongs to settled: the document is free again. */
export function endOperation(controller: AbortController): void {
  if (coreStore.get().operation === controller)
    coreStore.set({ operation: null, stopping: false, busy: false });
}

/** Whether a cancellable operation (open, save, a tool run) is in flight **now**. */
export function operationRunning(): boolean {
  return coreStore.get().operation !== null;
}

/** Abort the operation holding the document, if one runs. */
export function cancelOperation(): void {
  coreStore.get().operation?.abort();
}

/** Abort the operation holding the document, if one runs, and say why it stopped. */
export function cancelOperationSaying(text: string): void {
  if (!operationRunning()) return;
  cancelOperation();
  showResult(text);
}

/** An engine handle was swapped (`handles.ts`): components that read it render again. */
export function bumpHandleVersion(): void {
  coreStore.set((state) => ({ handleVersion: state.handleVersion + 1 }));
}

// ── Tools ───────────────────────────────────────────────────────────────────────────────────

/**
 * What arming `tool` changes. Two things follow a change of tool, from whichever route made
 * it: the stamp's picture belongs to the armed stamp tool, so any other tool drops it; and a
 * markup look becomes the one its letter arms next. Choosing the tool already
 * armed changes nothing.
 */
function armedTool(state: CoreState, tool: CanvasToolId): Partial<CoreState> {
  return tool === state.canvasTool
    ? {}
    : {
        canvasTool: tool,
        pendingStamp: tool === 'stamp' ? state.pendingStamp : null,
        markupTool: isMarkupTool(tool) ? tool : state.markupTool,
      };
}

/** Arm `tool` (or put the pointer back in `select`). */
export function selectTool(tool: CanvasToolId): void {
  coreStore.set((state) => armedTool(state, tool));
}

/**
 * A press on a tool's letter: arm the tool, or put the pointer back in `select` when it is the armed
 * one. `markup` stands for the text-markup look used last, and is the armed tool for any of the four.
 */
export function pressTool(id: CanvasToolId | 'markup'): void {
  const { canvasTool, markupTool } = coreStore.get();
  const armed = id === 'markup' ? isMarkupTool(canvasTool) : canvasTool === id;
  const target = id === 'markup' ? markupTool : id;
  selectTool(armed && id !== 'select' ? 'select' : target);
}

/** Arm the `stamp` tool with a picture; the next click on a page places it. */
export function armStampTool(source: StampSource): void {
  coreStore.set({ canvasTool: 'stamp', pendingStamp: source });
}

export function selectShape(shape: CanvasShapeKind): void {
  coreStore.set({ shape });
}

// ── The compact layout ──────────────────────────────────────────────────────────────────────

/** The window crossed the compact breakpoint. */
export function compactViewportChanged(compact: boolean): void {
  coreStore.set({ compactViewport: compact });
}
