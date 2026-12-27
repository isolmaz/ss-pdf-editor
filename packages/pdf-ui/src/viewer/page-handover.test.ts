// @vitest-environment happy-dom
/**
 * The pages of a rewritten document take over from the ones the reader was on: the focus, the caret, and
 * every value typed that the shell has not taken yet. The two documents are DOM as pdf.js draws it, with a
 * storage and a list of fields each. A rewrite gives the fields other numbers, and one field the number
 * another one had.
 */

import type { PDFDocumentProxy } from 'pdfjs-dist';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FieldWidget } from './form-fields';
import { PageHandover } from './page-handover';

interface Side {
  readonly slot: HTMLElement;
  readonly values: Map<string, unknown>;
  readonly goToPage: ReturnType<typeof vi.fn<(page: number) => void>>;
  readonly handover: PageHandover;
}

let container: HTMLElement;
let sides: Side[];

const page = (number: number, fields: string) =>
  `<div class="page" data-page-number="${number}"><div class="annotationLayer">${fields}</div></div>`;
const text = (id: string, name: string, value = '') =>
  `<input type="text" name="${name}" value="${value}" data-element-id="${id}">`;
const widget = (id: string, name: string, onPage = 1, more: Partial<FieldWidget> = {}): FieldWidget => ({
  id,
  name,
  type: 'text',
  page: onPage - 1,
  ...more,
});

/** A document with `fields`, of which `html` is drawn; it takes the place of `replaces`. */
function side(html: string, fields: readonly FieldWidget[] | null, replaces: Side | null = null): Side {
  const slot = container.appendChild(document.createElement('div'));
  slot.innerHTML = html;
  const values = new Map<string, unknown>();
  const goToPage = vi.fn<(page: number) => void>();
  const pdf = {
    annotationStorage: {
      getRawValue: (id: string) => values.get(id),
      setValue: (id: string, value: unknown) => values.set(id, value),
    },
    getFieldObjects: async () => fields && new Map([['any', fields]]),
  } as unknown as PDFDocumentProxy;
  const handover = new PageHandover({
    container,
    slot,
    document: pdf,
    replaces: replaces?.handover ?? null,
    goToPage,
    onFieldsKnown: () => undefined,
  });
  const made = { slot, values, goToPage, handover };
  sides.push(made);
  return made;
}

const known = ({ handover }: Side) =>
  vi.waitFor(() => expect(handover.ready(new Set(), new Set())).toBe(true));
/** `next` is painted: it takes over, and the replaced pages go. */
async function takeOver(next: Side, old: Side): Promise<boolean> {
  await known(next);
  const came = next.handover.takeOver();
  old.handover.dispose();
  old.slot.remove();
  return came;
}

const field = <T extends HTMLElement = HTMLInputElement>({ slot }: Side, id: string) => {
  const found = slot.querySelector<T>(`[data-element-id="${id}"]`);
  if (found === null) throw new Error(`no ${id}`);
  return found;
};
const keys = () => container.querySelector<HTMLTextAreaElement>('[data-field-keys]');
/** The reader changes a field: the browser has changed the element, pdf.js stores the value. */
function store(on: Side, id: string, value: unknown, event = 'input') {
  on.values.set(id, { value });
  field(on, id).dispatchEvent(new Event(event, { bubbles: true }));
}
function type(on: Side, id: string, value: string) {
  field(on, id).focus();
  field(on, id).value = value;
  store(on, id, value);
}
/** Keys for the field that waits. */
function press(value: string) {
  const sink = keys() as HTMLTextAreaElement;
  sink.value += value;
  sink.dispatchEvent(new Event('input', { bubbles: true }));
}

beforeEach(() => {
  container = document.body.appendChild(document.createElement('div'));
  container.tabIndex = 0;
  sides = [];
});
afterEach(() => {
  for (const { handover } of sides) handover.dispose();
  container.remove();
});

