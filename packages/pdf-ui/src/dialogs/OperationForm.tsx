/**
 * One operation's settings, run and result — the whole of what a capability shows,
 * **whichever surface hosts it**.
 *
 * Both hosts — the modal dialog and the right panel — render this component, so a capability behaves the same way in both (destructive confirmation,
 * cancelled state, diagnostic), down to the button labels.
 *
 * Decisions worth naming:
 *
 *  - **A destructive spec asks twice.** The second step is a
 *    `role="alert"` sentence with the way out focused first: a keyboard user who
 *    confirms by muscle memory must not land on irreversible content loss.
 *  - **The confirm button is disabled while the fields are wrong.** `fieldErrors`
 *    is the same function the field list renders from, so an unparsable page range
 *    cannot be submitted by any route.
 *  - **A clean result is delivered at once.** The document keeps an undo step for what a
 *    run applies, so a report screen in front of that step is a second button and nothing
 *    more. `resultNeedsReview` (`review.ts`) says which results must still be read first —
 *    anything lost, warned about or approximated — and for those the form shows the
 *    report and waits for the one decision it asks for; "close" discards.
 *  - **A delivery the host did not take falls back to the review.** `onResult` resolves when
 *    the host is done; a form that is still mounted then (another operation held the
 *    document, the write failed) shows the report and its button, so the result is not lost.
 *  - **A refusal goes to the field it is about.** The field is marked wrong, says why and takes
 *    the focus, and the alert is scrolled into view: it lies below a list that can be long.
 *  - **The review's button takes only a press made on it.** It lies where the running form had
 *    Cancel, so a press that waited behind the engine must not become "apply".
 */

import type { OperationProgress } from 'pdf-core';
import { failureLine, type Translator } from 'pdf-shared';
import {
  type MouseEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Button } from '../components/Button';
import { ProgressView, useLasting } from '../components/ProgressView';
import { FieldList, fieldErrors, initialParams } from './fields';
import { OperationReportPanel } from './ReportPanel';
import { resultNeedsReview } from './review';
import {
  type DialogParams,
  type FieldValue,
  type OperationDialogSpec,
  type OpRunResult,
  RESULT_ACTIONS,
} from './types';
import { type OperationFailure, type OperationRunContext, useOperationRun } from './useOperationRun';

/** Work of a form that is under way, for a host that shows it when the form is out of sight. */
export interface FormRun {
  readonly progress: OperationProgress | null;
  readonly stopping: boolean;
  /** `null` once the result is being delivered. */
  readonly stop: (() => void) | null;
}

export interface OperationFormProps {
  readonly t: Translator;
  readonly spec: OperationDialogSpec;
  /**
   * The run input: bytes, document facts, the translator and whatever the tool
   * laid on the page. Deliberately the *run* context — without `signal` and
   * `onProgress`, which the run hook creates and owns — so the form forwards the whole
   * object. A hand-written field list here would drop fields such as `redactions`.
   */
  readonly context: OperationRunContext;
  /** Leaves without applying anything. A running form has no such way out: it offers Stop. */
  readonly onClose: () => void;
  /**
   * Performs `spec.resultKind` with the produced files; the host owns the meaning. It
   * returns when the delivery is over: a host that took the result has closed the form by
   * then, and a rejection is shown over the review, which stays for another try.
   */
  readonly onResult: (result: OpRunResult) => void | Promise<void>;
  /** The host's own title and description elements (the modal's are its accessible name). */
  readonly renderTitle: (text: string) => ReactNode;
  readonly renderIntro: (text: string) => ReactNode;
  /** What the user had set when the form was last open: those fields open on it. */
  readonly typed?: DialogParams | undefined;
  /** Told each field the user sets, for a host that opens the form on it again. */
  readonly onTyped?: (id: string, value: FieldValue) => void;
  /** Told how a run stands whenever that changes, and `null` when it is over. */
  readonly onRunChange?: (run: FormRun | null) => void;
  /** Beside the page: the head is the host's, one solid button on the screen is the download. */
  readonly inPanel?: boolean;
  /**
   * Run at once with the values the opener chose, and hand the result over without asking again: the
   * opener said what it does. The fields appear only if the run fails.
   */
  readonly startNow?: boolean;
  /** Shown below the fields. */
  readonly after?: ReactNode;
  /** The form went away with a run in flight or a result nobody had decided about: both are gone. */
  readonly onDropped?: () => void;
}

