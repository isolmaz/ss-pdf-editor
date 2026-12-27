/**
 * Forms: field inventory, filling, validation,
 * locking, **creation**, flattening and simple calculation fields.
 *
 * MuPDF's object model carries every write here (`engines/mupdf-write.ts`); the field
 * tree is walked by this file, not by an engine facade. Three rules shape the code:
 *
 *  - **The field tree is read the way the format defines it.** A terminal field is a
 *    dictionary with a `/T` whose kids (if any) are widgets; `/FT`, `/Ff`, `/V`, `/DA`,
 *    `/Q` and `/MaxLen` are inherited through `/Parent`; a field's page is its widget's
 *    `/P`, matched by object number (and, without `/P`, by the page whose `/Annots`
 *    holds the widget).
 *  - **Every appearance this file writes is drawn with the embedded Noto Sans**
 *    (`embedNotoSans`), registered in `/AcroForm /DR` as `/NotoForm` and named in the
 *    field's `/DA`: Turkish needs `ş ğ ı İ`, which the WinAnsi Helvetica most forms
 *    name cannot encode. MuPDF's own appearance synthesis is not used: it
 *    embeds a Nimbus face but places the baseline outside the widget box, so the value
 *    it draws is clipped away.
 *  - **A value and its appearance are two different writes.** Setting the value is
 *    what a reader reads; the appearance is what it draws. A checkbox or radio button
 *    keeps the on/off appearances its producer drew when they exist — only the state
 *    moves; text and choice fields are redrawn, because their drawn value changed.
 *
 * `readFormFields` and `exportFormData` are pure reads: they never rewrite the
 * document, so listing a form cannot end the incremental fast path.
 */

import type { PDFDocument, PDFObject } from 'mupdf';
import type { MessageKey } from 'pdf-shared';
import { ToolError } from 'pdf-shared';
import { mapMupdfError } from '../engines/mupdf';
import {
  addPageResource,
  annotsOf,
  appendPageContent,
  arrayIn,
  dictionaryIn,
  type EmbeddedFace,
  embedNotoSans,
  missingGlyphs,
  namedCharacters,
  pdfNumber as num,
  openForWrite,
  pageObjects,
  text as pdfText,
  readName,
  readNumbers,
  readText,
  resolved,
  rotationMatrix,
  saveRewrite,
  userUnitOf,
  type WritableDocument,
} from '../engines/mupdf-write';
import { type FormDataRecord, parseFormData, serializeFdf, serializeFormJson } from './form-data';
import { displayToUserRect, type PageGeometry, pageGeometry } from './stamp';
import {
  note,
  type OperationContext,
  type OperationNote,
  type OperationOutcome,
  throwIfAborted,
} from './types';
import { dropUsageRights } from './usage-rights';
import type { XfaFieldSnapshot } from './xfa-data';

export type FormFieldKind =
  | 'text'
  | 'checkbox'
  | 'dropdown'
  | 'radio'
  | 'optionlist'
  | 'button'
  | 'signature'
  | 'unknown';

export interface FormFieldInfo {
  /** Fully qualified name (dotted path for a child field). */
  readonly name: string;
  readonly kind: FormFieldKind;
  readonly value: string | readonly string[] | boolean | null;
  readonly readOnly: boolean;
  readonly required: boolean;
  readonly maxLength: number | null;
  /** Choice options, or the radio group's options; `null` for other kinds. */
  readonly options: readonly string[] | null;
  /** 0-based page of the field's first widget, `null` when it cannot be resolved. */
  readonly pageIndex: number | null;
}

export { fieldValueText } from './form-value';

export interface FormFill {
  readonly name: string;
  readonly value: string | readonly string[] | boolean;
  /**
   * `value` is the PDF **name** of a button state as an FDF file wrote it (`/V /2`), not text.
   * A radio group then picks the widget whose state is called that; without it, `value` is the
   * text of one of the group's options.
   */
  readonly stateName?: string;
}

export interface FieldCreation {
  readonly kind: 'text' | 'checkbox' | 'dropdown' | 'radio' | 'optionlist' | 'signature';
  readonly name: string;
  /** 0-based page. */
  readonly pageIndex: number;
  /** `x, y, width, height` in PDF user space (lower-left origin, points). */
  readonly rect: readonly [number, number, number, number];
  readonly defaultValue?: string;
  readonly options?: readonly string[];
  readonly fontSize?: number;
  readonly required?: boolean;
  /**
   * No white background and no black border: for a field laid over something the page
   * already draws (a rule, a box, a square), where a second frame would double it.
   */
  readonly plain?: boolean;
  /** A text field that wraps and takes several lines. */
  readonly multiline?: boolean;
  /** A text field of this many equal cells (`/Ff` comb, `/MaxLen`). */
  readonly comb?: number;
  /**
   * One rectangle per radio option, `x, y, width, height` in user space, instead of the
   * options stacked inside `rect`: radio buttons that sit where the page already drew them.
   */
  readonly optionRects?: readonly (readonly [number, number, number, number])[];
  /** The page's `/Rotate`: the widget draws upright on a turned page (`/MK /R`). */
  readonly rotation?: 0 | 90 | 180 | 270;
  /**
   * `rect`, `optionRects` and `fontSize` count real points on the page as it is shown: from the
   * lower-left corner of its visible box, after `/Rotate` and `/UserUnit`. The widget then takes
   * the page's own turn, whatever `rotation` says.
   */
  readonly displayed?: boolean;
}

export interface FormCalculation {
  readonly target: string;
  /** Arithmetic over field names: see {@link evaluateCalculation}. */
  readonly expression: string;
}

/** Font bounds a form widget can render legibly; outside this a value is refused. */
const MIN_FONT_SIZE = 4;
const MAX_FONT_SIZE = 72;
/** The size an automatic (`0 Tf`) field is drawn at, at most. */
const AUTO_FONT_SIZE = 12;
/** The `/DR /Font` name the embedded face is registered under. */
const FORM_FONT = 'NotoForm';

/** Field flags (ISO 32000-2 §12.7.4). */
const FF = {
  readOnly: 1 << 0,
  required: 1 << 1,
  multiline: 1 << 12,
  password: 1 << 13,
  noToggleToOff: 1 << 14,
  radio: 1 << 15,
  pushButton: 1 << 16,
  combo: 1 << 17,
  multiSelect: 1 << 21,
  edit: 1 << 18,
  comb: 1 << 24,
} as const;

/** Annotation flags (ISO 32000-2 §12.5.3) that keep a widget off the screen. */
const ANNOT_HIDDEN = 1 << 1;
const ANNOT_NO_VIEW = 1 << 5;

/**
 * Characters as a person counts them — Unicode code points, so an emoji is one. `/MaxLen` is
 * measured with this everywhere (the refusal on fill and the validator), never with
 * `String.length`, which counts UTF-16 units and sees an emoji as two.
 */
function characterCount(value: string): number {
  let count = 0;
  for (const _character of value) count += 1;
  return count;
}

// ---------------------------------------------------------------------------
// the field tree
// ---------------------------------------------------------------------------

/** One terminal field: its dictionary, its entry (for removal) and its widgets. */
interface FieldNode {
  readonly name: string;
  readonly dict: PDFObject;
  /** The entry that names this field in its parent's `/Kids` or in `/AcroForm /Fields`. */
  readonly entry: PDFObject;
  /** The array holding `entry`. */
  readonly holder: PDFObject;
  /** Widget annotations: the kids that carry no `/T`, or the field itself when merged. */
  readonly widgets: readonly { readonly dict: PDFObject; readonly entry: PDFObject }[];
  /**
   * The non-terminal fields above this one, nearest first, each with the entry and the array
   * that name it: what a flatten must also take out once its `/Kids` run empty.
   */
  readonly ancestors: readonly FieldAncestor[];
}

/** A non-terminal field the walk passed through on its way to a terminal one. */
interface FieldAncestor {
  /** Its `/Kids` array, which the walk found it by. */
  readonly kids: PDFObject;
  readonly entry: PDFObject;
  readonly holder: PDFObject;
}

function acroFormOf(doc: PDFDocument): PDFObject | null {
  const catalog = resolved(doc.getTrailer().get('Root'));
  const form = catalog === null ? null : resolved(catalog.get('AcroForm'));
  return form?.isDictionary() === true ? form : null;
}

/** An inheritable field attribute: the field's own, else its nearest ancestor's. */
function inherited(dict: PDFObject, key: string): PDFObject | null {
  let node: PDFObject | null = dict;
  for (let depth = 0; node !== null && depth < 32; depth += 1) {
    const value = resolved(node.get(key));
    if (value !== null) return value;
    node = resolved(node.get('Parent'));
  }
  return null;
}

function flagsOf(dict: PDFObject): number {
  const value = inherited(dict, 'Ff');
  return value?.isNumber() === true ? value.asNumber() : 0;
}

/** Every terminal field, in the order `/AcroForm /Fields` and each `/Kids` list them. */
function collectFields(doc: PDFDocument): FieldNode[] {
  const form = acroFormOf(doc);
  const fields = form === null ? null : resolved(form.get('Fields'));
  if (fields === null || !fields.isArray()) return [];
  const out: FieldNode[] = [];
  const seen = new Set<number>();
  const walk = (
    holder: PDFObject,
    index: number,
    prefix: string,
    depth: number,
    ancestors: readonly FieldAncestor[],
  ): void => {
    const entry = holder.get(index);
    const dict = resolved(entry);
    if (dict === null || !dict.isDictionary() || depth > 32) return;
    if (entry.isIndirect()) {
      if (seen.has(entry.asIndirect())) return;
      seen.add(entry.asIndirect());
    }
    const partial = readText(dict.get('T'));
    const name = partial === null ? prefix : prefix === '' ? partial : `${prefix}.${partial}`;
    const kids = resolved(dict.get('Kids'));
    const widgets: { dict: PDFObject; entry: PDFObject }[] = [];
    if (kids?.isArray() === true) {
      const lineage: readonly FieldAncestor[] = [{ kids, entry, holder }, ...ancestors];
      for (let kid = 0; kid < kids.length; kid += 1) {
        const kidDict = resolved(kids.get(kid));
        if (kidDict === null || !kidDict.isDictionary()) continue;
        if (kidDict.get('T').isNull()) widgets.push({ dict: kidDict, entry: kids.get(kid) });
        else walk(kids, kid, name, depth + 1, lineage);
      }
    } else if (readName(dict.get('Subtype')) === 'Widget') {
      widgets.push({ dict, entry });
    }
    const hasChildFields = kids?.isArray() === true && widgets.length < kids.length;
    if (partial !== null && (!hasChildFields || widgets.length > 0)) {
      out.push({ name, dict, entry, holder, widgets, ancestors });
    }
  };
  for (let index = 0; index < fields.length; index += 1) walk(fields, index, '', 0, []);
  return out;
}

