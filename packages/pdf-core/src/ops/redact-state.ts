/**
 * What a page hands to the forms it draws, written into the forms.
 *
 * A form draws with the graphics state in force at its `Do` (colours and patterns, line width, dash,
 * joins, the font and the state of text), and one without `/Resources` with the resources around it.
 * MuPDF's `applyRedactions` rewrites each form as if it started from the default state: it drops an
 * operator that sets a default, a glyph whose font the caller chose, and any name it does not find in
 * the form. `eraseArt` reads a form on its own too. Both would lose drawing far from any mark, or miss
 * a thick line under one.
 *
 * So before either runs, each form drawn becomes a copy for the place that draws it, which starts by
 * setting what it inherits, with the resources that needs; around its `Do` the state of lines and
 * colours is the default one. The parameters of an `/ExtGState` that MuPDF does not follow (line
 * style and font) become the operators that set the same. The originals stay as they are, because
 * another page can draw them with another state.
 *
 * The state of text is the exception: MuPDF writes it next to the text, not at the `Do`, so `eraseArt`
 * sets it back afterwards.
 *
 * Two more things MuPDF writes wrongly are spelled another way for it. The operators `'` and `"`, which
 * go to the next line and show text, lose the height of the line, and the text leaves the page: they
 * become the operators they stand for. A resource name with a bracket or `%` in it is written without
 * its escape, which breaks the content: it gets another name.
 */

import type { PDFDocument, PDFObject } from 'mupdf';
import { pageContentParts, readName, readNumbers } from '../engines/mupdf-write';
import {
  concatMatrix,
  IDENTITY,
  type Instruction,
  type Matrix,
  nameToken,
  readInstructions,
} from './accessibility';
import { copyWithout, digits, inverted, matrixOf } from './redact-art';
import { joinStreams, streamBytes } from './redact-leaks';
import { arrayUnder, deref, dictionaryUnder } from './sanitize-graph';

/** A resource an operator names, and the space of the content that names it, which a pattern lies in. */
interface Named {
  readonly group: 'ColorSpace' | 'Pattern' | 'Font';
  readonly name: string;
  readonly entry: PDFObject;
  readonly base: Matrix;
}

/** The operators that set a parameter: content text, with the resources it names still to be written. */
type Setting = readonly (string | Named)[];

interface State {
  ctm: Matrix;
  /** By parameter: what set it last. A parameter at its default is not listed. */
  settings: Map<string, Setting>;
  /** What chose the colour spaces in force, which `sc` and `scn` build on. */
  fillSpace: Setting;
  strokeSpace: Setting;
}

/** The state a page starts with. */
const initial = (ctm: Matrix): State => ({ ctm, settings: new Map(), fillSpace: [], strokeSpace: [] });

/** The parameters MuPDF follows up to a `Do`, and what sets each back to its default. */
const LINE_AND_COLOUR: Readonly<Record<string, string>> = {
  w: '1 w',
  J: '0 J',
  j: '0 j',
  M: '10 M',
  d: '[] 0 d',
  fill: '0 g',
  stroke: '0 G',
};

/** The parameters of text, which a form inherits as well; `Tf` has no default. */
const TEXT: ReadonlySet<string> = new Set(['Tc', 'Tw', 'Tz', 'Ts', 'Tr', 'TL']);

/** Colour operators: the parameter they set. */
const COLOUR: ReadonlyMap<string, 'fill' | 'stroke'> = new Map([
  ...['g', 'rg', 'k', 'cs', 'sc', 'scn'].map((operator) => [operator, 'fill'] as const),
  ...['G', 'RG', 'K', 'CS', 'SC', 'SCN'].map((operator) => [operator, 'stroke'] as const),
]);

/** The number entries of an `/ExtGState` that are operators too. */
const STATE_NUMBERS: Readonly<Record<string, string>> = { LW: 'w', LC: 'J', LJ: 'j', ML: 'M' };

