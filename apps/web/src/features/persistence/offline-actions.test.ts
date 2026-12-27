/**
 * The offline commands say what the service worker's cache holds and what a preparation did,
 * and never round an interrupted or incomplete preparation up to success.
 */

import { createTranslator, loadLocale } from 'pdf-shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as offline from '../../offline';
import type { PreparationResult, WorkerReadiness } from '../../offline';
import { coreStore, initialCoreState } from '../core/core-store';
import { toastText } from '../core/toast.fixtures';
import { clearToasts, closeToast, showProblem, toastStore } from '../core/toast-store';
import { checkOffline, prepareOfflinePackages } from './offline-actions';

const worker = vi.hoisted(() => ({ requestOfflineReadiness: vi.fn(), prepareOffline: vi.fn() }));
vi.mock('../../offline', async (importOriginal) => ({
  ...(await importOriginal<typeof offline>()),
  ...worker,
}));

const t = createTranslator('en');

/** A readiness in which the named capabilities are not ready. */
function readiness(...missing: string[]): WorkerReadiness {
  const capabilities = Object.fromEntries(
    ['core', 'app', 'convert', 'pdfjs', 'mupdf', 'fonts', 'tesseract', 'pdfa'].map((name) => [
      name,
      { ready: !missing.includes(name), missing: missing.includes(name) ? ['/x'] : [] },
    ]),
  );
  return { version: 'v1', matchesBuild: true, capabilities };
}

function prepared(over: Partial<PreparationResult> = {}): PreparationResult {
  return { version: 'v1', prepared: 5, failed: [], ...over };
}

function notice(): string | null {
  return toastText();
}

beforeEach(() => {
  coreStore.set(initialCoreState());
  clearToasts();
  worker.requestOfflineReadiness.mockReset();
  worker.prepareOffline.mockReset();
});

describe('checkOffline', () => {
  it('says there is no service worker to ask', async () => {
    worker.requestOfflineReadiness.mockResolvedValue(null);
    await checkOffline(t);
    expect(notice()).toBe(t('offline.unavailable'));
  });

  it('says the editor works offline when the cache is complete', async () => {
    worker.requestOfflineReadiness.mockResolvedValue(readiness());
    await checkOffline(t);
    expect(notice()).toBe(t('offline.ready'));
  });

  it.each([
    ['en', 'editing and saving, document fonts, PDF/A conversion'],
    ['tr', 'düzenleme ve kaydetme, belge yazı tipleri, PDF/A dönüştürme'],
  ] as const)('names what the cache is missing in words, in %s', async (locale, facts) => {
    await loadLocale(locale);
    const words = createTranslator(locale);
    worker.requestOfflineReadiness.mockResolvedValue(readiness('mupdf', 'fonts', 'pdfa'));
    await checkOffline(words);
    expect(notice()).toBe(words('offline.incomplete', { count: 3, facts }));
  });

  it('says the editor is ready and names the tools on request that are not there', async () => {
    worker.requestOfflineReadiness.mockResolvedValue(readiness('convert', 'tesseract', 'pdfa'));
    await checkOffline(t);
    expect(notice()).toBe(
      `${t('offline.ready')} ${t('offline.leftOut', { facts: 'file conversion, text recognition, PDF/A conversion' })}`,
    );
  });

  it('claims nothing when the worker has no list to check the cache against', async () => {
    worker.requestOfflineReadiness.mockResolvedValue({
      version: null,
      matchesBuild: false,
      capabilities: {},
    });
    await checkOffline(t);
    expect(notice()).toBe(t('offline.unknown'));

    // A list that does not mention a tool says nothing about it either.
    const { pdfa: _pdfa, ...capabilities } = readiness().capabilities;
    worker.requestOfflineReadiness.mockResolvedValue({ version: 'v1', matchesBuild: true, capabilities });
    await checkOffline(t);
    expect(notice()).toBe(t('offline.unknown'));
  });
});

