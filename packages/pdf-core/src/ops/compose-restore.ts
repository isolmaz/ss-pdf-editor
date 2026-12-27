/**
 * What pdf.js `extractPages` leaves out of a composed file or gets wrong in it, put right on
 * MuPDF's object model from the source documents:
 *
 *  - **Layers.** The engine copies the layer references of a page but not `/OCProperties`, so
 *    every layer shows. The layer settings are grafted, and the pages point at the grafted
 *    layers again.
 *  - **Document settings.** The catalog is built from nothing; the entries that hold for the
 *    whole document are grafted, and what cannot be is reported.
 *  - **Tags.** The engine numbers `/StructParents` while it follows links into other pages, so
 *    a page can end up with another page's tags. The structure elements themselves name the
 *    right page: the numbering is written again from them.
 *
 * Every walk below visits an object once: a damaged or hostile file may lead back to itself.
 * Fields of one name are joined in `compose-fields.ts`.
 */

import type { PDFDocument, PDFObject } from 'mupdf';
import { arrayIn, dictionaryIn, readName, resolved } from '../engines/mupdf-write';
import { type OperationContext, throwIfAborted } from './types';

/** Where one page of a source document lands in the composed file. */
export interface PlacedPage {
  /** 0-based page of the source document. */
  readonly page: number;
  /** 0-based page of the composed file. */
  readonly position: number;
}

/** Let the page answer the user, then stop if the operation was cancelled meanwhile. */
export async function nextTurn(context: OperationContext): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  throwIfAborted(context.signal);
}

const catalogOf = (doc: PDFDocument): PDFObject => doc.getTrailer().get('Root');

/** The entries of an array, `[]` for anything else. */
export function entriesOf(value: PDFObject | null): PDFObject[] {
  const array = resolved(value);
  if (array?.isArray() !== true) return [];
  return Array.from({ length: array.length }, (_unused, index) => array.get(index));
}

// ---------------------------------------------------------------------------
// layers
// ---------------------------------------------------------------------------

/** Pages handled between two turns of the event loop. */
const PAGES_PER_TURN = 16;

/** Objects handled between two turns of the event loop. */
const OBJECTS_PER_TURN = 1000;

/** Entries that lead out of what a page draws, or into data that names no layer. */
const NOT_DRAWN = new Set([
  'Parent',
  'P',
  'Popup',
  'IRT',
  'Dest',
  'A',
  'AA',
  'PA',
  'Contents',
  'ColorSpace',
  'Shading',
  'Function',
  'Encoding',
  'FontDescriptor',
  'DescendantFonts',
  'Widths',
  'Metadata',
  'PieceInfo',
]);

/** Whether two annotations are the same one: the engine keeps their order but leaves some links out. */
function isSameAnnotation(source: PDFObject, composed: PDFObject): boolean {
  return ['Subtype', 'Rect'].every((key) => String(source.get(key)) === String(composed.get(key)));
}

/**
 * Give the composed file the layers of `source` with their visibility, and point its pages at
 * them. A second document's layers join the ones already there, each as visible as it was.
 */
