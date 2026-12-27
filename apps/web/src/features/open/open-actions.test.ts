// @vitest-environment happy-dom
/**
 * How a document comes in: the exact calls the open handlers make into the engine, the
 * session, the recovery storage, the recent list, the busy gate and the messages.
 */

import type { PdfDocumentHandle } from 'pdf-core/engines/pdfjs-handle';
import { SessionStore } from 'pdf-model';
import { ToolError, type Translator } from 'pdf-shared';
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';
import { cancelOperation, coreStore, initialCoreState, operationRunning, setBusy } from '../core/core-store';
import { dropHandle, handleFor } from '../core/handles';
import { toastText } from '../core/toast.fixtures';
import { clearToasts, closeToast, showResult, toastStore } from '../core/toast-store';
import { dialogsStore } from '../dialogs/dialogs-store';
import { toggleSensitiveSession } from '../persistence/draft-persist';
import { purgeActiveDocument } from '../persistence/draft-vault';
import {
  draftWrites,
  holdsUnprotectedWork,
  persistenceStore,
  queueDraftWrite,
} from '../persistence/persistence-store';
import { fakeChannel, type MemoryStorage, manifest, memoryStorage } from '../persistence/vault.fixtures';
import { createOpenActions, fileInput, openAndFingerprint } from './open-actions';
import {
  dismissPasswordPrompt,
  initialOpenState,
  openStore,
  selectPages,
  showStartScreen,
} from './open-store';

const outside = vi.hoisted(() => ({
  openWithPdfjs: vi.fn(),
  convertToPdf: vi.fn(),
  imagesToPdf: vi.fn(),
  repairDocument: vi.fn(),
  addRecentDocument: vi.fn(),
  putRecentHandle: vi.fn(),
  deleteRecentHandle: vi.fn(),
  getRecentHandle: vi.fn(),
  reopenFromHandle: vi.fn(),
}));
vi.mock('pdf-core/engines/pdfjs-handle', () => ({ openWithPdfjs: outside.openWithPdfjs }));
vi.mock('pdf-model', async (original) => ({
  ...(await original<typeof import('pdf-model')>()),
  sha256Hex: vi.fn(async () => 'sha'),
}));
vi.mock('../../lazy-ops', () => ({
  convertToPdf: outside.convertToPdf,
  imagesToPdf: outside.imagesToPdf,
  repairDocument: outside.repairDocument,
}));
vi.mock('../../recent', () => ({
  addRecentDocument: outside.addRecentDocument,
  loadRecentDocuments: () => [],
  removeRecentDocument: () => [],
}));
vi.mock('../../recent-handles', () => ({
  putRecentHandle: outside.putRecentHandle,
  deleteRecentHandle: outside.deleteRecentHandle,
  recentHandlesOf: async () => [],
  pruneRecentHandles: async () => undefined,
  getRecentHandle: outside.getRecentHandle,
  reopenFromHandle: outside.reopenFromHandle,
}));

const MIB = 1024 * 1024;
const t = ((key: string, params?: Record<string, unknown>) =>
  params === undefined ? key : `${key} ${JSON.stringify(params)}`) as unknown as Translator;
const notice = toastText;
/** Why the files of the last open did not open, as the start screen shows it. */
const failed = () => openStore.get().failures.map(({ reason }) => reason);
const busy = () => coreStore.get().busy;

type FakeHandle = PdfDocumentHandle & { readonly destroy: Mock<() => Promise<void>> };

function fakeHandle(pageCount = 3, permissions: unknown = null): FakeHandle {
  return {
    pageCount,
    destroy: vi.fn(async () => undefined),
    raw: { getPermissions: vi.fn(async () => permissions) },
  } as unknown as FakeHandle;
}

function pdfFile(name = 'a.pdf', bytes: Uint8Array = new Uint8Array([1, 2, 3])): File {
  return new File([bytes as BlobPart], name);
}

const pdfText = (text: string) => new TextEncoder().encode(text);

/** Hold every recovery-copy write until `release` is called; the copy is stored once it is. */
function slowStorage(): { readonly release: () => void } {
  const put = storage.putSource;
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  storage.putSource = async (key, bytes) => {
    await gate;
    await put(key, bytes);
  };
  return { release: () => release() };
}

/** A file whose reported size and read bytes are chosen apart. */
function sizedFile(name: string, size: number, readBytes: number): File {
  return {
    name,
    size,
    arrayBuffer: async () => new ArrayBuffer(readBytes),
  } as unknown as File;
}

let session: SessionStore;
let storage: MemoryStorage;

function actions(tier: 'desktop' | 'mobile' = 'desktop') {
  return createOpenActions({ session, t, tier });
}

beforeEach(() => {
  vi.clearAllMocks();
  for (const mock of Object.values(outside)) mock.mockReset();
  coreStore.set(initialCoreState());
  clearToasts();
  openStore.set(initialOpenState());
  fileInput.current = null;
  session = new SessionStore();
  storage = memoryStorage();
  persistenceStore.set({ draftStorage: storage });
  outside.openWithPdfjs.mockImplementation(async () => fakeHandle());
  outside.putRecentHandle.mockResolvedValue(undefined);
  outside.getRecentHandle.mockResolvedValue(null);
});
afterEach(() => {
  for (const tab of session.getSnapshot().tabs) dropHandle(tab.id);
  vi.unstubAllGlobals();
});

describe('openAndFingerprint', () => {
  it('hands back the handle and the fingerprint when both succeed', async () => {
    const handle = fakeHandle();
    await expect(openAndFingerprint(Promise.resolve(handle), Promise.resolve('abc'))).resolves.toEqual([
      handle,
      'abc',
    ]);
    expect(handle.destroy).not.toHaveBeenCalled();
  });

  it('destroys the handle the fingerprint made useless and throws the fingerprint’s error', async () => {
    const handle = fakeHandle();
    const failure = new Error('hash failed');
    await expect(openAndFingerprint(Promise.resolve(handle), Promise.reject(failure))).rejects.toBe(failure);
    expect(handle.destroy).toHaveBeenCalledOnce();
  });

  it('still throws the fingerprint’s error when the useless handle will not shut down', async () => {
    const handle = fakeHandle();
    handle.destroy.mockRejectedValue(new Error('stuck'));
    const failure = new Error('hash failed');
    await expect(openAndFingerprint(Promise.resolve(handle), Promise.reject(failure))).rejects.toBe(failure);
  });

  it('throws the engine’s error when the engine failed, even if the fingerprint failed too', async () => {
    const engine = new ToolError('password-required', { engine: 'pdfjs' });
    await expect(openAndFingerprint(Promise.reject(engine), Promise.reject(new Error('hash')))).rejects.toBe(
      engine,
    );
  });
});

