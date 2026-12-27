/** The labelled controls the settings of the tools are made of. */

import type { Icon } from '@phosphor-icons/react';
import { type KeyboardEvent, type ReactNode, useState } from 'react';

export const FIELD_CLASS =
  'flex h-pdf-control w-full min-w-0 items-center gap-2 rounded-pdf-control border border-pdf-control-line bg-transparent px-2.5 text-sm text-kumo-default';

/** A name above its control. `name` is the control's accessible name too. */
export function Field({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: the control is the child
    <label className="flex min-w-0 flex-col gap-1.5">
      <span className="font-medium">{label}</span>
      {children}
    </label>
  );
}

/** Where each arrow key goes in a row of options. */
const ARROWS: Readonly<Record<string, 1 | -1>> = {
  ArrowRight: 1,
  ArrowDown: 1,
  ArrowLeft: -1,
  ArrowUp: -1,
};

/** One choice of a few, as a row of buttons with shared edges: one tab stop, and the arrows choose. */
export function Segmented<Value extends string>({
  label,
  options,
  value,
  onChange,
  columns = options.length,
  iconsOnly = false,
}: {
  readonly label: string;
  readonly options: readonly { readonly value: Value; readonly label: string; readonly icon?: Icon }[];
  readonly value: Value;
  readonly onChange: (value: Value) => void;
  readonly columns?: number;
  /** The names of the options are their tooltips. */
  readonly iconsOnly?: boolean;
}) {
  const chosen = options.findIndex((option) => option.value === value);
  const onKeyDown = (event: KeyboardEvent<HTMLFieldSetElement>): void => {
    const step = ARROWS[event.key];
    if (step === undefined || event.ctrlKey || event.metaKey || event.altKey) return;
    const buttons = [...event.currentTarget.querySelectorAll('button')];
    const at = buttons.indexOf(event.target as HTMLButtonElement);
    const next = (at + step + options.length) % options.length;
    event.preventDefault();
    buttons[next]?.focus();
    onChange((options[next] as (typeof options)[number]).value);
  };
  return (
    <fieldset
      aria-label={label}
      data-arrow-keys=""
      onKeyDown={onKeyDown}
      className="focus-inset grid gap-px overflow-hidden rounded-pdf-control border border-pdf-control-line bg-kumo-line"
      style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
    >
      {options.map(({ value: option, label: text, icon: OptionIcon }, index) => (
        <button
          key={option}
          type="button"
          aria-pressed={option === value}
          tabIndex={index === Math.max(chosen, 0) ? 0 : -1}
          title={iconsOnly ? text : undefined}
          onClick={() => onChange(option)}
          className={`flex min-h-pdf-tool min-w-0 items-center justify-center gap-2 px-2 ${
            option === value
              ? 'bg-pdf-accent-tint font-semibold text-pdf-accent'
              : 'bg-kumo-base text-kumo-subtle hover:bg-kumo-tint'
          }`}
        >
          {OptionIcon === undefined ? null : <OptionIcon aria-hidden="true" className="size-4 shrink-0" />}
          <span className={iconsOnly ? 'sr-only' : 'truncate'}>{text}</span>
        </button>
      ))}
    </fieldset>
  );
}

/** A colour with its value; the whole field opens the picker. */
export function ColorField({
  label,
  value,
  onChange,
}: {
  readonly label: string;
  readonly value: string;
  readonly onChange: (color: string) => void;
}) {
  return (
    <Field label={label}>
      <span
        className={`${FIELD_CLASS} relative has-focus-visible:outline-2 has-focus-visible:outline-pdf-accent`}
      >
        <span
          aria-hidden="true"
          className="size-4 shrink-0 rounded-xs border border-pdf-control-line"
          style={{ backgroundColor: value }}
        />
        <span aria-hidden="true" className="uppercase tabular-nums">
          {value}
        </span>
        <input
          type="color"
          value={value}
          aria-label={label}
          onChange={(event) => onChange(event.target.value)}
          className="absolute inset-0 size-full cursor-pointer opacity-0"
        />
      </span>
    </Field>
  );
}

/**
 * A number with its unit, whole or with up to `decimals` places. What is typed stays in a draft until the field is left or Enter is
 * pressed, so the first digit of "14" is not raised to a minimum of 6 before the second arrives; a
 * value within the bounds is reported as it is typed, and an empty field keeps the last one.
 */
export function NumberField({
  label,
  unit,
  value,
  min,
  max,
  decimals = 0,
  onChange,
}: {
  readonly label: string;
  readonly unit: string;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly decimals?: number;
  readonly onChange: (value: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const round = (number: number) => Math.round(number * 10 ** decimals) / 10 ** decimals;
  const commit = () => {
    setDraft(null);
    if (draft === null || draft === '') return;
    const next = Math.min(Math.max(round(Number(draft)), min), max);
    if (next !== round(value)) onChange(next);
  };
  return (
    <Field label={label}>
      <span className={`${FIELD_CLASS} focus-frame`}>
        <input
          type="number"
          min={min}
          max={max}
          step={decimals === 0 ? 1 : 'any'}
          value={draft ?? round(value)}
          aria-label={label}
          onChange={(event) => {
            setDraft(event.target.value);
            const next = round(Number(event.target.value));
            if (event.target.value !== '' && next >= min && next <= max) onChange(next);
          }}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === 'Enter') commit();
          }}
          className="h-full min-w-0 flex-1 bg-transparent"
        />
        <span aria-hidden="true" className="text-kumo-subtle">
          {unit}
        </span>
      </span>
    </Field>
  );
}

/** A slider with its value as text beside the name. */
export function SliderField({
  label,
  text,
  value,
  min,
  max,
  step,
  onChange,
}: {
  readonly label: string;
  readonly text: string;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly onChange: (value: number) => void;
}) {
  return (
    <label className="flex flex-col gap-1">
      <span className="flex justify-between font-medium">
        {label}
        <output className="font-normal text-kumo-subtle tabular-nums">{text}</output>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        aria-label={label}
        onChange={(event) => onChange(Number(event.target.value))}
        className="h-6 w-full accent-pdf-accent pointer-coarse:h-11"
      />
    </label>
  );
}

export function CheckField({
  label,
  checked,
  onChange,
}: {
  readonly label: string;
  readonly checked: boolean;
  readonly onChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex min-h-6 items-center gap-2.5 pointer-coarse:min-h-11">
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        className="size-4 shrink-0 accent-pdf-accent"
      />
      {label}
    </label>
  );
}