function kindOf(field: FieldNode): FormFieldKind {
  const type = readName(inherited(field.dict, 'FT'));
  const flags = flagsOf(field.dict);
  switch (type) {
    case 'Tx':
      return 'text';
    case 'Btn':
      if ((flags & FF.pushButton) !== 0) return 'button';
      return (flags & FF.radio) !== 0 ? 'radio' : 'checkbox';
    case 'Ch':
      return (flags & FF.combo) !== 0 ? 'dropdown' : 'optionlist';
    case 'Sig':
      return 'signature';
    default:
      return 'unknown';
  }
}

/** The on-state of a button widget: its first normal appearance that is not `Off`. */
function onStateOf(widget: PDFObject): string | null {
  const appearances = resolved(widget.get('AP'));
  const normal = appearances === null ? null : resolved(appearances.get('N'));
  if (normal === null || !normal.isDictionary()) return null;
  let found: string | null = null;
  normal.forEach((_value, key) => {
    if (found === null && String(key) !== 'Off') found = String(key);
  });
  return found;
}

/** `/Opt` as `{ exported, shown }` pairs: a string, or an `[export display]` pair. */
function optionPairs(field: FieldNode): { exported: string; shown: string }[] {
  const options = inherited(field.dict, 'Opt');
  if (options === null || !options.isArray()) return [];
  const pairs: { exported: string; shown: string }[] = [];
  for (let index = 0; index < options.length; index += 1) {
    const entry = resolved(options.get(index));
    if (entry === null) continue;
    if (entry.isArray()) {
      const exported = readText(entry.get(0)) ?? '';
      pairs.push({ exported, shown: readText(entry.get(1)) ?? exported });
    } else {
      const value = readText(entry) ?? '';
      pairs.push({ exported: value, shown: value });
    }
  }
  return pairs;
}

/** A radio group's options: `/Opt` texts where present, else its on-state names. */
function radioOptions(field: FieldNode): { option: string; state: string }[] {
  const exported = optionPairs(field).map((pair) => pair.exported);
  const out: { option: string; state: string }[] = [];
  for (const [index, widget] of field.widgets.entries()) {
    const state = onStateOf(widget.dict);
    if (state === null) continue;
    const option = exported[index] ?? state;
    if (!out.some((entry) => entry.state === state)) out.push({ option, state });
  }
  return out;
}

/**
 * A checkbox's on-state names: the ones its widgets' appearances call it (`On`, `1`, `Evet`),
 * else `Yes`, which is what a checkbox with no appearance to name one is drawn and written as.
 */
function checkboxStates(field: FieldNode): readonly string[] {
  const states = new Set<string>();
  for (const widget of field.widgets) {
    const state = onStateOf(widget.dict);
    if (state !== null) states.add(state);
  }
  return states.size > 0 ? [...states] : ['Yes'];
}

/** `/V` as a list of texts (a choice field's value may be one string or an array). */
function textsOf(value: PDFObject | null): string[] {
  if (value === null) return [];
  if (value.isArray()) {
    const out: string[] = [];
    for (let index = 0; index < value.length; index += 1) {
      const entry = readText(value.get(index));
      if (entry !== null) out.push(entry);
    }
    return out;
  }
  const single = readText(value);
  return single === null ? [] : [single];
}

function readFieldValue(field: FieldNode): string | readonly string[] | boolean | null {
  const value = inherited(field.dict, 'V');
  switch (kindOf(field)) {
    case 'text':
      return readText(value);
    case 'checkbox': {
      const state = readName(value);
      return state !== null && state !== 'Off';
    }
    case 'radio': {
      const state = readName(value);
      if (state === null || state === 'Off') return null;
      return radioOptions(field).find((entry) => entry.state === state)?.option ?? state;
    }
    case 'dropdown':
    case 'optionlist':
      return textsOf(value);
    default:
      return null;
  }
}

/** Whether the form carries XFA. Most do not, and then nothing XFA is ever loaded. */
function hasXfaEntry(doc: PDFDocument): boolean {
  const form = acroFormOf(doc);
  return form !== null && !form.get('XFA').isNull();
}

/** The XFA writers bring an XML parser with them: they load only for a form that has XFA. */
const loadXfa = () => import('./xfa');

/**
 * The fields as the XFA data sync reads them: kind, `/V` as text, and whether a button is
 * on. A multi-select list has no single data value, so it is reported as `other`.
 */
export function xfaSnapshotsOf(doc: PDFDocument): XfaFieldSnapshot[] {
  return collectFields(doc).map((field): XfaFieldSnapshot => {
    const kind = kindOf(field);
    const value = inherited(field.dict, 'V');
    if (kind === 'text') return { name: field.name, kind, text: readText(value), on: null };
    if (kind === 'checkbox' || kind === 'radio') {
      const state = readName(value);
      return { name: field.name, kind, text: state, on: state !== null && state !== 'Off' };
    }
    if (kind === 'dropdown' || kind === 'optionlist') {
      const texts = textsOf(value);
      if (texts.length > 1) return { name: field.name, kind: 'other', text: null, on: null };
      return { name: field.name, kind, text: texts[0] ?? null, on: null };
    }
    return { name: field.name, kind: kind === 'signature' ? 'signature' : 'other', text: null, on: null };
  });
}

function optionsOf(field: FieldNode): readonly string[] | null {
  const kind = kindOf(field);
  if (kind === 'dropdown' || kind === 'optionlist') return optionPairs(field).map((pair) => pair.shown);
  if (kind === 'radio') return radioOptions(field).map((entry) => entry.option);
  return null;
}

/**
 * Where the pages are: each page object, its number → index, and — read on the first widget
 * that needs it, once — which page's `/Annots` holds each annotation. Placing the widgets is
 * one walk over the pages' `/Annots` per operation, not one per widget.
 */
class PageIndex {
  private readonly pages: PDFObject[];
  private readonly byObject = new Map<number, number>();
  private byAnnotation: Map<number, number> | null = null;

  constructor(private readonly doc: PDFDocument) {
    this.pages = pageObjects(doc);
    for (const [index, page] of this.pages.entries()) {
      if (page.isIndirect()) this.byObject.set(page.asIndirect(), index);
    }
  }

  /** The page object at an index {@link of} returned. */
  at(index: number): PDFObject {
    return this.pages[index] as PDFObject;
  }

  /** The page a widget sits on: the first page whose `/Annots` holds it, else its `/P`. */
  of(widget: { readonly dict: PDFObject; readonly entry: PDFObject }): number | null {
    if (widget.entry.isIndirect()) {
      const listed = this.annotated().get(widget.entry.asIndirect());
      if (listed !== undefined) return listed;
    }
    const holder = widget.dict.get('P');
    return holder.isIndirect() ? (this.byObject.get(holder.asIndirect()) ?? null) : null;
  }

  private annotated(): Map<number, number> {
    if (this.byAnnotation !== null) return this.byAnnotation;
    const map = new Map<number, number>();
    for (const [index, page] of this.pages.entries()) {
      const annots = annotsOf(this.doc, page);
      if (annots === null) continue;
      for (let position = 0; position < annots.length; position += 1) {
        const entry = annots.get(position);
        if (entry.isIndirect() && !map.has(entry.asIndirect())) map.set(entry.asIndirect(), index);
      }
    }
    this.byAnnotation = map;
    return map;
  }
}

function describeField(pages: PageIndex, field: FieldNode): FormFieldInfo {
  const flags = flagsOf(field.dict);
  const kind = kindOf(field);
  const maxLength = kind === 'text' ? inherited(field.dict, 'MaxLen') : null;
  let pageIndex: number | null = null;
  for (const widget of field.widgets) {
    pageIndex = pages.of(widget);
    if (pageIndex !== null) break;
  }
  return {
    name: field.name,
    kind,
    value: readFieldValue(field),
    readOnly: (flags & FF.readOnly) !== 0,
    required: (flags & FF.required) !== 0,
    maxLength: maxLength?.isNumber() === true ? maxLength.asNumber() : null,
    options: optionsOf(field),
    pageIndex,
  };
}

// ---------------------------------------------------------------------------
// appearances
// ---------------------------------------------------------------------------

/** What a widget is drawn with: the embedded face, the size and colour its `/DA` names. */
interface Style {
  readonly face: EmbeddedFace;
  /** Collects the characters drawn as an empty box because the face has no glyph for them. */
  readonly missing: Set<string>;
  /** 0 = automatic. */
  readonly size: number;
  readonly color: string;
}

/** Size and colour out of a `/DA` string (`/Helv 12 Tf 0 g`). */
function parseDa(da: string | null): { readonly size: number; readonly color: string } {
  const tokens = (da ?? '').trim().split(/\s+/);
  let size = 0;
  let color = '0 g';
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token === 'Tf') size = Number.parseFloat(tokens[index - 1] ?? '0') || 0;
    const arity = token === 'g' ? 1 : token === 'rg' ? 3 : token === 'k' ? 4 : 0;
    if (arity > 0 && index >= arity) {
      const operands = tokens.slice(index - arity, index);
      if (operands.every((operand) => Number.isFinite(Number.parseFloat(operand)))) {
        color = `${operands.join(' ')} ${token}`;
      }
    }
  }
  return { size: Math.max(0, size), color };
}

/** An `/MK` colour array as a fill (`g`/`rg`/`k`) or stroke operator, or `null`. */
function colorOperator(value: PDFObject | null, stroke: boolean): string | null {
  const numbers = readNumbers(value);
  const operator =
    numbers.length === 1 ? 'g' : numbers.length === 3 ? 'rg' : numbers.length === 4 ? 'k' : null;
  if (operator === null) return null;
  return `${numbers.map(num).join(' ')} ${stroke ? operator.toUpperCase() : operator}`;
}

/** Box, rotation and chrome (background, border) of one widget. */
interface WidgetFrame {
  readonly width: number;
  readonly height: number;
  readonly rotation: 0 | 90 | 180 | 270;
  readonly chrome: string[];
  readonly border: number;
}

function frameOf(widget: PDFObject): WidgetFrame {
  const [x0 = 0, y0 = 0, x1 = 0, y1 = 0] = readNumbers(widget.get('Rect'));
  const characteristics = resolved(widget.get('MK'));
  const turn = characteristics === null ? null : resolved(characteristics.get('R'));
  const rotation = ((((turn?.isNumber() === true ? turn.asNumber() : 0) % 360) + 360) % 360) as
    | 0
    | 90
    | 180
    | 270;
  const across = rotation === 90 || rotation === 270;
  const width = across ? Math.abs(y1 - y0) : Math.abs(x1 - x0);
  const height = across ? Math.abs(x1 - x0) : Math.abs(y1 - y0);
  const style = resolved(widget.get('BS'));
  const declared = style === null ? null : resolved(style.get('W'));
  const background =
    characteristics === null ? null : colorOperator(resolved(characteristics.get('BG')), false);
  const borderColor =
    characteristics === null ? null : colorOperator(resolved(characteristics.get('BC')), true);
  const border = borderColor === null ? 0 : declared?.isNumber() === true ? declared.asNumber() : 1;
  const chrome: string[] = [];
  if (background !== null) chrome.push(`${background} 0 0 ${num(width)} ${num(height)} re f`);
  if (borderColor !== null && border > 0) {
    const inset = border / 2;
    chrome.push(
      `${borderColor} ${num(border)} w ${num(inset)} ${num(inset)} ${num(width - border)} ${num(height - border)} re S`,
    );
  }
  return { width, height, rotation, chrome, border };
}

