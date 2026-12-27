/**
 * The form fields pdf.js draws on the page: the names a screen reader reads for them, whether they
 * take input, and which of the values in pdf.js's storage are the reader's.
 */

import type { PDFDocumentProxy } from 'pdfjs-dist';

/** What `getFieldObjects` answers for one widget, as far as the viewer needs it. */
export interface FieldWidget {
  /** The number of the widget's object in this version of the file. */
  readonly id: string;
  readonly name: string;
  readonly type: string;
  readonly value?: unknown;
  /** What a box or a radio button stands for. */
  readonly exportValues?: unknown;
  /** 0-based; negative when the file does not say. */
  readonly page: number;
  readonly rect?: readonly number[];
  readonly charLimit?: number | null;
  readonly multiline?: boolean;
}

/** Every widget of the form, drawn or not. */
export async function fieldWidgets(document: PDFDocumentProxy): Promise<readonly FieldWidget[]> {
  const fields = (await document.getFieldObjects()) as ReadonlyMap<string, readonly FieldWidget[]> | null;
  return [...(fields?.values() ?? [])].flat();
}

/**
 * Takes the values pdf.js wrote while drawing back out of its storage.
 *
 * Drawing a selected radio button stores `false` for every other button of its group, which is
 * what the file already says. Left there, a form that was only looked at counts as edited, and
 * every redraw adds an edit of its own to the undo history. A button the file has selected keeps
 * its `false`: the reader chose another one.
 */
export async function forgetRenderedRadios(document: PDFDocumentProxy): Promise<void> {
  const storage = document.annotationStorage;
  const off = new Set<string>();
  for (const [id, entry] of storage as Iterable<[string, { readonly value?: unknown }]>) {
    if (entry.value === false) off.add(id);
  }
  if (off.size === 0) return;
  for (const { id, type, value, exportValues } of await fieldWidgets(document)) {
    if (type === 'radiobutton' && value !== exportValues && off.has(id)) storage.remove(id);
  }
}

type FieldInput = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

/** On a field this module switched off, as opposed to one the file itself makes read-only. */
const LOCKED = 'data-field-locked';

/**
 * Names the fields drawn under `root` — the tooltip the form gives a field, which pdf.js puts on
 * its box only, else the field's own name — and switches them off in a document that cannot be
 * saved, where a typed value would be lost.
 */
export function prepareFormFields(root: ParentNode, locked: boolean): void {
  const fields = root.querySelectorAll<FieldInput>(
    '.annotationLayer input, .annotationLayer textarea, .annotationLayer select',
  );
  for (const field of fields) {
    if (!field.hasAttribute('aria-label')) {
      const box = field.closest('section') as HTMLElement;
      field.setAttribute('aria-label', box.title || field.name);
    }
    if (locked ? field.disabled : !field.hasAttribute(LOCKED)) continue;
    field.disabled = locked;
    field.toggleAttribute(LOCKED, locked);
  }
}
