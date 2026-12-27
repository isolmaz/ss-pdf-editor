/** A write is about the document it was asked for, and stops when another one is in front by its next try. */

import type { PdfDocumentHandle } from 'pdf-core/engines/pdfjs-handle';
import { SessionStore } from 'pdf-model';
import { createTranslator, ToolError } from 'pdf-shared';
import { expect, it, vi } from 'vitest';
import { coreStore, initialCoreState, isBusy } from './core-store';
import { adoptHandle, dropHandle } from './handles';
import { initialToastState, toastStore } from './toast-store';
import { writeDocument } from './write-document';

const t = createTranslator('en');

it('is not made again in a document that came to the front meanwhile, and says so', async () => {
  coreStore.set(initialCoreState());
  toastStore.set(initialToastState());
  const session = new SessionStore();
  const open = (name: string) => {
    const tab = session.openDocument({ name, bytes: new Uint8Array([1]), sha256: name, pageCount: 1 });
    adoptHandle(tab.id, { destroy: async () => {} } as unknown as PdfDocumentHandle);
    return tab;
  };
  const other = open('b.pdf');
  const asked = open('a.pdf');
  const work = vi.fn(async () => {
    // A form value came in, so the write is made again; the reader has gone on by then.
    session.setOverlays(asked.id, { engineValues: 'Ada' } as never, 'ann.engineEdit');
    session.setActive(other.id);
    throw new ToolError('document-changed', { engine: 'model' });
  });
  expect(await writeDocument({ session, t }, work)).toBe(false);
  expect(work).toHaveBeenCalledOnce();
  expect(toastStore.get().toast?.text).toBe(t('op.runDropped'));
  expect(isBusy()).toBe(false);
  for (const { id } of [asked, other]) dropHandle(id);
});