function formXObject(
  doc: PDFDocument,
  frame: WidgetFrame,
  content: string,
  face: EmbeddedFace | null,
): PDFObject {
  return doc.addStream(content, {
    Type: 'XObject',
    Subtype: 'Form',
    BBox: [0, 0, frame.width, frame.height],
    Matrix: rotationMatrix(frame.rotation),
    Resources: face === null ? {} : { Font: { [FORM_FONT]: face.ref } },
  });
}

/** Greedy word wrap to `width`; a word wider than the line is broken between characters. */
function wrapLines(value: string, width: number, measure: (text: string) => number): string[] {
  const lines: string[] = [];
  for (const paragraph of value.split(/\r\n|\r|\n/)) {
    let line = '';
    for (const word of paragraph.split(' ')) {
      const candidate = line === '' ? word : `${line} ${word}`;
      if (measure(candidate) <= width) {
        line = candidate;
        continue;
      }
      if (line !== '') lines.push(line);
      line = '';
      for (const character of word) {
        if (line !== '' && measure(line + character) > width) {
          lines.push(line);
          line = '';
        }
        line += character;
      }
    }
    lines.push(line);
  }
  return lines;
}

/** One line of text at `(x, baseline)`. */
function textRun(style: Style, size: number, x: number, baseline: number, value: string): string {
  for (const character of missingGlyphs(style.face, value)) style.missing.add(character);
  return `BT /${FORM_FONT} ${num(size)} Tf ${style.color} ${num(x)} ${num(baseline)} Td ${style.face.encode(value)} Tj ET`;
}

/** The normal appearance of a text field (or a dropdown's shown value). */
function textAppearance(field: FieldNode, frame: WidgetFrame, style: Style, value: string): string {
  const flags = flagsOf(field.dict);
  const pad = 2 + frame.border;
  const inner = { width: Math.max(1, frame.width - 2 * pad), height: Math.max(1, frame.height - 2 * pad) };
  const shown = (flags & FF.password) !== 0 ? '•'.repeat(characterCount(value)) : value.normalize('NFC');
  const alignment = inherited(field.dict, 'Q');
  const quadding = alignment?.isNumber() === true ? alignment.asNumber() : 0;
  const lineRatio = style.face.heightAtSize(1);
  const operators = ['/Tx BMC', 'q', ...frame.chrome];
  operators.push(`${num(pad)} ${num(pad)} ${num(inner.width)} ${num(inner.height)} re W n`);

  const maxLength = inherited(field.dict, 'MaxLen');
  if ((flags & FF.comb) !== 0 && maxLength?.isNumber() === true && maxLength.asNumber() > 0) {
    const cells = maxLength.asNumber();
    const cell = frame.width / cells;
    const size = style.size > 0 ? style.size : Math.min(AUTO_FONT_SIZE, (frame.height - 2 * pad) / lineRatio);
    const baseline =
      (frame.height - lineRatio * size) / 2 +
      (lineRatio - style.face.heightAtSize(1, { descender: false })) * size;
    [...shown].slice(0, cells).forEach((character, index) => {
      const width = style.face.widthOfTextAtSize(character, size);
      operators.push(textRun(style, size, index * cell + (cell - width) / 2, baseline, character));
    });
  } else if ((flags & FF.multiline) !== 0) {
    let size = style.size > 0 ? style.size : AUTO_FONT_SIZE;
    let lines = wrapLines(shown, inner.width, (text) => style.face.widthOfTextAtSize(text, size));
    while (style.size === 0 && size > MIN_FONT_SIZE && lines.length * size * 1.2 > inner.height) {
      size -= 0.5;
      lines = wrapLines(shown, inner.width, (text) => style.face.widthOfTextAtSize(text, size));
    }
    const ascent = style.face.heightAtSize(size, { descender: false });
    lines.forEach((line, index) => {
      const width = style.face.widthOfTextAtSize(line, size);
      const x =
        quadding === 1 ? pad + (inner.width - width) / 2 : quadding === 2 ? pad + inner.width - width : pad;
      operators.push(textRun(style, size, x, frame.height - pad - ascent - index * size * 1.2, line));
    });
  } else {
    let size = style.size > 0 ? style.size : Math.min(AUTO_FONT_SIZE, inner.height / lineRatio);
    if (style.size === 0) {
      const width = style.face.widthOfTextAtSize(shown, 1);
      if (width > 0) size = Math.min(size, inner.width / width);
      size = Math.max(MIN_FONT_SIZE, size);
    }
    const descent = (lineRatio - style.face.heightAtSize(1, { descender: false })) * size;
    const baseline = (frame.height - lineRatio * size) / 2 + descent;
    const width = style.face.widthOfTextAtSize(shown, size);
    const x = quadding === 1 ? (frame.width - width) / 2 : quadding === 2 ? frame.width - pad - width : pad;
    operators.push(textRun(style, size, x, baseline, shown));
  }
  operators.push('Q', 'EMC');
  return operators.join('\n');
}

/**
 * An option list, the selected options on a highlight. A list longer than its box starts where the
 * selected ones are in sight.
 */
function listAppearance(
  field: FieldNode,
  frame: WidgetFrame,
  style: Style,
  selected: readonly string[],
): string {
  const pad = 2 + frame.border;
  const size = style.size > 0 ? style.size : AUTO_FONT_SIZE;
  const pitch = size * 1.2;
  const ascent = style.face.heightAtSize(size, { descender: false });
  const operators = ['/Tx BMC', 'q', ...frame.chrome];
  operators.push(
    `${num(pad)} ${num(pad)} ${num(frame.width - 2 * pad)} ${num(frame.height - 2 * pad)} re W n`,
  );
  const pairs = optionPairs(field);
  const chosen = pairs.flatMap((pair, index) => (selected.includes(pair.exported) ? [index] : []));
  const rows = Math.max(1, Math.floor((frame.height - 2 * pad) / pitch));
  const last = chosen.at(-1) ?? 0;
  const first = Math.min(Math.max(0, last - rows + 1), chosen[0] ?? 0);
  pairs.slice(first).forEach((pair, index) => {
    const top = frame.height - pad - index * pitch;
    if (selected.includes(pair.exported)) {
      operators.push(
        `0.6 0.75 0.85 rg ${num(pad)} ${num(top - pitch)} ${num(frame.width - 2 * pad)} ${num(pitch)} re f`,
      );
    }
    operators.push(textRun(style, size, pad, top - (pitch - size) / 2 - ascent, pair.shown));
  });
  operators.push('Q', 'EMC');
  return operators.join('\n');
}

/** A check mark (on) or nothing (off) over the widget's chrome. */
function checkAppearance(frame: WidgetFrame, color: string, on: boolean): string {
  const operators = ['q', ...frame.chrome];
  if (on) {
    const w = frame.width;
    const h = frame.height;
    const stroke = color.replace(/ (g|rg|k)$/, (match) => match.toUpperCase());
    operators.push(
      `${stroke} ${num(Math.max(1, Math.min(w, h) * 0.1))} w 1 J 1 j`,
      `${num(w * 0.22)} ${num(h * 0.52)} m ${num(w * 0.42)} ${num(h * 0.28)} l ${num(w * 0.8)} ${num(h * 0.76)} l S`,
    );
  }
  operators.push('Q');
  return operators.join('\n');
}

/** A filled dot (on) or nothing (off) over the widget's chrome. */
function radioAppearance(frame: WidgetFrame, color: string, on: boolean): string {
  const operators = ['q', ...frame.chrome];
  if (on) {
    const r = Math.min(frame.width, frame.height) * 0.25;
    const cx = frame.width / 2;
    const cy = frame.height / 2;
    const k = r * 0.5523;
    operators.push(
      color,
      `${num(cx + r)} ${num(cy)} m`,
      `${num(cx + r)} ${num(cy + k)} ${num(cx + k)} ${num(cy + r)} ${num(cx)} ${num(cy + r)} c`,
      `${num(cx - k)} ${num(cy + r)} ${num(cx - r)} ${num(cy + k)} ${num(cx - r)} ${num(cy)} c`,
      `${num(cx - r)} ${num(cy - k)} ${num(cx - k)} ${num(cy - r)} ${num(cx)} ${num(cy - r)} c`,
      `${num(cx + k)} ${num(cy - r)} ${num(cx + r)} ${num(cy - k)} ${num(cx + r)} ${num(cy)} c f`,
    );
  }
  operators.push('Q');
  return operators.join('\n');
}

/** The embedded face, registered once per operation in `/AcroForm /DR /Font`. */
class FormFace {
  private face: EmbeddedFace | null = null;
  /** The characters of the drawn values the face has no glyph for. */
  readonly missing = new Set<string>();

  constructor(private readonly opened: WritableDocument) {}

  async get(): Promise<EmbeddedFace> {
    if (this.face !== null) return this.face;
    const { mupdf, doc } = this.opened;
    const face = await embedNotoSans(mupdf, doc);
    const form = ensureAcroForm(doc);
    dictionaryIn(doc, dictionaryIn(doc, form, 'DR'), 'Font').put(FORM_FONT, face.ref);
    this.face = face;
    return face;
  }

  /** The warning that names the characters drawn as empty boxes; nothing when there are none. */
  notes(): readonly OperationNote[] {
    if (this.missing.size === 0) return [];
    return [note('warning', 'form.note.glyphsMissing', { chars: namedCharacters([...this.missing]) })];
  }
}

/** `/AcroForm`, created (with a default appearance naming the embedded face) when missing. */
function ensureAcroForm(doc: PDFDocument): PDFObject {
  const existing = acroFormOf(doc);
  if (existing !== null) return existing;
  const catalog = resolved(doc.getTrailer().get('Root'));
  if (catalog === null)
    throw new ToolError('corrupt-document', { engine: 'mupdf', engineMessage: 'no /Root' });
  const created = doc.addObject({ Fields: [], DA: pdfText(doc, `/${FORM_FONT} 0 Tf 0 g`) });
  catalog.put('AcroForm', created);
  return created.resolve();
}

/**
 * Redraw a field's widgets from its current value. Text and choice widgets are redrawn
 * with the embedded face, and their `/DA` names it; a button keeps the on/off
 * appearances it has and only gets drawn ones where they are missing.
 */
