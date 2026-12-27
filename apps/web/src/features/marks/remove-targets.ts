/**
 * **The one removal intent**: the Delete key, selection controls and comment
 * panels call this and nothing else, so every family shares one journal step.
 *
 * It takes the two paths the contract names, and which one runs is decided by the
 * request alone:
 *
 *  - **pending marks only** — one `setOverlays` call, so the whole batch (across all
 *    three session families) is a *single* journal entry and a single undo step;
 *  - **anything the file already carries** — the frozen base is materialised from the
 *    marks that survive, the persisted ids are removed by the core writer, and the
 *    result is mounted by `applyProducedBytes` with the remaining redaction intents.
 *    Nothing is applied until all of that has succeeded, and every `await` is
 *    followed by a stale check, so a failure or a document change behind the
 *    gesture leaves the original state exactly as it was.
 */

import type { PdfDocumentHandle } from 'pdf-core/engines/pdfjs-handle';
import { type ExistingAnnotation, readAnnotations } from 'pdf-core/ops/annotations';
import { type JsonValue, workingBytesKey } from 'pdf-model';
import { markTargetKey } from 'pdf-ui/tools';
import {
  isEmptyRemoval,
  type MarkRemovalRequest,
  planMarkRemoval,
  removalCount,
  withThreadRecords,
} from '../../annotation-interaction';
import { appendWarning, warningLine } from '../../notices';
import { applyProducedBytes, hasEngineEdits, pruneOverlays, removeMarkTargets } from '../../operations';
import { type SaveStepDescription, stepWarnings } from '../../save-plan';
import { knownExistingAnnotations, orphanSweepInFlight } from '../annotations/annotations-store';
import {
  beginOperation,
  endOperation,
  isBusy,
  operationRunning,
  refuseBusy,
  setBusy,
} from '../core/core-store';
import { documentContext, readOnlyReason } from '../core/document';
import { handleFor, swapHandle } from '../core/handles';
import { showChange, showFailure, showProblem } from '../core/toast-store';
import type { MarksHost } from './host';
import { currentMarkTargets } from './marks-store';
import { editableOverlays } from './overlays';

/**
 * `request` for the version an orphan sweep wrote. The sweep moves every pending mark but the
 * redaction intents into the file, so the ones `request` names are annotations there now, with
 * the replies and review states written beside them; those are found by the marker each carries.
 */
async function requestAfterSweep(
  request: MarkRemovalRequest,
  handle: PdfDocumentHandle,
  signal: AbortSignal,
): Promise<MarkRemovalRequest> {
  const written = await readAnnotations(handle, { signal });
  const keyOf = (item: ExistingAnnotation): string => markTargetKey('existing', item.id, item.pageIndex);
  const pending = new Set<string | null>([...request.annotations, ...request.measures]);
  const moved = written.filter((item) => pending.has(item.marker)).map(keyOf);
  const keys = new Set(withThreadRecords(moved, written));
  return {
    annotations: [],
    measures: [],
    redactions: request.redactions,
    existing: [
      ...request.existing,
      ...written.filter((item) => keys.has(keyOf(item))).map(({ pageIndex, id }) => ({ pageIndex, id })),
    ],
  };
}

/** Remove the marks named by `keys`; `false` means nothing was removed and nothing is in flight. */
export function removeTargets(host: MarksHost, keys: readonly string[]): boolean {
  const { session, t } = host;
  const request = planMarkRemoval(
    currentMarkTargets(),
    withThreadRecords(keys, knownExistingAnnotations() ?? []),
  );
  if (isEmptyRemoval(request)) return false;
  const tab = session.active;
  const handle = tab === null ? null : (handleFor(tab.id) ?? null);
  if (tab === null || handle === null) return false;
  const blocked = readOnlyReason(session);
  if (blocked !== null) {
    showProblem(t(blocked));
    return false;
  }
  /**
   * A running orphan sweep holds the document too, but this gesture waits for it (it is about to
   * replace the working version) instead of being refused because the shell is busy with its own
   * housekeeping. The lock is taken inside the async block below for the same reason.
   */
  const inFlight = orphanSweepInFlight();
  if (inFlight === null && (isBusy() || operationRunning())) {
    refuseBusy(t);
    return false;
  }
  const count = removalCount(request);

  /**
   * A pending-only removal whose document has engine-side edits is not a pure
   * overlay edit either: deletion adds the step a later undo will come back
   * through, and typed form values are not in a step yet. They are captured
   * first so the deletion's own `before` carries them.
   */
  if (inFlight === null && request.existing.length === 0 && !hasEngineEdits(handle)) {
    session.setOverlays(
      tab.id,
      pruneOverlays(editableOverlays(tab), request) as unknown as JsonValue,
      'ann.remove',
    );
    showChange(t('ann.removed', { count }), session, tab.id);
    return true;
  }

  void (async () => {
    let controller: AbortController | undefined;
    try {
      if (inFlight !== null) await inFlight;
      if (isBusy() || operationRunning()) {
        refuseBusy(t);
        return;
      }
      controller = beginOperation();
      setBusy(true);
      // The version the removal starts from: the one on screen, or the one the sweep left.
      const start = session.active;
      const shown = handleFor(tab.id);
      if (start?.id !== tab.id || shown === undefined) {
        showProblem(t('op.runDropped'));
        return;
      }
      await host.checkpointEngineValues();
      if (controller.signal.aborted) return;
      // Read the tab after the checkpoint: it journals a step of its own, so the
      // version id and the overlay state have both moved on. What must *not* have
      // moved is the document the request was planned against — the tab and the
      // bytes behind it.
      const fresh = session.getSnapshot().tabs.find((item) => item.id === tab.id) ?? null;
      if (
        fresh === null ||
        session.active?.id !== tab.id ||
        workingBytesKey(fresh) !== workingBytesKey(start)
      ) {
        showProblem(t('op.runDropped'));
        return;
      }
      const swept = workingBytesKey(start) !== workingBytesKey(tab);
      const plan = swept ? await requestAfterSweep(request, shown, controller.signal) : request;
      if (plan.existing.length === 0) {
        session.setOverlays(
          fresh.id,
          pruneOverlays(editableOverlays(fresh), plan) as unknown as JsonValue,
          'ann.remove',
        );
        showChange(t('ann.removed', { count }), session, tab.id);
        return;
      }
      const executedSteps: SaveStepDescription[] = [];
      const outcome = await removeMarkTargets(
        documentContext(session, t, fresh, shown),
        plan,
        { signal: controller.signal },
        executedSteps,
        editableOverlays(fresh),
      );
      if (controller.signal.aborted) return;
      if (
        session.active?.id !== tab.id ||
        session.getSnapshot().tabs.find((item) => item.id === tab.id)?.working.id !== fresh.working.id
      ) {
        showProblem(t('op.runDropped'));
        return;
      }
      const next = await applyProducedBytes(
        documentContext(session, t, fresh, shown),
        outcome.bytes,
        outcome.pageCount,
        { key: 'ann.remove', params: { count } },
        outcome.engine,
        outcome.steps,
        { signal: controller.signal },
        outcome.overlays,
      );
      swapHandle(t, fresh.id, next);
      showChange(
        appendWarning(t('ann.removed', { count }), warningLine(stepWarnings(executedSteps), t)),
        session,
        tab.id,
      );
    } catch (error) {
      if (controller?.signal.aborted === true) return;
      showFailure(error, t);
    } finally {
      if (controller !== undefined && endOperation(controller)) setBusy(false);
    }
  })();
  return true;
}
