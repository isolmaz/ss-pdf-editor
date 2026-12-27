/**
 * Fields of one name in a composed file.
 *
 * Every copy of a page and every added document brings its own field, and ISO 32000-1
 * §12.7.3.2 gives fields of one name one value. Two rules keep every value:
 *
 *  - Fields that agree in kind, settings, choices, value and scripts become one field. The
 *    copies of one page always agree.
 *  - Any other field gets a name of its own (`ad` becomes `ad_2`), and the scripts of its
 *    document follow it there. The report names it. A group whose name a script reads
 *    (`"SUM", "line"`) is renamed as a whole.
 *
 * Joined fields have equal values, so nothing here changes what a page shows.
 */

import type { PDFDocument, PDFObject } from 'mupdf';
import { arrayIn, text as pdfText, readName, readText, resolved } from '../engines/mupdf-write';
import { entriesOf, nextTurn } from './compose-restore';
import type { OperationContext } from './types';

/** What belongs to a field rather than to the widget it may share a dictionary with. */
const FIELD_ENTRIES = ['T', 'TU', 'TM', 'FT', 'Ff', 'V', 'DV', 'Opt', 'MaxLen', 'TI', 'I', 'RV', 'DS'];

/** What a field takes from the group above it. */
const INHERITED_ENTRIES = ['FT', 'Ff', 'V', 'DV', 'DA', 'Q', 'Opt', 'MaxLen'];

/** Keystroke, format, validate, calculate: the actions of a field; the others are a widget's. */
const FIELD_TRIGGERS = ['K', 'F', 'V', 'C'];

/**
 * No export, sorted options, no spell check, commit on selection: the flags that change neither
 * what a field shows nor what it takes.
 */
const SILENT_FLAGS = (1 << 2) | (1 << 19) | (1 << 22) | (1 << 26);

/** Fields handled between two turns of the event loop. */
const FIELDS_PER_TURN = 500;

export interface JoinedFields {
  /** Names that had several fields and have one now. */
  readonly joined: number;
  /** Those of them whose fields came from more than one document. */
  readonly shared: number;
  /** The fields that have another name now, as `old → new`. */
  readonly renamed: readonly string[];
}

/** One entry of the field tree. */
interface FieldNode {
  readonly dict: PDFObject;
  readonly name: string | null;
  /** The full name, `person.name`. */
  readonly path: string;
  /** The document it comes from, -1 when no page shows it; a group has the one of its fields. */
  source: number;
  readonly parent: FieldNode | null;
  /** The fields of a group, `null` for a field itself. */
  readonly kids: FieldNode[] | null;
  readonly scripts: readonly string[];
  /** Fields of one name become one only where this is the same. */
  key: number;
  newPath: string;
}

/** Entries of one level that end up as one field or one group. */
interface FieldGroup {
  readonly name: string | null;
  readonly nodes: [FieldNode, ...FieldNode[]];
}

interface FieldLevel {
  /** The group the entries are in, `null` for the fields of the form itself. */
  readonly parent: FieldGroup | null;
  readonly groups: readonly FieldGroup[];
}

type Names = ReadonlyMap<string, string>;

const widgetsOf = (field: PDFObject): PDFObject[] =>
  field.get('Kids').isNull() ? [field] : entriesOf(field.get('Kids'));

/**
 * Join the fields of one name that agree and rename the others. `placed` tells which document
 * each page of the file comes from.
 */
export async function joinFields(
  out: PDFDocument,
  outPages: readonly PDFObject[],
  placed: readonly { readonly source: number; readonly position: number }[],
  context: OperationContext,
): Promise<JoinedFields> {
  const form = resolved(out.getTrailer().get('Root', 'AcroForm'));
  if (form === null) return { joined: 0, shared: 0, renamed: [] };

  const sources = new Map<number, number>();
  for (const { source, position } of placed) {
    for (const widget of entriesOf((outPages[position] as PDFObject).get('Annots'))) {
      if (widget.isIndirect()) sources.set(widget.asIndirect(), source);
    }
  }
  const { roots, nodes: all } = await readFields(form, sources, context);
  const levels = groupFields(roots, all);

  const fields = all.filter((node) => node.kids === null);
  const names = namesBySource(all);
  const rewritten = new Set<number>();
  for (const { dict, source } of fields) {
    const known = names.get(source) as Names;
    if (known.size > 0) renameInActions(out, dict, known, rewritten);
  }

  let joined = 0;
  let shared = 0;
  for (const { groups } of levels) {
    for (const { nodes } of groups) {
      if (nodes.length === 1 || nodes[0].kids !== null) continue;
      joined += 1;
      if (new Set(nodes.map((node) => node.source)).size > 1) shared += 1;
    }
  }
  const standIns = new Map<number, PDFObject>();
  for (const [turn, level] of levels.entries()) {
    if (turn % FIELDS_PER_TURN === 0) await nextTurn(context);
    writeLevel(out, form, level, standIns);
  }
  if (standIns.size > 0) followStandIns(out, form, standIns);
  const renamed = fields.filter((node) => node.newPath !== node.path);
  return { joined, shared, renamed: [...new Set(renamed.map((node) => `${node.path} → ${node.newPath}`))] };
}

