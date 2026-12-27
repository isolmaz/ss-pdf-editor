// @vitest-environment happy-dom
/**
 * The pages of a rewritten document take over from the ones the reader was on: the focus, the caret, and
 * every value typed that the shell has not taken yet. The two documents are DOM as pdf.js draws it, with a
 * storage each; object numbers differ between them, as they can after a rewrite.
 */

import type { PDFDocumentProxy } from 'pdfjs-dist';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PageHandover } from './page-handover';

interface Side {
  readonly slot: HTMLElement;
  readonly values: Map<string, unknown>;
  readonly goToPage: ReturnType<typeof vi.fn<(page: number) => void>>;
  readonly handover: PageHandover;
}

let container: HTMLElement;
let sides: Side[];

const page = (number: number, inner: string) =>
  `<div class="page" data-page-number="${number}"><div class="annotationLayer">${inner}</div></div>`;

function side(html: string, pages: Record<string, number[]> = {}): Side {
  const slot = container.appendChild(document.createElement('div'));
  slot.innerHTML = html;
  const values = new Map<string, unknown>();
  const goToPage = vi.fn<(page: number) => void>();
  const pdf = {
    annotationStorage: {
      getRawValue: (id: string) => values.get(id),
      setValue: (id: string, value: unknown) => values.set(id, value),
    },
    getFieldObjects: async () =>
      new Map(Object.entries(pages).map(([name, on]) => [name, on.map((number) => ({ page: number - 1 }))])),
  } as unknown as PDFDocumentProxy;
  const made = {
    slot,
    values,
    goToPage,
    handover: new PageHandover({ container, slot, document: pdf, goToPage }),
  };
  sides.push(made);
  return made;
}

