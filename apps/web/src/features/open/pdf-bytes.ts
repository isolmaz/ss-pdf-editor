/** What the bytes of a file say before and after an engine has tried them: whether they are a PDF at all, and whether its index is intact. */

/** A PDF starts with its header within this many bytes, and ends with its index pointer within as many. */
const EDGE_BYTES = 1024;

const latin1 = new TextDecoder('latin1');

/** Where the `%PDF-` header starts, or `-1` for a file that is not a PDF. */
export function pdfHeaderAt(bytes: Uint8Array): number {
  return latin1.decode(bytes.subarray(0, EDGE_BYTES)).indexOf('%PDF-');
}

/**
 * Whether the pointer at the end of the file misses the document's index (an `xref` table or an
 * index stream). An engine rebuilds the index of such a file in memory and opens it all the same,
 * so nothing else says that the bytes themselves are damaged. A file without a header has no
 * place to count the pointer from, and is not judged.
 */
export function hasDamagedIndex(bytes: Uint8Array): boolean {
  const header = pdfHeaderAt(bytes);
  if (header === -1) return false;
  const tail = latin1.decode(bytes.subarray(-EDGE_BYTES));
  const pointer = /startxref\s+(\d+)/.exec(tail.slice(tail.lastIndexOf('startxref')));
  if (pointer === null) return true;
  // Offsets count from the header; some writers count from the start of the file instead.
  return [header, 0].every((origin) => {
    const at = origin + Number(pointer[1]);
    return !/^\s*(?:xref|\d+\s+\d+\s+obj)/.test(latin1.decode(bytes.subarray(at, at + 64)));
  });
}
