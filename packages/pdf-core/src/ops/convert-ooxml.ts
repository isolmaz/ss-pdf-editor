/**
 * Office Open XML read into HTML, for the conversion to PDF (`ops/convert.ts`).
 *
 * MuPDF opens `.docx`/`.xlsx`/`.pptx` itself, but only as reflowed text: a spreadsheet
 * came out as its numbers with every label and the grid gone, a slide as one paragraph,
 * and a Word table as a list of cells (measured with MuPDF 1.28.1). So each format is
 * read here into the HTML MuPDF's own layout engine does well — tables with borders,
 * headings, lists, images as data URIs — and MuPDF lays that out and writes the PDF.
 *
 *  - **docx** goes through mammoth (BSD-2-Clause): paragraphs, headings, lists, tables,
 *    bold/italic/underline, links and embedded images. It reads nothing outside the file
 *    (`externalFileAccess` stays off).
 *  - **xlsx** is read here: every sheet becomes one table of its used range, shared and
 *    inline strings, numbers, booleans, built-in and custom date formats, merged cells.
 *    Formulas show their cached value; charts and formatting are not drawn.
 *  - **pptx** is read here: every slide becomes one page of the slide's own size, with its
 *    text in reading order (titles as headings), its tables and its pictures. The slide
 *    design — positions, backgrounds, themes — is not reproduced.
 *
 * The reports say which of these approximations applied (`op.note.convert.*`).
 */

import { DOMParser } from '@xmldom/xmldom';
import JSZip from 'jszip';
import { ToolError } from 'pdf-shared';
import { MAX_CONVERT_PAGES } from './convert-formats';
import { note, type OperationNote } from './types';

/** One piece of the output: HTML laid out on pages of `width` × `height` points. */
export interface HtmlPart {
  readonly html: string;
  /** Page size for this part; `null` takes the caller's chosen page. */
  readonly page: { readonly width: number; readonly height: number } | null;
}

export interface OoxmlResult {
  readonly parts: readonly HtmlPart[];
  /** `dc:title` from `docProps/core.xml`, when the file has one. */
  readonly title: string | null;
  /** What the conversion approximated or left out, for the report. */
  readonly notes: readonly OperationNote[];
}

/** A spreadsheet is cut to this used range; past it the report says what was left out. */
export const MAX_SHEET_ROWS = 5000;
export const MAX_SHEET_COLUMNS = 100;
/**
 * The most text one cell may contribute. A workbook can point half a million cells at one
 * shared string; the row/column caps bound the cell count, not the value each cell copies.
 */
const MAX_CELL_TEXT = 64 * 1024;
/** The most HTML, in characters, all sheets of one workbook may build before it is refused. */
const MAX_WORKBOOK_HTML = 64 * 1024 * 1024;
/**
 * The most HTML, in characters, one slide may hold before its next shape is added. The slides are
 * encoded and laid out one at a time, and what a deck keeps while they wait is bounded by
 * `MAX_ARCHIVE_BYTES`: a picture that many slides show is one string they all refer to.
 */
const MAX_SLIDE_HTML = 128 * 1024 * 1024;
/**
 * A ZIP entry that expands past this is not read (a zip bomb's whole point is the expansion).
 * The size counted is the one actually inflated, never the one the file declares.
 */
const MAX_ENTRY_BYTES = 64 * 1024 * 1024;
/** All the entries read out of one package together: many parts under the limit are a bomb too. */
const MAX_ARCHIVE_BYTES = 256 * 1024 * 1024;
/** EMU per point (ECMA-376 §20.1.2.1): 914400 per inch, 72 points per inch. */
const EMU_PER_POINT = 12700;

/* ------------------------------------------------------------------ *
 * XML and HTML helpers
 * ------------------------------------------------------------------ */

export function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * One XML part. Only a fatal error stops the conversion. xmldom reports a mismatched or
 * cut-off tag as a warning or an error and recovers, so a damaged part still reads — but
 * what it lost is unknown, so its path goes into `damaged` and the report says so instead
 * of passing a truncated sheet off as an empty one.
 */
function parseXml(text: string, path: string, damaged?: Set<string>): Document {
  let failure: string | null = null;
  const parser = new DOMParser({
    // xmldom 0.8 reads `errorHandler`; an `onError` key is ignored.
    errorHandler: (level: string, message: string) => {
      if (level === 'fatalError') failure = message;
      else damaged?.add(path);
    },
  } as never);
  // xmldom hands back `undefined` for an empty string.
  const document = parser.parseFromString(text, 'application/xml') as unknown as Document | undefined;
  if (failure !== null || document === undefined || document.documentElement === null) {
    throw new ToolError('corrupt-document', { engine: 'model', path, engineMessage: failure ?? 'empty XML' });
  }
  return document;
}