/**
 * The values the opener and the context decide for the fields, over the spec's own defaults:
 * what the spec seeds from the context, then the opener's presets.
 */
function contextValues(spec: OperationDialogSpec, context: OperationRunContext): DialogParams {
  const values: Record<string, FieldValue> = {};
  // A scope that defaults to the selection would open on its own error when nothing is
  // selected (the Page menu runs with no selection); the page on screen is the same
  // fallback the page actions use.
  for (const field of spec.fields) {
    if (field.kind === 'pageScope' && field.default === 'selection') {
      values[field.id] = context.selectedPages.length === 0 ? 'current' : 'selection';
    }
  }
  return { ...values, ...(spec.initialValues?.(context) ?? {}), ...(context.presets ?? {}) };
}

/**
 * What of `typed` still applies. A value the opener chose for this opening is newer, and an option
 * the document no longer offers cannot be chosen.
 */
function restorable(
  spec: OperationDialogSpec,
  context: OperationRunContext,
  typed: DialogParams | undefined,
): DialogParams {
  if (typed === undefined) return {};
  const kept = spec.fields.filter((field) => {
    const value = typed[field.id];
    if (value === undefined || (context.presets?.[field.id] ?? '') !== '') return false;
    return field.kind !== 'choice' || field.options(context).some((option) => option.value === value);
  });
  return Object.fromEntries(kept.map((field) => [field.id, typed[field.id] as FieldValue]));
}