// ---------------------------------------------------------------------------
// reading
// ---------------------------------------------------------------------------

/** The field tree, and its nodes level by level; an entry that stands in it twice is read once. */
async function readFields(
  form: PDFObject,
  sources: ReadonlyMap<number, number>,
  context: OperationContext,
): Promise<{ readonly roots: FieldNode[]; readonly nodes: FieldNode[] }> {
  const roots: FieldNode[] = [];
  const nodes: FieldNode[] = [];
  const seen = new Set<number>();
  let read = 0;
  const pending: { entries: PDFObject[]; parent: FieldNode | null; into: FieldNode[] }[] = [
    { entries: entriesOf(form.get('Fields')), parent: null, into: roots },
  ];
  for (const { entries, parent, into } of pending) {
    for (const dict of entries) {
      read += 1;
      if (read % FIELDS_PER_TURN === 0) await nextTurn(context);
      if (!dict.isDictionary() || seen.has(dict.asIndirect())) continue;
      if (dict.isIndirect()) seen.add(dict.asIndirect());
      const name = readText(dict.get('T'));
      const path = [parent?.path ?? '', name ?? ''].filter((part) => part !== '').join('.');
      const children = entriesOf(dict.get('Kids'));
      const kids = children.some((kid) => !kid.get('T').isNull()) ? [] : null;
      const shown = widgetsOf(dict).find((widget) => sources.has(widget.asIndirect()));
      const node: FieldNode = {
        dict,
        name,
        path,
        source: shown === undefined ? -1 : (sources.get(shown.asIndirect()) as number),
        parent,
        kids,
        scripts: kids === null ? scriptsOf(dict) : [],
        key: 0,
        newPath: path,
      };
      into.push(node);
      nodes.push(node);
      if (kids !== null) pending.push({ entries: children, parent: node, into: kids });
    }
  }
  // From the deepest level up, so every group knows its document before the group above it asks.
  for (const { source, parent } of nodes.toReversed()) {
    if (parent !== null && source !== -1) parent.source = source;
  }
  return { roots, nodes };
}

/** A value to compare; a blank one is `null`. */
function plainValue(value: PDFObject, depth = 0): unknown {
  const target = value.isStream() ? null : resolved(value);
  if (target?.isArray() === true) {
    // `/Opt` is an array of pairs; anything deeper is no value.
    const entries = depth > 1 ? [] : entriesOf(target).map((entry) => plainValue(entry, depth + 1));
    return entries.length === 0 ? null : entries;
  }
  const name = readName(target);
  if (name !== null) return name === 'Off' ? null : name;
  const text = value.isStream() ? streamText(value) : readText(target);
  return text === '' ? null : text;
}

/** The states the buttons of one name have in one document, and the one that shows. */
interface ButtonStates {
  readonly names: Set<string>;
  shown: string | null;
}