async function updateAppearances(doc: PDFDocument, fonts: FormFace, field: FieldNode): Promise<void> {
  const kind = kindOf(field);
  const da = parseDa(readText(inherited(field.dict, 'DA')));
  if (kind === 'checkbox' || kind === 'radio') {
    const value = readName(inherited(field.dict, 'V'));
    for (const widget of field.widgets) {
      const state = onStateOf(widget.dict) ?? 'Yes';
      const appearances = resolved(widget.dict.get('AP'));
      const normal = appearances === null ? null : resolved(appearances.get('N'));
      if (
        normal === null ||
        !normal.isDictionary() ||
        normal.get(state).isNull() ||
        normal.get('Off').isNull()
      ) {
        const frame = frameOf(widget.dict);
        const draw = kind === 'checkbox' ? checkAppearance : radioAppearance;
        widget.dict.put('AP', {
          N: {
            [state]: formXObject(doc, frame, draw(frame, da.color, true), null),
            Off: formXObject(doc, frame, draw(frame, da.color, false), null),
          },
        });
      }
      widget.dict.put('AS', value === state ? state : 'Off');
    }
    return;
  }
  if (kind !== 'text' && kind !== 'dropdown' && kind !== 'optionlist') return;
  const face = await fonts.get();
  const style: Style = { face, missing: fonts.missing, size: da.size, color: da.color };
  const value = inherited(field.dict, 'V');
  const pairs = optionPairs(field);
  for (const widget of field.widgets) {
    const frame = frameOf(widget.dict);
    let content: string;
    if (kind === 'optionlist') {
      content = listAppearance(field, frame, style, textsOf(value));
    } else {
      const raw = kind === 'text' ? (readText(value) ?? '') : (textsOf(value)[0] ?? '');
      const shown = kind === 'dropdown' ? (pairs.find((pair) => pair.exported === raw)?.shown ?? raw) : raw;
      content = textAppearance(field, frame, style, shown);
    }
    widget.dict.put('AP', { N: formXObject(doc, frame, content, face) });
    widget.dict.put('DA', pdfText(doc, `/${FORM_FONT} ${num(da.size)} Tf ${da.color}`));
  }
}

/** A push button: its caption in the middle of the widget's chrome. */
function captionAppearance(frame: WidgetFrame, style: Style | null, caption: string): string {
  const operators = ['q', ...frame.chrome];
  if (style !== null) {
    const { face } = style;
    const pad = 2 + frame.border;
    const lineRatio = face.heightAtSize(1);
    const fitting = Math.min(
      AUTO_FONT_SIZE,
      Math.max(1, frame.height - 2 * pad) / lineRatio,
      Math.max(1, frame.width - 2 * pad) / face.widthOfTextAtSize(caption, 1),
    );
    const size = style.size > 0 ? style.size : Math.max(MIN_FONT_SIZE, fitting);
    const descent = (lineRatio - face.heightAtSize(1, { descender: false })) * size;
    const x = (frame.width - face.widthOfTextAtSize(caption, size)) / 2;
    operators.push(textRun(style, size, x, (frame.height - lineRatio * size) / 2 + descent, caption));
  }
  operators.push('Q');
  return operators.join('\n');
}

/**
 * Draw the visible widgets of a button field that have no appearance, each in the state it is
 * in, and count them. A widget that has one keeps it: only the file knows what its button
 * looks like.
 */
async function drawButtons(doc: PDFDocument, fonts: FormFace, field: FieldNode): Promise<number> {
  const kind = kindOf(field);
  const da = parseDa(readText(inherited(field.dict, 'DA')));
  const stateOf = ({ dict }: { readonly dict: PDFObject }) => {
    const state = readName(dict.get('AS'));
    return state === 'Off' ? null : state;
  };
  const value = readName(inherited(field.dict, 'V'));
  // A value no widget shows belongs to the widgets without a state: to every box of a check
  // box, but never to more than one button of a group.
  const unclaimed =
    value !== null &&
    value !== 'Off' &&
    (kind === 'checkbox' || field.widgets.length === 1) &&
    !field.widgets.some((widget) => stateOf(widget) === value || onStateOf(widget.dict) === value);
  let drawn = 0;
  for (const [index, { dict }] of field.widgets.entries()) {
    const normal = resolved(dict.get('AP'))?.get('N');
    if (isHiddenWidget(dict) || normal?.isNull() === false) continue;
    const frame = frameOf(dict);
    if (kind === 'button') {
      const caption = (readText(resolved(dict.get('MK'))?.get('CA')) ?? '').normalize('NFC');
      const face = caption === '' ? null : await fonts.get();
      const style = face === null ? null : { face, missing: fonts.missing, size: da.size, color: da.color };
      dict.put('AP', { N: formXObject(doc, frame, captionAppearance(frame, style, caption), face) });
    } else {
      const on = stateOf({ dict }) ?? (unclaimed && dict.get('AS').isNull() ? value : null);
      const state = on ?? (kind === 'radio' ? String(index) : 'Yes');
      const draw = kind === 'radio' ? radioAppearance : checkAppearance;
      dict.put('AP', {
        N: {
          [state]: formXObject(doc, frame, draw(frame, da.color, true), null),
          Off: formXObject(doc, frame, draw(frame, da.color, false), null),
        },
      });
      dict.put('AS', on ?? 'Off');
    }
    drawn += 1;
  }
  return drawn;
}

/**
 * Draw the visible fields whose appearance does not show their value, and count them: the text
 * and choice fields that have a value and no appearance, the list boxes with a widget `unreadable`
 * picks, or, with `all`, every one of them and the buttons without an appearance. `notes` names the
 * characters that now show as boxes, for the caller's report.
 */
export async function redrawFields(
  opened: WritableDocument,
  all: boolean,
  unreadable: (list: PDFObject) => boolean,
): Promise<{ readonly drawn: number; readonly notes: readonly OperationNote[] }> {
  const fonts = new FormFace(opened);
  const outdated = (widget: PDFObject, kind: FormFieldKind) =>
    all ||
    (widget.get('AP').isNull()
      ? !widget.getInheritable('V').isNull()
      : kind === 'optionlist' && unreadable(widget));
  let drawn = 0;
  for (const field of collectFields(opened.doc)) {
    const kind = kindOf(field);
    if (kind === 'checkbox' || kind === 'radio' || kind === 'button') {
      if (all) drawn += await drawButtons(opened.doc, fonts, field);
    } else if (
      (kind === 'text' || kind === 'dropdown' || kind === 'optionlist') &&
      field.widgets.some(({ dict, entry }) => !isHiddenWidget(dict) && outdated(entry, kind))
    ) {
      await updateAppearances(opened.doc, fonts, field);
      drawn += 1;
    }
  }
  return { drawn, notes: fonts.notes() };
}

// ---------------------------------------------------------------------------
// operations
// ---------------------------------------------------------------------------

/** Run `body` on an opened document; the document is always destroyed. */
async function withDocument<T>(
  bytes: Uint8Array,
  context: string,
  body: (opened: WritableDocument) => Promise<T>,
  password?: string,
): Promise<T> {
  const opened = await openForWrite(bytes, password);
  try {
    return await body(opened);
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') throw error;
    throw mapMupdfError(error, context);
  } finally {
    opened.doc.destroy();
  }
}

/**
 * Every field of the document, in the form's own order.
 *
 * A read: the document is opened and never saved, so a form with a hundred fields
 * costs one parse and nothing else. `password` opens a document that needs one.
 */
export async function readFormFields(
  bytes: Uint8Array,
  signal?: AbortSignal,
  password?: string,
): Promise<readonly FormFieldInfo[]> {
  return await withDocument(
    bytes,
    'form.read',
    async ({ doc }) => {
      const pages = new PageIndex(doc);
      const result: FormFieldInfo[] = [];
      for (const field of collectFields(doc)) {
        if (signal?.aborted === true) break;
        result.push(describeField(pages, field));
      }
      return result;
    },
    password,
  );
}

/**
 * The fully qualified name of every field of an opened document, the names `readFormFields`
 * reports — for a caller that already holds the document and must not parse it again.
 */
export function fieldNamesOf(doc: PDFDocument): readonly string[] {
  return collectFields(doc).map((field) => field.name);
}

/** One field's widgets as they sit on the pages: where a reader draws them. */
export interface FormWidgetInfo {
  readonly name: string;
  readonly kind: FormFieldKind;
  /** 0-based page of each widget, `null` when it cannot be resolved. */
  readonly widgets: readonly {
    readonly pageIndex: number | null;
    /** `x0, y0, x1, y1` in PDF user space (lower-left origin), ascending. */
    readonly rect: readonly [number, number, number, number];
  }[];
}

/**
 * Every field with the rectangle of each widget — what "does this field exist where it
 * should" needs, and what the field list leaves out. A read, like `readFormFields`.
 */
export async function readFormWidgets(
  bytes: Uint8Array,
  signal?: AbortSignal,
): Promise<readonly FormWidgetInfo[]> {
  return await withDocument(bytes, 'form.read', async ({ doc }) => {
    const pages = new PageIndex(doc);
    const result: FormWidgetInfo[] = [];
    for (const field of collectFields(doc)) {
      if (signal?.aborted === true) break;
      result.push({
        name: field.name,
        kind: kindOf(field),
        widgets: field.widgets.map((widget) => {
          const [ax = 0, ay = 0, bx = 0, by = 0] = readNumbers(widget.dict.get('Rect'));
          return {
            pageIndex: pages.of(widget),
            rect: [Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by)] as const,
          };
        }),
      });
    }
    return result;
  });
}

function refuseValue(name: string, message: string): never {
  throw new ToolError('value-out-of-range', {
    engine: 'mupdf',
    engineMessage: `form.fill(${name}): ${message}`,
  });
}

/** Write one fill into its field; `false` when the value does not fit the field's kind. */
function writeValue(doc: PDFDocument, field: FieldNode, { value, stateName }: FormFill): boolean {
  const kind = kindOf(field);
  if (kind === 'text' && typeof value === 'string') {
    const maxLength = inherited(field.dict, 'MaxLen');
    if (maxLength?.isNumber() === true && characterCount(value) > maxLength.asNumber()) {
      refuseValue(field.name, `${characterCount(value)} characters exceed /MaxLen ${maxLength.asNumber()}`);
    }
    field.dict.put('V', pdfText(doc, value));
    return true;
  }
  if (kind === 'checkbox' && typeof value === 'boolean') {
    field.dict.put('V', value ? (checkboxStates(field)[0] as string) : 'Off');
    return true;
  }
  if (kind === 'checkbox' && typeof value === 'string') {
    // A name from a data file (`/V /On`): `Off` is off, and the checkbox's own on-state is on.
    // Anything else is not a state of this checkbox, so it is not written.
    if (value === 'Off') {
      field.dict.put('V', 'Off');
      return true;
    }
    if (!checkboxStates(field).includes(value)) return false;
    field.dict.put('V', value);
    return true;
  }
  if ((kind === 'dropdown' || kind === 'optionlist') && typeof value !== 'boolean') {
    const chosen = typeof value === 'string' ? [value] : [...value];
    const pairs = optionPairs(field);
    const editable = kind === 'dropdown' && (flagsOf(field.dict) & FF.edit) !== 0;
    const exported = chosen.map(
      (entry) => pairs.find((pair) => pair.shown === entry || pair.exported === entry)?.exported,
    );
    if (!editable && exported.some((entry) => entry === undefined))
      refuseValue(field.name, 'not one of the options');
    const values = chosen.map((entry, index) => exported[index] ?? entry);
    if (values.length > 1 && (flagsOf(field.dict) & FF.multiSelect) === 0)
      refuseValue(field.name, 'one option only');
    const [first, ...rest] = values;
    field.dict.put(
      'V',
      first !== undefined && rest.length === 0
        ? pdfText(doc, first)
        : values.map((entry) => pdfText(doc, entry)),
    );
    field.dict.delete('I');
    return true;
  }
  if (kind === 'radio' && typeof value === 'boolean') {
    // `/V /Off` clears the group; `/V /Yes` (read as `true`) picks the widget whose on-state is `Yes`.
    if (!value) {
      field.dict.put('V', 'Off');
      return true;
    }
    if (!radioOptions(field).some((entry) => entry.state === 'Yes')) return false;
    field.dict.put('V', 'Yes');
    return true;
  }
  if (kind === 'radio' && typeof value === 'string') {
    // A text is an option's text. A **name** (`/V /2`) is a widget's state — which is not the
    // option of the same spelling when `/Opt` is present (`/Opt [(1)(2)(3)]`, states `/0 /1 /2`) —
    // and only a name no widget has falls back to an option's text.
    const options = radioOptions(field);
    const option =
      stateName === undefined
        ? options.find((entry) => entry.option === value)
        : (options.find((entry) => entry.state === stateName) ??
          options.find((entry) => entry.option === value));
    if (option === undefined) refuseValue(field.name, 'not one of the options');
    field.dict.put('V', option.state);
    return true;
  }
  return false;
}

