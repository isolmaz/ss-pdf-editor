/**
 * What the reader is doing on the pages when a rewritten document replaces them: the field or link that
 * has the focus, the caret in it, and the values that were typed and are kept nowhere else yet.
 *
 * The replaced pages take the keys until the new ones are drawn, and then hand over in one step, so no key
 * falls between them. A field whose page is not drawn yet leaves a hidden text field in its place, which
 * takes the keys for it; without one, letters typed into a form would run as shortcuts.
 */

import type { PDFDocumentProxy } from 'pdfjs-dist';

type Field = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

const PLACES = '.annotationLayer :is(input, textarea, select, button, a)';

/** One field or link of the pages, by what it is and not by its object number, which a rewrite can change. */
interface Place {
  readonly page: number;
  readonly tag: string;
  readonly name: string;
  readonly href: string;
  /** Which of the page's elements that are alike in all of this. */
  readonly index: number;
}

type Selection = readonly [start: number, end: number];

/** A field whose page is not drawn: the hidden text field that has the focus for it. */
interface Pending {
  place: Place;
  readonly selection: Selection | null;
  readonly sink: HTMLTextAreaElement;
}

const nameOf = (element: Element): string => element.getAttribute('name') ?? '';

function alike(page: Element, { tag, name, href }: Omit<Place, 'index' | 'page'>): HTMLElement[] {
  return [...page.querySelectorAll<HTMLElement>(PLACES)].filter(
    (element) =>
      element.tagName === tag && nameOf(element) === name && (element.getAttribute('href') ?? '') === href,
  );
}

function placeOf(element: Element): Place | null {
  const page = element.closest<HTMLElement>('.page');
  if (page === null || !element.matches(PLACES)) return null;
  const kind = {
    tag: element.tagName,
    name: nameOf(element),
    href: element.getAttribute('href') ?? '',
  };
  return {
    ...kind,
    page: Number(page.dataset.pageNumber),
    index: alike(page, kind).indexOf(element as HTMLElement),
  };
}

/** The element at `place` in the pages of `slot`; a named field is found on whichever page it is now. */
function find(slot: Element, place: Place): HTMLElement | null {
  const page = slot.querySelector(`.page[data-page-number="${place.page}"]`);
  const here = page === null ? undefined : alike(page, place)[place.index];
  return here ?? (place.name === '' ? null : (alike(slot, place)[0] ?? null));
}

const isField = (element: Element | null): element is Field =>
  element instanceof HTMLInputElement ||
  element instanceof HTMLTextAreaElement ||
  element instanceof HTMLSelectElement;

/** Whether `field` holds text with a caret, as opposed to a box to tick or a list. */
const takesText = (field: Element): field is HTMLInputElement | HTMLTextAreaElement =>
  field instanceof HTMLTextAreaElement ||
  (field instanceof HTMLInputElement && (field.type === 'text' || field.type === 'password'));

function selectionOf(element: Element): Selection | null {
  if (!takesText(element)) return null;
  const end = element.value.length;
  return [element.selectionStart ?? end, element.selectionEnd ?? end];
}

function copyValue(from: Field, to: Field): void {
  if (from instanceof HTMLSelectElement) {
    if (!(to instanceof HTMLSelectElement)) return;
    for (const [index, option] of [...to.options].entries())
      option.selected = from.options[index]?.selected ?? false;
  } else if (from.type === 'checkbox' || from.type === 'radio') {
    if (to instanceof HTMLInputElement) to.checked = (from as HTMLInputElement).checked;
  } else if (takesText(to)) to.value = from.value;
}

export interface PageHandoverOptions {
  /** The scroll container of the pages: it has the focus when nothing on them can take it. */
  readonly container: HTMLElement;
  /** The element these pages are drawn in. */
  readonly slot: HTMLElement;
  readonly document: PDFDocumentProxy;
  /** Show page `page` (1-based), which draws it. */
  readonly goToPage: (page: number) => void;
}

export class PageHandover {
  readonly #options: PageHandoverOptions;
  /** The fields with a value the shell has not taken yet. */
  readonly #untaken = new Set<Field>();
  #composing = false;
  #pending: Pending | null = null;