export function OperationForm({
  t,
  spec,
  context,
  onClose,
  onResult,
  renderTitle,
  renderIntro,
  typed,
  onTyped,
  onRunChange,
  onDropped,
  inPanel = false,
  startNow = false,
  after,
}: OperationFormProps) {
  const seeded = useMemo(() => contextValues(spec, context), [spec, context]);
  const [restored] = useState(() => restorable(spec, context, typed));
  const [values, setValues] = useState<DialogParams>(() => ({
    ...initialParams(spec.fields),
    ...seeded,
    ...restored,
  }));
  /** The fields the user has changed: the context no longer decides what they hold. */
  const [touched, setTouched] = useState<ReadonlySet<string>>(() => new Set(Object.keys(restored)));
  const [seen, setSeen] = useState(seeded);
  // The form stays open while the reader moves on (another page, another selection, another
  // preset): a field the user has not touched follows what it was seeded from.
  if (seeded !== seen) {
    setSeen(seeded);
    const moved = Object.entries(seeded).filter(
      ([id, value]) => !touched.has(id) && !Object.is(seen[id], value),
    );
    if (moved.length > 0) setValues((previous) => ({ ...previous, ...Object.fromEntries(moved) }));
  }

  /**
   * Options for the `choice` fields, resolved from the context. A
   * document-derived list (the images of the open file) is read at open time, never
   * while the form is up: a list that could shift under the user would let them pick a
   * target the run no longer finds.
   */
  const choices = useMemo(() => {
    const resolved: Record<string, readonly { readonly value: string; readonly label: string }[]> = {};
    for (const field of spec.fields) {
      if (field.kind !== 'choice') continue;
      resolved[field.id] = field.options(context);
    }
    return resolved;
  }, [context, spec.fields]);
  const [confirming, setConfirming] = useState(false);
  const { status, progress, result, error, run, cancel } = useOperationRun();
  const footerRef = useRef<HTMLDivElement | null>(null);
  const alertRef = useRef<HTMLDivElement | null>(null);
  const runRef = useRef<HTMLDivElement | null>(null);
  /** The failure whose field the user has changed since: that field is no longer marked. */
  const [answered, setAnswered] = useState<OperationFailure | null>(null);
  const refusal = useMemo(
    () =>
      error === null || error.field === null || error === answered
        ? undefined
        : { field: error.field, message: error.message },
    [error, answered],
  );
  /** The host ended its delivery and this form is still on screen: the result was not taken. */
  const [undelivered, setUndelivered] = useState(false);
  const deliveredRef = useRef<OpRunResult | null>(null);
  /** Why the host could not take the result, as one line. */
  const [deliveryError, setDeliveryError] = useState<string | null>(null);

  const stopping = status === 'stopping';
  const running = status === 'running' || stopping;
  /** The fields give way to the progress only when the run turns out to take a while. */
  const showsProgress = useLasting(running);
  const done = status === 'done' && result !== null;
  const reviewing =
    done && result.unchanged === undefined && (undelivered || (!startNow && resultNeedsReview(result)));
  const delivering = done && result.unchanged === undefined && !reviewing;
  const invalid =
    Object.keys(fieldErrors(t, spec.fields, values, context.pageCount, context.selectedPages.length)).length >
    0;

  const active = running || delivering;
  useEffect(() => {
    onRunChange?.(active ? { progress, stopping, stop: running ? cancel : null } : null);
  }, [onRunChange, active, progress, stopping, running, cancel]);
  useEffect(() => () => onRunChange?.(null), [onRunChange]);

  /** There is a run, or a result under review, that leaving the form would lose. */
  const undecidedRef = useRef(false);
  /** When the review came on screen, on the clock events are stamped with. */
  const reviewShownRef = useRef(0);
  useLayoutEffect(() => {
    undecidedRef.current = running || (reviewing && result.files.length > 0);
    if (reviewing) reviewShownRef.current = performance.now();
  }, [running, reviewing, result]);
  const droppedRef = useRef(onDropped);
  useEffect(() => {
    droppedRef.current = onDropped;
  }, [onDropped]);
  useEffect(
    () => () => {
      if (undecidedRef.current) droppedRef.current?.();
    },
    [],
  );

  useEffect(() => {
    if (!delivering || deliveredRef.current === result) return;
    deliveredRef.current = result;
    void Promise.resolve(onResult(result))
      .catch((cause: unknown) => setDeliveryError(failureLine(cause, t)))
      .then(() => setUndelivered(true));
  }, [delivering, result, onResult, t]);

  useEffect(() => {
    if (error !== null) alertRef.current?.scrollIntoView({ block: 'nearest' });
  }, [error]);

  // The button that started the run gives way to the one that stops it.
  useEffect(() => {
    if (showsProgress && document.activeElement === document.body) {
      runRef.current?.querySelector('button')?.focus();
    }
  }, [showsProgress]);

  // The destructive step is the only other place the form moves focus on its own: the
  // consequence has just been announced, and the next Enter must not be the one that
  // deletes content. The footer's first button is the way out in both steps.
  useEffect(() => {
    if (!confirming) return;
    footerRef.current?.querySelector('button')?.focus();
  }, [confirming]);

  const start = useCallback(() => {
    setConfirming(false);
    run(spec, values, context);
  }, [context, run, spec, values]);

  const startedRef = useRef(false);
  useEffect(() => {
    if (!startNow || startedRef.current) return;
    startedRef.current = true;
    start();
  }, [startNow, start]);

  const change = useCallback(
    (id: string, value: FieldValue) => {
      setValues((previous) => ({ ...previous, [id]: value }));
      setTouched((previous) => new Set(previous).add(id));
      onTyped?.(id, value);
      if (id === error?.field) setAnswered(error);
    },
    [error, onTyped],
  );

  const close = () => {
    undecidedRef.current = false;
    onClose();
  };

  const applyReviewed = (event: MouseEvent, reviewed: OpRunResult) => {
    if (event.timeStamp < reviewShownRef.current) return;
    undecidedRef.current = false;
    setDeliveryError(null);
    void Promise.resolve(onResult(reviewed))
      .catch((cause: unknown) => setDeliveryError(failureLine(cause, t)))
      .then(() => {
        undecidedRef.current = true;
      });
  };

  const inset = inPanel ? 'px-4' : 'pe-1';
  const foot = `flex shrink-0 items-center justify-end gap-2 border-t border-kumo-line ${inPanel ? 'px-4 py-3' : 'pt-3'}`;

  if (done && result.unchanged !== undefined) {
    return (
      <div
        role="status"
        className={`flex min-h-0 flex-1 flex-col items-start gap-3 overflow-y-auto pb-4 ${inset}`}
      >
        {renderTitle(t(spec.titleKey))}
        {spec.introKey === undefined ? null : renderIntro(t(spec.introKey))}
        <p className="font-semibold">{t(result.unchanged)}</p>
        <p>{t('ocr.unchanged')}</p>
        <Button variant="outline" size="base" onClick={close}>
          {t('op.close')}
        </Button>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className={`flex shrink-0 flex-col gap-2 ${inset}`}>
        {renderTitle(t(spec.titleKey))}
        {spec.introKey === undefined || done ? null : renderIntro(t(spec.introKey))}
      </div>

      {delivering ? (
        <p role="status" aria-live="polite" className={`text-xs text-kumo-subtle ${inset}`}>
          {t('op.running')}
        </p>
      ) : reviewing ? (
        <>
          <div className={`min-h-0 flex-1 overflow-y-auto ${inset}`}>
            <OperationReportPanel t={t} report={result.report} title={t('dialog.review')} />
          </div>
          {deliveryError === null ? null : (
            <p role="alert" className={`shrink-0 text-xs text-kumo-danger ${inset}`}>
              {deliveryError}
            </p>
          )}
          <div className={foot}>
            <Button variant={inPanel ? 'ghost' : 'outline'} size="base" onClick={close}>
              {t('op.close')}
            </Button>
            {result.files.length === 0 ? null : (
              <Button
                variant={inPanel ? 'outline' : 'primary'}
                size="base"
                onClick={(event) => applyReviewed(event, result)}
              >
                {t(RESULT_ACTIONS[result.deliver ?? spec.resultKind])}
              </Button>
            )}
          </div>
        </>
      ) : (
        <>
          <div
            className={`flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto ${inPanel ? 'pb-4' : ''} ${inset}`}
          >
            {showsProgress ? (
              <div ref={runRef}>
                <ProgressView t={t} progress={progress} stopping={stopping} onStop={cancel} />
              </div>
            ) : (
              // The form stays mounted through failure and cancellation: the fields
              // are the retry, so the button that just failed runs again once the
              // values are adjusted.
              <div inert={running} className="flex flex-col gap-3">
                <FieldList
                  t={t}
                  fields={spec.fields}
                  values={values}
                  onChange={change}
                  choices={choices}
                  pageCount={context.pageCount}
                  currentPage={context.currentPage}
                  selectedCount={context.selectedPages.length}
                  refusal={refusal}
                />
              </div>
            )}

            {error === null ? null : (
              <div
                ref={alertRef}
                role="alert"
                className="flex flex-col gap-0.5 rounded-sm border border-kumo-line bg-kumo-tint px-2 py-1.5"
              >
                <p className="text-xs text-kumo-danger">{error.message}</p>
                <p className="text-xs text-kumo-subtle">{error.hint}</p>
                {error.diagnostic === null ? null : (
                  <p
                    data-dialog-diagnostic={error.diagnostic}
                    title={error.diagnostic}
                    className="max-w-[60ch] break-words text-xs text-kumo-subtle/70"
                  />
                )}
              </div>
            )}

            {confirming ? (
              <p
                role="alert"
                className="rounded-sm border border-kumo-line bg-kumo-tint px-2 py-1.5 text-xs text-kumo-strong"
              >
                {t('op.result.confirmDestructive')}
              </p>
            ) : null}
            {after}
          </div>

          {status === 'cancelled' ? (
            // Below the fields, which scroll: a long form would hide it.
            <p role="status" className={`shrink-0 text-xs text-kumo-subtle ${inset}`}>
              {t('progress.stopped')}
            </p>
          ) : null}

          {showsProgress ? null : (
            <div ref={footerRef} className={foot}>
              <Button variant={inPanel ? 'ghost' : 'outline'} size="base" onClick={running ? cancel : close}>
                {t('op.cancel')}
              </Button>
              {confirming ? (
                <Button variant="destructive" size="base" onClick={start}>
                  {t('dialog.confirm.continue')}
                </Button>
              ) : (
                <Button
                  // Two steps, two weights of danger: the first click only asks the
                  // question, the second one answers it.
                  variant={
                    spec.destructive === true ? 'secondary-destructive' : inPanel ? 'outline' : 'primary'
                  }
                  size="base"
                  disabled={invalid}
                  aria-busy={running}
                  onClick={() => {
                    if (spec.destructive === true) setConfirming(true);
                    else start();
                  }}
                >
                  {t(spec.confirmKey)}
                </Button>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
