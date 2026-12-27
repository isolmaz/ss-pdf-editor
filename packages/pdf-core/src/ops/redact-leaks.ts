/**
 * What a redaction run has to clean up that is not under a mark: the other places an attached
 * file lives in, and the places a redacted page keeps a second copy of its text.
 *
 * MuPDF's `applyRedactions` erases glyphs, images and line art. It does not touch any of these,
 * and the saved file would keep them:
 *
 *  - **Attachments.** `/Root /Names /EmbeddedFiles` is all that MuPDF's `deleteEmbeddedFile`
 *    clears, and it leaves an empty name tree behind and never touches `/AF`. A file attached by this editor is also listed in `/Root /AF`; a file can be listed in
 *    the `/AF` of any other object too (a page, an annotation, a structure element, an image, a
 *    form), and a `/FileAttachment` annotation carries its own file specification.
 *    `purgeAttachments` takes every attached file out of all of them, with the file
 *    specifications and the embedded-file streams (`fileSpecObjects` of `attachments-write.ts`).
 *  - **Thumbnails.** A page's `/Thumb` is a picture of the page as it was.
 *  - **Private data.** The `/PieceInfo` of a page or a form is what the application that drew it keeps
 *    to edit it again, often the whole text, and its `/Metadata` packet can quote it.
 *  - **Tag text.** A structure element's `/Alt` and `/ActualText` (and its `/E` expansion), and
 *    the same entries in the property dictionary of a marked-content sequence in the page's
 *    content stream (`/Span <</ActualText (…)>> BDC`) are the page's words spelled a second time,
 *    for a reader that follows the tags. `scrubRedactedPages` removes them from the pages that
 *    carried a mark — and only from those: an element belongs to a page when its `/Pg` or one of
 *    its content references (`/MCR`, `/OBJR`) names it, or when the page's `/ParentTree` entry
 *    lists it. The describing text of its attributes (a table's `/Summary`) goes with them. The
 *    scope is the page, not the rectangle: which marked-content sequence sat under a mark is not
 *    something the tags say. The page's `/Properties` and the forms in its resources
 *    are scrubbed whole, used or not, and never in place: a form or a property dictionary can be
 *    shared with pages that carried no mark, so the page gets a copy (and a copy of its resources
 *    that points at it) and the other pages keep the original.
 *
 * It also looks outside the pages: an original that a mark replaced is dropped where nothing draws it
 * (`dropErasedOriginals`), and the erased words are counted in bookmarks, link targets, page labels,
 * articles, properties, the metadata packet and comments (`copiesOf`), which the run reports and leaves
 * to the user.
 *
 * It also answers one question it cannot fix (`paintResourcesShowText`): whether a tiling pattern or
 * a soft-mask group among a page's resources shows text. Those are content streams of their own
 * that `applyRedactions` never edits, so the text stays in the file after the paint operation
 * under a mark is gone.
 */

import type { PDFDocument, PDFObject } from 'mupdf';
import { pageContentParts, readName } from '../engines/mupdf-write';
import { readInstructions } from './accessibility';
import { fileSpecObjects, isEmptyDictionary, objectNumber } from './attachments-write';
import { scanMarkedContent } from './marked-content';
import { decodeEntities } from './metadata';
import { finishSweep, newTally, sweepWhere } from './redact-annots';
import { deref, dictionaryUnder, forEachDictionary } from './sanitize-graph';

/** The entries that carry a second copy of a page's text. */
const TEXT_KEYS: ReadonlySet<string> = new Set(['Alt', 'ActualText', 'E']);

/** The attributes of a structure element that describe the content in words; `/P` holds user properties. */
const ATTRIBUTE_TEXT_KEYS: ReadonlySet<string> = new Set(['Summary', 'Short', 'Desc', 'Phoneme', 'P']);

/** The entries that list associated files: on any object, and in the properties of marked content. */
const ASSOCIATED_FILE_KEYS = ['AF', 'MCAF'] as const;

