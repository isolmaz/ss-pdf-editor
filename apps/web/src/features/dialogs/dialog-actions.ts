/**
 * Opening and running the operation dialogs: freeze the working bytes, load the capability's
 * spec, host it in the right panel, and carry its result to the place the spec says
 * (download, a new tab, or the working document); plus the standalone operations that start a
 * document, the shortcut list and the protected-file unlock.
 *
 * The feature's own state is `dialogs-store.ts`. What the shell still holds — the translator
 * and the tab opener — arrives as deps; the active tab, its handle, the dialog the user
 * has open and the busy gate are read **at call time**.
 */

import type { PdfImageInfo } from 'pdf-core/ops/image-edit';
import { copyForEngine, type SessionStore, workingPageCount } from 'pdf-model';
import type { Translator } from 'pdf-shared';
import type { FieldValue } from 'pdf-ui';
import {
  dialogById,
  hasDialog,
  isStandaloneDialog,
  type OperationDialogSpec,
  type OperationRunContext,
  type OpRunResult,
} from 'pdf-ui/ui';
import { listPdfImages } from '../../lazy-ops';
import { appendWarning, warningLine } from '../../notices';
import {
  applyProducedBytes,
  downloadFiles,
  materializeBase,
  pendingOverlays,
  redactionNeedles,
} from '../../operations';
import { heldByPendingRedactions, type SaveStepDescription, stepWarnings } from '../../save-plan';
import { openTextNotice, openTextOf } from '../annotations/open-text-boxes';
import {
  beginOperation,
  coreStore,
  endOperation,
  isBusy,
  operationRunning,
  refuseBusy,
  selectTool,
  setBusy,
} from '../core/core-store';
import { documentContext } from '../core/document';
import { handleFor, swapHandle } from '../core/handles';
import { showChange, showFailure, showProblem, showResult } from '../core/toast-store';
import { showPendingRedactions } from '../marks/redaction';
import { redactedWordsRead } from '../marks/redaction-store';
import { openScanDialog, setProgress } from '../results/results-store';
import { panelOfDialog } from '../shell/right-panel';
import { openRightPanel, shellStore } from '../shell/shell-store';
import {
  closeStartDialog,
  dialogsStore,
  dismissOperationDialog,
  operationApplied,
  operationDialogDone,
  operationDialogOpened,
  reportOpened,
  shortcutsClosed,
  shortcutsOpened,
  startDialogOpened,
} from './dialogs-store';

/** What the shell still holds that opening a dialog runs on. */
export interface DialogOpenerDeps {
  readonly session: SessionStore;
  readonly t: Translator;
  /** The image dialog's target list, or `null` when the dialog opened is not that one. */
  readonly setImages: (images: readonly PdfImageInfo[] | null) => void;
}

