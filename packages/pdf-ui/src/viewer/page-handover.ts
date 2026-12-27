/**
 * What the reader is doing on the pages when a rewritten document replaces them: the field or link that
 * has the focus, the caret in it, and the values that were typed and are kept nowhere else yet.
 *
 * A rewrite can give the number of one field to another, so no number of the replaced document is used in
 * the new one: a value goes to the field of the same name, under the number the new document gives it. A
 * field that is gone takes its value with it.
 *
 * The replaced pages take the keys until the new ones are drawn, and then hand over in one step, so no key
 * falls between them. A field whose page is not drawn yet leaves a hidden text field in its place, which
 * takes the keys for it; without one, letters typed into a form would run as shortcuts.
 */

import type { PDFDocumentProxy } from 'pdfjs-dist';
import { type FieldWidget, fieldWidgets } from './form-fields';

const PLACES = '.annotationLayer :is(input, textarea, select, button, a)';

/** One link of the pages, or a field the form does not list, by what it is and where. */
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
  readonly widget: FieldWidget;
  /** The caret in the field, `null` in one that holds no text. */
  readonly selection: Selection | null;
  readonly label: string;
  readonly sink: HTMLInputElement | HTMLTextAreaElement;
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

function find(slot: Element, place: Place): HTMLElement | null {
  const page = slot.querySelector(`.page[data-page-number="${place.page}"]`);
  return (page === null ? undefined : alike(page, place)[place.index]) ?? null;
}

/** Whether `field` holds text with a caret, as opposed to a box to tick or a list. */
const takesText = (field: Element): field is HTMLInputElement | HTMLTextAreaElement =>
  field instanceof HTMLTextAreaElement ||
  (field instanceof HTMLInputElement && (field.type === 'text' || field.type === 'password'));

function selectionOf(element: Element): Selection | null {
  if (!takesText(element)) return null;
  return [Number(element.selectionStart), Number(element.selectionEnd)];
}

/** What pdf.js stores for a widget. */
interface Stored {
  readonly value?: unknown;
  readonly formattedValue?: unknown;
}

/** Shows a stored value in the element drawn for it, as pdf.js does when it draws one. */
function show(element: Element | null, { value, formattedValue }: Stored): void {
  if (element instanceof HTMLSelectElement) {
    const chosen: readonly unknown[] = Array.isArray(value) ? value : [value];
    for (const option of element.options) option.selected = chosen.includes(option.value);
  } else if (element !== null && takesText(element)) element.value = String(formattedValue || value);
  else if (element instanceof HTMLInputElement) element.checked = value === true;
}

const isButton = ({ type }: FieldWidget): boolean => type === 'checkbox' || type === 'radiobutton';

/**
 * The widgets of `to` that are the field of `widget`, one of `from`: those of its name. A field without a
 * name is known by its place on the page alone, and only where no other field has the same.
 */
function counterparts(
  widget: FieldWidget,
  from: readonly FieldWidget[],
  to: readonly FieldWidget[],
): readonly FieldWidget[] {
  if (widget.name !== '') return to.filter(({ name, type }) => name === widget.name && type === widget.type);
  const place = String(widget.rect?.map(Math.round));
  const same = ({ name, type, rect }: FieldWidget) =>
    name === '' && type === widget.type && String(rect?.map(Math.round)) === place;
  const found = to.filter(same);
  return found.length === 1 && from.filter(same).length === 1 ? found : [];
}

export interface PageHandoverOptions {
  /** The scroll container of the pages: it has the focus when nothing on them can take it. */
  readonly container: HTMLElement;
  /** The element these pages are drawn in. */
  readonly slot: HTMLElement;
  readonly document: PDFDocumentProxy;
  /** The pages these replace, which stay on screen until {@link PageHandover.takeOver}. */
  readonly replaces: PageHandover | null;
  /** Show page `page` (1-based), which draws it. */
  readonly goToPage: (page: number) => void;
  /** The fields of both documents are known, which {@link PageHandover.ready} waits for. */
  readonly onFieldsKnown: () => void;
}

export class PageHandover {
  readonly #options: PageHandoverOptions;
  #widgets: readonly FieldWidget[] = [];
  #reading: Promise<void> | null = null;
  /** The fields of this document and of the replaced one are read. */
  readonly #learning: Promise<void>;
  #learned = false;
  #replaces: PageHandover | null;
  /** The widgets with a value the shell has not taken yet, the last edited last, each with its edit. */
  readonly #edited = new Map<string, number>();
  #edits = 0;
  /** The edits of the replaced pages that are in this document. */
  readonly #adopted = new Map<string, number>();
  #composing = false;
  #pending: Pending | null = null;

