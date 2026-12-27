/**
 * The marked areas that wait to be erased: how many there are, where they are, how images under them
 * and the document's information are treated, and the one button that erases. Marking changes nothing
 * in the document, and the panel says so.
 */

import { X } from '@phosphor-icons/react';
import type { MessageKey, Translator } from 'pdf-shared';
import { useId } from 'react';
import { Button } from '../components/Button';
import { PanelBody, PanelFoot } from '../components/PanelSurface';
import { CheckField, FIELD_CLASS, Field } from '../tools/SettingControls';

export interface RedactionMark {
  readonly id: string;
  /** 0-based page the mark is drawn on; the list shows it 1-based, like every page number in the product. */
  readonly pageIndex: number;
  /** The words under the mark, when they are known. */
  readonly words?: string | undefined;
}

/** How a redaction treats what is beside the words: the values of the operation's fields (`ops/redact.ts`). */
export interface RedactionChoices {
  /** What happens to an image under a mark. */
  readonly imageMethod: string;
  /** What else is removed from the document: `info`, `attachments`. */
  readonly clean: readonly string[];
}

export interface RedactionPanelProps {
  readonly t: Translator;
  readonly marks: readonly RedactionMark[];
  /** The choices made for this document; the caller keeps them, so they outlive the panel. */
  readonly choices: RedactionChoices;
  readonly onChoicesChange: (choices: RedactionChoices) => void;
  /** The document can be changed now. */
  readonly canEdit: boolean;
  readonly onRemove: (id: string) => void;
  readonly onClear: () => void;
  readonly onGoToPage: (pageIndex: number) => void;
  /** Erase the marked content the way the choices say. */
  readonly onApply: () => void;
}

/** As many words as a row can show. */
const FIRST_WORDS = 28;

const IMAGE_CHOICES: readonly { readonly value: string; readonly key: MessageKey }[] = [
  { value: 'pixels', key: 'redact.imageMethod.pixels' },
  { value: 'remove', key: 'redact.imageMethod.remove' },
  { value: 'none', key: 'redact.imageMethod.none' },
];

/** What a redaction can remove besides the marked areas, in the order the operation names it. */
const CLEAN_PARTS = ['info', 'attachments'];

export function RedactionPanel({
  t,
  marks,
  choices,
  onChoicesChange,
  canEdit,
  onRemove,
  onClear,
  onGoToPage,
  onApply,
}: RedactionPanelProps) {
  const countId = useId();
  const cleans = (part: string) => ({
    checked: choices.clean.includes(part),
    onChange: (on: boolean) =>
      onChoicesChange({
        ...choices,
        clean: CLEAN_PARTS.filter((item) => (item === part ? on : choices.clean.includes(item))),
      }),
  });
  const nameOf = (mark: RedactionMark) => {
    const page = mark.pageIndex + 1;
    if (mark.words === undefined || mark.words === '') return t('redact.row', { page });
    const text =
      mark.words.length > FIRST_WORDS ? `${mark.words.slice(0, FIRST_WORDS).trimEnd()}…` : mark.words;
    return t('redact.rowText', { page, text });
  };
  return (
    <>
      <PanelBody>
        <p className="text-kumo-subtle">{t(marks.length === 0 ? 'redact.marks.empty' : 'redact.help')}</p>
        {marks.length === 0 ? null : (
          <div className="flex flex-col">
            <div className="flex items-center justify-between gap-2 border-b border-kumo-line pb-1">
              <h3 id={countId} aria-live="polite" className="font-semibold">
                {t('redact.count', { count: marks.length })}
              </h3>
              <Button variant="ghost" size="base" disabled={!canEdit} onClick={onClear}>
                {t('redact.clearAll')}
              </Button>
            </div>
            <ul aria-labelledby={countId}>
              {marks.map((mark) => (
                <li key={mark.id} className="flex items-center gap-1 border-b border-kumo-line py-1">
                  <button
                    type="button"
                    onClick={() => onGoToPage(mark.pageIndex)}
                    className="min-h-7 min-w-0 flex-1 truncate rounded-pdf-control text-start hover:underline pointer-coarse:min-h-11"
                  >
                    {nameOf(mark)}
                  </button>
                  <button
                    type="button"
                    disabled={!canEdit}
                    // Named by the mark it removes: with several rows on screen the bare action
                    // would be the same name five times.
                    aria-label={`${t('redact.removeMark')}: ${nameOf(mark)}`}
                    onClick={() => onRemove(mark.id)}
                    className="flex size-7 shrink-0 items-center justify-center rounded-pdf-control hover:bg-kumo-tint pointer-coarse:size-11"
                  >
                    <X aria-hidden="true" className="size-4" />
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        <Field label={t('redact.images')}>
          <select
            value={choices.imageMethod}
            aria-label={t('redact.images')}
            onChange={(event) => onChoicesChange({ ...choices, imageMethod: event.target.value })}
            className={FIELD_CLASS}
          >
            {IMAGE_CHOICES.map(({ value, key }) => (
              <option key={value} value={value}>
                {t(key)}
              </option>
            ))}
          </select>
        </Field>
        <div className="flex flex-col gap-2">
          <CheckField label={t('redact.alsoInfo')} {...cleans('info')} />
          <CheckField label={t('redact.alsoAttachments')} {...cleans('attachments')} />
        </div>
      </PanelBody>
      <PanelFoot>
        <Button
          variant="secondary-destructive"
          size="base"
          disabled={!canEdit || marks.length === 0}
          onClick={onApply}
        >
          {t('tool.redact.apply')}
        </Button>
      </PanelFoot>
    </>
  );
}
