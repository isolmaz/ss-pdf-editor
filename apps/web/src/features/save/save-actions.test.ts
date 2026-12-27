/**
 * Save and Export against a real session, with the file system, the picker and the download as
 * the browser boundary: where the bytes go, what the session records, what the user reads, and
 * that the save lock and the busy flag are released on every path.
 */

import { SessionStore, type SessionTab, sha256Hex } from 'pdf-model';
import { ToolError, type Translator } from 'pdf-shared';
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';
import { cancelOperation, coreStore, initialCoreState, operationRunning } from '../core/core-store';
import { toastText } from '../core/toast.fixtures';
import { clearToasts, toastStore } from '../core/toast-store';
import { initialOpenState, lockTab, openStore } from '../open/open-store';
import { copiesPurged, persistedKeysForgotten, queueDraftWrite } from '../persistence/persistence-store';
import { shellStore } from '../shell/shell-store';
import { exportDocument, type SaveHost, saveDocument } from './save-actions';
import { initialSaveState, isSaveLocked, saveLocked, saveStore } from './save-store';

const mocks = vi.hoisted(() => ({
  downloadFiles: vi.fn(),
  ensureWriteAccess: vi.fn(),
  putRecentHandle: vi.fn(),
  addRecentDocument: vi.fn(),
}));
vi.mock('../../operations', () => ({ downloadFiles: mocks.downloadFiles }));
vi.mock('../../recent-handles', () => ({
  ensureWriteAccess: mocks.ensureWriteAccess,
  putRecentHandle: mocks.putRecentHandle,
}));
vi.mock('../../recent', () => ({ addRecentDocument: mocks.addRecentDocument }));

const t = ((key: string, params?: Record<string, string>) =>
  params === undefined ? key : `${key} ${Object.values(params).join(' ')}`) as Translator;
const output = new Uint8Array([4, 5, 6]);
const verification = { state: 'verified', checks: [], declared: [] };
const execution = {
  steps: [{ engine: 'pdfjs', id: 'saveDocument' }],
  appliedSteps: [{ engine: 'mupdf', id: 'rotate' }],
  plan: { incremental: true },
};

/**
 * A file the browser would hand back: reads and writes go through the same bytes, and every write
 * moves the modified time the way a disk does. `reads()` counts the times the contents were read.
 */
function fakeFile(initial: readonly number[] = [1, 2, 3], name = 'target.pdf') {
  let stored: Uint8Array = new Uint8Array(initial);
  let modified = 1_000;
  let reads = 0;
  const writable = {
    write: vi.fn(async (value: Uint8Array) => {
      pending = value;
    }),
    close: vi.fn(async () => {
      stored = pending;
      modified += 1;
    }),
    abort: vi.fn(async () => undefined),
  };
  let pending: Uint8Array = stored;
  const file = {
    name,
    getFile: vi.fn(async () => {
      const snapshot = new File([stored as BlobPart], 'target.pdf', { lastModified: modified });
      const read = snapshot.arrayBuffer.bind(snapshot);
      snapshot.arrayBuffer = async () => {
        reads += 1;
        return read();
      };
      return snapshot;
    }),
    createWritable: vi.fn(async () => writable),
  };
  return {
    file: file as unknown as FileSystemFileHandle,
    writable,
    createWritable: file.createWritable,
    bytes: () => stored,
    reads: () => reads,
    /** Someone else writes the file: other bytes, a later modified time. */
    replace: (value: readonly number[]) => {
      stored = new Uint8Array(value);
      modified += 1;
    },
    /** Someone else saves the file again without changing a byte. */
    touch: () => {
      modified += 1;
    },
  };
}

let session: SessionStore;
let prepareOutput: Mock;
let host: SaveHost;

async function open(name = 'a.pdf', handle?: FileSystemFileHandle): Promise<SessionTab> {
  const bytes = new Uint8Array([1, 2, 3]);
  return session.openDocument({
    name,
    bytes,
    sha256: await sha256Hex(bytes),
    pageCount: 1,
    ...(handle === undefined ? {} : { handle }),
  });
}

function prepared(tab: SessionTab) {
  return {
    tab: session.getSnapshot().tabs.find((item) => item.id === tab.id) ?? tab,
    handle: {},
    bytes: output,
    outputProtection: { encrypted: false },
    execution,
    outputHash: 'output-hash',
    verification,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  coreStore.set(initialCoreState());
  clearToasts();
  saveStore.set(initialSaveState());
  openStore.set(initialOpenState());
  session = new SessionStore();
  prepareOutput = vi.fn();
  host = { session, t, prepareOutput } as SaveHost;
  mocks.ensureWriteAccess.mockResolvedValue(true);
  mocks.putRecentHandle.mockResolvedValue(undefined);
});