describe('a value typed on the replaced pages', () => {
  const before = [widget('7R', 'p4', 4), widget('9R', 'p6', 6)];
  /** Page 2 was deleted: `p6` has the number `p4` had. */
  const after = [widget('5R', 'p4', 3), widget('7R', 'p6', 5)];

  it('is stored for the field of its name while no page is drawn, not for the one with its old number', async () => {
    const old = side(page(4, text('7R', 'p4')), before);
    const next = side('', after, old);
    type(old, '7R', 'Ada');
    await next.handover.settle();
    expect([...next.values]).toEqual([['5R', { value: 'Ada' }]]);
    type(old, '7R', 'Ada L');
    expect(await takeOver(next, old)).toBe(true);
    expect([...next.values]).toEqual([['5R', { value: 'Ada L' }]]);
  });

  it('is followed by what is typed for the field until its page is drawn', async () => {
    const old = side(page(4, text('7R', 'p4')), before);
    const next = side('', after, old);
    type(old, '7R', 'Ada');
    field(old, '7R').setSelectionRange(3, 3);
    await takeOver(next, old);
    expect(document.activeElement).toBe(keys());
    press(' Love');
    press('lace');
    expect([...next.values]).toEqual([['5R', { value: 'Ada Lovelace' }]]);
    expect(next.goToPage).toHaveBeenLastCalledWith(3);
    next.slot.innerHTML = page(3, text('5R', 'p4'));
    next.handover.drawn();
    expect(field(next, '5R').value).toBe('Ada Lovelace');
    expect(document.activeElement).toBe(field(next, '5R'));
    expect(field(next, '5R').selectionStart).toBe(12);
    expect(keys()).toBeNull();
  });

  it('goes with its field', async () => {
    const old = side(page(4, text('7R', 'p4')), before);
    const next = side(page(5, text('7R', 'p6')), [widget('7R', 'p6', 5)], old);
    type(old, '7R', 'Ada');
    expect(await takeOver(next, old)).toBe(false);
    expect(next.values.size).toBe(0);
    expect(field(next, '7R').value).toBe('');
    expect(document.activeElement).toBe(container);
  });

  it('is handed over once the shell has not taken it, also when it is typed right after a read', async () => {
    const old = side(page(1, text('1R', 'a') + text('2R', 'b')), [widget('1R', 'a'), widget('2R', 'b')]);
    type(old, '1R', 'one');
    type(old, '2R', 'two');
    const taken = await old.handover.settle();
    type(old, '2R', 'twos');
    taken();
    const next = side('', [widget('2R', 'a'), widget('1R', 'b')], old);
    await takeOver(next, old);
    expect([...next.values]).toEqual([['1R', { value: 'twos' }]]);
  });

  it('is not brought again once the shell has it, and an edit without a value brings none', async () => {
    const old = side(page(4, text('7R', 'p4')), before);
    const next = side('', after, old);
    // A box tells of its input before its value is stored.
    field(old, '7R').dispatchEvent(new Event('input', { bubbles: true }));
    await next.handover.settle();
    expect(next.values.size).toBe(0);
    type(old, '7R', 'Ada');
    const taken = await next.handover.settle();
    taken();
    next.values.clear();
    expect(await takeOver(next, old)).toBe(false);
    expect(next.values.size).toBe(0);
    expect(next.handover.takeOver()).toBe(false);
  });

  it('is not replaced by an older value of the document', async () => {
    const old = side(page(4, text('7R', 'p4')), before);
    const next = side('', after, old);
    type(old, '7R', 'Ada');
    await next.handover.settle();
    expect(next.handover.holds('5R')).toBe(true);
    expect(next.handover.holds('7R')).toBe(false);
  });

  it('is in every widget of the field, drawn or not', async () => {
    const old = side(page(1, text('1R', 'who')), [widget('1R', 'who'), widget('2R', 'who', 2)]);
    const next = side(page(1, text('2R', 'who')), [widget('2R', 'who'), widget('1R', 'who', 2)], old);
    type(old, '1R', 'Ada');
    await takeOver(next, old);
    expect(Object.fromEntries(next.values)).toEqual({ '1R': { value: 'Ada' }, '2R': { value: 'Ada' } });
    expect(field(next, '2R').value).toBe('Ada');
  });

  it('is a choice of the same list, box or button', async () => {
    const form = (list: string, box: string, red: string, blue: string) =>
      page(
        1,
        `<select data-element-id="${list}"><option>A</option><option>B</option></select>
         <input type="checkbox" data-element-id="${box}">
         <input type="radio" name="hue${list}" data-element-id="${red}"><input type="radio" name="hue${list}" data-element-id="${blue}">`,
      );
    const fields = (list: string, box: string, red: string, blue: string) => [
      widget(list, 'city', 1, { type: 'combobox' }),
      widget(box, 'agree', 1, { type: 'checkbox', exportValues: 'Yes' }),
      widget(red, 'hue', 1, { type: 'radiobutton', exportValues: 'red' }),
      widget(blue, 'hue', 1, { type: 'radiobutton', exportValues: 'blue' }),
    ];
    const old = side(form('1R', '2R', '3R', '4R'), fields('1R', '2R', '3R', '4R'));
    const next = side(form('4R', '3R', '2R', '1R'), fields('4R', '3R', '2R', '1R'), old);
    store(old, '1R', 'B');
    store(old, '2R', true, 'change');
    store(old, '3R', true, 'change');
    old.values.set('3R', { value: false });
    store(old, '4R', true, 'change');
    expect(await takeOver(next, old)).toBe(true);
    expect(Object.fromEntries(next.values)).toEqual({
      '4R': { value: 'B' },
      '3R': { value: true },
      '2R': { value: false },
      '1R': { value: true },
    });
    expect(field<HTMLSelectElement>(next, '4R').value).toBe('B');
    expect(['3R', '2R', '1R'].map((id) => field(next, id).checked)).toEqual([true, false, true]);
  });

  it('is every entry chosen in a list', async () => {
    const list = (id: string) =>
      page(
        1,
        `<select multiple data-element-id="${id}"><option>A</option><option>B</option><option>C</option></select>`,
      );
    const fields = (id: string) => [widget(id, 'tags', 1, { type: 'listbox' })];
    const old = side(list('1R'), fields('1R'));
    const next = side(list('2R'), fields('2R'), old);
    store(old, '1R', ['A', 'C']);
    await takeOver(next, old);
    const { options } = field<HTMLSelectElement>(next, '2R');
    expect([...options].map(({ selected }) => selected)).toEqual([true, false, true]);
  });

  it('of a field without a name goes to the one in its place, and to none when two could be it', async () => {
    const at = (id: string, y: number, onPage: number) =>
      widget(id, '', onPage, { rect: [72, y, 300, y + 25] });
    const both = page(1, text('1R', '') + text('2R', ''));
    const old = side(both, [at('1R', 700, 1), at('2R', 600, 1), at('3R', 600, 2)]);
    const next = side(both, [at('2R', 700, 1), at('1R', 600, 1)], old);
    type(old, '1R', 'Ada');
    type(old, '2R', 'Byron');
    await takeOver(next, old);
    expect([...next.values]).toEqual([['2R', { value: 'Ada' }]]);
  });

  it('of a field the form does not list goes to the drawn one of its name', async () => {
    const old = side(page(1, text('1R', 'stray') + text('2R', '')), null);
    const next = side('', null, old);
    type(old, '1R', 'Ada');
    type(old, '2R', 'nameless');
    await next.handover.settle();
    expect(next.values.size).toBe(0);
    next.slot.innerHTML = page(1, text('2R', 'stray') + text('1R', ''));
    await takeOver(next, old);
    expect([...next.values]).toEqual([['2R', { value: 'Ada' }]]);
  });

  it('of a field the form does not list goes with the page that was scrolled away', async () => {
    const old = side(page(1, text('1R', 'stray')), null);
    const next = side(page(1, text('1R', 'stray')), null, old);
    type(old, '1R', 'Ada');
    old.slot.innerHTML = '';
    expect(await takeOver(next, old)).toBe(false);
    expect(next.values.size).toBe(0);
  });
});