/** The operators that name a resource, and the group it is in. */
const NAMING: ReadonlyMap<string, string> = new Map([
  ['gs', 'ExtGState'],
  ['Do', 'XObject'],
  ['sh', 'Shading'],
  ['Tf', 'Font'],
  ['cs', 'ColorSpace'],
  ['CS', 'ColorSpace'],
  ['scn', 'Pattern'],
  ['SCN', 'Pattern'],
  ['BDC', 'Properties'],
  ['DP', 'Properties'],
]);

/** The characters MuPDF does not escape in a name. */
const UNESCAPED = /[()<>[\]{}%]/g;

/** The entries of a stream's dictionary that describe how it is written, and the resources it gets anew. */
const REWRITTEN = ['Resources', 'Filter', 'DecodeParms', 'Length'] as const;

const encoder = new TextEncoder();
const latin1 = new TextDecoder('latin1');

/** A resource dictionary of the stream's own, copied from `source` when something is first added. */
class OwnResources {
  readonly #doc: PDFDocument;
  readonly #source: PDFObject;
  #own: PDFObject | null = null;
  readonly #groups = new Map<string, PDFObject>();

  constructor(doc: PDFDocument, source: PDFObject) {
    this.#doc = doc;
    this.#source = source;
  }

  /** The dictionary to use: a copy when it was added to. */
  get dictionary(): PDFObject {
    return this.#own ?? this.#source;
  }