afterEach(() => vi.unstubAllGlobals());

describe('saveDocument', () => {
  it('does nothing for a tab that is gone', async () => {
    await open();
    expect(await saveDocument(host, 'gone')).toBe(false);
    expect(await saveDocument(host, undefined)).toBe(false);
    expect(prepareOutput).not.toHaveBeenCalled();
    expect(toastText()).toBeNull();
  });

  it('says why a protected document cannot be saved before asking where to', async () => {
    const tab = await open();
    const picker = vi.fn();
    vi.stubGlobal('window', { showSaveFilePicker: picker });
    lockTab(tab.id, 'secret');
    expect(await saveDocument(host, tab.id)).toBe(false);
    expect(toastText()).toBe('cmd.reason.locked');
    clearToasts();
    await exportDocument(host, tab.id);
    expect(toastText()).toBe('cmd.reason.locked');
    expect(picker).not.toHaveBeenCalled();
    expect(prepareOutput).not.toHaveBeenCalled();
    expect(isSaveLocked()).toBe(false);
  });

  it('is refused while an operation runs, and while another save holds the document', async () => {
    const tab = await open();
    coreStore.set({ busy: true });
    expect(await saveDocument(host, tab.id)).toBe(false);
    expect(toastText()).toBe('op.busy');
    clearToasts();
    coreStore.set({ busy: false });
    saveLocked();
    expect(await saveDocument(host, tab.id)).toBe(false);
    expect(toastText()).toBe('op.busy');
    expect(prepareOutput).not.toHaveBeenCalled();
  });

  it('downloads the prepared bytes when there is no file and no picker, and records the output', async () => {
    const tab = await open('report');
    prepareOutput.mockResolvedValue(prepared(tab));
    vi.stubGlobal('window', {});

    expect(await saveDocument(host, tab.id)).toBe(true);

    expect(mocks.downloadFiles).toHaveBeenCalledWith([
      { name: 'report.pdf', bytes: output, mime: 'application/pdf' },
    ]);
    const saved = session.getSnapshot().tabs[0]?.outputs.at(-1);
    expect(saved).toMatchObject({
      fromWorkingVersion: tab.working.id,
      encrypted: false,
      steps: ['pdfjs:saveDocument'],
      appliedSteps: ['mupdf:rotate'],
      incremental: true,
      verification,
      writtenTo: { fileName: 'report', sha256: 'output-hash' },
    });
    expect(toastText()).toBe('download.done report.pdf');
    expect(prepareOutput).toHaveBeenCalledWith(tab.id, expect.any(AbortController), []);
  });

  it('says which characters of a typed form value show as boxes in the written file', async () => {
    const tab = await open('report.pdf');
    const step = {
      id: 'pdfjs.saveDocument',
      engine: 'pdfjs',
      note: '',
      warnings: [{ kind: 'warning', key: 'form.note.glyphsMissing', params: { chars: '中' } }],
    };
    prepareOutput.mockResolvedValue({ ...prepared(tab), execution: { ...execution, steps: [step] } });
    vi.stubGlobal('window', {});
    await saveDocument(host, tab.id);
    expect(toastText()).toContain('form.note.glyphsMissing 中');
  });

  it('downloads under the document name when it already ends in .pdf, even with no window at all', async () => {
    const tab = await open('Report.PDF');
    prepareOutput.mockResolvedValue(prepared(tab));
    expect(await saveDocument(host, tab.id)).toBe(true);
    expect(mocks.downloadFiles.mock.calls[0]?.[0][0].name).toBe('Report.PDF');
  });

  it('takes the document from the file picker and writes there, attaching the file only afterwards', async () => {
    const tab = await open('report');
    const target = fakeFile([]);
    const picker = vi.fn(async () => target.file);
    vi.stubGlobal('window', { showSaveFilePicker: picker });
    prepareOutput.mockResolvedValue(prepared(tab));

    expect(await saveDocument(host, tab.id)).toBe(true);

    expect(picker).toHaveBeenCalledWith({
      suggestedName: 'report.pdf',
      types: [{ description: 'open.pdfFilter', accept: { 'application/pdf': ['.pdf'] } }],
    });
    expect(target.writable.write).toHaveBeenCalledWith(output);
    expect(target.writable.close).toHaveBeenCalled();
    expect(target.bytes()).toEqual(output);
    expect(session.getSnapshot().tabs[0]?.source.handle).toBe(target.file);
    expect(mocks.downloadFiles).not.toHaveBeenCalled();
  });

  it('releases the lock and the busy flag without writing when the picker is cancelled', async () => {
    const tab = await open();
    vi.stubGlobal('window', {
      showSaveFilePicker: async () => {
        throw new DOMException('cancelled', 'AbortError');
      },
    });
    expect(await saveDocument(host, tab.id)).toBe(false);
    expect(isSaveLocked()).toBe(false);
    expect(coreStore.get().busy).toBe(false);
    expect(prepareOutput).not.toHaveBeenCalled();
    expect(mocks.downloadFiles).not.toHaveBeenCalled();
  });

  it('falls back to a download when the picker fails for another reason', async () => {
    const tab = await open();
    vi.stubGlobal('window', {
      showSaveFilePicker: async () => {
        throw new DOMException('blocked', 'SecurityError');
      },
    });
    prepareOutput.mockResolvedValue(prepared(tab));
    expect(await saveDocument(host, tab.id)).toBe(true);
    expect(mocks.downloadFiles).toHaveBeenCalledTimes(1);
  });

  it('holds the lock across the picker, so a second Save is refused rather than run twice', async () => {
    const tab = await open();
    const target = fakeFile([]);
    const picked = Promise.withResolvers<FileSystemFileHandle>();
    vi.stubGlobal('window', { showSaveFilePicker: () => picked.promise });
    prepareOutput.mockResolvedValue(prepared(tab));

    const first = saveDocument(host, tab.id);
    expect(isSaveLocked()).toBe(true);
    expect(coreStore.get().operation).toBeInstanceOf(AbortController);
    expect(await saveDocument(host, tab.id)).toBe(false);
    expect(toastText()).toBe('op.busy');
    picked.resolve(target.file);
    expect(await first).toBe(true);
    expect(isSaveLocked()).toBe(false);
    expect(operationRunning()).toBe(false);
  });

  it('writes in place to the document file, against the source hash the first time', async () => {
    const target = fakeFile();
    const tab = await open('a.pdf', target.file);
    prepareOutput.mockResolvedValue(prepared(tab));

    expect(await saveDocument(host, tab.id)).toBe(true);

    expect(mocks.ensureWriteAccess).toHaveBeenCalledWith(target.file);
    expect(target.bytes()).toEqual(output);
    expect(session.getSnapshot().tabs[0]?.source.handle).toBe(target.file);
  });

  it('measures the next in-place save against what the last one wrote, not the original', async () => {
    const target = fakeFile();
    const tab = await open('a.pdf', target.file);
    prepareOutput.mockImplementation(async () => ({ ...prepared(tab), outputHash: await sha256Hex(output) }));
    expect(await saveDocument(host, tab.id)).toBe(true);
    // The original is gone from the disk, but the file is exactly what this editor wrote.
    expect(await saveDocument(host, tab.id)).toBe(true);
    expect(await saveDocument(host, tab.id)).toBe(true);
    target.replace([7, 7, 7]);
    expect(await saveDocument(host, tab.id)).toBe(false);
    expect(saveStore.get().conflict).toEqual({ tabId: tab.id, target: target.file });
    expect(toastText()).toBeNull();
  });

  it('falls back to the source hash when the last output was never written to a file', async () => {
    const target = fakeFile();
    const tab = await open('a.pdf', target.file);
    session.addOutput(tab.id, {
      id: 'earlier',
      fromWorkingVersion: tab.working.id,
      fromState: tab.working.stateId,
      encrypted: false,
      steps: [],
      appliedSteps: [],
      incremental: false,
      verification,
    } as never);
    prepareOutput.mockResolvedValue(prepared(tab));
    expect(await saveDocument(host, tab.id)).toBe(true);
  });

  it('refuses a file that changed on disk since it was opened, writing nothing', async () => {
    const target = fakeFile([9, 9]);
    const tab = await open('a.pdf', target.file);
    prepareOutput.mockResolvedValue(prepared(tab));

    expect(await saveDocument(host, tab.id)).toBe(false);

    // A changed file is a question (the dialog), not a failure line, and it names the file.
    expect(saveStore.get().conflict).toEqual({ tabId: tab.id, target: target.file });
    expect(toastText()).toBeNull();
    expect(target.createWritable).not.toHaveBeenCalled();
    expect(session.getSnapshot().tabs[0]?.outputs).toHaveLength(0);
  });

  it('overwrites the changed file once the user confirmed it, and measures the next save against that write', async () => {
    const target = fakeFile([9, 9]);
    const tab = await open('a.pdf', target.file);
    prepareOutput.mockImplementation(async () => ({ ...prepared(tab), outputHash: await sha256Hex(output) }));
    expect(await saveDocument(host, tab.id)).toBe(false);
    expect(target.bytes()).toEqual(new Uint8Array([9, 9]));

    expect(await saveDocument(host, tab.id, { overwrite: target.file })).toBe(true);
    expect(target.bytes()).toEqual(output);
    // The confirmation was for that one write: the file is now what this editor wrote.
    saveStore.set({ conflict: null });
    expect(await saveDocument(host, tab.id)).toBe(true);
    target.replace([7]);
    expect(await saveDocument(host, tab.id)).toBe(false);
    expect(saveStore.get().conflict).toEqual({ tabId: tab.id, target: expect.anything() });
  });

  it('measures a restored tab against the hash its draft remembered, not against the original', async () => {
    const written = await sha256Hex(new Uint8Array([8, 8]));
    const target = fakeFile([8, 8]);
    const tab = await open('a.pdf', target.file);
    session.restoreHistory(tab.id, { lastWrittenSha256: written, journal: [], dirty: true } as never, []);
    prepareOutput.mockResolvedValue(prepared(tab));
    expect(await saveDocument(host, tab.id)).toBe(true);
    expect(saveStore.get().conflict).toBeNull();
    // Without the remembered hash the same file is a conflict with the original source.
    const other = fakeFile([8, 8]);
    const plain = await open('b.pdf', other.file);
    prepareOutput.mockResolvedValue(prepared(plain));
    expect(await saveDocument(host, plain.id)).toBe(false);
    expect(saveStore.get().conflict).toMatchObject({ tabId: plain.id, target: other.file });
  });

  it('overwrites the file the question was about, never the file the document came from', async () => {
    const own = fakeFile([9, 9]);
    const tab = await open('a.pdf', own.file);
    const chosen = fakeFile([5, 5, 5]);
    vi.stubGlobal('window', { showSaveFilePicker: async () => chosen.file });
    let changed = false;
    prepareOutput.mockImplementation(async () => {
      // Someone else writes the chosen destination while the document is prepared.
      if (changed) chosen.replace([6]);
      return prepared(tab);
    });
    changed = true;
    // "Save as" finds its destination changed: the question is about that file ...
    expect(await saveDocument(host, tab.id, { saveAs: true })).toBe(false);
    const conflict = saveStore.get().conflict;
    expect(conflict).toEqual({ tabId: tab.id, target: chosen.file });

    // ... and confirming it writes there, leaving the original — which the user chose not to
    // overwrite — exactly as it was.
    changed = false;
    expect(await saveDocument(host, tab.id, { overwrite: conflict?.target })).toBe(true);
    expect(chosen.bytes()).toEqual(output);
    expect(own.bytes()).toEqual(new Uint8Array([9, 9]));
    expect(own.createWritable).not.toHaveBeenCalled();
    expect(session.getSnapshot().tabs[0]?.source.handle).toBe(chosen.file);
  });

  it('saves as a new file on request, even though the document has a file of its own', async () => {
    const own = fakeFile([9, 9]);
    const tab = await open('a.pdf', own.file);
    const chosen = fakeFile([]);
    const picker = vi.fn(async () => chosen.file);
    vi.stubGlobal('window', { showSaveFilePicker: picker });
    prepareOutput.mockResolvedValue(prepared(tab));

    expect(await saveDocument(host, tab.id, { saveAs: true })).toBe(true);

    expect(picker).toHaveBeenCalledOnce();
    expect(chosen.bytes()).toEqual(output);
    expect(own.createWritable).not.toHaveBeenCalled();
    expect(session.getSnapshot().tabs[0]?.source.handle).toBe(chosen.file);
  });

  it('names the document after the file Save as wrote: its tab, its notice, its output and its recent entry', async () => {
    const tab = await open('a.pdf', fakeFile([1, 2, 3], 'a.pdf').file);
    const chosen = fakeFile([], 'contract-final.pdf');
    vi.stubGlobal('window', { showSaveFilePicker: async () => chosen.file });
    prepareOutput.mockImplementation(async () => prepared(tab));

    expect(await saveDocument(host, tab.id, { saveAs: true })).toBe(true);

    expect(session.active?.name).toBe('contract-final.pdf');
    expect(session.active?.outputs[0]?.writtenTo?.fileName).toBe('contract-final.pdf');
    expect(toastText()).toContain('save.done contract-final.pdf');
    expect(mocks.addRecentDocument).toHaveBeenCalledWith(
      expect.objectContaining({ id: tab.id, name: 'contract-final.pdf' }),
    );
  });

  it('keeps the name the user gave the document when it saves in place', async () => {
    const tab = await open('a.pdf', fakeFile([1, 2, 3], 'a.pdf').file);
    session.renameTab(tab.id, 'My title');
    prepareOutput.mockImplementation(async () => prepared(tab));

    expect(await saveDocument(host, tab.id)).toBe(true);

    expect(session.active?.name).toBe('My title');
  });

  it('makes the file Save as wrote the one the recent entry reopens, and an in-place save leaves it alone', async () => {
    const own = fakeFile([9, 9]);
    const tab = await open('a.pdf', own.file);
    const chosen = fakeFile([]);
    vi.stubGlobal('window', { showSaveFilePicker: vi.fn(async () => chosen.file) });
    prepareOutput.mockImplementation(async () => prepared(tab));
    mocks.putRecentHandle.mockClear();

    expect(await saveDocument(host, tab.id, { saveAs: true })).toBe(true);
    expect(mocks.putRecentHandle).toHaveBeenCalledExactlyOnceWith(tab.id, chosen.file);

    chosen.replace([1, 2, 3]);
    expect(await saveDocument(host, tab.id, { overwrite: chosen.file })).toBe(true);
    expect(mocks.putRecentHandle).toHaveBeenCalledTimes(1);
  });

  it('keeps no file handle of a sensitive session, not even the one Save as wrote', async () => {
    const tab = await open('a.pdf');
    session.setSensitive(tab.id, true);
    const chosen = fakeFile([]);
    vi.stubGlobal('window', { showSaveFilePicker: vi.fn(async () => chosen.file) });
    prepareOutput.mockImplementation(async () => prepared(tab));
    mocks.addRecentDocument.mockClear();

    expect(await saveDocument(host, tab.id)).toBe(true);

    expect(session.getSnapshot().tabs[0]?.source.handle).toBe(chosen.file);
    expect(mocks.putRecentHandle).not.toHaveBeenCalled();
    expect(mocks.addRecentDocument).not.toHaveBeenCalled();
  });

  it.each([
    ['marked sensitive', (id: string) => session.setSensitive(id, true)],
    ['purged', () => copiesPurged(session.active as SessionTab)],
  ])('keeps no trace of a document %s while its file is being written', async (_, change) => {
    const tab = await open('a.pdf');
    const chosen = fakeFile([]);
    vi.stubGlobal('window', { showSaveFilePicker: vi.fn(async () => chosen.file) });
    const createWritable = chosen.file.createWritable.bind(chosen.file);
    chosen.file.createWritable = async (options) => {
      change(tab.id);
      return createWritable(options);
    };
    prepareOutput.mockImplementation(async () => prepared(tab));
    mocks.addRecentDocument.mockClear();
    mocks.putRecentHandle.mockClear();

    expect(await saveDocument(host, tab.id)).toBe(true);

    expect(mocks.putRecentHandle).not.toHaveBeenCalled();
    expect(mocks.addRecentDocument).not.toHaveBeenCalled();
    persistedKeysForgotten(tab.id);
  });

  it('keeps no trace of a document whose stored copies are being deleted when its file is written', async () => {
    const tab = await open('a.pdf');
    const chosen = fakeFile([]);
    vi.stubGlobal('window', { showSaveFilePicker: vi.fn(async () => chosen.file) });
    prepareOutput.mockImplementation(async () => prepared(tab));
    mocks.addRecentDocument.mockClear();
    mocks.putRecentHandle.mockClear();
    // A purge has deleted the entry and the handle, and marks the document when it ends.
    const deleting = Promise.withResolvers<void>();
    void queueDraftWrite(async () => {
      await deleting.promise;
      copiesPurged(session.active as SessionTab);
    });

    const saving = saveDocument(host, tab.id);
    await vi.waitFor(() => expect(session.active?.outputs).toHaveLength(1));
    deleting.resolve();
    expect(await saving).toBe(true);

    expect(mocks.putRecentHandle).not.toHaveBeenCalled();
    expect(mocks.addRecentDocument).not.toHaveBeenCalled();
    persistedKeysForgotten(tab.id);
  });

  it('records the size and page count of the file it wrote on the recent entry, so reopening it finds the same document', async () => {
    const target = fakeFile();
    const tab = await open('a.pdf', target.file);
    prepareOutput.mockResolvedValue(prepared(tab));

    expect(await saveDocument(host, tab.id)).toBe(true);

    expect(mocks.addRecentDocument).toHaveBeenCalledWith({
      id: tab.id,
      name: 'a.pdf',
      sizeBytes: output.byteLength,
      pageCount: 1,
      sha256: 'output-hash',
    });
  });

  it('refuses to write over a file the user would not grant access to', async () => {
    const target = fakeFile();
    const tab = await open('a.pdf', target.file);
    mocks.ensureWriteAccess.mockResolvedValue(false);

    expect(await saveDocument(host, tab.id)).toBe(false);

    expect(toastText()).toContain('error.permission-denied.message');
    expect(prepareOutput).not.toHaveBeenCalled();
    expect(isSaveLocked()).toBe(false);
  });

  it('judges a Save As destination against its own contents rather than the opened file', async () => {
    const tab = await open();
    const target = fakeFile([5, 5, 5]);
    vi.stubGlobal('window', { showSaveFilePicker: async () => target.file });
    prepareOutput.mockImplementation(async () => {
      // Someone else writes the chosen destination while the document is prepared: the same
      // number of bytes, so only the contents can tell.
      target.replace([6, 6, 6]);
      return prepared(tab);
    });
    expect(await saveDocument(host, tab.id)).toBe(false);
    expect(saveStore.get().conflict).toEqual({ tabId: tab.id, target: target.file });
    expect(target.createWritable).not.toHaveBeenCalled();
    expect(session.getSnapshot().tabs[0]?.source.handle).toBeUndefined();
  });

  it('reads a Save As destination once when nothing touched it while the document was prepared', async () => {
    const tab = await open();
    // A destination the user picked that is not the opened file, and is not empty either.
    const target = fakeFile([5, 5, 5]);
    vi.stubGlobal('window', { showSaveFilePicker: async () => target.file });
    prepareOutput.mockResolvedValue(prepared(tab));

    expect(await saveDocument(host, tab.id)).toBe(true);

    expect(target.reads()).toBe(1);
    expect(target.bytes()).toEqual(output);
  });

  it('still writes a Save As destination that was touched but holds the same bytes', async () => {
    const tab = await open();
    const target = fakeFile([5, 5, 5]);
    vi.stubGlobal('window', { showSaveFilePicker: async () => target.file });
    prepareOutput.mockImplementation(async () => {
      target.touch();
      return prepared(tab);
    });

    expect(await saveDocument(host, tab.id)).toBe(true);

    // The baseline, then the check of the file whose modified time moved.
    expect(target.reads()).toBe(2);
    expect(target.bytes()).toEqual(output);
  });

  it('leaves the tab dirty and writes nothing when the preparation says no', async () => {
    const target = fakeFile();
    const tab = await open('a.pdf', target.file);
    session.setOverlays(tab.id, { annotations: ['edit'] }, 'ann.engineEdit');
    prepareOutput.mockResolvedValue(null);

    expect(await saveDocument(host, tab.id)).toBe(false);

    expect(target.createWritable).not.toHaveBeenCalled();
    expect(session.getSnapshot().tabs[0]?.dirty).toBe(true);
    expect(isSaveLocked()).toBe(false);
  });

  it('writes nothing when the run is cancelled before the file is opened for writing', async () => {
    const target = fakeFile();
    const tab = await open('a.pdf', target.file);
    prepareOutput.mockImplementation(async () => {
      cancelOperation();
      return prepared(tab);
    });
    expect(await saveDocument(host, tab.id)).toBe(false);
    expect(target.createWritable).not.toHaveBeenCalled();
    expect(toastText()).toBeNull();
  });

  it.each([
    ['opened for writing', 'createWritable'],
    ['written', 'write'],
  ])('aborts the write when the run is cancelled once the file is %s', async (_when, step) => {
    const target = fakeFile();
    const tab = await open('a.pdf', target.file);
    prepareOutput.mockResolvedValue(prepared(tab));
    const cancel = () => cancelOperation();
    if (step === 'createWritable')
      target.createWritable.mockImplementationOnce(async () => {
        cancel();
        return target.writable;
      });
    else target.writable.write.mockImplementationOnce(async () => cancel());

    expect(await saveDocument(host, tab.id)).toBe(false);

    expect(target.writable.abort).toHaveBeenCalled();
    expect(target.writable.close).not.toHaveBeenCalled();
    expect(toastText()).toBeNull();
    expect(session.getSnapshot().tabs[0]?.outputs).toHaveLength(0);
  });

  it('aborts a write that failed, leaves the tab unsaved and says what went wrong', async () => {
    const target = fakeFile();
    const tab = await open('a.pdf', target.file);
    prepareOutput.mockResolvedValue(prepared(tab));
    target.writable.write.mockRejectedValue(new Error('disk full'));
    target.writable.abort.mockRejectedValue(new Error('already closed'));

    expect(await saveDocument(host, tab.id)).toBe(false);

    expect(target.writable.abort).toHaveBeenCalled();
    expect(toastText()).toContain('error.internal.message');
    expect(isSaveLocked()).toBe(false);
    expect(coreStore.get().busy).toBe(false);
  });

  it.each([
    ['NotAllowedError', 'error.permission-denied.message'],
    ['NotFoundError', 'error.write-failed.message'],
    ['NoModificationAllowedError', 'error.write-failed.message'],
    ['QuotaExceededError', 'error.write-failed.message'],
    ['AbortError', 'error.aborted.message'],
  ])('reports a %s of the file by what it means, not as an unexpected failure', async (name, message) => {
    const target = fakeFile();
    const tab = await open('a.pdf', target.file);
    prepareOutput.mockResolvedValue(prepared(tab));
    target.writable.write.mockRejectedValue(new DOMException('refused', name));

    expect(await saveDocument(host, tab.id)).toBe(false);

    expect(toastText()).toContain(message);
    expect(toastText()).not.toContain('error.internal');
  });

  it('keeps the controller of a newer operation when it finishes', async () => {
    const tab = await open();
    vi.stubGlobal('window', {});
    const newer = new AbortController();
    prepareOutput.mockImplementation(async () => {
      coreStore.set({ operation: newer });
      return prepared(tab);
    });
    expect(await saveDocument(host, tab.id)).toBe(true);
    expect(coreStore.get().operation).toBe(newer);
  });
});