describe('openFile', () => {
  it('opens the bytes as a tab, stores the recovery copy and resets the viewer', async () => {
    const handle = fakeHandle(5);
    outside.openWithPdfjs.mockResolvedValue(handle);
    selectPages([1, 2]);
    showStartScreen();

    await actions().openFile(pdfFile('contract.pdf'));

    const tab = session.active;
    expect(tab).toMatchObject({ name: 'contract.pdf', source: { sha256: 'sha' } });
    expect(handleFor(tab?.id ?? '')).toBe(handle);
    expect(outside.openWithPdfjs).toHaveBeenCalledWith(new Uint8Array([1, 2, 3]), {
      signal: expect.any(AbortSignal),
    });
    expect(outside.addRecentDocument).toHaveBeenCalledWith({
      id: tab?.id,
      name: 'contract.pdf',
      sizeBytes: 3,
      pageCount: 5,
      sha256: 'sha',
    });
    expect([...storage.sources.values()]).toEqual([new Uint8Array([1, 2, 3])]);
    expect(outside.putRecentHandle).not.toHaveBeenCalled();
    expect(openStore.get()).toMatchObject({ showHomeScreen: false, selectedPages: [], opening: null });
    expect(notice()).toBeNull();
    expect(busy()).toBe(false);
  });

  it('keeps the file’s handle on the tab and remembers it for reopening', async () => {
    const fileHandle = { name: 'a.pdf' } as FileSystemFileHandle;

    await actions().openFile(pdfFile(), fileHandle);

    expect(session.active?.source.handle).toBe(fileHandle);
    expect(outside.putRecentHandle).toHaveBeenCalledWith(session.active?.id, fileHandle);
  });

  it('opens a protected file with its password, remembers it, and leaves the read-only sentence to the notice row', async () => {
    await actions().openFile(pdfFile(), undefined, 'secret');

    expect(outside.openWithPdfjs).toHaveBeenCalledWith(expect.any(Uint8Array), {
      signal: expect.any(AbortSignal),
      password: 'secret',
    });
    expect(openStore.get().lockedTabs.get(session.active?.id ?? '')).toBe('secret');
    expect(notice()).toBeNull();
  });

  it('keeps no recovery copy and no file handle of a document opened with its password, and marks the session sensitive', async () => {
    const fileHandle = { name: 'a.pdf' } as FileSystemFileHandle;

    await actions().openFile(pdfFile(), fileHandle, 'secret');

    expect(session.active?.sensitive).toBe(true);
    expect(storage.sources.size).toBe(0);
    expect(outside.putRecentHandle).not.toHaveBeenCalled();
    // The recent list is metadata too: a sensitive session must not name the file on the start screen.
    expect(outside.addRecentDocument).not.toHaveBeenCalled();
  });

  it('stores a file that only an owner password restricts like any other: it opened without a password', async () => {
    // Encrypted, so the engine reports permissions — but nothing was typed, so nothing is secret.
    outside.openWithPdfjs.mockResolvedValue(fakeHandle(2, [4]));
    const fileHandle = { name: 'owned.pdf' } as FileSystemFileHandle;

    await actions().openFile(pdfFile('owned.pdf'), fileHandle);

    expect(outside.openWithPdfjs).toHaveBeenCalledWith(expect.any(Uint8Array), {
      signal: expect.any(AbortSignal),
    });
    expect(session.active?.sensitive).toBe(false);
    expect(openStore.get().lockedTabs.size).toBe(0);
    expect([...storage.sources.values()]).toEqual([new Uint8Array([1, 2, 3])]);
    expect(outside.putRecentHandle).toHaveBeenCalledWith(session.active?.id, fileHandle);
  });

  it('keeps the tab and says the recovery copy was not stored when storage refuses', async () => {
    storage.putSource = async () => {
      throw new Error('full');
    };

    await actions().openFile(pdfFile());

    expect(session.getSnapshot().tabs).toHaveLength(1);
    expect(notice()).toBe('draft.sourceNotStored {"reason":"draft.storageRefused"}');
  });

  it('says the handle could not be remembered the same way', async () => {
    outside.putRecentHandle.mockRejectedValue(new Error('denied'));

    await actions().openFile(pdfFile(), {} as FileSystemFileHandle);

    expect(session.getSnapshot().tabs).toHaveLength(1);
    expect(notice()).toContain('draft.sourceNotStored');
  });

  it('warns about a large document, and appends the storage warning to the same line', async () => {
    outside.openWithPdfjs.mockResolvedValue(fakeHandle(1600));
    storage.putSource = async () => {
      throw new Error('full');
    };

    await actions().openFile(pdfFile());

    expect(notice()).toBe('limit.warn.pages draft.sourceNotStored {"reason":"draft.storageRefused"}');
  });

  it('says editing is off for a document with too many pages for the device', async () => {
    outside.openWithPdfjs.mockResolvedValue(fakeHandle(400));

    await actions('mobile').openFile(pdfFile());

    expect(notice()).toBe('limit.viewingOnly.pages');
    expect(session.getSnapshot().tabs).toHaveLength(1);
  });

  it('says editing is off for a document too heavy for the device', async () => {
    await actions('mobile').openFile(sizedFile('big.pdf', 1, 65 * MIB));

    expect(notice()).toBe('limit.viewingOnly.bytes');
  });

  it('refuses an oversized file before reading it, as a notice', async () => {
    await actions().openFile(sizedFile('huge.pdf', 301 * MIB, 1));

    expect(failed()).toEqual(['error.file-too-large.message error.file-too-large.hint']);
    expect(outside.openWithPdfjs).not.toHaveBeenCalled();
    expect(session.getSnapshot().tabs).toHaveLength(0);
    expect(busy()).toBe(false);
    expect(openStore.get().opening).toBeNull();
  });

  it('destroys the handle and names the file when the document has too many pages', async () => {
    const handle = fakeHandle(2001);
    outside.openWithPdfjs.mockResolvedValue(handle);

    await actions().openFile(pdfFile('long.pdf'));

    expect(handle.destroy).toHaveBeenCalledOnce();
    expect(failed()).toEqual(['error.page-limit.message error.page-limit.hint']);
    expect(session.getSnapshot().tabs).toHaveLength(0);
  });

  it('destroys the handle when the bytes read turn out larger than the limit', async () => {
    const handle = fakeHandle(1);
    outside.openWithPdfjs.mockResolvedValue(handle);

    await actions().openFile(sizedFile('lying.pdf', 1, 301 * MIB));

    expect(handle.destroy).toHaveBeenCalledOnce();
    expect(failed()).toEqual(['error.file-too-large.message error.file-too-large.hint']);
  });

  it('asks for the password of a protected file, keeping the file and its handle', async () => {
    outside.openWithPdfjs.mockRejectedValue(new ToolError('password-required', { engine: 'pdfjs' }));
    const file = pdfFile();
    const fileHandle = {} as FileSystemFileHandle;

    await actions().openFile(file, fileHandle);

    expect(openStore.get().passwordPrompt).toEqual({ file, handle: fileHandle, incorrect: false });
    expect(notice()).toBeNull();
    expect(busy()).toBe(false);
  });

  it('asks again, saying so, when the password was refused', async () => {
    outside.openWithPdfjs.mockRejectedValue(new ToolError('wrong-password', { engine: 'pdfjs' }));
    const file = pdfFile();

    await actions().openFile(file, undefined, 'nope');

    expect(openStore.get().passwordPrompt).toEqual({ file, incorrect: true });
  });

  it('drops the start-screen tool that waited for the file when the open fails', async () => {
    outside.openWithPdfjs.mockRejectedValue(new ToolError('corrupt-document', { engine: 'pdfjs' }));
    openStore.set({ pendingHomeCommand: 'rotate' });

    await actions().openFile(pdfFile('a.pdf', pdfText('%PDF-1.7')));

    expect(openStore.get().pendingHomeCommand).toBeNull();
    expect(failed()).toEqual(['start.failedDamaged']);
  });

  it('keeps a start-screen tool waiting while a password is asked for', async () => {
    outside.openWithPdfjs.mockRejectedValue(new ToolError('password-required', { engine: 'pdfjs' }));
    openStore.set({ pendingHomeCommand: 'rotate' });

    await actions().openFile(pdfFile());

    expect(openStore.get().pendingHomeCommand).toBe('rotate');
  });

  it('reports a failure that is not a tool error as a corrupt document', async () => {
    outside.openWithPdfjs.mockRejectedValue(new Error('anything'));

    await actions().openFile(pdfFile('a.pdf', pdfText('%PDF-1.7')));

    expect(failed()).toEqual(['start.failedDamaged']);
  });

  it('refuses while another operation runs, and drops the waiting start-screen tool', async () => {
    setBusy(true);
    openStore.set({ pendingHomeCommand: 'rotate' });

    await actions().openFile(pdfFile());

    expect(failed()).toEqual(['open.refusedBusy']);
    expect(openStore.get().pendingHomeCommand).toBeNull();
    expect(outside.openWithPdfjs).not.toHaveBeenCalled();
    expect(busy()).toBe(true);
  });

  it('clears the previous notice before it starts', async () => {
    showResult('old');

    await actions().openFile(pdfFile());

    expect(notice()).toBeNull();
  });

  it('leaves the tab the user went back to as it is while the recovery copy is being written', async () => {
    const first = session.openDocument({
      name: 'a.pdf',
      bytes: new Uint8Array(1),
      sha256: 'a',
      pageCount: 3,
    });
    const marks = { annotations: [], measures: [], redactions: [{ id: 'r1' }] };
    session.setOverlays(first.id, marks as never, 'panel.redaction');
    const { release } = slowStorage();

    const opening = actions().openFile(pdfFile('b.pdf'));
    await vi.waitFor(() => expect(session.getSnapshot().tabs).toHaveLength(2));
    session.setActive(first.id);
    selectPages([2]);
    const before = session.active;
    release();
    await opening;

    expect(session.active).toBe(before);
    expect(openStore.get().selectedPages).toEqual([2]);
  });

  it.each([
    ['Sensitive session', () => toggleSensitiveSession(session, t), 'redact.sensitive.on'],
    ['Delete stored copies', () => void purgeActiveDocument(session, t), 'vault.purged {"count":1}'],
  ])('%s waits for the copy being written, then removes it and the handle', async (_, remove, line) => {
    persistenceStore.set({ channel: fakeChannel() });
    // The browser refuses to remove a file that is still being written.
    let writing = false;
    const { putSource, deleteSource } = storage;
    let finish = (): void => undefined;
    storage.putSource = async (key, bytes) => {
      writing = true;
      await putSource(key, new Uint8Array());
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      await putSource(key, bytes);
      writing = false;
    };
    storage.deleteSource = async (key) => {
      if (writing) throw new DOMException('locked', 'NoModificationAllowedError');
      await deleteSource(key);
    };
    const stored = new Set<string>();
    outside.putRecentHandle.mockImplementation(async (id: string) => void stored.add(id));
    outside.deleteRecentHandle.mockImplementation(async (id: string) => void stored.delete(id));

    const opening = actions().openFile(pdfFile(), { name: 'a.pdf' } as FileSystemFileHandle);
    await vi.waitFor(() => expect(writing).toBe(true));
    remove();
    await new Promise((resolve) => setTimeout(resolve, 20));
    finish();
    await opening;
    await vi.waitFor(() => expect(notice()).toBe(line));
    await draftWrites.current;

    expect(storage.sources.size).toBe(0);
    expect([...stored]).toEqual([]);
    expect(notice()).toBe(line);
  });

  it('writes no copy of a tab marked sensitive while an earlier write is still running', async () => {
    const earlier = Promise.withResolvers<void>();
    void queueDraftWrite(() => earlier.promise);
    const put = vi.spyOn(storage, 'putSource');
    const opening = actions().openFile(pdfFile(), { name: 'a.pdf' } as FileSystemFileHandle);
    await vi.waitFor(() => expect(session.active).not.toBeNull());
    session.setSensitive(session.active?.id ?? '', true);
    earlier.resolve();
    await opening;
    expect(put).not.toHaveBeenCalled();
    expect(outside.putRecentHandle).not.toHaveBeenCalled();
  });

  it.each([
    ['is marked sensitive', (id: string) => session.setSensitive(id, true)],
    ['is closed', (id: string) => session.closeTab(id)],
  ])(
    'keeps no copy and no file handle when the tab %s while the copy is being written',
    async (_, change) => {
      persistenceStore.set({ channel: fakeChannel() });
      const { release } = slowStorage();

      const opening = actions().openFile(pdfFile(), { name: 'a.pdf' } as FileSystemFileHandle);
      await vi.waitFor(() => expect(session.active).not.toBeNull());
      change(session.active?.id ?? '');
      release();
      await opening;
      await draftWrites.current;

      expect(outside.putRecentHandle).not.toHaveBeenCalled();
      expect(storage.sources.size).toBe(0);
      persistenceStore.set({ channel: null });
    },
  );

  it.each([
    ['open.empty', new Uint8Array(0)],
    ['open.notPdf', pdfText('just some text')],
    ['start.failedDamaged', pdfText('%PDF-1.7 cut')],
  ])('says %s for a file the engine cannot open', async (line, bytes) => {
    outside.openWithPdfjs.mockRejectedValue(new ToolError('corrupt-document', { engine: 'pdfjs' }));

    await actions().openFile(pdfFile('a.pdf', bytes));

    expect(failed()).toEqual([line]);
  });

  it('says the file could not be read when the browser refuses the read', async () => {
    const locked = pdfFile('locked.pdf');
    locked.arrayBuffer = async () => {
      throw new DOMException('locked', 'NotReadableError');
    };

    await actions().openFile(locked);

    expect(failed()).toEqual(['open.unreadable']);
  });

  it.each([
    ['points past it', '%PDF-1.7\nxref\n0 1\ntrailer\n<<>>\nstartxref\n12\n%%EOF'],
    ['is missing', '%PDF-1.7\n1 0 obj\n<<>>\nendobj\n'],
  ])('says the file is damaged when it opened although the pointer to its index %s', async (_, text) => {
    await actions().openFile(pdfFile('bad.pdf', pdfText(text)));

    expect(notice()).toBe('open.indexDamaged');
  });

  it.each([
    ['a table', '%PDF-1.7\nxref\n0 1\ntrailer\n<<>>\nstartxref\n9\n%%EOF'],
    ['an index stream', '%PDF-1.7\n7 0 obj\n<<>>\nendobj\nstartxref\n9\n%%EOF'],
    [
      'a table after bytes in front of the header',
      'junk\n%PDF-1.7\nxref\n0 1\ntrailer\n<<>>\nstartxref\n9\n%%EOF',
    ],
  ])('says nothing about a file whose index is %s', async (_, text) => {
    await actions().openFile(pdfFile('good.pdf', pdfText(text)));

    expect(notice()).toBeNull();
  });
});

