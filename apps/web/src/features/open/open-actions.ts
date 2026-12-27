/**
 * How a document comes in: a picked, dropped or reopened file, bytes another operation
 * produced, and a file in another format converted first. Files open one at a time: one that
 * arrives while another is loading waits for it (`inTurn`).
 *
 * The feature's own state is `open-store.ts`. What the shell still holds — the session, the
 * translator, the device tier, the busy gate's abort controller and the viewer reset an
 * open performs — arrives as `OpenDeps`; the busy gate is read **at call time**.
 */

import { openWithPdfjs, type PdfDocumentHandle } from 'pdf-core/engines/pdfjs-handle';
import {
  CONVERT_PICKER_ACCEPT,
  convertFormatOf,
  formatLabel,
  isImageName,
  pdfNameFor,
  unsupportedDocumentKind,
} from 'pdf-core/ops/convert-formats';
import { type SessionStore, sha256Hex, sourceKeyFor } from 'pdf-model';
import { checkDocumentLimits, type DeviceTier, failureLine, ToolError, type Translator } from 'pdf-shared';
import { convertToPdf, imagesToPdf, repairDocument } from '../../lazy-ops';
import { appendWarning, storedCopyWarning } from '../../notices';
import { addRecentDocument, type RecentDocumentItem } from '../../recent';
import { getRecentHandle, putRecentHandle, reopenFromHandle } from '../../recent-handles';
import { beginOperation, endOperation, isBusy, operationRunning, setBusy } from '../core/core-store';
import { adoptHandle } from '../core/handles';
import { clearToasts, showFailure, showProblem, showResult } from '../core/toast-store';
import { reportOpened } from '../dialogs/dialogs-store';
import { restoreDraft } from '../persistence/draft-restore';
import { forgetDraft } from '../persistence/draft-vault';
import { draftStorage, keepsCopies, queueDraftWrite, sourceStored } from '../persistence/persistence-store';
import {
  askPassword,
  beginOpening,
  clearPageSelection,
  dropHomeCommand,
  endOpening,
  hideStartScreen,
  lockTab,
  type OpenFailure,
  type OpenNote,
  type OpenQueue,
  openingFailed,
  openStore,
} from './open-store';
import { hasDamagedIndex, pdfHeaderAt } from './pdf-bytes';

/** What the shell still holds that the open handlers run on. */
export interface OpenDeps {
  readonly session: SessionStore;
  readonly t: Translator;
  readonly tier: DeviceTier;
  /** The viewer goes back to the first page of the document that just opened. */
  readonly setCurrentPage: (pageIndex: number) => void;
}

/**
 * The hidden `<input type="file">` behind the start screen's button, and behind Open when the
 * browser has no File System Access picker. `OpenFileInput` attaches it.
 */
export const fileInput: { current: HTMLInputElement | null } = { current: null };

/** Ask for files with the hidden input: one, or as many as the user picks. */
export function pickWithInput({ multiple }: { readonly multiple: boolean }): void {
  const input = fileInput.current;
  if (input === null) return;
  input.multiple = multiple;
  input.click();
}

/**
 * Open a document with the engine and fingerprint its bytes, side by side — the two only
 * read the bytes, so neither waits for the other. `Promise.all` would reject on the first
 * failure and abandon the other half: a fingerprint that fails after the engine opened the
 * document left that handle (a pdf.js worker and its parsed document) alive with no owner.
 * Both halves are awaited here, a handle the other half's failure made useless is destroyed,
 * and the error thrown is the engine's when it failed (a password request is its answer), else
 * the fingerprint's.
 */
export async function openAndFingerprint(
  opening: Promise<PdfDocumentHandle>,
  fingerprinting: Promise<string>,
): Promise<readonly [PdfDocumentHandle, string]> {
  const [opened, fingerprint] = await Promise.allSettled([opening, fingerprinting]);
  if (opened.status === 'fulfilled' && fingerprint.status === 'fulfilled') {
    return [opened.value, fingerprint.value];
  }
  if (opened.status === 'fulfilled') await opened.value.destroy().catch(() => undefined);
  throw opened.status === 'rejected' ? opened.reason : (fingerprint as PromiseRejectedResult).reason;
}

