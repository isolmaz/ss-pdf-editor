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
 *  - **Fields of one name.** Every copy of a page and every merged document brings its own root
 *    field; ISO 32000-1 §12.7.3.2 gives fields of one name one value, so they are joined.
 */

import type { PDFDocument, PDFObject } from 'mupdf';
import { arrayIn, dictionaryIn, readName, readText, resolved } from '../engines/mupdf-write';
import { type OperationContext, throwIfAborted } from './types';

/** Where one page of a source document lands in the composed file. */
export interface PlacedPage {
  /** 0-based page of the source document. */
  readonly page: number;
  /** 0-based page of the composed file. */
  readonly position: number;
}

/** Let the page answer the user, then stop if the operation was cancelled meanwhile. */
async function nextTurn(context: OperationContext): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  throwIfAborted(context.signal);
}

const catalogOf = (doc: PDFDocument): PDFObject => doc.getTrailer().get('Root');

/** The entries of an array, `[]` for anything else. */
function entriesOf(value: PDFObject | null): PDFObject[] {
  const array = resolved(value);
  if (array?.isArray() !== true) return [];
  return Array.from({ length: array.length }, (_unused, index) => array.get(index));
}

// ---------------------------------------------------------------------------
// layers
// ---------------------------------------------------------------------------

/** Pages handled between two turns of the event loop. */
const PAGES_PER_TURN = 16;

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
  const follow = (from: PDFObject, holder: PDFObject, key: string | number): void => {
    const to = holder.get(key);
    if (from.isNull() || to.isNull()) return;
    if (from.isIndirect() && layers.has(from.asIndirect())) {
      holder.put(key, graft.graftObject(from));
      return;
    }
    if (to.isIndirect()) {
      if (visited.has(to.asIndirect())) return;
      visited.add(to.asIndirect());
    }
    if (from.isArray()) {
      for (let index = 0; index < from.length; index += 1) follow(from.get(index), to, index);
    } else if (from.isDictionary()) {
      from.forEach((value, name) => {
        if (!NOT_DRAWN.has(String(name))) follow(value, to, name);
      });
    }
  };
  for (const [turn, { page, position }] of placed.entries()) {
    if (turn % PAGES_PER_TURN === 0) await nextTurn(context);
    const from = sourcePages[page] as PDFObject;
    const to = outPages[position] as PDFObject;
    follow(from.getInheritable('Resources'), to, 'Resources');
    const composed = entriesOf(to.get('Annots'));
    let next = 0;
    for (const annotation of entriesOf(from.get('Annots'))) {
      const at = composed.findIndex((entry, index) => index >= next && isSameAnnotation(annotation, entry));
      if (at < 0) continue;
      next = at + 1;
      follow(annotation, to.get('Annots'), at);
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
function namedValues(tree: PDFObject | null, depth = 0): PDFObject[] {
  const node = resolved(tree);
  if (node === null || depth > 32) return [];
  return [
    ...entriesOf(node.get('Names')).filter((_entry, index) => index % 2 === 1),
    ...entriesOf(node.get('Kids')).flatMap((kid) => namedValues(kid, depth + 1)),
  ];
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

/** Objects handled between two turns of the event loop. */
const OBJECTS_PER_TURN = 1000;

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
  const items = new Map<number, { readonly holder: PDFObject; readonly parents: PDFObject[] }>();
  /** The element that contains a whole annotation or form. */
  const objects = new Map<number, { readonly holder: PDFObject; readonly parent: PDFObject }>();
  const contain = (holder: PDFObject, mcid: PDFObject, parent: PDFObject): void => {
    if (!holder.isIndirect()) return;
    const entry = items.get(holder.asIndirect()) ?? { holder, parents: [] };
    entry.parents[mcid.asNumber()] = parent;
    items.set(holder.asIndirect(), entry);
  };
  const pending = entriesOf(tree.get('K')).map((element) => ({ element, page: element.get('Pg') }));
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const { element, page } = next;
    const kids = element.get('K');
    for (const kid of kids.isArray() ? entriesOf(kids) : [kids]) {
      if (kid.isNumber()) contain(page, kid, element);
      if (!kid.isDictionary()) continue;
      const own = kid.get('Pg').isNull() ? page : kid.get('Pg');
      const type = readName(kid.get('Type'));
      if (type === 'MCR') contain(kid.get('Stm').isNull() ? own : kid.get('Stm'), kid.get('MCID'), element);
      else if (type === 'OBJR') {
        const holder = kid.get('Obj');
        objects.set(holder.asIndirect(), { holder, parent: element });
      } else pending.push({ element: kid, page: own });
    }
  }

  const nums = out.newArray();
  let key = 0;
  for (const { holder, parents } of items.values()) {
    const list = out.newArray();
    for (const parent of Array.from(parents)) list.push(parent ?? null);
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
// fields of one name
// ---------------------------------------------------------------------------

/** What belongs to a field rather than to the widget it may share a dictionary with. */
const FIELD_ENTRIES = ['T', 'TU', 'TM', 'FT', 'Ff', 'V', 'DV', 'Opt', 'MaxLen', 'TI', 'I', 'RV', 'DS'];

/** Radio, push button and combo: the flags that make one `/FT` several kinds of field. */
const KIND_FLAGS = (1 << 15) | (1 << 16) | (1 << 17);

export interface JoinedFields {
  /** Field names that had more than one field and have one now. */
  readonly joined: number;
  /** Fields of one name that differ in kind and stay apart. */
  readonly apart: number;
  /** Object numbers of the widgets that draw a value their field no longer has. */
  readonly stale: ReadonlySet<number>;
}

/** Join the fields of one name, the first one's value and settings kept. */
export function joinFields(out: PDFDocument): JoinedFields {
  const form = resolved(catalogOf(out).get('AcroForm'));
  const roots = entriesOf(form?.get('Fields') ?? null);
  const stale = new Set<number>();
  let joined = 0;
  let apart = 0;
  if (form === null || roots.length === 0) return { joined, apart, stale };
  /** The field that stands for one that is gone, by the object number of the latter. */
  const standIns = new Map<number, PDFObject>();

  const kidsOf = (field: PDFObject): PDFObject[] => entriesOf(field.get('Kids'));
  const isBranch = (field: PDFObject) => kidsOf(field).some((kid) => !kid.get('T').isNull());
  const kindOf = (field: PDFObject) => {
    const flags = resolved(field.getInheritable('Ff'))?.asNumber() ?? 0;
    return `${readName(field.getInheritable('FT'))} ${flags & KIND_FLAGS}`;
  };

  /** The field itself, taken out of the dictionary it shares with its only widget. */
  const apartFromWidget = (field: PDFObject): PDFObject => {
    if (!field.get('Kids').isNull()) return field;
    const own = out.addObject(out.newDictionary());
    for (const entry of [...FIELD_ENTRIES, 'DA', 'Q', 'Parent']) {
      const value = field.get(entry);
      if (!value.isNull()) own.put(entry, value);
    }
    for (const entry of FIELD_ENTRIES) field.delete(entry);
    own.put('Kids', [field]);
    field.put('Parent', own);
    standIns.set(field.asIndirect(), own);
    return own;
  };

  const absorb = (kept: PDFObject, other: PDFObject): PDFObject => {
    const field = apartFromWidget(kept);
    const second = apartFromWidget(other);
    const value = field.get('V');
    const otherValue = second.get('V');
    const outdated =
      value.isNull() && !otherValue.isNull()
        ? field
        : String(resolved(value)) === String(resolved(otherValue))
          ? null
          : second;
    for (const widget of outdated === null ? [] : kidsOf(outdated)) stale.add(widget.asIndirect());
    if (outdated === field) field.put('V', otherValue);
    // A button's options are listed widget by widget, so the added widgets bring theirs.
    if (readName(field.getInheritable('FT')) === 'Btn' && !field.get('Opt').isNull()) {
      for (const option of entriesOf(second.get('Opt'))) arrayIn(out, field, 'Opt').push(option);
    }
    for (const widget of kidsOf(second)) {
      for (const entry of ['DA', 'Q']) {
        if (widget.get(entry).isNull() && !second.get(entry).isNull()) widget.put(entry, second.get(entry));
      }
      widget.put('Parent', field);
      field.get('Kids').push(widget);
    }
    standIns.set(other.asIndirect(), field);
    standIns.set(second.asIndirect(), field);
    pressButtons(field);
    return field;
  };

  const joinLevel = (fields: readonly PDFObject[], parent: PDFObject | null): PDFObject => {
    const list: PDFObject[] = [];
    const places = new Map<string, number>();
    for (const field of fields) {
      if (parent !== null) field.put('Parent', parent);
      const name = readText(field.get('T'));
      const place = name === null ? undefined : places.get(name);
      if (place === undefined) {
        if (name !== null) places.set(name, list.length);
        list.push(field);
        continue;
      }
      const kept = list[place] as PDFObject;
      if (isBranch(kept) && isBranch(field)) {
        kept.put('Kids', joinLevel([...kidsOf(kept), ...kidsOf(field)], kept));
      } else if (!isBranch(kept) && !isBranch(field) && kindOf(kept) === kindOf(field)) {
        list[place] = absorb(kept, field);
        joined += 1;
      } else {
        list.push(field);
        apart += 1;
      }
    }
    const array = out.newArray();
    for (const field of list) array.push(field);
    return array;
  };
  form.put('Fields', joinLevel(roots, null));

  if (standIns.size > 0 && !form.get('CO').isNull()) {
    const order = new Map<number, PDFObject>();
    for (const entry of entriesOf(form.get('CO'))) {
      let field = entry;
      for (let next = standIns.get(field.asIndirect()); next !== undefined; ) {
        field = next;
        next = standIns.get(field.asIndirect());
      }
      order.set(field.asIndirect(), field);
    }
    const list = out.newArray();
    for (const field of order.values()) list.push(field);
    form.put('CO', list);
  }
  return { joined, apart, stale };
}

/** Show the chosen state on every widget of a button field that has a value. */
function pressButtons(field: PDFObject): void {
  const state = readName(field.get('V'));
  if (readName(field.getInheritable('FT')) !== 'Btn' || state === null) return;
  for (const widget of entriesOf(field.get('Kids'))) {
    const looks = resolved(widget.get('AP'))?.get('N');
    const drawn = looks?.isDictionary() === true && !looks.get(state).isNull();
    widget.put('AS', drawn ? state : 'Off');
  }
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