describe('openProducedTab', () => {
  const bytes = new Uint8Array([9, 9]);

  it('registers the produced bytes as a tab and resolves with no warning', async () => {
    const handle = fakeHandle(2);
    outside.openWithPdfjs.mockResolvedValue(handle);

    await expect(actions().openProducedTab('out.pdf', bytes)).resolves.toBeNull();

    const tab = session.active;
    expect(tab?.name).toBe('out.pdf');
    expect(handleFor(tab?.id ?? '')).toBe(handle);
    expect(outside.addRecentDocument).toHaveBeenCalledWith({
      id: tab?.id,
      name: 'out.pdf',
      sizeBytes: 2,
      pageCount: 2,
      sha256: 'sha',
    });
    expect(openStore.get().showHomeScreen).toBe(false);
    expect(notice()).toBeNull();
  });

  it('opens the result as unsaved work, since no file holds its bytes', async () => {
    await actions().openProducedTab('out.pdf', bytes);

    expect(session.active?.source.handle).toBeUndefined();
    expect(session.active?.dirty).toBe(true);
    expect(holdsUnprotectedWork(session.getSnapshot())).toBe(true);
  });

  it('keeps the bytes produced from a document opened with its password as sensitive as it, storing no copy', async () => {
    await expect(actions().openProducedTab('unlocked.pdf', bytes, undefined, true)).resolves.toBeNull();

    expect(session.active?.name).toBe('unlocked.pdf');
    expect(session.active?.sensitive).toBe(true);
    expect(storage.sources.size).toBe(0);
    expect(outside.addRecentDocument).not.toHaveBeenCalled();
  });

  it('stores bytes not made from the sensitive tab in front as any other produced document', async () => {
    await actions().openFile(pdfFile(), undefined, 'secret');
    storage.sources.clear();

    await actions().openProducedTab('scan.pdf', bytes);

    expect(session.active?.name).toBe('scan.pdf');
    expect(session.active?.sensitive).toBe(false);
    expect(storage.sources.size).toBe(1);
  });

  it('resolves with the warning, keeping the tab, when the recovery copy cannot be stored', async () => {
    storage.putSource = async () => {
      throw new Error('full');
    };

    await expect(actions().openProducedTab('out.pdf', bytes)).resolves.toBe(
      'draft.sourceNotStored {"reason":"draft.storageRefused"}',
    );
    expect(session.getSnapshot().tabs).toHaveLength(1);
  });

  it('refuses oversized bytes before opening them', async () => {
    await expect(actions().openProducedTab('x.pdf', new Uint8Array(301 * MIB))).rejects.toMatchObject({
      code: 'file-too-large',
    });
    expect(outside.openWithPdfjs).not.toHaveBeenCalled();
  });

  it('leaves no orphan tab behind when the caller was cancelled while the bytes opened', async () => {
    const handle = fakeHandle();
    outside.openWithPdfjs.mockResolvedValue(handle);
    const controller = new AbortController();
    controller.abort();

    await expect(actions().openProducedTab('x.pdf', bytes, controller.signal)).rejects.toMatchObject({
      code: 'aborted',
    });
    expect(handle.destroy).toHaveBeenCalledOnce();
    expect(session.getSnapshot().tabs).toHaveLength(0);
  });

  it('opens normally for a caller whose signal is still live', async () => {
    await actions().openProducedTab('x.pdf', bytes, new AbortController().signal);
    expect(session.getSnapshot().tabs).toHaveLength(1);
  });

  it('destroys the handle and names the document when it has too many pages', async () => {
    const handle = fakeHandle(2001);
    outside.openWithPdfjs.mockResolvedValue(handle);

    await expect(actions().openProducedTab('x.pdf', bytes)).rejects.toMatchObject({ code: 'page-limit' });
    expect(handle.destroy).toHaveBeenCalledOnce();
    expect(session.getSnapshot().tabs).toHaveLength(0);
  });
});

