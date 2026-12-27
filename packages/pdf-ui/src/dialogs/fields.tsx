/**
 * Field rendering for the operation dialogs.
 *
 * Every capability declares its inputs as `FieldSpec`s and gets the same
 * renderer, so the eighteen dialogs cannot drift apart in layout, labelling or
 * validation. The component is presentational in the strict sense: it renders
 * `values` and reports edits through `onChange`, and the dialog host owns the
 * state that survives a second run.
 *
 * ### The `pageScope` wire format
 *
 * A page scope is one string in exactly one of four forms:
 *
 * | value | meaning |
 * |---|---|
 * | `'all'` | every page of the document |
 * | `'current'` | the page the viewer is on |
 * | `'selection'` | the pages selected in the pages panel |
 * | `'range:<text>'` | the raw expression the user typed (`"1-3, 5"`), untrimmed |
 *
 * The prefix, rather than a bare string, is what keeps a typed range from ever
 * colliding with the three keywords — a capability's `run` therefore only has to
 * check four cases and hand the text to `parsePageRanges` (`pdf-core`).
 *
 * ### Validation
 *
 * `fieldErrors` is pure and shared: the field list renders what it returns and
 * the dialog disables the confirm button while it is non-empty, so an
 * unparsable range can never reach an engine. The message is the `ToolError`'s
 * own `messageKey` and `hintKey` translated — the same pair every other error
 * surface in the product shows — which is why an invalid range reads in Turkish
 * without this file authoring a sentence.
 */

import { Checkbox } from '@cloudflare/kumo/components/checkbox';
import { Input } from '@cloudflare/kumo/components/input';
import { Radio } from '@cloudflare/kumo/components/radio';
import { Select } from '@cloudflare/kumo/components/select';
import { parsePageRanges } from 'pdf-core/ops/page-ranges';
import { failureLine, type Translator } from 'pdf-shared';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { Button } from '../components/Button';
import type { ScanDialog } from '../scan/ScanDialog';
import type { DialogParams, FieldSpec, FieldToken, FieldValue } from './types';

/**
 * A stable React key per picked `File`: the list of a multiple field can be reordered, so
 * its position is not an identity, and two picks of the same file are two entries.
 */
const fileKeys = new WeakMap<File, number>();
let nextFileKey = 0;
function fileKey(file: File): number {
  let key = fileKeys.get(file);
  if (key === undefined) {
    nextFileKey += 1;
    key = nextFileKey;
    fileKeys.set(file, key);
  }
  return key;
}

/** Marks a page-scope value as the raw text the user typed. */
const RANGE_PREFIX = 'range:';
/** The three keyword scopes; any other value is a typed range. */
const KEYWORD_SCOPES = ['all', 'current', 'selection'] as const;
type KeywordScope = (typeof KEYWORD_SCOPES)[number];

export interface FieldListProps {
  readonly t: Translator;
  readonly fields: readonly FieldSpec[];
  readonly values: DialogParams;
  readonly onChange: (id: string, value: FieldValue) => void;
  /**
   * Options for every `choice` field, keyed by field id. The host resolves them once
   * from the frozen run context (`spec.fields` + the context), because a document-derived
   * list must not be re-read while the dialog is open.
   */
  readonly choices?: Readonly<Record<string, readonly { readonly value: string; readonly label: string }[]>>;
  /**
   * Pages in the document. Required rather than optional: the "all pages" choice
   * states the count, and `parsePageRanges` needs the bound to call a range out
   * of bounds. A page scope that could say neither would be a lying control.
   */
  readonly pageCount: number;
  /** 0-based current page. Without it the "current page" choice is not offered. */
  readonly currentPage?: number;
  /** Pages selected in the panel; 0 disables the selection choice. */
  readonly selectedCount?: number;
  /**
   * What the last run refused, when that is about one field: the field says why and takes the
   * focus. The object is one refusal: a new one moves the focus again.
   */
  readonly refusal?: FieldRefusal | undefined;
}

/** The field a failed run was about, and what is wrong with it. */
export interface FieldRefusal {
  readonly field: string;
  readonly message: string;
}

/**
 * The params a spec opens with: every field's declared default, so a dialog
 * starts from a complete record instead of a partial one each capability has to
 * guard against.
 */
