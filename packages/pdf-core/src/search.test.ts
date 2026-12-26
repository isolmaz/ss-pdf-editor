/**
 * Full-document search over the text the reader extracts. The wrong answers that matter:
 * an offset that points into the wrong place after a case fold changed a string's length
 * (`İ`), a repeated term that matches its own tail, a snippet that loses its ellipsis or
 * its offset, a second query that asks the engine again, a long scan that never lets the
 * event loop run, and a cancellation that is not the contract's `aborted` code.
 *
 * Pages are real (a PDF built here, read by pdf.js); where a test needs text that no
 * standard-14 page can spell, or a failing reader, the real handle answers `textContent`
 * with one run per line of the chosen text and everything else is the engine's own.
 */

import { ToolError } from 'pdf-shared';
import { describe, expect, it } from 'vitest';
import { loadMupdf } from './engines/mupdf';
import { openWithPdfjs, type PdfDocumentHandle, type TextContentPage } from './engines/pdfjs-handle';
import { findText, searchPdfText } from './search';

async function pdf(...pages: string[]): Promise<Uint8Array> {
  const mupdf = await loadMupdf();
  const doc = new mupdf.PDFDocument();
  const font = doc.addObject({
    Type: 'Font',
    Subtype: 'Type1',
    BaseFont: 'Helvetica',
    Encoding: 'WinAnsiEncoding',
  });
  pages.forEach((text, index) => {
    doc.insertPage(
      index,
      doc.addPage([0, 0, 600, 200], 0, { Font: { F: font } }, `BT /F 10 Tf 10 100 Td (${text}) Tj ET`),
    );
  });
  const bytes = new Uint8Array(doc.saveToBuffer('compress').asUint8Array());
  doc.destroy();
  return bytes;
}

/** The engine's handle on a one-page document, with the page count and page text replaced. */
async function readerOf(
  pageCount: number,
  textOf: (pageIndex: number) => Promise<string> | string,
  calls: number[] = [],
): Promise<PdfDocumentHandle> {
  const handle = await openWithPdfjs(await pdf('x'));
  return {
    ...handle,
    pageCount,
    textContent: async (pageIndex) => {
      calls.push(pageIndex);
      const lines = (await textOf(pageIndex)).split('\n');
      const items = lines.map((text, index) => ({ text, hasEOL: index < lines.length - 1 }));
      return { items } as unknown as TextContentPage;
    },
  };
}

describe('findText', () => {
  it('covers whole letters, and has no matches for an empty query', () => {
    expect(findText('aş ağ', 'ş')).toEqual([{ index: 1, length: 1 }]);
    expect(findText('aş ağ'.normalize('NFD'), 'ğ')).toEqual([{ index: 5, length: 2 }]);
    expect(findText('abc', '')).toEqual([]);
  });

  it('takes any run of spaces for one, and none beside punctuation', () => {
    const words = (text: string, query: string) =>
      findText(text, query).map(({ index, length }) => text.slice(index, index + length));
    expect(words('kahve  \t molası', 'kahve molası')).toEqual(['kahve  \t molası']);
    expect(words('evet , hayır (belki )', 'evet, hayır (belki)')).toEqual(['evet , hayır (belki )']);
    expect(words('kahve molası', 'kahvemolası')).toEqual([]);
  });
});

