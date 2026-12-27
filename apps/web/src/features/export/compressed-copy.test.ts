/** "Smaller PDF…": what each level runs, that it only downloads, and that no setting is out of reach. */

import { createTranslator } from 'pdf-shared';
import { dialogById, type OperationDialogSpec } from 'pdf-ui/ui';
import { describe, expect, it, vi } from 'vitest';
import { COMPRESSED_COPY } from './compressed-copy';

const own = (await dialogById('compress')) as OperationDialogSpec;

function context(bytes: Uint8Array) {
  return {
    bytes,
    pageCount: 1,
    name: 'Report.PDF',
    currentPage: 0,
    selectedPages: [],
    t: createTranslator('en'),
    signal: new AbortController().signal,
    onProgress: () => undefined,
  };
}

describe('the smaller copy', () => {
  it('is a download that replaces nothing, so it asks for no confirmation', () => {
    expect(COMPRESSED_COPY.of(own)).toMatchObject({
      id: COMPRESSED_COPY.id,
      titleKey: 'export.compressed',
      confirmKey: 'op.result.download',
      resultKind: 'download',
      destructive: false,
    });
  });

  it.each([
    ['high', { mode: 'raster', dpi: 110, quality: 0.5, greyscale: false, scope: 'all' }],
    ['medium', { mode: 'structure', stripMetadata: true }],
    ['low', { mode: 'structure', stripMetadata: false }],
    ['custom', {}],
  ])('runs level %s with its own settings over what the hidden fields hold', async (level, settings) => {
    const run = vi.fn(async () => ({ files: [], report: { inputBytes: 2, outputBytes: 1 } as never }));
    const typed = {
      level,
      mode: 'raster',
      dpi: 300,
      quality: 0.9,
      greyscale: true,
      stripMetadata: true,
      scope: 'current',
    };
    await COMPRESSED_COPY.of({ ...own, run }).run(typed, context(new Uint8Array(2)));
    expect(run).toHaveBeenCalledExactlyOnceWith({ ...typed, ...settings }, expect.anything());
  });

  it('shows every field of the Optimize form under the custom level', () => {
    const { fields } = COMPRESSED_COPY.of(own);
    expect(fields.map((field) => field.id)).toEqual(['level', ...own.fields.map((field) => field.id)]);
    expect(fields.find((field) => field.id === 'mode')?.visibleWhen).toEqual({
      field: 'level',
      equals: ['custom'],
    });
    for (const field of fields.slice(2)) expect(field.visibleWhen?.field).toBe('mode');
  });

  it('writes a named copy and says what it saved', async () => {
    const bytes = new TextEncoder().encode(
      [
        '%PDF-1.4',
        '1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj',
        '2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj',
        '3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj',
        'trailer<</Root 1 0 R/Size 4>>',
      ].join('\n'),
    );
    const result = await COMPRESSED_COPY.of(own).run({ level: 'low' }, context(bytes));
    expect(result.files.map((file) => file.name)).toEqual(['Report-compressed.pdf']);
    expect(new TextDecoder().decode(result.files[0]?.bytes.slice(0, 5))).toBe('%PDF-');
    expect(result.noticeKey).toBe('export.compressedDone');
    expect(result.noticeParams).toEqual({
      name: 'Report-compressed.pdf',
      before: bytes.length,
      after: result.files[0]?.bytes.length,
    });
  });
});
