import { Checkbox } from '@cloudflare/kumo/components/checkbox';
import { Input } from '@cloudflare/kumo/components/input';
import { Radio } from '@cloudflare/kumo/components/radio';
import { Select } from '@cloudflare/kumo/components/select';
import type { PrintDuplex, PrintImpositionOptions } from 'pdf-core';
import { failureLine, type Translator } from 'pdf-shared';
import { useEffect, useRef, useState } from 'react';
import { Button } from '../components/Button';
import { DialogFrame } from '../components/DialogFrame';
import type { ViewerApi } from '../viewer/PdfViewerPane';
import type { WorkingBytesReader } from '../viewer/workingPages';
import { parsePageRange } from './pageRange';
import { currentViewPages, resolvePrintSource } from './printSource';
import { type PrintFailure, type PrintProducedFile, type PrintScale, usePrinting } from './usePrinting';

/**
 * The print dialog: two actions over one set of choices.
 *
 *  - **Print** prepares the selected pages and hands them to the browser's own print dialog. It
 *    prints what the viewer shows, one page per sheet, so of the choices it reads the range and
 *    the scale only.
 *  - **Make print PDF** runs `buildPrintDocument` over the same pages and hands the imposed bytes to
 *    `onProduced`, which the shell opens in a new tab: N-up, a saddle-stitch signature, duplex sides
 *    and margins happen there, because no browser print dialog can express them.
 *
 * The shell mounts it with the viewer API and its own notice setter, so the dialog never reaches
 * into the shell's state (`PrintDialogProps`).
 */

export interface PrintDialogProps {
  /** The interface language's translator: the dialog's words follow the shell's locale. */
  readonly t: Translator;
  readonly viewer: ViewerApi | null;
  /**
   * The open document with its unsaved marks written in — the shell's route to the working
   * bytes (the one a Save and every read-only panel read). Both actions print this, not the
   * viewer's engine document, which has none of the marks the reader has not saved.
   */
  readonly read: WorkingBytesReader;
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onNotice?: (message: string) => void;
  /**
   * The produced imposition, for the caller to open or keep. Absent means the
   * shell offers no place to put it, and the action is then not shown at all
   * rather than producing bytes nobody can reach.
   */
  readonly onProduced?: (file: PrintProducedFile) => void;
}

type RangeChoice = 'all' | 'current' | 'custom';

/** Cells per side, as the operation's own union. */
const PER_SHEET_CHOICES: readonly PrintImpositionOptions['perSheet'][] = [1, 2, 4, 6, 8, 9, 16];

const ACTION = 'h-pdf-control px-4 text-sm';
const FIELD = 'h-pdf-control w-full text-sm';

/**
 * The sentence for a job that stopped: the page that could not be drawn, or the engine's own
 * sentence and hint when the document itself could not be read (`pdf-shared/errors.ts`).
 */
function failureSentence(t: Translator, failure: PrintFailure): string {
  if (failure.kind === 'page') return t('print.pageFailed', { page: failure.page });
  return failureLine(failure.error, t);
}