/** What fields of one name must have in common to be one field, their scripts apart. */
function describeFields(fields: readonly FieldNode[]): string[] {
  // The widgets of one group may stand on several pages, and a copy of one page has only some.
  const buttons = new Map<string, ButtonStates>();
  const statesOf = ({ source, path }: FieldNode): ButtonStates => {
    const key = `${source} ${path}`;
    const states = buttons.get(key) ?? { names: new Set(), shown: null };
    buttons.set(key, states);
    return states;
  };
  const isButton = ({ dict }: FieldNode) => readName(dict.getInheritable('FT')) === 'Btn';
  for (const node of fields.filter(isButton)) {
    const states = statesOf(node);
    for (const widget of widgetsOf(node.dict)) {
      const looks = resolved(widget.get('AP'))?.get('N');
      if (looks?.isDictionary() === true && !looks.isStream()) {
        looks.forEach((_look, state) => {
          states.names.add(String(state));
        });
      }
      const shown = readName(widget.get('AS'));
      if (shown !== null && shown !== 'Off') states.shown = shown;
    }
    states.names.delete('Off');
  }
  return fields.map((node) => {
    const { dict } = node;
    const flags = resolved(dict.getInheritable('Ff'));
    const kind = [
      readName(dict.getInheritable('FT')),
      flags?.isNumber() === true ? flags.asNumber() & ~SILENT_FLAGS : 0,
      String(resolved(dict.getInheritable('MaxLen'))),
      plainValue(dict.getInheritable('Opt')),
      // What a reset puts back.
      plainValue(dict.getInheritable('DV')),
    ];
    const value = plainValue(dict.getInheritable('V'));
    if (!isButton(node)) return JSON.stringify([...kind, value]);
    const { names, shown } = statesOf(node);
    return JSON.stringify([...kind, value ?? shown, [...names].sort()]);
  });
}

// ---------------------------------------------------------------------------
// which fields become one
// ---------------------------------------------------------------------------

/**
 * Sort the fields into groups and give every group its name. A script that names a renamed
 * field differs from the script of another document that names the kept one, so its field needs
 * a name of its own too: the grouping is repeated until no name changes.
 */
function groupFields(roots: readonly FieldNode[], nodes: readonly FieldNode[]): FieldLevel[] {
  const fields = nodes.filter((node) => node.kids === null);
  const keys = new Map<string, number>();
  const keyOf = (text: string): number => {
    const key = keys.get(text) ?? keys.size;
    keys.set(text, key);
    return key;
  };
  for (const [index, description] of describeFields(fields).entries()) {
    (fields[index] as FieldNode).key = keyOf(description);
  }
  const read = new Set<string>();
  for (const script of fields.flatMap((node) => node.scripts)) {
    mapNames(script, (name) => {
      read.add(name);
      return name;
    });
  }
  const readGroups = nodes.filter((node) => node.kids !== null && read.has(node.path));
  const regroup = () => {
    keyGroups(readGroups, fields, keyOf);
    return groupLevels(roots);
  };
  let levels = regroup();
  for (let changed = true; changed; ) {
    const names = namesBySource(nodes);
    const before = fields.map((node) => node.newPath);
    for (const node of fields) {
      const known = names.get(node.source) as Names;
      const scripts = node.scripts.map((script) => renameInScript(script, known));
      node.key = keyOf(JSON.stringify([node.key, scripts]));
    }
    levels = regroup();
    changed = fields.some((node, index) => node.newPath !== before[index]);
  }
  return levels;
}

/**
 * A script that names a group reads every field in it, so `groups`, the ones a script names, are
 * one group only where they hold the same. Any other group is one for all documents.
 */
function keyGroups(
  groups: readonly FieldNode[],
  fields: readonly FieldNode[],
  keyOf: (text: string) => number,
): void {
  // The fields of one group may stand on several pages, and a copy of one page has only some.
  const contents = new Map<string, Set<string>>();
  const placeOf = ({ source, path }: FieldNode) => `${source} ${path}`;
  for (const group of groups) contents.set(placeOf(group), new Set());
  for (const { key, path, parent } of groups.length === 0 ? [] : fields) {
    for (let group = parent; group !== null; group = group.parent) {
      contents.get(placeOf(group))?.add(`${key} ${path}`);
    }
  }
  for (const group of groups) {
    group.key = keyOf(JSON.stringify([...(contents.get(placeOf(group)) as Set<string>)].sort()));
  }
}

function groupLevels(roots: readonly FieldNode[]): FieldLevel[] {
  const levels: FieldLevel[] = [];
  const pending: { parent: FieldGroup | null; prefix: string; nodes: readonly FieldNode[] }[] = [
    { parent: null, prefix: '', nodes: roots },
  ];
  for (const { parent, prefix, nodes } of pending) {
    const taken = new Set(nodes.map((node) => node.name));
    const named = new Set<string>();
    const known = new Map<string, FieldGroup>();
    const groups: FieldGroup[] = [];
    for (const node of nodes) {
      const key = `${node.kids === null ? 'field' : 'group'} ${node.key} ${node.name}`;
      const present = node.name === null ? undefined : known.get(key);
      if (present !== undefined) {
        present.nodes.push(node);
        continue;
      }
      let name = node.name;
      if (name !== null) {
        for (let next = 2; name !== node.name ? taken.has(name) : named.has(name); next += 1) {
          name = `${node.name}_${next}`;
        }
        named.add(name);
        taken.add(name);
      }
      const group: FieldGroup = { name, nodes: [node] };
      groups.push(group);
      known.set(key, group);
    }
    levels.push({ parent, groups });
    for (const group of groups) {
      const path = [prefix, group.name ?? ''].filter((part) => part !== '').join('.');
      for (const node of group.nodes) node.newPath = path;
      if (group.nodes[0].kids === null) continue;
      pending.push({
        parent: group,
        prefix: path,
        nodes: group.nodes.flatMap((node) => node.kids as FieldNode[]),
      });
    }
  }
  return levels;
}

