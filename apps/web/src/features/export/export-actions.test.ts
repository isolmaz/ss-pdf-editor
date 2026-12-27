// @vitest-environment happy-dom
/** Where the context menu opens, and how the working bytes are read: the exact call into the materialiser. */

import type { PdfDocumentHandle } from 'pdf-core/engines/pdfjs-handle';
import type { OperationContext } from 'pdf-core/ops/types';
import { SessionStore, type SessionTab } from 'pdf-model';
import { createTranslator, ToolError } from 'pdf-shared';
import type { ViewerApi } from 'pdf-ui/viewer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { adoptHandle, dropHandle } from '../core/handles';
import { editableOverlays } from '../marks/overlays';
import { initialSaveState, saveStore, viewerChanged } from '../save/save-store';
import { createCurrentBytes, showContextMenu } from './export-actions';
import { exportStore, initialExportState } from './export-store';

const mocks = vi.hoisted(() => ({ materializeBase: vi.fn() }));
vi.mock('../../operations', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../operations')>()),
  materializeBase: mocks.materializeBase,
}));

beforeEach(() => {
  vi.clearAllMocks();
  exportStore.set(initialExportState());
});

describe('showContextMenu', () => {
  afterEach(() => vi.restoreAllMocks());

  it('swallows the browser menu and opens ours at the pointer with the trimmed selection', () => {
    vi.spyOn(window, 'getSelection').mockReturnValue({ toString: () => '  some words \n' } as Selection);
    const preventDefault = vi.fn();
    showContextMenu({ preventDefault, clientX: 40, clientY: 60 });
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(exportStore.get().contextMenu).toEqual({
      x: 40,
      y: 60,
      pageIndex: null,
      hasSelection: true,
      selectedText: 'some words',
    });
  });

  it('opens under the focused element when the menu was asked for with the keyboard and has no pointer', () => {
    vi.spyOn(window, 'getSelection').mockReturnValue(null);
    const focused = document.createElement('button');
    vi.spyOn(focused, 'getBoundingClientRect').mockReturnValue(new DOMRect(120, 300, 80, 24));
    showContextMenu({ preventDefault: vi.fn(), clientX: 0, clientY: 0, target: focused });
    expect(exportStore.get().contextMenu).toEqual({
      x: 120,
      y: 324,
      pageIndex: null,
      hasSelection: false,
      selectedText: '',
    });
  });

  it('keeps a position that is only partly zero, and a keyboard event without an element', () => {
    vi.spyOn(window, 'getSelection').mockReturnValue(null);
    const edge = document.createElement('div');
    vi.spyOn(edge, 'getBoundingClientRect').mockReturnValue(new DOMRect(120, 300, 80, 24));
    // A pointer at the left edge of the window is a real position, not a missing one.
    showContextMenu({ preventDefault: vi.fn(), clientX: 0, clientY: 5, target: edge });
    expect(exportStore.get().contextMenu).toEqual({
      x: 0,
      y: 5,
      pageIndex: null,
      hasSelection: false,
      selectedText: '',
    });
    showContextMenu({ preventDefault: vi.fn(), clientX: 7, clientY: 0, target: edge });
    expect(exportStore.get().contextMenu).toEqual({
      x: 7,
      y: 0,
      pageIndex: null,
      hasSelection: false,
      selectedText: '',
    });
    // Nothing to anchor to: the position stays what the event said.
    showContextMenu({ preventDefault: vi.fn(), clientX: 0, clientY: 0, target: window });
    expect(exportStore.get().contextMenu).toEqual({
      x: 0,
      y: 0,
      pageIndex: null,
      hasSelection: false,
      selectedText: '',
    });
  });

  it('names the page under the pointer', () => {
    vi.spyOn(window, 'getSelection').mockReturnValue(null);
    const pointToPage = vi.fn(() => ({ pageIndex: 3 }));
    viewerChanged({ pointToPage } as unknown as ViewerApi);
    showContextMenu({ preventDefault: vi.fn(), clientX: 40, clientY: 60 });
    expect(pointToPage).toHaveBeenCalledExactlyOnceWith(40, 60);
    expect(exportStore.get().contextMenu?.pageIndex).toBe(3);
    saveStore.set(initialSaveState());
  });

  it('records no selection when the browser has none', () => {
    vi.spyOn(window, 'getSelection').mockReturnValue(null);
    showContextMenu({ preventDefault: vi.fn(), clientX: 1, clientY: 2 });
    expect(exportStore.get().contextMenu).toEqual({
      x: 1,
      y: 2,
      pageIndex: null,
      hasSelection: false,
      selectedText: '',
    });
  });

  it('records no selection when the selected text is only whitespace', () => {
    vi.spyOn(window, 'getSelection').mockReturnValue({ toString: () => '   ' } as Selection);
    showContextMenu({ preventDefault: vi.fn(), clientX: 5, clientY: 6 });
    expect(exportStore.get().contextMenu).toEqual({
      x: 5,
      y: 6,
      pageIndex: null,
      hasSelection: false,
      selectedText: '',
    });
  });
});

describe('createCurrentBytes', () => {
  const t = createTranslator('en');
  const handle = { name: 'handle' } as unknown as PdfDocumentHandle;
  const operation: OperationContext = { signal: new AbortController().signal };
  let session: SessionStore;
  let tab: SessionTab;

  beforeEach(() => {
    session = new SessionStore();
  });
  afterEach(() => dropHandle(tab?.id ?? ''));

  function open() {
    session.openDocument({ name: 'a.pdf', bytes: new Uint8Array([1, 2, 3]), sha256: 'hash', pageCount: 2 });
    tab = session.active as SessionTab;
  }

  it('materialises the live tab on its live handle, with the pending overlays', async () => {
    open();
    adoptHandle(tab.id, handle);
    const bytes = new Uint8Array([9]);
    mocks.materializeBase.mockResolvedValue(bytes);

    const read = createCurrentBytes({ session, t });

    await expect(read(operation)).resolves.toBe(bytes);
    expect(mocks.materializeBase).toHaveBeenCalledWith(
      { store: session, t, tab, handle },
      operation,
      undefined,
      editableOverlays(tab),
    );
  });

  it('refuses when no document is open', async () => {
    tab = undefined as never;
    const read = createCurrentBytes({ session, t });
    await expect(read(operation)).rejects.toMatchObject({ code: 'selection-empty' });
    await expect(read(operation)).rejects.toBeInstanceOf(ToolError);
    expect(mocks.materializeBase).not.toHaveBeenCalled();
  });

  it('refuses when the open document has no engine handle', async () => {
    open();
    const read = createCurrentBytes({ session, t });
    await expect(read(operation)).rejects.toMatchObject({ code: 'selection-empty' });
    expect(mocks.materializeBase).not.toHaveBeenCalled();
  });
});