describe('convertAndOpen', () => {
  const converted = (notes: readonly { key: string; params?: Record<string, unknown> }[] = []) => ({
    bytes: new Uint8Array([7]),
    report: { notes },
  });

  afterEach(() => {
    Object.defineProperty(navigator, 'language', { value: 'en-US', configurable: true });
  });

  it('ignores a file that is neither a convertible document nor a picture', async () => {
    await actions().convertAndOpen(pdfFile('a.xyz'));

    expect(outside.convertToPdf).not.toHaveBeenCalled();
    expect(busy()).toBe(false);
  });

  it('converts a document on A4 portrait with a 15 mm margin and opens it, listing what was approximated', async () => {
    Object.defineProperty(navigator, 'language', { value: 'de-DE', configurable: true });
    outside.convertToPdf.mockResolvedValue(
      converted([
        { key: 'op.note.convert.done' },
        { key: 'op.note.convert.csvTruncated', params: { rows: 5, total: 9 } },
      ]),
    );

    await actions().convertAndOpen(pdfFile('letter.docx'));

    expect(outside.convertToPdf).toHaveBeenCalledWith(
      {
        name: 'letter.docx',
        bytes: new Uint8Array([1, 2, 3]),
        pageSize: 'a4',
        orientation: 'portrait',
        marginMm: 15,
      },
      { signal: expect.any(AbortSignal) },
    );
    expect(session.active?.name).toBe('letter.pdf');
    expect(notice()).toBe(
      'convert.opened {"format":"DOCX"} op.note.convert.csvTruncated {"rows":5,"total":9}',
    );
    expect(busy()).toBe(false);
    expect(operationRunning()).toBe(false);
    expect(openStore.get().opening).toBeNull();
  });

  it('puts a spreadsheet on landscape letter paper in a US locale', async () => {
    outside.convertToPdf.mockResolvedValue(converted());

    await actions().convertAndOpen(pdfFile('sheet.xlsx'));

    expect(outside.convertToPdf).toHaveBeenCalledWith(
      expect.objectContaining({ pageSize: 'letter', orientation: 'landscape' }),
      expect.anything(),
    );
  });

  it('adds the storage warning to the conversion’s line', async () => {
    outside.convertToPdf.mockResolvedValue(converted());
    storage.putSource = async () => {
      throw new Error('full');
    };

    await actions().convertAndOpen(pdfFile('notes.txt'));

    expect(notice()).toBe(
      'convert.opened {"format":"TXT"} draft.sourceNotStored {"reason":"draft.storageRefused"}',
    );
  });

  it('places a picture on a page of the same paper, contained, with its EXIF turn applied', async () => {
    outside.imagesToPdf.mockResolvedValue({ bytes: new Uint8Array([5]) });

    await actions().convertAndOpen(pdfFile('photo.png'));

    expect(outside.imagesToPdf).toHaveBeenCalledWith(
      {
        images: [{ name: 'photo.png', bytes: new Uint8Array([1, 2, 3]) }],
        pageSize: 'letter',
        fit: 'contain',
        marginMm: 0,
        applyExif: true,
      },
      { signal: expect.any(AbortSignal) },
    );
    expect(session.active?.name).toBe('photo.pdf');
    expect(notice()).toBe('convert.imageOpened');
    expect(busy()).toBe(false);
  });

  it('puts a picture on A4 outside the US and Canada', async () => {
    Object.defineProperty(navigator, 'language', { value: 'fr-FR', configurable: true });
    outside.imagesToPdf.mockResolvedValue({ bytes: new Uint8Array([5]) });

    await actions().convertAndOpen(pdfFile('photo.png'));

    expect(outside.imagesToPdf).toHaveBeenCalledWith(
      expect.objectContaining({ pageSize: 'a4' }),
      expect.anything(),
    );
  });

  it('refuses while another operation runs, and drops the waiting start-screen tool', async () => {
    setBusy(true);
    openStore.set({ pendingHomeCommand: 'rotate' });

    await actions().convertAndOpen(pdfFile('a.docx'));

    expect(failed()).toEqual(['open.refusedBusy']);
    expect(openStore.get().pendingHomeCommand).toBeNull();
    expect(outside.convertToPdf).not.toHaveBeenCalled();
  });

  it('refuses while an operation holds the abort controller, leaving it in place', async () => {
    const running = new AbortController();
    coreStore.set({ operation: running });

    await actions().convertAndOpen(pdfFile('a.docx'));

    expect(failed()).toEqual(['open.refusedBusy']);
    expect(coreStore.get().operation).toBe(running);
    expect(busy()).toBe(false);
  });

  it('says the format is not supported when the conversion fails', async () => {
    outside.convertToPdf.mockRejectedValue(new Error('bad file'));
    openStore.set({ pendingHomeCommand: 'rotate' });

    await actions().convertAndOpen(pdfFile('a.docx'));

    expect(failed()).toEqual(['error.unsupported-format.message error.unsupported-format.hint']);
    expect(openStore.get().pendingHomeCommand).toBeNull();
    expect(busy()).toBe(false);
  });

  it('says why a tool error stopped the conversion', async () => {
    outside.convertToPdf.mockRejectedValue(new ToolError('corrupt-document', { engine: 'model' }));

    await actions().convertAndOpen(pdfFile('a.docx'));

    expect(failed()).toEqual(['error.corrupt-document.message error.corrupt-document.hint']);
  });

  it('says nothing when the user gave the conversion up', async () => {
    outside.convertToPdf.mockImplementation(async () => {
      cancelOperation();
      throw new ToolError('aborted', { engine: 'model' });
    });

    await actions().convertAndOpen(pdfFile('a.docx'));

    expect(notice()).toBeNull();
    expect(busy()).toBe(false);
    expect(operationRunning()).toBe(false);
  });

  it('leaves the gate to the run that replaced it', async () => {
    const other = new AbortController();
    outside.convertToPdf.mockImplementation(async () => {
      coreStore.set({ operation: other });
      return converted();
    });

    await actions().convertAndOpen(pdfFile('a.docx'));

    expect(coreStore.get().operation).toBe(other);
    expect(busy()).toBe(true);
  });
});

