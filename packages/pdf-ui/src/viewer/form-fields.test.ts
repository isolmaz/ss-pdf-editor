// @vitest-environment happy-dom
/**
 * The form fields pdf.js draws on the page, against the real engine: a real form, read by pdf.js,
 * its real annotation layer writing the inputs and its real storage taking the values.
 */

import { openWithPdfjs, type PdfDocumentHandle } from 'pdf-core/engines/pdfjs-handle';
import { AnnotationLayer } from 'pdfjs-dist';
import { afterEach, describe, expect, it } from 'vitest';
import { mupdfForTests, textPdf } from '../pdf-fixtures';
import { forgetRenderedRadios, prepareFormFields } from './form-fields';

/**
 * One page: a radio group `Plan` of the buttons Free, Pro and Team with Pro selected, a text field
 * `City` with the tooltip "Home city", a second one `Note` without a tooltip, a read-only one
 * `Code` and a check box `Agree`.
 */
async function formPdf(): Promise<Uint8Array> {
  const mupdf = await mupdfForTests();
  const doc = new mupdf.PDFDocument();
  doc.insertPage(0, doc.addPage([0, 0, 400, 400], 0, {}, ''));
  const page = doc.findPage(0);
  const look = doc.addStream('', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 20, 20] });
  const annots: InstanceType<typeof mupdf.PDFObject>[] = [];
  const widget = (y: number, entries: Record<string, unknown>) => {
    const made = doc.addObject({
      Type: 'Annot',
      Subtype: 'Widget',
      Rect: [20, y, 200, y + 20],
      F: 4,
      P: page,
      ...entries,
    });
    annots.push(made);
    return made;
  };
  const radio = doc.addObject({ FT: 'Btn', Ff: 1 << 15, T: doc.newString('Plan'), V: doc.newName('Pro') });
  radio.put(
    'Kids',
    ['Free', 'Pro', 'Team'].map((option, index) =>
      widget(20 + 30 * index, {
        Parent: radio,
        AS: doc.newName(option === 'Pro' ? 'Pro' : 'Off'),
        AP: { N: { [option]: look, Off: look } },
      }),
    ),
  );
  const text = (y: number, name: string, extra: Record<string, unknown> = {}) =>
    widget(y, { FT: 'Tx', T: doc.newString(name), DA: doc.newString('/Helv 12 Tf 0 g'), ...extra });
  const fields = [
    radio,
    text(140, 'City', { TU: doc.newString('Home city') }),
    text(170, 'Note'),
    text(200, 'Code', { Ff: 1 }),
    widget(230, {
      FT: 'Btn',
      T: doc.newString('Agree'),
      AS: doc.newName('Off'),
      AP: { N: { Yes: look, Off: look } },
    }),
  ];
  page.put('Annots', annots);
  doc
    .getTrailer()
    .get('Root')
    .put('AcroForm', doc.addObject({ Fields: fields }));
  const bytes = new Uint8Array(doc.saveToBuffer('').asUint8Array());
  doc.destroy();
  return bytes;
}

/** Draws the page's annotation layer into the document, as the viewer does. */
async function drawFields(handle: PdfDocumentHandle): Promise<HTMLElement> {
  const page = await handle.raw.getPage(1);
  const div = document.createElement('div');
  div.className = 'annotationLayer';
  document.body.replaceChildren(div);
  const viewport = page.getViewport({ scale: 1, dontFlip: true });
  const fieldObjects = await handle.raw.getFieldObjects();
  const linkService = { eventBus: null, externalLinkTarget: 0, externalLinkRel: '' };
  const layer = new AnnotationLayer({
    div,
    page,
    viewport,
    annotationStorage: handle.raw.annotationStorage,
    linkService,
  } as never);
  await layer.render({
    annotations: await page.getAnnotations({ intent: 'display' }),
    renderForms: true,
    fieldObjects,
  } as never);
  return document.body;
}

const stored = (handle: PdfDocumentHandle) =>
  Object.fromEntries(handle.raw.annotationStorage as unknown as Iterable<[string, unknown]>);
const inputs = (root: HTMLElement, name: string) => [
  ...root.querySelectorAll<HTMLInputElement>(`input[name="${name}"]`),
];

let handle: PdfDocumentHandle;
afterEach(async () => {
  document.body.replaceChildren();
  await handle.destroy();
});

describe('forgetRenderedRadios', () => {
  it('leaves nothing in the storage of a form that was only drawn', async () => {
    handle = await openWithPdfjs(await formPdf());
    await drawFields(handle);
    // The selected button switches its siblings off in the storage as it is drawn.
    expect(Object.values(stored(handle))).toEqual([{ value: false }, { value: false }]);

    await forgetRenderedRadios(handle.raw);

    expect(stored(handle)).toEqual({});
  });

  it('keeps what the reader chose, the switched-off choice of the file with it, and every other value', async () => {
    handle = await openWithPdfjs(await formPdf());
    const root = await drawFields(handle);
    // The layer lists its fields from the top of the page down, and Team is the highest.
    const [team, pro] = inputs(root, 'Plan') as [HTMLInputElement, HTMLInputElement];
    const [agree] = inputs(root, 'Agree') as [HTMLInputElement];
    team.checked = true;
    team.dispatchEvent(new Event('change', { bubbles: true }));
    agree.checked = false;
    agree.dispatchEvent(new Event('change', { bubbles: true }));
    const id = (input: HTMLInputElement) => input.getAttribute('data-element-id') as string;

    await forgetRenderedRadios(handle.raw);

    expect(stored(handle)).toEqual({
      [id(pro)]: { value: false },
      [id(team)]: { value: true },
      [id(agree)]: { value: false },
    });
  });

  it('leaves the values of a document that lists no form fields', async () => {
    handle = await openWithPdfjs(await textPdf([['No form']]));
    handle.raw.annotationStorage.setValue('9R', { value: false });

    await forgetRenderedRadios(handle.raw);

    expect(stored(handle)).toEqual({ '9R': { value: false } });
  });
});

describe('prepareFormFields', () => {
  it('names each field after its tooltip, else after the field, and keeps a name it already has', async () => {
    handle = await openWithPdfjs(await formPdf());
    const root = await drawFields(handle);
    (inputs(root, 'Agree')[0] as HTMLInputElement).setAttribute('aria-label', 'From the structure tree');

    prepareFormFields(root, false);

    const label = (name: string) => inputs(root, name).map((input) => input.getAttribute('aria-label'));
    expect(label('City')).toEqual(['Home city']);
    expect(label('Note')).toEqual(['Note']);
    expect(label('Plan')).toEqual(['Plan', 'Plan', 'Plan']);
    expect(label('Agree')).toEqual(['From the structure tree']);
  });

  it('switches every field off in a locked document, and back on except the ones the file locks', async () => {
    handle = await openWithPdfjs(await formPdf());
    const root = await drawFields(handle);
    const off = () => [...root.querySelectorAll('input')].map((input) => input.disabled);

    prepareFormFields(root, true);
    expect(off()).not.toContain(false);

    prepareFormFields(root, false);
    expect(off().filter((disabled) => disabled)).toHaveLength(1);
    expect((inputs(root, 'Code')[0] as HTMLInputElement).disabled).toBe(true);
  });
});