export function createDialogOpeners(deps: DialogOpenerDeps) {
  const { t } = deps;

  /**
   * Open an operation that starts a document (`isStandaloneDialog`). It needs no tab and
   * freezes no bytes, so it skips everything `openDialog` does for a document and only
   * loads its spec; `StartDialog` hosts it and `startResult` opens its result.
   */
  function openStart(id: string): void {
    if (isBusy()) {
      refuseBusy(t);
      return;
    }
    void dialogById(id).then(
      (spec) => {
        if (spec !== undefined) startDialogOpened(spec);
      },
      (error: unknown) => showFailure(error, t),
    );
  }

  /**
   * Dialog opening materialises the base **first**: the dialog's `run` receives
   * frozen bytes, so a form value typed a second earlier cannot be lost between
   * opening the panel and pressing Apply. `adapt` changes the capability's spec for this one
   * opening (the export dialog's compression downloads instead of replacing the document).
   */
  function openDialog(
    id: string,
    presets?: Readonly<Record<string, FieldValue>>,
    adapt?: (spec: OperationDialogSpec) => OperationDialogSpec,
  ): void {
    // The camera scanner is a modal of its own, not an operation dialog.
    if (id === 'scan-camera') {
      openScanDialog();
      return;
    }
    if (!hasDialog(id)) return;
    if (isStandaloneDialog(id)) {
      openStart(id);
      return;
    }
    // Its form is at work out of sight: bring the panel back.
    const open = dialogsStore.get();
    const panelId = panelOfDialog(id, adapt !== undefined);
    if (open.dialogRun !== null && open.dialogSpec?.id === id && panelId !== undefined) {
      openRightPanel(panelId);
      return;
    }
    // The tab and its handle are read at call time, like every other entry
    // point: a control one render old must not freeze the previous handle.
    const tab = deps.session.active;
    const handle = tab === null ? null : (handleFor(tab.id) ?? null);
    if (tab === null || handle === null) return;
    if (isBusy() || operationRunning()) {
      refuseBusy(t);
      return;
    }
    const controller = beginOperation();
    setBusy(true);
    /**
     * The frozen bytes are only valid for the version they came from: a tab
     * switch, a close or an operation landing while this runs makes them an
     * input to a document that is no longer in front. The check runs after
     * every `await`, so the dialog either opens with a coherent input or does
     * not open at all, and says so. After a cancel whoever cancelled has said it.
     */
    const stale = () => {
      const current = deps.session.active;
      if (controller.signal.aborted) return true;
      if (current?.id === tab.id && current.working.id === tab.working.id) return false;
      showProblem(t('op.runDropped'));
      return true;
    };
    void (async () => {
      try {
        const executed: SaveStepDescription[] = [];
        const bytes = await materializeBase(
          documentContext(deps.session, t, tab, handle),
          { signal: controller.signal },
          executed,
        );
        if (stale()) return;
        // The spec is a dynamic import: a capability's dialog code loads when the
        // capability is opened, which is what keeps fifteen dialogs out of the
        // first-paint bundle.
        const own = await dialogById(id);
        if (own === undefined || stale()) return;
        const spec = adapt === undefined ? own : adapt(own);
        const waiting = pendingOverlays(tab).redactions.length;
        if (heldByPendingRedactions(spec) && waiting > 0) {
          showPendingRedactions(t, waiting, 'other');
          return;
        }
        // The image dialog's target list is document data, so it is read here, from
        // the same frozen bytes the run receives (`pdf-core/ops/image-edit.ts`).
        const listing =
          id === 'image-edit'
            ? await listPdfImages(bytes, { signal: controller.signal }).then((images) => images.images)
            : null;
        if (stale()) return;
        deps.setImages(listing);
        // Beside the document it will change. Modals are kept for the decisions that block (password,
        // close, signature warning, print).
        // Erasing asked for in the strip of a narrow window has nothing more to ask, and its sheet would
        // cover the page: it works out of sight. Its form has to be there for that, or say why not.
        const outOfSight =
          id === 'redact' &&
          coreStore.get().compactViewport &&
          shellStore.get().rightPanel.command !== panelId;
        if (outOfSight) {
          await import('pdf-ui/dialog');
          if (stale()) return;
        } else if (panelId !== undefined) openRightPanel(panelId);
        operationDialogOpened(
          {
            tabId: tab.id,
            workingId: tab.working.id,
            name: tab.name,
            pageCount: workingPageCount(tab),
            bytes,
            ...(presets === undefined ? {} : { presets }),
          },
          spec,
        );
        // The run's own report knows only its input, not how the typed values got into it.
        const warning = warningLine(stepWarnings(executed), t);
        if (warning !== null) showProblem(warning);
      } catch (error) {
        if (controller.signal.aborted) return;
        showFailure(error, t);
      } finally {
        if (endOperation(controller)) setBusy(false);
      }
    })();
  }

  /**
   * The Help menu's shortcut list. It is deliberately not `openDialog`: that path
   * freezes the open document's bytes for a run, and help has no document, no bytes
   * and no run — it answers with no tab open, in either interface mode.
   *
   * A modal surface takes the pointer, so an armed tool is put away first, exactly as
   * the tool library does it: a measure overlay left armed under the dialog would swallow
   * its clicks.
   */
  function showShortcuts(): void {
    /**
     * `document.activeElement` is `<body>` whenever nothing holds the focus, and `<body>`
     * is an `HTMLElement` that stays connected for the life of the page: storing it would
     * make the close path below "focus `<body>`" — the one outcome it exists to prevent.
     * Only an element that was really focused counts as the opener.
     */
    const opener = document.activeElement;
    selectTool('select');
    shortcutsOpened(opener instanceof HTMLElement && opener !== document.body ? opener : null);
  }

  function closeShortcuts(): void {
    shortcutsClosed();
    /**
     * Focus goes back where it came from, or to the shell's own first control: the
     * opener is often a menu trigger that is still mounted, but the library's search
     * field is not, and a dialog that leaves focus on `<body>` costs the keyboard user
     * their place. The same rule the close-tab prompt follows.
     */
    requestAnimationFrame(() => {
      const target = dialogsStore.get().shortcutsTrigger;
      if (target?.isConnected) target.focus();
      else document.querySelector<HTMLElement>('[role="menubar"] [role="menuitem"], main button')?.focus();
    });
  }

  return { openStart, openDialog, showShortcuts, closeShortcuts };
}

