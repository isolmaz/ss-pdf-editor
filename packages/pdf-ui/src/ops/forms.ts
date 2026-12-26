/**
 * Form dialogs.
 *
 * Three capabilities, three dialogs, one shape — the dialog contract: a spec plus
 * a `run` that receives frozen bytes and returns produced files with a report.
 *
 * The framework has no dynamic field list (`dialogs/types.ts` is a static
 * `FieldSpec[]`, and the host seeds it from the declared defaults), so a dialog
 * cannot render one row per form field the way the panel does. The honest
 * consequence is stated in each `introKey`: the inventory is **read from the
 * document and reported**, and the dialog takes the edits as text. A dialog that
 * pretended to show fields it cannot show would be worse than one that says where
 * they are.
 */

import {
  applyCalculations,
  calculationNames,
  createFormFields,
  exportFormData,
  type FormCalculation,
  type FormFieldInfo,
  type FormFill,
  fillFormFields,
  flattenForm,
  importFormData,
  note,
  readFormFields,
  setFieldFlags,
  validateField,
} from 'pdf-core';
import type { MessageKey } from 'pdf-shared';
import { ToolError } from 'pdf-shared';
import type { OperationDialogSpec } from '../dialogs/types';
import { resolveScope } from './scope';

/** The field kinds `flattenForm` can paint into the page; a push button or a signature field it refuses. */
const FLATTENABLE_KINDS: readonly FormFieldInfo['kind'][] = [
  'text',
  'checkbox',
  'dropdown',
  'radio',
  'optionlist',
];

/** Cap so one paste cannot ask for a thousand widgets in one run. */
const MAX_CREATED_FIELDS = 200;

/**
 * `ad=Ada Lovelace` lines → fills.
 *
 * One assignment per line; `true`/`false` become a checkbox, a comma-separated
 * value for a dropdown or option list becomes a multi-select, and everything else is
 * text — a comma in a text field's value (`Smith, John`) belongs to the value. A line without `=`
 * is a mistake the user should read about rather than have silently ignored, so it
 * fails before any engine work with the line number in the engine message.
 */
function parseFills(text: string, fields: readonly FormFieldInfo[]): readonly FormFill[] {
  const multiple = new Set(
    fields
      .filter((field) => field.kind === 'dropdown' || field.kind === 'optionlist')
      .map((field) => field.name),
  );
  const fills: FormFill[] = [];
  for (const [index, raw] of text.split('\n').entries()) {
    const line = raw.trim();
    if (line.length === 0) continue;
    const separator = line.indexOf('=');
    if (separator <= 0) {
      throw new ToolError('line-invalid', {
        engine: 'ui',
        path: 'fills',
        engineMessage: `form fill line ${index + 1} has no "name=value" assignment`,
        params: { line: index + 1 },
      });
    }
    // The line is trimmed and `separator > 0`, so the name has at least one character.
    const name = line.slice(0, separator).trim();
    const value = line.slice(separator + 1).trim();
    if (value === 'true') fills.push({ name, value: true });
    else if (value === 'false') fills.push({ name, value: false });
    else if (value.includes(',') && multiple.has(name))
      fills.push({ name, value: value.split(',').map((part) => part.trim()) });
    else fills.push({ name, value });
  }
  return fills;
}

/** `total = a + b * 2` lines → calculations. */
function parseCalculations(text: string): readonly FormCalculation[] {
  const calculations: FormCalculation[] = [];
  for (const [index, raw] of text.split('\n').entries()) {
    const line = raw.trim();
    if (line.length === 0) continue;
    const separator = line.indexOf('=');
    if (separator <= 0) {
      throw new ToolError('line-invalid', {
        engine: 'ui',
        path: 'calculations',
        engineMessage: `calculation line ${index + 1} has no "target = expression" form`,
        params: { line: index + 1 },
      });
    }
    calculations.push({
      target: line.slice(0, separator).trim(),
      expression: line.slice(separator + 1).trim(),
    });
  }
  return calculations;
}