describe('the focus', () => {
  const twice = (first: string, second: string) => [widget(first, 'who'), widget(second, 'who')];
  const drawn = (first: string, second: string) =>
    page(1, text(first, 'who', 'Ada') + text(second, 'who', 'Ada'));

  it('goes to the same widget of the field, with its caret', async () => {
    const old = side(drawn('7R', '8R'), twice('7R', '8R'));
    const next = side(drawn('8R', '7R'), twice('8R', '7R'), old);
    field(old, '8R').focus();
    field(old, '8R').setSelectionRange(1, 2);
    expect(await takeOver(next, old)).toBe(false);
    expect(document.activeElement).toBe(field(next, '7R'));
    expect([field(next, '7R').selectionStart, field(next, '7R').selectionEnd]).toEqual([1, 2]);
    expect(next.values.size).toBe(0);
  });

  it('goes to the link in the same place, and to the pages when that is gone', async () => {
    const links = page(1, '<a href="#a">1</a><a href="#a">2</a>');
    const old = side(links, null);
    const next = side(links, null, old);
    old.slot.querySelectorAll('a')[1]?.focus();
    await takeOver(next, old);
    expect(document.activeElement).toBe(next.slot.querySelectorAll('a')[1]);
    await takeOver(side(page(1, ''), null, next), next);
    expect(document.activeElement).toBe(container);
  });

  it('goes to the pages from words on them, which are drawn anew', async () => {
    const words = '<div class="page" data-page-number="1"><div class="textLayer" tabindex="-1"></div></div>';
    const old = side(words, []);
    const next = side(words, [], old);
    old.slot.querySelector<HTMLElement>('.textLayer')?.focus();
    await takeOver(next, old);
    expect(document.activeElement).toBe(container);
  });

  it('stays where it is outside the replaced pages', async () => {
    const old = side(drawn('7R', '8R'), twice('7R', '8R'));
    const next = side(drawn('7R', '8R'), twice('7R', '8R'), old);
    const beside = document.body.appendChild(document.createElement('button'));
    beside.focus();
    await takeOver(next, old);
    expect(document.activeElement).toBe(beside);
    beside.remove();
  });

  describe('in a field whose page is not drawn', () => {
    async function leave(more: Partial<FieldWidget> = {}) {
      const old = side(page(3, text('7R', 'who', 'Ada')), [widget('7R', 'who', 3)]);
      const next = side('', [widget('9R', 'who', 3, { value: 'Ada', ...more })], old);
      field(old, '7R').focus();
      field(old, '7R').setSelectionRange(1, 3);
      await takeOver(next, old);
      return next;
    }

    it('keeps the value of the file around what is typed at the caret', async () => {
      const next = await leave();
      expect(next.goToPage).not.toHaveBeenCalled();
      press('nne');
      expect([...next.values]).toEqual([['9R', { value: 'Anne' }]]);
    });

    it('drops the form the file gave the old value, and stays when the file does not say its page', async () => {
      const old = side(page(3, text('7R', 'sum', '1')), [widget('7R', 'sum', 3)]);
      const next = side('', [widget('9R', 'sum', 0)], old);
      field(old, '7R').focus();
      field(old, '7R').setSelectionRange(1, 1);
      next.values.set('9R', { value: '1', formattedValue: '1.00 €' });
      await takeOver(next, old);
      press('2');
      expect([...next.values]).toEqual([['9R', { value: '12', formattedValue: null }]]);
      expect(next.goToPage).not.toHaveBeenCalled();
    });

    it('brings a list into view for a key, which is no text for it', async () => {
      const list = (id: string) => page(3, `<select data-element-id="${id}"><option>A</option></select>`);
      const old = side(list('7R'), [widget('7R', 'city', 3, { type: 'combobox' })]);
      const next = side('', [widget('9R', 'city', 3, { type: 'combobox' })], old);
      field(old, '7R').focus();
      await takeOver(next, old);
      press('b');
      expect(next.goToPage).toHaveBeenLastCalledWith(3);
      expect(next.values.size).toBe(0);
      next.slot.innerHTML = list('9R');
      next.handover.drawn();
      expect(document.activeElement).toBe(field(next, '9R'));
    });

    it.each([
      ['drops the line breaks of a field of one line', false, 'Ann'],
      ['keeps the line breaks of a field of many lines', true, 'An\nn'],
    ])('%s', async (_what, multiline, value) => {
      const next = await leave({ multiline });
      press('n\nn');
      expect(next.values.get('9R')).toMatchObject({ value });
    });

    it('takes no more than the field holds', async () => {
      await leave({ charLimit: 4 });
      expect(keys()?.maxLength).toBe(3);
    });

    it('goes on when the document is replaced once more', async () => {
      const next = await leave();
      press('nn');
      const last = side(page(3, text('4R', 'who', 'Ada')), [widget('4R', 'who', 3, { value: 'Ada' })], next);
      await takeOver(last, next);
      expect(document.activeElement).toBe(field(last, '4R'));
      expect(field(last, '4R').value).toBe('Ann');
      expect(field(last, '4R').selectionStart).toBe(3);
    });

    it('is not moved while a character is composed for it', async () => {
      const next = await leave();
      const sink = keys();
      sink?.dispatchEvent(new Event('compositionstart', { bubbles: true }));
      next.slot.innerHTML = page(3, text('9R', 'who', 'Ada'));
      next.handover.drawn();
      expect(document.activeElement).toBe(sink);
      sink?.dispatchEvent(new Event('compositionend', { bubbles: true }));
      expect(document.activeElement).toBe(field(next, '9R'));
    });

    it('ends when the reader goes on, and what was typed stays', async () => {
      const next = await leave();
      press('nn');
      // Another window comes to the front and goes again.
      keys()?.dispatchEvent(new Event('blur'));
      expect(document.activeElement).toBe(keys());
      container.focus();
      expect(keys()).toBeNull();
      expect([...next.values]).toEqual([['9R', { value: 'Ann' }]]);
      // A second rewrite takes the value along and leaves the focus where the reader put it.
      const last = side('', [widget('4R', 'who', 3)], next);
      await takeOver(last, next);
      expect([...last.values]).toEqual([['4R', { value: 'Ann' }]]);
      expect(document.activeElement).toBe(container);
      expect(keys()).toBeNull();
    });
  });
});

