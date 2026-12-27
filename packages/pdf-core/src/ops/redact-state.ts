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
 *
 * Nor does MuPDF follow the space of a colour. It leaves a colour out when its numbers are those it wrote
 * last, although a new colour space has set the colour back since: a white panel turns black. A colour
 * space without a colour after it keeps the numbers of the one before. In both places the content
 * passes a colour with a number no space has (`FLUSH`), which MuPDF writes at once. Nothing is painted
 * with it, so it does not show, and no colour of the page is changed to tell them apart.
 */

import type { PDFDocument, PDFObject } from 'mupdf';
import { readName, readNumbers } from '../engines/mupdf-write';
import {
  concatMatrix,
  IDENTITY,
  type Instruction,
  type Matrix,
  nameToken,
  readInstructions,
} from './accessibility';
import { copyWithout, digits, inverted, matrixOf } from './redact-art';
import { joinStreams, pageContent, streamBytes } from './redact-leaks';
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
  /** The colour spaces in force, which `sc` and `scn` build on. */
  fill: Space;
  stroke: Space;
}

/** A colour space in force. */
interface Space {
  /** What chose it. */
  readonly setting: Setting;
  /** What the content calls it; empty for one that came with the state of a form. */
  readonly name: string;
  /** The numbers of the last colour in it, the way `colourKey` writes them. */
  readonly colour: string;
}

const NO_SPACE: Space = { setting: [], name: '', colour: '' };

/** The state a page starts with. */
const initial = (ctm: Matrix): State => ({ ctm, settings: new Map(), fill: NO_SPACE, stroke: NO_SPACE });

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

/** The spaces the short colour operators choose. */
const DEVICE: Readonly<Record<string, string>> = { g: 'DeviceGray', rg: 'DeviceRGB', k: 'DeviceCMYK' };

/** A gray no content asks for; the graphics state after it, an empty one, makes MuPDF write it. */
const FLUSH = { fill: '-1 g', stroke: '-1 G' } as const;