/** The entries of an array value, a single value as a one-entry list, nothing for a missing key. */
function entriesOf(value: PDFObject): PDFObject[] {
  if (value.isNull()) return [];
  const array = deref(value);
  if (array?.isArray() !== true) return [value];
  const entries: PDFObject[] = [];
  for (let index = 0; index < array.length; index += 1) entries.push(array.get(index));
  return entries;
}

interface Reached {
  /** The reference (or direct value) the dictionary was reached by. */
  readonly entry: PDFObject;
  readonly node: PDFObject;
}

/**
 * Every dictionary reachable from `start` through `childrenOf`, each indirect one once: a node
 * listed under two parents, or a cycle, is not walked twice. Iterative, so a deep tree costs
 * memory and not stack.
 */
function reachable(
  start: readonly PDFObject[],
  childrenOf: (node: PDFObject) => readonly PDFObject[],
): Reached[] {
  const reached: Reached[] = [];
  const seen = new Set<number>();
  const stack = [...start];
  while (stack.length > 0) {
    const entry = stack.pop() as PDFObject;
    const number = objectNumber(entry);
    if (number !== null) {
      if (seen.has(number)) continue;
      seen.add(number);
    }
    const node = deref(entry);
    if (node?.isDictionary() !== true) continue;
    reached.push({ entry, node });
    for (const child of childrenOf(node)) stack.push(child);
  }
  return reached;
}

/**
 * Discard one file specification and the streams behind it, and say whether it counts as one more
 * removed attachment: it does when something is there and no earlier call — the same file reached
 * another way — has counted it already. A direct dictionary is its own file each time.
 */
function discardCounted(doc: PDFDocument, spec: PDFObject, counted: Set<number>): number {
  const number = objectNumber(spec);
  const fresh = deref(spec) !== null && (number === null || !counted.has(number));
  // `/EF /F` and `/EF /UF` are normally the same stream: the numbers come as a set.
  for (const object of fileSpecObjects(spec)) doc.deleteObject(object);
  if (number !== null) counted.add(number);
  return fresh ? 1 : 0;
}

/**
 * The "clean attachments" step: the attached files of these places go — the embedded-file name
 * tree (a `/Kids` tree too), every list of associated files on any object (the catalog, a page, an
 * annotation, a structure element, a form field, an image, a form, marked content), and every
 * file-attachment annotation on every page with
 * its popup and replies — together with the file specifications and embedded-file streams behind
 * them. The name tree leaves the catalog, and with it the `/Names` dictionary when nothing else is
 * in it, and the portfolio view (`/Collection`), which names and describes the files once more.
 *
 * Returns how many attachments went: a file reachable by more than one way counts once, and a
 * reference to a file that is not there not at all, so a document without attachments answers 0.
 */
export function purgeAttachments(doc: PDFDocument): number {
  const root = doc.getTrailer().get('Root');
  const counted = new Set<number>();
  let removed = 0;

  const names = deref(root.get('Names'));
  if (names?.isDictionary() === true) {
    for (const { node } of reachable([names.get('EmbeddedFiles')], (tree) => entriesOf(tree.get('Kids')))) {
      // `(key, file specification)` pairs: the specifications stand at the odd positions.
      const pairs = entriesOf(node.get('Names'));
      for (let index = 1; index < pairs.length; index += 2) {
        removed += discardCounted(doc, pairs[index] as PDFObject, counted);
      }
    }
    names.delete('EmbeddedFiles');
    if (isEmptyDictionary(names)) root.delete('Names');
  }
  root.delete('Collection');

  const pages = Array.from({ length: doc.countPages() }, (_, index) => doc.findPage(index));
  // The selector reads each annotation's `/FS` before the sweep deletes the annotation.
  const swept = newTally();
  const specs: PDFObject[] = [];
  for (const page of pages) {
    sweepWhere(
      page,
      (annotation) => {
        if (annotation.subtype !== 'FileAttachment') return false;
        specs.push(annotation.dict.get('FS'));
        return true;
      },
      swept,
    );
  }
  for (const spec of specs) removed += discardCounted(doc, spec, counted);
  finishSweep(doc, swept);

  const lists: { readonly owner: PDFObject; readonly key: string }[] = [];
  forEachDictionary(doc, (owner) => {
    for (const key of ASSOCIATED_FILE_KEYS) if (!owner.get(key).isNull()) lists.push({ owner, key });
  });
  for (const { owner, key } of lists) {
    for (const spec of entriesOf(owner.get(key))) removed += discardCounted(doc, spec, counted);
    owner.delete(key);
  }
  return removed;
}

