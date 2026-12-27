/**
 * The settings of the armed tool and of the selected marks: what the right panel shows, and on a
 * narrow window the settings sheet.
 *
 * Only what a tool really has is offered. A mark that is already drawn cannot be recoloured, so the
 * colours never stand under the selected object, only under the marks still to be made.
 */

import { ArrowClockwise, ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Trash } from '@phosphor-icons/react';
import type { MessageKey, Translator } from 'pdf-shared';
import { type FocusEvent, type ReactNode, useEffect, useRef } from 'react';
import { Button } from '../components/Button';
import { Tooltip } from '../components/Tooltip';
import { ColorField, NumberField, Segmented, SliderField } from './SettingControls';

/** The canvas tools the shell can arm. */
export type CanvasToolId =
  | 'select'
  | 'hand'
  | 'highlight'
  | 'underline'
  | 'strikeout'
  | 'squiggly'
  | 'ink'
  | 'shapes'
  | 'note'
  | 'redact'
  | 'measure'
  | 'link'
  | 'text'
  | 'freetext'
  /** A signature, initials or an image waiting for the click that places it. */
  | 'stamp';

/** The shape kinds the shape tool draws; the writer maps each to its own appearance. */
export type CanvasShapeKind = 'square' | 'circle' | 'line';

/** The tools whose marks have a look to choose. */
export type StyledMarkTool =
  | 'highlight'
  | 'underline'
  | 'strikeout'
  | 'squiggly'
  | 'ink'
  | 'shapes'
  | 'note'
  | 'freetext';

/** Typed text size bounds, in points (the writer clamps to the same range). */
export const FONT_SIZE_MIN = 6;
export const FONT_SIZE_MAX = 72;

/** Stroke width bounds, in page points. */
export const THICKNESS_MIN = 1;
export const THICKNESS_MAX = 20;

/** Opacity bounds, as the fraction the writers take. */
export const OPACITY_MIN = 0.1;
export const OPACITY_MAX = 1;
const OPACITY_STEP = 0.05;

const MARKUP_LOOKS = [
  { value: 'highlight', key: 'ann.kind.highlight' },
  { value: 'underline', key: 'ann.kind.underline' },
  { value: 'strikeout', key: 'ann.kind.strikeout' },
  { value: 'squiggly', key: 'ann.kind.squiggly' },
] as const;
type MarkupLook = (typeof MARKUP_LOOKS)[number]['value'];

const SHAPES = [
  { value: 'square', key: 'ann.tool.shape.square' },
  { value: 'circle', key: 'ann.tool.shape.circle' },
  { value: 'line', key: 'ann.tool.shape.line' },
] as const;

/** Colours a marker is usually wanted in; the last button opens the picker for any other. */
const MARKER_COLORS = [
  { value: '#ffd400', key: 'mark.color.yellow' },
  { value: '#7ddb72', key: 'mark.color.green' },
  { value: '#82c4ff', key: 'mark.color.blue' },
  { value: '#ff9ec4', key: 'mark.color.pink' },
] as const;

const isMarkup = (tool: StyledMarkTool): tool is MarkupLook =>
  MARKUP_LOOKS.some((look) => look.value === tool);

export interface ToolSettingsProps {
  readonly t: Translator;
  readonly tool: StyledMarkTool;
  readonly color: string;
  readonly opacity: number;
  readonly thickness: number;
  readonly fontSize: number;
  readonly shape: CanvasShapeKind;
  readonly onColor: (color: string) => void;
  readonly onOpacity: (opacity: number) => void;
  readonly onThickness: (thickness: number) => void;
  readonly onFontSize: (size: number) => void;
  readonly onShape: (shape: CanvasShapeKind) => void;
  /** Arms another text-markup look. */
  readonly onTool: (tool: MarkupLook) => void;
}

