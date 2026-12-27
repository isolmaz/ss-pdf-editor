/**
 * Save and Export: the two ways a prepared version leaves the editor as a file.
 *
 * Save writes in place when the document has a file handle (and offers "Save as" through the
 * file picker when it has none); Export always downloads a new file — which is also the save
 * where a download is the only way to save at all (see `exportDocument`). Both run on bytes the
 * shell prepared (`prepare-output.ts`) and take the busy flag and the operation controller for
 * the duration.
 */

import { type SessionStore, type SessionTab, sha256Hex, workingPageCount } from 'pdf-model';
import { failureLine, ToolError, type Translator, toToolError } from 'pdf-shared';
import { noticeLine } from '../../notices';
import { downloadFiles } from '../../operations';
import { addRecentDocument } from '../../recent';
import { ensureWriteAccess, putRecentHandle } from '../../recent-handles';
import { type SaveStepDescription, stepWarnings } from '../../save-plan';
import { beginOperation, endOperation, isBusy, refuseBusy } from '../core/core-store';
import { clearToasts, showProblem, showResult } from '../core/toast-store';
import { openStore } from '../open/open-store';
import { keepsCopies, queueDraftWrite } from '../persistence/persistence-store';
import { openRightPanel } from '../shell/shell-store';
import type { PreparedOutput } from './prepare-output';
import {
  conflictFound,
  documentDownloaded,
  fileWritten,
  isSaveLocked,
  saveLocked,
  saveReleased,
} from './save-store';

/** What the shell still holds that Save and Export run on. */
export interface SaveHost {
  readonly session: SessionStore;
  readonly t: Translator;
  /** The checked bytes of `tabId`'s current version (`prepareOutput`), or `null` when it said why not. */
  readonly prepareOutput: (
    tabId: string,
    controller: AbortController,
    executedSteps?: SaveStepDescription[],
  ) => Promise<PreparedOutput | null>;
}

/** What the user decided about a file that changed under the document (`conflict-actions.ts`). */
export interface SaveOptions {
  /**
   * The file the user confirmed overwriting although it differs from what this editor last saw
   * there: the save writes to it, unchecked. Only the answer to the file-changed question sets
   * it, and it carries the file that question was about (`SaveConflict.target`), so the write
   * can only go where the question pointed.
   */
  readonly overwrite?: FileSystemFileHandle;
  /**
   * Choose a destination even though the document has a file of its own, and make the chosen one
   * the document's file: the way out of a conflict that keeps both versions.
   */
  readonly saveAs?: boolean;
}

/** The name a download of `name` is saved under. */
export const pdfName = (name: string): string => (name.toLowerCase().endsWith('.pdf') ? name : `${name}.pdf`);

/** Whether the browser can ask the user where to write a file (File System Access). */
const hasSavePicker = (): boolean => typeof window !== 'undefined' && 'showSaveFilePicker' in window;

/**
 * Says why a write failed and what to do about it. The browser's
 * file errors are told apart by what the user can do: a refused permission is asked for again,
 * a file that is gone, locked or has no room is written elsewhere (Save as, or Export).
 */
function reportSaveFailure(error: unknown, t: Translator): void {
  showProblem(failureLine(error instanceof DOMException ? fileFailure(error) : error, t));
}

function fileFailure(error: DOMException): ToolError {
  const details = { engine: 'fs', engineMessage: error.message };
  switch (error.name) {
    case 'NotAllowedError':
      return new ToolError('permission-denied', details, { cause: error });
    case 'NotFoundError':
    case 'NoModificationAllowedError':
    case 'QuotaExceededError':
      return new ToolError('write-failed', details, { cause: error });
    default:
      return toToolError(error);
  }
}

/** The sha-256 of what a file holds. */
async function contentHash(file: File): Promise<string> {
  return sha256Hex(new Uint8Array(await file.arrayBuffer()));
}

/**
 * Takes the baseline of the file a Save is about to write and returns the check that it still
 * holds it, made when the bytes are ready. Writing in place measures against what the editor
 * last wrote there (`lastWrittenSha256`, which a restored draft remembers; the source hash for
 * a file it never wrote); a file the user confirmed overwriting (`confirmed`) is not measured at
 * all; any other destination against
 * what it holds right now. The destination is read once for its baseline; at the end its size
 * and modified time say whether anything touched it, and only a touched file is read and
 * hashed again — a touch that left the bytes alone is no conflict, a changed byte is.
 */
async function destinationGuard(
  tab: SessionTab,
  file: FileSystemFileHandle,
  confirmed: FileSystemFileHandle | undefined,
): Promise<() => Promise<boolean>> {
  // The user has been asked about this very file and said to overwrite whatever it holds.
  if (file === confirmed) return async () => true;
  if (file === tab.source.handle) {
    const recorded = tab.lastWrittenSha256 ?? tab.source.sha256;
    return async () => (await contentHash(await file.getFile())) === recorded;
  }
  const baseline = await file.getFile();
  const sha256 = await contentHash(baseline);
  return async () => {
    const current = await file.getFile();
    if (current.size === baseline.size && current.lastModified === baseline.lastModified) return true;
    return (await contentHash(current)) === sha256;
  };
}