describe('openFromSurface', () => {
  it('opens a PDF', async () => {
    await actions().openFromSurface(pdfFile('A.PDF'));
    expect(session.active?.name).toBe('A.PDF');
  });

  it('opens a file with an unknown extension as a PDF, so the engine decides', async () => {
    await actions().openFromSurface(pdfFile('scan'));
    expect(session.active?.name).toBe('scan');
  });

  it('converts a Word file rather than refusing it', async () => {
    outside.convertToPdf.mockResolvedValue({ bytes: new Uint8Array([7]), report: { notes: [] } });
    await actions().openFromSurface(pdfFile('a.docx'));
    expect(session.active?.name).toBe('a.pdf');
    expect(outside.openWithPdfjs).toHaveBeenCalledOnce();
  });

  it('converts a picture', async () => {
    outside.imagesToPdf.mockResolvedValue({ bytes: new Uint8Array([7]) });
    await actions().openFromSurface(pdfFile('a.jpg'));
    expect(notice()).toBe('convert.imageOpened');
  });

  it('says which kind of document cannot be converted and drops the waiting tool', async () => {
    openStore.set({ pendingHomeCommand: 'rotate' });

    await actions().openFromSurface(pdfFile('old.doc'));

    expect(failed()).toEqual(['convert.unsupported {"kind":"DOC"}']);
    expect(openStore.get().pendingHomeCommand).toBeNull();
    expect(session.getSnapshot().tabs).toHaveLength(0);
  });

  it('turns an unexpected failure into a notice instead of an unhandled rejection', async () => {
    openStore.set({ pendingHomeCommand: 'rotate' });
    const broken = {
      name: 'a.pdf',
      get size(): number {
        throw new Error('unreadable');
      },
    } as unknown as File;

    await actions().openFromSurface(broken);

    expect(failed()).toEqual(['error.corrupt-document.message error.corrupt-document.hint']);
    expect(openStore.get().pendingHomeCommand).toBeNull();
  });

  it('keeps the file’s handle for in-place save', async () => {
    const fileHandle = {} as FileSystemFileHandle;
    await actions().openFromSurface(pdfFile(), fileHandle);
    expect(session.active?.source.handle).toBe(fileHandle);
  });
});

describe('openFilesFromSurface', () => {
  it('opens each file in its own tab, in order, pairing handles by name', async () => {
    const second = { name: 'b.pdf' } as FileSystemFileHandle;

    await actions().openFilesFromSurface([pdfFile('a.pdf'), pdfFile('b.pdf')], [null, second]);

    expect(session.getSnapshot().tabs.map((tab) => tab.name)).toEqual(['a.pdf', 'b.pdf']);
    expect(session.getSnapshot().tabs.map((tab) => tab.source.handle)).toEqual([undefined, second]);
  });

  it('opens files that come without handles', async () => {
    await actions().openFilesFromSurface([pdfFile('a.pdf')]);
    expect(session.getSnapshot().tabs).toHaveLength(1);
  });

  it('names every file that did not open once all of them were tried', async () => {
    outside.openWithPdfjs.mockRejectedValueOnce(new ToolError('page-limit', { engine: 'pdfjs' }));

    await actions().openFilesFromSurface([pdfFile('broken.pdf'), pdfFile('good.pdf'), pdfFile('old.doc')]);

    expect(session.getSnapshot().tabs.map((tab) => tab.name)).toEqual(['good.pdf']);
    expect(notice()).toBe(
      'start.failed {"name":"broken.pdf"}. error.page-limit.message error.page-limit.hint start.failed {"name":"old.doc"}. convert.unsupported {"kind":"DOC"}',
    );
  });

  describe('with a protected file among them', () => {
    const protectedFile = () => new ToolError('password-required', { engine: 'pdfjs' });
    const tooLong = () => new ToolError('page-limit', { engine: 'pdfjs' });
    const locked = pdfFile('locked.pdf');
    const PAGE_LIMIT = 'error.page-limit.message error.page-limit.hint';
    const BROKEN = `start.failed {"name":"broken.pdf"}. ${PAGE_LIMIT}`;
    const answer = async (password: string) => {
      dismissPasswordPrompt();
      await actions().openFile(locked, undefined, password);
    };

    it('keeps the failure listed on the start screen, and says it over the document the password opens', async () => {
      outside.openWithPdfjs
        .mockRejectedValueOnce(protectedFile())
        .mockRejectedValueOnce(tooLong())
        .mockRejectedValueOnce(new ToolError('wrong-password', { engine: 'pdfjs' }));
      await actions().openFilesFromSurface([locked, pdfFile('broken.pdf')]);
      expect(failed()).toEqual([PAGE_LIMIT]);

      await answer('wrong');
      expect(openStore.get().passwordPrompt?.incorrect).toBe(true);
      expect(failed()).toEqual([PAGE_LIMIT]);
      expect(notice()).toBeNull();
      await answer('secret');
      expect(session.active?.name).toBe('locked.pdf');
      expect(toastStore.get()).toMatchObject({ toast: { kind: 'problem', text: BROKEN }, waiting: [] });

      await actions().openFile(pdfFile('next.pdf'));
      expect(notice()).toBeNull();
    });

    it('says the joined note over a document, with the problem coming back after it', async () => {
      await actions().openFile(pdfFile('front.pdf'));
      outside.openWithPdfjs
        .mockRejectedValueOnce(protectedFile())
        .mockRejectedValueOnce(tooLong())
        .mockResolvedValue(fakeHandle(1600));
      await actions().openFilesFromSurface([locked, pdfFile('broken.pdf'), pdfFile('long.pdf')]);
      await answer('secret');

      const { toast, waiting } = toastStore.get();
      expect(toast?.text).toBe('long.pdf: limit.warn.pages locked.pdf: limit.warn.pages');
      expect(waiting).toMatchObject([{ kind: 'problem', text: BROKEN }]);
    });

    it('does not say a closed note again when the password brings nothing to add', async () => {
      outside.openWithPdfjs.mockRejectedValueOnce(protectedFile()).mockResolvedValueOnce(fakeHandle(1600));
      await actions().openFilesFromSurface([locked, pdfFile('long.pdf')]);
      expect(notice()).toBe('long.pdf: limit.warn.pages');
      closeToast();
      await answer('secret');
      expect(notice()).toBeNull();
    });

    it('names no file when it is the only one', async () => {
      outside.openWithPdfjs.mockRejectedValueOnce(protectedFile()).mockResolvedValueOnce(fakeHandle(1600));
      await actions().openFile(locked);
      await answer('secret');
      expect(notice()).toBe('limit.warn.pages');
    });

    it('names no file when it is the only one, also after a refused password', async () => {
      outside.openWithPdfjs
        .mockRejectedValueOnce(protectedFile())
        .mockRejectedValueOnce(new ToolError('wrong-password', { engine: 'pdfjs' }))
        .mockResolvedValueOnce(fakeHandle(1600));
      await actions().openFile(locked);
      await answer('wrong');
      expect(notice()).toBeNull();
      await answer('secret');
      expect(notice()).toBe('limit.warn.pages');
    });

    it('takes in a file dropped while the password is asked for, and says what came of each', async () => {
      outside.openWithPdfjs
        .mockRejectedValueOnce(protectedFile())
        .mockRejectedValueOnce(tooLong())
        .mockRejectedValueOnce(tooLong())
        .mockResolvedValueOnce(fakeHandle(1600));
      await actions().openFilesFromSurface([locked, pdfFile('broken.pdf')]);
      await actions().openFile(pdfFile('dropped.pdf'));
      expect(openStore.get().failures.map(({ name }) => name)).toEqual(['broken.pdf', 'dropped.pdf']);
      await answer('secret');

      const { toast, waiting } = toastStore.get();
      expect(toast?.text).toBe('locked.pdf: limit.warn.pages');
      expect(waiting.map(({ text }) => text)).toEqual([
        `${BROKEN} start.failed {"name":"dropped.pdf"}. ${PAGE_LIMIT}`,
      ]);
    });

    it('keeps the note of a file dropped meanwhile apart from the one the password opens', async () => {
      outside.openWithPdfjs.mockRejectedValueOnce(protectedFile()).mockResolvedValue(fakeHandle(1600));
      await actions().openFile(locked);
      await actions().openFile(pdfFile('dropped.pdf'));
      await answer('secret');
      expect(notice()).toBe('dropped.pdf: limit.warn.pages locked.pdf: limit.warn.pages');
    });

    it('says nothing of an earlier open once its question was cancelled', async () => {
      outside.openWithPdfjs
        .mockRejectedValueOnce(protectedFile())
        .mockRejectedValueOnce(tooLong())
        .mockRejectedValueOnce(protectedFile())
        .mockResolvedValueOnce(fakeHandle(1600));
      await actions().openFilesFromSurface([pdfFile('first.pdf'), pdfFile('broken.pdf')]);
      dismissPasswordPrompt();
      await actions().openFile(locked);
      expect(failed()).toEqual([]);
      await answer('secret');
      expect(toastStore.get()).toMatchObject({ toast: { text: 'limit.warn.pages' }, waiting: [] });
    });
  });

  it('asks for the password of each protected file, one after the other', async () => {
    outside.openWithPdfjs.mockRejectedValue(new ToolError('password-required', { engine: 'pdfjs' }));

    await actions().openFilesFromSurface([pdfFile('p1.pdf'), pdfFile('p2.pdf')]);

    expect(openStore.get().passwordPrompt?.file.name).toBe('p1.pdf');
    dismissPasswordPrompt();
    expect(openStore.get().passwordPrompt?.file.name).toBe('p2.pdf');
    dismissPasswordPrompt();
    expect(openStore.get().passwordPrompt).toBeNull();
  });

  it('attaches no handle to files that share a name, since either could be the other’s', async () => {
    const handles = [1, 2].map((n) => ({ name: 'x.pdf', n }) as unknown as FileSystemFileHandle);

    await actions().openFilesFromSurface([pdfFile('x.pdf'), pdfFile('x.pdf')], handles);

    expect(session.getSnapshot().tabs.map((tab) => tab.source.handle)).toEqual([undefined, undefined]);
  });

  it('opens the files after one whose opening fails unexpectedly, and says which one failed', async () => {
    openStore.set({ pendingHomeCommand: 'rotate' });
    const broken = {
      name: 'broken.pdf',
      get size(): number {
        throw new Error('unreadable');
      },
    } as unknown as File;

    await Promise.all([actions().openFile(broken), actions().openFile(pdfFile('next.pdf'))]);

    expect(session.getSnapshot().tabs.map((tab) => tab.name)).toEqual(['next.pdf']);
    expect(notice()).toBe(
      'start.failed {"name":"broken.pdf"}. error.corrupt-document.message error.corrupt-document.hint',
    );
    expect(openStore.get()).toMatchObject({ queue: null, pendingHomeCommand: null });
  });

  it('opens files dropped one after another in turn, though the first is still loading', async () => {
    let finish = (_: PdfDocumentHandle) => {};
    outside.openWithPdfjs.mockImplementationOnce(
      () =>
        new Promise<PdfDocumentHandle>((resolve) => {
          finish = resolve;
        }),
    );

    const first = actions().openFilesFromSurface([pdfFile('big.pdf')]);
    const second = actions().openFromSurface(pdfFile('small.pdf'));
    await vi.waitFor(() => expect(outside.openWithPdfjs).toHaveBeenCalledOnce());
    finish(fakeHandle());
    await Promise.all([first, second]);

    expect(session.getSnapshot().tabs.map((tab) => tab.name)).toEqual(['big.pdf', 'small.pdf']);
    expect(notice()).toBeNull();
  });
});

