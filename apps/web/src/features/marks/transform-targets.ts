/** Geometry changes share deletion's frozen-version and engine-delta boundary. */

import type { MarkTransform } from 'pdf-core/ops/annotation-transform';
import { transformPdfAnnotations } from 'pdf-core/ops/annotation-transform';
import { type JsonValue, workingBytesKey } from 'pdf-model';
import { planMarkTransform } from '../../annotation-interaction';
import { appendWarning, warningLine } from '../../notices';
import { applyProducedBytes, hasEngineEdits, materializeBase } from '../../operations';
import { type SaveStepDescription, stepWarnings } from '../../save-plan';
import { knownExistingAnnotations } from '../annotations/annotations-store';
import { isBusy, operationRunning } from '../core/core-store';
import { canEdit } from '../core/document';
import { handleFor, swapHandle } from '../core/handles';
import { showChange, showProblem } from '../core/toast-store';
import { writeDocument } from '../core/write-document';
import type { MarksHost } from './host';
import { currentMarkTargets } from './marks-store';
import { editableOverlays } from './overlays';

/** Move or rotate the marks named by `keys`; `false` means nothing started. */
export function transformTargets(
  host: MarksHost,
  keys: readonly string[],
  transform: MarkTransform,
): boolean {
  const { session, t } = host;
  const tab = session.active;
  const handle = tab === null ? null : (handleFor(tab.id) ?? null);
  if (tab === null || handle === null || knownExistingAnnotations() === null) return false;
  if (isBusy() || operationRunning() || !canEdit(session)) return false;
  if (transform.dx === 0 && transform.dy === 0 && transform.rotation === 0) return false;
  const targets = currentMarkTargets();
  const wanted = new Set(keys);
  const count = targets.filter((target) => wanted.has(target.key)).length;
  if (count === 0) return false;
  const current = editableOverlays(tab);
  const plan = planMarkTransform(current, targets, keys, transform);
  if (plan.existing.length === 0 && !hasEngineEdits(handle)) {
    session.setOverlays(
      tab.id,
      {
        ...current,
        annotations: plan.annotations,
        measures: plan.measures,
        redactions: plan.redactions,
      } as unknown as JsonValue,
      'ann.transform',
    );
    showChange(t('ann.transformed', { count }), session, tab.id);
    return true;
  }
  // Marks of this session that a text write puts into the file are other marks there.
  const pending = targets.some(
    ({ key, family }) => wanted.has(key) && (family === 'annotation' || family === 'measure'),
  );
  void writeDocument(host, async ({ tab: start, context, signal }) => {
    await host.checkpointEngineValues();
    if (signal.aborted) return;
    const fresh = session.active;
    if (
      fresh?.id !== tab.id ||
      workingBytesKey(fresh) !== workingBytesKey(start) ||
      (pending && workingBytesKey(start) !== workingBytesKey(tab))
    ) {
      showProblem(t('op.runDropped'));
      return;
    }
    const before = editableOverlays(fresh);
    const nextPlan = planMarkTransform(before, targets, keys, transform);
    const after = {
      ...before,
      annotations: nextPlan.annotations,
      measures: nextPlan.measures,
      redactions: nextPlan.redactions,
    };
    const executedSteps: SaveStepDescription[] = [];
    if (nextPlan.existing.length === 0) {
      session.setOverlays(fresh.id, after as unknown as JsonValue, 'ann.transform');
    } else {
      // Keep pending marks outside the bytes. Otherwise the untouched PDF
      // version and the transformed overlay would both paint the same mark.
      const writing = { ...context, tab: fresh };
      const base = await materializeBase(writing, { signal }, executedSteps, {
        ...before,
        annotations: [],
        measures: [],
      });
      const outcome = await transformPdfAnnotations(
        base,
        { targets: nextPlan.existing, transform },
        { signal },
      );
      const next = await applyProducedBytes(
        writing,
        outcome.bytes,
        outcome.report.pageCount,
        { key: 'ann.transform' },
        outcome.report.engine,
        [...executedSteps.map((step) => step.id), ...outcome.report.steps],
        { signal },
        after,
      );
      swapHandle(t, fresh.id, next);
    }
    showChange(
      appendWarning(t('ann.transformed', { count }), warningLine(stepWarnings(executedSteps), t)),
      session,
      tab.id,
    );
  });
  return true;
}
