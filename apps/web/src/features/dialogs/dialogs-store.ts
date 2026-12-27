/**
 * Which dialog the shell is showing: the operation dialog in the tools panel and the bytes it
 * was frozen with, the standalone operation in its modal, the batch dialog, the report of a
 * result that was delivered unread and the shortcut list. None of it is document data — it belongs to the window — except `dialogInput`, which
 * names the tab and working version it was frozen from so a dialog that outlived its document
 * can be dismissed.
 */

import type { FieldValue } from 'pdf-ui';
import type { Typed, TypedProps } from 'pdf-ui/panels';
import type { DialogParams, FormRun, OperationDialogSpec, OpRunResult } from 'pdf-ui/ui';
import { useCallback } from 'react';
import { formRunChanged } from '../core/core-store';
import { createStore, type Equality, useStore } from '../store';

/**
 * What an open operation dialog runs against: frozen bytes plus the identity of
 * the tab and working version they were frozen from. A dialog whose input is no
 * longer that exact version applies nothing.
 */
export interface DialogInput {
  readonly tabId: string;
  readonly workingId: string;
  readonly name: string;
  readonly pageCount: number;
  readonly bytes: Uint8Array;
  /** Field values the opener chose before the form existed (the export choice's image format). */
  readonly presets?: Readonly<Record<string, FieldValue>>;
}

export interface DialogsState {
  /** The batch dialog is open. */
  readonly batchOpen: boolean;
  /** The operation shown in the tools panel, or `null`. */
  readonly dialogSpec: OperationDialogSpec | null;
  /**
   * The frozen input of the open dialog. Storing the origin here — instead of reading the
   * *active* tab when the dialog renders — is what stops a tab switch during materialisation
   * from pairing one document's bytes with another document's name, page count and handle, and
   * it makes an operation that landed behind the dialog a reason to dismiss rather than a
   * silent mismatch.
   */
  readonly dialogInput: DialogInput | null;
  /**
   * What the user has set in the operation forms of each open document and typed in its panels, by tab
   * and by operation or panel. Both close for many reasons that are no answer (another task, tool, panel
   * or document, a new version of the document), and find their values here when they open again.
   * Cancel, Escape and a delivered result answer a form and clear its values; a panel clears its own.
   */
  readonly typed: ReadonlyMap<string, Readonly<Record<string, Typed>>>;
  /** The run of the operation in the panel, until its result is delivered; it goes on while the panel is closed. */
  readonly dialogRun: FormRun | null;
  /** The standalone operation shown in its modal (`StartDialog`), or `null`. */
  readonly startSpec: OperationDialogSpec | null;
  /**
   * The report a delivered result's "Details" action opens (`ReportDialog`), under the
   * operation's title; `null` while it is closed. Report data only — the bytes it describes
   * are already in the document, a new tab or a download.
   */
  readonly reportView: { readonly title: string; readonly report: OpRunResult['report'] } | null;
  /** The report of the operation last applied to a document, kept for its change history. */
  readonly applied: {
    readonly tabId: string;
    readonly title: string;
    readonly report: OpRunResult['report'];
  } | null;
  /** The shortcut list is open. Its own state: help is not a document operation. */
  readonly shortcutsOpen: boolean;
  /**
   * What had the focus when the list opened. It is usually still there when the list closes
   * (the Help menu trigger), but the library search field is gone by then.
   */
  readonly shortcutsTrigger: HTMLElement | null;
}

export const initialDialogsState = (): DialogsState => ({
  batchOpen: false,
  dialogSpec: null,
  dialogInput: null,
  typed: new Map(),
  dialogRun: null,
  startSpec: null,
  reportView: null,
  applied: null,
  shortcutsOpen: false,
  shortcutsTrigger: null,
});

export const dialogsStore = createStore<DialogsState>(initialDialogsState());

/** The part of the dialogs state a component reads (see `useStore` for the selector rules). */
export function useDialogs<T>(selector: (state: DialogsState) => T, equality?: Equality<T>): T {
  return useStore(dialogsStore, selector, equality);
}

export function openBatchDialog(): void {
  dialogsStore.set({ batchOpen: true });
}

export function closeBatchDialog(): void {
  dialogsStore.set({ batchOpen: false });
}

/** An operation dialog opened on `input` in the tools panel. */
export function operationDialogOpened(input: DialogInput, spec: OperationDialogSpec): void {
  dialogsStore.set({ dialogInput: input, dialogSpec: spec });
}