export function PrintDialog({ t, viewer, read, open, onClose, onNotice, onProduced }: PrintDialogProps) {
  const [range, setRange] = useState<RangeChoice>('all');
  const [scale, setScale] = useState<PrintScale>('fit');
  const rangeField = useRef<HTMLInputElement>(null);
  // Whoever chooses a range types it next; the field is off until then.
  useEffect(() => {
    if (range === 'custom') rangeField.current?.focus();
  }, [range]);
  const [rangeText, setRangeText] = useState('');
  const [rangeError, setRangeError] = useState<string | null>(null);
  const [perSheet, setPerSheet] = useState<PrintImpositionOptions['perSheet']>(1);
  const [booklet, setBooklet] = useState(false);
  const [duplex, setDuplex] = useState<PrintDuplex>('simplex');
  const [marginMm, setMarginMm] = useState(0);
  const [produceError, setProduceError] = useState<string | null>(null);
  // A folded sheet carries pages on both sides, so a booklet cannot be single-sided. The short
  // edge gives the usual one: two pages side by side on a landscape sheet.
  const sides: PrintDuplex = booklet && duplex === 'simplex' ? 'short-edge' : duplex;
  const printing = usePrinting(viewer, {
    read,
    onFinished: onClose,
    onReduced: (pages) => onNotice?.(t('print.reduced', { pages: pages.join(', ') })),
  });

  const source = resolvePrintSource(viewer);
  const busy = printing.phase === 'preparing' || printing.phase === 'producing';
  const failureText = printing.failure === null ? null : failureSentence(t, printing.failure);
  const message = rangeError ?? failureText;
  // A refused imposition (an impossible combination, an over-limit count) is the
  // one failure the produced file can report: the dialog shows its own sentence
  // and hint instead of a generic line.
  const errorText = message ?? produceError;

  // A failed rasterisation is the one error that arrives after the click: the
  // shell's status line carries it past closing the dialog.
  useEffect(() => {
    if (failureText !== null) onNotice?.(failureText);
  }, [failureText, onNotice]);

  /** The sentence is below the choices, which can be longer than the window. */
  const alertRef = useRef<HTMLParagraphElement | null>(null);
  useEffect(() => {
    if (errorText !== null) alertRef.current?.scrollIntoView({ block: 'nearest' });
  }, [errorText]);

  /** The pages the choices select, 1-based ascending, or `null` with the reason shown. */
  const selectedPages = (): readonly number[] | null => {
    if (source === null) return null;
    const pageCount = source.pageCount;

    let pages: readonly number[];
    if (range === 'all') {
      pages = Array.from({ length: pageCount }, (_unused, index) => index + 1);
    } else if (range === 'current') {
      pages = currentViewPages();
    } else {
      const parsed = parsePageRange(rangeText, pageCount);
      if (!parsed.ok) {
        const text =
          parsed.reason === 'invalid'
            ? t('print.invalidRange', { value: parsed.value })
            : t('print.emptyRange');
        setRangeError(text);
        onNotice?.(text);
        return null;
      }
      pages = parsed.pages;
    }

    if (pages.length === 0) {
      const text = t('print.emptyRange');
      setRangeError(text);
      onNotice?.(text);
      return null;
    }
    setRangeError(null);
    return pages;
  };

  /** The choices as one request — what both actions read. */
  const request = (pages: readonly number[]) => ({
    pages,
    scale,
    // A signature is four pages per sheet by definition, so the choice above it
    // cannot contradict it (the core refuses anything else).
    perSheet: booklet ? (4 as const) : perSheet,
    booklet,
    duplex: sides,
    marginMm,
  });

  const startPrint = () => {
    if (busy) return;
    const pages = selectedPages();
    if (pages === null) return;
    printing.start(request(pages));
  };

  const startProduce = async (deliver: (file: PrintProducedFile) => void) => {
    const pages = selectedPages();
    if (pages === null) return;
    setProduceError(null);
    try {
      const bytes = await printing.produce(request(pages));
      if (bytes === null) return;
      deliver({ name: t('print.fileName'), bytes });
      onNotice?.(t('print.produced', { name: t('print.fileName') }));
    } catch (error) {
      // The engine's own sentence and hint (`pdf-shared/errors.ts`): a refused
      // combination states exactly which value is wrong.
      const text = failureLine(error, t);
      setProduceError(text);
      onNotice?.(text);
    }
  };

  if (!open) return null;
  return (
    <DialogFrame
      t={t}
      title={t('print.start')}
      // A half-prepared job has nothing to print; Cancel is what stops it.
      locked={busy}
      onClose={onClose}
      foot={
        <>
          <Button
            variant="ghost"
            className={ACTION}
            onClick={() => {
              printing.cancel();
              onClose();
            }}
          >
            {t('print.cancel')}
          </Button>
          {onProduced === undefined ? null : (
            <Button
              variant="outline"
              className={ACTION}
              // Without the engine document there are no bytes to impose, and a
              // job already in flight must not be started twice.
              disabled={busy || source === null}
              onClick={() => void startProduce(onProduced)}
            >
              {t('print.produce')}
            </Button>
          )}
          <Button
            variant="primary"
            className={ACTION}
            // Without the engine document there is nothing to rasterise — the same
            // reason a job in flight cannot be started twice.
            disabled={busy || source === null}
            onClick={startPrint}
          >
            {t('print.start')}
          </Button>
        </>
      }
    >
      <div className="grid gap-x-8 gap-y-6 phone:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-6">
          <div className="flex flex-col gap-3">
            <Radio.Group<RangeChoice>
              legend={t('print.range')}
              value={range}
              onValueChange={(value) => {
                setRange(value);
                setRangeError(null);
              }}
            >
              <Radio.Item label={t('print.rangeAll')} value="all" />
              <Radio.Item label={t('print.rangeCurrent')} value="current" />
              <Radio.Item label={t('print.rangeCustom')} value="custom" />
            </Radio.Group>
            <Input
              ref={rangeField}
              value={rangeText}
              disabled={range !== 'custom'}
              aria-label={t('print.range')}
              placeholder={t('print.rangePlaceholder')}
              className={FIELD}
              onChange={(event) => {
                setRangeText(event.target.value);
                setRangeError(null);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') startPrint();
              }}
            />
          </div>

          <Radio.Group<PrintScale> legend={t('print.scale')} value={scale} onValueChange={setScale}>
            <Radio.Item label={t('print.scaleFit')} value="fit" />
            <Radio.Item label={t('print.scaleShrink')} value="shrink-to-fit" />
            <Radio.Item label={t('print.scaleActual')} value="actual" />
          </Radio.Group>
        </div>

        <fieldset className="m-0 flex min-w-0 flex-col gap-4 border-0 p-0">
          <legend className="float-start text-sm font-semibold">{t('print.sheet')}</legend>
          {/* The browser's own print path cannot do any of this, and the sentence says so. */}
          <p className="-mt-3 text-sm text-kumo-subtle">{t('print.imposeHint')}</p>

          <Select<string>
            label={t('print.perSheet')}
            // A folded signature is four pages per sheet by definition.
            value={booklet ? '4' : String(perSheet)}
            disabled={booklet}
            className={FIELD}
            onValueChange={(value) => setPerSheet(Number(value) as PrintImpositionOptions['perSheet'])}
          >
            {PER_SHEET_CHOICES.map((choice) => (
              <Select.Option key={choice} value={String(choice)}>
                {choice}
              </Select.Option>
            ))}
          </Select>

          <Select<string>
            label={t('print.duplex')}
            {...(sides === 'simplex'
              ? {}
              : { description: t(booklet ? 'print.bookletHint' : 'print.duplexHint') })}
            value={sides}
            className={FIELD}
            // Kumo's trigger prints the raw value unless it is told the label.
            renderValue={(value) =>
              t(
                value === 'long-edge'
                  ? 'print.duplex.longEdge'
                  : value === 'short-edge'
                    ? 'print.duplex.shortEdge'
                    : 'print.duplex.simplex',
              )
            }
            // A single-choice select reports the option chosen, never an empty value.
            onValueChange={(next) => setDuplex(next as PrintDuplex)}
          >
            <Select.Option value="simplex" disabled={booklet}>
              {t('print.duplex.simplex')}
            </Select.Option>
            <Select.Option value="long-edge">{t('print.duplex.longEdge')}</Select.Option>
            <Select.Option value="short-edge">{t('print.duplex.shortEdge')}</Select.Option>
          </Select>

          <Input
            type="number"
            label={t('print.margin')}
            min={0}
            max={50}
            step={1}
            value={String(marginMm)}
            className={FIELD}
            onChange={(event) => setMarginMm(event.target.value === '' ? 0 : Number(event.target.value))}
          />

          <Checkbox
            checked={booklet}
            label={t('print.booklet')}
            labelTooltip={t('print.bookletHint')}
            onCheckedChange={(checked) => setBooklet(checked)}
          />
        </fieldset>
      </div>

      {printing.phase === 'producing' ? (
        <p role="status" className="mt-4 text-sm tabular-nums text-kumo-subtle">
          {t('print.producing', { done: printing.done, total: printing.total })}
        </p>
      ) : null}
      {printing.phase === 'preparing' ? (
        <p role="status" className="mt-4 text-sm tabular-nums text-kumo-subtle">
          {t('print.preparing', { done: printing.done, total: printing.total })}
        </p>
      ) : null}
      {errorText === null ? null : (
        <p ref={alertRef} role="alert" className="mt-4 text-sm text-kumo-danger">
          {errorText}
        </p>
      )}
    </DialogFrame>
  );
}
