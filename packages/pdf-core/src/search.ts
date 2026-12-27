/**
 * Full-document text search: every match of a query, page by
 * page, over the text the reader already extracts.
 *
 * There is no second extractor here: the pages come from the adapter's `textContent()`,
 * the read the viewer's own search rests on, and {@link findText} is the comparison both
 * use, so the result list and the highlight on the page name the same words. What this
 * module adds is the loop around it — the extracted text of a page is kept, so a
 * second query walks the document from cache instead of the engine, the scan hands
 * the event loop back every few pages so a 500-page document cannot freeze the UI,
 * and cancellation is an `AbortSignal` that ends the scan with the contract's
 * `aborted` code.
 */

import { ToolError, toToolError } from 'pdf-shared';
import { foldToken, sameToken } from './case-fold';
import type { PdfDocumentHandle } from './engines/pdfjs-handle';

export interface PdfSearchMatch {
  /** 0-based page the match sits on. */
  readonly pageIndex: number;
  /** Offset of the match inside the page's extracted text. */
  readonly index: number;
  readonly length: number;
  /** 0-based position of the match among the matches of its page. */
  readonly occurrence: number;
  /** Text around the match, with `…` where it was clipped — what the row shows. */
  readonly snippet: string;
  /** Offset of the match inside {@link snippet}. */
  readonly snippetOffset: number;
}

export interface PdfSearchOptions {
  readonly signal?: AbortSignal;
  /** Pages scanned so far, for a progress line. */
  readonly onProgress?: (pagesDone: number, pageCount: number) => void;
}

/** Context kept on each side of a match in a snippet. */
const SNIPPET_CONTEXT = 32;

/**
 * Pages between two yields to the event loop. An uncached page already yields on the
 * engine call that extracts it; the count covers the cached pages of a second query,
 * where the whole scan would otherwise run inside a single task.
 */
const PAGES_PER_TURN = 32;

/** Extracted page text, per document — released with the handle that owns it. */
const pageTexts = new WeakMap<PdfDocumentHandle, Map<number, string>>();

async function cachedPageText(document: PdfDocumentHandle, pageIndex: number): Promise<string> {
  let cache = pageTexts.get(document);
  if (cache === undefined) {
    cache = new Map();
    pageTexts.set(document, cache);
  }
  const cached = cache.get(pageIndex);
  if (cached !== undefined) return cached;

  const { items } = await document.textContent(pageIndex);
  const text = items.map((item) => (item.hasEOL ? `${item.text}\n` : item.text)).join('');
  cache.set(pageIndex, text);
  return text;
}

/**
 * A text as the pieces it is compared by. What the first group skips stands for nothing: the
 * hyphen and the line break inside a word split over two lines, the break after any other hyphen
 * or an ideograph, and the space beside a punctuation mark (a page often has one where the reader
 * types none). The second is a run of spaces, which counts as one. The rest is a letter with the
 * accents that follow it.
 */
const PIECES =
  /(?:(?<=\p{Ll}\p{M}*)-\n(?=\p{Ll})|(?<=\p{Lu}\p{M}*)-\n(?=\p{L})|(?<=\S-)\n|(?<=[\p{Ideographic}\u3040-\u30FF])\n|(?<=\p{P})\s+|\s+(?=\p{P}))|(\s+)|(\P{M}?\p{M}+|.)/gsu;

/** Typographic marks and the plain ones a keyboard has. */
const PLAIN_MARKS: Readonly<Record<string, string>> = {
  '\u2010': '-',
  '\u2018': "'",
  '\u2019': "'",
  '\u201A': "'",
  '\u201B': "'",
  '\u201C': '"',
  '\u201D': '"',
  '\u201E': '"',
  '\u201F': '"',
  '\u2044': '/',
};

/**
 * The text as folded characters (code points, compared with `sameToken`), and where the piece of
 * the original text each one comes from starts and ends. A letter and its accent are one piece
 * however they are stored, so a match never covers half of it.
 */
function tokenize(text: string) {
  const tokens: string[] = [];
  const starts: number[] = [];
  const ends: number[] = [];
  for (const match of text.matchAll(PIECES)) {
    const [whole, space, letter] = match;
    const piece = space === undefined ? letter : ' ';
    if (piece === undefined) continue;
    for (const character of piece.normalize('NFKC')) {
      tokens.push(foldToken(PLAIN_MARKS[character] ?? character, false));
      starts.push(match.index);
      ends.push(match.index + whole.length);
    }
  }
  return { tokens, starts, ends };
}

/** One match: its place in the text it was found in. */
export interface TextMatch {
  readonly index: number;
  readonly length: number;
}

/**
 * Every match of `query` in `text`, in order and without overlap (a repeated term does not match
 * its own tail), read the way `case-fold.ts` compares letters.
 */
export function findText(text: string, query: string): readonly TextMatch[] {
  const needle = tokenize(query).tokens;
  if (needle.length === 0) return [];
  const { tokens, starts, ends } = tokenize(text);
  const matches: TextMatch[] = [];
  let at = 0;
  while (at + needle.length <= tokens.length) {
    if (needle.every((token, offset) => sameToken(token, tokens[at + offset]))) {
      const index = starts[at] as number;
      at += needle.length;
      matches.push({ index, length: (ends[at - 1] as number) - index });
    } else at += 1;
  }
  return matches;
}

function aborted(): ToolError {
  return new ToolError('aborted', { engine: 'pdfjs', engineMessage: 'signal aborted' });
}

function resultOf(
  pageIndex: number,
  occurrence: number,
  text: string,
  { index, length }: TextMatch,
): PdfSearchMatch {
  const start = Math.max(0, index - SNIPPET_CONTEXT);
  const end = Math.min(text.length, index + length + SNIPPET_CONTEXT);
  const leading = start > 0 ? '…' : '';
  const trailing = end < text.length ? '…' : '';
  return {
    pageIndex,
    index,
    length,
    occurrence,
    snippet: `${leading}${text.slice(start, end)}${trailing}`,
    snippetOffset: index - start + leading.length,
  };
}

/** Every match of `query`, in document order. An empty query has no matches by definition. */
export async function searchPdfText(
  document: PdfDocumentHandle,
  query: string,
  options: PdfSearchOptions = {},
): Promise<readonly PdfSearchMatch[]> {
  if (query.length === 0) return [];

  const { signal, onProgress } = options;
  const pageCount = document.pageCount;
  const matches: PdfSearchMatch[] = [];

  for (let pageIndex = 0; pageIndex < pageCount; pageIndex += 1) {
    if (signal?.aborted === true) throw aborted();

    let text: string;
    try {
      text = await cachedPageText(document, pageIndex);
    } catch (error) {
      throw toToolError(error, 'pdfjs');
    }

    for (const [occurrence, match] of findText(text, query).entries()) {
      matches.push(resultOf(pageIndex, occurrence, text, match));
    }
    onProgress?.(pageIndex + 1, pageCount);

    if ((pageIndex + 1) % PAGES_PER_TURN === 0) {
      // One turn of the event loop between batches, so a long scan can never freeze
      // the panel's own input — the next iteration's abort check ends an aborted
      // scan. The executor form is what typechecks: the repository's `lib` is
      // ES2023, `Promise.withResolvers` is ES2024 (`pdf-ui` carries its own
      // declaration for the same reason).
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
      });
    }
  }
  return matches;
}
