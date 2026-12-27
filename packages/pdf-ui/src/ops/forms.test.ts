/**
 * The three form dialogs, run against real bytes and read back with MuPDF's widget API: the
 * values a fill leaves, the flag a lock sets, the field a creation adds and the data an
 * export hands over or an import applies.
 */

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { readFormFields } from 'pdf-core';
import { createTranslator, ToolError } from 'pdf-shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OpRunContext, OpRunResult } from '../dialogs/types';
import { mupdfForTests, textPdf } from '../pdf-fixtures';
import { createFieldDialog, formDataDialog, formFieldsDialog } from './forms';

type PdfObject = ReturnType<
  InstanceType<Awaited<ReturnType<typeof mupdfForTests>>['PDFDocument']>['findPage']
>;

/**
 * A page with the text fields `ad` (max length 5), `a`, `b` (numbers) and `toplam`, a checkbox
 * and a list box. `extras` adds what a real form often holds on top: an empty required text
 * field `zorunlu`, a push button `dugme` and a signature field `imza`.
 */
async function formFixture(pages = 1, extras = false): Promise<Uint8Array> {
  const mupdf = await mupdfForTests();
  const doc = new mupdf.PDFDocument();
  for (let index = 0; index < pages; index += 1) doc.insertPage(-1, doc.addPage([0, 0, 400, 600], 0, {}, ''));
  const page = doc.findPage(0);
  const helv = doc.addObject({
    Type: 'Font',
    Subtype: 'Type1',
    BaseFont: 'Helvetica',
    Encoding: 'WinAnsiEncoding',
  });
  const da = doc.newString('/Helv 12 Tf 0 g');
  const box = (width: number, height: number) =>
    doc.addStream('', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, width, height] });
  const widget = (extra: Record<string, unknown>, rect: number[]) =>
    doc.addObject({ Type: 'Annot', Subtype: 'Widget', Rect: rect, P: page, F: 4, ...extra });
  const text = (name: string, rect: number[], more: Record<string, unknown> = {}) =>
    widget({ FT: 'Tx', T: doc.newString(name), DA: da, AP: { N: box(80, 20) }, ...more }, rect);
  const ad = text('ad', [20, 540, 100, 560], { MaxLen: 5 });
  const a = text('a', [20, 500, 100, 520], { V: doc.newString('2,5') });
  const b = text('b', [120, 500, 200, 520], { V: doc.newString('4') });
  const toplam = text('toplam', [220, 500, 300, 520]);
  const onay = widget(
    {
      FT: 'Btn',
      T: doc.newString('onay'),
      V: 'Off',
      AS: 'Off',
      AP: { N: { Yes: box(20, 20), Off: box(20, 20) } },
    },
    [20, 460, 40, 480],
  );
  const liste = widget(
    {
      FT: 'Ch',
      Ff: 2097152,
      T: doc.newString('liste'),
      DA: da,
      Opt: [doc.newString('Bir'), doc.newString('Iki'), doc.newString('Uc')],
      AP: { N: box(80, 40) },
    },
    [20, 400, 100, 440],
  );
  const all = [ad, a, b, toplam, onay, liste];
  if (extras) {
    all.push(
      text('zorunlu', [120, 540, 200, 560], { Ff: 2 }),
      widget(
        { FT: 'Btn', Ff: 65536, T: doc.newString('dugme'), AP: { N: box(60, 20) } },
        [220, 540, 280, 560],
      ),
      widget({ FT: 'Sig', T: doc.newString('imza'), AP: { N: box(80, 30) } }, [20, 340, 100, 370]),
    );
  }
  page.put('Annots', all);
  doc
    .getTrailer()
    .get('Root')
    .put('AcroForm', { Fields: all, DR: { Font: { Helv: helv } }, DA: da });
  const bytes = new Uint8Array(doc.saveToBuffer('').asUint8Array());
  doc.destroy();
  return bytes;
}