/** The loss note for the parts `parseXml` had to repair, if any. */
function damageNotes(damaged: ReadonlySet<string>): OperationNote[] {
  return damaged.size === 0
    ? []
    : [note('lost', 'op.note.convert.xmlDamaged', { parts: [...damaged].join(', ') })];
}

/**
 * An attribute, or `null` when the element does not carry it. xmldom answers a missing attribute
 * with `""`, which no `?? default` can tell from an attribute that is present and empty.
 */
function attribute(element: Element | null | undefined, name: string): string | null {
  if (element === null || element === undefined || !element.hasAttribute(name)) return null;
  return element.getAttribute(name);
}

/**
 * A boolean attribute (`xsd:boolean` / ST_OnOff, ECMA-376 §22.9.2.7): `1`, `true` and `on` are
 * on, `0`, `false` and `off` are off, and an attribute that is absent or says anything else is
 * `otherwise`. Producers differ in which spelling they write, so no attribute is compared with
 * `'1'` alone.
 */
function onOff(element: Element | null | undefined, name: string, otherwise = false): boolean {
  switch (attribute(element, name)?.trim().toLowerCase()) {
    case '1':
    case 'true':
    case 'on':
      return true;
    case '0':
    case 'false':
    case 'off':
      return false;
    default:
      return otherwise;
  }
}

/** Element children whose local name is `name` (namespace prefixes vary between producers). */
function children(parent: Element | Document | null | undefined, name: string): Element[] {
  const out: Element[] = [];
  if (parent === null || parent === undefined) return out;
  const nodes = parent.childNodes;
  for (let index = 0; index < nodes.length; index += 1) {
    const node = nodes[index] as Element;
    if (node.nodeType === 1 && node.localName === name) out.push(node);
  }
  return out;
}

function child(parent: Element | Document | null | undefined, name: string): Element | null {
  return children(parent, name)[0] ?? null;
}

/** Every descendant with this local name, in document order. */
function descendants(parent: Element | Document, name: string): Element[] {
  const out: Element[] = [];
  const all = parent.getElementsByTagName('*');
  for (let index = 0; index < all.length; index += 1) {
    const node = all[index] as Element;
    if (node.localName === name) out.push(node);
  }
  return out;
}

const RELATIONSHIPS_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

/**
 * A relationship id (`r:id`, `r:embed`): the attribute in the relationships namespace,
 * never the element's own unprefixed one — `<p:sldId id="256" r:id="rId2"/>` carries both.
 */
function relationshipAttribute(element: Element, name: string): string | null {
  const attributes = element.attributes;
  for (let index = 0; index < attributes.length; index += 1) {
    const item = attributes[index] as Attr;
    if (item.localName === name && item.namespaceURI === RELATIONSHIPS_NS) return item.value;
  }
  // A producer that wrote the prefix without declaring it.
  return attribute(element, `r:${name}`);
}

/** What is left of `MAX_ARCHIVE_BYTES` for the reads of one package. */
interface ReadBudget {
  remaining: number;
}

/**
 * What is kept of each opened package: the budget every `entryText` / `entryBytes` on it draws from,
 * and the pictures already read. A picture that several slides show is inflated and charged once,
 * as the package holds it once; the budget limits what a package expands to, not how often it is read.
 */
interface PackageState extends ReadBudget {
  readonly images: Map<string, string | null>;
}

const packages = new WeakMap<JSZip, PackageState>();

async function openZip(bytes: Uint8Array, path: string): Promise<JSZip> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(bytes);
  } catch (error) {
    throw new ToolError('corrupt-document', { engine: 'model', path, engineMessage: String(error) });
  }
  packages.set(zip, { remaining: MAX_ARCHIVE_BYTES, images: new Map() });
  return zip;
}

/** JSZip documents `internalStream` but its typings leave it out. */
type StreamingEntry = JSZip.JSZipObject & {
  internalStream(type: 'uint8array'): JSZip.JSZipStreamHelper<Uint8Array>;
};

/**
 * One entry inflated, counting the bytes that actually come out. The sizes in a ZIP's directory
 * are the writer's claim: JSZip only notices a claim that was false after it has inflated the
 * whole entry, which is the damage a bomb does. Here the count runs chunk by chunk, so the read
 * stops at the first chunk past `MAX_ENTRY_BYTES` for the entry or the budget for the package
 * (the one chunk being inflated when it stops is at most about 16 MiB, whatever the ratio).
 * `keep` false counts the entry and answers no bytes.
 *
 * A stream paused after the limit sends nothing more but the chunks of the compressed block being
 * inflated at that moment (pako emits those in a loop that `pause` cannot interrupt), which
 * `exceeded` drops. Should the stream still end, the promise is already rejected and what `end`
 * joins is empty: `size` and `chunks` are reset with the rejection.
 */
