/**
 * What becomes of a produced result: the accessibility writers' bytes land in the working
 * document, the scanner's pages and the print dialog's imposed file open as new tabs.
 *
 * The feature's own state is `results-store.ts`. What the shell still holds — the translator,
 * the tab opener and the working-bytes reader — arrives as `ResultsDeps`; the active tab, its
 * handle and the busy gate are read **at call time**.
 */

import type { OperationContext, OperationNote } from 'pdf-core/ops/types';
import { type SessionStore, workingPageCount } from 'pdf-model';
import { failureLine, type Translator } from 'pdf-shared';
import type { ScannedDocument } from 'pdf-ui/scan';
import { appendWarning } from '../../notices';
import { applyProducedBytes } from '../../operations';
import {
  beginOperation,
  endOperation,
  isBusy,
  operationRunning,
  refuseBusy,
  setBusy,
} from '../core/core-store';
import { documentContext } from '../core/document';
import { runGatedOperation } from '../core/gated-operation';
import { handleFor, swapHandle } from '../core/handles';
import { showChange, showFailure, showProblem, showResult } from '../core/toast-store';
import { closePrintDialog, closeScanDialog } from './results-store';

/** What the shell still holds that the results handlers run on. */
export interface ResultsDeps {
  readonly session: SessionStore;
  readonly t: Translator;
  /**
   * Open produced bytes as a new tab, `sensitive` when they were made from a sensitive tab;
   * resolves with the stored-copy warning, if any.
   */
  readonly openProducedTab: (
    name: string,
    bytes: Uint8Array,
    signal?: AbortSignal,
    sensitive?: boolean,
  ) => Promise<string | null>;
  /** The working bytes of the tab in front, unsaved marks written in. */
  readonly currentBytes: (operation: OperationContext) => Promise<Uint8Array>;
  /** Open the operation dialog `id` (the scanner's OCR offer). */
  readonly openDialog: (id: string) => void;
  /** Say why a mark still staged blocks this, and report that it does. */
  readonly refuseUnappliedRedactions: () => boolean;
}

/** Bytes produced by an accessibility writer, with what it did. */
export interface AccessibilityOutcome {
  readonly bytes: Uint8Array;
  readonly notes: readonly OperationNote[];
  readonly steps: readonly string[];
}

/** The file the print dialog imposed. */
export interface PrintedFile {
  readonly name: string;
  readonly bytes: Uint8Array;
}

/** What the results hosts hand to the dock and dialogs that produce a result. */
export interface ResultsActions {
  /** Resolves with whether the bytes became the document's version. */
  readonly applyAccessibility: (outcome: AccessibilityOutcome) => Promise<boolean>;
  readonly scanDocument: (result: ScannedDocument) => Promise<string | undefined>;
  /** The print dialog's reader: the working bytes of the tab in front, noting which tab that was. */
  readonly readForPrint: (operation: OperationContext) => Promise<Uint8Array>;
  readonly printProduced: (file: PrintedFile) => Promise<void>;
}

export function createResultsActions(deps: ResultsDeps): ResultsActions {
  const { t } = deps;

  /**
   * The accessibility writers' results arrive as bytes plus notes; they land in the session
   * exactly like every other produced file (journal entry → save), so the panel never
   * writes a file of its own. It is an operation like the others: refused while one holds the
   * document, cancellable, and a failure is a notice — the dock calls it without awaiting, so
   * nothing here may reject.
   */
  async function applyAccessibility(outcome: AccessibilityOutcome): Promise<boolean> {
    const tab = deps.session.active;
    const handle = tab === null ? null : (handleFor(tab.id) ?? null);
    if (tab === null || handle === null) return false;
    let applied = false;
    await runGatedOperation(t, async (signal) => {
      const next = await applyProducedBytes(
        documentContext(deps.session, t, tab, handle),
        outcome.bytes,
        workingPageCount(tab),
        { key: 'a11y.applied', params: { count: outcome.notes.length } },
        'mupdf',
        outcome.steps,
        { signal },
      );
      swapHandle(t, tab.id, next);
      applied = true;
      showChange(t('a11y.applied', { count: outcome.notes.length }), deps.session, tab.id);
    });
    return applied;
  }

  /**
   * The scanner's document: the pages the camera produced, opened as a new tab. With the
   * "offer OCR" box ticked the OCR dialog opens on the new tab once it exists — the existing
   * operation, with its own language choice and report, not a second recogniser.
   */
  async function scanDocument(result: ScannedDocument): Promise<string | undefined> {
    // The scanner is a modal: a notice set here would sit behind it, so a refusal or a
    // failure is returned to the dialog, which shows it where the user is looking.
    if (isBusy() || operationRunning()) return t('op.busy');
    const controller = beginOperation();
    setBusy(true);
    let opened = false;
    try {
      const warning = await deps.openProducedTab(result.name, result.bytes, controller.signal);
      opened = true;
      closeScanDialog();
      showResult(appendWarning(t('scan.opened', { count: result.pageCount, name: result.name }), warning));
    } catch (error) {
      if (controller.signal.aborted) return undefined;
      return failureLine(error, t);
    } finally {
      if (endOperation(controller)) setBusy(false);
    }
    // After the gate is released: `openDialog` refuses while an operation is running.
    if (opened && result.offerOcr) window.setTimeout(() => deps.openDialog('ocr'), 0);
    return undefined;
  }

  // Whether the tab the print dialog last read was sensitive. The dialog stays open while another
  // file is opened, so the tab in front when the imposed file arrives may not be the one it came from.
  let printSourceSensitive = false;

  function readForPrint(operation: OperationContext): Promise<Uint8Array> {
    printSourceSensitive = deps.session.active?.sensitive === true;
    return deps.currentBytes(operation);
  }

  /**
   * The print dialog's imposed file (N-up, booklet, duplex sides): opened as a new tab, the
   * place a user can read, save or print it from, as sensitive as the tab it was read from.
   */
  async function printProduced(file: PrintedFile): Promise<void> {
    if (isBusy() || operationRunning()) {
      refuseBusy(t);
      return;
    }
    if (deps.refuseUnappliedRedactions()) return;
    const sensitive = printSourceSensitive;
    const controller = beginOperation();
    setBusy(true);
    try {
      const warning = await deps.openProducedTab(file.name, file.bytes, controller.signal, sensitive);
      closePrintDialog();
      // The print dialog has no success line of its own: the warning is the only notice.
      if (warning !== null) showProblem(warning);
    } catch (error) {
      if (controller.signal.aborted) return;
      showFailure(error, t);
    } finally {
      if (endOperation(controller)) setBusy(false);
    }
  }

  return { applyAccessibility, scanDocument, readForPrint, printProduced };
}