/** A form whose only field is a push button: nothing in it can be flattened. */
async function buttonOnlyFixture(): Promise<Uint8Array> {
  const mupdf = await mupdfForTests();
  const doc = mupdf.PDFDocument.openDocument(
    await textPdf([['page text']], [400, 600]),
    'application/pdf',
  ) as InstanceType<typeof mupdf.PDFDocument>;
  const page = doc.findPage(0);
  const button = doc.addObject({
    Type: 'Annot',
    Subtype: 'Widget',
    Rect: [20, 540, 80, 560],
    P: page,
    F: 4,
    FT: 'Btn',
    Ff: 65536,
    T: doc.newString('dugme'),
    AP: { N: doc.addStream('', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 60, 20] }) },
  });
  page.put('Annots', [button]);
  doc
    .getTrailer()
    .get('Root')
    .put('AcroForm', { Fields: [button] });
  const bytes = new Uint8Array(doc.saveToBuffer('').asUint8Array());
  doc.destroy();
  return bytes;
}

interface WidgetState {
  readonly value: string;
  readonly readOnly: boolean;
  readonly page: number;
}

/** Every widget of the file by name, as MuPDF reads it. */
async function widgetsOf(bytes: Uint8Array): Promise<Record<string, WidgetState>> {
  const mupdf = await mupdfForTests();
  const doc = mupdf.PDFDocument.openDocument(bytes.slice(), 'application/pdf');
  try {
    const states: Record<string, WidgetState> = {};
    for (let index = 0; index < doc.countPages(); index += 1) {
      const page = doc.loadPage(index) as InstanceType<Awaited<ReturnType<typeof mupdfForTests>>['PDFPage']>;
      for (const widget of page.getWidgets()) {
        states[widget.getName()] = {
          value: widget.getValue(),
          readOnly: widget.isReadOnly(),
          page: index,
        };
      }
    }
    return states;
  } finally {
    doc.destroy();
  }
}

/** A blank page of 600 x 800 user units, prepared by `prepare`. */
async function blankPage(prepare: (page: PdfObject) => void): Promise<Uint8Array> {
  const mupdf = await mupdfForTests();
  const doc = new mupdf.PDFDocument();
  doc.insertPage(-1, doc.addPage([0, 0, 600, 800], 0, {}, ''));
  prepare(doc.findPage(0));
  const bytes = new Uint8Array(doc.saveToBuffer('').asUint8Array());
  doc.destroy();
  return bytes;
}

/**
 * The fields page 1 shows, in points from its upper left corner, with the page's own size and the
 * direction of the text drawn in them (`[1, 0]` reads from left to right).
 */
async function shownFields(bytes: Uint8Array) {
  const mupdf = await mupdfForTests();
  const doc = mupdf.PDFDocument.openDocument(bytes.slice(), 'application/pdf');
  try {
    const page = doc.loadPage(0) as InstanceType<Awaited<ReturnType<typeof mupdfForTests>>['PDFPage']>;
    const [left, top, right, bottom] = page.getBounds();
    const directions: number[][] = [];
    page
      .toDisplayList(true)
      .toStructuredText('')
      .walk({ beginLine: (_bbox, _wmode, direction) => void directions.push(direction.map(Math.round)) });
    return {
      width: right - left,
      height: bottom - top,
      boxes: page.getWidgets().map((widget) => widget.getBounds().map(Math.round)),
      directions,
    };
  } finally {
    doc.destroy();
  }
}

/** The text a reader draws on page 1, widgets included. */
async function pageTextOf(bytes: Uint8Array): Promise<string> {
  const mupdf = await mupdfForTests();
  const doc = mupdf.PDFDocument.openDocument(bytes.slice(), 'application/pdf');
  try {
    const page = doc.loadPage(0) as InstanceType<Awaited<ReturnType<typeof mupdfForTests>>['PDFPage']>;
    return page.toDisplayList(true).toStructuredText('preserve-whitespace').asText();
  } finally {
    doc.destroy();
  }
}

function contextFor(bytes: Uint8Array, overrides: Partial<OpRunContext> = {}): OpRunContext {
  return {
    signal: new AbortController().signal,
    onProgress: () => undefined,
    bytes,
    pageCount: 1,
    name: 'form.pdf',
    currentPage: 0,
    selectedPages: [],
    t: createTranslator('en'),
    ...overrides,
  };
}