describe('openViaPicker', () => {
  it('clicks the hidden input when the browser has no File System Access picker', async () => {
    const click = vi.fn();
    const input = { click, multiple: false };
    fileInput.current = input as unknown as HTMLInputElement;

    await actions().openViaPicker();

    expect(click).toHaveBeenCalledOnce();
    expect(input.multiple).toBe(true);
  });

  it('does nothing further when there is no input to click either', async () => {
    await expect(actions().openViaPicker()).resolves.toBeUndefined();
  });

  it('offers PDFs and every convertible type, and opens what was picked with its handle', async () => {
    const file = pdfFile('picked.pdf');
    const picked = { name: file.name, getFile: async () => file } as unknown as FileSystemFileHandle;
    const picker = vi.fn(async () => [picked]);
    vi.stubGlobal('showOpenFilePicker', picker);

    await actions().openViaPicker();

    expect(picker).toHaveBeenCalledWith({
      multiple: true,
      excludeAcceptAllOption: false,
      types: [
        { description: 'open.pdfFilter', accept: { 'application/pdf': ['.pdf'] } },
        {
          description: 'open.anyFilter',
          accept: expect.objectContaining({ 'application/pdf': ['.pdf'], 'text/plain': expect.any(Array) }),
        },
      ],
    });
    expect(session.active).toMatchObject({ name: 'picked.pdf', source: { handle: picked } });
  });

  it('opens every file that was picked with its own handle, and names the one it cannot read', async () => {
    const [a, b] = [pdfFile('a.pdf'), pdfFile('b.pdf')].map((file) => ({
      name: file.name,
      getFile: async () => file,
    }));
    const gone = {
      name: 'gone.pdf',
      getFile: () => Promise.reject(new DOMException('gone', 'NotFoundError')),
    };
    vi.stubGlobal(
      'showOpenFilePicker',
      vi.fn(async () => [a, gone, b]),
    );

    await actions().openViaPicker();

    expect(session.getSnapshot().tabs.map((tab) => [tab.name, tab.source.handle])).toEqual([
      ['a.pdf', a],
      ['b.pdf', b],
    ]);
    // Over an open document it is a message, not a line of the start screen.
    expect(notice()).toBe('start.failed {"name":"gone.pdf"}. open.unreadable');
  });

  it('says so when the picked file cannot be read', async () => {
    openStore.set({ pendingHomeCommand: 'rotate' });
    const picked = {
      name: 'gone.pdf',
      getFile: async () => {
        throw new DOMException('gone', 'NotFoundError');
      },
    } as unknown as FileSystemFileHandle;
    vi.stubGlobal(
      'showOpenFilePicker',
      vi.fn(async () => [picked]),
    );

    await expect(actions().openViaPicker()).resolves.toBeUndefined();

    expect(failed()).toEqual(['open.unreadable']);
    expect(openStore.get().pendingHomeCommand).toBeNull();
  });

  it('opens nothing when the picker returns nothing', async () => {
    vi.stubGlobal(
      'showOpenFilePicker',
      vi.fn(async () => []),
    );

    await actions().openViaPicker();

    expect(session.getSnapshot().tabs).toHaveLength(0);
    expect(notice()).toBeNull();
  });

  it('treats a cancelled picker as a decision: no notice, and the waiting tool is dropped', async () => {
    openStore.set({ pendingHomeCommand: 'rotate' });
    vi.stubGlobal(
      'showOpenFilePicker',
      vi.fn(async () => {
        throw new DOMException('cancelled', 'AbortError');
      }),
    );

    await actions().openViaPicker();

    expect(notice()).toBeNull();
    expect(openStore.get().pendingHomeCommand).toBeNull();
  });

  it('says the picker failed for any other picker error, and drops the waiting tool', async () => {
    openStore.set({ pendingHomeCommand: 'rotate' });
    vi.stubGlobal(
      'showOpenFilePicker',
      vi.fn(async () => {
        throw new DOMException('blocked', 'SecurityError');
      }),
    );

    await actions().openViaPicker();

    expect(notice()).toBe('open.pickerFailed');
    expect(openStore.get().pendingHomeCommand).toBeNull();
  });

  it('treats a picker error that is not a DOMException as a failure too', async () => {
    vi.stubGlobal(
      'showOpenFilePicker',
      vi.fn(async () => {
        throw new Error('weird');
      }),
    );

    await actions().openViaPicker();

    expect(notice()).toBe('open.pickerFailed');
  });
});

