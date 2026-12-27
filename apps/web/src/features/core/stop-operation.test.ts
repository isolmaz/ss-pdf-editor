/** "Stop": what it says and when, for work that ends in time and for work that does not. */

import { SessionStore } from 'pdf-model';
import { createTranslator } from 'pdf-shared';
import { beforeEach, describe, expect, it } from 'vitest';
import { coreStore, endOperation, initialCoreState, selectTool } from './core-store';
import { stopOperation } from './stop-operation';
import { toastText } from './toast.fixtures';
import { clearToasts } from './toast-store';
import { holdDocument } from './write.fixtures';

const t = createTranslator('en');
let session: SessionStore;

beforeEach(() => {
  coreStore.set(initialCoreState());
  clearToasts();
  session = new SessionStore();
  session.openDocument({ name: 'a.pdf', bytes: new Uint8Array([1]), sha256: 'a', pageCount: 1 });
});

describe('stopOperation', () => {
  it('aborts at once, and says the document is unchanged only when the work has let go', () => {
    const controller = holdDocument();
    stopOperation(session, t);
    expect(controller.signal.aborted).toBe(true);
    expect(coreStore.get().stopping).toBe(true);
    expect(toastText()).toBeNull();

    endOperation(controller);
    expect(coreStore.get().stopping).toBe(false);
    expect(toastText()).toBe(t('progress.stopped'));
  });

  it('claims nothing when the work had changed the document by then', () => {
    const controller = holdDocument();
    stopOperation(session, t);
    session.setOverlays(session.active?.id ?? '', { annotations: [] }, 'ann.engineEdit');
    endOperation(controller);
    expect(toastText()).toBeNull();
  });

  it('claims nothing about a document that was closed by then', () => {
    const controller = holdDocument();
    stopOperation(session, t);
    session.closeTab(session.active?.id ?? '');
    endOperation(controller);
    expect(toastText()).toBeNull();
  });

  it('waits for the work itself, whatever else changes meanwhile', () => {
    const controller = holdDocument();
    stopOperation(session, t);
    selectTool('ink');
    expect(toastText()).toBeNull();
    endOperation(controller);
    expect(toastText()).toBe(t('progress.stopped'));
  });

  it('does nothing with no work running', () => {
    stopOperation(session, t);
    expect(coreStore.get().stopping).toBe(false);
  });
});