/**
 * Fill the named fields.
 *
 * Unknown names are reported rather than ignored: an FDF round trip against the
 * wrong document is a real failure mode, and a silently dropped value is the one
 * outcome a form tool must not produce. Appearance updates are attempted once per
 * written field (one embedded font), and their failure is a warning, not a lost value.
 */
export async function fillFormFields(
  bytes: Uint8Array,
  fills: readonly FormFill[],
  context: OperationContext,
): Promise<OperationOutcome> {
  return (await fillCounted(bytes, fills, context)).outcome;
}

/** {@link fillFormFields} and how many of the fills were written (not found, or of the wrong kind, are not). */
async function fillCounted(
  bytes: Uint8Array,
  fills: readonly FormFill[],
  context: OperationContext,
): Promise<{ readonly outcome: OperationOutcome; readonly written: number }> {
  return await withDocument(bytes, 'form.fill', async (opened) => {
    const { doc } = opened;
    const fields = collectFields(doc);
    const notes: ReturnType<typeof note>[] = [];
    const applied: FieldNode[] = [];
    const missing: string[] = [];

    for (const [index, fill] of fills.entries()) {
      throwIfAborted(context.signal);
      const field = fields.find((candidate) => candidate.name === fill.name);
      if (field === undefined || !writeValue(doc, field, fill)) {
        missing.push(fill.name);
        continue;
      }
      applied.push(field);
      context.onProgress?.({
        phase: 'forms',
        labelKey: 'op.progress.forms',
        done: index + 1,
        total: fills.length,
      });
    }

    let appearancesUpdated = false;
    const fonts = new FormFace(opened);
    if (applied.length > 0) {
      try {
        for (const field of applied) await updateAppearances(doc, fonts, field);
        appearancesUpdated = true;
      } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') throw error;
        // A missing font asset must not lose the value the user typed: the value is
        // already in the field dictionary and only the drawn form is stale.
      }
    }

    // A static XFA form keeps its data apart from the widgets; an XFA-aware reader draws the
    // data, so the values written above must reach it too (see xfa-data.ts).
    const xfaPlan =
      applied.length > 0 && hasXfaEntry(doc)
        ? (await loadXfa()).syncXfaInDocument(
            doc,
            xfaSnapshotsOf(doc),
            new Set(applied.map((field) => field.name)),
          )
        : null;
    dropUsageRights(doc);
    const saved = saveRewrite(doc, 'form.save');
    notes.push(note('changed', 'form.note.filled', { count: applied.length }));
    notes.push(note('preserved', 'form.note.structure'));
    if (xfaPlan !== null && xfaPlan.changed.length > 0) {
      notes.push(note('changed', 'xfa.note.synced', { count: xfaPlan.changed.length }));
    }
    if (xfaPlan !== null && xfaPlan.skipped.length > 0) {
      notes.push(note('warning', 'xfa.note.notSynced', { count: xfaPlan.skipped.length }));
    }
    if (missing.length > 0) notes.push(note('warning', 'form.note.missing', { count: missing.length }));
    notes.push(
      appearancesUpdated
        ? note('preserved', 'form.note.appearanceNoto')
        : note('warning', 'form.note.appearance'),
      ...fonts.notes(),
    );
    return {
      outcome: {
        bytes: saved,
        report: {
          engine: 'mupdf',
          steps:
            xfaPlan !== null && xfaPlan.changed.length > 0
              ? ['load', 'form.setText', 'xfa.datasets', 'save']
              : ['load', 'form.setText', 'save'],
          notes,
          inputBytes: bytes.byteLength,
          outputBytes: saved.byteLength,
          pageCount: doc.countPages(),
          incremental: false,
        },
      },
      written: applied.length,
    };
  });
}

/** Whether `inner` lies in `outer`, but for rounding. */
function isWithin(outer: PageGeometry['box'], inner: PageGeometry['box']): boolean {
  const slack = 0.01;
  return (
    inner.x >= outer.x - slack &&
    inner.y >= outer.y - slack &&
    inner.x + inner.width <= outer.x + outer.width + slack &&
    inner.y + inner.height <= outer.y + outer.height + slack
  );
}

/**
 * Create fields ("creation").
 *
 * Every widget gets a black border on white and an appearance drawn with the embedded
 * Noto Sans, so a Turkish default value is legible and encodable.
 */
export async function createFormFields(
  bytes: Uint8Array,
  fields: readonly FieldCreation[],
  context: OperationContext,
): Promise<OperationOutcome> {
  return await withDocument(bytes, 'form.create', async (opened) => {
    const { doc } = opened;
    const pages = pageObjects(doc);
    const pageCount = pages.length;
    const created: string[] = [];
    const fonts = new FormFace(opened);
    // Every name in use, read once: a created field's name is its whole qualified name (a period
    // is refused below), so adding it here is what the form would report for it.
    const taken = new Set(fieldNamesOf(doc));
    /** The fields with a widget that is not wholly on the visible page. */
    const outside = new Set<string>();

    for (const [index, spec] of fields.entries()) {
      throwIfAborted(context.signal);
      const page = pages[spec.pageIndex];
      if (page === undefined) {
        throw new ToolError('range-invalid', {
          engine: 'mupdf',
          engineMessage: `field ${spec.name} targets page ${spec.pageIndex + 1} of ${pageCount}`,
        });
      }
      const geometry = pageGeometry(page);
      const [x, y, width, height] = spec.rect;
      if (width <= 0 || height <= 0) {
        throw new ToolError('value-out-of-range', {
          engine: 'mupdf',
          engineMessage: `field ${spec.name} has a non-positive size (${width}x${height})`,
        });
      }
      if (spec.name.trim() === '' || spec.name.includes('.')) {
        throw new ToolError('field-name-invalid', {
          engine: 'mupdf',
          engineMessage: `field name "${spec.name}" is empty or contains a period`,
        });
      }
      if (taken.has(spec.name)) {
        throw new ToolError('field-name-taken', {
          engine: 'mupdf',
          engineMessage: `a field named ${spec.name} already exists`,
          params: { name: spec.name },
        });
      }
      const options = spec.options ?? [];
      if (['dropdown', 'optionlist', 'radio'].includes(spec.kind) && options.length === 0) {
        throw new ToolError('options-missing', {
          engine: 'mupdf',
          engineMessage: `${spec.kind} ${spec.name} was created without options`,
        });
      }
      await fonts.get();
      const form = ensureAcroForm(doc);
      const unit = spec.displayed === true ? userUnitOf(page) : 1;
      const size = Math.min(Math.max(spec.fontSize ?? 12, MIN_FONT_SIZE), MAX_FONT_SIZE) / unit;
      const rotation = spec.displayed === true ? geometry.rotation : (spec.rotation ?? 0);
      const turn = rotation === 0 ? {} : { R: rotation };
      const chrome =
        spec.plain === true
          ? Object.keys(turn).length === 0
            ? {}
            : { MK: turn }
          : { MK: { BC: [0, 0, 0], BG: [1, 1, 1], ...turn }, BS: { W: 1 } };
      const widget = (rect: FieldCreation['rect'], extra: Record<string, unknown>) => {
        const asked = { x: rect[0] / unit, y: rect[1] / unit, width: rect[2] / unit, height: rect[3] / unit };
        const place = spec.displayed === true ? displayToUserRect(geometry, asked) : asked;
        if (!isWithin(geometry.box, place)) outside.add(spec.name);
        return doc.addObject({
          Type: 'Annot',
          Subtype: 'Widget',
          Rect: [place.x, place.y, place.x + place.width, place.y + place.height],
          P: page,
          F: 4,
          ...chrome,
          ...extra,
        });
      };
      const required = spec.required === true ? FF.required : 0;
      const da = pdfText(doc, `/${FORM_FONT} ${num(size)} Tf 0 g`);
      const title = pdfText(doc, spec.name);
      let entry: PDFObject;
      let widgets: PDFObject[];

      switch (spec.kind) {
        case 'checkbox': {
          const checked = spec.defaultValue === 'true' || spec.defaultValue === '1';
          entry = widget(spec.rect, {
            FT: 'Btn',
            T: title,
            Ff: required,
            V: checked ? 'Yes' : 'Off',
            DA: da,
          });
          widgets = [entry];
          break;
        }
        case 'radio': {
          // One option per slot so the group is usable the moment it exists; a single
          // widget per option is what a reader expects from a group. The on-states are
          // indices and `/Opt` carries the option texts, so any option text works.
          const chosen = spec.defaultValue === undefined ? -1 : options.indexOf(spec.defaultValue);
          entry = doc.addObject({
            FT: 'Btn',
            T: title,
            Ff: FF.radio | FF.noToggleToOff | required,
            V: chosen < 0 ? 'Off' : String(chosen),
            Opt: options.map((option) => pdfText(doc, option)),
            DA: da,
            Kids: [],
          });
          const slot = Math.max(height / options.length, 12);
          widgets = options.map((_option, optionIndex) => {
            const top = y + height - optionIndex * slot;
            const own = spec.optionRects?.[optionIndex];
            const kid = widget(own ?? [x, top - slot, Math.min(width, slot), slot], { Parent: entry });
            entry.get('Kids').push(kid);
            return kid;
          });
          // Each kid's on-state is its index: drawn here, because a button's on-state is
          // read from the appearance it has.
          for (const [optionIndex, kid] of widgets.entries()) {
            const frame = frameOf(kid);
            kid.put('AP', {
              N: {
                [String(optionIndex)]: formXObject(doc, frame, radioAppearance(frame, '0 g', true), null),
                Off: formXObject(doc, frame, radioAppearance(frame, '0 g', false), null),
              },
            });
          }
          break;
        }
        case 'dropdown':
        case 'optionlist': {
          const selected =
            spec.defaultValue !== undefined && options.includes(spec.defaultValue) ? spec.defaultValue : null;
          entry = widget(spec.rect, {
            FT: 'Ch',
            T: title,
            Ff: (spec.kind === 'dropdown' ? FF.combo : 0) | required,
            Opt: options.map((option) => pdfText(doc, option)),
            DA: da,
            ...(selected === null ? {} : { V: pdfText(doc, selected) }),
          });
          widgets = [entry];
          break;
        }
        case 'signature': {
          entry = widget(spec.rect, { FT: 'Sig', T: title, Ff: required });
          widgets = [entry];
          break;
        }
        default: {
          const comb = spec.comb !== undefined && spec.comb > 1 ? Math.floor(spec.comb) : 0;
          entry = widget(spec.rect, {
            FT: 'Tx',
            T: title,
            Ff: required | (spec.multiline === true ? FF.multiline : 0) | (comb > 0 ? FF.comb : 0),
            ...(comb > 0 ? { MaxLen: comb } : {}),
            DA: da,
            ...(spec.defaultValue === undefined ? {} : { V: pdfText(doc, spec.defaultValue) }),
          });
          widgets = [entry];
          break;
        }
      }

      arrayIn(doc, form, 'Fields').push(entry);
      const annots = annotsOf(doc, page, true);
      for (const kid of widgets) annots?.push(kid);
      await updateAppearances(doc, fonts, {
        name: spec.name,
        dict: entry.resolve(),
        entry,
        holder: arrayIn(doc, form, 'Fields'),
        widgets: widgets.map((kid) => ({ dict: kid.resolve(), entry: kid })),
        ancestors: [],
      });
      created.push(spec.name);
      taken.add(spec.name);
      context.onProgress?.({
        phase: 'forms',
        labelKey: 'op.progress.forms',
        done: index + 1,
        total: fields.length,
      });
    }

    dropUsageRights(doc);
    const saved = saveRewrite(doc, 'form.save');
    return {
      bytes: saved,
      report: {
        engine: 'mupdf',
        steps: ['load', 'form.createField', 'save'],
        notes: [
          note('changed', 'form.note.created', { count: created.length }),
          note('warning', 'form.note.createdAppearance'),
          ...(outside.size === 0
            ? []
            : [note('warning', 'form.note.outsidePage', { names: [...outside].join(', ') })]),
          ...fonts.notes(),
        ],
        inputBytes: bytes.byteLength,
        outputBytes: saved.byteLength,
        pageCount,
        incremental: false,
      },
    };
  });
}