describe('selectRecent', () => {
  const item = { id: 'doc-1', name: 'doc.pdf', sizeBytes: 3, openedAt: 1 };
  const click = vi.fn();

  beforeEach(() => {
    fileInput.current = { click } as unknown as HTMLInputElement;
  });

  it('switches to the tab that is already open, by identity, and leaves the start screen', async () => {
    const tab = session.openDocument({
      id: 'doc-1',
      name: 'other.pdf',
      bytes: new Uint8Array(1),
      sha256: 'x',
      pageCount: 1,
    });
    session.openDocument({ name: 'doc.pdf', bytes: new Uint8Array(1), sha256: 'y', pageCount: 1 });

    await actions().selectRecent(item);

    expect(session.active?.id).toBe(tab.id);
    expect(openStore.get().showHomeScreen).toBe(false);
    expect(outside.getRecentHandle).not.toHaveBeenCalled();
  });

  it('reopens the file the entry was opened from', async () => {
    const stored = {} as FileSystemFileHandle;
    const reopened = pdfFile('doc.pdf');
    outside.getRecentHandle.mockResolvedValue(stored);
    outside.reopenFromHandle.mockResolvedValue({ kind: 'file', file: reopened, handle: stored });

    await actions().selectRecent(item);

    expect(outside.reopenFromHandle).toHaveBeenCalledWith(stored);
    expect(session.active).toMatchObject({ name: 'doc.pdf', source: { handle: stored } });
  });

  it('says permission was refused and does not ask again with the picker', async () => {
    outside.getRecentHandle.mockResolvedValue({});
    outside.reopenFromHandle.mockResolvedValue({ kind: 'denied' });

    await actions().selectRecent(item);

    expect(notice()).toBe('home.reopen.denied {"name":"doc.pdf"}');
    expect(click).not.toHaveBeenCalled();
    expect(session.getSnapshot().tabs).toHaveLength(0);
  });

  it('says the file is gone and falls back to the stored recovery copy', async () => {
    outside.getRecentHandle.mockResolvedValue({});
    outside.reopenFromHandle.mockResolvedValue({ kind: 'missing' });
    storage.drafts.set('doc-1', manifest('doc-1', { name: 'doc.pdf', pageCount: 4 }));
    storage.sources.set('src-doc-1', new Uint8Array([4, 5]));

    await actions().selectRecent(item);

    expect(notice()).toBe('home.reopen.missing {"name":"doc.pdf"}');
    expect(session.active).toMatchObject({ id: 'doc-1', name: 'doc.pdf' });
  });

  it('reopens the entry from its recovery copy under the entry’s own identity', async () => {
    const handle = fakeHandle(4);
    outside.openWithPdfjs.mockResolvedValue(handle);
    storage.drafts.set('doc-1', manifest('doc-1', { name: 'doc.pdf', pageCount: 4 }));
    storage.sources.set('src-doc-1', new Uint8Array([4, 5]));
    showStartScreen();

    await actions().selectRecent(item);

    expect(session.active).toMatchObject({ id: 'doc-1', name: 'doc.pdf', source: { sha256: 'sha' } });
    expect(handleFor('doc-1')).toBe(handle);
    expect(openStore.get().showHomeScreen).toBe(false);
    expect(click).not.toHaveBeenCalled();
  });

  it('says so, then offers the picker, when the draft’s source is gone', async () => {
    storage.drafts.set('doc-1', manifest('doc-1'));

    await actions().selectRecent(item);

    expect(notice()).toBe('error.corrupt-document.message error.corrupt-document.hint');
    expect(click).toHaveBeenCalledOnce();
    expect(session.getSnapshot().tabs).toHaveLength(0);
  });

  it('restores what startup recovery would: the history, the dirty flag and the source’s page count', async () => {
    outside.openWithPdfjs.mockResolvedValue(fakeHandle(5));
    storage.drafts.set(
      'doc-1',
      manifest('doc-1', {
        name: 'doc.pdf',
        pageCount: 2,
        sourcePageCount: 5,
        lastWrittenSha256: 'e'.repeat(64),
      }),
    );
    storage.sources.set('src-doc-1', new Uint8Array([4, 5]));

    await actions().selectRecent(item);

    expect(session.active).toMatchObject({
      id: 'doc-1',
      dirty: true,
      lastWrittenSha256: 'e'.repeat(64),
      source: { pageCount: 5 },
    });
  });

  it('says where the document is, and opens nothing, when another window has it open', async () => {
    storage.drafts.set('doc-1', manifest('doc-1', { name: 'doc.pdf' }));
    storage.sources.set('src-doc-1', new Uint8Array([4, 5]));
    persistenceStore.set({ channel: fakeChannel({ claimDraft: async () => false }) });

    await actions().selectRecent(item);

    expect(notice()).toBe('draft.openElsewhere {"name":"doc.pdf"}');
    expect(session.getSnapshot().tabs).toHaveLength(0);
    expect(click).not.toHaveBeenCalled();
  });

  it('offers the picker when no draft belongs to the entry', async () => {
    await actions().selectRecent(item);

    expect(click).toHaveBeenCalledOnce();
  });

  it('says so, then offers the picker, when the recovery copy cannot be read back', async () => {
    storage.readDrafts = async () => {
      throw new ToolError('corrupt-document', { engine: 'model' });
    };

    await actions().selectRecent(item);

    expect(notice()).toBe('error.corrupt-document.message error.corrupt-document.hint');
    expect(click).toHaveBeenCalledOnce();
  });
});

describe('a tab closed before its first automatic save', () => {
  it('takes the recovery copy it stored on open with it', async () => {
    persistenceStore.set({ draftStorage: storage, channel: fakeChannel() });
    await actions().openFile(pdfFile('a.pdf'));
    const tab = session.active;
    if (tab === null) throw new Error('no tab');
    expect([...storage.sources.keys()]).toEqual(['src-sha']);
    session.closeTab(tab.id);
    const { forgetDraft } = await import('../persistence/draft-vault');
    expect(await forgetDraft(session, tab.id)).toEqual(['src-sha']);
    expect(storage.sources.size).toBe(0);
  });

  it('takes the copy of a produced tab with it too', async () => {
    persistenceStore.set({ draftStorage: storage, channel: fakeChannel() });
    await actions().openProducedTab('made.pdf', new Uint8Array([9, 9]));
    const tab = session.active;
    if (tab === null) throw new Error('no tab');
    session.closeTab(tab.id);
    const { forgetDraft } = await import('../persistence/draft-vault');
    expect(await forgetDraft(session, tab.id)).toEqual(['src-sha']);
  });
});