export function initialParams(fields: readonly FieldSpec[]): DialogParams {
  const params: Record<string, FieldValue> = {};
  for (const field of fields) {
    switch (field.kind) {
      case 'pageScope':
        params[field.id] = field.default ?? 'all';
        break;
      case 'radio':
      case 'select':
      case 'choice':
      case 'text':
      case 'multiline':
      case 'color':
      case 'number':
        params[field.id] = field.defaultValue;
        break;
      case 'checkbox':
        params[field.id] = field.defaultValue;
        break;
      case 'checkboxList':
        params[field.id] = field.defaultValue;
        break;
      case 'password':
        // Never seeded from the spec: a default password would be a secret in the
        // command table, and an empty string is how the engine reads "not given".
        params[field.id] = '';
        break;
      case 'image':
      case 'files':
      case 'scan':
        params[field.id] = [];
        break;
      case 'readOnlyText':
        // Derived from the dictionary, not from user input — it carries no value.
        break;
    }
  }
  return params;
}

/** Field values are read-only arrays as often as scalars, so equality is by content. */
function sameValue(left: FieldValue, right: FieldValue): boolean {
  if (Array.isArray(left) && Array.isArray(right)) {
    const a = left as readonly unknown[];
    const b = right as readonly unknown[];
    return a.length === b.length && a.every((item, index) => item === b[index]);
  }
  return left === right;
}

/**
 * A field is shown unless its condition names another field that disagrees, or that is
 * itself hidden (a hidden field keeps its default value, which would otherwise still satisfy
 * the condition). `seen` ends a cycle of conditions.
 */
export function isVisible(
  field: FieldSpec,
  values: DialogParams,
  fields: readonly FieldSpec[],
  seen: ReadonlySet<string> = new Set(),
): boolean {
  const condition = field.visibleWhen;
  if (condition === undefined) return true;
  const driver = fields.find((candidate) => candidate.id === condition.field);
  const through = new Set(seen).add(field.id);
  if (driver !== undefined && !seen.has(driver.id) && !isVisible(driver, values, fields, through))
    return false;
  const current = values[condition.field];
  if (current === undefined) return false;
  return condition.equals.some((expected) => sameValue(expected, current));
}

/** The typed range inside a `'range:<text>'` value, or the value itself. */
function scopeText(value: string): string {
  // A keyword is not a range the reader typed: switching to "custom" from "selection"
  // put the word itself in the box, already failing to parse.
  return value.startsWith(RANGE_PREFIX) ? value.slice(RANGE_PREFIX.length) : '';
}

/** Whether a page-scope value is one of the three keywords rather than a range. */
function isKeywordScope(value: string): value is KeywordScope {
  return KEYWORD_SCOPES.some((scope) => scope === value);
}

/**
 * What is wrong with a typed page range, as the shared error vocabulary words it — what happened and
 * what to type instead; undefined when it reads. The parser owns the wording, so a new parser rule
 * cannot leave this message behind.
 */
function rangeProblem(t: Translator, typed: string, pageCount: number): string | undefined {
  try {
    parsePageRanges(typed, pageCount);
    return undefined;
  } catch (cause) {
    return failureLine(cause, t);
  }
}

/**
 * Validate the visible fields, keyed by field id; an empty record means the
 * dialog may run. Only three kinds can be wrong before an engine is involved — a
 * page scope, a page-range text and a number outside its declared range (or with a
 * fraction where only whole numbers are accepted) — because every other field's
 * legality belongs to the capability, which reports it from `run` as a `ToolError`.
 */
export function fieldErrors(
  t: Translator,
  fields: readonly FieldSpec[],
  values: DialogParams,
  pageCount: number,
  selectedCount: number,
): Readonly<Record<string, string>> {
  const errors: Record<string, string> = {};
  for (const field of fields) {
    if (!isVisible(field, values, fields)) continue;

    if (field.kind === 'pageScope') {
      const value = typeof values[field.id] === 'string' ? (values[field.id] as string) : '';
      if (value === 'selection' && selectedCount === 0) {
        errors[field.id] = t('op.scope.empty');
        continue;
      }
      if (!value.startsWith(RANGE_PREFIX)) continue;
      const problem = rangeProblem(t, scopeText(value), pageCount);
      if (problem !== undefined) errors[field.id] = problem;
      continue;
    }

    if (field.kind === 'text' && field.pageRanges === true) {
      const typed = String(values[field.id]).trim();
      if (typed === '' || typed === 'all') continue;
      const problem = rangeProblem(t, typed, pageCount);
      if (problem !== undefined) errors[field.id] = problem;
      continue;
    }

    if (field.kind === 'choice') {
      // A document-derived list starts empty when the document has nothing to offer;
      // the run would then have no target at all, so it is refused here.
      const value = typeof values[field.id] === 'string' ? (values[field.id] as string) : '';
      if (value === '') errors[field.id] = t('dialog.field.choiceEmpty');
      continue;
    }

    if (field.kind === 'number') {
      const value = values[field.id];
      const outside =
        typeof value !== 'number' || Number.isNaN(value) || value < field.min || value > field.max;
      if (outside || (field.integer === true && !Number.isInteger(value))) {
        const key = field.integer === true ? 'dialog.field.integerRange' : 'dialog.field.numberRange';
        errors[field.id] = t(key, { min: field.min, max: field.max });
      }
    }
  }
  return errors;
}