describe('exportDocument', () => {
  it('does nothing for a tab that is gone', async () => {
    await open();
    await exportDocument(host, 'gone');
    await exportDocument(host, undefined);
    expect(prepareOutput).not.toHaveBeenCalled();
  });

  it('is refused while an operation runs', async () => {
    const tab = await open();
    coreStore.set({ busy: true });
    await exportDocument(host, tab.id);
    expect(toastText()).toBe('op.busy');
    expect(prepareOutput).not.toHaveBeenCalled();
  });

  it('says which characters of a typed form value show as boxes in the written file', async () => {
    const tab = await open('report.pdf');
    const step = {
      id: 'pdfjs.saveDocument',
      engine: 'pdfjs',
      note: '',
      warnings: [{ kind: 'warning', key: 'form.note.glyphsMissing', params: { chars: '中' } }],
    };
    prepareOutput.mockResolvedValue({ ...prepared(tab), execution: { ...execution, steps: [step] } });
    vi.stubGlobal('window', {});
    await exportDocument(host, tab.id);
    expect(toastText()).toContain('form.note.glyphsMissing 中');
    // What the file does not show as it was typed is a difference, not a footnote.
    expect(toastStore.get().toast?.kind).toBe('problem');
    expect(toastText()).toContain('download.checkFailed');
  });

  it('downloads the prepared bytes as a new file named after the tab, with the way to what was checked', async () => {
    const tab = await open('copy.pdf');
    prepareOutput.mockResolvedValue(prepared(tab));

    await exportDocument(host, tab.id);

    expect(mocks.downloadFiles.mock.calls).toEqual([
      [[{ name: 'copy.pdf', bytes: output, mime: 'application/pdf' }]],
    ]);
    expect(toastText()).toBe('download.done copy.pdf');
    const { toast } = toastStore.get();
    if (toast?.kind !== 'result') throw new Error('no result was shown');
    expect(toast.actions.map(({ label }) => label)).toEqual(['op.result.details']);
    toast.actions[0]?.run();
    expect(shellStore.get().rightPanel.command).toBe('download.details');
    expect(saveStore.get().written).toEqual({
      name: 'copy.pdf',
      verification,
      before: tab.source.master.byteLength,
      after: output.byteLength,
    });
    expect(coreStore.get().busy).toBe(false);
    expect(operationRunning()).toBe(false);
    expect(prepareOutput).toHaveBeenCalledWith(tab.id, expect.any(AbortController));
  });

  it('holds the save lock while it runs, so going to another tab lets it finish', async () => {
    const tab = await open();
    let lockedMeanwhile = false;
    prepareOutput.mockImplementation(async () => {
      lockedMeanwhile = isSaveLocked();
      return prepared(tab);
    });
    await exportDocument(host, tab.id);
    expect(lockedMeanwhile).toBe(true);
    expect(isSaveLocked()).toBe(false);
  });

  it('names the download as a PDF, as Save does', async () => {
    const tab = await open('report');
    prepareOutput.mockResolvedValue(prepared(tab));
    await exportDocument(host, tab.id);
    expect(mocks.downloadFiles.mock.calls[0]?.[0][0].name).toBe('report.pdf');
  });

  it('is the save where a download is the only way to save: the version is recorded and the tab is clean', async () => {
    const tab = await open('report');
    session.setOverlays(tab.id, { annotations: ['edit'] }, 'ann.engineEdit');
    expect(session.getSnapshot().tabs[0]?.dirty).toBe(true);
    prepareOutput.mockImplementation(async () => prepared(tab));

    await exportDocument(host, tab.id);

    const exported = session.getSnapshot().tabs[0];
    expect(exported?.outputs).toHaveLength(1);
    expect(exported?.outputs[0]).toMatchObject({
      fromWorkingVersion: exported?.working.id,
      fromState: exported?.working.stateId,
      steps: ['pdfjs:saveDocument'],
      appliedSteps: ['mupdf:rotate'],
      incremental: true,
      verification,
      writtenTo: { fileName: 'report', sha256: 'output-hash' },
    });
    expect(exported?.dirty).toBe(false);
  });

  it('stays a copy where the browser can write files: the document is as unsaved as it was', async () => {
    vi.stubGlobal('window', { showSaveFilePicker: vi.fn() });
    const tab = await open('report');
    session.setOverlays(tab.id, { annotations: ['edit'] }, 'ann.engineEdit');
    prepareOutput.mockImplementation(async () => prepared(tab));

    await exportDocument(host, tab.id);

    expect(mocks.downloadFiles).toHaveBeenCalledTimes(1);
    expect(session.getSnapshot().tabs[0]?.outputs).toHaveLength(0);
    expect(session.getSnapshot().tabs[0]?.dirty).toBe(true);
    // The state the download holds is kept, so the shell stops telling that nothing was downloaded.
    expect(saveStore.get().downloaded.get(tab.id)).toBe(session.getSnapshot().tabs[0]?.working.stateId);
  });

  it('is the save of a document no file holds yet, even where the browser can write files', async () => {
    vi.stubGlobal('window', { showSaveFilePicker: vi.fn() });
    const tab = session.openDocument({
      name: 'made.pdf',
      bytes: new Uint8Array([1, 2, 3]),
      sha256: 'made',
      pageCount: 1,
      unwritten: true,
    });
    expect(tab.dirty).toBe(true);
    prepareOutput.mockImplementation(async () => prepared(tab));

    await exportDocument(host, tab.id);

    expect(session.getSnapshot().tabs[0]?.outputs).toHaveLength(1);
    expect(session.getSnapshot().tabs[0]?.dirty).toBe(false);
  });

  it('reports a download when the document has a file of its own, and records nothing', async () => {
    const tab = await open('copy.pdf', fakeFile().file);
    prepareOutput.mockResolvedValue(prepared(tab));
    await exportDocument(host, tab.id);
    expect(toastText()).toBe('download.done copy.pdf');
    expect(session.getSnapshot().tabs[0]?.outputs).toHaveLength(0);
  });

  it('downloads nothing when the preparation says no', async () => {
    const tab = await open();
    prepareOutput.mockResolvedValue(null);
    await exportDocument(host, tab.id);
    expect(mocks.downloadFiles).not.toHaveBeenCalled();
    expect(coreStore.get().busy).toBe(false);
  });

  it('says what went wrong and releases the busy flag when the preparation throws', async () => {
    const tab = await open();
    prepareOutput.mockRejectedValue(new Error('engine'));
    await exportDocument(host, tab.id);
    expect(toastText()).toContain('error.internal.message');
    expect(coreStore.get().busy).toBe(false);
  });

  it('says nothing more when the user stopped it', async () => {
    const tab = await open();
    prepareOutput.mockImplementation(async () => {
      cancelOperation();
      throw new Error('stopped');
    });
    await exportDocument(host, tab.id);
    expect(toastText()).toBeNull();
    expect(mocks.downloadFiles).not.toHaveBeenCalled();
    expect(coreStore.get().busy).toBe(false);
  });

  it('names what the failure is about', async () => {
    const tab = await open();
    prepareOutput.mockRejectedValue(
      new ToolError('glyph-missing', { engine: 'mupdf', params: { chars: 'Ω' } }),
    );
    await exportDocument(host, tab.id);
    expect(toastText()).toBe('error.glyph-missing.message Ω error.glyph-missing.hint Ω');
  });

  it('words a refused file access by what it means', async () => {
    const tab = await open();
    prepareOutput.mockRejectedValue(new DOMException('refused', 'NotAllowedError'));
    await exportDocument(host, tab.id);
    expect(toastText()).toContain('error.permission-denied.message');
  });

  it('keeps the controller of a newer operation when it finishes', async () => {
    const tab = await open();
    const newer = new AbortController();
    prepareOutput.mockImplementation(async () => {
      coreStore.set({ operation: newer });
      return null;
    });
    await exportDocument(host, tab.id);
    expect(coreStore.get().operation).toBe(newer);
  });
});