/** One value or field the validate-only run refuses, with the dictionary key that says why. */
interface Violation {
  readonly name: string;
  readonly reasonKey: MessageKey;
}

/**
 * The rule check of the validate-only run: every fill against its field's rules, every
 * name in a calculation against the field list, and every required field that would still be
 * empty once the fills are in (a read-only field the user cannot change is not counted).
 */
function validationViolations(
  fields: readonly FormFieldInfo[],
  fills: readonly FormFill[],
  calculations: readonly FormCalculation[],
): readonly Violation[] {
  const byName = new Map(fields.map((field) => [field.name, field]));
  const violations: Violation[] = [];
  const filled = new Set<string>();
  for (const fill of fills) {
    filled.add(fill.name);
    const field = byName.get(fill.name);
    if (field === undefined) {
      violations.push({ name: fill.name, reasonKey: 'form.reason.unknownField' });
      continue;
    }
    const verdict = validateField(field, fill.value);
    if (!verdict.ok && verdict.reasonKey !== undefined) {
      violations.push({ name: fill.name, reasonKey: verdict.reasonKey });
    }
  }
  const calculated = new Set(calculations.map((calculation) => calculation.target));
  const operands = calculations.flatMap((calculation) => calculationNames(calculation.expression));
  for (const name of new Set([...calculated, ...operands])) {
    if (!byName.has(name)) violations.push({ name, reasonKey: 'form.reason.unknownField' });
  }
  for (const field of fields) {
    if (!field.required || field.readOnly || filled.has(field.name) || calculated.has(field.name)) continue;
    const verdict = validateField(field, field.value ?? '');
    if (!verdict.ok && verdict.reasonKey !== undefined) {
      violations.push({ name: field.name, reasonKey: verdict.reasonKey });
    }
  }
  return violations;
}

/**
 * Form v2 — filling, validation, locking and calculation fields.
 *
 * `run` is a small pipeline rather than one operation, because the four writes
 * share one document load: fills first (the values), then the calculations (which
 * read those values), then the flags (which do not depend on either).
 */
export const formFieldsDialog: OperationDialogSpec = {
  id: 'form-fields',
  titleKey: 'form.dialog.fields.title',
  introKey: 'form.dialog.fields.intro',
  confirmKey: 'op.apply',
  resultKind: 'replace',
  refusalFields: { 'field-unknown': 'calculations' },
  fields: [
    {
      id: 'fills',
      kind: 'multiline',
      labelKey: 'form.dialog.fills',
      hintKey: 'form.dialog.fillsHint',
      defaultValue: '',
      maxLength: 4000,
      tokens: [{ token: '=', labelKey: 'form.dialog.tokenEquals' }],
    },
    {
      id: 'calculations',
      kind: 'multiline',
      labelKey: 'form.dialog.calculations',
      hintKey: 'form.dialog.calculationsHint',
      defaultValue: '',
      maxLength: 2000,
    },
    {
      id: 'lock',
      kind: 'checkbox',
      labelKey: 'form.dialog.lock',
      hintKey: 'form.dialog.lockHint',
      defaultValue: false,
    },
    {
      id: 'validateOnly',
      kind: 'checkbox',
      labelKey: 'form.dialog.validateOnly',
      hintKey: 'form.dialog.validateOnlyHint',
      defaultValue: false,
    },
  ],
  run: async (params, context) => {
    const fields = await readFormFields(context.bytes, context.signal);
    const fills = parseFills(String(params.fills ?? ''), fields);
    const calculations = parseCalculations(String(params.calculations ?? ''));

    // Validate only, or nothing to write: nothing below this block may write. The fills and
    // calculations are checked against the rules the document declares, and the report is the
    // whole result — no output file and no new bytes.
    if (params.validateOnly === true || (fills.length === 0 && calculations.length === 0)) {
      const violations = validationViolations(fields, fills, calculations);
      return {
        files: [],
        report: {
          engine: 'model',
          steps: [],
          notes: [
            note('preserved', 'form.note.inventory', { count: fields.length }),
            ...(violations.length === 0
              ? [note('preserved', 'form.note.valid')]
              : violations.map((violation) =>
                  note('warning', 'form.note.violation', {
                    name: violation.name,
                    reason: context.t(violation.reasonKey),
                  }),
                )),
          ],
          inputBytes: context.bytes.length,
          outputBytes: context.bytes.length,
          pageCount: context.pageCount,
          incremental: true,
        },
        noticeKey: violations.length === 0 ? 'form.note.inventory' : 'form.note.invalid',
        noticeParams: { count: violations.length === 0 ? fields.length : violations.length },
      };
    }

    let bytes = context.bytes;
    let steps: string[] = [];
    const notes = [note('preserved', 'form.note.inventory', { count: fields.length })];

    if (fills.length > 0) {
      const filled = await fillFormFields(bytes, fills, {
        signal: context.signal,
        onProgress: context.onProgress,
      });
      bytes = filled.bytes;
      steps = [...steps, ...filled.report.steps];
      notes.push(...filled.report.notes);
    }
    if (calculations.length > 0) {
      const calculated = await applyCalculations(bytes, calculations, {
        signal: context.signal,
        onProgress: context.onProgress,
      });
      bytes = calculated.bytes;
      steps = [...steps, ...calculated.report.steps];
      notes.push(...calculated.report.notes);
    }
    if (params.lock === true && fills.length > 0) {
      const locked = await setFieldFlags(
        bytes,
        fills.map((fill) => fill.name),
        { readOnly: true },
        { signal: context.signal, onProgress: context.onProgress },
      );
      bytes = locked.bytes;
      steps = [...steps, ...locked.report.steps];
      notes.push(...locked.report.notes);
    }

    return {
      files: [{ name: context.name, bytes, mime: 'application/pdf' }],
      report: {
        engine: 'mupdf',
        steps,
        notes,
        inputBytes: context.bytes.length,
        outputBytes: bytes.length,
        pageCount: context.pageCount,
        incremental: false,
      },
      noticeKey: fills.length > 0 ? 'form.note.filled' : 'form.note.calculated',
      noticeParams: { count: fills.length > 0 ? fills.length : calculations.length },
    };
  },
};