function inflate(entry: JSZip.JSZipObject, budget: ReadBudget, keep: boolean): Promise<Uint8Array> {
  const stream = (entry as StreamingEntry).internalStream('uint8array');
  return new Promise<Uint8Array>((resolve, reject) => {
    const chunks: Uint8Array[] = [];
    let size = 0;
    let exceeded = false;
    stream
      .on('data', (chunk) => {
        if (exceeded) return;
        size += chunk.length;
        budget.remaining -= chunk.length;
        if (size > MAX_ENTRY_BYTES || budget.remaining < 0) {
          exceeded = true;
          chunks.length = 0;
          size = 0;
          stream.pause();
          reject(new ToolError('file-too-large', { engine: 'model', path: entry.name }));
          return;
        }
        if (keep) chunks.push(chunk);
      })
      .on('error', (error) =>
        reject(
          new ToolError('corrupt-document', {
            engine: 'model',
            path: entry.name,
            engineMessage: String(error),
          }),
        ),
      )
      .on('end', () => {
        if (!keep) {
          resolve(new Uint8Array(0));
          return;
        }
        if (chunks.length === 1) {
          resolve(chunks[0] as Uint8Array);
          return;
        }
        const joined = new Uint8Array(size);
        let at = 0;
        for (const chunk of chunks) {
          joined.set(chunk, at);
          at += chunk.length;
        }
        resolve(joined);
      })
      .resume();
  });
}

/** A ZIP entry as text, or `null` when absent. */
async function entryText(zip: JSZip, name: string): Promise<string | null> {
  const bytes = await entryBytes(zip, name);
  // A byte-order mark stays in the text, as it did when JSZip decoded it.
  return bytes === null ? null : new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes);
}

async function entryBytes(zip: JSZip, name: string): Promise<Uint8Array | null> {
  const entry = zip.file(name);
  if (entry === null) return null;
  return inflate(entry, packages.get(zip) as PackageState, true);
}

/**
 * Every entry of a package inflated to its end and dropped, against the same limits. mammoth
 * opens the package on its own, with no limit at all, so a Word file is measured here first.
 */
async function checkExpansion(zip: JSZip): Promise<void> {
  const budget: ReadBudget = { remaining: MAX_ARCHIVE_BYTES };
  for (const entry of Object.values(zip.files)) {
    if (!entry.dir) await inflate(entry, budget, false);
  }
}

/** `a/b/../c.xml` → `a/c.xml`; relationship targets are relative to their part's folder. */
function resolvePath(base: string, target: string): string {
  if (target.startsWith('/')) return target.slice(1);
  const parts = base.split('/').slice(0, -1);
  for (const piece of target.split('/')) {
    if (piece === '..') parts.pop();
    else if (piece !== '.' && piece !== '') parts.push(piece);
  }
  return parts.join('/');
}

interface Relationship {
  /** The resolved path of a part, or the raw URL of an external target. */
  readonly target: string;
  readonly external: boolean;
  /** The relationship type's URI (`…/relationships/image`); empty when the file states none. */
  readonly type: string;
}

/** A part's relationships, by id. */
async function relationships(zip: JSZip, part: string): Promise<Map<string, Relationship>> {
  const slash = part.lastIndexOf('/');
  const text = await entryText(zip, `${part.slice(0, slash + 1)}_rels/${part.slice(slash + 1)}.rels`);
  const map = new Map<string, Relationship>();
  if (text === null) return map;
  for (const rel of descendants(parseXml(text, `${part}.rels`), 'Relationship')) {
    const id = attribute(rel, 'Id');
    const target = attribute(rel, 'Target');
    if (id === null || target === null) continue;
    const external = rel.getAttribute('TargetMode') === 'External';
    map.set(id, {
      target: external ? target : resolvePath(part, target),
      external,
      type: attribute(rel, 'Type') ?? '',
    });
  }
  return map;
}

/** `docProps/core.xml`'s `dc:title`, trimmed, or `null`. */
async function coreTitle(zip: JSZip): Promise<string | null> {
  const text = await entryText(zip, 'docProps/core.xml');
  if (text === null) return null;
  const title = descendants(parseXml(text, 'docProps/core.xml'), 'title')[0]?.textContent?.trim() ?? '';
  return title === '' ? null : title;
}

const IMAGE_TYPES: Readonly<Record<string, string>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  bmp: 'image/bmp',
};

function base64(bytes: Uint8Array): string {
  let binary = '';
  const CHUNK = 0x8000;
  for (let index = 0; index < bytes.length; index += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(index, index + CHUNK));
  }
  return btoa(binary);
}

