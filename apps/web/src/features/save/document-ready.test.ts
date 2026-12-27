/** Waiting for a changed document: until the viewer shows it and what a write needs of it is read. */

import type { PdfDocumentHandle } from 'pdf-core/engines/pdfjs-handle';
import { SessionStore, type SessionTab, workingBytesKey } from 'pdf-model';
import { ToolError } from 'pdf-shared';
import type { ViewerApi } from 'pdf-ui/viewer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { adoptHandle, dropHandle } from '../core/handles';
import { factsFailed, factsRead, factsReading } from '../facts/facts-store';
import { formInventoryKey, formInventoryRead, formInventoryReading } from '../forms/forms-store';
import { documentReady } from './document-ready';
import { initialSaveState, saveStore, viewerChanged } from './save-store';

const handle = {} as unknown as PdfDocumentHandle;
let session: SessionStore;
let tab: SessionTab;

/** Whether `documentReady` has let go, after every microtask it queued has run. */
function waiting() {
  const done = vi.fn();
  void documentReady(session).then(done);
  return async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    return done.mock.calls.length === 1;
  };
}
const shown = () => viewerChanged({ document: handle } as unknown as ViewerApi);
const readFacts = () =>
  factsRead({
    tabId: tab.id,
    bytesKey: workingBytesKey(tab),
    fonts: [],
    attachments: [],
    signatures: [],
    security: { encrypted: false, permissions: [] },
  });
const readForms = () => formInventoryRead({ tabId: tab.id, key: formInventoryKey(tab), fields: [] });

beforeEach(() => {
  saveStore.set(initialSaveState());
  factsReading();
  formInventoryReading(null);
  session = new SessionStore();
  tab = session.openDocument({ name: 'a.pdf', bytes: new Uint8Array([1]), sha256: 'a', pageCount: 1 });
  adoptHandle(tab.id, handle);
});
afterEach(() => dropHandle(tab.id));

describe('documentReady', () => {
  it('waits for the viewer, the facts and the form fields, whichever comes last', async () => {
    const steps = [shown, readFacts, readForms];
    for (const last of steps) {
      saveStore.set(initialSaveState());
      factsReading();
      formInventoryReading(tab);
      const done = waiting();
      for (const step of steps) if (step !== last) step();
      expect(await done()).toBe(false);
      last();
      expect(await done()).toBe(true);
    }
  });

  it('does not wait for what cannot be read, nor for a document that is closed', async () => {
    shown();
    const error = new ToolError('corrupt-document', { engine: 'mupdf' });
    const done = waiting();
    factsFailed({ tabId: tab.id, bytesKey: workingBytesKey(tab), error });
    formInventoryRead({ tabId: tab.id, key: formInventoryKey(tab), error });
    expect(await done()).toBe(true);

    factsReading();
    const closed = waiting();
    expect(await closed()).toBe(false);
    session.closeTab(tab.id);
    expect(await closed()).toBe(true);
  });
});