/**
 * Record that a prepared version left the editor as a file: the version the *preparation*
 * produced, not the one captured before a picker — an edit made while the picker was open must
 * not be recorded as saved. The fact table itself is kept, not a summary of it: the notice says
 * what the write established, and the output keeps the record a later surface can read back.
 */
function recordOutput(session: SessionStore, prepared: PreparedOutput, fileName: string): void {
  const { tab, outputProtection, execution, outputHash, verification } = prepared;
  session.addOutput(tab.id, {
    id: crypto.randomUUID(),
    fromWorkingVersion: tab.working.id,
    fromState: tab.working.stateId,
    encrypted: outputProtection.encrypted,
    steps: execution.steps.map((step) => `${step.engine}:${step.id}`),
    appliedSteps: execution.appliedSteps.map((step) => `${step.engine}:${step.id}`),
    incremental: execution.plan.incremental,
    verification,
    writtenTo: { fileName, savedAt: Date.now(), sha256: outputHash },
  });
}

/**
 * Says that a file was written, with the way to what was checked in it. What could not be compared is
 * told there and is no warning; only something the file does not show as it was typed is a problem.
 */
function reportWritten(
  t: Translator,
  how: 'save' | 'download',
  opened: SessionTab,
  name: string,
  prepared: PreparedOutput,
): void {
  fileWritten({
    name,
    verification: prepared.verification,
    before: opened.source.master.byteLength,
    after: prepared.bytes.byteLength,
  });
  const details = { label: t('op.result.details'), run: () => openRightPanel('download.details') };
  const reason = noticeLine(stepWarnings(prepared.execution.steps), t);
  if (reason === '') showResult(t(`${how}.done`, { name }), details);
  else showProblem(t(`${how}.checkFailed`, { name, reason }), details);
}

/**
 * Save `tabId` (default: the active tab): in place when the document has a file, through the
 * file picker when the browser offers one, as a download otherwise. Resolves whether the
 * version was written.
 *
 * An in-place save writes only over the file it last saw. When the file on disk is something
 * else — changed by another program, or by this editor in an earlier session whose write the
 * restored draft remembers — nothing is written and the file-changed question is asked
 * (`conflictFound`); the answers come back here as `options`.
 */
