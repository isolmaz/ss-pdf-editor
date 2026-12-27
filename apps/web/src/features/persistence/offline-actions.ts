/** The offline-readiness commands: what the worker's cache holds, and filling it. */

import type { MessageKey, Translator } from 'pdf-shared';
import { appendWarning } from '../../notices';
import {
  EDITING_CAPABILITIES,
  incompleteCapabilities,
  type OfflineCapability,
  OPTIONAL_CAPABILITIES,
  type OptionalCapability,
  prepareOffline,
  requestOfflineReadiness,
  type WorkerReadiness,
} from '../../offline';
import { showProblem, showResult } from '../core/toast-store';

/** What each package lets the user do, in their words. */
const CAPABILITY_NAMES: Readonly<Record<OfflineCapability, MessageKey>> = {
  core: 'offline.part.core',
  app: 'offline.part.app',
  pdfjs: 'offline.part.pdfjs',
  mupdf: 'offline.part.mupdf',
  fonts: 'offline.part.fonts',
  tesseract: 'offline.part.tesseract',
  pdfa: 'offline.part.pdfa',
};

/** Every package `readiness` says is not all there; `null` when it does not say. */
function missingFrom(readiness: WorkerReadiness | null): readonly OfflineCapability[] | null {
  if (readiness === null) return null;
  return incompleteCapabilities(readiness, [...EDITING_CAPABILITIES, ...OPTIONAL_CAPABILITIES]);
}

/** Names what is missing: as an unfinished package when `needed` has any of it, else as left out. */
function missingLine(
  missing: readonly OfflineCapability[],
  needed: readonly OfflineCapability[],
  t: Translator,
): string | null {
  if (missing.length === 0) return null;
  const facts = missing.map((name) => t(CAPABILITY_NAMES[name])).join(', ');
  return missing.some((name) => needed.includes(name))
    ? t('offline.incomplete', { count: missing.length, facts })
    : t('offline.leftOut', { facts });
}

/**
 * Offline readiness: what the worker's cache actually holds for **this build**, said as it is.
 *
 * No worker to ask, a worker that has no list to check its cache against and an incomplete cache
 * are three different answers, because each has a different way out.
 */
export async function checkOffline(t: Translator): Promise<void> {
  const readiness = await requestOfflineReadiness();
  if (readiness === null) {
    showProblem(t('offline.unavailable'));
    return;
  }
  const missing = missingFrom(readiness);
  if (missing === null) {
    showProblem(t('offline.unknown'));
    return;
  }
  const line = missingLine(missing, EDITING_CAPABILITIES, t);
  const ready = line === null || missing.every((name) => !EDITING_CAPABILITIES.includes(name));
  // "Ready" alone would promise the optional tools too.
  if (ready) showResult(appendWarning(t('offline.ready'), line));
  else showProblem(line);
}

/**
 * Fill the cache for what editing needs, and for the optional tool `extra` when the user asked for
 * one.
 *
 * A preparation that was interrupted is not rounded up to success: `failed` is the
 * paths that did not arrive, and it is reported with the count that did — the failure
 * mode this command exists to make visible is the user believing a half-downloaded
 * package is ready. Readiness is re-read afterwards, so the sentence after the work
 * describes the cache as it now is rather than as the pass intended it.
 */
export async function prepareOfflinePackages(t: Translator, extra?: OptionalCapability): Promise<void> {
  const needed = extra === undefined ? EDITING_CAPABILITIES : [...EDITING_CAPABILITIES, extra];
  const result = await prepareOffline(needed);
  if (result === null) {
    showProblem(t('offline.unavailable'));
    return;
  }
  if (result.failed.length > 0) {
    showProblem(t('offline.prepareFailed', { count: result.prepared, failed: result.failed.length }));
    return;
  }
  const done = t('offline.prepared', { count: result.prepared });
  const missing = missingFrom(await requestOfflineReadiness());
  showResult(appendWarning(done, missing === null ? t('offline.unknown') : missingLine(missing, needed, t)));
}