  /** Add `entry` under a name no other entry has, close to `name`; returns the operand that names it. */
  add(groupName: string, name: string, entry: PDFObject): string {
    let group = this.#groups.get(groupName);
    if (group === undefined) {
      this.#own ??= copyWithout(this.#doc, this.#source);
      const listed = dictionaryUnder(this.#source, groupName);
      group = copyWithout(this.#doc, listed ?? this.#doc.newDictionary());
      this.#own.put(groupName, group);
      this.#groups.set(groupName, group);
    }
    const plain = name.replace(UNESCAPED, '_');
    let free = plain;
    for (let count = 1; !group.get(free).isNull(); count += 1) free = `${plain}-${count}`;
    group.put(free, entry);
    return nameToken(free);
  }
}

/** What stands for one use of an `/ExtGState`: the content text, and the parameters it sets. */
interface StateOperators {
  readonly text: string;
  readonly sets: readonly (readonly [string, Setting])[];
}

/** What to draw instead of a stream: its new content and the resources that go with it. */
interface Settled {
  readonly content: Uint8Array;
  readonly resources: PDFObject;
}

/**
 * Make every form page `page` draws independent of the place that draws it (see the file comment).
 * Returns whether all of the content on the way could be read; a form behind content that cannot be
 * is left as it is, and what it draws is then not known.
 */
export function settleForms(doc: PDFDocument, page: PDFObject): boolean {
  let complete = true;
  /** Forms that need nothing when they are drawn with the default state, by object number. */
  const independent = new Set<number>();
  /** The forms being settled, outermost first. */
  const open = new Set<number>();

  /** A pattern placed in the space `base` as it lies in the space `from`. */
  const movedPattern = (pattern: PDFObject, from: Matrix, base: Matrix): PDFObject => {
    const back = inverted(base);
    if (back === null || from.every((value, index) => value === base[index])) return pattern;
    const copy = copyWithout(doc, pattern, 'Matrix', 'Filter', 'DecodeParms', 'Length');
    copy.put('Matrix', concatMatrix(concatMatrix(matrixOf(pattern), from), back) as never);
    return pattern.isStream() ? doc.addStream(streamBytes(pattern), copy) : doc.addObject(copy);
  };

  const written = (setting: Setting, own: OwnResources, base: Matrix): string =>
    setting
      .map((piece) => {
        if (typeof piece === 'string') return piece;
        const { group, name, entry } = piece;
        return own.add(group, name, group === 'Pattern' ? movedPattern(entry, piece.base, base) : entry);
      })
      .join('');

  /**
   * A stream whose resource names MuPDF can all write; `null` when they are fine already. A name whose
   * bytes are no text cannot be looked up, so what it stands for is not known.
   */
  const renamed = (
    content: Uint8Array,
    instructions: readonly Instruction[],
    resources: PDFObject,
  ): Settled | null => {
    const own = new OwnResources(doc, resources);
    const names = new Map<string, string>();
    const parts: Uint8Array[] = [];
    let copied = 0;
    for (const { operator, operands, start, end } of instructions) {
      const groupName = NAMING.get(operator);
      const operand = operator === 'Tf' ? operands[0] : operands.at(-1);
      if (groupName === undefined || operand?.kind !== 'name') continue;
      const { name } = operand;
      const entry = deref(dictionaryUnder(resources, groupName)?.get(name));
      if (entry === null) {
        if (/[\x80-\xff]/.test(name)) complete = false;
        continue;
      }
      if (name.search(UNESCAPED) < 0) continue;
      const key = `${groupName}/${name}`;
      const token = names.get(key) ?? own.add(groupName, name, entry);
      names.set(key, token);
      // The name is the last one of the instruction; what stands before it are numbers or a tag.
      const from = content.lastIndexOf(0x2f, end - 1);
      let to = from + 1;
      while (to < end && !/[\0\t\n\f\r %]/.test(String.fromCharCode(content[to] as number))) to += 1;
      parts.push(content.subarray(copied, Math.max(start, from)), encoder.encode(token));
      copied = to;
    }
    if (parts.length === 0) return null;
    return { content: joinStreams([...parts, content.subarray(copied)]), resources: own.dictionary };
  };

  /** `form` for one place that draws it, with `state`; `around` are the resources there. */
  const settledForm = (form: PDFObject, around: PDFObject, state: State): PDFObject => {
    const number = form.asIndirect();
    const inner = dictionaryUnder(form, 'Resources');
    const plain = state.settings.size === 0 && inner !== null;
    if (plain && independent.has(number)) return form;
    open.add(number);
    const base = concatMatrix(matrixOf(form), state.ctm);
    const content = streamBytes(form);
    const settled = settledStream(content, inner ?? around, { ...state, ctm: base });
    open.delete(number);
    if (settled === null && inner !== null) {
      independent.add(number);
      return form;
    }
    const dictionary = copyWithout(doc, form, ...REWRITTEN);
    dictionary.put('Resources', settled?.resources ?? around);
    return doc.addStream(settled?.content ?? content, dictionary);
  };

  /** One content stream that starts with `inherited`; `null` when it can stay as it is. */
  const settledStream = (content: Uint8Array, resources: PDFObject, inherited: State): Settled | null => {
    const instructions = readInstructions(content);
    const plain = instructions === null ? null : renamed(content, instructions, resources);
    if (plain !== null) return settledStream(plain.content, plain.resources, inherited) ?? plain;
    if (instructions === null) {
      let drawsForms = false;
      dictionaryUnder(resources, 'XObject')?.forEach((entry) => {
        drawsForms ||= readName(entry.get('Subtype')) === 'Form';
      });
      if (drawsForms) complete = false;
    }

    const own = new OwnResources(doc, resources);
    const { ctm: base } = inherited;
    const parts: Uint8Array[] = [];
    for (const setting of inherited.settings.values()) {
      parts.push(encoder.encode(written(setting, own, base)));
    }
    let state: State = { ...inherited, settings: new Map(inherited.settings) };
    const stack: State[] = [];
    let copied = 0;
    const replace = (instruction: Instruction, text: string): void => {
      parts.push(content.subarray(copied, instruction.start), encoder.encode(text));
      copied = instruction.end;
    };
    const set = (parameter: string, setting: Setting): void => {
      if (setting.length === 1 && setting[0] === LINE_AND_COLOUR[parameter]) state.settings.delete(parameter);
      else state.settings.set(parameter, setting);
    };
    const find = (group: Named['group'], name: string): Named | null => {
      const entry = deref(dictionaryUnder(resources, group)?.get(name));
      return entry === null ? null : { group, name, entry, base };
    };
    const numbers = ({ operands }: Instruction): number[] =>
      operands.flatMap((operand) => (operand.kind === 'number' ? [operand.number] : []));
    /** The name an instruction ends its operands with; empty, which no resource is called, without one. */
    const lastName = ({ operands }: Instruction): string => {
      const operand = operands.at(-1);
      return operand?.kind === 'name' ? operand.name : '';
    };

    /** `(…) '` and `… (…) "` as the operators they stand for. */
    const showOnNextLine = (instruction: Instruction): void => {
      const { start, end } = instruction;
      const text = content.subarray(start, end - 1);
      const [word, character] = numbers(instruction);
      let spacing = '';
      if (word !== undefined && character !== undefined) {
        const settings = { Tw: `${digits(word)} Tw`, Tc: `${digits(character)} Tc` };
        for (const [parameter, setting] of Object.entries(settings)) set(parameter, [setting]);
        spacing = `${settings.Tw} ${settings.Tc} `;
      }
      replace(instruction, `${spacing}T*`);
      const string = text.findIndex((byte) => byte === 0x28 || byte === 0x3c);
      parts.push(text.subarray(string), encoder.encode('Tj'));
    };

    const setColour = (instruction: Instruction, parameter: 'fill' | 'stroke'): void => {
      const { operator, start, end } = instruction;
      const name = lastName(instruction);
      const text = latin1.decode(content.subarray(start, end));
      const space = `${parameter}Space` as const;
      if (/^cs$/i.test(operator)) {
        const named = find('ColorSpace', name);
        state[space] = named === null ? [text] : [named, ` ${operator}`];
        set(parameter, state[space]);
      } else if (/^scn?$/i.test(operator)) {
        const pattern = find('Pattern', name);
        const colour = numbers(instruction).map((value) => `${digits(value)} `);
        const chosen = pattern === null ? [] : [pattern, ' '];
        set(parameter, [...state[space], ' ', ...colour, ...chosen, operator]);
      } else {
        state[space] = [text];
        set(parameter, [text]);
      }
    };

    /** The Type 3 fonts that got the resources around them, by name. */
    const glyphFonts = new Map<string, { readonly entry: PDFObject; readonly name: string }>();
    const setFont = (instruction: Instruction): void => {
      const [operand] = instruction.operands;
      if (operand?.kind !== 'name') return;
      const font = find('Font', operand.name);
      if (font === null) return;
      let entry = font.entry;
      const size = ` ${numbers(instruction).map(digits).join(' ')} Tf`;
      // The glyphs of a Type 3 font are content too, and look for their resources the same way.
      if (readName(entry.get('Subtype')) === 'Type3' && dictionaryUnder(entry, 'Resources') === null) {
        let copy = glyphFonts.get(font.name);
        if (copy === undefined) {
          const dictionary = copyWithout(doc, entry, 'Resources');
          dictionary.put('Resources', resources);
          const added = doc.addObject(dictionary);
          copy = { entry: added, name: own.add('Font', font.name, added) };
          glyphFonts.set(font.name, copy);
        }
        entry = copy.entry;
        replace(instruction, copy.name + size);
      }
      state.settings.set('Tf', [{ ...font, entry }, size]);
    };

    /** The graphics states already looked at, by name: what to write instead, and what each sets. */
    const states = new Map<string, StateOperators | null>();
    const readState = (name: string): StateOperators | null => {
      const entry = dictionaryUnder(dictionaryUnder(resources, 'ExtGState'), name);
      if (entry === null) return null;
      const sets: [string, Setting][] = [];
      const gone: string[] = [];
      for (const [key, operator] of Object.entries(STATE_NUMBERS)) {
        const value = entry.get(key);
        if (!value.isNumber()) continue;
        gone.push(key);
        sets.push([operator, [`${digits(value.asNumber())} ${operator}`]]);
      }
      const dash = arrayUnder(entry, 'D');
      if (dash?.length === 2) {
        gone.push('D');
        const lengths = readNumbers(dash.get(0)).map(digits).join(' ');
        sets.push(['d', [`[${lengths}] ${digits(dash.get(1).asNumber())} d`]]);
      }
      const font = arrayUnder(entry, 'Font');
      const face = deref(font?.get(0));
      if (font !== null && face !== null) {
        gone.push('Font');
        const chosen: Named = { group: 'Font', name: 'F', entry: face, base };
        sets.push(['Tf', [chosen, ` ${digits(font.get(1).asNumber())} Tf`]]);
      }
      let copy = gone.length === 0 ? null : copyWithout(doc, entry, ...gone);
      const mask = dictionaryUnder(entry, 'SMask');
      const group = mask?.get('G');
      if (mask !== null && group?.isStream() === true && !open.has(group.asIndirect())) {
        const drawn = settledForm(group, resources, initial(state.ctm));
        if (drawn !== group) {
          const ownMask = copyWithout(doc, mask, 'G');
          ownMask.put('G', drawn);
          copy ??= copyWithout(doc, entry);
          copy.put('SMask', ownMask);
        }
      }
      if (copy === null) return null;
      const operators = sets.map(([, setting]) => ` ${written(setting, own, base)}`).join('');
      return { text: `${own.add('ExtGState', name, copy)} gs${operators}`, sets };
    };

    const useState = (instruction: Instruction): void => {
      const name = lastName(instruction);
      if (!states.has(name)) states.set(name, readState(name));
      const known = states.get(name);
      if (known === null || known === undefined) return;
      replace(instruction, known.text);
      for (const [parameter, setting] of known.sets) set(parameter, setting);
    };

    const drawForm = (instruction: Instruction): void => {
      const name = lastName(instruction);
      const form = dictionaryUnder(resources, 'XObject')?.get(name);
      if (form?.isStream() !== true || readName(form.get('Subtype')) !== 'Form') return;
      if (open.has(form.asIndirect())) {
        // Readers stop here as well; the engine would go round until it fails.
        replace(instruction, '');
        return;
      }
      const drawn = settledForm(form, resources, state);
      if (drawn === form) return;
      const resets = Object.entries(LINE_AND_COLOUR)
        .filter(([parameter]) => state.settings.has(parameter))
        .map(([, reset]) => `${reset} `)
        .join('');
      const draw = `${own.add('XObject', name, drawn)} Do`;
      replace(instruction, resets === '' ? draw : `q ${resets}${draw} Q`);
    };

    for (const instruction of instructions ?? []) {
      const { operator } = instruction;
      const colour = COLOUR.get(operator);
      if (colour !== undefined) setColour(instruction, colour);
      else if (Object.hasOwn(LINE_AND_COLOUR, operator) || TEXT.has(operator)) {
        set(operator, [latin1.decode(content.subarray(instruction.start, instruction.end))]);
      } else if (operator === 'q') stack.push({ ...state, settings: new Map(state.settings) });
      else if (operator === 'Q') state = stack.pop() ?? state;
      else if (operator === 'cm') {
        const matrix = numbers(instruction);
        if (matrix.length === 6) state.ctm = concatMatrix(matrix as unknown as Matrix, state.ctm);
      } else if (operator === 'Tf') setFont(instruction);
      else if (operator === 'TD') set('TL', [`${digits(-(numbers(instruction)[1] ?? 0))} TL`]);
      else if (operator === "'" || operator === '"') showOnNextLine(instruction);
      else if (operator === 'gs') useState(instruction);
      else if (operator === 'Do') drawForm(instruction);
    }
    if (parts.length === 0) return null;
    parts.push(content.subarray(copied));
    return { content: joinStreams(parts), resources: own.dictionary };
  };

  const parts = pageContentParts(page);
  if (!Array.isArray(parts)) return true;
  const resources = deref(page.getInheritable('Resources')) ?? doc.newDictionary();
  const settled = settledStream(joinStreams(parts), resources, initial(IDENTITY));
  if (settled !== null) {
    page.put('Contents', doc.addStream(settled.content, {}));
    page.put('Resources', settled.resources);
  }
  return complete;
}