export async function saveDocument(
  host: SaveHost,
  tabId: string | undefined,
  options: SaveOptions = {},
): Promise<boolean> {
  const { session, t, prepareOutput } = host;
  const tab = session.getSnapshot().tabs.find((item) => item.id === tabId) ?? null;
  if (tab === null) return false;
  if (openStore.get().lockedTabs.has(tab.id)) {
    showProblem(t('cmd.reason.locked'));
    return false;
  }
  if (isSaveLocked() || isBusy()) {
    refuseBusy(t);
    return false;
  }

  /**
   * Ownership is taken **before** anything can await. `showSaveFilePicker` is a
   * promise the user can leave open for minutes, and a second Save (a shortcut, a
   * second click) that starts while it is open would run a second preparation and a
   * second write against the same document — two commits, one of them for bytes the
   * other already replaced. The `finally` below releases it on every path,
   * including cancellation.
   */
  const controller = beginOperation();
  if (controller === null) {
    refuseBusy(t);
    return false;
  }
  saveLocked();
  clearToasts();
  try {
    let target = options.saveAs === true ? undefined : (options.overwrite ?? tab.source.handle);
    // A handle read back from IndexedDB (a restored draft, a reopened recent entry) has
    // no write access until the user grants it: asked here, the first await of the click.
    if (target !== undefined && !(await ensureWriteAccess(target))) {
      throw new ToolError('permission-denied', { engine: 'model' });
    }
    if (target === undefined && hasSavePicker()) {
      try {
        target = await (
          window as unknown as {
            showSaveFilePicker: (opts: unknown) => Promise<FileSystemFileHandle>;
          }
        ).showSaveFilePicker({
          suggestedName: pdfName(tab.name),
          types: [{ description: t('open.pdfFilter'), accept: { 'application/pdf': ['.pdf'] } }],
        });
      } catch (error) {
        if ((error as Error).name === 'AbortError') return false;
        // continue with target = undefined for direct download fallback
      }
    }

    /**
     * The conflict baseline belongs to the file that is about to be written, not to
     * the document that was opened. A newly picked destination is normally empty, and
     * another file the user chose explicitly is theirs to overwrite — comparing either
     * against the *source* hash would reject every Save As that was not a re-save of the
     * original. The in-place path keeps the original/last-written protection.
     */
    const destination =
      target === undefined
        ? undefined
        : { file: target, unchanged: await destinationGuard(tab, target, options.overwrite) };

    const executedSteps: SaveStepDescription[] = [];
    const prepared = await prepareOutput(tab.id, controller, executedSteps);
    if (prepared === null) return false;

    const { tab: preparedTab, bytes } = prepared;
    let { name } = preparedTab;

    if (destination !== undefined) {
      // A changed file is a question, not a failure: the dialog offers overwriting *this* file
      // (confirmed), saving as a new file, or leaving it alone.
      if (!(await destination.unchanged())) {
        conflictFound(tab.id, destination.file);
        return false;
      }

      if (controller.signal.aborted) throw new ToolError('aborted', { engine: 'model' });
      const writable = await destination.file.createWritable();
      try {
        if (controller.signal.aborted) throw new ToolError('aborted', { engine: 'model' });
        await writable.write(bytes as unknown as FileSystemWriteChunkType);
        if (controller.signal.aborted) throw new ToolError('aborted', { engine: 'model' });
        await writable.close();
      } catch (error) {
        await writable.abort().catch(() => undefined);
        throw error;
      }
      // Only now is this handle the document's own file: attaching it before the write
      // succeeded would make the next Save write in place over a file this one never
      // managed to commit.
      session.setHandle(preparedTab.id, destination.file);
      if (destination.file !== tab.source.handle) {
        // The document goes on as the file the user chose, so it carries that file's name.
        name = destination.file.name;
        session.renameTab(preparedTab.id, name);
      }
    } else {
      // Direct download fallback when File System Access is not available
      downloadFiles([{ name: pdfName(tab.name), bytes, mime: 'application/pdf' }]);
    }

    recordOutput(session, prepared, name);
    // A sensitive session leaves no trace on the device; its file is written because the user
    // asked for it, but the start screen must not remember its name, size and page count. The
    // question is asked on the queue removals run on: one that is running has not marked the
    // document yet, and one asked for later takes away what is stored here.
    await queueDraftWrite(async () => {
      if (!session.getSnapshot().tabs.some((item) => item.id === preparedTab.id && keepsCopies(item))) return;
      // The recent entry reopens, and a draft restored later saves over, the file written last.
      if (destination !== undefined && destination.file !== tab.source.handle) {
        await putRecentHandle(preparedTab.id, destination.file);
      }
      // The entry describes the file as it is now, so opening it again finds the same document.
      addRecentDocument({
        id: preparedTab.id,
        name,
        sizeBytes: bytes.byteLength,
        pageCount: workingPageCount(preparedTab),
        sha256: prepared.outputHash,
      });
    });
    if (destination === undefined) reportWritten(t, 'download', tab, pdfName(tab.name), prepared);
    else reportWritten(t, 'save', tab, name, prepared);
    return true;
  } catch (error) {
    // Whoever stopped the save has said so.
    if (!controller.signal.aborted) reportSaveFailure(error, t);
    return false;
  } finally {
    endOperation(controller);
    saveReleased();
  }
}

/**
 * Export: writes the **current version** of `tabId` (default: the active tab) as a new file.
 * Without a File System Access handle this is the only way to keep work — and it must be
 * *this* file, not the bytes the user opened — named as a PDF, as Save names its download.
 */
export async function exportDocument(host: SaveHost, tabId: string | undefined): Promise<void> {
  const { session, t, prepareOutput } = host;
  // Read the tab at call time like every other entry point: the export must write
  // the version the user is looking at, not the one the rendering control saw.
  const tab = session.getSnapshot().tabs.find((item) => item.id === tabId) ?? null;
  if (tab === null) return;
  if (openStore.get().lockedTabs.has(tab.id)) {
    showProblem(t('cmd.reason.locked'));
    return;
  }
  if (isBusy()) {
    refuseBusy(t);
    return;
  }
  const controller = beginOperation();
  if (controller === null) {
    refuseBusy(t);
    return;
  }
  saveLocked();
  clearToasts();
  try {
    const prepared = await prepareOutput(tab.id, controller);
    if (prepared === null) return;

    downloadFiles([{ name: pdfName(tab.name), bytes: prepared.bytes, mime: 'application/pdf' }]);
    documentDownloaded(tab.id, prepared.tab.working.stateId);
    // Where a download is the only way to keep work — no file to write over, no picker to ask
    // for one — Export is the user's Save, and Save's download is recorded as saved: left
    // unrecorded, a document that was exported stays "unsaved" and closing it warns of a loss.
    // A document no file holds yet (`savedState` is `null`) has nothing but this download to
    // keep, so its first Export is its save as well. Anywhere else Export is a copy, and the
    // document stays as dirty as it was.
    if (tab.source.handle === undefined && (!hasSavePicker() || tab.savedState === null)) {
      recordOutput(session, prepared, tab.name);
    }
    reportWritten(t, 'download', tab, pdfName(tab.name), prepared);
  } catch (error) {
    if (!controller.signal.aborted) reportSaveFailure(error, t);
  } finally {
    endOperation(controller);
    saveReleased();
  }
}