/** What came of one file: something to say about its document, or why there is none. Neither when the user gave it up or is asked for its password. */
interface OpenOutcome {
  readonly note?: Omit<OpenNote, 'name'>;
  readonly failure?: Omit<OpenFailure, 'name'>;
}

const noted = (text: string | null): OpenOutcome => (text === null ? {} : { note: { text } });

/** Says what came of `fileCount` files: a lone file's note as it is, else each under its file's name. */
function reportNotes(fileCount: number, notes: readonly OpenNote[]): void {
  const [first] = notes;
  if (first === undefined) return;
  if (fileCount === 1) showResult(first.text, first.action);
  else showResult(notes.map(({ name, text }) => `${name}: ${text}`).join(' '));
}

/** The open handlers, bound to the shell's deps. */
export interface OpenActions {
  /** Open `file` (with its handle for in-place save, and its password when it is protected). */
  readonly openFile: (file: File, fileHandle?: FileSystemFileHandle, password?: string) => Promise<void>;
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
  /** Convert a Word, Excel, HTML, text or image file and open the PDF. */
  readonly convertAndOpen: (file: File) => Promise<void>;
  /** Repair a file that did not open and open the copy; the file itself stays as it is. */
  readonly repairAndOpen: (file: File) => Promise<void>;
  /** The user gave up on a protected file after a refused password. */
  readonly passwordGivenUp: (name: string) => void;
  /** The fire-and-forget way in: every failure is reported. */
  readonly openFromSurface: (file: File, handle?: FileSystemFileHandle) => Promise<void>;
  /** Several files at once, one tab each. */
  readonly openFilesFromSurface: (
    files: readonly File[],
    fileHandles?: readonly (FileSystemFileHandle | null)[],
  ) => Promise<void>;
  /** Ask for files with the File System Access picker, or the plain input without it. */
  readonly openViaPicker: () => Promise<void>;
  /** A recent-documents entry picked on the start screen. */
  readonly selectRecent: (item: RecentDocumentItem) => Promise<void>;
}