/** The new names of each document's fields and groups. A name one of them still has stands for that one. */
function namesBySource(nodes: readonly FieldNode[]): Map<number, Names> {
  const bySource = new Map<number, Map<string, string>>();
  for (const { source, path, newPath } of nodes) {
    const names = bySource.get(source) ?? new Map<string, string>();
    bySource.set(source, names);
    if (newPath === path || !names.has(path)) names.set(path, newPath);
  }
  for (const names of bySource.values()) {
    for (const [path, newPath] of names) if (path === newPath) names.delete(path);
  }
  return bySource;
}

// ---------------------------------------------------------------------------
// scripts
// ---------------------------------------------------------------------------

/** The text of a script stream: UTF-16 with a mark, else UTF-8 or the Latin letters of PDF text. */
function streamText(stream: PDFObject): string {
  const buffer = stream.readStream();
  try {
    const bytes = buffer.asUint8Array();
    if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      return new TextDecoder('windows-1252').decode(bytes);
    }
  } finally {
    buffer.destroy();
  }
}

const scriptText = (script: PDFObject): string =>
  script.isStream() ? streamText(script) : (readText(script) ?? '');

/** Visit `starts` and every action that runs after them, each one once. */
function forEachAction(
  starts: readonly PDFObject[],
  seen: Set<number>,
  visit: (action: PDFObject) => void,
): void {
  const pending = [...starts];
  for (let action = pending.pop(); action !== undefined; action = pending.pop()) {
    if (action.isIndirect()) {
      if (seen.has(action.asIndirect())) continue;
      seen.add(action.asIndirect());
    }
    if (action.isArray()) for (const entry of entriesOf(action)) pending.push(entry);
    if (!action.isDictionary()) continue;
    visit(action);
    pending.push(action.get('Next'));
  }
}

/** The scripts a field runs, which go with the field and not with a widget. */
function scriptsOf(field: PDFObject): string[] {
  const actions = resolved(field.get('AA'));
  if (actions === null) return [];
  return FIELD_TRIGGERS.map((trigger) => {
    const scripts: string[] = [];
    forEachAction([actions.get(trigger)], new Set(), (action) => scripts.push(scriptText(action.get('JS'))));
    return scripts.join('\n');
  });
}

/**
 * A script with other names for the fields it reads. Only a script that looks a field up is
 * touched, and in it only whole names in quotes, alone or in a list (`"price, tax"`).
 */
