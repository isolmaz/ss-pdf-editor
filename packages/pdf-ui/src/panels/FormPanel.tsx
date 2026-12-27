/**
 * The form field inventory.
 *
 * A list of what the document's AcroForm declares, in the engine's own order:
 * name, kind, current value, and whether it is locked or required. An editable
 * field carries an inline control that commits through `onFill` — the panel never
 * writes to the document itself, so the value takes the same journaled path a
 * dialog's result would (state changes go through the model).
 *
 * Read-only fields keep their value visible and their control disabled: a locked
 * field that looks editable is worse than one that looks locked, because the user
 * only learns the difference after typing.
 */

import { type FormFieldInfo, type FormFieldKind, fieldValueText as valueText } from 'pdf-core/ops/forms';
import type { Translator } from 'pdf-shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { PanelLoading, PanelMessage } from './PanelParts';
import { type Taken, type TypedProps, whenTaken } from './typed';

export interface FormPanelProps extends TypedProps {
  readonly t: Translator;
  readonly fields: readonly FormFieldInfo[];
  readonly loading?: boolean;
  /** Field the shell should keep highlighted (selected elsewhere). */
  readonly selectedName?: string | null;
  /** Fires when a row is chosen; the shell walks the viewer to its page. */
  readonly onSelect?: (name: string) => void;
  /** A committed value. The panel does not apply it — the host does; a refused one stays in its field. */
  readonly onFill?: (name: string, value: string | boolean) => Taken;
  readonly disabled?: boolean;
}

/** Kind → dictionary key. `unknown` and `signature` are listed, not hidden. */
const KIND_KEYS: Record<FormFieldKind, string> = {
  text: 'form.kind.text',
  checkbox: 'form.kind.checkbox',
  dropdown: 'form.kind.dropdown',
  radio: 'form.kind.radio',
  optionlist: 'form.kind.optionlist',
  button: 'form.kind.button',
  signature: 'form.kind.signature',
  unknown: 'form.kind.unknown',
};

/** The kinds that get an inline control: what the panel can edit in place. */
function isEditableKind(kind: FormFieldKind): boolean {
  return kind === 'text' || kind === 'dropdown' || kind === 'optionlist' || kind === 'radio';
}