/**
 * An image part as a data URI MuPDF can decode, or `null` for formats it cannot (EMF, WMF, SVG).
 * A picture shown on many slides is read once; the one string is what every slide refers to.
 */
async function imageDataUri(zip: JSZip, path: string): Promise<string | null> {
  const extension = path.slice(path.lastIndexOf('.') + 1).toLowerCase();
  // Own keys only: a picture named `x.constructor` is not one of Object.prototype's types.
  if (!Object.hasOwn(IMAGE_TYPES, extension)) return null;
  const { images } = packages.get(zip) as PackageState;
  const known = images.get(path);
  if (known !== undefined) return known;
  const bytes = await entryBytes(zip, path);
  const uri = bytes === null ? null : `data:${IMAGE_TYPES[extension]};base64,${base64(bytes)}`;
  images.set(path, uri);
  return uri;
}

function tooMuchHtml(path: string, limit: number): ToolError {
  return new ToolError('file-too-large', {
    engine: 'model',
    path,
    engineMessage: `the document builds more than ${limit} characters of HTML`,
  });
}

/** Refused before the next sheet or slide is built, when the pages are at the limit already. */
function requireRoomForPage(parts: readonly HtmlPart[], path: string): void {
  if (parts.length >= MAX_CONVERT_PAGES) throw new ToolError('page-limit', { engine: 'model', path });
}

/** The loss note for pictures the file only links to; nothing is ever fetched for them. */
function linkedImageNotes(count: number): OperationNote[] {
  return count === 0 ? [] : [note('lost', 'op.note.convert.imagesLinked', { count })];
}

/* ------------------------------------------------------------------ *
 * docx (mammoth)
 * ------------------------------------------------------------------ */

export async function docxToHtml(bytes: Uint8Array, path: string): Promise<OoxmlResult> {
  const zip = await openZip(bytes, path);
  if (zip.file('word/document.xml') === null) {
    throw new ToolError('unsupported-format', {
      engine: 'model',
      path,
      engineMessage: 'no word/document.xml',
    });
  }
  await checkExpansion(zip);
  const mammoth = (await import('mammoth')).default;
  const copy = bytes.slice();
  // Node's mammoth reads `buffer`, the browser build `arrayBuffer`; both see the same bytes.
  const input = { buffer: copy, arrayBuffer: copy.buffer } as unknown as Parameters<
    typeof mammoth.convertToHtml
  >[0];
  const result = await mammoth.convertToHtml(input, {
    externalFileAccess: false,
    // Word's title styles are headings to a reader; mammoth's default map leaves them as
    // paragraphs, so a document's title was neither large nor in the outline.
    styleMap: ["p[style-name='Title'] => h1:fresh", "p[style-name='Subtitle'] => h2:fresh"],
  });
  // mammoth leaves a picture outside the file out without a word.
  const rels = [...(await relationships(zip, 'word/document.xml')).values()];
  const linked = rels.filter((rel) => rel.external && rel.type.endsWith('/image')).length;
  const notes: OperationNote[] = [
    note('changed', 'op.note.convert.docxApproximate'),
    ...linkedImageNotes(linked),
  ];
  return { parts: [{ html: result.value, page: null }], title: await coreTitle(zip), notes };
}

/* ------------------------------------------------------------------ *
 * xlsx
 * ------------------------------------------------------------------ */

/** Built-in number formats that are dates or times (ECMA-376 §18.8.30). */
const BUILTIN_DATE_FORMATS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);

/** A custom format code that shows a date or time: a d/m/y/h/s outside quotes and brackets. */
function isDateFormat(code: string): boolean {
  const bare = code
    .replace(/"[^"]*"/g, '')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/\\./g, '');
  return /[dmyhs]/i.test(bare);
}

const DAY_MILLIS = 86_400_000;

/**
 * An Excel serial as ISO date or date-time.
 *
 * The 1904 system counts days from 1904-01-01. The 1900 system numbers 1900-01-01 as 1 and
 * also counts a 1900-02-29 that never existed (Lotus 1-2-3's leap-year bug, which Excel kept):
 * serial 60 is that day, and 61 is 1900-03-01. So from 1900-03-01 on, serial 0 is 1899-12-30;
 * but serials 1–59 sit before the phantom day and count from 1899-12-31. Serial 60 is written
 * as `1900-02-29`, the date Excel shows for it, though no calendar has it. A serial below 1 is
 * a time with no date; it keeps the 1899-12-30 base, as does anything below zero. A serial that
 * is not a number or lands outside years 0–9999 (Excel's last day is 9999-12-31) is no date: `null`.
 */