  constructor(options: PageHandoverOptions) {
    this.#options = options;
    this.#replaces = options.replaces;
    const { container } = options;
    // Not in the capture phase: the field stores its value first.
    container.addEventListener('input', this.#onEdit);
    container.addEventListener('change', this.#onEdit);
    container.addEventListener('compositionstart', this.#onComposition, true);
    container.addEventListener('compositionend', this.#onComposition, true);
    this.#learning = options.replaces === null ? Promise.resolve() : this.#learn(options.replaces);
  }

  dispose(): void {
    const { container } = this.#options;
    container.removeEventListener('input', this.#onEdit);
    container.removeEventListener('change', this.#onEdit);
    container.removeEventListener('compositionstart', this.#onComposition, true);
    container.removeEventListener('compositionend', this.#onComposition, true);
    this.#over();
  }

  async #learn(replaced: PageHandover): Promise<void> {
    await Promise.all([this.#read(), replaced.#read()]);
    this.#learned = true;
    this.#options.onFieldsKnown();
  }

  #read(): Promise<void> {
    this.#reading ??= fieldWidgets(this.#options.document).then(
      (widgets) => {
        this.#widgets = widgets;
      },
      // Without the list, a field is still found by its name among those that are drawn.
      () => undefined,
    );
    return this.#reading;
  }

  readonly #onEdit = ({ target }: Event): void => {
    if (target instanceof HTMLElement && this.#options.slot.contains(target) && target.dataset.elementId)
      this.#note(target.dataset.elementId);
  };

  readonly #onComposition = ({ type, target }: Event): void => {
    if (target !== this.#pending?.sink && !this.#options.slot.contains(target as Element)) return;
    this.#composing = type === 'compositionstart';
    this.drawn();
  };

  #note(id: string): void {
    this.#edited.delete(id);
    this.#edits += 1;
    this.#edited.set(id, this.#edits);
  }

  #store(id: string, value: Stored): void {
    this.#options.document.annotationStorage.setValue(id, value);
    show(this.#drawnFor(id), value);
    this.#note(id);
  }

  #drawnFor(id: string): HTMLElement | null {
    return this.#options.slot.querySelector(`[data-element-id="${id}"]`);
  }

  /** Whether the value of `id` was typed after this document was made, so an older one must not replace it. */
  holds(id: string): boolean {
    return this.#edited.has(id);
  }

  /**
   * Puts the values typed on the replaced pages into this document. Resolves with what to call once the
   * shell has the values the document holds now; one that is edited in between stays to be handed over.
   */
  async settle(): Promise<() => void> {
    const replaced = this.#replaces;
    if (replaced !== null) {
      await this.#learning;
      this.#adopt(replaced);
    }
    const taken = [...this.#edited];
    const adopted = [...this.#adopted];
    return () => {
      this.#forget(taken);
      if (replaced !== null) replaced.#forget(adopted);
    };
  }

  #forget(taken: readonly (readonly [string, number])[]): void {
    for (const [id, edit] of taken) if (this.#edited.get(id) === edit) this.#edited.delete(id);
  }

  #adopt(replaced: PageHandover): void {
    for (const [id, edit] of [...replaced.#edited]) {
      if (this.#adopted.get(id) === edit) continue;
      const stored = replaced.#options.document.annotationStorage.getRawValue(id) as Stored | undefined;
      if (stored === undefined) continue;
      const widget = replaced.#listed(id);
      if (widget === undefined) {
        const target = this.#unlisted(replaced.#drawnFor(id))?.dataset.elementId;
        // Its page may still be drawn before the replaced ones go.
        if (target === undefined) continue;
        this.#store(target, { ...stored });
      } else if (widget.type !== 'radiobutton' || stored.value === true) {
        // The widgets of one name are one field; a button is on where it stands for the value that is on.
        for (const target of this.#counterparts(widget, replaced)) {
          const value = isButton(widget)
            ? stored.value === true && target.exportValues === widget.exportValues
            : stored.value;
          this.#store(target.id, { ...stored, value });
        }
      }
      this.#adopted.set(id, edit);
    }
  }

  #listed(id: string | undefined): FieldWidget | undefined {
    return this.#widgets.find((widget) => widget.id === id);
  }

  #counterparts(widget: FieldWidget, replaced: PageHandover): readonly FieldWidget[] {
    return counterparts(widget, replaced.#widgets, this.#widgets);
  }

  /** The one of them that stands where `widget` does among those of its field; `null`: the field is gone. */
  #counterpart(widget: FieldWidget, replaced: PageHandover): FieldWidget | null {
    const were = counterparts(widget, replaced.#widgets, replaced.#widgets);
    const are = this.#counterparts(widget, replaced);
    return are[were.indexOf(widget)] ?? are[0] ?? null;
  }

  /** The element here for one of the replaced pages that is a link, or a field the form does not list. */
  #unlisted(element: Element | null): HTMLElement | null {
    const place = element === null ? null : placeOf(element);
    if (place === null || (place.tag !== 'A' && place.name === '')) return null;
    return find(this.#options.slot, place);
  }

  /**
   * Whether the replaced pages can go now: the fields of both documents are known, no character is being
   * composed, and the page of the field or link with the focus has its fields here too, or is not in view.
   */
  ready(visible: ReadonlySet<number>, drawn: ReadonlySet<number>): boolean {
    const replaced = this.#replaces;
    if (replaced === null || !this.#learned || replaced.#composing) return false;
    const { activeElement } = document;
    if (!(activeElement instanceof HTMLElement) || !replaced.#options.slot.contains(activeElement))
      return true;
    const widget = replaced.#listed(activeElement.dataset.elementId);
    // A field that is gone is on no page, and nothing waits for it.
    const page =
      widget === undefined
        ? (placeOf(activeElement)?.page ?? 0)
        : (this.#counterpart(widget, replaced)?.page ?? -1) + 1;
    return !visible.has(page) || drawn.has(page);
  }

  /** Take the values and the focus from the replaced pages, which go now; whether a value came along. */
  takeOver(): boolean {
    const replaced = this.#replaces;
    if (replaced === null) return false;
    this.#adopt(replaced);
    this.#replaces = null;
    const { activeElement } = document;
    const pending = replaced.#pending;
    if (pending !== null) {
      const { widget, label } = pending;
      this.#focus(this.#counterpart(widget, replaced), replaced.#caret(pending), label);
    } else if (activeElement instanceof HTMLElement && replaced.#options.slot.contains(activeElement)) {
      const widget = replaced.#listed(activeElement.dataset.elementId);
      const selection = selectionOf(activeElement);
      if (widget === undefined) this.#focusElement(this.#unlisted(activeElement), selection);
      else {
        const label = activeElement.getAttribute('aria-label') ?? widget.name;
        this.#focus(this.#counterpart(widget, replaced), selection, label);
      }
    }
    return this.#edited.size > 0;
  }

  #focus(widget: FieldWidget | null, selection: Selection | null, label: string): void {
    const element = widget === null ? null : this.#drawnFor(widget.id);
    if (widget === null || element !== null) this.#focusElement(element, selection);
    else this.#wait(widget, selection, label);
  }

  #focusElement(element: HTMLElement | null, selection: Selection | null): void {
    (element ?? this.#options.container).focus({ preventScroll: true });
    if (element !== null && selection !== null && takesText(element)) element.setSelectionRange(...selection);
  }

  /** The page of a field is not drawn: a hidden text field takes the keys until it is. */
  #wait(widget: FieldWidget, selection: Selection | null, label: string): void {
    const { container, document: pdf, goToPage } = this.#options;
    const stored = pdf.annotationStorage.getRawValue(widget.id) as Stored | undefined;
    const before = String(stored?.value ?? widget.value ?? '');
    // The browser keeps line breaks out of an input, as it does out of the field itself.
    const sink = document.createElement(widget.multiline ? 'textarea' : 'input');
    sink.setAttribute('aria-label', label);
    sink.dataset.fieldKeys = '';
    // Under 16 px a phone zooms into a field that takes the focus.
    sink.style.cssText =
      'position:fixed;top:0;left:0;width:1px;height:1px;padding:0;border:0;opacity:0;font-size:16px;pointer-events:none;resize:none';
    if (selection !== null && widget.charLimit)
      sink.maxLength = Math.max(0, widget.charLimit - before.length + selection[1] - selection[0]);
    sink.addEventListener('input', () => {
      if (selection !== null) {
        const value = before.slice(0, selection[0]) + sink.value + before.slice(selection[1]);
        for (const { id } of counterparts(widget, this.#widgets, this.#widgets))
          this.#store(id, { value, ...(stored?.formattedValue ? { formattedValue: null } : {}) });
      }
      // Typing into a field out of view brings it into view, as the browser does.
      if (widget.page >= 0) goToPage(widget.page + 1);
    });
    sink.addEventListener('blur', () => {
      // Another window has the keys for now: the field is still the one with the focus.
      if (this.#pending?.sink === sink && document.activeElement !== sink) this.#over();
    });
    this.#pending = { widget, selection, label, sink };
    container.append(sink);
    sink.focus({ preventScroll: true });
  }

  /** Where the caret of a waiting field is, after what was typed for it. */
  #caret({ selection, sink }: Pending): Selection | null {
    if (selection === null || sink.value === '') return selection;
    const at = selection[0] + sink.value.length;
    return [at, at];
  }

  #over(): void {
    const sink = this.#pending?.sink;
    this.#pending = null;
    sink?.remove();
  }

  /** The fields of a page were drawn: the one that waits for the focus takes it, with its caret. */
  drawn(): void {
    const pending = this.#pending;
    const target = pending === null || this.#composing ? null : this.#drawnFor(pending.widget.id);
    if (pending === null || target === null) return;
    // Gone from here on: the field takes the focus from it, and its blur ends nothing.
    this.#pending = null;
    const stored = this.#options.document.annotationStorage.getRawValue(pending.widget.id);
    if (stored !== undefined) show(target, stored as Stored);
    target.focus({ preventScroll: pending.sink.value === '' });
    const caret = this.#caret(pending);
    if (caret !== null && takesText(target)) target.setSelectionRange(...caret);
    pending.sink.remove();
  }
}