describe('when the replaced pages can go', () => {
  it('waits for the fields of the page the focused field is on now, unless that is out of view', async () => {
    const old = side(page(4, text('7R', 'who')), [widget('7R', 'who', 4)]);
    const next = side('', [widget('5R', 'who', 3)], old);
    expect(next.handover.ready(new Set(), new Set())).toBe(false);
    await known(next);
    field(old, '7R').focus();
    expect(next.handover.ready(new Set([3, 4]), new Set([4]))).toBe(false);
    expect(next.handover.ready(new Set([3, 4]), new Set([3]))).toBe(true);
    expect(next.handover.ready(new Set([4]), new Set())).toBe(true);
  });

  it('waits for no field that is gone', async () => {
    const old = side(page(1, text('7R', 'who')), [widget('7R', 'who')]);
    const next = side('', [], old);
    await known(next);
    field(old, '7R').focus();
    expect(next.handover.ready(new Set([1]), new Set())).toBe(true);
  });

  it('waits until a character is composed', async () => {
    const old = side(page(1, text('7R', 'who')), [widget('7R', 'who')]);
    const next = side('', [], old);
    await known(next);
    field(old, '7R').dispatchEvent(new Event('compositionstart', { bubbles: true }));
    expect(next.handover.ready(new Set([1]), new Set([1]))).toBe(false);
    field(old, '7R').dispatchEvent(new Event('compositionend', { bubbles: true }));
    expect(next.handover.ready(new Set([1]), new Set([1]))).toBe(true);
  });
});