export async function restoreLayers(
  out: PDFDocument,
  outPages: readonly PDFObject[],
  source: PDFDocument,
  sourcePages: readonly PDFObject[],
  placed: readonly PlacedPage[],
  context: OperationContext,
): Promise<boolean> {
  const properties = catalogOf(source).get('OCProperties');
  const layers = new Set(
    entriesOf(resolved(properties)?.get('OCGs') ?? null).map((layer) => layer.asIndirect()),
  );
  if (layers.size === 0) return false;

  const graft = out.newGraftMap();
  const visited = new Set<number>();
  // The engine's copy of an object has the keys and the order of the original, so both are
  // walked in step and a layer reference is replaced where the original has one.
  const follow = async (start: PDFObject, startHolder: PDFObject, startKey: string | number) => {
    const pending = [{ from: start, holder: startHolder, key: startKey }];
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      const { from, holder, key } = next;
      const to = holder.get(key);
      if (from.isNull() || to.isNull()) continue;
      if (from.isIndirect() && layers.has(from.asIndirect())) {
        holder.put(key, graft.graftObject(from));
        continue;
      }
      if (to.isIndirect()) {
        if (visited.has(to.asIndirect())) continue;
        visited.add(to.asIndirect());
        if (visited.size % OBJECTS_PER_TURN === 0) await nextTurn(context);
      }
      if (from.isArray()) {
        for (const [index, entry] of entriesOf(from).entries()) {
          pending.push({ from: entry, holder: to, key: index });
        }
      } else if (from.isDictionary()) {
        from.forEach((value, name) => {
          if (!NOT_DRAWN.has(String(name))) pending.push({ from: value, holder: to, key: name });
        });
      }
    }
  };
  for (const [turn, { page, position }] of placed.entries()) {
    if (turn % PAGES_PER_TURN === 0) await nextTurn(context);
    const from = sourcePages[page] as PDFObject;
    const to = outPages[position] as PDFObject;
    await follow(from.getInheritable('Resources'), to, 'Resources');
    const composed = entriesOf(to.get('Annots'));
    let next = 0;
    for (const annotation of entriesOf(from.get('Annots'))) {
      const at = composed.findIndex((entry, index) => index >= next && isSameAnnotation(annotation, entry));
      if (at < 0) continue;
      next = at + 1;
      await follow(annotation, to.get('Annots'), at);
    }
  }

  const grafted = graft.graftObject(properties);
  const present = resolved(catalogOf(out).get('OCProperties'));
  if (present === null) catalogOf(out).put('OCProperties', grafted);
  else joinLayers(out, present, grafted);
  return true;
}

/** Add the layers of `added` to `present`; a layer keeps the visibility its own settings gave it. */
function joinLayers(out: PDFDocument, present: PDFObject, added: PDFObject): void {
  const settings = dictionaryIn(out, present, 'D');
  const own = dictionaryIn(out, added, 'D');
  const hidesByDefault = (config: PDFObject) => readName(config.get('BaseState')) === 'OFF';
  const exceptions = new Set(
    entriesOf(own.get(hidesByDefault(own) ? 'ON' : 'OFF')).map((layer) => layer.asIndirect()),
  );
  for (const layer of entriesOf(added.get('OCGs'))) {
    arrayIn(out, present, 'OCGs').push(layer);
    const visible = hidesByDefault(own) === exceptions.has(layer.asIndirect());
    if (visible === hidesByDefault(settings)) arrayIn(out, settings, visible ? 'ON' : 'OFF').push(layer);
  }
  for (const key of ['Order', 'Locked', 'RBGroups', 'AS']) {
    for (const entry of entriesOf(own.get(key))) arrayIn(out, settings, key).push(entry);
  }
}

// ---------------------------------------------------------------------------
// document settings
// ---------------------------------------------------------------------------

/** Catalog entries that hold for the document whatever its pages are, and name no page. */
const DOCUMENT_ENTRIES = [
  'Lang',
  'MarkInfo',
  'ViewerPreferences',
  'PageMode',
  'PageLayout',
  'OutputIntents',
  'Metadata',
  'URI',
  'Extensions',
];

/**
 * Entries the composed file has a counterpart of: the engine's own, or one restored here.
 * MuPDF writes an `/Info` of its own into the catalogs it creates.
 */
const REBUILT_ENTRIES = new Set([
  ...DOCUMENT_ENTRIES,
  'Type',
  'Info',
  'Version',
  'Pages',
  'PageLabels',
  'Outlines',
  'StructTreeRoot',
  'AcroForm',
  'OCProperties',
  'Names',
  'Dests',
  'OpenAction',
  'AF',
]);

export interface RestoredSettings {
  readonly changed: boolean;
  /** Whether the document had a setting the composed file cannot keep. */
  readonly lost: boolean;
  /** Attached files left behind because the result is a file of its own. */
  readonly droppedAttachments: number;
}

/**
 * What the composed file is: the document itself with its pages changed (`edit`), a separate
 * file made of some of its pages (`extract`), which leaves the attachments behind, or a `merge`,
 * where the engine already joined the attachments of every document.
 */
export type CompositionKind = 'edit' | 'extract' | 'merge';