describe('a file that did not open', () => {
  const damaged = pdfFile('broken.pdf', pdfText('%PDF-1.7 cut'));
  const corrupt = new ToolError('corrupt-document', { engine: 'pdfjs' });
  const report = {
    notes: [{ kind: 'lost', key: 'op.note.repair.recovered', params: { pages: 1, total: 2 } }],
  };

  it('is offered for repair on the start screen only when it is a damaged PDF', async () => {
    outside.openWithPdfjs.mockRejectedValue(corrupt);
    await actions().openFile(damaged);
    expect(openStore.get().failures).toEqual([
      { name: 'broken.pdf', reason: 'start.failedDamaged', damaged },
    ]);

    await actions().openFile(pdfFile('note.pdf', pdfText('plain text')));
    expect(openStore.get().failures).toEqual([{ name: 'note.pdf', reason: 'open.notPdf' }]);
  });

  it('is a problem with both ways on over an open document, and the repair needs no second file choice', async () => {
    const input = document.createElement('input');
    const click = vi.spyOn(input, 'click').mockReturnValue();
    fileInput.current = input;
    await actions().openFile(pdfFile('good.pdf'));
    outside.openWithPdfjs.mockRejectedValueOnce(corrupt);
    await actions().openFile(damaged);

    expect(openStore.get().failures).toEqual([]);
    const { toast } = toastStore.get();
    if (toast?.kind !== 'problem') throw new Error('no problem was shown');
    expect(toast.text).toBe('start.failed {"name":"broken.pdf"}. start.failedDamaged');
    expect(toast.actions.map(({ label }) => label)).toEqual(['start.repair', 'start.chooseOther']);
    toast.actions[1]?.run();
    expect(click).toHaveBeenCalledOnce();

    outside.repairDocument.mockResolvedValue({ bytes: new Uint8Array([9]), repaired: true, report });
    toast.actions[0]?.run();
    await vi.waitFor(() =>
      expect(session.getSnapshot().tabs.map((tab) => tab.name)).toEqual([
        'good.pdf',
        'broken-repair.suffix.pdf',
      ]),
    );
    expect(outside.repairDocument.mock.calls[0]?.[0]).toEqual(pdfText('%PDF-1.7 cut'));
  });

  it('opens repaired beside the original, saying at once what was lost, with the report behind it', async () => {
    outside.repairDocument.mockResolvedValue({ bytes: new Uint8Array([9]), repaired: true, report });
    await actions().repairAndOpen(damaged);

    expect(notice()).toBe(
      'repair.done {"name":"broken-repair.suffix.pdf"} op.note.repair.recovered {"pages":1,"total":2}',
    );
    const { toast } = toastStore.get();
    if (toast?.kind !== 'result') throw new Error('no result was shown');
    toast.actions[0]?.run();
    expect(dialogsStore.get().reportView?.report).toBe(report);
    expect(busy()).toBe(false);
  });

  it('says beside a warning when nothing was damaged, and leaves the rest to the report', async () => {
    const notes = [
      { kind: 'warning', key: 'op.note.repair.recovered', params: { pages: 2, total: 2 } },
      { kind: 'preserved', key: 'op.note.repair.verified', params: { pages: 2 } },
    ];
    outside.repairDocument.mockResolvedValue({
      bytes: new Uint8Array([9]),
      repaired: false,
      report: { notes },
    });
    await actions().repairAndOpen(damaged);
    expect(notice()).toBe(
      'repair.doneClean {"name":"broken-repair.suffix.pdf"} op.note.repair.recovered {"pages":2,"total":2}',
    );
  });

  it('says why a repair failed for another reason than the damage', async () => {
    outside.repairDocument.mockRejectedValue(new ToolError('page-limit', { engine: 'model' }));
    await actions().repairAndOpen(damaged);
    expect(failed()).toEqual([expect.stringContaining('error.page-limit.message')]);
  });

  it('is not repaired while another operation runs', async () => {
    setBusy(true);
    await actions().repairAndOpen(damaged);
    expect(failed()).toEqual(['open.refusedBusy']);
    expect(outside.repairDocument).not.toHaveBeenCalled();
  });

  it('is not offered for repair again when the repair found nothing to read', async () => {
    outside.repairDocument.mockRejectedValue(corrupt);
    await actions().repairAndOpen(damaged);
    expect(openStore.get().failures).toEqual([{ name: 'broken.pdf', reason: 'start.repairFailed' }]);
  });

  it('says so when the user gives up after a refused password', () => {
    actions().passwordGivenUp('locked.pdf');
    expect(openStore.get().failures).toEqual([
      { name: 'locked.pdf', reason: 'error.wrong-password.message' },
    ]);
  });

  it('lists a file given up beside the ones that failed, before and after it', async () => {
    const names = () => openStore.get().failures.map(({ name }) => name);
    openStore.set({ failures: [{ name: 'broken.pdf', reason: 'x' }] });
    actions().passwordGivenUp('locked.pdf');
    expect(names()).toEqual(['broken.pdf', 'locked.pdf']);

    const slow = Promise.withResolvers<FakeHandle>();
    outside.openWithPdfjs.mockReturnValue(slow.promise);
    const opening = actions().openFile(pdfFile('slow.pdf'));
    actions().passwordGivenUp('locked.pdf');
    slow.reject(new ToolError('page-limit', { engine: 'pdfjs' }));
    await opening;
    expect(names()).toEqual(['locked.pdf', 'slow.pdf']);
  });

  it('is forgotten when the next open starts', async () => {
    openStore.set({ failures: [{ name: 'broken.pdf', reason: 'x' }] });
    outside.openWithPdfjs.mockRejectedValue(new ToolError('password-required', { engine: 'pdfjs' }));
    await actions().openFile(pdfFile('next.pdf'));
    expect(openStore.get().failures).toEqual([]);
  });
});

describe('giving up an open', () => {
  it('leaves no tab, no message and no engine document behind', async () => {
    const late = fakeHandle();
    let arrive = (_handle: FakeHandle) => {};
    outside.openWithPdfjs.mockReturnValue(
      new Promise<FakeHandle>((resolve) => {
        arrive = resolve;
      }),
    );
    openStore.set({ pendingHomeCommand: 'page.split' });
    const opening = actions().openFile(pdfFile('slow.pdf'));
    await vi.waitFor(() => expect(outside.openWithPdfjs).toHaveBeenCalled());
    expect(openStore.get().opening?.name).toBe('slow.pdf');

    openStore.get().opening?.cancel?.();
    expect(outside.openWithPdfjs.mock.calls[0]?.[1].signal.aborted).toBe(true);
    arrive(late);
    await opening;

    expect(late.destroy).toHaveBeenCalledOnce();
    expect(session.getSnapshot().tabs).toEqual([]);
    expect(openStore.get()).toMatchObject({ opening: null, failures: [], pendingHomeCommand: null });
    expect(notice()).toBeNull();
    expect(busy()).toBe(false);
  });

  it.each([
    ['a conversion', 'note.txt', false, 'convertToPdf'],
    ['a repair', 'broken.pdf', true, 'repairDocument'],
  ] as const)('stops %s the same way', async (_what, name, repairing, work) => {
    outside[work].mockImplementation(
      (_input: unknown, { signal }: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new Error('stopped')));
        }),
    );
    const { convertAndOpen, repairAndOpen } = actions();
    const opening = (repairing ? repairAndOpen : convertAndOpen)(pdfFile(name));
    await vi.waitFor(() => expect(outside[work]).toHaveBeenCalled());
    expect(openStore.get().opening).toMatchObject({ name, repairing });

    openStore.get().opening?.cancel?.();
    await opening;

    expect(session.getSnapshot().tabs).toEqual([]);
    expect(openStore.get()).toMatchObject({ opening: null, failures: [] });
    expect(notice()).toBeNull();
    expect(busy()).toBe(false);
  });
});