/** The annotation dictionaries `pages` list; an entry that is no dictionary is not one. */
function annotationsOf(pages: readonly PDFObject[]): PDFObject[] {
  const annotations: PDFObject[] = [];
  for (const page of pages) {
    for (const entry of entriesOf(page.get('Annots'))) {
      const annotation = deref(entry);
      if (annotation?.isDictionary() === true) annotations.push(annotation);
    }
  }
  return annotations;
}

/** `/MCR` and `/OBJR` dictionaries: references to content, as opposed to child structure elements. */
function isContentReference(dictionary: PDFObject): boolean {
  const type = readName(dictionary.get('Type'));
  return type === 'MCR' || type === 'OBJR';
}

/**
 * The structure elements `/ParentTree` lists for the pages' marked content (`/StructParents`, an
 * array indexed by MCID) and for their annotations (`/StructParent`, one element), by object number.
 */
function parentTreeElements(root: PDFObject, pages: readonly PDFObject[]): Set<number> {
  const keys = new Set<number>();
  const want = (value: PDFObject | undefined): void => {
    if (value?.isNumber() === true) keys.add(value.asNumber());
  };
  for (const page of pages) {
    want(page.get('StructParents'));
    for (const annotation of entriesOf(page.get('Annots'))) want(deref(annotation)?.get('StructParent'));
  }

  const found = new Set<number>();
  for (const { node } of reachable([root.get('ParentTree')], (tree) => entriesOf(tree.get('Kids')))) {
    const nums = entriesOf(node.get('Nums'));
    for (let index = 0; index + 1 < nums.length; index += 2) {
      const key = nums[index] as PDFObject;
      if (!key.isNumber() || !keys.has(key.asNumber())) continue;
      for (const element of entriesOf(nums[index + 1] as PDFObject)) {
        const number = objectNumber(element);
        if (number !== null) found.add(number);
      }
    }
  }
  return found;
}

/**
 * `/Alt`, `/ActualText`, `/E` and the describing text of the attributes out of every structure element
 * that belongs to one of `pages`.
 * Returns how many entries went.
 */
function scrubStructure(
  doc: PDFDocument,
  pages: readonly PDFObject[],
  pageNumbers: ReadonlySet<number>,
): number {
  const root = deref(doc.getTrailer().get('Root').get('StructTreeRoot'));
  if (root?.isDictionary() !== true) return 0;

  const listed = parentTreeElements(root, pages);
  const onRedactedPage = (reference: PDFObject): boolean =>
    reference.isIndirect() && pageNumbers.has(reference.asIndirect());

  let removed = 0;
  const elements = reachable(entriesOf(root.get('K')), (node) => entriesOf(node.get('K')));
  for (const { entry, node: element } of elements) {
    if (isContentReference(element)) continue;
    const cited = entriesOf(element.get('K')).some((kid) => {
      const reference = deref(kid);
      return reference !== null && isContentReference(reference) && onRedactedPage(reference.get('Pg'));
    });
    const belongs =
      (entry.isIndirect() && listed.has(entry.asIndirect())) || onRedactedPage(element.get('Pg')) || cited;
    if (!belongs) continue;
    for (const key of TEXT_KEYS) {
      if (element.get(key).isNull()) continue;
      element.delete(key);
      removed += 1;
    }
    removed += scrubAttributes(doc, element);
  }
  return removed;
}