/** Give the composed file the settings of the document it is made from. */
export function restoreSettings(
  out: PDFDocument,
  outPages: readonly PDFObject[],
  source: PDFDocument,
  sourcePages: readonly PDFObject[],
  placed: readonly PlacedPage[],
  kind: CompositionKind,
): RestoredSettings {
  const from = catalogOf(source);
  const to = catalogOf(out);
  const graft = out.newGraftMap();
  let changed = false;
  for (const key of DOCUMENT_ENTRIES) {
    const value = from.get(key);
    // The XMP packet of a merge is written with its Info (`compose.ts`).
    if (value.isNull() || (key === 'Metadata' && kind === 'merge')) continue;
    to.put(key, graft.graftObject(value));
    changed = true;
  }

  const opening = from.get('OpenAction');
  const action = opening.isNull()
    ? null
    : openingAction(out, outPages, sourcePages, placed, graft.graftObject.bind(graft), opening);
  if (action !== null) {
    to.put('OpenAction', action);
    changed = true;
  }

  const files = resolved(from.get('Names'))?.get('EmbeddedFiles') ?? null;
  if (files !== null && namedValues(files).length > 0 && kind !== 'merge') {
    // The engine adds the attachments once per copy of a page, under names of its own.
    const names = dictionaryIn(out, to, 'Names');
    if (kind === 'extract') names.delete('EmbeddedFiles');
    else names.put('EmbeddedFiles', graft.graftObject(files));
    changed = true;
  }
  const associated = from.get('AF');
  if (kind === 'edit' && !associated.isNull()) {
    to.put('AF', graft.graftObject(associated));
    changed = true;
  }

  return {
    changed,
    lost:
      (!opening.isNull() && action === null) ||
      (kind === 'merge' && !associated.isNull()) ||
      losesEntries(from, to),
    droppedAttachments: kind === 'extract' ? countAttachments(from) : 0,
  };
}

/** What the composed file does on opening, or `null` when the action has no place in it. */
function openingAction(
  out: PDFDocument,
  outPages: readonly PDFObject[],
  sourcePages: readonly PDFObject[],
  placed: readonly PlacedPage[],
  graftObject: (value: PDFObject) => PDFObject,
  opening: PDFObject,
): PDFObject | null {
  const kind = opening.isDictionary() ? readName(opening.get('S')) : 'GoTo';
  if (kind === 'JavaScript' || kind === 'Named' || kind === 'URI') return graftObject(opening);
  const [target, ...view] = entriesOf(opening.isDictionary() ? opening.get('D') : opening);
  if (kind !== 'GoTo' || target?.isIndirect() !== true) return null;
  const page = sourcePages.findIndex((entry) => entry.asIndirect() === target.asIndirect());
  const landing = placed.find((entry) => entry.page === page);
  if (landing === undefined) return null;
  const destination = out.newArray();
  destination.push(outPages[landing.position]);
  for (const entry of view) destination.push(graftObject(entry));
  return destination;
}

/** The values of a name tree. */
function namedValues(tree: PDFObject | null): PDFObject[] {
  const values: PDFObject[] = [];
  const seen = new Set<number>();
  const pending = tree === null ? [] : [tree];
  for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
    if (!node.isDictionary() || seen.has(node.asIndirect())) continue;
    if (node.isIndirect()) seen.add(node.asIndirect());
    for (const [index, entry] of entriesOf(node.get('Names')).entries()) {
      if (index % 2 === 1) values.push(entry);
    }
    for (const kid of entriesOf(node.get('Kids'))) pending.push(kid);
  }
  return values;
}

/** The files attached to the document: the named ones, and those only the catalog's `/AF` lists. */
function countAttachments(root: PDFObject): number {
  const named = namedValues(resolved(root.get('Names'))?.get('EmbeddedFiles') ?? null);
  const numbers = new Set(named.map((file) => file.asIndirect()));
  const associated = entriesOf(root.get('AF')).filter((file) => !numbers.has(file.asIndirect()));
  return named.length + associated.length;
}

/** Scripts, article threads, extra form data and link targets the engine does not copy. */
function losesEntries(from: PDFObject, to: PDFObject): boolean {
  let lost = false;
  from.forEach((_value, key) => {
    if (!REBUILT_ENTRIES.has(String(key))) lost = true;
  });
  const names = resolved(from.get('Names'));
  names?.forEach((_value, key) => {
    if (key !== 'Dests' && key !== 'EmbeddedFiles') lost = true;
  });
  const targetsOf = (root: PDFObject) =>
    namedValues(resolved(root.get('Names'))?.get('Dests') ?? null).length;
  const extraData = resolved(from.get('AcroForm'))?.get('XFA');
  return lost || targetsOf(from) > targetsOf(to) || extraData?.isNull() === false;
}