/** The numbers of a colour as MuPDF compares them, in single precision. */
const colourKey = (values: readonly number[]): string => values.map(Math.fround).join(' ');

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
  /** By name: the number the last one added got, so that the search does not start over. */
  readonly #counts = new Map<string, number>();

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
    const counted = `${groupName}/${plain}`;
    let count = this.#counts.get(counted) ?? 0;
    let free = count === 0 ? plain : `${plain}-${count}`;
    while (!group.get(free).isNull()) {
      count += 1;
      free = `${plain}-${count}`;
    }
    this.#counts.set(counted, count);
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
  /** A number for each resource an inherited setting names, to tell settings apart by. */
  const ids = new Map<Named, number>();
  const idOf = (named: Named): number => {
    const id = ids.get(named) ?? ids.size;
    ids.set(named, id);
    return id;
  };

  /** A pattern placed in the space `base` as it lies in the space `from`. */
  const movedPattern = (pattern: PDFObject, from: Matrix, base: Matrix): PDFObject => {
    const back = inverted(base);
    if (back === null || from.every((value, index) => value === base[index])) return pattern;
    const copy = copyWithout(doc, pattern, 'Matrix', 'Filter', 'DecodeParms', 'Length');
    copy.put('Matrix', concatMatrix(concatMatrix(matrixOf(pattern), from), back) as never);
    return pattern.isStream() ? doc.addStream(streamBytes(pattern), copy) : doc.addObject(copy);
  };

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
    /** What the content calls a resource; one it does not have yet is added. */
    const tokens = new Map<Named, string>();
    const tokenOf = (named: Named): string => {
      const { group, name, entry } = named;
      const token =
        tokens.get(named) ??
        own.add(group, name, group === 'Pattern' ? movedPattern(entry, named.base, base) : entry);
      tokens.set(named, token);
      return token;
    };
    const written = (setting: Setting): string =>
      setting.map((piece) => (typeof piece === 'string' ? piece : tokenOf(piece))).join('');

    /** By colour: the space it was set in, or `null` for more than one. */
    const colours = new Map<string, string | null>();
    /** The space a form gets has a name of its own there, unless it is a device space. */
    const handedOn = (space: Space, parameter: 'fill' | 'stroke'): Space => {
      const name = Object.values(DEVICE).includes(space.name) ? space.name : '';
      colours.set(`${parameter} ${space.colour}`, name);
      return { ...space, name };
    };
    for (const setting of inherited.settings.values()) parts.push(encoder.encode(written(setting)));
    let state: State = {
      ...inherited,
      settings: new Map(inherited.settings),
      fill: handedOn(inherited.fill, 'fill'),
      stroke: handedOn(inherited.stroke, 'stroke'),
    };
    const stack: State[] = [];
    let copied = 0;
    const replace = (instruction: Instruction, text: string): void => {
      parts.push(content.subarray(copied, instruction.start), encoder.encode(text));
      copied = instruction.end;
    };
    const insertBefore = (instruction: Instruction, text: string): void => {
      parts.push(content.subarray(copied, instruction.start), encoder.encode(text));
      copied = instruction.start;
    };
    const set = (parameter: string, setting: Setting): void => {
      if (setting.length === 1 && setting[0] === LINE_AND_COLOUR[parameter]) state.settings.delete(parameter);
      else state.settings.set(parameter, setting);
    };
    const found = new Map<string, Named | null>();
    const find = (group: Named['group'], name: string): Named | null => {
      const key = `${group}/${name}`;
      const known = found.get(key);
      if (known !== undefined) return known;
      const entry = deref(dictionaryUnder(resources, group)?.get(name));
      const named = entry === null ? null : { group, name, entry, base };
      found.set(key, named);
      if (named !== null) tokens.set(named, nameToken(name));
      return named;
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

    let flushState: string | null = null;
    /** The text that makes MuPDF forget the last colour it wrote. */
    const flush = (parameter: 'fill' | 'stroke'): string => {
      flushState ??= own.add('ExtGState', 'Flush', doc.newDictionary());
      return `${FLUSH[parameter]} ${flushState} gs `;
    };
    /** Note a colour set in the space `name`; returns whether another space had the same. */
    const isRepeated = (colour: string, name: string): boolean => {
      const before = colours.get(colour);
      if (before === undefined || before === name) {
        colours.set(colour, name);
        return false;
      }
      colours.set(colour, null);
      return true;
    };

    /** `next` is the operator after `instruction`. */
    const setColour = (instruction: Instruction, parameter: 'fill' | 'stroke', next?: string): void => {
      const { operator, start, end } = instruction;
      const text = latin1.decode(content.subarray(start, end));
      const name = lastName(instruction);
      if (/^cs$/i.test(operator)) {
        const named = find('ColorSpace', name);
        const setting = named === null ? [text] : [named, ` ${operator}`];
        state[parameter] = { setting, name, colour: '' };
        set(parameter, setting);
        if (!/^scn?$/i.test(next ?? '')) insertBefore(instruction, flush(parameter));
        return;
      }
      const values = numbers(instruction);
      const colour = colourKey(values);
      const device = DEVICE[operator.toLowerCase()];
      if (device !== undefined) {
        if (isRepeated(`${parameter} ${colour}`, device)) insertBefore(instruction, flush(parameter));
        state[parameter] = { setting: [text], name: device, colour };
        set(parameter, [text]);
        return;
      }
      const space = state[parameter];
      const pattern = find('Pattern', name);
      const chosen = pattern === null ? [] : [pattern, ' '];
      const amounts = values.map((value) => `${digits(value)} `);
      set(parameter, [...space.setting, ' ', ...amounts, ...chosen, operator]);
      state[parameter] = { ...space, colour };
      // MuPDF tells a pattern from a plain colour before it, but not a plain colour from a pattern before it.
      const plainRepeated = isRepeated(`${parameter} ${colour}`, space.name);
      const repeated =
        pattern === null ? plainRepeated : isRepeated(`${parameter} ${colour} ${name}`, space.name);
      if (repeated) insertBefore(instruction, `${flush(parameter)}${written(space.setting)} `);
    };

    /** The Type 3 fonts that got the resources around them, by name. */
    const glyphFonts = new Map<string, Named>();
    const setFont = (instruction: Instruction): void => {
      const [operand] = instruction.operands;
      if (operand?.kind !== 'name') return;
      const font = find('Font', operand.name);
      if (font === null) return;
      let chosen = font;
      const { entry } = font;
      const size = ` ${numbers(instruction).map(digits).join(' ')} Tf`;
      // The glyphs of a Type 3 font are content too, and look for their resources the same way.
      if (readName(entry.get('Subtype')) === 'Type3' && dictionaryUnder(entry, 'Resources') === null) {
        let copy = glyphFonts.get(font.name);
        if (copy === undefined) {
          const dictionary = copyWithout(doc, entry, 'Resources');
          dictionary.put('Resources', resources);
          const added = doc.addObject(dictionary);
          copy = { ...font, entry: added };
          glyphFonts.set(font.name, copy);
        }
        chosen = copy;
        replace(instruction, tokenOf(copy) + size);
      }
      state.settings.set('Tf', [chosen, size]);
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
      const operators = sets.map(([, setting]) => ` ${written(setting)}`).join('');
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

    /** What draws a form, by its name and the state it gets: a form drawn many times is settled once. */
    const draws = new Map<string, string | null>();
    const drawForm = (instruction: Instruction): void => {
      const name = lastName(instruction);
      const pieces = [...state.settings.values()].flat();
      const placed = pieces.some((piece) => typeof piece !== 'string' && piece.group === 'Pattern');
      const key = JSON.stringify([
        name,
        ...[...state.settings.keys()],
        ...pieces.map((piece) => (typeof piece === 'string' ? piece : idOf(piece))),
        // A pattern keeps its place on the page, so the copy depends on where the form is.
        ...(placed ? state.ctm : []),
      ]);
      let draw = draws.get(key);
      if (draw === undefined) {
        draw = settledDraw(name);
        draws.set(key, draw);
      }
      if (draw !== null) replace(instruction, draw);
    };
    /** The text that draws the form `name` with the state in force; `null` when it can stay as it is. */
    const settledDraw = (name: string): string | null => {
      const form = dictionaryUnder(resources, 'XObject')?.get(name);
      if (form?.isStream() !== true || readName(form.get('Subtype')) !== 'Form') return null;
      // Readers stop here as well; the engine would go round until it fails.
      if (open.has(form.asIndirect())) return '';
      const drawn = settledForm(form, resources, state);
      if (drawn === form) return null;
      const resets = Object.entries(LINE_AND_COLOUR)
        .filter(([parameter]) => state.settings.has(parameter))
        .map(([, reset]) => `${reset} `)
        .join('');
      const draw = `${own.add('XObject', name, drawn)} Do`;
      return resets === '' ? draw : `q ${resets}${draw} Q`;
    };

    for (const [index, instruction] of (instructions ?? []).entries()) {
      const { operator } = instruction;
      const colour = COLOUR.get(operator);
      if (colour !== undefined) setColour(instruction, colour, instructions?.[index + 1]?.operator);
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

  const resources = deref(page.getInheritable('Resources')) ?? doc.newDictionary();
  const settled = settledStream(pageContent(page), resources, initial(IDENTITY));
  if (settled !== null) {
    page.put('Contents', doc.addStream(settled.content, {}));
    page.put('Resources', settled.resources);
  }
  return complete;
}