describe('prepareOfflinePackages', () => {
  it('asks for what editing and the conversions need, and for an optional tool only when it is named', async () => {
    const editing = ['core', 'app', 'pdfjs', 'mupdf', 'fonts', 'convert'];
    worker.prepareOffline.mockResolvedValue(null);
    await prepareOfflinePackages(t);
    expect(worker.prepareOffline).toHaveBeenLastCalledWith(editing);
    await prepareOfflinePackages(t, 'tesseract');
    expect(worker.prepareOffline).toHaveBeenLastCalledWith([...editing, 'tesseract']);
    await prepareOfflinePackages(t, 'pdfa');
    expect(worker.prepareOffline).toHaveBeenLastCalledWith([...editing, 'pdfa']);
  });

  it('takes the status off the screen when it starts and shows its own result there', async () => {
    worker.requestOfflineReadiness.mockResolvedValue(readiness('app', 'mupdf'));
    await checkOffline(t);
    expect(toastStore.get().toast).toMatchObject({
      kind: 'result',
      text: t('offline.incomplete', { count: 2, facts: 'editor tools, editing and saving' }),
    });

    const fetched = Promise.withResolvers<PreparationResult>();
    worker.prepareOffline.mockReturnValue(fetched.promise);
    worker.requestOfflineReadiness.mockResolvedValue(readiness());
    const running = prepareOfflinePackages(t);
    expect(notice()).toBeNull();
    fetched.resolve(prepared());
    await running;
    expect(notice()).toBe(t('offline.prepared', { count: 5 }));
  });

  it('replaces its own failure when it is tried again, and leaves the problem of another action', async () => {
    worker.prepareOffline.mockResolvedValue(prepared({ prepared: 3, failed: ['/a'] }));
    await prepareOfflinePackages(t);
    expect(notice()).toBe(t('offline.prepareFailed', { count: 3, failed: 1 }));
    showProblem('The file could not be saved.');
    worker.prepareOffline.mockResolvedValue(prepared());
    worker.requestOfflineReadiness.mockResolvedValue(readiness());
    await prepareOfflinePackages(t);
    expect(notice()).toBe(t('offline.prepared', { count: 5 }));
    closeToast();
    expect(notice()).toBe('The file could not be saved.');
    // The failure that was covered no longer holds, so it does not come back.
    closeToast();
    expect(notice()).toBeNull();
  });

  it('says nothing when the files were deleted meanwhile: the deletion has said it', async () => {
    worker.prepareOffline.mockResolvedValue('stopped');
    await prepareOfflinePackages(t);
    expect(notice()).toBeNull();
    expect(worker.requestOfflineReadiness).not.toHaveBeenCalled();
  });

  it('names the optional tools it left out', async () => {
    worker.prepareOffline.mockResolvedValue(prepared());
    worker.requestOfflineReadiness.mockResolvedValue(readiness('tesseract', 'pdfa'));
    await prepareOfflinePackages(t);
    expect(notice()).toBe(
      `${t('offline.prepared', { count: 5 })} ${t('offline.leftOut', { facts: 'text recognition, PDF/A conversion' })}`,
    );
  });

  it('says there is no service worker to prepare the cache', async () => {
    worker.prepareOffline.mockResolvedValue(null);
    await prepareOfflinePackages(t);
    expect(notice()).toBe(t('offline.unavailable'));
    expect(worker.requestOfflineReadiness).not.toHaveBeenCalled();
  });

  it('reports an interrupted preparation with the count that did arrive', async () => {
    worker.prepareOffline.mockResolvedValue(prepared({ prepared: 3, failed: ['/a', '/b'] }));
    await prepareOfflinePackages(t);
    expect(notice()).toBe(t('offline.prepareFailed', { count: 3, failed: 2 }));
    expect(worker.requestOfflineReadiness).not.toHaveBeenCalled();
  });

  it('says the cache is prepared when the re-read agrees', async () => {
    worker.prepareOffline.mockResolvedValue(prepared());
    worker.requestOfflineReadiness.mockResolvedValue(readiness());
    await prepareOfflinePackages(t);
    expect(notice()).toBe(t('offline.prepared', { count: 5 }));
  });

  it('says what it fetched and that the result could not be checked when the worker cannot be asked again', async () => {
    worker.prepareOffline.mockResolvedValue(prepared());
    for (const answer of [null, { version: null, matchesBuild: false, capabilities: {} }]) {
      worker.requestOfflineReadiness.mockResolvedValue(answer);
      await prepareOfflinePackages(t);
      expect(notice()).toBe(`${t('offline.prepared', { count: 5 })} ${t('offline.unknown')}`);
    }
  });

  it('adds what the cache still lacks after the work, as it now is', async () => {
    worker.prepareOffline.mockResolvedValue(prepared());
    worker.requestOfflineReadiness.mockResolvedValue(readiness('pdfjs'));
    await prepareOfflinePackages(t);
    const lines = [
      t('offline.prepared', { count: 5 }),
      t('offline.incomplete', { count: 1, facts: 'page display' }),
    ];
    expect(lines.every((line) => notice()?.includes(line))).toBe(true);
  });

  it('counts the conversions it fetches as unfinished when they are not there', async () => {
    worker.prepareOffline.mockResolvedValue(prepared());
    worker.requestOfflineReadiness.mockResolvedValue(readiness('convert'));
    await prepareOfflinePackages(t);
    expect(notice()).toBe(
      `${t('offline.prepared', { count: 5 })} ${t('offline.incomplete', { count: 1, facts: 'file conversion' })}`,
    );
  });
});