/**
 * The describing text out of an element's attributes (`/A`: a dictionary, or an array of them with
 * revision numbers in between). Other elements can share an attribute dictionary, so this one gets
 * copies.
 */
function scrubAttributes(doc: PDFDocument, element: PDFObject): number {
  let removed = 0;
  const attributes = doc.newArray();
  for (const entry of entriesOf(element.get('A'))) {
    if (deref(entry)?.isDictionary() !== true) {
      attributes.push(entry);
      continue;
    }
    const copy = doc.newDictionary();
    entry.forEach((value, key) => {
      if (ATTRIBUTE_TEXT_KEYS.has(String(key))) removed += 1;
      else copy.put(key, value);
    });
    attributes.push(copy);
  }
  if (removed > 0) element.put('A', attributes);
  return removed;
}

/** What scrubbing a resource dictionary or a form came to: the copy to use instead (`null` when nothing changed) and the entries removed. */
interface Scrubbed {
  readonly copy: PDFObject | null;
  readonly removed: number;
}

const NOTHING: Scrubbed = { copy: null, removed: 0 };

/** What one run over the marked pages keeps. */
interface ScrubRun {
  /** Forms already looked at, by object number: pages that draw the same form share its copy. */
  readonly forms: Map<number, Scrubbed>;
  /** Metadata packets and private data taken off pages and forms. */
  privateData: number;
}

/** The entries that hold an XMP packet or an application's private data, in any dictionary. */
export const EMBEDDED_METADATA_KEYS = ['Metadata', 'PieceInfo'] as const;

/** The groups of a resource dictionary that carry marked-content text or forms. */
const SWAPPED_GROUPS = ['Properties', 'XObject'] as const;

/** The entries of `/Form` streams that describe the old encoding of the content, not the content. */
const REENCODED_KEYS: ReadonlySet<string> = new Set(['Filter', 'DecodeParms', 'Length']);

/**
 * The property dictionaries and the form XObjects of `resources`, scrubbed: a copy of `resources`
 * whose `/Properties` and `/XObject` groups point at the cleaned copies, or `NOTHING` when no
 * dictionary or form in it had text to remove. Neither the resources nor anything in them is
 * edited. Every entry is read, used by the content or not.
 */
function scrubResources(doc: PDFDocument, resources: PDFObject, run: ScrubRun): Scrubbed {
  const swaps = {
    Properties: new Map<string | number, PDFObject>(),
    XObject: new Map<string | number, PDFObject>(),
  };
  let removed = 0;

  deref(resources.get('Properties'))?.forEach((value, name) => {
    const copy = doc.newDictionary();
    let hits = 0;
    deref(value)?.forEach((entry, key) => {
      if (TEXT_KEYS.has(String(key))) hits += 1;
      else copy.put(key, entry);
    });
    if (hits === 0) return;
    swaps.Properties.set(name, copy);
    removed += hits;
  });
  deref(resources.get('XObject'))?.forEach((value, name) => {
    const form = scrubForm(doc, value, run);
    removed += form.removed;
    if (form.copy !== null) swaps.XObject.set(name, form.copy);
  });
  if (swaps.Properties.size === 0 && swaps.XObject.size === 0) return NOTHING;

  const own = doc.newDictionary();
  resources.forEach((value, key) => {
    own.put(key, value);
  });
  for (const group of SWAPPED_GROUPS) {
    const replaced = swaps[group];
    if (replaced.size === 0) continue;
    const copy = doc.newDictionary();
    deref(resources.get(group))?.forEach((value, name) => {
      copy.put(name, replaced.get(name) ?? value);
    });
    own.put(group, copy);
  }
  return { copy: own, removed };
}