  constructor(options: PageHandoverOptions) {
    this.#options = options;
    const { container } = options;
    container.addEventListener('input', this.#onEdit, true);
    container.addEventListener('change', this.#onEdit, true);
    container.addEventListener('compositionstart', this.#onComposition, true);
    container.addEventListener('compositionend', this.#onComposition, true);
  }

  dispose(): void {
    const { container } = this.#options;
    container.removeEventListener('input', this.#onEdit, true);
    container.removeEventListener('change', this.#onEdit, true);
    container.removeEventListener('compositionstart', this.#onComposition, true);
    container.removeEventListener('compositionend', this.#onComposition, true);
    this.#pending?.sink.remove();
    this.#pending = null;
  }

  readonly #onEdit = ({ target }: Event): void => {
    if (target instanceof Element && isField(target) && this.#options.slot.contains(target))
      this.#untaken.add(target);
  };

  readonly #onComposition = ({ type, target }: Event): void => {
    if (target instanceof Element && this.#options.slot.contains(target))
      this.#composing = type === 'compositionstart';
  };

  /** The shell has the values as they are now. */
  taken(): void {
    this.#untaken.clear();
  }

  /**
   * Whether the pages can go now: no character is being composed on them, and the page of the field or link
   * with the focus has its fields in the new document too, or is not in view there.
   */
  ready(visible: ReadonlySet<number>, drawn: ReadonlySet<number>): boolean {
    if (this.#composing) return false;
    const { activeElement } = document;
    const place =
      activeElement !== null && this.#options.slot.contains(activeElement) ? placeOf(activeElement) : null;
    return place === null || !visible.has(place.page) || drawn.has(place.page);
  }

  /** Give the values and the focus to the pages that replace these; whether a value went along. */
  handOver(next: PageHandover): boolean {
    const { slot } = this.#options;
    const names = new Set([...this.#untaken].map(nameOf));
    // Widgets of one name are one field: pdf.js keeps a value for each of them.
    const edited = [...slot.querySelectorAll<HTMLElement>(PLACES)].filter(
      (element): element is Field => isField(element) && names.has(nameOf(element)),
    );
    for (const field of edited) this.#carry(field, next);

    const { activeElement } = document;
    if (this.#pending !== null) {
      const { place, selection, sink } = this.#pending;
      next.#wait(place, selection, sink.getAttribute('aria-label') ?? place.name, sink.value);
    } else if (activeElement !== null && slot.contains(activeElement)) {
      const place = placeOf(activeElement);
      const target = place === null ? null : find(next.#options.slot, place);
      const selection = selectionOf(activeElement);
      if (target !== null) {
        target.focus({ preventScroll: true });
        if (selection !== null && takesText(target)) target.setSelectionRange(...selection);
      } else if (place !== null && isField(activeElement))
        next.#wait(place, selection, activeElement.getAttribute('aria-label') ?? place.name, '');
      else this.#options.container.focus({ preventScroll: true });
    }
    return edited.length > 0;
  }

  #carry(field: Field, next: PageHandover): void {
    const place = placeOf(field);
    const target = place === null ? null : find(next.#options.slot, place);
    const id = field.dataset.elementId;
    const value = id === undefined ? undefined : this.#options.document.annotationStorage.getRawValue(id);
    if (id === undefined || value === undefined) return;
    next.#options.document.annotationStorage.setValue(target?.dataset.elementId ?? id, { ...value });
    if (!isField(target)) return;
    copyValue(field, target);
    next.#untaken.add(target);
  }

  /** The page of a field is not drawn: a hidden text field takes the keys until it is. */
  #wait(place: Place, selection: Selection | null, label: string, typed: string): void {
    const { container, document: pdf, goToPage } = this.#options;
    const sink = document.createElement('textarea');
    sink.setAttribute('aria-label', label);
    sink.dataset.fieldKeys = '';
    sink.value = typed;
    // Under 16 px a phone zooms into a field that takes the focus.
    sink.style.cssText =
      'position:fixed;top:0;left:0;width:1px;height:1px;padding:0;border:0;opacity:0;font-size:16px;pointer-events:none;resize:none';
    const pending: Pending = { place, selection, sink };
    this.#pending = pending;
    // Typing into a field out of view brings it into view, as the browser does.
    sink.addEventListener('input', () => goToPage(pending.place.page));
    sink.addEventListener('blur', () => {
      if (sink.value === '' && this.#pending === pending) this.#over();
    });
    container.append(sink);
    sink.focus({ preventScroll: true });
    if (typed !== '') goToPage(place.page);
    void this.#locate(pdf, pending);
  }

  /** The new document may have the field on another page, or not at all. */
  async #locate(pdf: PDFDocumentProxy, pending: Pending): Promise<void> {
    const fields = (await pdf.getFieldObjects().catch(() => null)) as ReadonlyMap<
      string,
      readonly { readonly page: number }[]
    > | null;
    if (this.#pending !== pending) return;
    const pages = (fields?.get(pending.place.name) ?? []).map(({ page }) => page + 1);
    const [first] = pages;
    if (first === undefined) {
      const focused = document.activeElement === pending.sink;
      this.#over();
      if (focused) this.#options.container.focus({ preventScroll: true });
    } else if (!pages.includes(pending.place.page)) {
      pending.place = { ...pending.place, page: first };
      if (pending.sink.value !== '') this.#options.goToPage(first);
    }
  }

  #over(): void {
    const sink = this.#pending?.sink;
    this.#pending = null;
    sink?.remove();
  }

  /** The fields of a page were drawn: the one that waits for the focus takes it, with what was typed for it. */
  drawn(): void {
    const pending = this.#pending;
    if (pending === null) return;
    const target = find(this.#options.slot, pending.place);
    if (target === null) return;
    const { selection, sink } = pending;
    const typed = sink.value;
    const focused = document.activeElement === sink;
    // Gone from here on: the field takes the focus from it, and its blur ends nothing.
    this.#pending = null;
    if (focused) target.focus({ preventScroll: typed === '' });
    sink.remove();
    if (!takesText(target)) return;
    if (selection !== null) target.setSelectionRange(...selection);
    if (typed === '') return;
    const [start, end] = selection ?? [target.value.length, target.value.length];
    target.setRangeText(typed, start, end, 'end');
    target.dispatchEvent(new Event('input', { bubbles: true }));
  }
}
