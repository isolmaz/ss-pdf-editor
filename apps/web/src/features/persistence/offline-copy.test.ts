/**
 * Which service worker is asked to complete the offline copy, and when none is: the worker's side
 * of the exchange is run by `tools/audit/regressions.cjs`.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { fillOfflineCopy } from './offline-actions';

const REQUEST = { type: 'FILL_CACHE', capabilities: ['core', 'app', 'pdfjs', 'mupdf', 'fonts'] };

/** A worker that records what it is told and changes state on command. */
class FakeWorker extends EventTarget {
  readonly received: unknown[] = [];
  state = 'installing';
  postMessage(message: unknown): void {
    this.received.push(message);
  }
  become(state: string): void {
    this.state = state;
    this.dispatchEvent(new Event('statechange'));
  }
}

class FakeRegistration extends EventTarget {
  active: FakeWorker | null = new FakeWorker();
  waiting: FakeWorker | null = null;
  installing: FakeWorker | null = null;
}

function stub(registration: FakeRegistration, connection?: { saveData: boolean }): void {
  vi.stubGlobal('navigator', { serviceWorker: { ready: Promise.resolve(registration) }, connection });
}

afterEach(() => vi.unstubAllGlobals());

describe('fillOfflineCopy', () => {
  it('asks the running worker for everything editing needs, and for none of the large packages', async () => {
    const registration = new FakeRegistration();
    stub(registration, { saveData: false });
    await fillOfflineCopy();
    expect(registration.active?.received).toEqual([REQUEST]);
  });

  it('asks nothing where the user wants to save data', async () => {
    const registration = new FakeRegistration();
    stub(registration, { saveData: true });
    await fillOfflineCopy();
    expect(registration.active?.received).toEqual([]);
  });

  it('asks the release that waits instead of the one it replaces', async () => {
    const registration = new FakeRegistration();
    registration.waiting = new FakeWorker();
    stub(registration);
    await fillOfflineCopy();
    expect(registration.waiting.received).toEqual([REQUEST]);
    expect(registration.active?.received).toEqual([]);
  });

  it.each(['is installing already', 'is found later'])(
    'asks an update that %s once it is installed',
    async (when) => {
      const registration = new FakeRegistration();
      const update = new FakeWorker();
      if (when === 'is installing already') registration.installing = update;
      stub(registration);
      await fillOfflineCopy();
      if (when === 'is found later') {
        registration.installing = update;
        registration.dispatchEvent(new Event('updatefound'));
      }
      expect(update.received).toEqual([]);
      update.become('installed');
      update.become('activating');
      expect(update.received).toEqual([REQUEST]);
    },
  );

  it('does nothing in a browser without service workers', async () => {
    vi.stubGlobal('navigator', {});
    await expect(fillOfflineCopy()).resolves.toBeUndefined();
  });
});
