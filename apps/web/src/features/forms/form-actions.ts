/**
 * What the user does with a form: open the dynamic XFA form, save it back, fill one field from
 * the panel, detect fields on a flat page and add the ones they kept. Every handler reads the
 * stores at the moment it runs. The shell's own gates and writers are handed in, because other
 * features share them.
 */

import type { OperationOutcome } from 'pdf-core';
import { fieldValueText } from 'pdf-core/ops/form-value';
import { type SessionStore, workingPageCount } from 'pdf-model';
import { ToolError, type Translator } from 'pdf-shared';
import { fillFormFields, inspectXfa } from '../../lazy-ops';
import { appendWarning, warningLine } from '../../notices';
import { applyProducedBytes, materializeBase } from '../../operations';
import { type SaveStepDescription, withStepWarnings } from '../../save-plan';
import { isBusy, operationRunning, refuseBusy, setBusy } from '../core/core-store';
import { documentContext } from '../core/document';
import { handleFor, swapHandle } from '../core/handles';
import { showChange, showFailure, showResult } from '../core/toast-store';
import { writeDocument } from '../core/write-document';
import type { WriteFileAnnotation } from '../marks/host';
import { withText } from '../selection/settle-text';
import { openRightPanel } from '../shell/shell-store';
import {
  currentDetect,
  currentForms,
  detectCancelled,
  detectFinished,
  detectStarted,
  formsStore,
  xfaFormClosed,
  xfaFormOpened,
} from './forms-store';

/** What the handlers need from the shell. */
export interface FormsHost {
  readonly store: SessionStore;
  readonly t: Translator;
}

/**
 * Open the dynamic XFA form in its dialog, from the bytes of the version on screen. A static
 * XFA, or none, is refused with the reason; a version that landed while the bytes were being
 * read keeps the dialog shut, and so does typed text the document cannot take.
 */
export async function openXfaForm(host: FormsHost): Promise<void> {
  // Saved beside text the page cannot take, the form would be refused, with everything filled in by then.
  await withText({ session: host.store, t: host.t }, () => readXfaForm(host));
}

async function readXfaForm({ store, t }: FormsHost): Promise<void> {
  const tab = store.active;
  const handle = tab === null ? null : (handleFor(tab.id) ?? null);
  if (tab === null || handle === null) return;
  if (isBusy() || operationRunning()) {
    refuseBusy(t);
    return;
  }
  setBusy(true);
  try {
    const bytes = await materializeBase(documentContext(store, t, tab, handle));
    const info = await inspectXfa(bytes);
    if (info === null) throw new ToolError('no-xfa', { engine: 'mupdf' });
    if (info.kind === 'static') throw new ToolError('xfa-static', { engine: 'mupdf' });
    if (store.active?.id === tab.id && store.active.working.id === tab.working.id) {
      xfaFormOpened({ tab, bytes });
    }
  } catch (error) {
    showFailure(error, t);
  } finally {
    setBusy(false);
  }
}

/**
 * The XFA dialog's verified bytes become the tab's next working version. The dialog covers the messages
 * of the page, so what keeps the bytes out is thrown for it to say.
 */
export async function saveXfaForm(
  outcome: OperationOutcome & { readonly changed: number },
  host: FormsHost,
): Promise<void> {
  const { store, t } = host;
  const form = formsStore.get().xfaForm;
  if (form === null) return;
  let failure: unknown = new ToolError('document-changed', { engine: 'model' });
  const saved = await writeDocument(
    { session: store, t },
    async ({ tab, context, signal }) => {
      const next = await applyProducedBytes(
        context,
        outcome.bytes,
        workingPageCount(tab),
        { key: 'xfa.note.dataSaved', params: { count: outcome.changed } },
        outcome.report.engine,
        outcome.report.steps,
        { signal },
      ).catch((error: unknown) => {
        failure = error;
        throw error;
      });
      swapHandle(t, tab.id, next);
      xfaFormClosed();
      showChange(t('xfa.fill.saved', { count: outcome.changed }), store, tab.id);
    },
    { tabId: form.tab.id, workingId: form.tab.working.id },
  );
  if (!saved) throw failure;
}

