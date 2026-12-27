/**
 * What the crash screen saves: the version of each open document no file holds, with the marks and
 * form values the shell never got to write. The engine handles are real; only the download is caught.
 */

import { openWithPdfjs, type PdfDocumentHandle } from 'pdf-core/engines/pdfjs-handle';
import { readAnnotations } from 'pdf-core/ops/annotations';
import { readFormFields } from 'pdf-core/ops/forms';
import { formPdf, widgetBody } from 'pdf-core/ops/forms.fixtures';
import { encodeEngineValues, type JsonValue, SessionStore, type SessionTab } from 'pdf-model';
import { createTranslator } from 'pdf-shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Operations from '../../operations';
import {
  annotationsStore,
  holdEngineValues,
  initialAnnotationsState,
} from '../annotations/annotations-store';
import { adoptHandle, dropHandle } from '../core/handles';
import { unsavedDocuments } from './crash-save';

const download = vi.hoisted(() => vi.fn());
vi.mock('../../operations', async (importOriginal) => ({
  ...(await importOriginal<typeof Operations>()),
  downloadFiles: download,
}));

const t = createTranslator('en');
const OPERATION = { signal: new AbortController().signal };
const FORM = formPdf({
  fields: '[6 0 R]',
  annots: '[6 0 R]',
  extra: { 6: widgetBody('20 20 180 40', '/FT/Tx/T(city)/V(Izmir)/DA(/Helv 12 Tf 0 g)') },
});
const HIGHLIGHT = {
  id: 'mark',
  kind: 'highlight',
  pageIndex: 0,
  quads: [[40, 65, 180, 85]],
  color: '#ffff00',
  opacity: 1,
  author: '',
  contents: '',
  createdAt: '2026-09-22T00:00:00.000Z',
};
const overlays = (more: Record<string, unknown>) =>
  ({ annotations: [], measures: [], redactions: [], ...more }) as unknown as JsonValue;

let session: SessionStore;
const open: string[] = [];

async function openDocument(name: string): Promise<{ tab: SessionTab; handle: PdfDocumentHandle }> {
  const tab = session.openDocument({ name, bytes: FORM, sha256: name, pageCount: 2 });
  const handle = await openWithPdfjs(FORM);
  adoptHandle(tab.id, handle);
  open.push(tab.id);
  return { tab, handle };
}

const downloaded = (): { name: string; bytes: Uint8Array } => download.mock.calls.at(-1)?.[0][0];

beforeEach(() => {
  session = new SessionStore();
  annotationsStore.set(initialAnnotationsState());
  download.mockReset();
});
afterEach(async () => {
  for (const id of open.splice(0)) await dropHandle(id)?.destroy();
});

describe('unsavedDocuments', () => {
  it('lists only the documents with changes no file holds', async () => {
    await openDocument('untouched.pdf');
    const { tab } = await openDocument('marked.pdf');
    const { handle } = await openDocument('typed.pdf');
    session.setOverlays(tab.id, overlays({ annotations: [HIGHLIGHT] }), 'ann.engineEdit');
    handle.raw.annotationStorage.setValue('6R', { value: 'Ankara' });
    // A tab whose document never finished opening has nothing to save.
    session.openDocument({ name: 'opening.pdf', bytes: FORM, sha256: 'o', pageCount: 2 });

    expect(unsavedDocuments(session).map((item) => item.name)).toEqual(['marked.pdf', 'typed.pdf']);
  });

  it('downloads the document with its marks and typed values, in a sensitive session too', async () => {
    const { tab, handle } = await openDocument('Report');
    session.setSensitive(tab.id, true);
    session.setOverlays(tab.id, overlays({ annotations: [HIGHLIGHT] }), 'ann.engineEdit');
    handle.raw.annotationStorage.setValue('6R', { value: 'Ankara' });

    const [unsaved] = unsavedDocuments(session);
    expect(unsaved?.unappliedRedactions).toBe(false);
    await unsaved?.download(t);

    expect(downloaded().name).toBe('Report.pdf');
    expect((await readFormFields(downloaded().bytes)).map((field) => field.value)).toEqual(['Ankara']);
    const written = await openWithPdfjs(downloaded().bytes);
    try {
      expect((await readAnnotations(written, OPERATION)).map((mark) => mark.kind)).toContain('highlight');
    } finally {
      await written.destroy();
    }
  });

  it('writes the form values a restored draft still holds for a page nobody looked at', async () => {
    const { tab } = await openDocument('draft.pdf');
    session.setDirty(tab.id, true);
    holdEngineValues(tab.id, await encodeEngineValues([['6R', { value: 'Bursa' }]]));

    await unsavedDocuments(session)[0]?.download(t);
    expect((await readFormFields(downloaded().bytes)).map((field) => field.value)).toEqual(['Bursa']);
  });

  it('says when redaction marks are still unapplied', async () => {
    const { tab } = await openDocument('secret.pdf');
    session.setOverlays(tab.id, overlays({ redactions: [{ id: 'r', mark: {} }] }), 'ann.engineEdit');
    expect(unsavedDocuments(session)[0]?.unappliedRedactions).toBe(true);
  });
});