/** What the shell still holds that carrying a dialog's result runs on. */
export interface DialogRunDeps {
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
  /** What the dialog's run received: the redaction marks it was frozen with. */
  readonly dialogContext: OperationRunContext | null;
  /** The open password of each protected tab. */
  readonly lockedTabs: ReadonlyMap<string, string>;
}

export function createDialogRuns(deps: DialogRunDeps) {
  const { t } = deps;

  /**
   * The notice a result with no file ends in. Such a run wrote nothing ("no changes", a
   * validate-only form run): there are no bytes to apply, download or open, so the spec's
   * own sentence is the whole outcome and the dialog is done — its report was already on
   * screen, and leaving the modal up would offer an action that does nothing.
   */
  const emptyNotice = (result: OpRunResult): string =>
    result.noticeKey === undefined ? t('op.result.nothing') : t(result.noticeKey, result.noticeParams ?? {});

  /**
   * The notice a delivered result ends in, and the way to its report. A result that needed a
   * review was read before the user pressed its button; one that was delivered at once
   * (`resultNeedsReview`) was not, and this is where the report stays reachable.
   */
  const deliveredNotice = (text: string, title: string, report: OpRunResult['report']): void =>
    showResult(text, { label: t('op.result.details'), run: () => reportOpened(title, report) });

  /** The result of the operation open in the right panel. */
  async function dialogResult(result: OpRunResult): Promise<void> {
    const { dialogInput: input, dialogSpec: spec } = dialogsStore.get();
    if (input === null || spec === null) return;
    /**
     * The result belongs to the tab and version the dialog froze, not to
     * whatever is active when the click lands. Read both fresh from the store:
     * a tab switch or a landed operation between opening and applying must
     * refuse the result rather than write one document's bytes onto another.
     */
    const tab = deps.session.getSnapshot().tabs.find((item) => item.id === input.tabId) ?? null;
    const handle = tab === null ? null : (handleFor(tab.id) ?? null);
    if (
      tab === null ||
      handle === null ||
      tab.working.id !== input.workingId ||
      deps.session.active?.id !== input.tabId
    ) {
      showProblem(t('op.runDropped'));
      dismissOperationDialog();
      return;
    }
    const first = result.files[0];
    if (first === undefined) {
      showResult(emptyNotice(result));
      operationDialogDone({ tabId: input.tabId, id: spec.id });
      return;
    }
    if (isBusy() || operationRunning()) {
      refuseBusy(t);
      return;
    }
    const kind = result.deliver ?? spec.resultKind;
    // The result was made without the words of an open text box, and their page may be gone in it:
    // it waits in its review, which the form shows when nothing took the result.
    if (kind === 'replace' && openTextOf(tab.id) !== null) {
      showProblem(openTextNotice(tab.id, true, t));
      return;
    }
    const controller = beginOperation();
    setBusy(true);
    /**
     * The dialog is done the moment its result action has been taken, and it closes
     * here rather than waiting for a "Kapat" press. Two reasons: the outcome is
     * already reported where the product says it belongs — the notice line, the
     * History dock and the save report — and a dialog left mounted past its last action leaves an
     * invisible Base UI backdrop over the shell, which swallows the next click anywhere in the app.
     */
    try {
      if (kind === 'download') {
        downloadFiles(result.files);
        deliveredNotice(
          result.noticeKey === undefined
            ? t('op.result.downloaded', { name: first.name })
            : t(result.noticeKey, result.noticeParams ?? {}),
          t(spec.titleKey),
          result.report,
        );
        operationDialogDone({ tabId: input.tabId, id: spec.id });
        return;
      }
      if (kind === 'new-tab') {
        const warning = await deps.openProducedTab(first.name, first.bytes, controller.signal, tab.sensitive);
        deliveredNotice(
          appendWarning(
            result.noticeKey === undefined
              ? t('op.result.opened', { name: first.name })
              : t(result.noticeKey, result.noticeParams ?? {}),
            warning,
          ),
          t(spec.titleKey),
          result.report,
        );
        operationDialogDone({ tabId: input.tabId, id: spec.id });
        return;
      }
      const next = await applyProducedBytes(
        documentContext(deps.session, t, tab, handle),
        first.bytes,
        result.report.pageCount,
        { key: spec.titleKey },
        result.report.engine,
        result.report.steps,
        { signal: controller.signal },
        spec.id === 'redact' ? { annotations: [], measures: [], redactions: [] } : undefined,
      );
      swapHandle(t, tab.id, next);
      if (spec.id === 'redact') {
        /**
         * The words this redaction removed, read from the bytes it ran on — the marks
         * the run received are frozen in `dialogContext`, and `input.bytes` is the
         * version they were measured against. Taken *before* the notice
         * because the audit that needs them runs later, on bytes where those words are
         * already gone.
         */
        const marks = deps.dialogContext?.redactions ?? [];
        void redactionNeedles(input.bytes, marks, { signal: controller.signal })
          .then((terms) => redactedWordsRead(tab.id, terms))
          .catch(() => undefined);
      }
      operationApplied(tab.id, t(spec.titleKey), result.report);
      showChange(
        result.noticeKey === undefined
          ? t('op.result.applied', { label: t(spec.titleKey) })
          : t(result.noticeKey, result.noticeParams ?? {}),
        deps.session,
        tab.id,
      );
      operationDialogDone({ tabId: input.tabId, id: spec.id });
      return;
    } catch (error) {
      if (controller.signal.aborted) return;
      showFailure(error, t);
    } finally {
      if (endOperation(controller)) setBusy(false);
    }
  }

  /**
   * The result of a standalone operation: it has no document to replace, so it either
   * downloads or opens as a new tab, and the modal closes once that has happened.
   */
  async function startResult(result: OpRunResult): Promise<void> {
    const spec = dialogsStore.get().startSpec;
    if (spec === null) return;
    const first = result.files[0];
    if (first === undefined) {
      showResult(emptyNotice(result));
      closeStartDialog();
      return;
    }
    if ((result.deliver ?? spec.resultKind) === 'download') {
      downloadFiles(result.files);
      deliveredNotice(t('op.result.downloaded', { name: first.name }), t(spec.titleKey), result.report);
      closeStartDialog();
      return;
    }
    if (isBusy() || operationRunning()) {
      refuseBusy(t);
      return;
    }
    const controller = beginOperation();
    setBusy(true);
    try {
      const warning = await deps.openProducedTab(first.name, first.bytes, controller.signal);
      closeStartDialog();
      deliveredNotice(
        appendWarning(t('op.result.opened', { name: first.name }), warning),
        t(spec.titleKey),
        result.report,
      );
    } catch (error) {
      if (controller.signal.aborted) return;
      showFailure(error, t);
    } finally {
      if (endOperation(controller)) setBusy(false);
    }
  }

  /** Build an unlocked copy of a protected tab, in a new tab; the original stays protected. */
  async function unlockActiveCopy(): Promise<void> {
    const tab = deps.session.active;
    const password = tab === null ? undefined : deps.lockedTabs.get(tab.id);
    if (tab === null || password === undefined || isBusy()) return;
    setBusy(true);
    // The progress overlay's Cancel aborts the running operation: registering the run is what
    // makes that button stop this work rather than nothing.
    const controller = beginOperation();
    try {
      // Loaded on demand: unlocking is reached by a gesture, so it stays off the first paint.
      const { unlockDocument } = await import('pdf-core/ops/security');
      const outcome = await unlockDocument(copyForEngine(tab.source.master), password, {
        signal: controller.signal,
        onProgress: setProgress,
      });
      // The signal makes a tab switch while the copy opens cancel it, as it cancels the unlock.
      const warning = await deps.openProducedTab(
        tab.name.replace(/\.pdf$/i, `-${t('security.unlock.suffix')}.pdf`),
        outcome.bytes,
        controller.signal,
        tab.sensitive,
      );
      // What unlocking cost the file (a signature that no longer validates) must reach the
      // user: the report's `lost` notes are the only place that is said.
      const lost = outcome.report.notes
        .filter((entry) => entry.kind === 'lost')
        .map((entry) => t(entry.key, entry.params ?? {}))
        .join(' ');
      showResult(appendWarning(appendWarning(t('locked.done'), lost === '' ? null : lost), warning));
    } catch (error) {
      showFailure(error, t);
    } finally {
      endOperation(controller);
      setProgress(null);
      setBusy(false);
    }
  }

  return { dialogResult, startResult, unlockActiveCopy };
}