/**
 * A number input that keeps what the reader is typing.
 *
 * A `type="number"` input reports `''` for every half-typed number (`0.`, `-`, `1e`), so a
 * field controlled by the parsed value would rewrite `0.` to the minimum and append the next digit
 * to *that*: typing `0.5` into a 0.3–0.95 field would give 0.35. The text is kept
 * here as a draft; only a finite parse reaches the dialog, and an empty or unparsable draft
 * reports `NaN`, which `fieldErrors` refuses, so the run waits for a real number.
 */
function NumberField({
  label,
  hint,
  error,
  min,
  max,
  step,
  value,
  onValue,
}: {
  label: string;
  hint: string | undefined;
  error: string | undefined;
  min: number;
  max: number;
  step: number | undefined;
  value: FieldValue;
  onValue: (next: number) => void;
}) {
  // A measure read from a file is not a number to read: two decimals are enough to see and to type.
  const external = typeof value === 'number' ? Math.round(value * 100) / 100 : Number.NaN;
  const [draft, setDraft] = useState(() => (Number.isFinite(external) ? String(external) : ''));
  // A value set from outside (a preset, a reset) replaces the draft; the reader's own
  // keystrokes arrive here as the same number and leave the draft alone.
  useEffect(() => {
    if (!Number.isFinite(external)) return;
    setDraft((current) =>
      Number(current) === external && current.trim() !== '' ? current : String(external),
    );
  }, [external]);
  return (
    <Input
      type="number"
      size="sm"
      label={label}
      description={hint}
      error={error}
      aria-invalid={error !== undefined || undefined}
      min={min}
      max={max}
      step={step}
      value={draft}
      onChange={(event) => {
        const text = event.target.value;
        setDraft(text);
        const parsed = text.trim() === '' ? Number.NaN : Number(text);
        onValue(Number.isFinite(parsed) ? parsed : Number.NaN);
      }}
    />
  );
}