/**
 * One form XObject: its content's marked-content text entries, and the property dictionaries and
 * forms in its own resources. When anything changes the result is a **new** stream — the form's
 * dictionary minus what described the old encoding, with a resource dictionary that points at the
 * cleaned copies — and the original is untouched. A reference that is no stream, a stream that is
 * no form (an image) and a form without text give `NOTHING`.
 */
function scrubForm(doc: PDFDocument, entry: PDFObject, run: ScrubRun): Scrubbed {
  if (!entry.isStream()) return NOTHING;
  const number = entry.asIndirect();
  const known = run.forms.get(number);
  if (known !== undefined) return { copy: known.copy, removed: 0 };
  // Until it is done a form stands for "nothing", so a form that draws itself ends the walk.
  run.forms.set(number, NOTHING);
  // Never `entry.resolve()`: the save then writes the stream as a bare dictionary (`sanitize-graph.ts`).
  if (readName(entry.get('Subtype')) !== 'Form') return NOTHING;

  const scan = scanMarkedContent(streamBytes(entry), TEXT_KEYS);
  const resources = deref(entry.get('Resources'));
  const inner = resources?.isDictionary() === true ? scrubResources(doc, resources, run) : NOTHING;
  const embedded = EMBEDDED_METADATA_KEYS.filter((key) => !entry.get(key).isNull());
  if (scan.removed === 0 && inner.copy === null && embedded.length === 0) return NOTHING;
  run.privateData += embedded.length;

  const dictionary = doc.newDictionary();
  entry.forEach((value, key) => {
    const name = String(key);
    if (!REENCODED_KEYS.has(name) && !embedded.some((gone) => gone === name)) dictionary.put(key, value);
  });
  if (inner.copy !== null) dictionary.put('Resources', inner.copy);
  const result = { copy: doc.addStream(scan.bytes, dictionary), removed: scan.removed + inner.removed };
  run.forms.set(number, result);
  return result;
}

/** The content streams one after another, a line feed between them as a reader joins them. */
export function joinStreams(parts: readonly Uint8Array[]): Uint8Array {
  const joined = new Uint8Array(parts.reduce((sum, part) => sum + part.length + 1, 0));
  let at = 0;
  for (const part of parts) {
    joined.set(part, at);
    joined[at + part.length] = 0x0a;
    at += part.length + 1;
  }
  return joined;
}

/**
 * The page's content streams without the text entries of their marked-content property
 * dictionaries, written as one new stream (the page's own streams may be shared with other
 * pages, so none is edited in place), and its resources scrubbed (`scrubResources`) the same way,
 * as a copy. A page without readable content keeps what it has. Returns how many entries went.
 */
function scrubPage(doc: PDFDocument, page: PDFObject, run: ScrubRun): number {
  const parts = pageContentParts(page);
  const scans = (Array.isArray(parts) ? parts : []).map((part) => scanMarkedContent(part, TEXT_KEYS));
  const removed = scans.reduce((sum, scan) => sum + scan.removed, 0);
  if (removed > 0) page.put('Contents', doc.addStream(joinStreams(scans.map((scan) => scan.bytes)), {}));

  const resources = deref(page.getInheritable('Resources'));
  const inner = resources?.isDictionary() === true ? scrubResources(doc, resources, run) : NOTHING;
  if (inner.copy !== null) page.put('Resources', inner.copy);
  for (const key of EMBEDDED_METADATA_KEYS) {
    if (page.get(key).isNull()) continue;
    page.delete(key);
    run.privateData += 1;
  }
  return removed + inner.removed;
}

/**
 * What a page that carried a mark keeps outside the erased content: its thumbnail goes, and the
 * tag text (structure elements, marked-content properties, forms — see the file comment) with it, and
 * the metadata packets and private data of the page and its forms. Returns how many tag text entries
 * were removed, and how many of the others.
 */