function serialDate(serial: number, date1904: boolean): string | null {
  const millis = Math.round(serial * DAY_MILLIS);
  const beforePhantomDay = !date1904 && millis >= DAY_MILLIS && millis < 60 * DAY_MILLIS;
  const phantomDay = !date1904 && millis >= 60 * DAY_MILLIS && millis < 61 * DAY_MILLIS;
  const epoch = date1904
    ? Date.UTC(1904, 0, 1)
    : beforePhantomDay
      ? Date.UTC(1899, 11, 31)
      : Date.UTC(1899, 11, 30);
  const moment = new Date(epoch + millis);
  const year = moment.getUTCFullYear();
  if (!(year >= 0 && year <= 9999)) return null;
  const iso = moment.toISOString();
  const date = phantomDay ? '1900-02-29' : iso.slice(0, 10);
  return millis % DAY_MILLIS === 0 ? date : `${date} ${iso.slice(11, 19)}`;
}

/** `B12` → `{ column: 1, row: 11 }` (zero-based). */
function cellIndex(reference: string): { readonly column: number; readonly row: number } | null {
  const match = /^([A-Z]+)(\d+)$/i.exec(reference);
  if (match === null) return null;
  let column = 0;
  for (const letter of (match[1] as string).toUpperCase()) column = column * 26 + (letter.charCodeAt(0) - 64);
  return { column: column - 1, row: Number(match[2]) - 1 };
}

function sharedString(si: Element): string {
  const direct = child(si, 't');
  if (direct !== null) return direct.textContent;
  return children(si, 'r')
    .map((run) => child(run, 't')?.textContent ?? '')
    .join('');
}

