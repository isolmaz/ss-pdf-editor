/** The offline-readiness commands: what the worker's cache holds, and filling it. */

import type { MessageKey, Translator } from 'pdf-shared';
import { appendWarning } from '../../notices';
import {
  EDITING_CAPABILITIES,
  incompleteCapabilities,
  type OfflineCapability,
  OPTIONAL_CAPABILITIES,
  type OptionalCapability,
  PREPARED_CAPABILITIES,
  prepareOffline,
  requestOfflineReadiness,
  type WorkerReadiness,
} from '../../offline';
import { showProblem, showResult, takeBackMessage } from '../core/toast-store';

/** What each package lets the user do, in their words. */
const CAPABILITY_NAMES: Readonly<Record<OfflineCapability, MessageKey>> = {
  core: 'offline.part.core',
  app: 'offline.part.app',
  convert: 'offline.part.convert',
  pdfjs: 'offline.part.pdfjs',
  mupdf: 'offline.part.mupdf',
  fonts: 'offline.part.fonts',
  tesseract: 'offline.part.tesseract',
  pdfa: 'offline.part.pdfa',
};

/** What the last of these commands said. */
let said: string | null = null;

function say(show: (text: string) => void, text: string): void {
  said = text;
  show(text);
}

/** A command that starts takes back what the last one said: it no longer holds. */
function takeBack(): void {
  if (said !== null) takeBackMessage(said);
}

/** Every package `readiness` says is not all there; `null` when it does not say. */
function missingFrom(readiness: WorkerReadiness | null): readonly OfflineCapability[] | null {
  if (readiness === null) return null;
  return incompleteCapabilities(readiness, [...PREPARED_CAPABILITIES, ...OPTIONAL_CAPABILITIES]);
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
  takeBack();
  const readiness = await requestOfflineReadiness();
  if (readiness === null) {
    say(showProblem, t('offline.unavailable'));
    return;
  }
  const missing = missingFrom(readiness);
  if (missing === null) {
    say(showProblem, t('offline.unknown'));
    return;
  }
  const line = missingLine(missing, EDITING_CAPABILITIES, t);
  const ready = line === null || missing.every((name) => !EDITING_CAPABILITIES.includes(name));
  // "Ready" alone would promise the conversions and the optional tools too.
  say(showResult, ready ? appendWarning(t('offline.ready'), line) : line);
}

/**
 * Fill the cache for what editing and the file conversions need, and for the optional tool `extra`
 * when the user asked for one.
 *
 * A preparation that was interrupted is not rounded up to success: `failed` is the
 * paths that did not arrive, and it is reported with the count that did — the failure
 * mode this command exists to make visible is the user believing a half-downloaded
 * package is ready. Readiness is re-read afterwards, so the sentence after the work
 * describes the cache as it now is rather than as the pass intended it.
 */
export async function prepareOfflinePackages(t: Translator, extra?: OptionalCapability): Promise<void> {
  takeBack();
  const needed = extra === undefined ? PREPARED_CAPABILITIES : [...PREPARED_CAPABILITIES, extra];
  const result = await prepareOffline(needed);
  // The deletion that ended it has said what became of the files.
  if (result === 'stopped') return;
  if (result === null) {
    say(showProblem, t('offline.unavailable'));
    return;
  }
  if (result.failed.length > 0) {
    say(showProblem, t('offline.prepareFailed', { count: result.prepared, failed: result.failed.length }));
    return;
  }
  const done = t('offline.prepared', { count: result.prepared });
  const missing = missingFrom(await requestOfflineReadiness());
  say(
    showResult,
    appendWarning(done, missing === null ? t('offline.unknown') : missingLine(missing, needed, t)),
  );
}

/**
 * Has the service worker complete the offline copy of everything editing needs, without a word to
 * the user: a part that is already there costs nothing, and a copy that stayed half filled is
 * completed at the next start.
 *
 * A release that is installed and waits is asked instead of the one it replaces, so that the first
 * start on it can already be offline. Not where the user asks the browser to save data: there the
 * settings' Prepare button is the only way.
 */
export async function fillOfflineCopy(): Promise<void> {
  const { connection, serviceWorker } = navigator as Navigator & {
    readonly connection?: { readonly saveData?: boolean };
    readonly serviceWorker?: ServiceWorkerContainer;
  };
  if (serviceWorker === undefined || connection?.saveData === true) return;

  const ask = (worker: ServiceWorker | null) =>
    worker?.postMessage({ type: 'FILL_CACHE', capabilities: EDITING_CAPABILITIES });
  const askOnceInstalled = (worker: ServiceWorker | null) =>
    worker?.addEventListener('statechange', () => {
      if (worker.state === 'installed') ask(worker);
    });

  const registration = await serviceWorker.ready;
  ask(registration.waiting ?? registration.active);
  askOnceInstalled(registration.installing);
  registration.addEventListener('updatefound', () => askOnceInstalled(registration.installing));
}