describe('searchPdfText', () => {
  it('finds every match in document order across the pages of a real document, ignoring case', async () => {
    const handle = await openWithPdfjs(await pdf('Hello world, hello again', 'nothing here', 'HELLO'));
    try {
      const matches = await searchPdfText(handle, 'Hello');
      const texts = await Promise.all([0, 1, 2].map((index) => handle.getPageText(index)));
      expect(matches.map((match) => [match.pageIndex, match.index, match.length])).toEqual([
        [0, 0, 5],
        [0, 13, 5],
        [2, 0, 5],
      ]);
      expect(texts[0]?.slice(13, 18)).toBe('hello');
      expect(matches.map((match) => match.snippet)).toEqual([texts[0], texts[0], texts[2]]);
      expect(matches.map((match) => match.snippetOffset)).toEqual([0, 13, 0]);
    } finally {
      await handle.destroy();
    }
  });

  it('has no matches for an empty query and does not read a page', async () => {
    const calls: number[] = [];
    expect(await searchPdfText(await readerOf(3, () => 'abc', calls), '')).toEqual([]);
    expect(calls).toEqual([]);
  });

  it('does not let a repeated term match its own tail', async () => {
    const matches = await searchPdfText(await readerOf(1, () => 'aaaaa'), 'aa');
    expect(matches.map((match) => match.index)).toEqual([0, 2]);
  });

  it('keeps offsets valid in the original text when a character folds to a longer string', async () => {
    // `İ` lowercases to `i̇` (two code units); it is the dotted i, so it is found by `istanbul`, and the
    // offset of the later words is still their position in the page's own text.
    const text = 'İstanbul istanbul ISTANBUL';
    const matches = await searchPdfText(await readerOf(1, () => text), 'istanbul');
    expect(
      matches.map((match) => [match.index, text.slice(match.index, match.index + match.length)]),
    ).toEqual([
      [0, 'İstanbul'],
      [9, 'istanbul'],
      [18, 'ISTANBUL'],
    ]);
  });

  it('keeps offsets valid after characters of two UTF-16 units', async () => {
    const text = '😀 İ 😀 sık';
    const [match] = await searchPdfText(await readerOf(1, () => text), 'sık');
    expect(match).toMatchObject({ index: 8, length: 3 });
    expect(text.slice(8, 11)).toBe('sık');
  });

  it('reads I and ı, İ and i as the Turkish and the English reader do, as find and replace does', async () => {
    const text = 'İstanbul ISTANBUL sık sik SIK';
    const find = async (query: string) =>
      (await searchPdfText(await readerOf(1, () => text), query)).map((match) =>
        text.slice(match.index, match.index + match.length),
      );
    // `İ` is the dotted i, so a Latin search finds it.
    expect(await find('istanbul')).toEqual(['İstanbul', 'ISTANBUL']);
    expect(await find('İSTANBUL')).toEqual(['İstanbul', 'ISTANBUL']);
    // `ı` is not `i`: each finds its own word, and a capital `I` is both.
    expect(await find('sık')).toEqual(['sık', 'SIK']);
    expect(await find('sik')).toEqual(['sik', 'SIK']);
    expect(await find('SIK')).toEqual(['sık', 'sik', 'SIK']);
  });

  it('matches a capital sigma with a final sigma and a long s with an s, offsets kept', async () => {
    const text = 'ΜΑΡΚΟΣ Μαρκος weiſs WEISS';
    const find = async (query: string) =>
      (await searchPdfText(await readerOf(1, () => text), query)).map((match) =>
        text.slice(match.index, match.index + match.length),
      );
    expect(await find('Μαρκος')).toEqual(['ΜΑΡΚΟΣ', 'Μαρκος']);
    expect(await find('ΜΑΡΚΟΣ')).toEqual(['ΜΑΡΚΟΣ', 'Μαρκος']);
    expect(await find('weiss')).toEqual(['weiſs', 'WEISS']);
    expect(await find('WEIſS')).toEqual(['weiſs', 'WEISS']);
  });

  it('finds letters stored with their accents apart, and a query typed that way in ordinary text', async () => {
    const find = async (text: string, query: string) =>
      (await searchPdfText(await readerOf(1, () => text), query)).map((match) =>
        text.slice(match.index, match.index + match.length),
      );
    const text = 'Bir şule, iki ağaç ve İSTANBUL';
    const apart = text.normalize('NFD');
    for (const word of ['şule', 'ağaç', 'istanbul']) {
      const own = word === 'istanbul' ? 'İSTANBUL' : word;
      expect(await find(apart, word)).toEqual([own.normalize('NFD')]);
      expect(await find(text, word.normalize('NFD'))).toEqual([own]);
      expect(await find(apart, word.normalize('NFD'))).toEqual([own.normalize('NFD')]);
    }
    // The accent makes another letter: `s` is not `ş`.
    expect(await find(apart, 'sule')).toEqual([]);
  });

  it('reads a page as the page highlight does: words over two lines, two fonts and typographic quotes', async () => {
    const mupdf = await loadMupdf();
    const doc = new mupdf.PDFDocument();
    const font = (name: string) =>
      doc.addObject({ Type: 'Font', Subtype: 'Type1', BaseFont: name, Encoding: 'WinAnsiEncoding' });
    const content =
      'BT /F 10 Tf 10 150 Td (Is) Tj /B 10 Tf (tanbul) Tj ET BT /F 10 Tf 10 100 Td (Ankara\\222nin self-) Tj ET ' +
      'BT /F 10 Tf 10 88 Td (service kahve) Tj ET BT /F 10 Tf 10 76 Td (molasi) Tj ET';
    const fonts = { Font: { F: font('Helvetica'), B: font('Helvetica-Bold') } };
    doc.insertPage(0, doc.addPage([0, 0, 600, 200], 0, fonts, content));
    const handle = await openWithPdfjs(new Uint8Array(doc.saveToBuffer('').asUint8Array()));
    doc.destroy();
    try {
      for (const query of ['istanbul', "ankara'nin", 'selfservice', 'kahve molasi']) {
        expect([query, (await searchPdfText(handle, query)).length]).toEqual([query, 1]);
      }
    } finally {
      await handle.destroy();
    }
  });

  it('numbers the matches of each page', async () => {
    const matches = await searchPdfText(await readerOf(2, () => 'harf ve harf'), 'harf');
    expect(matches.map((match) => [match.pageIndex, match.occurrence])).toEqual([
      [0, 0],
      [0, 1],
      [1, 0],
      [1, 1],
    ]);
  });

  it('clips a snippet to 32 characters of context with ellipses, and offsets the match inside it', async () => {
    const left = 'a'.repeat(50);
    const right = 'b'.repeat(50);
    const [match] = await searchPdfText(await readerOf(1, () => `${left}NEEDLE${right}`), 'needle');
    expect(match?.snippet).toBe(`…${'a'.repeat(32)}NEEDLE${'b'.repeat(32)}…`);
    expect(match?.snippetOffset).toBe(1 + 32);
    expect(match?.snippet.slice(match.snippetOffset, match.snippetOffset + match.length)).toBe('NEEDLE');
    // Near the edges there is nothing to clip and no ellipsis.
    const [edge] = await searchPdfText(await readerOf(1, () => 'ab needle cd'), 'needle');
    expect(edge).toMatchObject({ snippet: 'ab needle cd', snippetOffset: 3 });
  });

  it('reports the pages scanned so far after each page', async () => {
    const progress: [number, number][] = [];
    await searchPdfText(await readerOf(3, () => 'x'), 'y', {
      onProgress: (done, total) => progress.push([done, total]),
    });
    expect(progress).toEqual([
      [1, 3],
      [2, 3],
      [3, 3],
    ]);
  });

  it('answers a second query from the extracted text, without asking the engine again — even for a page with no text', async () => {
    const calls: number[] = [];
    const handle = await readerOf(2, (index) => (index === 0 ? '' : 'one two'), calls);
    expect((await searchPdfText(handle, 'one')).map((match) => match.pageIndex)).toEqual([1]);
    expect((await searchPdfText(handle, 'two')).map((match) => match.pageIndex)).toEqual([1]);
    expect(calls).toEqual([0, 1]);
  });

  it('hands the event loop a turn every 32 pages', async () => {
    const events: string[] = [];
    setTimeout(() => events.push('timer'), 0);
    await searchPdfText(
      await readerOf(40, (index) => {
        events.push(`page ${index}`);
        return 'x';
      }),
      'y',
    );
    expect(events.indexOf('timer')).toBeGreaterThan(events.indexOf('page 31'));
    expect(events.indexOf('timer')).toBeLessThan(events.indexOf('page 32'));
  });

  it('ends with the aborted code when the signal is already aborted, without reading a page', async () => {
    const calls: number[] = [];
    const controller = new AbortController();
    controller.abort();
    const failure = await searchPdfText(await readerOf(2, () => 'x', calls), 'x', {
      signal: controller.signal,
    }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ToolError);
    expect(failure).toMatchObject({
      code: 'aborted',
      details: { engine: 'pdfjs', engineMessage: 'signal aborted' },
    });
    expect(calls).toEqual([]);
  });

  it('ends with the aborted code when the signal is aborted between pages', async () => {
    const calls: number[] = [];
    const controller = new AbortController();
    const failure = await searchPdfText(await readerOf(5, () => 'x', calls), 'y', {
      signal: controller.signal,
      onProgress: (done) => {
        if (done === 2) controller.abort();
      },
    }).catch((error: unknown) => error);
    expect(failure).toMatchObject({ code: 'aborted' });
    expect(calls).toEqual([0, 1]);
  });

  it('maps a failing page read to a ToolError of the reader and passes a ToolError through', async () => {
    const cause = new Error('worker died');
    const failure = await searchPdfText(
      await readerOf(1, () => {
        throw cause;
      }),
      'x',
    ).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ToolError);
    expect(failure).toMatchObject({
      code: 'internal',
      details: { engine: 'pdfjs', engineMessage: 'worker died' },
    });
    expect((failure as ToolError).cause).toBe(cause);

    const own = new ToolError('range-invalid', { engine: 'pdfjs', engineMessage: 'no such page' });
    const passed = await searchPdfText(
      await readerOf(1, () => {
        throw own;
      }),
      'x',
    ).catch((error: unknown) => error);
    expect(passed).toBe(own);
  });
});