export async function xlsxToHtml(bytes: Uint8Array, path: string): Promise<OoxmlResult> {
  const zip = await openZip(bytes, path);
  const workbookText = await entryText(zip, 'xl/workbook.xml');
  if (workbookText === null) {
    throw new ToolError('unsupported-format', { engine: 'model', path, engineMessage: 'no xl/workbook.xml' });
  }
  const damaged = new Set<string>();
  const workbook = parseXml(workbookText, 'xl/workbook.xml', damaged);
  const date1904 = onOff(descendants(workbook, 'workbookPr')[0], 'date1904');
  const rels = await relationships(zip, 'xl/workbook.xml');

  const sharedText = await entryText(zip, 'xl/sharedStrings.xml');
  const strings =
    sharedText === null
      ? []
      : children(parseXml(sharedText, 'xl/sharedStrings.xml', damaged).documentElement, 'si').map(
          sharedString,
        );

  /** Style index → is this cell a date. */
  const dateStyles: boolean[] = [];
  const stylesText = await entryText(zip, 'xl/styles.xml');
  if (stylesText !== null) {
    const styles = parseXml(stylesText, 'xl/styles.xml', damaged);
    const custom = new Map<number, string>();
    for (const format of descendants(styles, 'numFmt')) {
      custom.set(Number(format.getAttribute('numFmtId')), attribute(format, 'formatCode') ?? '');
    }
    const cellXfs = descendants(styles, 'cellXfs')[0];
    for (const xf of children(cellXfs, 'xf')) {
      const id = Number(attribute(xf, 'numFmtId') ?? 0);
      const code = custom.get(id);
      dateStyles.push(BUILTIN_DATE_FORMATS.has(id) || (code !== undefined && isDateFormat(code)));
    }
  }

  const parts: HtmlPart[] = [];
  /** The HTML of the sheets built so far, in characters. */
  let built = 0;
  let truncated = 0;
  const sheets = descendants(workbook, 'sheet');
  for (const sheet of sheets) {
    const name = attribute(sheet, 'name') ?? '';
    const target = rels.get(relationshipAttribute(sheet, 'id') ?? '')?.target;
    if (target === undefined) continue;
    requireRoomForPage(parts, path);
    const sheetText = await entryText(zip, target);
    if (sheetText === null) continue;
    const document = parseXml(sheetText, target, damaged);

    const grid = new Map<number, Map<number, string>>();
    let maxRow = -1;
    let maxColumn = -1;
    // `r` is optional on a row and on a cell: each follows the one before it.
    let rowIndex = -1;
    for (const row of descendants(document, 'row')) {
      const rowNumber = Number(attribute(row, 'r'));
      rowIndex = Number.isInteger(rowNumber) && rowNumber >= 1 ? rowNumber - 1 : rowIndex + 1;
      let columnIndex = -1;
      for (const cell of children(row, 'c')) {
        const reference = attribute(cell, 'r');
        const at = reference === null ? { column: columnIndex + 1, row: rowIndex } : cellIndex(reference);
        if (at === null) continue;
        columnIndex = at.column;
        if (at.row >= MAX_SHEET_ROWS || at.column >= MAX_SHEET_COLUMNS) {
          truncated += 1;
          continue;
        }
        const type = attribute(cell, 't') ?? 'n';
        const raw = child(cell, 'v')?.textContent ?? '';
        let value: string;
        if (type === 's') value = strings[Number(raw)] ?? '';
        else if (type === 'inlineStr') value = sharedString(child(cell, 'is') ?? cell);
        else if (type === 'b') value = raw === '1' ? 'TRUE' : 'FALSE';
        else if (type === 'n' && raw !== '' && dateStyles[Number(attribute(cell, 's') ?? 0)] === true) {
          value = serialDate(Number(raw), date1904) ?? raw;
        } else value = raw;
        if (value === '') continue;
        if (value.length > MAX_CELL_TEXT) {
          throw new ToolError('file-too-large', {
            engine: 'model',
            path,
            engineMessage: `a cell holds ${value.length} characters`,
          });
        }
        let line = grid.get(at.row);
        if (line === undefined) {
          line = new Map();
          grid.set(at.row, line);
        }
        line.set(at.column, value);
        maxRow = Math.max(maxRow, at.row);
        maxColumn = Math.max(maxColumn, at.column);
      }
    }

    /**
     * Merged ranges: the top-left cell spans, the rest are skipped. A merge is cut to the table
     * that is drawn (a range may be written as far as `A1:XFD1048576`, 1.7·10¹⁰ cells, over a
     * sheet of a dozen), and the merges of a sheet together may cover no more cells than the
     * table has: Excel keeps merges apart, so a list that asks for more is damaged, and what
     * comes after the budget is spent is left out and reported as damage to the sheet.
     */
    const spans = new Map<string, { rows: number; columns: number }>();
    const covered = new Set<string>();
    let mergeBudget = (maxRow + 1) * (maxColumn + 1);
    for (const merge of descendants(document, 'mergeCell')) {
      const ref = attribute(merge, 'ref') ?? '';
      const colon = ref.indexOf(':');
      const start = cellIndex(colon < 0 ? ref : ref.slice(0, colon));
      const end = cellIndex(colon < 0 ? ref : ref.slice(colon + 1));
      if (start === null || end === null || start.row < 0 || end.row < 0) continue;
      const rows = Math.min(end.row, maxRow) - start.row + 1;
      const columns = Math.min(end.column, maxColumn) - start.column + 1;
      // Written backwards, outside the table, or one cell that merges with nothing.
      if (rows < 1 || columns < 1 || rows * columns === 1) continue;
      if (rows * columns > mergeBudget) {
        damaged.add(target);
        continue;
      }
      mergeBudget -= rows * columns;
      spans.set(`${start.row}:${start.column}`, { rows, columns });
      for (let r = start.row; r < start.row + rows; r += 1) {
        for (let c = start.column; c < start.column + columns; c += 1) {
          if (r !== start.row || c !== start.column) covered.add(`${r}:${c}`);
        }
      }
    }

    let html = `<h2>${escapeHtml(name)}</h2>`;
    if (maxRow < 0) {
      html += '<p class="empty">—</p>';
    } else {
      html += '<table class="sheet">';
      for (let r = 0; r <= maxRow; r += 1) {
        html += '<tr>';
        for (let c = 0; c <= maxColumn; c += 1) {
          if (covered.has(`${r}:${c}`)) continue;
          const span = spans.get(`${r}:${c}`);
          const attributes =
            span === undefined
              ? ''
              : `${span.rows > 1 ? ` rowspan="${span.rows}"` : ''}${span.columns > 1 ? ` colspan="${span.columns}"` : ''}`;
          const value = grid.get(r)?.get(c) ?? '';
          const numeric = value !== '' && Number.isFinite(Number(value));
          // An empty cell still holds a no-break space: MuPDF draws a cell with no content
          // with no width and no border, which broke the sheet's grid.
          html += `<td${attributes}${numeric ? ' class="n"' : ''}>${value === '' ? '&#160;' : escapeHtml(value)}</td>`;
          if (built + html.length > MAX_WORKBOOK_HTML) throw tooMuchHtml(path, MAX_WORKBOOK_HTML);
        }
        html += '</tr>';
      }
      html += '</table>';
    }
    built += html.length;
    parts.push({ html, page: null });
  }
  if (parts.length === 0) {
    throw new ToolError('unsupported-format', {
      engine: 'model',
      path,
      engineMessage: 'the workbook has no sheets',
    });
  }
  const notes: OperationNote[] = [
    note('changed', 'op.note.convert.xlsxApproximate'),
    ...damageNotes(damaged),
  ];
  if (truncated > 0) {
    notes.push(
      note('lost', 'op.note.convert.xlsxTruncated', {
        rows: MAX_SHEET_ROWS,
        columns: MAX_SHEET_COLUMNS,
        cells: truncated,
      }),
    );
  }
  return { parts, title: await coreTitle(zip), notes };
}