export function createOpenActions(deps: OpenDeps): OpenActions {
  const { session, t, tier, setCurrentPage } = deps;

  /**
   * Handle `file` after the files already being opened: an open holds the busy gate until it
   * settles. `open` resolves with what came of its file. When it fails
   * unexpectedly the user is told so like of any other failure, and the next file still gets its
   * turn: most surfaces that open a file have no promise to await. What there is to say about the
   * files is said once, when the last one is done. A file opened again with its password
   * (`answered`) is one of the files already counted: what was said of the others stays, and its
   * own line joins theirs. A message on screen follows the rules of `toast-store.ts`; the list on the
   * start screen goes with that screen, so it is taken along and said over the document.
   */
  function inTurn(file: File, open: () => Promise<OpenOutcome>, answered = false): Promise<void> {
    const { queue, unanswered, passwordPrompt, failures: listed } = openStore.get();
    // A file dropped while a password is asked for joins the files that question came with.
    const joins = answered || passwordPrompt !== null;
    const before = queue ?? (joins && unanswered !== null ? { ...unanswered, failures: listed } : null);
    if (before === null) {
      clearToasts();
      openingFailed([]);
    }
    const fileCount = before === null ? 1 : before.fileCount + (answered ? 0 : 1);
    let settle = (): void => undefined;
    const tail = new Promise<void>((resolve) => {
      settle = resolve;
    });
    openStore.set({
      queue: { tail, fileCount, notes: before?.notes ?? [], failures: before?.failures ?? [] },
    });
    const run = async (): Promise<void> => {
      let outcome: OpenOutcome;
      try {
        outcome = await open();
      } catch (error) {
        outcome = { failure: { reason: failureLine(error, t, 'corrupt-document') } };
      }
      const { note, failure } = outcome;
      const { name } = file;
      // A tool picked on the start screen waits for this document, which never comes: it must not
      // run on whatever is opened next.
      if (failure !== undefined) dropHomeCommand();
      // The queue is there until its last file is done, and this is one of them.
      const now = openStore.get().queue as OpenQueue;
      const notes = note === undefined ? now.notes : [...now.notes, { name, ...note }];
      const failures = failure === undefined ? now.failures : [...now.failures, { name, ...failure }];
      const last = now.tail === tail;
      const { passwordPrompt, unanswered: said } = openStore.get();
      openStore.set(
        last
          ? { queue: null, unanswered: passwordPrompt === null ? null : { fileCount: now.fileCount, notes } }
          : { queue: { ...now, notes, failures } },
      );
      if (last) {
        reportFailures(failures);
        // Notes with nothing added to them are on screen already, or closed.
        if (notes !== said?.notes) reportNotes(now.fileCount, notes);
      }
      settle();
    };
    return queue === null ? run() : queue.tail.then(run);
  }

  /** The start screen shows failures itself; over an open document they are a message. */
  function reportFailures(failures: readonly OpenFailure[]): void {
    const [first] = failures;
    if (first === undefined) return;
    if (session.active === null || openStore.get().showHomeScreen) {
      openingFailed(failures);
      return;
    }
    const text = failures.map(({ name, reason }) => `${t('start.failed', { name })}. ${reason}`).join(' ');
    const { damaged } = first;
    const other = { label: t('start.chooseOther'), run: () => pickWithInput({ multiple: true }) };
    if (failures.length === 1 && damaged !== undefined) {
      showProblem(text, { label: t('start.repair'), run: () => void repairAndOpen(damaged) }, other);
    } else showProblem(text, other);
  }

  /** Refused because something else holds the document. */
  const refused = (): OpenOutcome => ({ failure: { reason: t('open.refusedBusy') } });

  /**
   * Keep a recovery copy of a tab that just opened, and the handle that reopens its file. A write
   * that fails (storage full, OPFS unavailable) costs the copy, never the document: the resolved
   * value is the sentence that says so. The tab can be closed, marked sensitive or purged before or
   * while the copy is written, and then nothing of it stays. It is written on the queue a removal
   * goes through, so a removal finds the copy finished: the browser removes no file being written.
   */
  async function keepRecoveryCopy(
    tabId: string,
    sha256: string,
    bytes: Uint8Array,
    fileHandle?: FileSystemFileHandle,
  ): Promise<string | null> {
    const isKept = (): boolean =>
      session.getSnapshot().tabs.some((item) => item.id === tabId && keepsCopies(item));
    try {
      await queueDraftWrite(async () => {
        if (!isKept()) return;
        const sourceKey = sourceKeyFor(tabId, sha256);
        await draftStorage().putSource(sourceKey, bytes);
        sourceStored(tabId, sourceKey);
        if (!isKept()) await forgetDraft(session, tabId);
        // A reference to the file, never its bytes.
        else if (fileHandle !== undefined) await putRecentHandle(tabId, fileHandle);
      });
      return null;
    } catch (error) {
      return storedCopyWarning(error, t);
    }
  }

  /** Why the engine could not open `file`; `bytes` is `null` when they were never read. */
  function openFailure(
    error: unknown,
    file: File,
    bytes: Uint8Array | null,
  ): NonNullable<OpenOutcome['failure']> {
    const known = error instanceof ToolError;
    if (bytes === null && !known) return { reason: t('open.unreadable') };
    const toolError = known ? error : new ToolError('corrupt-document', { engine: 'model' });
    if (bytes === null || toolError.code !== 'corrupt-document') return { reason: failureLine(toolError, t) };
    if (bytes.length === 0) return { reason: t('open.empty') };
    return pdfHeaderAt(bytes) === -1
      ? { reason: t('open.notPdf') }
      : { reason: t('start.failedDamaged'), damaged: file };
  }

  /** Open `file` as a tab. */
  async function openPdf(
    file: File,
    fileHandle?: FileSystemFileHandle,
    password?: string,
  ): Promise<OpenOutcome> {
    if (isBusy()) return refused();
    const earlyVerdict = checkDocumentLimits(tier, 0, file.size);
    const controller = new AbortController();
    const { signal } = controller;
    const opening = { name: file.name, repairing: false };
    setBusy(true);
    beginOpening({ ...opening, cancel: () => controller.abort() });
    let bytes: Uint8Array | null = null;
    try {
      /**
       * The size gate runs **inside** the guarded block. Thrown before it, the error would escape
       * the function itself: the drop zone, the home screen and the file
       * input all call this fire-and-forget, so an oversized file would produce no notice at all —
       * the one failure the limit exists to explain.
       */
      if (earlyVerdict.kind === 'blocked') {
        throw new ToolError('file-too-large', { engine: 'model' });
      }
      bytes = new Uint8Array(await file.arrayBuffer());
      // The fingerprint is independent of the open and only reads the bytes, so it
      // runs alongside the engine instead of after it: on a 130 MB document that is
      // a few hundred milliseconds off the path the user waits on.
      const [handle, sha256] = await openAndFingerprint(
        openWithPdfjs(bytes, password === undefined ? { signal } : { signal, password }),
        sha256Hex(bytes),
      );
      if (signal.aborted) {
        await handle.destroy();
        throw new ToolError('aborted', { engine: 'model' });
      }
      const fileVerdict = checkDocumentLimits(tier, handle.pageCount, bytes.byteLength);
      if (fileVerdict.kind === 'blocked') {
        await handle.destroy();
        throw new ToolError(fileVerdict.reason === 'pages' ? 'page-limit' : 'file-too-large', {
          engine: 'model',
          ...(fileVerdict.reason === 'pages' ? { path: file.name } : {}),
        });
      }
      const tab = session.openDocument({
        name: file.name,
        bytes,
        sha256,
        pageCount: handle.pageCount,
        ...(fileHandle === undefined ? {} : { handle: fileHandle }),
      });
      adoptHandle(tab.id, handle);
      beginOpening({ ...opening, cancel: null });
      // The view is reset in the step that brings the new tab to the front: the user can go to
      // another tab as soon as anything below awaits, and that tab's page and selection are its own.
      // No zoom reset: the viewer reports the scale it draws the new document at (fit width).
      setCurrentPage(0);
      clearPageSelection();
      hideStartScreen();
      const lines: (string | null)[] = [];
      if (password !== undefined) {
        lockTab(tab.id, password);
        // A sensitive session is a document opened with its open password — the one the user had to
        // type. A file that only an owner password restricts opens without one, so it has no secret
        // to protect and gets a draft like any other.
        session.setSensitive(tab.id, true);
      }
      if (fileVerdict.kind === 'warn') lines.push(t('limit.warn.pages'));
      if (fileVerdict.kind === 'viewing-only') {
        lines.push(t(fileVerdict.reason === 'pages' ? 'limit.viewingOnly.pages' : 'limit.viewingOnly.bytes'));
      }
      if (hasDamagedIndex(bytes)) lines.push(t('open.indexDamaged'));
      // A sensitive session leaves no trace on the device, and the recent entry is a trace:
      // its file name, size and page count are metadata the UI says is not kept.
      if (password === undefined) {
        addRecentDocument({
          id: tab.id,
          name: file.name,
          sizeBytes: file.size,
          pageCount: handle.pageCount,
          sha256,
        });
        lines.push(await keepRecoveryCopy(tab.id, sha256, bytes, fileHandle));
      }
      // One message: what each of them says is different, and all of it stays.
      return noted(lines.filter((line) => line !== null).join(' ') || null);
    } catch (error) {
      if (signal.aborted) {
        dropHomeCommand();
        return {};
      }
      // A protected file is a question, not a failure: ask for the password and open
      // the same file again with it.
      if (
        error instanceof ToolError &&
        (error.code === 'password-required' || error.code === 'wrong-password')
      ) {
        askPassword({
          file,
          ...(fileHandle === undefined ? {} : { handle: fileHandle }),
          incorrect: error.code === 'wrong-password',
        });
        return {};
      }
      return { failure: openFailure(error, file, bytes) };
    } finally {
      endOpening();
      setBusy(false);
    }
  }

  /**
   * Open produced bytes as a new tab (extract, split, unlock, image→PDF results).
   *
   * It settles once the tab is registered, and a rejection means *no* tab was opened. Storing
   * the recovery copy comes after that and is not part of opening: when it fails the tab
   * stays and the resolved value is the warning sentence for the caller to add to its message
   * (`null` when the copy is stored). The caller owns the message because it reports its own
   * success right after, and only one is on screen: a warning shown here would be replaced by it.
   *
   * The tab opens as unsaved work: no file holds these bytes until a Save or an Export writes
   * them. `sensitive` says the bytes were made from a sensitive session (its unlocked copy, a
   * tool's result of it): the caller reads it from that tab, since the tab in front may change
   * while the bytes open. Such a tab keeps no recovery copy and no draft.
   */
  async function openProducedTab(
    name: string,
    bytes: Uint8Array,
    signal?: AbortSignal,
    sensitive = false,
  ): Promise<string | null> {
    const earlyVerdict = checkDocumentLimits(tier, 0, bytes.byteLength);
    if (earlyVerdict.kind === 'blocked') {
      throw new ToolError('file-too-large', { engine: 'model' });
    }
    const [handle, sha256] = await openAndFingerprint(openWithPdfjs(bytes), sha256Hex(bytes));
    /**
     * Opening is the transition, so a cancelled caller — the tab it came from
     * was closed while the dialog's result was opening — must not leave an
     * orphan tab behind: the handle is destroyed and nothing is registered.
     */
    if (signal?.aborted === true) {
      await handle.destroy();
      throw new ToolError('aborted', { engine: 'model' });
    }
    // The bytes passed the size gate above, so only the page count can block here.
    if (checkDocumentLimits(tier, handle.pageCount, bytes.byteLength).kind === 'blocked') {
      await handle.destroy();
      throw new ToolError('page-limit', { engine: 'model', path: name });
    }
    const tab = session.openDocument({ name, bytes, sha256, pageCount: handle.pageCount, unwritten: true });
    if (sensitive) session.setSensitive(tab.id, true);
    adoptHandle(tab.id, handle);
    if (!sensitive) {
      addRecentDocument({
        id: tab.id,
        name,
        sizeBytes: bytes.byteLength,
        pageCount: handle.pageCount,
        sha256,
      });
    }
    setCurrentPage(0);
    hideStartScreen();
    return sensitive ? null : keepRecoveryCopy(tab.id, sha256, bytes);
  }

  /**
   * A document in another format, opened: converted in this tab with the defaults (the
   * locale's paper, portrait — a spreadsheet landscape — and a 15 mm margin), then opened
   * as a new PDF tab. A picture is placed on a page of the same paper, as "Images to PDF"
   * would. The conversion's own notes say what it approximated; "Convert to PDF" on the start
   * screen offers the same conversion with every option.
   */
  async function convertFile(file: File): Promise<OpenOutcome> {
    const format = convertFormatOf(file.name);
    if (format === null && !isImageName(file.name)) return {};
    if (isBusy() || operationRunning()) return refused();
    const controller = beginOperation();
    setBusy(true);
    beginOpening({ name: file.name, repairing: false, cancel: () => controller.abort() });
    try {
      const letter = /^en-(?:US|CA)\b/i.test(navigator.language);
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (format === null) {
        // A picture becomes a page the way "Images to PDF" makes one: on the paper,
        // contained, its EXIF turn applied.
        const pictures = await imagesToPdf(
          {
            images: [{ name: file.name, bytes }],
            pageSize: letter ? 'letter' : 'a4',
            fit: 'contain',
            marginMm: 0,
            applyExif: true,
          },
          { signal: controller.signal },
        );
        const warning = await openProducedTab(pdfNameFor(file.name), pictures.bytes, controller.signal);
        return noted(appendWarning(t('convert.imageOpened'), warning));
      }
      const outcome = await convertToPdf(
        {
          name: file.name,
          bytes,
          pageSize: letter ? 'letter' : 'a4',
          orientation: format === 'xlsx' || format === 'csv' || format === 'tsv' ? 'landscape' : 'portrait',
          marginMm: 15,
        },
        { signal: controller.signal },
      );
      const warning = await openProducedTab(pdfNameFor(file.name), outcome.bytes, controller.signal);
      const caveats = outcome.report.notes
        .filter((item) => item.key !== 'op.note.convert.done')
        .map((item) => t(item.key, item.params));
      return noted(
        appendWarning([t('convert.opened', { format: formatLabel(format) }), ...caveats].join(' '), warning),
      );
    } catch (error) {
      if (controller.signal.aborted) {
        dropHomeCommand();
        return {};
      }
      return { failure: { reason: failureLine(error, t, 'unsupported-format') } };
    } finally {
      endOpening();
      if (endOperation(controller)) setBusy(false);
    }
  }

  async function repairFile(file: File): Promise<OpenOutcome> {
    if (isBusy() || operationRunning()) return refused();
    const controller = beginOperation();
    setBusy(true);
    beginOpening({ name: file.name, repairing: true, cancel: () => controller.abort() });
    try {
      const { signal } = controller;
      const { bytes, repaired, report } = await repairDocument(new Uint8Array(await file.arrayBuffer()), {
        signal,
      });
      const name = `${file.name.replace(/\.pdf$/i, '')}-${t('repair.suffix')}.pdf`;
      const warning = await openProducedTab(name, bytes, signal);
      // What the repair could not bring back is said at once; the rest is in the details.
      const caveats = report.notes
        .filter((item) => item.kind === 'lost' || item.kind === 'warning')
        .map((item) => t(item.key, item.params));
      return {
        note: {
          text: appendWarning(
            [t(repaired ? 'repair.done' : 'repair.doneClean', { name }), ...caveats].join(' '),
            warning,
          ),
          action: { label: t('op.result.details'), run: () => reportOpened(t('repair.title'), report) },
        },
      };
    } catch (error) {
      if (controller.signal.aborted) return {};
      const damaged = error instanceof ToolError && error.code === 'corrupt-document';
      return { failure: { reason: damaged ? t('start.repairFailed') : failureLine(error, t) } };
    } finally {
      endOpening();
      if (endOperation(controller)) setBusy(false);
    }
  }

  /** What a file of any kind becomes: a PDF opens, another format is converted, the rest is refused. */
  async function openAny(file: File, handle?: FileSystemFileHandle): Promise<OpenOutcome> {
    // A Word, Excel, HTML or text file is not refused: it is converted, and the PDF
    // opens in its own tab (`pdf-core/ops/convert.ts`). A `.pdf` always opens as one.
    if (!file.name.toLowerCase().endsWith('.pdf')) {
      if (convertFormatOf(file.name) !== null || isImageName(file.name)) return convertFile(file);
      const kind = unsupportedDocumentKind(file.name);
      if (kind !== null) return { failure: { reason: t('convert.unsupported', { kind }) } };
    }
    return openPdf(file, handle);
  }

  const openFile = (file: File, fileHandle?: FileSystemFileHandle, password?: string): Promise<void> =>
    inTurn(file, () => openPdf(file, fileHandle, password), password !== undefined);
  const convertAndOpen = (file: File): Promise<void> => inTurn(file, () => convertFile(file));
  const repairAndOpen = (file: File): Promise<void> => inTurn(file, () => repairFile(file));
  const passwordGivenUp = (name: string): void => {
    const failure = { name, reason: t('error.wrong-password.message') };
    const { queue, failures } = openStore.get();
    if (queue === null) reportFailures([...failures, failure]);
    else openStore.set({ queue: { ...queue, failures: [...queue.failures, failure] } });
  };
  const openFromSurface = (file: File, handle?: FileSystemFileHandle): Promise<void> =>
    inTurn(file, () => openAny(file, handle));

  /**
   * Several files at once (a drop, a multi-file pick on the home screen): each opens in its
   * own tab, one after the other.
   */
  async function openFilesFromSurface(
    files: readonly File[],
    fileHandles: readonly (FileSystemFileHandle | null)[] = [],
  ): Promise<void> {
    await Promise.all(
      files.map((file) => {
        // Paired by name, not position: the drop's item list and file list are separate. Files that
        // share a name get no handle, because a Save through the other's would replace the wrong file.
        const alone = files.every((other) => other === file || other.name !== file.name);
        const handle = alone ? fileHandles.find((item) => item?.name === file.name) : undefined;
        return openFromSurface(file, handle ?? undefined);
      }),
    );
  }

  /**
   * Open with the File System Access picker when it exists: the returned
   * handle is what makes in-place **Save** possible later. Without it the shell
   * keeps its file-input path and Save stays disabled in favour of Export — the
   * browser-matrix contract, not a defect.
   */
  async function openViaPicker(): Promise<void> {
    if (typeof showOpenFilePicker !== 'function') {
      pickWithInput({ multiple: true });
      return;
    }
    let picked: readonly FileSystemFileHandle[];
    try {
      picked = await showOpenFilePicker({
        multiple: true,
        excludeAcceptAllOption: false,
        types: [
          { description: t('open.pdfFilter'), accept: { 'application/pdf': ['.pdf'] } },
          {
            description: t('open.anyFilter'),
            accept: { 'application/pdf': ['.pdf'], ...CONVERT_PICKER_ACCEPT },
          },
        ],
      });
    } catch (error) {
      // A cancelled picker is a user decision, not an error worth a banner — and only a
      // *picker* failure gets the picker's sentence: an open that failed has its own
      // message and hint, which `openFromSurface` reports.
      if (error instanceof DOMException && error.name === 'AbortError') {
        // A tool picked first must not run on whatever document is opened later.
        dropHomeCommand();
        return;
      }
      dropHomeCommand();
      showProblem(t('open.pickerFailed'));
      return;
    }
    const files: File[] = [];
    const lost: string[] = [];
    for (const handle of picked) {
      try {
        files.push(await handle.getFile());
      } catch {
        // Moved, deleted or locked since it was picked.
        lost.push(handle.name);
      }
    }
    if (files.length > 0) await openFilesFromSurface(files, picked);
    else if (lost.length > 0) dropHomeCommand();
    // Said last: a file that opens takes the messages of earlier ones away.
    if (lost.length > 0) reportFailures(lost.map((name) => ({ name, reason: t('open.unreadable') })));
  }

  /**
   * A recent-documents entry picked on the start screen: its open tab, else the file it was
   * opened from, else its stored recovery copy, else the picker.
   */
  async function selectRecent(item: RecentDocumentItem): Promise<void> {
    const matched = session
      .getSnapshot()
      // By identity only: two different files may share a name, and matching on
      // it opened whichever tab happened to carry that name.
      .tabs.find((tab) => tab.id === item.id);
    if (matched) {
      session.setActive(matched.id);
      hideStartScreen();
      return;
    }
    // The file the entry was opened from, reopened directly (Chromium keeps the
    // handle; the browser asks for permission again on this click).
    const stored = await getRecentHandle(item.id);
    if (stored !== null) {
      const reopened = await reopenFromHandle(stored);
      if (reopened.kind === 'file') {
        await openFromSurface(reopened.file, reopened.handle);
        return;
      }
      showProblem(
        t(reopened.kind === 'denied' ? 'home.reopen.denied' : 'home.reopen.missing', {
          name: item.name,
        }),
      );
      // A refused permission is the user's answer; the picker would ask again.
      if (reopened.kind === 'denied') return;
    }
    try {
      const drafts = await draftStorage().readDrafts();
      const matchedDraft = drafts.find((d) => d.id === item.id);
      if (matchedDraft) {
        // The path startup recovery takes: the draft's history and snapshots come back with the
        // tab, and its page count is the *source's* (`sourcePageCount`), not the working
        // version's — the two differ as soon as a page was added or removed.
        const outcome = await restoreDraft({ store: session, openAndFingerprint }, matchedDraft, {
          activate: true,
        });
        if (outcome.kind === 'elsewhere') {
          // Its document is open in another window, whose tab owns the draft: a second copy here
          // would write the same manifest. Say where it is rather than open the picker.
          showProblem(t('draft.openElsewhere', { name: item.name }));
          return;
        }
        // Restored — or opened here while the draft was read, which puts the same tab in front.
        session.setActive(matchedDraft.id);
        hideStartScreen();
        return;
      }
    } catch (error) {
      // The draft could not be read back: say so, then offer the picker so the
      // user can open the file itself.
      showFailure(error, t, 'corrupt-document');
    }
    void openViaPicker();
  }

  return {
    openFile,
    openProducedTab,
    convertAndOpen,
    repairAndOpen,
    passwordGivenUp,
    openFromSurface,
    openFilesFromSurface,
    openViaPicker,
    selectRecent,
  };
}
