// @vitest-environment happy-dom
/**
 * What the export dialog's choice starts, where the context menu opens, and how the working
 * bytes are read: the exact calls made into the shell's opener, the PDF download and the
 * materialiser.
 */

import type { PdfDocumentHandle } from 'pdf-core/engines/pdfjs-handle';
import type { OperationContext } from 'pdf-core/ops/types';
import { SessionStore, type SessionTab } from 'pdf-model';
import { createTranslator, ToolError } from 'pdf-shared';
import { dialogById, type OperationDialogSpec } from 'pdf-ui/ui';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { adoptHandle, dropHandle } from '../core/handles';
import { editableOverlays } from '../marks/overlays';
import { createCurrentBytes, createExportChoice, showContextMenu } from './export-actions';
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

describe('createExportChoice', () => {
  const openDialog = vi.fn();
  const exportActive = vi.fn(() => Promise.resolve());
  const choose = createExportChoice({ openDialog, exportActive });

  it('downloads the PDF itself for the PDF choice and opens no form', () => {
    choose({ kind: 'pdf' });
    expect(exportActive).toHaveBeenCalledTimes(1);
    expect(openDialog).not.toHaveBeenCalled();
  });

  it.each([
    ['high' as const, { mode: 'raster', dpi: 110, quality: 0.5 }],
    ['medium' as const, { mode: 'structure', stripMetadata: true }],
    ['low' as const, { mode: 'structure', stripMetadata: false }],
    [undefined, { mode: 'structure', stripMetadata: false }],
  ])('opens the Optimize form filled for the %s compression level', (compressionLevel, presets) => {
    choose(
      compressionLevel === undefined ? { kind: 'compressed' } : { kind: 'compressed', compressionLevel },
    );
    expect(openDialog).toHaveBeenCalledWith('compress', presets, expect.any(Function));
    expect(exportActive).not.toHaveBeenCalled();
  });

  it('makes the compression a copy to download: it replaces nothing, so it asks for no confirmation', async () => {
    choose({ kind: 'compressed', compressionLevel: 'low' });
    const adapt = openDialog.mock.lastCall?.[2] as (spec: OperationDialogSpec) => OperationDialogSpec;
    const spec = adapt((await dialogById('compress')) as OperationDialogSpec);
    expect(spec).toMatchObject({
      resultKind: 'download',
      destructive: false,
      confirmKey: 'export.downloadCompressed',
    });

    const bytes = new TextEncoder().encode(
      [
        '%PDF-1.4',
        '1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj',
        '2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj',
        '3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj',
        'trailer<</Root 1 0 R/Size 4>>',
      ].join('\n'),
    );
    const result = await spec.run(
      { mode: 'structure', stripMetadata: false },
      {
        bytes,
        pageCount: 1,
        name: 'Report.PDF',
        currentPage: 0,
        selectedPages: [],
        t: createTranslator('en'),
        signal: new AbortController().signal,
        onProgress: () => undefined,
      },
    );
    expect(result.files).toHaveLength(1);
    expect(result.files[0]?.name).toBe('Report-compressed.pdf');
    expect(new TextDecoder().decode(result.files[0]?.bytes.slice(0, 5))).toBe('%PDF-');
    expect(result.noticeKey).toBe('export.compressedDone');
    expect(result.noticeParams).toEqual({
      name: 'Report-compressed.pdf',
      before: bytes.length,
      after: result.files[0]?.bytes.length,
    });
  });

  it('opens the images form starting from the format the dialog chose', () => {
    choose({ kind: 'images', imageFormat: 'jpeg' });
    expect(openDialog).toHaveBeenLastCalledWith('export-images', { format: 'jpeg' });
    choose({ kind: 'images', imageFormat: 'webp' });
    expect(openDialog).toHaveBeenLastCalledWith('export-images', { format: 'webp' });
    choose({ kind: 'images', imageFormat: 'png' });
    expect(openDialog).toHaveBeenLastCalledWith('export-images', { format: 'png' });
    choose({ kind: 'images' });
    expect(openDialog).toHaveBeenLastCalledWith('export-images', { format: 'png' });
  });

  it('opens the text form starting from the format the dialog chose', () => {
    choose({ kind: 'text', textFormat: 'markdown' });
    expect(openDialog).toHaveBeenLastCalledWith('export-text', { format: 'markdown' });
    choose({ kind: 'text' });
    expect(openDialog).toHaveBeenLastCalledWith('export-text', { format: 'text' });
  });

  it('opens the office form with the layout only while Word is the format', () => {
    choose({ kind: 'office', officeFormat: 'docx', officeLayout: 'flow' });
    expect(openDialog).toHaveBeenLastCalledWith('export-office', { format: 'docx', layout: 'flow' });
    choose({ kind: 'office' });
    expect(openDialog).toHaveBeenLastCalledWith('export-office', { format: 'docx', layout: 'layout' });
    choose({ kind: 'office', officeFormat: 'xlsx', officeLayout: 'page-images' });
    expect(openDialog).toHaveBeenLastCalledWith('export-office', { format: 'xlsx' });
    choose({ kind: 'office', officeFormat: 'csv' });
    expect(openDialog).toHaveBeenLastCalledWith('export-office', { format: 'csv' });
  });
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
      hasSelection: true,
      selectedText: 'some words',
    });
  });

  it('opens under the focused element when the menu was asked for with the keyboard and has no pointer', () => {
    vi.spyOn(window, 'getSelection').mockReturnValue(null);
    const focused = document.createElement('button');
    vi.spyOn(focused, 'getBoundingClientRect').mockReturnValue(new DOMRect(120, 300, 80, 24));
    showContextMenu({ preventDefault: vi.fn(), clientX: 0, clientY: 0, target: focused });
    expect(exportStore.get().contextMenu).toEqual({ x: 120, y: 324, hasSelection: false, selectedText: '' });
  });

  it('keeps a position that is only partly zero, and a keyboard event without an element', () => {
    vi.spyOn(window, 'getSelection').mockReturnValue(null);
    const edge = document.createElement('div');
    vi.spyOn(edge, 'getBoundingClientRect').mockReturnValue(new DOMRect(120, 300, 80, 24));
    // A pointer at the left edge of the window is a real position, not a missing one.
    showContextMenu({ preventDefault: vi.fn(), clientX: 0, clientY: 5, target: edge });
    expect(exportStore.get().contextMenu).toEqual({ x: 0, y: 5, hasSelection: false, selectedText: '' });
    showContextMenu({ preventDefault: vi.fn(), clientX: 7, clientY: 0, target: edge });
    expect(exportStore.get().contextMenu).toEqual({ x: 7, y: 0, hasSelection: false, selectedText: '' });
    // Nothing to anchor to: the position stays what the event said.
    showContextMenu({ preventDefault: vi.fn(), clientX: 0, clientY: 0, target: window });
    expect(exportStore.get().contextMenu).toEqual({ x: 0, y: 0, hasSelection: false, selectedText: '' });
  });

  it('records no selection when the browser has none', () => {
    vi.spyOn(window, 'getSelection').mockReturnValue(null);
    showContextMenu({ preventDefault: vi.fn(), clientX: 1, clientY: 2 });
    expect(exportStore.get().contextMenu).toEqual({ x: 1, y: 2, hasSelection: false, selectedText: '' });
  });

  it('records no selection when the selected text is only whitespace', () => {
    vi.spyOn(window, 'getSelection').mockReturnValue({ toString: () => '   ' } as Selection);
    showContextMenu({ preventDefault: vi.fn(), clientX: 5, clientY: 6 });
    expect(exportStore.get().contextMenu).toEqual({ x: 5, y: 6, hasSelection: false, selectedText: '' });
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