/**
 * Field creation.
 *
 * The rectangle is entered in points rather than dragged on the page: a drag
 * gesture for a widget belongs to a tool layer, and this dialog's job is the
 * creation itself (the field list, the appearance font and the AcroForm entry).
 * The points are those of the page the user sees, cropped and turned as it is shown.
 */
export const createFieldDialog: OperationDialogSpec = {
  id: 'form-create-field',
  titleKey: 'form.dialog.create.title',
  introKey: 'form.dialog.create.intro',
  confirmKey: 'op.apply',
  resultKind: 'replace',
  refusalFields: { 'options-missing': 'options', 'field-name-taken': 'name', 'field-name-invalid': 'name' },
  fields: [
    {
      id: 'kind',
      kind: 'radio',
      labelKey: 'form.dialog.kind',
      defaultValue: 'text',
      columns: 3,
      options: [
        { value: 'text', labelKey: 'form.kind.text' },
        { value: 'checkbox', labelKey: 'form.kind.checkbox' },
        { value: 'dropdown', labelKey: 'form.kind.dropdown' },
        { value: 'radio', labelKey: 'form.kind.radio' },
        { value: 'optionlist', labelKey: 'form.kind.optionlist' },
      ],
    },
    {
      id: 'name',
      kind: 'text',
      labelKey: 'form.dialog.name',
      hintKey: 'form.dialog.nameHint',
      defaultValue: 'field1',
      maxLength: 120,
    },
    { id: 'scope', kind: 'pageScope', labelKey: 'op.scope', default: 'current' },
    {
      id: 'x',
      kind: 'number',
      labelKey: 'form.dialog.x',
      defaultValue: 72,
      min: 0,
      max: 2000,
      step: 1,
      unitKey: 'unit.pt',
    },
    {
      id: 'y',
      kind: 'number',
      labelKey: 'form.dialog.y',
      defaultValue: 700,
      min: 0,
      max: 2000,
      step: 1,
      unitKey: 'unit.pt',
    },
    {
      id: 'width',
      kind: 'number',
      labelKey: 'form.dialog.width',
      defaultValue: 200,
      min: 8,
      max: 2000,
      step: 1,
      unitKey: 'unit.pt',
    },
    {
      id: 'height',
      kind: 'number',
      labelKey: 'form.dialog.height',
      defaultValue: 24,
      min: 8,
      max: 2000,
      step: 1,
      unitKey: 'unit.pt',
    },
    {
      id: 'defaultValue',
      advanced: true,
      kind: 'text',
      labelKey: 'form.dialog.defaultValue',
      defaultValue: '',
      maxLength: 300,
    },
    {
      id: 'options',
      kind: 'text',
      labelKey: 'form.dialog.options',
      hintKey: 'form.dialog.optionsHint',
      defaultValue: '',
      maxLength: 500,
      visibleWhen: { field: 'kind', equals: ['dropdown', 'radio', 'optionlist'] },
    },
    {
      id: 'fontSize',
      advanced: true,
      kind: 'number',
      labelKey: 'form.dialog.fontSize',
      defaultValue: 12,
      min: 4,
      max: 72,
      step: 1,
    },
    { id: 'required', kind: 'checkbox', labelKey: 'form.field.required', defaultValue: false },
  ],
  run: async (params, context) => {
    const pages = resolveScope(params.scope, context);
    if (pages.length > MAX_CREATED_FIELDS) {
      throw new ToolError('range-invalid', {
        engine: 'ui',
        engineMessage: `${pages.length} pages selected, over the ${MAX_CREATED_FIELDS} field ceiling`,
      });
    }
    const options = String(params.options ?? '')
      .split(',')
      .map((option) => option.trim())
      .filter((option) => option.length > 0);
    const kind = String(params.kind ?? 'text');
    const kindAllowed =
      kind === 'text' ||
      kind === 'checkbox' ||
      kind === 'dropdown' ||
      kind === 'radio' ||
      kind === 'optionlist';
    if (!kindAllowed) {
      throw new ToolError('value-out-of-range', {
        engine: 'ui',
        engineMessage: `unknown field kind: ${kind}`,
      });
    }

    const outcome = await createFormFields(
      context.bytes,
      pages.map((page) => ({
        kind: kind as 'text' | 'checkbox' | 'dropdown' | 'radio' | 'optionlist',
        name: pages.length === 1 ? String(params.name) : `${String(params.name)}${page + 1}`,
        pageIndex: page,
        rect: [Number(params.x), Number(params.y), Number(params.width), Number(params.height)],
        displayed: true,
        defaultValue: String(params.defaultValue ?? ''),
        ...(options.length === 0 ? {} : { options }),
        fontSize: Number(params.fontSize),
        required: params.required === true,
      })),
      { signal: context.signal, onProgress: context.onProgress },
    );

    return {
      files: [{ name: context.name, bytes: outcome.bytes, mime: 'application/pdf' }],
      report: outcome.report,
      noticeKey: 'form.note.created',
      noticeParams: { count: pages.length },
    };
  },
};