export function scrubRedactedPages(
  doc: PDFDocument,
  pageIndices: readonly number[],
): { readonly tagText: number; readonly privateData: number } {
  const pages = pageIndices.map((index) => doc.findPage(index));
  let removed = scrubStructure(doc, pages, new Set(pages.map((page) => page.asIndirect())));
  const run: ScrubRun = { forms: new Map(), privateData: 0 };
  for (const page of pages) {
    page.delete('Thumb');
    removed += scrubPage(doc, page, run);
  }
  return { tagText: removed, privateData: run.privateData };
}

/** The decoded bytes of a stream. */
export function streamBytes(stream: PDFObject): Uint8Array {
  const buffer = stream.readStream();
  try {
    return new Uint8Array(buffer.asUint8Array());
  } finally {
    buffer.destroy();
  }
}

/**
 * What a page draws, as one stream. An entry of `/Contents` that is no stream is passed over, as MuPDF
 * and other readers do.
 */
export function pageContent(page: PDFObject): Uint8Array {
  const contents = page.get('Contents');
  const entries = contents.isStream() ? [contents] : entriesOf(contents);
  return joinStreams(entries.filter((entry) => entry.isStream()).map(streamBytes));
}

/** The content of a form, a pattern or a page; `null` when it cannot be read, and for anything else. */
function contentOf(owner: PDFObject): Uint8Array | null {
  if (owner.isStream()) return streamBytes(owner);
  if (readName(owner.get('Type')) !== 'Page') return null;
  const parts = pageContentParts(owner);
  return parts === 'unreadable' ? null : joinStreams(parts ?? []);
}

/**
 * The object numbers of the images and forms that a page, a form or a pattern draws, through the forms
 * it draws them in; `null` when some of the content on the way cannot be read.
 * `content` is what the owner draws; left out, a page with an entry in it that is no stream counts as unread.
 */
export function drawnObjects(owner: PDFObject, content = contentOf(owner)): Set<number> | null {
  const drawn = new Set<number>();
  const visit = (source: Uint8Array | null, resources: PDFObject | null): boolean => {
    const instructions = source === null ? null : readInstructions(source);
    if (instructions === null) return false;
    const objects = dictionaryUnder(resources, 'XObject');
    return instructions.every(({ operator, operands }) => {
      const operand = operands[0];
      if (operator !== 'Do' || operand?.kind !== 'name') return true;
      const entry = objects?.get(operand.name);
      if (entry?.isStream() !== true || drawn.has(entry.asIndirect())) return true;
      drawn.add(entry.asIndirect());
      // A form without resources of its own draws with those around it.
      return (
        readName(entry.get('Subtype')) !== 'Form' ||
        visit(streamBytes(entry), dictionaryUnder(entry, 'Resources') ?? resources)
      );
    });
  };
  return visit(content, deref(owner.getInheritable('Resources'))) ? drawn : null;
}

/**
 * Pages often share one resource dictionary that lists the images of all of them. Once a mark has
 * replaced an image on its page (`erased`: the originals), the dictionary of a page that never draws
 * it would still keep the original, whole, in the file. Every page and form whose resources list an
 * original it does not draw gets resources without it; one that draws it keeps it, for it is shown there.
 */