const field = <T extends HTMLElement = HTMLInputElement>({ slot }: Side, selector: string) => {
  const found = slot.querySelector<T>(selector);
  if (found === null) throw new Error(`no ${selector}`);
  return found;
};
const keys = () => container.querySelector<HTMLTextAreaElement>('[data-field-keys]');
/** The reader types: the browser has changed the value, pdf.js stores it. */
function type(on: Side, input: HTMLInputElement, value: string) {
  input.value = value;
  on.values.set(input.dataset.elementId ?? '', { value });
  input.dispatchEvent(new Event('input', { bubbles: true }));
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

const twoWidgets = (first: string, second: string) =>
  page(
    1,
    `<input type="text" name="who" data-element-id="${first}"><input type="text" name="who" data-element-id="${second}">`,
  );

describe('handing the pages over', () => {
  it('gives the focus to the same widget of the field, with the caret and what was typed last', () => {
    const old = side(twoWidgets('7R', '8R'));
    const next = side(twoWidgets('17R', '18R'));
    const was = field(old, '[data-element-id="8R"]');
    was.focus();
    type(old, was, 'Ada');
    was.setSelectionRange(1, 2);
    expect(old.handover.handOver(next.handover)).toBe(true);
    const now = field(next, '[data-element-id="18R"]');
    expect(document.activeElement).toBe(now);
    expect([now.value, now.selectionStart, now.selectionEnd]).toEqual(['Ada', 1, 2]);
    expect(next.values.get('18R')).toEqual({ value: 'Ada' });
  });

  it('leaves the value the new document has when the shell took the last one typed', () => {
    const old = side(twoWidgets('7R', '8R'));
    const next = side(twoWidgets('7R', '8R'));
    const was = field(old, '[data-element-id="7R"]');
    was.focus();
    type(old, was, 'Ada');
    old.handover.taken();
    const now = field(next, '[data-element-id="7R"]');
    now.value = 'Undone';
    expect(old.handover.handOver(next.handover)).toBe(false);
    expect(document.activeElement).toBe(now);
    expect(now.value).toBe('Undone');
    expect(next.values.size).toBe(0);
  });

  it('takes along a box that was ticked and a list, whose field no longer has the focus', () => {
    const form = page(
      1,
      '<input type="checkbox" name="agree" data-element-id="1R"><select name="city" data-element-id="2R"><option>A</option><option>B</option></select>',
    );
    const old = side(form);
    const next = side(form);
    field(old, 'input').checked = true;
    old.values.set('1R', { value: true });
    field(old, 'input').dispatchEvent(new Event('change', { bubbles: true }));
    field<HTMLSelectElement>(old, 'select').selectedIndex = 1;
    old.values.set('2R', { value: 'B' });
    field(old, 'select').dispatchEvent(new Event('input', { bubbles: true }));
    expect(old.handover.handOver(next.handover)).toBe(true);
    expect(field(next, 'input').checked).toBe(true);
    expect(field<HTMLSelectElement>(next, 'select').value).toBe('B');
    expect([...next.values]).toEqual([
      ['1R', { value: true }],
      ['2R', { value: 'B' }],
    ]);
  });

  it('gives the focus to the link in the same place, and to the pages when the element is gone', () => {
    const links = page(1, '<a href="#a">1</a><a href="#a">2</a>');
    const old = side(links);
    const next = side(links);
    old.slot.querySelectorAll('a')[1]?.focus();
    old.handover.handOver(next.handover);
    expect(document.activeElement).toBe(next.slot.querySelectorAll('a')[1]);
    next.handover.handOver(side(page(1, '')).handover);
    expect(document.activeElement).toBe(container);
  });

  it('leaves a focus alone that is not on the replaced pages', () => {
    const old = side(twoWidgets('7R', '8R'));
    const next = side(twoWidgets('7R', '8R'));
    const beside = document.body.appendChild(document.createElement('button'));
    beside.focus();
    old.handover.handOver(next.handover);
    expect(document.activeElement).toBe(beside);
    beside.remove();
  });
});

describe('when the pages can go', () => {
  it('waits for the fields of the page with the focus, unless that page is out of view', () => {
    const old = side(twoWidgets('7R', '8R'));
    expect(old.handover.ready(new Set([1]), new Set())).toBe(true);
    field(old, 'input').focus();
    expect(old.handover.ready(new Set([1]), new Set())).toBe(false);
    expect(old.handover.ready(new Set([1]), new Set([1]))).toBe(true);
    expect(old.handover.ready(new Set([2]), new Set([2]))).toBe(true);
  });

  it('waits until a character is composed', () => {
    const old = side(twoWidgets('7R', '8R'));
    const input = field(old, 'input');
    input.dispatchEvent(new Event('compositionstart', { bubbles: true }));
    expect(old.handover.ready(new Set([1]), new Set([1]))).toBe(false);
    input.dispatchEvent(new Event('compositionend', { bubbles: true }));
    expect(old.handover.ready(new Set([1]), new Set([1]))).toBe(true);
  });
});

describe('a field whose page is not drawn', () => {
  const drawn = page(3, '<input type="text" name="who" value="Ada" data-element-id="7R">');

  function leave(pages: Record<string, number[]>) {
    const old = side(drawn);
    const next = side(page(3, ''), pages);
    const was = field(old, 'input');
    was.focus();
    was.setSelectionRange(3, 3);
    old.handover.handOver(next.handover);
    old.slot.remove();
    return next;
  }

  it('gets the keys typed meanwhile, at its caret, and comes into view for them', async () => {
    const next = leave({ who: [3] });
    const sink = keys() as HTMLTextAreaElement;
    // A text field: the shortcuts leave its letters alone.
    expect(document.activeElement).toBe(sink);
    expect(next.goToPage).not.toHaveBeenCalled();
    sink.value = ' Byron';
    sink.dispatchEvent(new Event('input', { bubbles: true }));
    expect(next.goToPage).toHaveBeenCalledWith(3);
    next.slot.innerHTML = drawn;
    const stored = vi.fn();
    field(next, 'input').addEventListener('input', stored);
    next.handover.drawn();
    expect(document.activeElement).toBe(field(next, 'input'));
    expect(field(next, 'input').value).toBe('Ada Byron');
    expect(stored).toHaveBeenCalledOnce();
    expect(keys()).toBeNull();
  });

  it('keeps what was typed when the document is replaced once more', () => {
    const next = leave({ who: [3] });
    (keys() as HTMLTextAreaElement).value = '!';
    const last = side(drawn, { who: [3] });
    next.handover.handOver(last.handover);
    next.handover.dispose();
    last.handover.drawn();
    expect(field(last, 'input').value).toBe('Ada!');
    expect(document.activeElement).toBe(field(last, 'input'));
  });

  it('is found on the page it is on now', async () => {
    const next = leave({ who: [2] });
    await vi.waitFor(() => {
      keys()?.dispatchEvent(new Event('input', { bubbles: true }));
      expect(next.goToPage).toHaveBeenLastCalledWith(2);
    });
  });

  it('leaves the focus to the pages when the new document has no such field, or the reader went on', async () => {
    leave({});
    await vi.waitFor(() => expect(document.activeElement).toBe(container));
    expect(keys()).toBeNull();
    leave({ who: [3] });
    container.focus();
    expect(keys()).toBeNull();
  });
});