/**
 * One field filled from the panel: the value goes through the same operation the dialog uses,
 * then the produced bytes become the tab's working version — so the change is journaled,
 * undoable and visible in the viewer like every other edit.
 *
 * A write that would repeat the value the document already holds is dropped here, at the
 * single point every fill goes through. The inline control commits on blur as well as on
 * submit, so without this one edit arrives as several identical writes, each a working version, a
 * journal entry and an inventory reload, and a press that lands during that churn does nothing.
 * The operation is the same one the dialog uses; only a no-op is skipped.
 *
 * `false` when the value is not in the document: refused while another operation runs, stopped or
 * failed.
 */
export async function fillField(name: string, value: string | boolean, host: FormsHost): Promise<boolean> {
  const { store, t } = host;
  const shown = store.active;
  if (shown === null) return false;
  const current = currentForms(shown)?.fields?.find((field) => field.name === name);
  if (current !== undefined && fieldValueText(current.value) === String(value)) return true;
  return writeDocument({ session: store, t }, async ({ tab, context, signal }) => {
    const executed: SaveStepDescription[] = [];
    const base = await materializeBase(context, { signal }, executed);
    const outcome = withStepWarnings(await fillFormFields(base, [{ name, value }], { signal }), executed);
    const next = await applyProducedBytes(
      context,
      outcome.bytes,
      workingPageCount(tab),
      { key: 'form.note.filled', params: { count: 1 } },
      outcome.report.engine,
      outcome.report.steps,
      { signal },
    );
    swapHandle(t, tab.id, next);
    const warnings = outcome.report.notes.filter((entry) => entry.kind === 'warning');
    showChange(
      appendWarning(t('op.result.applied', { label: t('panel.forms') }), warningLine(warnings, t)),
      store,
      tab.id,
    );
  });
}

/**
 * Detect fields: a read of the working bytes (`pdf-core/ops/form-detect.ts`), so nothing is
 * journaled and nothing can be lost. The result is only kept while it still describes the
 * version it was read from; a version that landed in the meantime drops it.
 */
export async function startFormDetect(host: FormsHost): Promise<void> {
  const { store, t } = host;
  const tab = store.active;
  const handle = tab === null ? null : (handleFor(tab.id) ?? null);
  if (tab === null || handle === null) return;
  if (isBusy()) {
    refuseBusy(t);
    return;
  }
  const version = tab.working.id;
  openRightPanel('tools.form-detect');
  detectStarted(tab.id, version);
  try {
    const base = await materializeBase(documentContext(store, t, tab, handle));
    // A dynamic chunk: the detector stays out of the shell's first paint.
    const { detectFormFields } = await import('pdf-core/ops/form-detect');
    const detection = await detectFormFields(base, { signal: new AbortController().signal });
    detectFinished(tab.id, version, detection);
    if (detection.candidates.length === 0) showResult(t('formDetect.panel.none'));
  } catch (error) {
    detectCancelled();
    showFailure(error, t);
  }
}

/**
 * Add the candidates the user kept as real form fields: one journal step that undo takes back
 * whole, written through the same boundary as a placed stamp. The operation reads the result
 * back (name, type, page, rectangle) before it returns.
 */
export function applyFormDetect(
  host: Pick<FormsHost, 'store' | 't'> & { readonly writeFileAnnotation: WriteFileAnnotation },
): void {
  const review = currentDetect(host.store.active);
  if (review?.detection == null || review.phase !== 'review') return;
  const kept = review.detection.candidates.filter((candidate) => !review.removed.has(candidate.id));
  if (kept.length === 0) return;
  openRightPanel('tools.form-detect');
  host.writeFileAnnotation(
    { key: 'formDetect.note.created', params: { count: kept.length } },
    async (base, signal) => {
      // A dynamic chunk: the detector stays out of the shell's first paint.
      const { createDetectedFields } = await import('pdf-core/ops/form-detect');
      return await createDetectedFields(base, kept, { signal });
    },
    host.t('formDetect.done', { count: kept.length }),
  );
}