/** The operation dialog is off the screen: nothing stays frozen. What was set in it is kept. */
export function dismissOperationDialog(): void {
  dialogsStore.set({ dialogInput: null, dialogSpec: null });
}

/** An operation form of an open document. */
interface FormPlace {
  readonly tabId: string;
  /** The operation. */
  readonly id: string;
}

function openForm(): FormPlace | null {
  const { dialogInput, dialogSpec } = dialogsStore.get();
  return dialogInput === null || dialogSpec === null ? null : { tabId: dialogInput.tabId, id: dialogSpec.id };
}

/**
 * The operation dialog was answered: its result was taken, or the user refused it. A result that
 * became the document's new version has closed the form by then, so who delivers one names the form.
 */
export function operationDialogDone(form?: FormPlace): void {
  forgetTyped(form);
  dismissOperationDialog();
}

/** What the user has set in the open operation form, now or when it was last open on this document. */
export function typedInForm({ dialogInput, dialogSpec, typed }: DialogsState): DialogParams | undefined {
  return dialogInput === null || dialogSpec === null
    ? undefined
    : (typed.get(dialogInput.tabId)?.[dialogSpec.id] as DialogParams | undefined);
}

/** The user set the field `id` of the open operation form. */
export function fieldTyped(id: string, value: FieldValue): void {
  const { dialogInput, dialogSpec } = dialogsStore.get();
  if (dialogInput !== null && dialogSpec !== null) keepTyped(dialogInput.tabId, dialogSpec.id, id, value);
}

/** Keep `value` for the field `id` of a form or panel of the document `tabId`; `undefined` drops it. */
function keepTyped(tabId: string, place: string, id: string, value: unknown): void {
  const { typed } = dialogsStore.get();
  const places = typed.get(tabId);
  const { [id]: previous, ...others } = places?.[place] ?? {};
  if (previous === value) return;
  const values = value === undefined ? others : { ...others, [id]: value };
  dialogsStore.set({ typed: new Map(typed).set(tabId, { ...places, [place]: values }) });
}

/** What was typed in the panel `panel` of the document `tabId`, for its `typed` and `onTyped`. */
export function usePanelTyped(
  tabId: string,
  panel: string,
): { readonly typed: Typed | undefined; readonly onTyped: NonNullable<TypedProps['onTyped']> } {
  const typed = useDialogs((state) => state.typed.get(tabId)?.[panel]);
  // Bound to its document: a write that ends after the user moved on still clears the right words.
  const onTyped = useCallback(
    (id: string, value: unknown) => keepTyped(tabId, panel, id, value),
    [tabId, panel],
  );
  return { typed, onTyped };
}

/** The user refuses the open operation form: it opens on its own values the next time. */
export function forgetTyped(form: FormPlace | null = openForm()): void {
  if (form === null) return;
  const { typed } = dialogsStore.get();
  const { [form.id]: values, ...others } = typed.get(form.tabId) ?? {};
  if (values !== undefined) dialogsStore.set({ typed: new Map(typed).set(form.tabId, others) });
}

/** Documents were closed: only the forms of the tabs `open` keep their values. */
export function keepTypedOf(open: ReadonlySet<string>): void {
  const { typed } = dialogsStore.get();
  const kept = [...typed].filter(([tabId]) => open.has(tabId));
  if (kept.length < typed.size) dialogsStore.set({ typed: new Map(kept) });
}

/** How the run of the operation in the panel stands; `null` when it is over. */
export function dialogRunChanged(run: FormRun | null): void {
  formRunChanged(run !== null && run.stop !== null);
  dialogsStore.set({ dialogRun: run });
}

export function startDialogOpened(spec: OperationDialogSpec): void {
  dialogsStore.set({ startSpec: spec });
}

export function closeStartDialog(): void {
  dialogsStore.set({ startSpec: null });
}

export function reportOpened(title: string, report: OpRunResult['report']): void {
  dialogsStore.set({ reportView: { title, report } });
}

/** An operation changed the document `tabId`. */
export function operationApplied(tabId: string, title: string, report: OpRunResult['report']): void {
  dialogsStore.set({ applied: { tabId, title, report } });
}

export function reportClosed(): void {
  dialogsStore.set({ reportView: null });
}

/** The shortcut list opened over `trigger`, the element to give focus back to (if any). */
export function shortcutsOpened(trigger: HTMLElement | null): void {
  dialogsStore.set({ shortcutsOpen: true, shortcutsTrigger: trigger });
}

export function shortcutsClosed(): void {
  dialogsStore.set({ shortcutsOpen: false });
}
