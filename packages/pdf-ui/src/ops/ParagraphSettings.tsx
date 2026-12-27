/** The settings of the paragraph being typed in, for the right panel and the sheet of a narrow window. */

import {
  TextAlignCenter,
  TextAlignJustify,
  TextAlignLeft,
  TextAlignRight,
  Trash,
} from '@phosphor-icons/react';
import type { MessageKey, Translator } from 'pdf-shared';
import type { TextAlign } from 'pdf-text-engine';
import { Button } from '../components/Button';
import { PanelBody, PanelFoot } from '../components/PanelSurface';
import { CheckField, ColorField, FIELD_CLASS, Field, NumberField, Segmented } from '../tools/SettingControls';
import type { TextDraft, TextEditTarget, TextFontChoice } from './text-edit';

const FONTS = [
  { value: 'auto', key: 'textedit.font.auto' },
  { value: 'noto-sans', key: 'textedit.font.notoSans' },
  { value: 'noto-sans-semibold', key: 'textedit.font.notoSansSemibold' },
] as const satisfies readonly { readonly value: TextFontChoice; readonly key: MessageKey }[];

const ALIGNMENTS = [
  { value: 'left', key: 'textedit.align.left', icon: TextAlignLeft },
  { value: 'center', key: 'textedit.align.center', icon: TextAlignCenter },
  { value: 'right', key: 'textedit.align.right', icon: TextAlignRight },
  { value: 'justify', key: 'textedit.align.justify', icon: TextAlignJustify },
] as const satisfies readonly {
  readonly value: TextAlign;
  readonly key: MessageKey;
  readonly icon: unknown;
}[];

export interface ParagraphSettingsProps {
  readonly t: Translator;
  readonly target: TextEditTarget;
  readonly draft: TextDraft;
  /** The text is being written to the file. */
  readonly busy: boolean;
  /** Brings back the text that was left without being applied; absent when there is none. */
  readonly onRestore?: (() => void) | undefined;
  readonly onChange: (change: Partial<TextDraft>) => void;
  readonly onDelete: () => void;
  readonly onCancel: () => void;
  readonly onApply: () => void;
}

export function ParagraphSettings({
  t,
  target,
  draft,
  busy,
  onRestore,
  onChange,
  onDelete,
  onCancel,
  onApply,
}: ParagraphSettingsProps) {
  const own = target.block.style;
  /** The paragraph's own size when the field is back on it: the file's number is finer than the field's. */
  const exact = (value: number, original: number) =>
    value === Math.round(original * 100) / 100 ? original : value;
  return (
    <>
      <PanelBody>
        <p className="text-kumo-subtle">{t('text.help')}</p>
        {/* Every face the writer embeds is upright. */}
        {own.italic ? <p className="text-kumo-subtle">{t('text.uprightAfter')}</p> : null}
        {onRestore === undefined ? null : (
          <div className="flex items-center justify-between gap-2">
            <p>{t('text.discarded')}</p>
            <Button variant="outline" size="base" disabled={busy} onClick={onRestore}>
              {t('text.restore')}
            </Button>
          </div>
        )}
        <fieldset disabled={busy} aria-label={t('text.title')} className="flex flex-col gap-4">
          <Field label={t('textedit.field.font')}>
            <select
              value={draft.font}
              aria-label={t('textedit.field.font')}
              onChange={(event) => onChange({ font: event.target.value as TextFontChoice })}
              className={FIELD_CLASS}
            >
              {FONTS.map(({ value, key }) => (
                <option key={value} value={value}>
                  {t(key)}
                </option>
              ))}
            </select>
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <NumberField
              label={t('textedit.field.fontSize')}
              unit={t('textedit.unit.pt')}
              value={draft.fontSize}
              min={4}
              max={200}
              decimals={2}
              onChange={(value) => onChange({ fontSize: exact(value, own.fontSize) })}
            />
            <NumberField
              label={t('textedit.field.leading')}
              unit={t('textedit.unit.pt')}
              value={draft.leading}
              min={4}
              max={400}
              decimals={2}
              onChange={(value) => onChange({ leading: exact(value, own.leading) })}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <span className="font-medium">{t('textedit.field.align')}</span>
            <Segmented
              label={t('textedit.field.align')}
              iconsOnly
              options={ALIGNMENTS.map(({ value, key, icon }) => ({ value, label: t(key), icon }))}
              value={draft.align}
              onChange={(align) => onChange({ align })}
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <ColorField
              label={t('textedit.field.color')}
              value={draft.color}
              onChange={(color) => onChange({ color })}
            />
          </div>
          <CheckField
            label={t('text.hyphenate')}
            checked={draft.hyphenate}
            onChange={(hyphenate) => onChange({ hyphenate })}
          />
          <button
            type="button"
            onClick={onDelete}
            className="flex h-pdf-control items-center gap-2 self-start rounded-pdf-control px-1 font-medium text-kumo-danger hover:bg-kumo-tint"
          >
            <Trash aria-hidden="true" className="size-4" />
            {t('text.delete')}
          </button>
        </fieldset>
      </PanelBody>
      <PanelFoot>
        <Button variant="ghost" size="base" disabled={busy} onClick={onCancel}>
          {t('op.cancel')}
        </Button>
        <Button variant="outline" size="base" aria-busy={busy} disabled={busy} onClick={onApply}>
          {t('op.apply')}
        </Button>
      </PanelFoot>
    </>
  );
}
