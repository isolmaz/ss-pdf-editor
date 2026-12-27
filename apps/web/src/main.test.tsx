// @vitest-environment happy-dom
/**
 * The entry point: the app mounts into `#root` once the interface language's catalogue is in
 * (or has failed, which must not leave a blank page), a page without `#root` says so, and the
 * idle warm-up of the lazy chunks carries on when one of them cannot be fetched.
 */

import type * as PdfShared from 'pdf-shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const outside = vi.hoisted(() => ({
  loadLocale: vi.fn(),
  warmPdfjs: vi.fn(),
  loadEditor: vi.fn(),
  initServiceWorkerUpdates: vi.fn(),
  fillOfflineCopy: vi.fn(),
  flushDrafts: vi.fn(),
  unsavedDocuments: vi.fn(),
}));
/** Whether the mocked shell throws while rendering. */
const shell = vi.hoisted(() => ({ throws: false }));
vi.mock('pdf-core/engines/pdfjs-handle', () => ({ warmPdfjs: outside.warmPdfjs }));
vi.mock('pdf-shared', async (importOriginal) => ({
  ...(await importOriginal<typeof PdfShared>()),
  loadLocale: outside.loadLocale,
}));
vi.mock('pdf-ui/ui', () => ({ getStoredLocale: () => 'en' }));
vi.mock('./App', async () => {
  const { createElement } = await import('react');
  return {
    App: () => {
      // A lazy chunk that cannot be fetched rejects inside the shell's render like this.
      if (shell.throws) throw new TypeError('Failed to fetch dynamically imported module: /x-1.js');
      return createElement('main', null, 'the editor shell');
    },
  };
});
vi.mock('./features/persistence/flush-drafts', () => ({ flushDrafts: outside.flushDrafts }));
vi.mock('./features/save/crash-save', () => ({ unsavedDocuments: outside.unsavedDocuments }));
vi.mock('./features/shell/editor-store', () => ({ loadEditor: outside.loadEditor }));
vi.mock('./serviceWorkerUpdate', () => ({ initServiceWorkerUpdates: outside.initServiceWorkerUpdates }));
vi.mock('./features/persistence/offline-actions', () => ({ fillOfflineCopy: outside.fillOfflineCopy }));
// Chunks the cache does not hold: their dynamic import rejects.
vi.mock('pdf-ui/printing', () => {
  throw new Error('the printing chunk is not available');
});
vi.mock('pdf-ui/library', () => {
  throw new Error('the library chunk is not available');
});

/**
 * Runs the entry point. It has no exports: its effect is its module body, so each case loads it
 * afresh (`vi.resetModules` in `beforeEach`) through a dynamic import, which is the boundary under test.
 * The warm-up it starts ends with the offline copy, and is waited for so that it stays in its own case.
 */
async function runMain(): Promise<void> {
  await import('./main');
  await vi.waitFor(() => expect(outside.fillOfflineCopy).toHaveBeenCalled());
}

/** The page's `#root`, present or not. */
function mountPoint(present: boolean): void {
  document.body.innerHTML = present ? '<div id="root"></div>' : '';
}

beforeEach(() => {
  vi.resetModules();
  for (const mock of Object.values(outside)) mock.mockReset();
  outside.loadLocale.mockResolvedValue(undefined);
  outside.loadEditor.mockResolvedValue(undefined);
  outside.unsavedDocuments.mockReturnValue([]);
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
  // The idle callback runs the warm-up at once, so the entry point's whole effect is in the import.
  vi.stubGlobal('requestIdleCallback', (callback: () => void) => {
    callback();
    return 1;
  });
  mountPoint(true);
});
afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, 'onLine');
  document.body.innerHTML = '';
});

describe('the entry point', () => {
  it('mounts the app into #root only after the interface language is loaded', async () => {
    const catalogue = Promise.withResolvers<void>();
    outside.loadLocale.mockReturnValue(catalogue.promise);
    await runMain();

    expect(outside.loadLocale).toHaveBeenCalledWith('en');
    expect(document.getElementById('root')?.textContent).toBe('');
    catalogue.resolve();
    await vi.waitFor(() => expect(document.getElementById('root')?.textContent).toBe('the editor shell'));
  });

  it('mounts the app anyway when the language catalogue cannot be loaded', async () => {
    outside.loadLocale.mockRejectedValue(new Error('offline'));
    await runMain();

    await vi.waitFor(() => expect(document.getElementById('root')?.textContent).toBe('the editor shell'));
  });

  it('shows the recovery screen instead of a white page when the shell cannot render, and writes the drafts', async () => {
    shell.throws = true;
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await runMain();
      // The screen's words are `recovery.test.tsx`'s; here it must be the page, with its button.
      await vi.waitFor(() => expect(document.querySelector('[role="alert"]')).not.toBeNull());
      expect(document.getElementById('root')?.textContent).not.toContain('the editor shell');
      expect(document.querySelectorAll('#root button')).toHaveLength(1);
      expect(outside.flushDrafts).toHaveBeenCalledTimes(1);
      // The entry point is loaded afresh (`vi.resetModules`), so its store is not this file's class.
      expect(outside.flushDrafts.mock.calls[0]?.[0]).toHaveProperty('getSnapshot');
    } finally {
      shell.throws = false;
      vi.restoreAllMocks();
    }
  });

  it('refuses to start on a page that has no #root', async () => {
    mountPoint(false);

    await expect(runMain()).rejects.toThrow('#root is missing from index.html');
    expect(outside.loadLocale).not.toHaveBeenCalled();
  });

  it('keeps warming and checking for updates when a lazy chunk cannot be fetched', async () => {
    outside.loadEditor.mockRejectedValue(new Error('the editor chunk is not cached'));
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      await runMain();
      await expect(import('pdf-ui/printing')).rejects.toThrow();
      await expect(import('./features/shell/LibrarySurface')).rejects.toThrow();
      // Only a later task shows whether a failed load was left unhandled.
      await new Promise<void>((resolve) => setTimeout(resolve, 50));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }

    expect(outside.warmPdfjs).toHaveBeenCalledTimes(1);
    expect(outside.loadEditor).toHaveBeenCalledTimes(1);
    expect(outside.initServiceWorkerUpdates).toHaveBeenCalledTimes(1);
    expect(outside.fillOfflineCopy).toHaveBeenCalledTimes(1);
  });

  it('starts without an error when the offline copy cannot be asked for', async () => {
    outside.fillOfflineCopy.mockRejectedValue(new Error('no service worker'));
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      await runMain();
      await new Promise<void>((resolve) => setTimeout(resolve, 50));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
    expect(document.getElementById('root')?.textContent).toBe('the editor shell');
  });

  it('leaves the offline copy alone while offline and completes it when the network is back', async () => {
    const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    try {
      await import('./main');
      expect(outside.initServiceWorkerUpdates).toHaveBeenCalledTimes(1);
      expect(outside.fillOfflineCopy).not.toHaveBeenCalled();
      window.dispatchEvent(new Event('online'));
      await vi.waitFor(() => expect(outside.fillOfflineCopy).toHaveBeenCalledTimes(1));
    } finally {
      onLine.mockRestore();
    }
  });
});
