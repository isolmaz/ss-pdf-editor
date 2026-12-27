/**
 * The step list (right panel: "History (labelled step list, e.g. “Rotated page 3”)",
 * with live-region announcements).
 *
 * The journal is data, not functions (`pdf-model/journal.ts`): each entry carries
 * an i18n key plus JSON params, so the panel can only render what the entry
 * declared — it cannot invent a sentence, and an untranslated label is a compile
 * error rather than an English string in the panel.
 *
 * The list is a log, not a widget: nothing inside it is focusable, the current
 * position is marked with `aria-current="step"`, and the two controls that do
 * exist (undo/redo) are the only tab stops. The keyboard bindings for those live in
 * the app, which owns the journal.
 */

import { ArrowClockwise, ArrowCounterClockwise, type Icon } from '@phosphor-icons/react';
import type { JournalEntry, JsonValue } from 'pdf-model';
import type { MessageKey, Translator } from 'pdf-shared';
import { Button } from '../components/Button';
import { PanelMessage } from './PanelParts';

export interface HistoryPanelProps {
  readonly t: Translator;
  readonly entries: readonly JournalEntry[];
  /** Entries applied so far; the rest form the redo tail. */
  readonly cursor: number;
  /** How many steps undo and redo can really take; older ones have lost the version they return to. */
  readonly undoable: number;
  readonly redoable: number;
  readonly onUndo: () => void;
  readonly onRedo: () => void;
}

/**
 * `labelParams` arrives as JSON, and the translator takes scalars. Anything that
 * is not a string, number or boolean (a nested payload) is dropped rather than
 * stringified into the sentence: `{count}` reading `[object Object]` would be
 * worse than the placeholder staying visible.
 */
function labelParams(value: JsonValue | undefined): Readonly<Record<string, string>> | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const params: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean') {
      params[key] = String(item);
    }
  }
  return Object.keys(params).length === 0 ? undefined : params;
}

/** What a step did, in the interface language. */
export function stepLabel(t: Translator, entry: JournalEntry): string {
  return t(entry.labelKey as MessageKey, labelParams(entry.labelParams));
}

/**
 * Undo or redo. With no step left it says so with `aria-disabled` and does nothing: `disabled` would
 * take the focus from the reader whose press used the last step up.
 */
function StepButton({
  icon,
  steps,
  onStep,
  children,
}: {
  readonly icon: Icon;
  readonly steps: number;
  readonly onStep: () => void;
  readonly children: string;
}) {
  return (
    <Button
      variant="outline"
      icon={icon}
      aria-disabled={steps === 0}
      onClick={steps === 0 ? undefined : onStep}
      className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
    >
      {children}
    </Button>
  );
}

export function HistoryPanel({ t, entries, cursor, undoable, redoable, onUndo, onRedo }: HistoryPanelProps) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-1 border-b border-kumo-line px-2 py-1.5">
        <StepButton icon={ArrowCounterClockwise} steps={undoable} onStep={onUndo}>
          {t('op.undo')}
        </StepButton>
        <StepButton icon={ArrowClockwise} steps={redoable} onStep={onRedo}>
          {t('op.redo')}
        </StepButton>
      </div>

      <p className="shrink-0 px-2 py-1 text-xs tabular-nums text-kumo-subtle">
        {t('panel.history.undoable', { count: undoable })}
        {' · '}
        {t('panel.history.redoable', { count: redoable })}
      </p>

      {entries.length === 0 ? (
        <PanelMessage text={t('panel.history.empty')} />
      ) : (
        <ol className="min-h-0 flex-1 overflow-y-auto p-1" aria-label={t('panel.history')}>
          {entries.map((entry, index) => {
            const applied = index < cursor;
            return (
              <li
                key={entry.id}
                // `step` is the ARIA token for "where we are in a sequence", which is
                // exactly what the journal cursor means.
                aria-current={index === cursor - 1 ? 'step' : undefined}
                className="flex items-baseline gap-1.5 rounded-sm px-1.5 py-1"
              >
                <span className="shrink-0 text-xs tabular-nums text-kumo-subtle">{index + 1}</span>
                {/* Not truncated: the label *is* the record of what happened, and a
                    clipped sentence ("Rotated page …") is a hidden fact. */}
                <span
                  className={`min-w-0 flex-1 break-words text-xs ${
                    applied ? 'text-kumo-default' : 'text-kumo-subtle'
                  }`}
                >
                  {stepLabel(t, entry)}
                </span>
                {index < cursor - undoable ? (
                  <span className="shrink-0 text-xs text-kumo-subtle">{t('panel.history.final')}</span>
                ) : null}
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