/* ------------------------------------------------------------------ *
 * pptx
 * ------------------------------------------------------------------ */

interface SlideContext {
  readonly zip: JSZip;
  /** The converted file, for the error that names it. */
  readonly path: string;
  readonly rels: ReadonlyMap<string, Relationship>;
  skippedImages: number;
  linkedImages: number;
}

function runsHtml(paragraph: Element): string {
  let html = '';
  for (let index = 0; index < paragraph.childNodes.length; index += 1) {
    const node = paragraph.childNodes[index] as Element;
    if (node.nodeType !== 1) continue;
    if (node.localName === 'br') {
      html += '<br>';
      continue;
    }
    if (node.localName !== 'r' && node.localName !== 'fld') continue;
    const text = escapeHtml(child(node, 't')?.textContent ?? '');
    if (text === '') continue;
    const props = child(node, 'rPr');
    let piece = text;
    if (onOff(props, 'b')) piece = `<b>${piece}</b>`;
    if (onOff(props, 'i')) piece = `<i>${piece}</i>`;
    if ((attribute(props, 'u') ?? 'none') !== 'none') piece = `<u>${piece}</u>`;
    // `sz` is in hundredths of a point (ECMA-376 §21.1.2.3.9).
    const size = Number(attribute(props, 'sz') ?? Number.NaN) / 100;
    if (Number.isFinite(size) && size >= 4 && size <= 200)
      piece = `<span style="font-size:${size}pt">${piece}</span>`;
    html += piece;
  }
  return html;
}

function textBodyHtml(body: Element, heading: boolean): string {
  let html = '';
  let list = false;
  for (const paragraph of children(body, 'p')) {
    const content = runsHtml(paragraph);
    if (content === '') continue;
    const props = child(paragraph, 'pPr');
    const bullet = props !== null && (child(props, 'buChar') !== null || child(props, 'buAutoNum') !== null);
    if (heading) {
      html += `<h1>${content}</h1>`;
      continue;
    }
    if (bullet && !list) {
      html += '<ul>';
      list = true;
    } else if (!bullet && list) {
      html += '</ul>';
      list = false;
    }
    html += bullet ? `<li>${content}</li>` : `<p>${content}</p>`;
  }
  if (list) html += '</ul>';
  return html;
}

function tableHtml(table: Element, width: number | null): string {
  let html = width === null ? '<table>' : `<table style="width:${width.toFixed(1)}pt">`;
  for (const row of children(table, 'tr')) {
    html += '<tr>';
    for (const cell of children(row, 'tc')) {
      if (onOff(cell, 'hMerge') || onOff(cell, 'vMerge')) continue;
      const span = Number(attribute(cell, 'gridSpan') ?? 1);
      const rowSpan = Number(attribute(cell, 'rowSpan') ?? 1);
      const body = child(cell, 'txBody');
      html += `<td${span > 1 ? ` colspan="${span}"` : ''}${rowSpan > 1 ? ` rowspan="${rowSpan}"` : ''}>${body === null ? '' : textBodyHtml(body, false)}</td>`;
    }
    html += '</tr>';
  }
  return `${html}</table>`;
}

/**
 * The size a shape has on the slide: the `a:ext` of its own transform. A `p:graphicFrame` holds the
 * `p:xfrm` itself, a `p:pic` in its `p:spPr`. An `a:ext` further down (an extension list written
 * before the transform) is a different element.
 */
function slideExtent(shape: Element): Element | null {
  const transform =
    shape.localName === 'graphicFrame' ? child(shape, 'xfrm') : child(child(shape, 'spPr'), 'xfrm');
  return child(transform, 'ext');
}

/** The shapes of a tree in reading order: top to bottom, then left to right. */
function readingOrder(shapes: Element[]): Element[] {
  const position = (shape: Element): readonly [number, number] => {
    const offset = descendants(shape, 'off')[0];
    return [Number(offset?.getAttribute('y') ?? 0), Number(offset?.getAttribute('x') ?? 0)];
  };
  return shapes
    .map((shape, index) => ({ shape, index, at: position(shape) }))
    .sort((a, b) => a.at[0] - b.at[0] || a.at[1] - b.at[1] || a.index - b.index)
    .map((item) => item.shape);
}