/** Lock or require fields ("locking"). */
export async function setFieldFlags(
  bytes: Uint8Array,
  names: readonly string[],
  flags: { readonly readOnly?: boolean; readonly required?: boolean },
  context: OperationContext,
): Promise<OperationOutcome> {
  return await withDocument(bytes, 'form.flags', async ({ doc }) => {
    const fields = collectFields(doc);
    const changed: string[] = [];
    for (const [index, name] of names.entries()) {
      throwIfAborted(context.signal);
      const field = fields.find((candidate) => candidate.name === name);
      if (field === undefined) continue;
      let value = flagsOf(field.dict);
      if (flags.readOnly !== undefined) value = flags.readOnly ? value | FF.readOnly : value & ~FF.readOnly;
      if (flags.required !== undefined) value = flags.required ? value | FF.required : value & ~FF.required;
      field.dict.put('Ff', value);
      changed.push(name);
      context.onProgress?.({
        phase: 'forms',
        labelKey: 'op.progress.forms',
        done: index + 1,
        total: names.length,
      });
    }
    dropUsageRights(doc);
    const saved = saveRewrite(doc, 'form.save');
    return {
      bytes: saved,
      report: {
        engine: 'mupdf',
        steps: ['load', 'form.setFlags', 'save'],
        notes: [note('changed', 'form.note.flagged', { count: changed.length })],
        inputBytes: bytes.byteLength,
        outputBytes: saved.byteLength,
        pageCount: doc.countPages(),
        incremental: false,
      },
    };
  });
}

/** The appearance stream a widget shows now: `/AP /N`, through `/AS` when it is a state dictionary. */
function shownAppearance(widget: PDFObject): PDFObject | null {
  const appearances = resolved(widget.get('AP'));
  if (appearances === null) return null;
  const normal = appearances.get('N');
  if (normal.isStream()) return normal;
  const states = resolved(normal);
  const state = readName(widget.get('AS'));
  if (states === null || !states.isDictionary() || state === null) return null;
  const chosen = states.get(state);
  return chosen.isStream() ? chosen : null;
}

/** Remove every entry of an array that references one of `numbers`, in one pass; how many went. */
function removeEntries(array: PDFObject | null, numbers: ReadonlySet<number>): number {
  if (array === null || !array.isArray()) return 0;
  let removed = 0;
  for (let index = array.length - 1; index >= 0; index -= 1) {
    const entry = array.get(index);
    if (entry.isIndirect() && numbers.has(entry.asIndirect())) {
      array.delete(index);
      removed += 1;
    }
  }
  return removed;
}

/** A widget a reader never shows: the Hidden or the NoView annotation flag is set. */
function isHiddenWidget(widget: PDFObject): boolean {
  const flags = resolved(widget.get('F'));
  return flags?.isNumber() === true && (flags.asNumber() & (ANNOT_HIDDEN | ANNOT_NO_VIEW)) !== 0;
}

/** Whether `/Kids` still names a dictionary: a field with none is a field of nothing. */
function hasKidDictionary(kids: PDFObject): boolean {
  for (let index = 0; index < kids.length; index += 1) {
    if (resolved(kids.get(index))?.isDictionary() === true) return true;
  }
  return false;
}

/**
 * The decoded text of a stream, `null` when it cannot be read. `entry` is the stream's own
 * reference: a stream is only a stream by reference, not through `resolve()`.
 */
function streamText(entry: PDFObject): string | null {
  try {
    const buffer = entry.readStream();
    try {
      return buffer.asString();
    } finally {
      buffer.destroy();
    }
  } catch {
    return null;
  }
}

/**
 * Whether an appearance draws nothing a value could be: no text-showing operator (`Tj`, `TJ`,
 * or a string followed by `'` or `"`) and no nested form. The empty `/AP` another tool leaves
 * behind on a field it filled by `/V` alone. An appearance that cannot be read is taken as
 * drawn: it is kept as it is.
 */
function appearanceIsBlank(appearance: PDFObject): boolean {
  const content = streamText(appearance);
  return content !== null && !/(?:^|[^A-Za-z0-9])(?:Tj|TJ|Do)(?![A-Za-z0-9])|[)>]\s*['"]/.test(content);
}

/**
 * A text or choice field (`kind`) that holds a value while a widget of it draws none. Buttons
 * are not asked: their state is `/AS`.
 */
function hasStaleAppearance(
  field: FieldNode,
  kind: FormFieldKind,
  widgets: readonly { readonly dict: PDFObject }[],
): boolean {
  const value = inherited(field.dict, 'V');
  const filled =
    kind === 'text' ? (readText(value) ?? '') !== '' : textsOf(value).some((text) => text !== '');
  if (!filled) return false;
  return widgets.some((widget) => {
    const appearance = shownAppearance(widget.dict);
    return appearance !== null && appearanceIsBlank(appearance);
  });
}

/**
 * Flatten fields into the page content.
 *
 * `names: null` selects every field. Unsupported fields and appearance failures
 * refuse the entire operation; only the disposable document is ever mutated.
 * Selected widgets are painted before removal; other fields stay editable.
 */
