/**
 * The writer pipeline: what happens after a MuPDF writer ran on the working document.
 *
 * Three panels reach a MuPDF writer this way (layer state, attachments add and remove), and the
 * rules they share are the ones that are easy to get subtly wrong: a report that changed nothing
 * must not be journaled (`incremental: true` is the op's own "same bytes back"), the notice
 * carries every note the report is not merely preserving — warnings and losses included, because
 * a panel has no report surface — and the handle swap is what makes the produced bytes the
 * working version.
 */

import type { OperationOutcome } from 'pdf-core';
import type { LayerWriteRequest } from 'pdf-core/ops/layer-write';
import type { MessageKey } from 'pdf-shared';
import { applyLayerWrite } from '../../lazy-ops';
import { applyProducedBytes, materializeBase } from '../../operations';
import { type SaveStepDescription, withStepWarnings } from '../../save-plan';
import { swapHandle } from '../core/handles';
import { showChange, showResult } from '../core/toast-store';
import { type DocumentWrite, writeDocument } from '../core/write-document';
import type { WriterHost } from './host';

/**
 * A writer ran on the working document: journal it, swap the handle, and say what the
 * report said.
 */
export async function applyWriterOutcome(
  host: WriterHost,
  { tab, context, signal }: DocumentWrite,
  outcome: OperationOutcome,
  labelKey: MessageKey,
): Promise<void> {
  const { t } = host;
  if (outcome.report.incremental) {
    const unchanged = outcome.report.notes.find((entry) => entry.kind !== 'preserved');
    showResult(unchanged === undefined ? t(labelKey) : t(unchanged.key, unchanged.params ?? {}));
    return;
  }
  const next = await applyProducedBytes(
    context,
    outcome.bytes,
    outcome.report.pageCount,
    { key: labelKey },
    outcome.report.engine,
    outcome.report.steps,
    { signal },
  );
  swapHandle(t, tab.id, next);
  const spoken = outcome.report.notes
    .filter((entry) => entry.kind !== 'preserved')
    .map((entry) => t(entry.key, entry.params ?? {}));
  showChange(spoken.length === 0 ? t(labelKey) : spoken.join(' '), host.session, tab.id);
}

/**
 * The layers panel writes the view state it shows into the file
 * (“layers (OCG) view/edit”).
 *
 * The panel holds the engine's view state and no bytes; this file holds the bytes and
 * no view, so the request travels from there to here — the same ownership rule every
 * other write follows. The bytes are the *working* document, session marks included,
 * so a layer write cannot drop an annotation the user has drawn but not yet saved.
 */
export async function writeLayers(host: WriterHost, request: LayerWriteRequest): Promise<void> {
  await writeDocument(host, async (write) => {
    const { context, signal } = write;
    const executed: SaveStepDescription[] = [];
    const bytes = await materializeBase(context, { signal }, executed);
    const outcome = withStepWarnings(await applyLayerWrite(bytes, request, { signal }), executed);
    await applyWriterOutcome(host, write, outcome, 'panel.layers');
  });
}
