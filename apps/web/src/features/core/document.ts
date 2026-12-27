/**
 * What an operation on the document on screen asks of the shell: the context it runs in, the
 * device tier's verdict on the document and whether the document may be edited now. Every
 * helper reads the stores **at the moment it is called**, so a handler never acts on the
 * render it was created in.
 */

import type { PdfDocumentHandle } from 'pdf-core/engines/pdfjs-handle';
import { type SessionStore, type SessionTab, workingPageCount } from 'pdf-model';
import {
  checkDocumentLimits,
  type DeviceTier,
  detectDeviceTier,
  type LimitVerdict,
  type MessageKey,
  type Translator,
} from 'pdf-shared';
import type { DocumentContext } from '../../operations';
import { openStore } from '../open/open-store';
import { saveStore } from '../save/save-store';
import { isBusy, operationRunning, refuseBusy } from './core-store';
import { handleFor } from './handles';
import { showProblem, showResult } from './toast-store';

let tier: DeviceTier | null = null;

/** The device tier this browser is, read once: it does not change while the page is open. */
export function deviceTier(): DeviceTier {
  tier ??= detectDeviceTier();
  return tier;
}

/** The context an operation on `tab` (rendered by `handle`) runs in. */
export function documentContext(
  session: SessionStore,
  t: Translator,
  tab: SessionTab,
  handle: PdfDocumentHandle,
): DocumentContext {
  return { store: session, t, tab, handle };
}

/** The tier's verdict on `tab`'s current bytes and page count; `null` for no tab. */
export function documentVerdict(tab: SessionTab | null, forTier: DeviceTier): LimitVerdict {
  if (tab === null) return checkDocumentLimits(forTier, 0, 0);
  const currentBytes = tab.working.produced?.bytes.byteLength ?? tab.source.size;
  return checkDocumentLimits(forTier, workingPageCount(tab), currentBytes);
}

export interface EditInput {
  readonly tab: SessionTab | null;
  readonly handle: PdfDocumentHandle | null;
  /** The viewer's document is `handle`: what is on screen is the engine handle the tab owns. */
  readonly viewerShowsHandle: boolean;
  readonly verdict: LimitVerdict;
  /** The tab is a protected document nothing can be written to. */
  readonly locked: boolean;
  readonly busy: boolean;
}

/**
 * The rule for editing: a document the viewer shows (its engine handle is the one on screen),
 * that the tier allows editing, is not protected and is not held by an operation.
 */
export function isEditable({ tab, handle, viewerShowsHandle, verdict, locked, busy }: EditInput): boolean {
  return (
    tab !== null &&
    handle !== null &&
    viewerShowsHandle &&
    verdict.kind !== 'viewing-only' &&
    !locked &&
    !busy
  );
}

/** Whether the active document may be edited **now**. */
export function canEdit(session: SessionStore): boolean {
  return readOnlyReason(session) === null && !isBusy();
}

/**
 * Why the active document takes no edits, or `null` when it does. An operation holding the
 * document is not such a reason: that one passes, and has its own sentence (`refuseBusy`).
 */
export function readOnlyReason(session: SessionStore, tier: DeviceTier = deviceTier()): MessageKey | null {
  const tab = session.active;
  if (tab !== null && openStore.get().lockedTabs.has(tab.id)) return 'locked.banner';
  const verdict = documentVerdict(tab, tier);
  if (verdict.kind === 'viewing-only') {
    return verdict.reason === 'pages' ? 'limit.viewingOnly.pages' : 'limit.viewingOnly.bytes';
  }
  const handle = tab === null ? undefined : handleFor(tab.id);
  // Until the viewer shows the handle the tab owns, the document is still opening.
  return handle !== undefined && saveStore.get().viewer?.document === handle ? null : 'open.progress';
}

/** Refuse an edit the active document cannot take now, saying why; `true` when it was refused. */
export function refuseEdit(session: SessionStore, t: Translator): boolean {
  const reason = readOnlyReason(session);
  // A document still opening passes by itself; the other reasons do not.
  if (reason === 'open.progress') showResult(t(reason));
  else if (reason !== null) showProblem(t(reason));
  else if (isBusy() || operationRunning()) refuseBusy(t);
  else return false;
  return true;
}
