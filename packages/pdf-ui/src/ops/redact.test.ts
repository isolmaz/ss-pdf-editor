import { createTranslator, ToolError } from 'pdf-shared';
import { describe, expect, it } from 'vitest';
import type { FieldValue } from '../dialogs/types';
import { mupdfForTests, pageTextsOf, runContext, runDialog, textPdf } from '../pdf-fixtures';
import { redactDialog } from './redact';

/** Covers the first line of `textPdf` (baseline 72 pt below the top) and nothing else. */
const FIRST_LINE = { pageIndex: 0, space: 'app-v1', rect: [60, 60, 300, 77] } as const;

const bytesOf = (result: { files: readonly { bytes: Uint8Array }[] }) =>
  result.files[0]?.bytes ?? new Uint8Array();

async function withAttachments(bytes: Uint8Array): Promise<Uint8Array> {
  const mupdf = await mupdfForTests();
  const doc = mupdf.PDFDocument.openDocument(bytes.slice(), 'application/pdf').asPDF();
  if (doc === null) throw new Error('not a PDF');
  doc.setMetaData('info:Title', 'Secret title');
  const data = new TextEncoder().encode('ATTACHED');
  for (const name of ['secret.txt', 'keep.txt']) {
    doc.insertEmbeddedFile(name, doc.addEmbeddedFile(name, 'text/plain', data, new Date(0), new Date(0)));
  }
  const out = new Uint8Array(doc.saveToBuffer('').asUint8Array());
  doc.destroy();
  return out;
}

async function attachmentNames(bytes: Uint8Array): Promise<string[]> {
  const mupdf = await mupdfForTests();
  const doc = mupdf.PDFDocument.openDocument(bytes.slice(), 'application/pdf').asPDF();
  const names = Object.keys(doc?.getEmbeddedFiles() ?? {});
  doc?.destroy();
  return names.sort();
}

/** Inside the picture of `picturePdf`. */
const ON_PICTURE = { pageIndex: 0, space: 'app-v1', rect: [110, 410, 140, 440] } as const;

/** A scanned page in small: one grey picture, 100 pt wide, its samples 0 … 99. */
async function picturePdf(): Promise<Uint8Array> {
  const mupdf = await mupdfForTests();
  const doc = new mupdf.PDFDocument();
  const picture = doc.addStream(
    Uint8Array.from({ length: 100 }, (_, index) => index),
    {
      Type: 'XObject',
      Subtype: 'Image',
      Width: 10,
      Height: 10,
      ColorSpace: 'DeviceGray',
      BitsPerComponent: 8,
    },
  );
  const content = 'q 100 0 0 100 100 0 cm /Im Do Q';
  doc.insertPage(0, doc.addPage([0, 0, 400, 500], 0, { XObject: { Im: picture } }, content));
  const out = new Uint8Array(doc.saveToBuffer('').asUint8Array());
  doc.destroy();
  return out;
}

/** The samples of the first image page 1 names. */
async function greysOf(bytes: Uint8Array): Promise<number[]> {
  const mupdf = await mupdfForTests();
  const doc = mupdf.PDFDocument.openDocument(bytes.slice(), 'application/pdf').asPDF();
  const samples: number[] = [];
  doc
    ?.findPage(0)
    .get('Resources')
    .get('XObject')
    .forEach((image) => {
      samples.push(...image.readStream().asUint8Array());
    });
  doc?.destroy();
  return samples;
}

describe('redactDialog', () => {
  it('erases the marked text for real and keeps the rest, saying the check passed', async () => {
    const bytes = await textPdf([['Secret line', '', '', '', 'Public line']]);
    const result = await runDialog(redactDialog, {}, bytes, { redactions: [FIRST_LINE] });
    expect((await pageTextsOf(bytesOf(result))).map((text) => text.trim())).toEqual(['Public line']);
    expect(result.files[0]?.name).toBe('doc.pdf');
    expect([result.noticeKey, result.noticeParams]).toEqual(['redact.done', { count: 1 }]);
    const keys = result.report.notes.map((entry) => entry.key);
    expect(keys).toContain('redact.markCount');
    expect(keys.slice(-3)).toEqual(['redact.markCount', 'redact.verify.done', 'redact.warning.localTrace']);
    expect(result.report.notes.find((entry) => entry.key === 'redact.markCount')?.params).toEqual({
      count: 1,
    });
  });

  it('refuses to write anything without marks', async () => {
    const run = runDialog(redactDialog, {}, await textPdf([['Secret line']]));
    await expect(run).rejects.toBeInstanceOf(ToolError);
    await expect(run).rejects.toMatchObject({
      code: 'redaction-no-marks',
      details: { engineMessage: 'redact: no marks were drawn' },
    });
    const error = await run.catch((reason: ToolError) => reason);
    expect(createTranslator('en')((error as ToolError).messageKey)).toBe('Draw a mark on the page first.');
  });

  it('removes the attachments of the document and clears the info dictionary when asked', async () => {
    const bytes = await withAttachments(await textPdf([['Secret line', '', '', '', 'Public line']]));
    expect(await attachmentNames(bytes)).toEqual(['keep.txt', 'secret.txt']);
    const result = await runDialog(
      redactDialog,
      { clean: ['info', 'attachments'], imageMethod: 'pixels' },
      bytes,
      { redactions: [FIRST_LINE] },
    );
    expect(await attachmentNames(bytesOf(result))).toEqual([]);
    expect(result.report.steps).toContain('clean(attachments)');
    expect(result.report.steps).toContain('clean(Info+XMP)');
  });

  it('keeps the attachments unless asked', async () => {
    const bytes = await withAttachments(await textPdf([['Secret line', '', '', '', 'Public line']]));
    const result = await runDialog(redactDialog, {}, bytes, { redactions: [FIRST_LINE] });
    expect(await attachmentNames(bytesOf(result))).toEqual(['keep.txt', 'secret.txt']);
  });

  it('erases the pixels under a mark unless told to leave images alone, and then says they are still there', async () => {
    const bytes = await picturePdf();
    const choices: readonly Readonly<Record<string, FieldValue>>[] = [{}, { imageMethod: 'bogus' }];
    for (const params of choices) {
      const erased = await redactDialog.run(params, await runContext(bytes, { redactions: [ON_PICTURE] }));
      expect(await greysOf(bytesOf(erased))).toContain(255);
      expect(erased.noticeKey).toBe('redact.done');
    }

    const left = await runDialog(redactDialog, { imageMethod: 'none' }, bytes, { redactions: [ON_PICTURE] });
    expect(await greysOf(bytesOf(left))).toEqual(await greysOf(bytes));
    expect(left.noticeKey).toBe('redact.verify.imagesLeft');
    const notes = left.report.notes.map((entry) => entry.key);
    expect(notes).toContain('redact.verify.imagesLeft');
    expect(notes).not.toContain('redact.verify.done');
    expect(notes).not.toContain('op.note.redact.verified');
  });

  it('opens with the method that erases image pixels', () => {
    const field = redactDialog.fields.find((entry) => entry.id === 'imageMethod');
    expect(field).toMatchObject({ kind: 'radio', defaultValue: 'pixels' });
  });

  it('refuses marks in a geometry it cannot place, writing nothing', async () => {
    const run = runDialog(redactDialog, {}, await textPdf([['Secret line']]), {
      redactions: [{ pageIndex: 0, space: 'legacy', rect: [0, 0, 10, 10] } as never],
    });
    await expect(run).rejects.toMatchObject({ code: 'redaction-geometry-unknown' });
  });
});