/**
 * Form data interchange, and the contract's one awkward fit.
 *
 * `resultKind: 'download'` writes files and touches nothing; `'replace'` applies
 * the result to the document. An **import** is a state change and an **export** is
 * a file, so no single `resultKind` covers both. The dialog declares `'replace'`
 * and the export run overrules it for its own result with `deliver: 'download'`:
 * the host then downloads the data file by name and leaves the document alone.
 */
export const formDataDialog: OperationDialogSpec = {
  id: 'form-data',
  titleKey: 'form.dialog.data.title',
  introKey: 'form.dialog.data.intro',
  confirmKey: 'op.apply',
  resultKind: 'replace',
  refusalFields: { 'input-missing': 'file', 'data-file-invalid': 'file' },
  fields: [
    {
      id: 'mode',
      kind: 'radio',
      labelKey: 'form.dialog.mode',
      defaultValue: 'export',
      options: [
        { value: 'export', labelKey: 'form.dialog.mode.export' },
        { value: 'import', labelKey: 'form.dialog.mode.import' },
      ],
    },
    {
      id: 'format',
      kind: 'radio',
      labelKey: 'form.dialog.format',
      defaultValue: 'json',
      options: [
        { value: 'json', labelKey: 'form.dialog.format.json' },
        { value: 'fdf', labelKey: 'form.dialog.format.fdf' },
      ],
      // A file to import says itself which of the two it is.
      visibleWhen: { field: 'mode', equals: ['export'] },
    },
    {
      id: 'flatten',
      kind: 'checkbox',
      labelKey: 'form.dialog.flatten',
      hintKey: 'form.dialog.flattenHint',
      defaultValue: false,
      visibleWhen: { field: 'mode', equals: ['import'] },
    },
    {
      id: 'file',
      kind: 'files',
      labelKey: 'form.dialog.file',
      hintKey: 'form.dialog.fileHint',
      accept: '.fdf,.json,application/json,application/vnd.fdf',
      multiple: false,
      visibleWhen: { field: 'mode', equals: ['import'] },
    },
  ],
  run: async (params, context) => {
    if (params.mode === 'export') {
      const format = params.format === 'fdf' ? 'fdf' : 'json';
      const exported = await exportFormData(context.bytes, format, context.signal);
      return {
        files: [{ name: exported.name, bytes: exported.bytes, mime: exported.mime }],
        report: {
          engine: 'model',
          steps: ['form.export'],
          notes: [
            note('preserved', 'form.note.exported', { count: exported.fields }),
            note('warning', 'form.note.exportIsData'),
          ],
          inputBytes: context.bytes.length,
          outputBytes: exported.bytes.length,
          pageCount: context.pageCount,
          incremental: true,
        },
        noticeKey: 'form.note.exported',
        noticeParams: { count: exported.fields },
        deliver: 'download',
      };
    }

    const file = Array.isArray(params.file) ? (params.file[0] as File | undefined) : undefined;
    if (file === undefined) {
      throw new ToolError('input-missing', { engine: 'ui', engineMessage: 'no form-data file chosen' });
    }
    const data = new Uint8Array(await file.arrayBuffer());
    const imported = await importFormData(context.bytes, data, {
      signal: context.signal,
      onProgress: context.onProgress,
    });
    let bytes = imported.bytes;
    const notes = [...imported.report.notes];
    let steps = [...imported.report.steps];
    if (params.flatten === true) {
      // Flatten refuses a whole form that holds a push button or a signature field, so only
      // the fields it can draw are named; the others stay in the document and the report says so.
      // A document with no fields at all goes to `flattenForm` unchanged so that it refuses
      // (nothing to flatten, or a dynamic XFA form) instead of returning an untouched file.
      const present = await readFormFields(bytes, context.signal);
      const flattenable = present.filter((field) => FLATTENABLE_KINDS.includes(field.kind));
      const kept = present.filter((field) => !FLATTENABLE_KINDS.includes(field.kind));
      if (present.length === 0 || flattenable.length > 0) {
        const flattened = await flattenForm(
          bytes,
          present.length === 0 ? null : flattenable.map((field) => field.name),
          { signal: context.signal, onProgress: context.onProgress },
        );
        bytes = flattened.bytes;
        steps = [...steps, ...flattened.report.steps];
        notes.push(...flattened.report.notes);
      }
      if (kept.length > 0) {
        notes.push(
          note('warning', 'form.note.flattenSkipped', {
            count: kept.length,
            names: kept.map((field) => field.name).join(', '),
          }),
        );
      }
    }
    if (imported.missing.length > 0) {
      notes.push(note('warning', 'form.note.missing', { count: imported.missing.length }));
    }
    return {
      files: [{ name: context.name, bytes, mime: 'application/pdf' }],
      report: {
        engine: 'mupdf',
        steps,
        notes,
        inputBytes: context.bytes.length,
        outputBytes: bytes.length,
        pageCount: context.pageCount,
        incremental: false,
      },
      noticeKey: 'form.note.imported',
      noticeParams: { count: imported.applied },
    };
  },
};