function mapNames(script: string, nameFor: (name: string) => string): string {
  if (!/AFSimple_Calculate|getField/.test(script)) return script;
  // The closing quote is optional, so a stray one never makes the search start over.
  const quoted = /(["'])((?:\\.|(?!\1)[^\\\r\n])*)(\1?)/g;
  return script.replace(quoted, (_whole, open: string, content: string, close: string) => {
    const parts = content.split(',').map((part) => {
      const name = part.trim();
      return part.replace(name, () => nameFor(name));
    });
    return `${open}${parts.join(',')}${close}`;
  });
}

const renameInScript = (script: string, names: Names): string =>
  names.size === 0 ? script : mapNames(script, (name) => names.get(name) ?? name);

/** Point the actions of a field and of its widgets at the new names. */
function renameInActions(out: PDFDocument, field: PDFObject, names: Names, seen: Set<number>): void {
  const starts: PDFObject[] = [];
  for (const owner of new Set([field, ...widgetsOf(field)])) {
    starts.push(owner.get('A'));
    resolved(owner.get('AA'))?.forEach((action) => {
      starts.push(action);
    });
  }
  forEachAction(starts, seen, (action) => {
    const script = scriptText(action.get('JS'));
    const renamed = renameInScript(script, names);
    if (renamed !== script) action.put('JS', pdfText(out, renamed));
    // The fields a reset, submit or hide action names.
    for (const key of ['Fields', 'T']) {
      const target = action.get(key);
      const own = names.get(readText(target) ?? '');
      if (own !== undefined) action.put(key, pdfText(out, own));
      for (const [index, entry] of entriesOf(target).entries()) {
        const name = names.get(readText(entry) ?? '');
        if (name !== undefined) target.put(index, pdfText(out, name));
      }
    }
  });
}

// ---------------------------------------------------------------------------
// writing
// ---------------------------------------------------------------------------

/** Write the entries of one level, its joined fields and new names; a level without any stays as it is. */
function writeLevel(
  out: PDFDocument,
  form: PDFObject,
  { parent, groups }: FieldLevel,
  standIns: Map<number, PDFObject>,
): void {
  let changed = parent !== null && parent.nodes.length > 1;
  const list: PDFObject[] = [];
  for (const { name, nodes } of groups) {
    const [first, ...others] = nodes;
    let field = first.dict;
    if (name !== null && name !== first.name) {
      field.put('T', pdfText(out, name));
      changed = true;
    }
    if (others.length > 0) {
      changed = true;
      if (first.kids === null) {
        for (const other of others) field = absorb(out, field, other.dict, standIns);
        pressButtons(field);
      } else {
        for (const node of nodes) handDown(node.dict);
      }
    }
    list.push(field);
  }
  if (!changed) return;
  const array = out.newArray();
  for (const field of list) {
    array.push(field);
    if (parent !== null) field.put('Parent', parent.nodes[0].dict);
  }
  if (parent === null) form.put('Fields', array);
  else parent.nodes[0].dict.put('Kids', array);
}

/** Write on the entries of a group what they inherit from it, before they join another group. */
function handDown(group: PDFObject): void {
  for (const key of INHERITED_ENTRIES) {
    const value = group.get(key);
    if (value.isNull()) continue;
    for (const kid of entriesOf(group.get('Kids'))) if (kid.get(key).isNull()) kid.put(key, value);
    group.delete(key);
  }
}

/** The field itself, taken out of the dictionary it shares with its only widget. */
function apartFromWidget(out: PDFDocument, field: PDFObject, standIns: Map<number, PDFObject>): PDFObject {
  if (!field.get('Kids').isNull()) return field;
  const own = out.addObject(out.newDictionary());
  for (const entry of [...FIELD_ENTRIES, 'DA', 'Q', 'Parent']) {
    const value = field.get(entry);
    if (!value.isNull()) own.put(entry, value);
  }
  for (const entry of FIELD_ENTRIES) field.delete(entry);
  const actions = resolved(field.get('AA'));
  if (actions !== null) {
    const ofField = out.newDictionary();
    const ofWidget = out.newDictionary();
    actions.forEach((action, trigger) => {
      (FIELD_TRIGGERS.includes(String(trigger)) ? ofField : ofWidget).put(trigger, action);
    });
    own.put('AA', ofField);
    field.put('AA', ofWidget);
  }
  own.put('Kids', [field]);
  field.put('Parent', own);
  standIns.set(field.asIndirect(), own);
  return own;
}

/** Give the widgets of `other` to `kept`, which has the same value. */
function absorb(
  out: PDFDocument,
  kept: PDFObject,
  other: PDFObject,
  standIns: Map<number, PDFObject>,
): PDFObject {
  const field = apartFromWidget(out, kept, standIns);
  const second = apartFromWidget(out, other, standIns);
  // A button's options are listed widget by widget, so the added widgets bring theirs.
  if (readName(field.getInheritable('FT')) === 'Btn' && !field.get('Opt').isNull()) {
    for (const option of entriesOf(second.get('Opt'))) arrayIn(out, field, 'Opt').push(option);
  }
  for (const widget of entriesOf(second.get('Kids'))) {
    for (const entry of ['DA', 'Q']) {
      if (widget.get(entry).isNull() && !second.get(entry).isNull()) widget.put(entry, second.get(entry));
    }
    widget.put('Parent', field);
    field.get('Kids').push(widget);
  }
  standIns.set(second.asIndirect(), field);
  return field;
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

/** Name the fields that are left in the calculation order, each once. */
function followStandIns(out: PDFDocument, form: PDFObject, standIns: ReadonlyMap<number, PDFObject>): void {
  if (form.get('CO').isNull()) return;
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