export async function flattenForm(
  bytes: Uint8Array,
  names: readonly string[] | null,
  context: OperationContext,
): Promise<OperationOutcome> {
  throwIfAborted(context.signal);
  return await withDocument(bytes, 'form.flatten', async (opened) => {
    const { doc } = opened;
    const fields = collectFields(doc);
    // A form with XFA is flattened through its AcroForm half. A dynamic one has none: its
    // pages are the XFA template alone, which only the XFA flatten (xfa-flatten.ts) can draw.
    const hasXfa = hasXfaEntry(doc);
    if (hasXfa && fields.length === 0) {
      throw new ToolError('xfa-dynamic', { engine: 'mupdf', engineMessage: 'dynamic XFA form' });
    }
    const byName = new Map<string, FieldNode>();
    if (names !== null) {
      for (const field of fields) {
        if (!byName.has(field.name)) byName.set(field.name, field);
      }
    }
    const selected =
      names === null
        ? fields
        : [...new Set(names)].map((name) => {
            const field = byName.get(name);
            if (field === undefined) {
              throw new ToolError('selection-empty', {
                engine: 'mupdf',
                engineMessage: `no field named ${name}`,
              });
            }
            return field;
          });
    if (selected.length === 0) throw new ToolError('selection-empty', { engine: 'mupdf' });
    const flattenable: readonly FormFieldKind[] = ['text', 'checkbox', 'dropdown', 'radio', 'optionlist'];
    if (selected.some((field) => !flattenable.includes(kindOf(field)))) {
      throw new ToolError('unsupported', {
        engine: 'mupdf',
        engineMessage: 'Unsupported flatten field or XFA form',
      });
    }

    const pageIndex = new PageIndex(doc);
    const flag = resolved(acroFormOf(doc)?.get('NeedAppearances'));
    // `/NeedAppearances true`: whoever wrote the form says its drawn values are not to be trusted.
    const needAppearances = flag?.isBoolean() === true && flag.asBoolean();
    const fonts = new FormFace(opened);
    let appearancesUpdated = false;
    let hiddenCount = 0;
    // Everything a page gains and loses is collected first and written once per page, and every
    // array entry that goes is removed in one pass per array.
    const pageChanges = new Map<number, { page: PDFObject; painted: string[]; widgets: Set<number> }>();
    const changesOf = (index: number) => {
      const existing = pageChanges.get(index);
      if (existing !== undefined) return existing;
      const created = { page: pageIndex.at(index), painted: [] as string[], widgets: new Set<number>() };
      pageChanges.set(index, created);
      return created;
    };
    const detached = new Map<PDFObject, Set<number>>();
    for (const field of selected) {
      throwIfAborted(context.signal);
      if (field.widgets.length === 0) {
        throw new ToolError('unsupported', {
          engine: 'mupdf',
          engineMessage: 'Field has no visible widgets',
        });
      }
      // A hidden widget is not drawn, so it needs no appearance either.
      const visible = field.widgets.filter((widget) => !isHiddenWidget(widget.dict));
      // Appearances carry document-specific styling and are kept. They are drawn again, with the
      // face that can encode Turkish values, where there is none to keep and — for text and
      // choice fields, whose drawn value is what `/V` says — where the form says they are stale
      // (`/NeedAppearances`) or a value sits under an empty one. A button's state is `/AS`,
      // which that flag does not speak for.
      const kind = kindOf(field);
      const textual = kind === 'text' || kind === 'dropdown' || kind === 'optionlist';
      if (
        visible.some((widget) => shownAppearance(widget.dict) === null) ||
        (visible.length > 0 && textual && (needAppearances || hasStaleAppearance(field, kind, visible)))
      ) {
        await updateAppearances(doc, fonts, field);
        appearancesUpdated = true;
      }
      for (const widget of field.widgets) {
        const pageNumber = pageIndex.of(widget);
        if (isHiddenWidget(widget.dict)) {
          // Nothing is painted, and the widget goes with its field. One that no page holds has
          // nothing to come off.
          hiddenCount += 1;
          if (pageNumber !== null && widget.entry.isIndirect()) {
            changesOf(pageNumber).widgets.add(widget.entry.asIndirect());
          }
          continue;
        }
        if (pageNumber === null) {
          throw new ToolError('corrupt-document', { engine: 'mupdf', engineMessage: 'Widget page missing' });
        }
        const changes = changesOf(pageNumber);
        const page = changes.page;
        const appearance = shownAppearance(widget.dict);
        // An off-state button with no drawn off appearance simply shows nothing.
        if (appearance !== null) {
          const stream = resolved(appearance);
          const [bx0 = 0, by0 = 0, bx1 = 0, by1 = 0] = readNumbers(stream?.get('BBox'));
          const matrix = readNumbers(stream?.get('Matrix'));
          const [a = 1, b = 0, c = 0, d = 1, e = 0, f = 0] =
            matrix.length === 6 ? matrix : [1, 0, 0, 1, 0, 0];
          const corners = [
            [bx0, by0],
            [bx1, by0],
            [bx0, by1],
            [bx1, by1],
          ] as const;
          const xs = corners.map(([x, y]) => a * x + c * y + e);
          const ys = corners.map(([x, y]) => b * x + d * y + f);
          const x0 = Math.min(...xs);
          const y0 = Math.min(...ys);
          const width = Math.max(...xs) - x0;
          const height = Math.max(...ys) - y0;
          const [rx0 = 0, ry0 = 0, rx1 = 0, ry1 = 0] = readNumbers(widget.dict.get('Rect'));
          const rect = {
            x: Math.min(rx0, rx1),
            y: Math.min(ry0, ry1),
            width: Math.abs(rx1 - rx0),
            height: Math.abs(ry1 - ry0),
          };
          if (
            ![width, height, rect.width, rect.height].every((value) => Number.isFinite(value) && value > 0)
          ) {
            throw new ToolError('corrupt-document', {
              engine: 'mupdf',
              engineMessage: 'Invalid widget appearance bounds',
            });
          }
          const sx = rect.width / width;
          const sy = rect.height / height;
          const key = addPageResource(doc, page, 'XObject', 'FlatWidget', appearance);
          changes.painted.push(
            `q ${num(sx)} 0 0 ${num(sy)} ${num(rect.x - sx * x0)} ${num(rect.y - sy * y0)} cm /${key} Do Q`,
          );
        }
        if (widget.entry.isIndirect()) changes.widgets.add(widget.entry.asIndirect());
      }
      if (field.entry.isIndirect()) {
        const numbers = detached.get(field.holder) ?? new Set<number>();
        numbers.add(field.entry.asIndirect());
        detached.set(field.holder, numbers);
      }
    }
    for (const { page, painted, widgets } of pageChanges.values()) {
      if (painted.length > 0) appendPageContent(doc, page, painted.join('\n'));
      removeEntries(annotsOf(doc, page), widgets);
    }
    for (const [holder, numbers] of detached) removeEntries(holder, numbers);
    // A parent whose last child field went is a field of nothing: it leaves `/Fields` (or its own
    // parent's `/Kids`) too, all the way up, so the form does not list a phantom and a second
    // "flatten all" has nothing to refuse.
    for (const field of selected) {
      for (const ancestor of field.ancestors) {
        if (hasKidDictionary(ancestor.kids) || !ancestor.entry.isIndirect()) break;
        if (removeEntries(ancestor.holder, new Set([ancestor.entry.asIndirect()])) === 0) break;
      }
    }
    throwIfAborted(context.signal);
    // The XFA would redraw every field from its data, flattened or not: it goes.
    if (hasXfa) (await loadXfa()).removeXfaEntries(doc);

    dropUsageRights(doc);
    const saved = saveRewrite(doc, 'form.save');
    return {
      bytes: saved,
      report: {
        engine: 'mupdf',
        steps: ['load', 'form.flatten', 'save'],
        notes: [
          note('changed', 'form.note.flattened', { count: selected.length }),
          note('lost', 'form.note.flattenFieldsGone'),
          ...(hiddenCount > 0 ? [note('changed', 'form.note.flattenHidden', { count: hiddenCount })] : []),
          ...(hasXfa ? [note('lost', 'xfa.note.removed')] : []),
          ...(appearancesUpdated ? [note('preserved', 'form.note.appearanceNoto')] : []),
        ],
        inputBytes: bytes.byteLength,
        outputBytes: saved.byteLength,
        pageCount: doc.countPages(),
        incremental: false,
      },
    };
  });
}

// ---------------------------------------------------------------------------
// calculation fields
// ---------------------------------------------------------------------------

/**
 * A four-function calculator over the form's own fields — the *simple* subset
 * a form needs, and no more.
 *
 * Grammar, in full:
 *
 * ```
 * expr    := term (('+' | '-') term)*
 * term    := unary (('*' | '/') unary)*
 * unary   := '-' unary | primary
 * primary := number | ident | 'min' '(' expr ',' expr ')' | 'max' '(' expr ',' expr ')' | '(' expr ')'
 * number  := [0-9]+ ('.' [0-9]+)?
 * ident   := [A-Za-z_] [A-Za-z0-9_.]*
 * ```
 *
 * An identifier without a value is `0` (`applyCalculations` refuses a name the form does not
 * have before it evaluates anything), a division by zero is `0` rather than `Infinity`, and any
 * non-finite result is `0` — a field that shows `NaN` is worse than a field that
 * shows nothing. A malformed expression throws `value-out-of-range` naming the
 * offending token, because "the calculation is broken" is not a user sentence.
 *
 * Deliberately not implemented: PDF JavaScript (`AFSimple_Calculate`) and the
 * full Acrobat formula language. Executing embedded form scripts is off by
 * decision, and a calculator we cannot test is not worth
 * shipping.
 */
export function evaluateCalculation(expression: string, values: Readonly<Record<string, number>>): number {
  const tokens = tokenize(expression);
  let position = 0;

  const peek = (): string | undefined => tokens[position];
  const next = (): string | undefined => {
    const token = tokens[position];
    position += 1;
    return token;
  };
  const fail = (token: string | undefined): never => {
    throw new ToolError('value-out-of-range', {
      engine: 'model',
      engineMessage: `calculation: unexpected token "${token ?? 'end of expression'}"`,
    });
  };

  const primary = (): number => {
    const token = next();
    if (token === undefined) return fail(token);
    if (token === '-') return -primary();
    if (token === '(') {
      const value = sum();
      if (peek() !== ')') fail(peek());
      next();
      return value;
    }
    if (token === 'min' || token === 'max') {
      const open = next();
      if (open !== '(') return fail(open);
      const a = sum();
      const comma = next();
      if (comma !== ',') return fail(comma);
      const b = sum();
      const close = next();
      if (close !== ')') return fail(close);
      return token === 'min' ? Math.min(a, b) : Math.max(a, b);
    }
    if (/^[0-9]/.test(token)) return Number.parseFloat(token);
    if (/^[A-Za-z_]/.test(token)) return values[token] ?? 0;
    return fail(token);
  };

  const product = (): number => {
    let value = primary();
    for (;;) {
      const token = peek();
      if (token === '*') {
        next();
        value *= primary();
        continue;
      }
      if (token === '/') {
        next();
        const divisor = primary();
        value = divisor === 0 ? 0 : value / divisor;
        continue;
      }
      return value;
    }
  };

  const sum = (): number => {
    let value = product();
    for (;;) {
      const token = peek();
      if (token === '+') {
        next();
        value += product();
        continue;
      }
      if (token === '-') {
        next();
        value -= product();
        continue;
      }
      return value;
    }
  };

  const result = sum();
  if (position !== tokens.length) fail(peek());
  return Number.isFinite(result) ? result : 0;
}

/** The field names an expression reads, each once. */
export function calculationNames(expression: string): readonly string[] {
  const names = tokenize(expression).filter((token) => /^[A-Za-z_]/.test(token));
  return [...new Set(names)].filter((name) => name !== 'min' && name !== 'max');
}

/** Numbers, identifiers, the four operators, parentheses and the comma. */
function tokenize(expression: string): string[] {
  const tokens: string[] = [];
  let index = 0;
  while (index < expression.length) {
    const char = expression[index] as string;
    if (/\s/.test(char)) {
      index += 1;
      continue;
    }
    if (/[0-9.]/.test(char)) {
      let end = index;
      while (end < expression.length && /[0-9.]/.test(expression[end] as string)) end += 1;
      const text = expression.slice(index, end);
      if (!/^[0-9]+(\.[0-9]+)?$/.test(text)) {
        throw new ToolError('value-out-of-range', {
          engine: 'model',
          engineMessage: `calculation: malformed number "${text}"`,
        });
      }
      tokens.push(text);
      index = end;
      continue;
    }
    if (/[A-Za-z_]/.test(char)) {
      let end = index;
      while (end < expression.length && /[A-Za-z0-9_.]/.test(expression[end] as string)) end += 1;
      tokens.push(expression.slice(index, end));
      index = end;
      continue;
    }
    if ('+-*/(),'.includes(char)) {
      tokens.push(char);
      index += 1;
      continue;
    }
    throw new ToolError('value-out-of-range', {
      engine: 'model',
      engineMessage: `calculation: unexpected character "${char}"`,
    });
  }
  if (tokens.length === 0) {
    throw new ToolError('value-out-of-range', {
      engine: 'model',
      engineMessage: 'calculation: empty expression',
    });
  }
  return tokens;
}

/**
 * The separators of Acrobat's `AFNumber_Format(nDec, sepStyle, …)`: `0` is `1,234.56`, `1` is
 * `1234.56`, `2` is `1.234,56`, `3` is `1234,56` and `4` is `1'234.56`. `shape` is what a
 * number written in that style looks like.
 */
export type SeparatorStyle = 0 | 1 | 2 | 3 | 4;
const SEPARATOR_STYLES: Record<
  SeparatorStyle,
  { readonly shape: RegExp; readonly thousands: string; readonly decimal: string }