export function dropErasedOriginals(doc: PDFDocument, erased: ReadonlySet<number>): void {
  if (erased.size === 0) return;
  const listsErased = (resources: PDFObject | null): boolean => {
    let found = false;
    dictionaryUnder(resources, 'XObject')?.forEach((entry) => {
      found ||= erased.has(objectNumber(entry) ?? -1);
    });
    return found;
  };

  // Resources a node of the page tree hands down go to the pages, each of which draws something else.
  const nodes = new Set<PDFObject>();
  for (const page of Array.from({ length: doc.countPages() }, (_, index) => doc.findPage(index))) {
    if (!page.get('Resources').isNull() || page.getInheritable('Resources').isNull()) continue;
    let node = page.get('Parent');
    while (node.get('Resources').isNull()) node = node.get('Parent');
    if (!listsErased(dictionaryUnder(node, 'Resources'))) continue;
    page.put('Resources', node.get('Resources'));
    nodes.add(node);
  }
  for (const node of nodes) node.delete('Resources');

  const owners: PDFObject[] = [];
  forEachDictionary(doc, (owner) => {
    if (listsErased(dictionaryUnder(owner, 'Resources'))) owners.push(owner);
  });
  for (const owner of owners) {
    const drawn = drawnObjects(owner);
    if (drawn === null) continue;
    const resources = dictionaryUnder(owner, 'Resources') as PDFObject;
    const objects = doc.newDictionary();
    dictionaryUnder(resources, 'XObject')?.forEach((entry, name) => {
      const number = objectNumber(entry);
      if (number === null || !erased.has(number) || drawn.has(number)) objects.put(name, entry);
    });
    const own = doc.newDictionary();
    resources.forEach((value, key) => {
      own.put(key, value);
    });
    own.put('XObject', objects);
    owner.put('Resources', own);
  }
}

/** Where a document can repeat a page's words outside the pages. */
export const COPY_PLACES = [
  'bookmarks',
  'destinations',
  'labels',
  'articles',
  'properties',
  'comments',
  'tags',
] as const;

export type CopyPlace = (typeof COPY_PLACES)[number];

/**
 * How many texts outside the page content still contain one of the erased `words`: bookmark titles,
 * the names of link targets, page-label prefixes, article properties, document properties (the metadata
 * packet counts as one), the
 * comments and form fields on the pages, and the structure elements whose title, tag text or
 * attributes repeat one (those of the marked pages are scrubbed before). Redaction erases what lies
 * under a mark; these are the user's to change, so they are counted by place for the report.
 */
export function copiesOf(doc: PDFDocument, words: ReadonlySet<string>): Readonly<Record<CopyPlace, number>> {
  const counts = {
    bookmarks: 0,
    destinations: 0,
    labels: 0,
    articles: 0,
    properties: 0,
    comments: 0,
    tags: 0,
  };
  const erased = [...words];
  if (erased.length === 0) return counts;
  const lookAt = (place: CopyPlace, text: string): void => {
    if (erased.some((word) => text.includes(word))) counts[place] += 1;
  };
  const textOf = (value: PDFObject): string => {
    const text = deref(value);
    return text?.isString() === true ? text.asString() : '';
  };
  const look = (place: CopyPlace, value: PDFObject): void => lookAt(place, textOf(value));
  const lookIn = (place: CopyPlace, dictionary: PDFObject | null): void => {
    dictionary?.forEach((value) => {
      look(place, value);
    });
  };
  const root = doc.getTrailer().get('Root');
  const kids = (node: PDFObject): PDFObject[] => entriesOf(node.get('Kids'));

  const outline = reachable([root.get('Outlines')], (item) => [item.get('First'), item.get('Next')]);
  for (const { node } of outline) look('bookmarks', node.get('Title'));

  const targets = dictionaryUnder(dictionaryUnder(root, 'Names'), 'Dests');
  for (const { node } of targets === null ? [] : reachable([targets], kids)) {
    entriesOf(node.get('Names')).forEach((entry, index) => {
      if (index % 2 === 0) look('destinations', entry);
    });
  }
  dictionaryUnder(root, 'Dests')?.forEach((_target, name) => {
    lookAt('destinations', String(name));
  });

  for (const { node } of reachable([root.get('PageLabels')], kids)) {
    for (const range of entriesOf(node.get('Nums'))) {
      if (!range.isNumber()) look('labels', range.get('P'));
    }
  }
  for (const thread of entriesOf(root.get('Threads')))
    lookIn('articles', dictionaryUnder(deref(thread), 'I'));
  lookIn('properties', dictionaryUnder(doc.getTrailer(), 'Info'));
  const packet = root.get('Metadata');
  if (packet.isStream()) lookAt('properties', decodeEntities(new TextDecoder().decode(streamBytes(packet))));
  const pages = Array.from({ length: doc.countPages() }, (_, index) => doc.findPage(index));
  for (const annotation of annotationsOf(pages)) lookIn('comments', annotation);

  const tree = dictionaryUnder(root, 'StructTreeRoot');
  const elements =
    tree === null ? [] : reachable(entriesOf(tree.get('K')), (node) => entriesOf(node.get('K')));
  for (const { node } of elements) {
    const texts = ['T', ...TEXT_KEYS].map((key) => textOf(node.get(key)));
    for (const attributes of entriesOf(node.get('A'))) {
      if (deref(attributes)?.isDictionary() !== true) continue;
      attributes.forEach((value) => {
        texts.push(textOf(value));
      });
      // User properties: a list of dictionaries with a name, a value and its spelling.
      for (const property of entriesOf(attributes.get('P'))) {
        if (deref(property)?.isDictionary() !== true) continue;
        property.forEach((value) => {
          texts.push(textOf(value));
        });
      }
    }
    // One element is one place to change; the line break keeps two texts from forming a word.
    lookAt('tags', texts.join('\n'));
  }
  return counts;
}