function MarkerColors({
  t,
  value,
  onChange,
}: {
  readonly t: Translator;
  readonly value: string;
  readonly onChange: (color: string) => void;
}) {
  return (
    <fieldset aria-label={t('ann.tool.color')} className="flex flex-col gap-1.5">
      <span className="font-medium">{t('ann.tool.color')}</span>
      <span className="flex flex-wrap items-center gap-2">
        {MARKER_COLORS.map((color) => (
          <button
            key={color.value}
            type="button"
            aria-label={t(color.key)}
            aria-pressed={color.value === value}
            onClick={() => onChange(color.value)}
            className="size-pdf-control rounded-pdf-control border border-pdf-control-line aria-pressed:ring-2 aria-pressed:ring-pdf-accent aria-pressed:ring-offset-2 aria-pressed:ring-offset-kumo-base"
            style={{ backgroundColor: color.value }}
          />
        ))}
        <label className="relative flex h-pdf-control items-center gap-2 rounded-pdf-control border border-pdf-control-line px-2.5 has-focus-visible:outline-2 has-focus-visible:outline-pdf-accent">
          {MARKER_COLORS.some((color) => color.value === value) ? null : (
            <span aria-hidden="true" className="size-4 rounded-xs" style={{ backgroundColor: value }} />
          )}
          {t('mark.otherColor')}
          <input
            type="color"
            value={value}
            aria-label={t('mark.otherColor')}
            onChange={(event) => onChange(event.target.value)}
            className="absolute inset-0 size-full cursor-pointer opacity-0"
          />
        </label>
      </span>
    </fieldset>
  );
}

/** The look of the marks `tool` makes next. A change applies at once. */
export function ToolSettings({
  t,
  tool,
  color,
  opacity,
  thickness,
  fontSize,
  shape,
  onColor,
  onOpacity,
  onThickness,
  onFontSize,
  onShape,
  onTool,
}: ToolSettingsProps) {
  const stroke = tool !== 'note' && tool !== 'freetext';
  return (
    <>
      {isMarkup(tool) ? (
        <div className="flex flex-col gap-1.5">
          <span className="font-medium">{t('ann.tool.markupKind')}</span>
          <Segmented
            label={t('ann.tool.markupKind')}
            columns={2}
            options={MARKUP_LOOKS.map(({ value, key }) => ({ value, label: t(key) }))}
            value={tool}
            onChange={onTool}
          />
        </div>
      ) : null}
      {tool === 'shapes' ? (
        <Segmented
          label={t('ann.tool.shape')}
          options={SHAPES.map(({ value, key }) => ({ value, label: t(key) }))}
          value={shape}
          onChange={onShape}
        />
      ) : null}
      {tool === 'highlight' ? <MarkerColors t={t} value={color} onChange={onColor} /> : null}
      <div className="grid grid-cols-2 gap-3">
        {tool === 'highlight' ? null : (
          <ColorField label={t('ann.tool.color')} value={color} onChange={onColor} />
        )}
        {tool === 'freetext' ? (
          <NumberField
            label={t('ann.tool.fontSize')}
            unit={t('unit.pt')}
            min={FONT_SIZE_MIN}
            max={FONT_SIZE_MAX}
            value={fontSize}
            onChange={onFontSize}
          />
        ) : null}
        {stroke ? (
          <NumberField
            label={t('ann.tool.thickness')}
            unit={t('unit.pt')}
            min={THICKNESS_MIN}
            max={THICKNESS_MAX}
            value={thickness}
            onChange={onThickness}
          />
        ) : null}
      </div>
      {stroke ? (
        <SliderField
          label={t('ann.tool.opacity')}
          text={t('ann.tool.opacityValue', { value: Math.round(opacity * 100) })}
          min={OPACITY_MIN}
          max={OPACITY_MAX}
          step={OPACITY_STEP}
          value={opacity}
          onChange={onOpacity}
        />
      ) : null}
    </>
  );
}

/** Where a nudge carries the selection, as the reader sees the page. */
export type NudgeDirection = 'left' | 'up' | 'down' | 'right';