> = {
  0: { shape: /^(?:\d+|[1-9]\d{0,2}(?:,\d{3})+)(?:\.\d+)?$/, thousands: ',', decimal: '.' },
  1: { shape: /^\d+(?:\.\d+)?$/, thousands: '', decimal: '.' },
  2: { shape: /^(?:\d+|[1-9]\d{0,2}(?:\.\d{3})+)(?:,\d+)?$/, thousands: '.', decimal: ',' },
  3: { shape: /^\d+(?:,\d+)?$/, thousands: '', decimal: ',' },
  4: { shape: /^(?:\d+|[1-9]\d{0,2}(?:['’]\d{3})+)(?:\.\d+)?$/, thousands: "'’", decimal: '.' },
};

/**
 * The number a form field's text holds, `NaN` when it starts with none (trailing text is
 * ignored, as `parseFloat` does).
 *
 * With the field's `AFNumber_Format` separator style the text is read in that style, so
 * `1.234,56` under style 2 is 1234.56 and `1.234` is 1234; a grouped number never starts with a
 * zero, so `0.125` is a fraction under every style. Text that is not written in the
 * style (a calculation stored `1235.56` in a style-2 field) and every field without a style
 * go by the separators the text itself shows: when both `.` and `,` appear the **last** one is
 * the decimal separator and the other groups thousands; one kind that repeats groups
 * thousands (`1,234,567`); one kind that appears once is the decimal separator (`12,5`).
 */
export function parseFormNumber(text: string, style: SeparatorStyle | null = null): number {
  const found = /^\s*([-+]?)(\d[\d.,'’]*|[.,]\d+)/.exec(text);
  if (found === null) return Number.NaN;
  const sign = found[1] === '-' ? -1 : 1;
  const token = found[2] as string;

  const styled = style === null ? undefined : SEPARATOR_STYLES[style];
  if (styled?.shape.test(token)) {
    const plain = [...token]
      .filter((character) => !styled.thousands.includes(character))
      .map((character) => (character === styled.decimal ? '.' : character))
      .join('');
    return sign * Number.parseFloat(plain);
  }

  const bare = token.replace(/['’]/g, '');
  const lastDot = bare.lastIndexOf('.');
  const lastComma = bare.lastIndexOf(',');
  let decimalAt = Math.max(lastDot, lastComma);
  if (decimalAt >= 0 && (lastDot < 0 || lastComma < 0)) {
    // One kind of separator only: it repeats (thousands) or it stands alone (the decimal one).
    const only = lastDot >= 0 ? '.' : ',';
    if (bare.indexOf(only) !== bare.lastIndexOf(only)) decimalAt = -1;
  }
  const integer = (decimalAt < 0 ? bare : bare.slice(0, decimalAt)).replace(/[.,]/g, '');
  const fraction = decimalAt < 0 ? '' : bare.slice(decimalAt + 1);
  return sign * Number.parseFloat(`${integer === '' ? '0' : integer}.${fraction === '' ? '0' : fraction}`);
}

/** `AFNumber_Format(nDec, sepStyle, …)` in a format action's script: captures `sepStyle`. */
const NUMBER_FORMAT_CALL = /AFNumber_Format\s*\(\s*\d+\s*,\s*([0-4])\b/;

/** The `sepStyle` of a field's `AFNumber_Format` (its format action), or `null` without one. */
function separatorStyleOf(field: FieldNode): SeparatorStyle | null {
  for (const dict of [field.dict, ...field.widgets.map((widget) => widget.dict)]) {
    const actions = resolved(dict.get('AA'));
    const format = actions === null ? null : resolved(actions.get('F'));
    const script = format === null ? null : format.get('JS');
    if (script === null || script.isNull()) continue;
    // The script is a string or a stream; a stream that cannot be read says nothing about the
    // style, and the text's own separators decide.
    const source = script.isStream() ? streamText(script) : readText(script);
    const style = source === null ? undefined : NUMBER_FORMAT_CALL.exec(source)?.[1];
    if (style !== undefined) return Number(style) as SeparatorStyle;
  }
  return null;
}

/**
 * Read the current values as numbers, then write each target's result. A target or an operand the
 * form has no field for is refused (`field-unknown`, naming it): counted as 0, a misspelled name
 * would write a wrong total.
 */
export async function applyCalculations(
  bytes: Uint8Array,
  calculations: readonly FormCalculation[],
  context: OperationContext,
): Promise<OperationOutcome & { readonly results: Readonly<Record<string, string>> }> {
  return await withDocument(bytes, 'form.calculate', async (opened) => {
    const { doc } = opened;
    const fields = collectFields(doc);
    const values: Record<string, number> = {};
    for (const field of fields) {
      const raw = readFieldValue(field);
      const text = typeof raw === 'string' ? raw : Array.isArray(raw) ? raw.join('') : '';
      // The field's own separator style is looked up only for a text that has separators.
      const parsed = parseFormNumber(text, /[.,'’]/.test(text) ? separatorStyleOf(field) : null);
      values[field.name] = Number.isFinite(parsed) ? parsed : 0;
    }

    const known = new Set(fields.map((field) => field.name));
    const unknown = calculations
      .flatMap(({ target, expression }) => [target, ...calculationNames(expression)])
      .filter((name) => !known.has(name));
    if (unknown.length > 0) {
      const names = [...new Set(unknown)].join(', ');
      throw new ToolError('field-unknown', {
        engine: 'mupdf',
        engineMessage: `calculation: no field named ${names}`,
        params: { names },
      });
    }

    const results: Record<string, string> = {};
    const written: FieldNode[] = [];
    for (const [index, calculation] of calculations.entries()) {
      throwIfAborted(context.signal);
      const result = evaluateCalculation(calculation.expression, values);
      // Two decimals, trailing zeros removed: a money field and a page count both
      // read naturally and neither gains fake precision.
      const text = Number.isInteger(result)
        ? String(result)
        : result.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
      const field = fields.find((candidate) => candidate.name === calculation.target) as FieldNode;
      if (kindOf(field) === 'text') {
        field.dict.put('V', pdfText(doc, text));
        written.push(field);
      }
      values[calculation.target] = result;
      results[calculation.target] = text;
      context.onProgress?.({
        phase: 'forms',
        labelKey: 'op.progress.forms',
        done: index + 1,
        total: calculations.length,
      });
    }

    const fonts = new FormFace(opened);
    try {
      for (const field of written) await updateAppearances(doc, fonts, field);
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') throw error;
      // Same rule as `fillFormFields`: the value lands, the drawn form may lag.
    }

    dropUsageRights(doc);
    const saved = saveRewrite(doc, 'form.save');
    return {
      bytes: saved,
      results,
      report: {
        engine: 'mupdf',
        steps: ['load', 'form.calculate', 'save'],
        notes: [note('changed', 'form.note.calculated', { count: Object.keys(results).length })],
        inputBytes: bytes.byteLength,
        outputBytes: saved.byteLength,
        pageCount: doc.countPages(),
        incremental: false,
      },
    };
  });
}

// ---------------------------------------------------------------------------
// validation
// ---------------------------------------------------------------------------

/**
 * The rules a value must satisfy before it is written. `reasonKey` is a
 * dictionary key, so a refusal is a sentence the user reads rather than a
 * boolean the UI has to explain.
 */
export function validateField(
  field: FormFieldInfo,
  value: string | readonly string[] | boolean,
): { readonly ok: boolean; readonly reasonKey?: MessageKey } {
  if (field.readOnly) return { ok: false, reasonKey: 'form.reason.readOnly' };
  if (field.kind === 'text') {
    const text = typeof value === 'string' ? value : '';
    if (field.required && text.trim().length === 0) return { ok: false, reasonKey: 'form.reason.required' };
    if (field.maxLength !== null && characterCount(text) > field.maxLength) {
      return { ok: false, reasonKey: 'form.reason.maxLength' };
    }
    return { ok: true };
  }
  if (field.kind === 'checkbox') {
    if (field.required && value !== true) return { ok: false, reasonKey: 'form.reason.required' };
    return { ok: true };
  }
  if (field.kind === 'dropdown' || field.kind === 'optionlist' || field.kind === 'radio') {
    const chosen = Array.isArray(value) ? value : typeof value === 'string' ? [value] : [];
    if (chosen.length === 0) {
      // An unfilled choice field is only an error when the form requires it.
      return field.required ? { ok: false, reasonKey: 'form.reason.required' } : { ok: true };
    }
    const options = field.options ?? [];
    for (const option of chosen) {
      if (!options.includes(option)) return { ok: false, reasonKey: 'form.reason.notAnOption' };
    }
    return { ok: true };
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------
// data interchange
// ---------------------------------------------------------------------------

function recordsOf(doc: PDFDocument): readonly FormDataRecord[] {
  const records: FormDataRecord[] = [];
  for (const field of collectFields(doc)) {
    const value = readFieldValue(field);
    if (value === null) continue;
    // A button's FDF value is the name of the state it is in (`/On`, `/1`, the selected radio
    // widget's), which the JSON form does not carry: it holds `true` / the option text.
    const kind = kindOf(field);
    const state = kind === 'checkbox' || kind === 'radio' ? readName(inherited(field.dict, 'V')) : null;
    records.push(
      state === null ? { name: field.name, value } : { name: field.name, value, stateName: state },
    );
  }
  return records;
}

/** Fields + values as FDF or JSON. */
export async function exportFormData(
  bytes: Uint8Array,
  format: 'fdf' | 'json',
  signal?: AbortSignal,
): Promise<{
  readonly bytes: Uint8Array;
  readonly mime: string;
  readonly name: string;
  readonly fields: number;
}> {
  const records = await withDocument(bytes, 'form.export', async ({ doc }) => {
    if (signal?.aborted === true) {
      throw new ToolError('aborted', { engine: 'mupdf', engineMessage: 'export aborted' });
    }
    return recordsOf(doc);
  });
  return format === 'fdf'
    ? { bytes: serializeFdf(records), mime: 'application/vnd.fdf', name: 'form.fdf', fields: records.length }
    : {
        bytes: serializeFormJson(records, true),
        mime: 'application/json',
        name: 'form.json',
        fields: records.length,
      };
}

/**
 * Import values from an FDF or JSON file; unknown names are reported, not dropped.
 *
 * `applied` is the number of values written into a field. A name the form does not have is in
 * `missing`, and a value the field cannot hold (text for a checkbox that has no such state, an
 * array for a text field) is neither applied nor missing: the fill reports it as a warning in the
 * notes. A file from which no value could be read at all is refused with `input-missing`, so
 * that "0 values applied" is never shown as a success. The file itself says which of the two
 * formats it is.
 */
export async function importFormData(
  bytes: Uint8Array,
  data: Uint8Array | string,
  context: OperationContext,
): Promise<OperationOutcome & { readonly applied: number; readonly missing: readonly string[] }> {
  const records = parseFormData(typeof data === 'string' ? new TextEncoder().encode(data) : data);
  if (records.length === 0) {
    throw new ToolError('input-missing', {
      engine: 'model',
      engineMessage: 'the form-data file carries no field values',
    });
  }

  const present = new Set((await readFormFields(bytes)).map((field) => field.name));
  const missing = records.filter((record) => !present.has(record.name)).map((record) => record.name);
  const { outcome, written } = await fillCounted(
    bytes,
    records
      .filter((record) => present.has(record.name))
      .map((record) => ({ name: record.name, value: record.value, stateName: record.stateName })),
    context,
  );
  return {
    ...outcome,
    applied: written,
    missing,
  };
}