export function FormPanel({
  t,
  fields,
  loading,
  selectedName,
  onSelect,
  onFill,
  disabled,
  typed,
  onTyped,
}: FormPanelProps) {
  const [drafts, setDrafts] = useState<Readonly<Record<string, string>>>(
    () => (typed ?? {}) as Readonly<Record<string, string>>,
  );
  const [focusIndex, setFocusIndex] = useState(0);
  const listRef = useRef<HTMLUListElement | null>(null);
  const changedFields = useRef(new Set(Object.keys(drafts)));
  /** Fields that hold words the document was not given, or did not take. They say so, and do not take the focus. */
  const [unwritten, setUnwritten] = useState<ReadonlySet<string>>(() => new Set(Object.keys(drafts)));

  // A draft that matches the document's value is kept across `fields` changes. Every
  // draft *starts* matching — the seed below takes the document's own value — so
  // dropping matching drafts would remove the draft of a field nobody is editing yet,
  // i.e. close the inline control as soon as any reload landed, and the editor's life
  // would depend on nothing reloading. Keeping a draft that equals its field is
  // harmless — it renders the document's own value — and an edit in progress is kept by
  // the seed effect below because it differs from the field. A value that changes under
  // an open draft is treated as the user's edit.

  // Selecting a text-ish field starts its draft from the document's own value: the
  // inline control renders only while a draft exists, and nothing else creates one. A draft
  // that is already open is left alone, or typing would be overwritten by a re-render.
  useEffect(() => {
    if (selectedName === undefined || selectedName === null) return;
    const field = fields.find((entry) => entry.name === selectedName);
    if (field === undefined) return;
    if (!isEditableKind(field.kind)) return;
    setDrafts((current) =>
      !changedFields.current.has(selectedName) && current[selectedName] !== valueText(field.value)
        ? { ...current, [selectedName]: valueText(field.value) }
        : current,
    );
  }, [fields, selectedName]);

  const written = useCallback(
    (name: string) => setUnwritten((current) => new Set([...current].filter((other) => other !== name))),
    [],
  );

  const commit = useCallback(
    (name: string, value: string | boolean) => {
      // Clear synchronously: submitting can also blur the input in the same turn.
      const changed = typeof value === 'boolean' || changedFields.current.delete(name);
      written(name);
      setDrafts((current) => {
        const next = { ...current };
        delete next[name];
        return next;
      });
      if (!changed) return;
      whenTaken(
        onFill?.(name, value),
        () => {
          // Typed again while the value was being written: those words are not in the document.
          if (!changedFields.current.has(name)) onTyped?.(name, undefined);
        },
        () => {
          if (typeof value === 'boolean' || changedFields.current.has(name)) return;
          changedFields.current.add(name);
          setUnwritten((current) => new Set(current).add(name));
          setDrafts((current) => ({ ...current, [name]: value }));
        },
      );
    },
    [onFill, onTyped, written],
  );

  const onListKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLUListElement>) => {
      // The list is rendered only for a non-empty `fields`, so a key event always has a row.
      if (!(event.target instanceof HTMLButtonElement)) return;
      const move = (next: number) => {
        const clamped = Math.min(Math.max(next, 0), fields.length - 1);
        setFocusIndex(clamped);
        const target = listRef.current?.querySelectorAll<HTMLElement>('[data-field-row]')[clamped];
        target?.querySelector<HTMLButtonElement>('button')?.focus();
        event.preventDefault();
      };
      if (event.key === 'ArrowDown') move(focusIndex + 1);
      else if (event.key === 'ArrowUp') move(focusIndex - 1);
      else if (event.key === 'Home') move(0);
      else if (event.key === 'End') move(fields.length - 1);
      else if (event.key === 'Enter') {
        const field = fields[focusIndex];
        if (field !== undefined) onSelect?.(field.name);
      }
    },
    [fields, focusIndex, onSelect],
  );

  if (loading === true) return <PanelLoading />;
  if (fields.length === 0) return <PanelMessage text={t('form.panel.empty')} />;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <p aria-live="polite" className="sr-only">
        {t('form.panel.count', { count: fields.length })}
      </p>
      <ul
        ref={listRef}
        aria-label={t('panel.forms')}
        // The rows walk with Home and End themselves; the shell's first/last-page keys stay out.
        data-owns-page-keys=""
        className="min-h-0 flex-1 overflow-y-auto p-1"
        onKeyDown={onListKeyDown}
      >
        {fields.map((field, index) => {
          const isSelected = selectedName === field.name;
          const draft = drafts[field.name];
          const editable = disabled !== true && !field.readOnly && isEditableKind(field.kind);
          return (
            <li key={field.name} data-field-row className="mb-0.5">
              <div
                className={`rounded-sm px-1.5 py-1 ${
                  isSelected ? 'bg-kumo-tint outline outline-1 outline-kumo-focus' : 'hover:bg-kumo-tint'
                }`}
              >
                <button
                  type="button"
                  tabIndex={index === focusIndex ? 0 : -1}
                  aria-current={isSelected ? 'true' : undefined}
                  onFocus={() => setFocusIndex(index)}
                  onClick={() => {
                    /**
                     * The row seeds its own draft, not only the effect on `selectedName`: a
                     * click on the row that is *already* selected changes nothing the effect
                     * watches, so without this, re-opening a field after a write would leave it
                     * uneditable.
                     */
                    if (isEditableKind(field.kind)) {
                      setDrafts((current) =>
                        current[field.name] === undefined
                          ? { ...current, [field.name]: valueText(field.value) }
                          : current,
                      );
                    }
                    onSelect?.(field.name);
                  }}
                  className="flex w-full items-center gap-1.5 text-start"
                >
                  <span className="min-w-0 flex-1 truncate text-xs text-kumo-default">{field.name}</span>
                  {field.readOnly ? (
                    <span className="shrink-0 text-xs text-kumo-subtle" title={t('form.field.readOnly')}>
                      🔒
                    </span>
                  ) : null}
                  {field.required ? (
                    <span className="shrink-0 text-xs text-kumo-danger" title={t('form.field.required')}>
                      *
                    </span>
                  ) : null}
                  <span className="shrink-0 text-xs text-kumo-subtle">
                    {t(KIND_KEYS[field.kind] as Parameters<typeof t>[0])}
                  </span>
                </button>

                <div className="mt-0.5">
                  {field.kind === 'checkbox' ? (
                    <label className="flex items-center gap-1.5 text-xs text-kumo-subtle">
                      <input
                        type="checkbox"
                        disabled={disabled === true || field.readOnly}
                        checked={field.value === true}
                        onChange={(event) => commit(field.name, event.target.checked)}
                        className="size-3 rounded-sm border border-kumo-line accent-kumo-focus"
                      />
                      {t(field.value === true ? 'form.field.checked' : 'form.field.unchecked')}
                    </label>
                  ) : editable && draft !== undefined ? (
                    <form
                      onSubmit={(event) => {
                        event.preventDefault();
                        commit(field.name, draft);
                      }}
                    >
                      <label className="sr-only" htmlFor={`form-${field.name}`}>
                        {field.name}
                      </label>
                      <input
                        id={`form-${field.name}`}
                        // biome-ignore lint/a11y/noAutofocus: the field was just activated by the user.
                        autoFocus={!unwritten.has(field.name)}
                        aria-describedby={
                          unwritten.has(field.name) ? `form-unwritten-${field.name}` : undefined
                        }
                        type="text"
                        value={draft}
                        list={field.options === null ? undefined : `form-options-${field.name}`}
                        onChange={(event) => {
                          changedFields.current.add(field.name);
                          setDrafts((current) => ({ ...current, [field.name]: event.target.value }));
                          onTyped?.(field.name, event.target.value);
                        }}
                        onBlur={() => commit(field.name, draft)}
                        onKeyDown={(event) => {
                          if (event.key === 'Escape') {
                            event.stopPropagation();
                            changedFields.current.delete(field.name);
                            written(field.name);
                            onTyped?.(field.name, undefined);
                            setDrafts((current) => {
                              const next = { ...current };
                              delete next[field.name];
                              return next;
                            });
                          }
                        }}
                        className="mt-0.5 w-full rounded-sm border border-kumo-line bg-kumo-base px-1 py-0.5 text-xs text-kumo-default outline-none focus:ring-1 focus:ring-kumo-focus"
                      />
                      {unwritten.has(field.name) ? (
                        <p id={`form-unwritten-${field.name}`} className="mt-0.5 text-xs text-kumo-danger">
                          {t('form.field.unwritten')}
                        </p>
                      ) : null}
                      {field.options === null ? null : (
                        <datalist id={`form-options-${field.name}`}>
                          {field.options.map((option) => (
                            <option key={option} value={option} />
                          ))}
                        </datalist>
                      )}
                    </form>
                  ) : editable ? (
                    <button
                      type="button"
                      onClick={() =>
                        setDrafts((current) => ({ ...current, [field.name]: valueText(field.value) }))
                      }
                      className="mt-0.5 w-full truncate rounded-sm border border-kumo-line px-1 py-0.5 text-start text-xs text-kumo-default hover:bg-kumo-base"
                    >
                      {valueText(field.value).length === 0 ? t('form.field.empty') : valueText(field.value)}
                    </button>
                  ) : (
                    <span className="mt-0.5 block truncate px-1 text-xs text-kumo-subtle">
                      {valueText(field.value).length === 0 ? t('form.field.empty') : valueText(field.value)}
                    </span>
                  )}
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