async function failureOf(run: Promise<OpRunResult>): Promise<ToolError> {
  try {
    await run;
  } catch (error) {
    if (error instanceof ToolError) return error;
    throw error;
  }
  throw new Error('expected the run to fail');
}

const fixedFile = (name: string, bytes: Uint8Array): File => new File([new Uint8Array(bytes)], name);

function notoRegular(): Uint8Array<ArrayBuffer> {
  const require = createRequire(import.meta.url);
  const file = require.resolve('@expo-google-fonts/noto-sans/400Regular/NotoSans_400Regular.ttf', {
    paths: [process.cwd()],
  });
  return new Uint8Array(readFileSync(file));
}

// The appearance font is fetched from the app's own origin; the file is the same one.
beforeEach(() => {
  const font = notoRegular();
  vi.stubGlobal('fetch', async () => new Response(font));
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('formFieldsDialog', () => {
  it('with nothing to fill, reports the inventory and changes nothing', async () => {
    const bytes = await formFixture();
    const result = await formFieldsDialog.run(
      { fills: '', calculations: '', lock: false, validateOnly: true },
      contextFor(bytes),
    );
    expect(result.files).toEqual([]);
    expect(result.noticeKey).toBe('form.note.inventory');
    expect(result.noticeParams).toEqual({ count: 6 });
    expect(result.report.notes.map((entry) => entry.key)).toEqual(['form.note.inventory', 'form.note.valid']);
    expect(result.report.incremental).toBe(true);
    expect(result.report.outputBytes).toBe(bytes.length);
  });

  it('opens ready to write: the check-only box is unticked', () => {
    expect(formFieldsDialog.fields.find((field) => field.id === 'validateOnly')).toMatchObject({
      defaultValue: false,
    });
  });

  it('produces no file when there is nothing to write', async () => {
    const result = await formFieldsDialog.run(
      { fills: ' \n', calculations: '', lock: false, validateOnly: false },
      contextFor(await formFixture()),
    );
    expect(result.files).toEqual([]);
    expect(result.noticeKey).toBe('form.note.inventory');
  });

  it('names the characters of a value that the face cannot draw, keeping the value', async () => {
    const result = await formFieldsDialog.run(
      { fills: 'a=مرحبا\nb=Şule', calculations: '', lock: false, validateOnly: false },
      contextFor(await formFixture()),
    );
    expect(result.report.notes).toContainEqual({
      kind: 'warning',
      key: 'form.note.glyphsMissing',
      params: { chars: 'م ر ح ب ا' },
    });
    expect((await widgetsOf(result.files[0]?.bytes ?? new Uint8Array())).a?.value).toBe('مرحبا');
  });

  it('refuses a calculation with a name the form does not have, naming it', async () => {
    const error = await failureOf(
      formFieldsDialog.run(
        { fills: '', calculations: 'toplam = prize * a + min(b, 1)', lock: false, validateOnly: false },
        contextFor(await formFixture()),
      ),
    );
    expect(error).toMatchObject({ code: 'field-unknown', details: { params: { names: 'prize' } } });
  });

  it('says how many calculations ran when nothing was filled in', async () => {
    const result = await formFieldsDialog.run(
      { fills: '', calculations: 'toplam = a + b', lock: false, validateOnly: false },
      contextFor(await formFixture()),
    );
    expect(result.noticeKey).toBe('form.note.calculated');
    expect(result.noticeParams).toEqual({ count: 1 });
  });

  it('treats missing fill and calculation texts as empty', async () => {
    const result = await formFieldsDialog.run({ validateOnly: true }, contextFor(await formFixture()));
    expect(result.files).toEqual([]);
    expect(result.noticeParams).toEqual({ count: 6 });
  });

  it('refuses a fill line that has no assignment, naming the line', async () => {
    const error = await failureOf(
      formFieldsDialog.run(
        { fills: 'ad=Ada\nno assignment here', calculations: '', lock: false, validateOnly: false },
        contextFor(await formFixture()),
      ),
    );
    expect(error).toMatchObject({ code: 'line-invalid', details: { params: { line: 2 } } });
    expect(error.details.engineMessage).toBe('form fill line 2 has no "name=value" assignment');
  });

  it('refuses a fill line that starts with the equals sign', async () => {
    const error = await failureOf(
      formFieldsDialog.run(
        { fills: '=value', calculations: '', lock: false, validateOnly: false },
        contextFor(await formFixture()),
      ),
    );
    expect(error.details.engineMessage).toBe('form fill line 1 has no "name=value" assignment');
  });

  it('refuses a calculation line without a target', async () => {
    const error = await failureOf(
      formFieldsDialog.run(
        { fills: '', calculations: 'toplam = a + b\njust text', lock: false, validateOnly: false },
        contextFor(await formFixture()),
      ),
    );
    expect(error).toMatchObject({ code: 'line-invalid', details: { params: { line: 2 } } });
    expect(error.details.engineMessage).toBe('calculation line 2 has no "target = expression" form');
  });

  it('validate only reports the rule violations of the fills and writes nothing', async () => {
    const bytes = await formFixture();
    const result = await formFieldsDialog.run(
      {
        fills: 'ad=far too long\nmissing=1\na=3',
        calculations: 'toplam = a + b',
        lock: true,
        validateOnly: true,
      },
      contextFor(bytes),
    );
    expect(result.files).toEqual([]);
    expect(result.report.outputBytes).toBe(bytes.length);
    expect(result.report.incremental).toBe(true);
    expect(result.noticeKey).toBe('form.note.invalid');
    expect(result.noticeParams).toEqual({ count: 2 });
    expect(result.report.notes).toEqual([
      { kind: 'preserved', key: 'form.note.inventory', params: { count: 6 } },
      {
        kind: 'warning',
        key: 'form.note.violation',
        params: { name: 'ad', reason: 'Entered text exceeds field maximum length.' },
      },
      {
        kind: 'warning',
        key: 'form.note.violation',
        params: { name: 'missing', reason: 'The document has no field with this name.' },
      },
    ]);
  });

  it('validate only accepts fills that comply, still writing nothing', async () => {
    const bytes = await formFixture();
    const result = await formFieldsDialog.run(
      {
        fills: 'ad=Ada\nonay=true\nliste=Bir',
        calculations: 'toplam = a * b',
        lock: true,
        validateOnly: true,
      },
      contextFor(bytes),
    );
    expect(result.files).toEqual([]);
    expect(result.report.outputBytes).toBe(bytes.length);
    expect(result.noticeKey).toBe('form.note.inventory');
    expect(result.report.notes.map((entry) => entry.key)).toEqual(['form.note.inventory', 'form.note.valid']);
  });

  it('validate only reports an empty required field and a calculation target that is missing', async () => {
    const bytes = await formFixture(1, true);
    const empty = await formFieldsDialog.run(
      {
        fills: 'ad=Ada',
        calculations: 'nowhere = a + prize\ntoplam = prize + 1',
        lock: false,
        validateOnly: true,
      },
      contextFor(bytes),
    );
    expect(empty.files).toEqual([]);
    expect(empty.report.notes.slice(1)).toEqual([
      {
        kind: 'warning',
        key: 'form.note.violation',
        params: { name: 'nowhere', reason: 'The document has no field with this name.' },
      },
      {
        kind: 'warning',
        key: 'form.note.violation',
        params: { name: 'prize', reason: 'The document has no field with this name.' },
      },
      {
        kind: 'warning',
        key: 'form.note.violation',
        params: { name: 'zorunlu', reason: 'This field is required.' },
      },
    ]);
    const supplied = await formFieldsDialog.run(
      { fills: 'zorunlu=dolu', calculations: '', lock: false, validateOnly: true },
      contextFor(bytes),
    );
    expect(supplied.report.notes.map((entry) => entry.key)).toEqual([
      'form.note.inventory',
      'form.note.valid',
    ]);
  });

  it('writes fills (text, checkbox), then calculations over them, then locks the filled fields', async () => {
    const bytes = await formFixture();
    const result = await formFieldsDialog.run(
      {
        fills: 'ad=Ada\nonay=true\na=10,5\nb=4',
        calculations: 'toplam = a * b',
        lock: true,
        validateOnly: false,
      },
      contextFor(bytes),
    );
    expect(result.noticeKey).toBe('form.note.filled');
    expect(result.noticeParams).toEqual({ count: 4 });
    expect(result.report.incremental).toBe(false);
    const file = result.files[0];
    expect(file?.name).toBe('form.pdf');
    expect(file?.mime).toBe('application/pdf');
    const states = await widgetsOf(file?.bytes ?? new Uint8Array());
    expect(states.ad).toMatchObject({ value: 'Ada', readOnly: true });
    expect(states.onay).toMatchObject({ value: 'Yes', readOnly: true });
    expect(states.a).toMatchObject({ value: '10,5', readOnly: true });
    expect(states.b).toMatchObject({ value: '4', readOnly: true });
    // 10.5 × 4: the calculation read the values the same run had just written.
    expect(states.toplam).toMatchObject({ value: '42', readOnly: false });
  });

  it('runs a calculation alone and leaves the fields unlocked', async () => {
    const result = await formFieldsDialog.run(
      { fills: '', calculations: 'toplam = a + b', lock: true, validateOnly: false },
      contextFor(await formFixture()),
    );
    const states = await widgetsOf(result.files[0]?.bytes ?? new Uint8Array());
    expect(states.toplam?.value).toBe('6.5');
    expect(states.a?.readOnly).toBe(false);
  });

  it('writes a comma-separated value to a text field as one string', async () => {
    const result = await formFieldsDialog.run(
      { fills: 'a=1, 2', calculations: '', lock: false, validateOnly: false },
      contextFor(await formFixture()),
    );
    expect((await widgetsOf(result.files[0]?.bytes ?? new Uint8Array())).a?.value).toBe('1, 2');
  });

  it('writes a comma-separated value to a list box as a multiple selection', async () => {
    const result = await formFieldsDialog.run(
      { fills: 'liste=Bir, Uc', calculations: '', lock: false, validateOnly: false },
      contextFor(await formFixture()),
    );
    const fields = await readFormFields(result.files[0]?.bytes ?? new Uint8Array());
    expect(fields.find((field) => field.name === 'liste')?.value).toEqual(['Bir', 'Uc']);
  });

  it('writes false to a checkbox', async () => {
    const checked = await formFieldsDialog.run(
      { fills: 'onay=true', calculations: '', lock: false, validateOnly: false },
      contextFor(await formFixture()),
    );
    const cleared = await formFieldsDialog.run(
      { fills: 'onay=false', calculations: '', lock: false, validateOnly: false },
      contextFor(checked.files[0]?.bytes ?? new Uint8Array()),
    );
    expect((await widgetsOf(cleared.files[0]?.bytes ?? new Uint8Array())).onay?.value).toBe('Off');
  });
});

describe('createFieldDialog', () => {
  it('creates one field on the chosen page at the typed rectangle', async () => {
    const result = await createFieldDialog.run(
      {
        kind: 'text',
        name: 'email',
        scope: 'current',
        x: 50,
        y: 300,
        width: 120,
        height: 20,
        defaultValue: 'a@b.c',
        options: '',
        fontSize: 10,
        required: true,
      },
      contextFor(await formFixture(2), { pageCount: 2, currentPage: 1 }),
    );
    expect(result.noticeKey).toBe('form.note.created');
    expect(result.noticeParams).toEqual({ count: 1 });
    const states = await widgetsOf(result.files[0]?.bytes ?? new Uint8Array());
    expect(states.email).toMatchObject({ value: 'a@b.c', page: 1 });
  });

  it('creates one numbered field per page of the scope', async () => {
    const result = await createFieldDialog.run(
      {
        kind: 'dropdown',
        name: 'city',
        scope: 'all',
        x: 50,
        y: 300,
        width: 120,
        height: 20,
        options: 'Bir, İki ,,Üç',
        fontSize: 12,
        required: false,
      },
      contextFor(await formFixture(2), { pageCount: 2 }),
    );
    expect(result.noticeParams).toEqual({ count: 2 });
    const states = await widgetsOf(result.files[0]?.bytes ?? new Uint8Array());
    expect(states.city1?.page).toBe(0);
    expect(states.city2?.page).toBe(1);
  });

  const place = { name: 'yer', scope: 'current', x: 30, y: 40, width: 100, height: 20, fontSize: 12 };

  it.each([0, 90, 180, 270])(
    'puts the field where the numbers point on the shown page, cropped and turned by %i, and upright',
    async (rotation) => {
      const input = await blankPage((page) => {
        page.put('CropBox', [60, 80, 360, 480]);
        page.put('Rotate', rotation);
      });
      const result = await createFieldDialog.run(
        { ...place, kind: 'text', defaultValue: 'Ada' },
        contextFor(input),
      );
      const shown = await shownFields(result.files[0]?.bytes ?? new Uint8Array());
      expect([shown.width, shown.height]).toEqual(rotation % 180 === 0 ? [300, 400] : [400, 300]);
      expect(shown.boxes).toEqual([[30, shown.height - 60, 130, shown.height - 40]]);
      expect(shown.directions).toEqual([[1, 0]]);
      expect(result.report.notes.map((entry) => entry.key)).not.toContain('form.note.outsidePage');
    },
  );

  it('stacks the buttons of a group from top to bottom of a turned page', async () => {
    const result = await createFieldDialog.run(
      { ...place, kind: 'radio', height: 60, options: 'Bir, Iki' },
      contextFor(await blankPage((page) => page.put('Rotate', 90))),
    );
    const { height, boxes } = await shownFields(result.files[0]?.bytes ?? new Uint8Array());
    expect(boxes).toEqual([
      [30, height - 100, 60, height - 70],
      [30, height - 70, 60, height - 40],
    ]);
  });

  it('counts real points on a page with a user unit', async () => {
    const result = await createFieldDialog.run(
      { ...place, kind: 'text' },
      contextFor(await blankPage((page) => page.put('UserUnit', 2))),
    );
    const { height, boxes } = await shownFields(result.files[0]?.bytes ?? new Uint8Array());
    expect(boxes).toEqual([[30, height - 60, 130, height - 40]]);
  });

  it.each([
    { x: 250, y: 40 },
    { x: 30, y: 390 },
    { x: 900, y: 40 },
  ])('warns when the field at $x, $y does not fit on the shown page', async ({ x, y }) => {
    const result = await createFieldDialog.run(
      { ...place, kind: 'text', x, y },
      contextFor(await blankPage((page) => page.put('CropBox', [60, 80, 360, 480]))),
    );
    expect(result.report.notes).toContainEqual({
      kind: 'warning',
      key: 'form.note.outsidePage',
      params: { names: 'yer' },
    });
  });

  it.each(['dropdown', 'optionlist', 'radio'])('refuses a %s without options', async (kind) => {
    const error = await failureOf(
      createFieldDialog.run({ ...place, kind, options: ' , ' }, contextFor(await formFixture())),
    );
    expect(error.code).toBe('options-missing');
  });

  it('names the field when the name is taken already', async () => {
    const error = await failureOf(
      createFieldDialog.run({ ...place, kind: 'text', name: 'toplam' }, contextFor(await formFixture())),
    );
    expect(error).toMatchObject({ code: 'field-name-taken', details: { params: { name: 'toplam' } } });
  });

  it('refuses a selection scope with no page selected', async () => {
    const error = await failureOf(
      createFieldDialog.run(
        { kind: 'text', name: 'x', scope: 'selection', x: 0, y: 0, width: 20, height: 20, fontSize: 12 },
        contextFor(await formFixture()),
      ),
    );
    expect(error.code).toBe('selection-empty');
  });

  it('refuses more pages than the field ceiling', async () => {
    const error = await failureOf(
      createFieldDialog.run(
        { kind: 'text', name: 'x', scope: 'all', x: 0, y: 0, width: 20, height: 20, fontSize: 12 },
        contextFor(new Uint8Array(), { pageCount: 201 }),
      ),
    );
    expect(error.code).toBe('range-invalid');
    expect(error.details.engineMessage).toBe('201 pages selected, over the 200 field ceiling');
  });

  it('refuses a field kind the engine does not know', async () => {
    const error = await failureOf(
      createFieldDialog.run(
        { kind: 'signature', name: 'x', scope: 'current', x: 0, y: 0, width: 20, height: 20, fontSize: 12 },
        contextFor(await formFixture()),
      ),
    );
    expect(error.code).toBe('value-out-of-range');
    expect(error.details.engineMessage).toBe('unknown field kind: signature');
  });

  it('defaults to a text field when the kind is missing', async () => {
    const result = await createFieldDialog.run(
      { name: 'plain', scope: 'current', x: 50, y: 300, width: 120, height: 20, fontSize: 12 },
      contextFor(await formFixture()),
    );
    expect((await widgetsOf(result.files[0]?.bytes ?? new Uint8Array())).plain?.value).toBe('');
  });
});

describe('formDataDialog', () => {
  it('exports the values as a JSON file the host downloads without touching the document', async () => {
    const bytes = await formFixture();
    const result = await formDataDialog.run({ mode: 'export', format: 'json' }, contextFor(bytes));
    expect(result.deliver).toBe('download');
    expect(result.noticeKey).toBe('form.note.exported');
    expect(result.noticeParams).toEqual({ count: 4 });
    const file = result.files[0];
    expect(file?.mime).toBe('application/json');
    expect(file?.name.endsWith('.json')).toBe(true);
    const data = JSON.parse(new TextDecoder().decode(file?.bytes));
    expect(data).toEqual({
      fields: [
        { name: 'a', value: '2,5' },
        { name: 'b', value: '4' },
        { name: 'onay', value: false },
        { name: 'liste', value: [] },
      ],
    });
    expect(result.report.notes.map((entry) => entry.key)).toEqual([
      'form.note.exported',
      'form.note.exportIsData',
    ]);
  });

  it('exports FDF when asked', async () => {
    const result = await formDataDialog.run(
      { mode: 'export', format: 'fdf' },
      contextFor(await formFixture()),
    );
    expect(result.files[0]?.name.endsWith('.fdf')).toBe(true);
    expect(new TextDecoder().decode(result.files[0]?.bytes).startsWith('%FDF')).toBe(true);
  });

  it('refuses an import without a chosen file', async () => {
    const error = await failureOf(
      formDataDialog.run({ mode: 'import', format: 'json' }, contextFor(await formFixture())),
    );
    expect(error.code).toBe('input-missing');
    expect(error.details.engineMessage).toBe('no form-data file chosen');
  });

  it('imports values from an exported JSON file and reports the fields the file did not know', async () => {
    const bytes = await formFixture();
    const exported = await formDataDialog.run({ mode: 'export', format: 'json' }, contextFor(bytes));
    const data = JSON.parse(new TextDecoder().decode(exported.files[0]?.bytes)) as {
      fields: { name: string; value: unknown }[];
    };
    data.fields[0] = { name: 'a', value: '7,5' };
    data.fields.push({ name: 'ghost', value: 'x' });
    const withUnknown = JSON.stringify(data);
    const result = await formDataDialog.run(
      {
        mode: 'import',
        format: 'json',
        file: [fixedFile('data.json', new TextEncoder().encode(withUnknown))],
      },
      contextFor(bytes),
    );
    expect(result.noticeKey).toBe('form.note.imported');
    expect((await widgetsOf(result.files[0]?.bytes ?? new Uint8Array())).a?.value).toBe('7,5');
    expect(result.report.notes.some((entry) => entry.key === 'form.note.missing')).toBe(true);
    expect(result.noticeParams).toEqual({ count: 4 });
  });

  it('tells an FDF file from a JSON file by its content, whatever format was last exported', async () => {
    const bytes = await formFixture();
    for (const written of ['fdf', 'json']) {
      const exported = await formDataDialog.run({ mode: 'export', format: written }, contextFor(bytes));
      const data = fixedFile('veri', exported.files[0]?.bytes ?? new Uint8Array());
      for (const format of ['fdf', 'json']) {
        const result = await formDataDialog.run({ mode: 'import', format, file: [data] }, contextFor(bytes));
        expect(result.noticeKey).toBe('form.note.imported');
        expect((await widgetsOf(result.files[0]?.bytes ?? new Uint8Array())).a?.value).toBe('2,5');
      }
    }
  });

  it('says that a damaged data file could not be read', async () => {
    const data = fixedFile('data.fdf', new TextEncoder().encode('%FDF-1.2\ntrailer'));
    const error = await failureOf(
      formDataDialog.run({ mode: 'import', format: 'fdf', file: [data] }, contextFor(await formFixture())),
    );
    expect(error.code).toBe('data-file-invalid');
  });

  it('flattens the form after an import when asked: the widgets become page content', async () => {
    const bytes = await formFixture();
    const exported = await formDataDialog.run({ mode: 'export', format: 'json' }, contextFor(bytes));
    const result = await formDataDialog.run(
      {
        mode: 'import',
        format: 'json',
        flatten: true,
        file: [fixedFile('data.json', exported.files[0]?.bytes ?? new Uint8Array())],
      },
      contextFor(bytes),
    );
    expect(Object.keys(await widgetsOf(result.files[0]?.bytes ?? new Uint8Array()))).toEqual([]);
    expect(result.report.steps.length).toBeGreaterThan(1);
  });

  it('after an import, flattens what it can and keeps the push button and signature field', async () => {
    const bytes = await formFixture(1, true);
    const exported = await formDataDialog.run({ mode: 'export', format: 'json' }, contextFor(bytes));
    const data = JSON.parse(new TextDecoder().decode(exported.files[0]?.bytes)) as {
      fields: { name: string; value: unknown }[];
    };
    data.fields = data.fields.filter((entry) => entry.name !== 'ad');
    data.fields.push({ name: 'ad', value: 'Ada' });
    const result = await formDataDialog.run(
      {
        mode: 'import',
        format: 'json',
        flatten: true,
        file: [fixedFile('data.json', new TextEncoder().encode(JSON.stringify(data)))],
      },
      contextFor(bytes),
    );
    const out = result.files[0]?.bytes ?? new Uint8Array();
    expect(Object.keys(await widgetsOf(out)).sort()).toEqual(['dugme', 'imza']);
    expect(await pageTextOf(out)).toContain('Ada');
    expect(result.noticeKey).toBe('form.note.imported');
    expect(result.report.notes).toContainEqual({
      kind: 'warning',
      key: 'form.note.flattenSkipped',
      params: { count: 2, names: 'dugme, imza' },
    });
    expect(result.report.notes.some((entry) => entry.key === 'form.note.flattened')).toBe(true);
  });

  it('keeps a form with nothing flattenable as it is and says which fields stayed', async () => {
    const bytes = await buttonOnlyFixture();
    // A file with no value at all is refused on import (`input-missing`); one value for a field the
    // form does not have still reaches the flatten step, which is what these cases are about.
    const data = new TextEncoder().encode(JSON.stringify({ fields: [{ name: 'ghost', value: 'x' }] }));
    const result = await formDataDialog.run(
      { mode: 'import', format: 'json', flatten: true, file: [fixedFile('data.json', data)] },
      contextFor(bytes),
    );
    expect(Object.keys(await widgetsOf(result.files[0]?.bytes ?? new Uint8Array()))).toEqual(['dugme']);
    expect(result.report.notes).toContainEqual({
      kind: 'warning',
      key: 'form.note.flattenSkipped',
      params: { count: 1, names: 'dugme' },
    });
    expect(result.report.notes.some((entry) => entry.key === 'form.note.flattened')).toBe(false);
  });

  it('still refuses to flatten a document that has no form fields', async () => {
    // A file with no value at all is refused on import (`input-missing`); one value for a field the
    // form does not have still reaches the flatten step, which is what these cases are about.
    const data = new TextEncoder().encode(JSON.stringify({ fields: [{ name: 'ghost', value: 'x' }] }));
    const error = await failureOf(
      formDataDialog.run(
        { mode: 'import', format: 'json', flatten: true, file: [fixedFile('data.json', data)] },
        contextFor(await textPdf([['page text']], [400, 600])),
      ),
    );
    expect(error.code).toBe('selection-empty');
  });
});