const NUDGES = [
  { direction: 'left', key: 'ann.tool.moveLeft', icon: ArrowLeft },
  { direction: 'up', key: 'ann.tool.moveUp', icon: ArrowUp },
  { direction: 'down', key: 'ann.tool.moveDown', icon: ArrowDown },
  { direction: 'right', key: 'ann.tool.moveRight', icon: ArrowRight },
] as const;

export interface SelectedMarksProps {
  readonly t: Translator;
  /** What is selected: the kind of the one mark, or how many there are. */
  readonly titleKey: MessageKey;
  readonly count: number;
  /** The mark has corner handles on the page. */
  readonly resizable: boolean;
  readonly onRotate: () => void;
  readonly onDelete: () => void;
  readonly onNudge: (direction: NudgeDirection) => void;
}

/** What can be done with the marks selected on the page. */
export function SelectedMarks({
  t,
  titleKey,
  count,
  resizable,
  onRotate,
  onDelete,
  onNudge,
}: SelectedMarksProps) {
  return (
    <section aria-label={t(titleKey, { count })} className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h3 className="font-semibold" aria-live="polite">
          {t(titleKey, { count })}
        </h3>
        <p className="text-kumo-subtle">{t(resizable ? 'mark.selectedHelp' : 'mark.moveHelp')}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="base" icon={ArrowClockwise} onClick={onRotate}>
          {t('ann.tool.rotateSelection')}
        </Button>
        <button
          type="button"
          onClick={onDelete}
          className="flex h-pdf-control items-center gap-2 rounded-pdf-control px-3 font-medium text-kumo-danger hover:bg-kumo-tint"
        >
          <Trash aria-hidden="true" className="size-4" />
          {t('mark.delete')}
        </button>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium">{t('mark.nudge')}</span>
        <fieldset
          aria-label={t('mark.nudge')}
          className="focus-inset flex overflow-hidden rounded-pdf-control border border-pdf-control-line"
        >
          {NUDGES.map(({ direction, key, icon: NudgeIcon }) => (
            <Tooltip key={direction} label={t(key)} side="top">
              <button
                type="button"
                aria-label={t(key)}
                onClick={() => onNudge(direction)}
                className="flex h-pdf-tool w-9.5 items-center justify-center border-s border-kumo-line first:border-s-0 hover:bg-kumo-tint pointer-coarse:w-11"
              >
                <NudgeIcon aria-hidden="true" className="size-4" />
              </button>
            </Tooltip>
          ))}
        </fieldset>
      </div>
    </section>
  );
}

/** What names a control, across the renders that may replace its element. */
const nameOf = (control: Element) => control.getAttribute('aria-label') ?? control.textContent;

/**
 * The controls of the marks, disabled together while an operation on the document runs. A disabled
 * control cannot hold the focus, so the one that had it gets it back afterwards, unless the user has
 * moved on meanwhile.
 */
export function SettingsGroup({
  label,
  disabled,
  children,
}: {
  readonly label: string;
  readonly disabled: boolean;
  readonly children: ReactNode;
}) {
  const group = useRef<HTMLFieldSetElement>(null);
  const focused = useRef<string | null>(null);
  useEffect(() => {
    const name = focused.current;
    if (disabled || name === null) return;
    focused.current = null;
    if (document.activeElement !== document.body) return;
    const controls = (group.current as HTMLFieldSetElement).querySelectorAll<HTMLElement>('button, input');
    [...controls].find((control) => nameOf(control) === name)?.focus();
  }, [disabled]);
  return (
    <fieldset
      ref={group}
      aria-label={label}
      disabled={disabled}
      className="flex flex-col gap-4"
      onFocus={(event: FocusEvent<HTMLFieldSetElement>) => {
        focused.current = nameOf(event.target);
      }}
      onBlur={(event: FocusEvent<HTMLFieldSetElement>) => {
        if (!event.currentTarget.disabled) focused.current = null;
      }}
    >
      {children}
    </fieldset>
  );
}