// ---------------------------------------------------------------------------
// tags
// ---------------------------------------------------------------------------

/**
 * Empty slots the parent tree may hold in all. Its lists are indexed by the number of the
 * marked item, and a file is free to number its only item two billion.
 */
const EMPTY_SLOTS = 100_000;

/**
 * Number the tagged pages, forms and annotations again and write the parent tree from what the
 * structure elements say they contain.
 */
export async function relinkTags(out: PDFDocument, context: OperationContext): Promise<boolean> {
  const tree = resolved(catalogOf(out).get('StructTreeRoot'));
  if (tree === null) return false;

  // A key left on an object no element contains would point at whatever gets that number next.
  const count = out.countObjects();
  for (let number = 1; number < count; number += 1) {
    if (number % OBJECTS_PER_TURN === 1) await nextTurn(context);
    const object = out.newIndirect(number);
    if (!object.isDictionary()) continue;
    object.delete('StructParent');
    object.delete('StructParents');
  }

  /** The element that contains each marked item of a page or form, by object number and MCID. */
  const items = new Map<number, { readonly holder: PDFObject; readonly parents: Map<number, PDFObject> }>();
  /** The element that contains a whole annotation or form. */
  const objects = new Map<number, { readonly holder: PDFObject; readonly parent: PDFObject }>();
  const contain = (holder: PDFObject, mcid: PDFObject, parent: PDFObject): void => {
    const item = mcid.isNumber() ? mcid.asNumber() : -1;
    if (!holder.isIndirect() || !holder.isDictionary() || !Number.isInteger(item) || item < 0) return;
    const entry = items.get(holder.asIndirect()) ?? { holder, parents: new Map() };
    entry.parents.set(item, parent);
    items.set(holder.asIndirect(), entry);
  };
  const seen = new Set<number>();
  let read = 0;
  const pending = entriesOf(tree.get('K')).map((element) => ({ element, page: element.get('Pg') }));
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const { element, page } = next;
    if (element.isIndirect()) {
      if (seen.has(element.asIndirect())) continue;
      seen.add(element.asIndirect());
    }
    const kids = element.get('K');
    for (const kid of kids.isArray() ? entriesOf(kids) : [kids]) {
      read += 1;
      if (read % OBJECTS_PER_TURN === 0) await nextTurn(context);
      if (kid.isNumber()) contain(page, kid, element);
      if (!kid.isDictionary()) continue;
      const own = kid.get('Pg').isNull() ? page : kid.get('Pg');
      const type = readName(kid.get('Type'));
      if (type === 'MCR') contain(kid.get('Stm').isNull() ? own : kid.get('Stm'), kid.get('MCID'), element);
      else if (type === 'OBJR') {
        const holder = kid.get('Obj');
        if (holder.isIndirect() && holder.isDictionary()) {
          objects.set(holder.asIndirect(), { holder, parent: element });
        }
      } else pending.push({ element: kid, page: own });
    }
  }

  const nums = out.newArray();
  let key = 0;
  let room = EMPTY_SLOTS;
  for (const { holder, parents } of items.values()) {
    if (key % PAGES_PER_TURN === 0) await nextTurn(context);
    const list = out.newArray();
    for (const [item, parent] of [...parents].sort(([a], [b]) => a - b)) {
      const empty = item - list.length;
      if (empty > room) break;
      room -= empty;
      while (list.length < item) list.push(null);
      list.push(parent);
    }
    holder.put('StructParents', key);
    nums.push(key);
    nums.push(out.addObject(list));
    key += 1;
  }
  for (const { holder, parent } of objects.values()) {
    holder.put('StructParent', key);
    nums.push(key);
    nums.push(parent);
    key += 1;
  }
  tree.put('ParentTree', out.addObject({ Nums: nums }));
  tree.put('ParentTreeNextKey', key);
  return true;
}

// ---------------------------------------------------------------------------
// what an added document must not bring
// ---------------------------------------------------------------------------

/**
 * Take the bookmarks and attachments out of a document whose pages are added to another one:
 * they belong to the file, not to the pages. Returns whether there were any.
 */
export function stripDocumentParts(doc: PDFDocument): boolean {
  const root = catalogOf(doc);
  const found = countAttachments(root) > 0 || !root.get('Outlines').isNull();
  root.delete('Outlines');
  resolved(root.get('Names'))?.delete('EmbeddedFiles');
  return found;
}