export function FieldList({
  t,
  fields,
  values,
  onChange,
  pageCount,
  currentPage,
  selectedCount = 0,
  choices,
  refusal,
}: FieldListProps) {
  const errors = {
    ...(refusal === undefined ? {} : { [refusal.field]: refusal.message }),
    ...fieldErrors(t, fields, values, pageCount, selectedCount),
  };
  const fileInputBase = useId();
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (refusal === undefined) return;
    // The host brings its alert into view; the focus must not scroll it away again.
    listRef.current
      ?.querySelector<HTMLElement>(`[data-field="${refusal.field}"] :is(input, textarea, button)`)
      ?.focus({ preventScroll: true });
  }, [refusal]);
  /** Last typed range per field, so switching the choice away and back loses nothing. */
  const [rangeDrafts, setRangeDrafts] = useState<Readonly<Record<string, string>>>({});
  /** The scan field whose scanner is open, if any, with the scanner. */
  const [scanning, setScanning] = useState<{
    readonly field: string;
    readonly Scanner: typeof ScanDialog;
  } | null>(null);
  /** Why the scanner a field asked for did not open. */
  const [scanFailure, setScanFailure] = useState<FieldRefusal | null>(null);
  /**
   * The camera scanner is its own chunk: the detector, the warp and the dialog are needed only
   * when a scan field's button is pressed. One that cannot be fetched is said at the field, so the
   * form and what it holds stay.
   */
  const openScanner = async (field: string) => {
    setScanFailure(null);
    try {
      const { ScanDialog: Scanner } = await import('../scan/ScanDialog');
      setScanning({ field, Scanner });
    } catch (cause) {
      setScanFailure({ field, message: failureLine(cause, t) });
    }
  };
  /** An error opens the section too, and correcting it must not fold it over the field being typed in. */
  const [advancedOpen, setAdvancedOpen] = useState(false);
  /** The row of a files list being dragged, and the row it is over: the one drag the page has. */
  const [reorder, setReorder] = useState<{
    readonly field: string;
    readonly from: number;
    readonly over: number;
  } | null>(null);
  /** Text boxes that can take a token, by field id — a caret needs the element. */
  const textInputs = useRef(new Map<string, HTMLInputElement | HTMLTextAreaElement>());
  /** Where the caret belongs once a token insertion has rendered. */
  const pendingCaret = useRef<{ readonly fieldId: string; readonly at: number } | null>(null);

  useEffect(() => {
    const pending = pendingCaret.current;
    const input = pending === null ? undefined : textInputs.current.get(pending.fieldId);
    if (pending === null || input === undefined) return;
    pendingCaret.current = null;
    input.focus();
    input.setSelectionRange(pending.at, pending.at);
  });

  const set = (id: string, value: FieldValue) => onChange(id, value);

  const insertToken = (fieldId: string, token: string) => {
    // A token button renders beside its text box, and the box's ref is set at commit,
    // before any click can reach the button: the box is always registered here.
    const input = textInputs.current.get(fieldId) as HTMLInputElement | HTMLTextAreaElement;
    const current = String(values[fieldId] ?? '');
    const start = input.selectionStart ?? current.length;
    const end = input.selectionEnd ?? current.length;
    set(fieldId, `${current.slice(0, start)}${token}${current.slice(end)}`);
    pendingCaret.current = { fieldId, at: start + token.length };
  };

  const registerTextBox = (fieldId: string) => (element: HTMLInputElement | HTMLTextAreaElement | null) => {
    if (element === null) textInputs.current.delete(fieldId);
    else textInputs.current.set(fieldId, element);
  };

  const tokenButtons = (field: { readonly id: string; readonly tokens?: readonly FieldToken[] }) =>
    field.tokens === undefined ? null : (
      <div className="flex flex-wrap gap-1">
        {field.tokens.map((token) => (
          <button
            key={token.token}
            type="button"
            onClick={() => insertToken(field.id, token.token)}
            className="rounded-sm border border-kumo-line px-1.5 py-0.5 text-xs text-kumo-subtle hover:bg-kumo-tint hover:text-kumo-default"
          >
            {t(token.labelKey)}
          </button>
        ))}
      </div>
    );

  /** Why the value is wrong, for the two controls that are not Kumo's and so have no error slot. */
  const errorText = (fieldId: string, error: string | undefined) =>
    error === undefined ? null : (
      <p id={`field-${fieldId}-error`} className="text-xs text-kumo-danger">
        {error}
      </p>
    );

  /** One field's control. A plain function, not a nested component: it owns no state. */
  const renderField = (field: FieldSpec): ReactNode => {
    if (!isVisible(field, values, fields)) return null;
    const label = t(field.labelKey);
    const hint = field.hintKey === undefined ? undefined : t(field.hintKey);
    const error = errors[field.id];

    switch (field.kind) {
      case 'pageScope': {
        const raw = values[field.id];
        const value = typeof raw === 'string' ? raw : 'all';
        const mode: KeywordScope | 'custom' = isKeywordScope(value) ? value : 'custom';
        const text = rangeDrafts[field.id] ?? scopeText(value);
        const scopes = [
          { value: 'all', label: t('op.scope.all', { count: pageCount }), disabled: false },
          ...(currentPage === undefined
            ? []
            : [
                {
                  value: 'current',
                  label: t('op.scope.current', { page: currentPage + 1 }),
                  disabled: false,
                },
              ]),
          {
            value: 'selection',
            label: t('op.scope.selection', { count: selectedCount }),
            disabled: selectedCount === 0,
          },
          { value: 'custom', label: t('op.scope.custom'), disabled: false },
        ];
        // The range box sits beside the select, not inside it: it only exists for "custom" and
        // owns that choice's error, while the select owns the empty selection's.
        return (
          <div key={field.id} className="flex flex-col gap-1.5">
            <Select<string>
              size="sm"
              label={label}
              description={hint}
              error={mode === 'custom' ? undefined : error}
              value={mode}
              // Kumo's trigger prints the raw value unless it is told the label.
              renderValue={(next) => scopes.find((scope) => scope.value === next)?.label ?? next}
              onValueChange={(next) => {
                set(field.id, next === 'custom' ? `${RANGE_PREFIX}${text}` : (next as string));
              }}
            >
              {scopes.map((scope) => (
                <Select.Option key={scope.value} value={scope.value} disabled={scope.disabled}>
                  {scope.label}
                </Select.Option>
              ))}
            </Select>
            {mode === 'custom' ? (
              <Input
                size="sm"
                autoFocus
                value={text}
                // The select names the field; the placeholder is an example, never
                // a label, so the input is named after what it asks for.
                aria-label={t('op.scope.custom')}
                placeholder={t('op.scope.placeholder')}
                error={error}
                aria-invalid={error !== undefined || undefined}
                onChange={(event) => {
                  setRangeDrafts((previous) => ({ ...previous, [field.id]: event.target.value }));
                  set(field.id, `${RANGE_PREFIX}${event.target.value}`);
                }}
              />
            ) : null}
          </div>
        );
      }

      case 'radio': {
        const items = field.options.map((option) => (
          <Radio.Item
            key={option.value}
            label={
              option.hintKey === undefined ? (
                t(option.labelKey)
              ) : (
                // Kumo shows a radio's description in its card look only.
                <span className="flex flex-col gap-0.5">
                  <span>{t(option.labelKey)}</span>{' '}
                  <span className="text-xs text-kumo-subtle">{t(option.hintKey)}</span>
                </span>
              )
            }
            value={option.value}
          />
        ));
        return (
          <Radio.Group<string>
            key={field.id}
            legend={label}
            value={String(values[field.id] ?? field.defaultValue)}
            description={hint}
            error={error}
            onValueChange={(next) => set(field.id, next)}
          >
            {field.columns === undefined || field.columns <= 1 ? (
              items
            ) : (
              // A wrapper element rather than a class on the group: Kumo's group
              // renders its own flex column, and the column count is data, so it
              // cannot be a Tailwind class name.
              <div
                className="grid gap-1"
                style={{ gridTemplateColumns: `repeat(${field.columns}, minmax(0, 1fr))` }}
              >
                {items}
              </div>
            )}
          </Radio.Group>
        );
      }

      case 'choice':
        return (
          <Select<string>
            key={field.id}
            size="sm"
            label={label}
            description={hint}
            // An unpicked choice is not an error while there is something to pick from: the
            // "nothing to select" message belongs to a list that was read and came back
            // empty. The form stays invalid (no confirm) until a value is chosen.
            error={(choices?.[field.id] ?? []).length === 0 ? error : undefined}
            value={String(values[field.id] ?? field.defaultValue)}
            // Kumo's trigger prints the raw value unless it is told the label.
            renderValue={(value) =>
              (choices?.[field.id] ?? []).find((option) => option.value === value)?.label ?? value
            }
            onValueChange={(next) => set(field.id, next as string)}
          >
            {(choices?.[field.id] ?? []).map((option) => (
              <Select.Option key={option.value} value={option.value}>
                {option.label}
              </Select.Option>
            ))}
          </Select>
        );

      case 'select':
        return (
          <Select<string>
            key={field.id}
            size="sm"
            label={label}
            description={hint}
            error={error}
            value={String(values[field.id] ?? field.defaultValue)}
            // Kumo's trigger prints the raw value unless it is told the label: a stamp
            // position would read "bottom-right" instead of "Sağ alt".
            renderValue={(value) => {
              const option = field.options.find((candidate) => candidate.value === value);
              return option === undefined ? value : t(option.labelKey);
            }}
            // Base UI types the value `string | null`, but a single select never reports
            // `null`: an item press always carries the item's value.
            onValueChange={(next) => set(field.id, next as string)}
          >
            {field.options.map((option) => (
              <Select.Option key={option.value} value={option.value}>
                {t(option.labelKey)}
              </Select.Option>
            ))}
          </Select>
        );

      case 'number': {
        // The unit is part of the label: it is read out with the field's name and is on
        // screen beside it.
        const named =
          field.unitKey === undefined ? label : t('dialog.field.withUnit', { label, unit: t(field.unitKey) });
        return (
          <NumberField
            key={field.id}
            label={named}
            hint={hint}
            error={error}
            min={field.min}
            max={field.max}
            step={field.step}
            value={values[field.id] ?? field.defaultValue}
            onValue={(next) => set(field.id, next)}
          />
        );
      }

      case 'text':
        return (
          <div key={field.id} className="flex flex-col gap-1">
            <Input
              size="sm"
              label={label}
              description={hint}
              error={error}
              aria-invalid={error !== undefined || undefined}
              maxLength={field.maxLength}
              placeholder={field.placeholderKey === undefined ? undefined : t(field.placeholderKey)}
              value={String(values[field.id] ?? field.defaultValue)}
              ref={registerTextBox(field.id)}
              onChange={(event) => set(field.id, event.target.value)}
            />
            {tokenButtons(field)}
          </div>
        );

      case 'multiline':
        return (
          <div key={field.id} className="flex flex-col gap-1">
            <label className="text-xs text-kumo-subtle" htmlFor={`field-${field.id}`}>
              {label}
            </label>
            <textarea
              id={`field-${field.id}`}
              rows={field.rows ?? 6}
              maxLength={field.maxLength}
              placeholder={field.placeholderKey === undefined ? undefined : t(field.placeholderKey)}
              value={String(values[field.id] ?? field.defaultValue)}
              ref={registerTextBox(field.id)}
              aria-invalid={error !== undefined || undefined}
              aria-describedby={error === undefined ? undefined : `field-${field.id}-error`}
              onChange={(event) => set(field.id, event.target.value)}
              className="w-full rounded-sm border border-kumo-line bg-kumo-base p-1.5 text-xs text-kumo-default outline-none focus:ring-1 focus:ring-kumo-focus"
            />
            {errorText(field.id, error)}
            {tokenButtons(field)}
            {hint === undefined ? null : <p className="text-xs text-kumo-subtle">{hint}</p>}
          </div>
        );

      case 'password':
        return (
          <Input
            key={field.id}
            type="password"
            size="sm"
            label={label}
            description={hint}
            error={error}
            aria-invalid={error !== undefined || undefined}
            placeholder={field.placeholderKey === undefined ? undefined : t(field.placeholderKey)}
            value={String(values[field.id] ?? '')}
            onChange={(event) => set(field.id, event.target.value)}
          />
        );

      case 'checkbox':
        return (
          <Checkbox
            key={field.id}
            checked={values[field.id] === true}
            label={label}
            // Kumo's single checkbox has no description slot, and a hint the user
            // cannot reach would be a hidden caveat — the label tooltip carries it.
            labelTooltip={hint}
            onCheckedChange={(checked) => set(field.id, checked)}
          />
        );

      case 'checkboxList': {
        const current = values[field.id];
        const items = field.options.map((option) => (
          <Checkbox.Item key={option.value} label={t(option.labelKey)} value={option.value} />
        ));
        return (
          <Checkbox.Group
            key={field.id}
            legend={label}
            description={hint}
            error={error}
            value={Array.isArray(current) ? (current as readonly string[]).slice() : []}
            onValueChange={(next) => set(field.id, next)}
          >
            {field.columns === undefined || field.columns <= 1 ? (
              items
            ) : (
              // The radio group's wrapper, for the same reason (see `radio`).
              <div
                className="grid gap-1"
                style={{ gridTemplateColumns: `repeat(${field.columns}, minmax(0, 1fr))` }}
              >
                {items}
              </div>
            )}
          </Checkbox.Group>
        );
      }

      case 'color':
        return (
          <Input
            key={field.id}
            type="color"
            size="sm"
            label={label}
            description={hint}
            error={error}
            aria-invalid={error !== undefined || undefined}
            // The colour well is the control; it needs no padding of its own.
            className="w-14 p-0"
            value={String(values[field.id] ?? field.defaultValue)}
            onChange={(event) => set(field.id, event.target.value)}
          />
        );

      case 'image':
      case 'files': {
        // The browser's own file control reads "Choose File — No file chosen" in the
        // browser's language, not the product's; a labelled button over a hidden input
        // says what to pick in the dialog's own words and lists what was picked.
        const inputId = `${fileInputBase}-${field.id}`;
        const picked = Array.isArray(values[field.id]) ? (values[field.id] as readonly File[]) : [];
        const multiple = field.kind === 'files' && field.multiple;
        const dragging = reorder?.field === field.id ? reorder : null;
        const moveFile = (from: number, to: number) => {
          const next = [...picked];
          next.splice(to, 0, ...next.splice(from, 1));
          set(field.id, next);
        };
        return (
          <div key={field.id} className="flex flex-col gap-1">
            <span className="text-xs font-medium text-kumo-default">{label}</span>
            <label
              htmlFor={inputId}
              className="flex cursor-pointer items-center gap-2 rounded-md border border-dashed border-kumo-line bg-kumo-recessed/40 px-3 py-2 text-xs text-kumo-default transition-colors hover:border-kumo-focus hover:bg-kumo-tint focus-within:ring-1 focus-within:ring-kumo-focus"
            >
              <span className="shrink-0 rounded-sm border border-kumo-line bg-kumo-base px-2 py-0.5 font-medium">
                {t(
                  multiple
                    ? picked.length > 0
                      ? 'dialog.field.addFiles'
                      : 'dialog.field.chooseFiles'
                    : 'dialog.field.chooseFile',
                )}
              </span>
              <span className="min-w-0 truncate text-kumo-subtle">
                {picked.length > 1
                  ? t('dialog.field.filesChosen', { count: picked.length })
                  : (picked[0]?.name ?? t('dialog.field.noFile'))}
              </span>
              <input
                id={inputId}
                type="file"
                className="sr-only"
                accept={field.accept}
                multiple={multiple}
                aria-invalid={error !== undefined || undefined}
                aria-describedby={error === undefined ? undefined : `field-${field.id}-error`}
                // A file input cannot be controlled: the browser owns its value, so
                // the picked files are read out of the event and never written back. A
                // multiple field *adds* to its list — the order is the user's, built up
                // over several picks — and the input is cleared so the same file can be
                // picked again after it was removed.
                onChange={(event) => {
                  const chosen = Array.from(event.target.files ?? []);
                  set(field.id, multiple ? [...picked, ...chosen] : chosen);
                  event.target.value = '';
                }}
              />
            </label>
            {errorText(field.id, error)}
            {multiple && picked.length > 0 ? (
              <ol className="flex flex-col gap-1">
                {picked.map((file, index) => {
                  const move = (to: number) => moveFile(index, to);
                  // The line the dragged row would land on: below the row it is dragged
                  // down onto, above the row it is dragged up onto.
                  const landing =
                    dragging === null || dragging.over !== index || dragging.from === index
                      ? ''
                      : dragging.from < index
                        ? 'border-b-2 border-b-kumo-focus'
                        : 'border-t-2 border-t-kumo-focus';
                  return (
                    <li
                      key={fileKey(file)}
                      // The mouse reorders by dragging; the arrow buttons are the same move
                      // for the keyboard and for a pointer that cannot drag.
                      draggable
                      onDragStart={(event) => {
                        event.dataTransfer.effectAllowed = 'move';
                        // Firefox starts no drag without data on the transfer.
                        event.dataTransfer.setData('text/plain', file.name);
                        setReorder({ field: field.id, from: index, over: index });
                      }}
                      onDragOver={(event) => {
                        // Only this list's own drag is accepted; a file dragged in from outside is not a reorder.
                        if (dragging === null) return;
                        event.preventDefault();
                        event.dataTransfer.dropEffect = 'move';
                        if (dragging.over !== index) setReorder({ ...dragging, over: index });
                      }}
                      onDrop={(event) => {
                        if (dragging === null) return;
                        event.preventDefault();
                        moveFile(dragging.from, index);
                        setReorder(null);
                      }}
                      onDragEnd={() => setReorder(null)}
                      className={`flex cursor-grab items-center gap-1 rounded-sm border border-kumo-line/60 bg-kumo-base px-2 py-1 text-xs text-kumo-default ${
                        dragging?.from === index ? 'opacity-50' : ''
                      } ${landing}`}
                    >
                      <span aria-hidden="true" className="shrink-0 text-kumo-subtle">
                        ⋮⋮
                      </span>
                      <span className="w-5 shrink-0 text-end tabular-nums text-kumo-subtle">
                        {index + 1}.
                      </span>
                      <span className="min-w-0 flex-1 truncate">{file.name}</span>
                      <button
                        type="button"
                        className="rounded px-1 text-kumo-subtle hover:bg-kumo-tint hover:text-kumo-strong disabled:opacity-30"
                        aria-label={t('dialog.field.moveUp', { name: file.name })}
                        disabled={index === 0}
                        onClick={() => move(index - 1)}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        className="rounded px-1 text-kumo-subtle hover:bg-kumo-tint hover:text-kumo-strong disabled:opacity-30"
                        aria-label={t('dialog.field.moveDown', { name: file.name })}
                        disabled={index === picked.length - 1}
                        onClick={() => move(index + 1)}
                      >
                        ↓
                      </button>
                      <button
                        type="button"
                        className="rounded px-1 text-kumo-subtle hover:bg-kumo-tint hover:text-kumo-danger"
                        aria-label={t('dialog.field.removeFile', { name: file.name })}
                        onClick={() =>
                          set(
                            field.id,
                            picked.filter((_, other) => other !== index),
                          )
                        }
                      >
                        ×
                      </button>
                    </li>
                  );
                })}
              </ol>
            ) : null}
            {hint === undefined ? null : <p className="text-xs text-kumo-subtle">{hint}</p>}
          </div>
        );
      }

      case 'scan': {
        const scanned = Array.isArray(values[field.id]) ? (values[field.id] as readonly File[]) : [];
        return (
          <div key={field.id} className="flex flex-col gap-1">
            <span className="text-xs font-medium text-kumo-default">{label}</span>
            <div className="flex flex-wrap items-center gap-2 rounded-md border border-dashed border-kumo-line bg-kumo-recessed/40 px-3 py-2 text-xs text-kumo-default">
              <Button variant="outline" onClick={() => void openScanner(field.id)}>
                {t(scanned.length > 0 ? 'scan.field.more' : 'scan.field.open')}
              </Button>
              <span className="min-w-0 flex-1 truncate text-kumo-subtle">
                {scanned.length === 0
                  ? t('scan.field.none')
                  : t('scan.field.count', { count: scanned.length })}
              </span>
              {scanned.length === 0 ? null : (
                <button
                  type="button"
                  className="rounded px-1 text-kumo-subtle hover:bg-kumo-tint hover:text-kumo-danger"
                  aria-label={t('scan.field.clear')}
                  onClick={() => set(field.id, [])}
                >
                  ×
                </button>
              )}
            </div>
            {scanFailure?.field !== field.id ? null : (
              <p role="alert" className="text-xs text-kumo-danger">
                {scanFailure.message}
              </p>
            )}
            {hint === undefined ? null : <p className="text-xs text-kumo-subtle">{hint}</p>}
          </div>
        );
      }

      case 'readOnlyText':
        return (
          // biome-ignore lint/a11y/useSemanticElements: one sentence under its name, not a set of fields
          <div key={field.id} role="group" aria-label={label} className="flex flex-col gap-1">
            <p className="font-medium text-kumo-default">{label}</p>
            <p className="text-kumo-subtle">{t(field.valueKey)}</p>
            {hint === undefined ? null : <p className="text-xs text-kumo-subtle">{hint}</p>}
          </div>
        );
    }
  };

  /**
   * One grid for every dialog: a field spans the full width, except the short controls
   * (a number, a colour, a select, a page scope), which share a row two by two once the container is
   * wide enough. The container query — not the viewport — decides, because the same list
   * renders in a modal and in the narrow right panel.
   */
  const cell = (field: FieldSpec, node: ReactNode): ReactNode =>
    node === null ? null : (
      <div
        key={field.id}
        data-field={field.id}
        className={
          field.kind === 'number' ||
          field.kind === 'color' ||
          field.kind === 'select' ||
          field.kind === 'choice' ||
          field.kind === 'pageScope'
            ? 'col-span-2 @md:col-span-1'
            : 'col-span-2'
        }
      >
        {node}
      </div>
    );

  const essential = fields.filter((field) => field.advanced !== true);
  const advanced = fields.filter((field) => field.advanced === true && isVisible(field, values, fields));
  // An error inside the closed section would be a confirm button disabled for no
  // visible reason: the section opens itself while one of its fields is wrong.
  const advancedError = advanced.some((field) => errors[field.id] !== undefined);

  return (
    <div ref={listRef} className="@container flex flex-col gap-3">
      <div className="grid grid-cols-2 gap-x-3 gap-y-3">
        {essential.map((field) => cell(field, renderField(field)))}
      </div>
      {scanning === null ? null : (
        <scanning.Scanner
          t={t}
          mode="pages"
          onClose={() => setScanning(null)}
          onPages={(files) => {
            const current = values[scanning.field];
            set(scanning.field, [...(Array.isArray(current) ? (current as readonly File[]) : []), ...files]);
            setScanning(null);
          }}
        />
      )}
      {advanced.length === 0 ? null : (
        <details
          open={advancedOpen || advancedError}
          onToggle={(event) => setAdvancedOpen(event.currentTarget.open)}
          className="group rounded-md border border-kumo-line bg-kumo-base"
        >
          <summary className="flex cursor-pointer list-none items-center justify-between px-3 py-2 text-xs font-medium text-kumo-default select-none hover:bg-kumo-tint">
            {t('dialog.advanced', { count: advanced.length })}
            <span aria-hidden="true" className="text-kumo-subtle transition-transform group-open:rotate-90">
              ›
            </span>
          </summary>
          <div className="grid grid-cols-2 gap-x-3 gap-y-3 border-t border-kumo-line px-3 py-3">
            {advanced.map((field) => cell(field, renderField(field)))}
          </div>
        </details>
      )}
    </div>
  );
}