async function shapeTreeHtml(tree: Element, context: SlideContext): Promise<string> {
  const shapes = Array.from(
    { length: tree.childNodes.length },
    (_value, index) => tree.childNodes[index] as Element,
  ).filter((node) => node.nodeType === 1 && ['sp', 'pic', 'graphicFrame', 'grpSp'].includes(node.localName));
  let html = '';
  for (const shape of readingOrder(shapes)) {
    if (html.length > MAX_SLIDE_HTML) throw tooMuchHtml(context.path, MAX_SLIDE_HTML);
    if (shape.localName === 'grpSp') {
      html += await shapeTreeHtml(shape, context);
      continue;
    }
    if (shape.localName === 'sp') {
      const body = child(shape, 'txBody');
      if (body === null) continue;
      const placeholder = descendants(shape, 'ph')[0]?.getAttribute('type') ?? '';
      html += textBodyHtml(body, placeholder === 'title' || placeholder === 'ctrTitle');
      continue;
    }
    if (shape.localName === 'graphicFrame') {
      const table = descendants(shape, 'tbl')[0];
      // The frame's width on the slide (`p:xfrm/a:ext/@cx`), so a table is as wide as drawn.
      const frameWidth = Number(slideExtent(shape)?.getAttribute('cx') ?? 0) / EMU_PER_POINT;
      if (table !== undefined) html += tableHtml(table, frameWidth > 0 ? frameWidth : null);
      continue;
    }
    // A picture: its size on the slide, its bytes from the slide's relationships.
    const blip = descendants(shape, 'blip')[0];
    const id =
      blip === undefined
        ? null
        : (relationshipAttribute(blip, 'embed') ?? relationshipAttribute(blip, 'link'));
    const target = context.rels.get(id ?? '');
    if (target?.external === true) {
      context.linkedImages += 1;
      continue;
    }
    const uri = target === undefined ? null : await imageDataUri(context.zip, target.target);
    if (uri === null) {
      context.skippedImages += 1;
      continue;
    }
    const extent = slideExtent(shape);
    const width = Number(extent?.getAttribute('cx') ?? 0) / EMU_PER_POINT;
    const height = Number(extent?.getAttribute('cy') ?? 0) / EMU_PER_POINT;
    html +=
      width > 0 && height > 0
        ? `<p><img src="${uri}" style="width:${width.toFixed(1)}pt;height:${height.toFixed(1)}pt"></p>`
        : `<p><img src="${uri}"></p>`;
  }
  return html;
}

export async function pptxToHtml(bytes: Uint8Array, path: string): Promise<OoxmlResult> {
  const zip = await openZip(bytes, path);
  const presentationText = await entryText(zip, 'ppt/presentation.xml');
  if (presentationText === null) {
    throw new ToolError('unsupported-format', {
      engine: 'model',
      path,
      engineMessage: 'no ppt/presentation.xml',
    });
  }
  const damaged = new Set<string>();
  const presentation = parseXml(presentationText, 'ppt/presentation.xml', damaged);
  const size = descendants(presentation, 'sldSz')[0];
  const page = {
    width: Number(attribute(size, 'cx') ?? 9144000) / EMU_PER_POINT,
    height: Number(attribute(size, 'cy') ?? 6858000) / EMU_PER_POINT,
  };
  const rels = await relationships(zip, 'ppt/presentation.xml');
  const parts: HtmlPart[] = [];
  let skippedImages = 0;
  let linkedImages = 0;
  for (const id of descendants(presentation, 'sldId')) {
    const target = rels.get(relationshipAttribute(id, 'id') ?? '')?.target;
    if (target === undefined) continue;
    const slideText = await entryText(zip, target);
    if (slideText === null) continue;
    const slide = parseXml(slideText, target, damaged);
    if (!onOff(slide.documentElement, 'show', true)) continue;
    requireRoomForPage(parts, path);
    const context: SlideContext = {
      zip,
      path,
      rels: await relationships(zip, target),
      skippedImages: 0,
      linkedImages: 0,
    };
    const tree = descendants(slide, 'spTree')[0];
    const html = tree === undefined ? '' : await shapeTreeHtml(tree, context);
    skippedImages += context.skippedImages;
    linkedImages += context.linkedImages;
    parts.push({ html: `<div class="slide">${html === '' ? '<p></p>' : html}</div>`, page });
  }
  if (parts.length === 0) {
    throw new ToolError('unsupported-format', {
      engine: 'model',
      path,
      engineMessage: 'the presentation has no slides',
    });
  }
  const notes: OperationNote[] = [
    note('changed', 'op.note.convert.pptxApproximate'),
    ...damageNotes(damaged),
    ...linkedImageNotes(linkedImages),
  ];
  if (skippedImages > 0) notes.push(note('lost', 'op.note.convert.imagesSkipped', { count: skippedImages }));
  return { parts, title: await coreTitle(zip), notes };
}