/** The operators that show text. */
const SHOW_TEXT: ReadonlySet<string> = new Set(['Tj', 'TJ', "'", '"']);

/**
 * A stream a resource dictionary paints through. `showsText` is true for the ones `applyRedactions`
 * does not edit (a tiling pattern, a soft-mask group, and a form either of them draws); a form the
 * page draws itself is only walked through, for the resources of its own.
 */
interface PaintStream {
  readonly entry: PDFObject;
  readonly showsText: boolean;
}

/** `unedited`: the resources belong to a stream the engine does not edit, so neither are its forms. */
function paintStreams(resources: PDFObject | null, unedited: boolean): PaintStream[] {
  const streams: PaintStream[] = [];
  if (resources?.isDictionary() !== true) return streams;
  deref(resources.get('Pattern'))?.forEach((entry) => {
    streams.push({ entry, showsText: true });
  });
  deref(resources.get('XObject'))?.forEach((entry) => {
    const subtype = entry.get('Subtype');
    streams.push({ entry, showsText: unedited && subtype.isName() && subtype.asName() === 'Form' });
  });
  deref(resources.get('ExtGState'))?.forEach((state) => {
    const mask = deref(deref(state)?.get('SMask'));
    if (mask?.isDictionary() === true) streams.push({ entry: mask.get('G'), showsText: true });
  });
  return streams;
}

/** Whether a content stream shows text; one this reader cannot delimit may hold text it cannot see. */
function streamShowsText(stream: PDFObject): boolean {
  const instructions = readInstructions(streamBytes(stream));
  return instructions === null || instructions.some((instruction) => SHOW_TEXT.has(instruction.operator));
}

/**
 * Whether a tiling pattern or the group of a soft mask that `page`'s resources reach shows text,
 * through the resources of the forms, patterns and groups on the way too. Redaction removes what
 * the engine paints under a mark and does not edit these streams, so their text is still in the
 * file when it is done; a page for which this is true cannot be reported as redacted.
 */
export function paintResourcesShowText(page: PDFObject): boolean {
  const seen = new Set<string>();
  const pending = paintStreams(deref(page.getInheritable('Resources')), false);
  while (pending.length > 0) {
    const { entry, showsText } = pending.pop() as PaintStream;
    if (!entry.isStream()) continue;
    const key = `${entry.asIndirect()}/${showsText}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (showsText && streamShowsText(entry)) return true;
    pending.push(...paintStreams(deref(entry.get('Resources')), showsText));
  }
  return false;
}
