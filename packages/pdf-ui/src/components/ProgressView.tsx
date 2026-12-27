/**
 * Work that takes a while: its step, how much is done, a bar, and the button that stops it. Without
 * a known length the bar has no value and no figure is invented.
 */

import { type ProgressReport, progressCounts, progressLabel, type Translator } from 'pdf-shared';
import { useEffect, useRef, useState } from 'react';
import { Button } from './Button';

/** Work shorter than this shows nothing. */
export const PROGRESS_DELAY_MS = 400;
/** How often a running step may be read out. */
const ANNOUNCE_MS = 10_000;

/** Whether `active` has been true for long enough to be worth showing. */
export function useLasting(active: boolean): boolean {
  const [lasting, setLasting] = useState(false);
  useEffect(() => {
    if (!active) return;
    const timer = setTimeout(() => setLasting(true), PROGRESS_DELAY_MS);
    return () => {
      clearTimeout(timer);
      setLasting(false);
    };
  }, [active]);
  return active && lasting;
}

/** `text` as a live region may say it: at once, then at most every ten seconds. */
function useAnnounced(text: string): string {
  const [said, setSaid] = useState(text);
  const latest = useRef(text);
  useEffect(() => {
    latest.current = text;
  }, [text]);
  useEffect(() => {
    const timer = setInterval(() => setSaid(latest.current), ANNOUNCE_MS);
    return () => clearInterval(timer);
  }, []);
  return said;
}

export interface ProgressViewProps {
  readonly t: Translator;
  /** The step's sentence when the work reports none of its own. */
  readonly label?: string;
  readonly progress?: ProgressReport | null;
  readonly stopping: boolean;
  /** `null` for work that cannot be stopped. */
  readonly onStop: (() => void) | null;
  /** What the button says; "Stop" when it is not given. */
  readonly stopLabel?: string;
  /** One line for a bar, or a block for a panel. */
  readonly inline?: boolean;
}

export function ProgressView({
  t,
  label = t('op.running'),
  progress = null,
  stopping,
  onStop,
  stopLabel = t('reading.stop'),
  inline = false,
}: ProgressViewProps) {
  const { done, total, percent } = progressCounts(progress ?? {});
  const step = progress === null ? label : progressLabel(t, progress);
  const count = total === 0 ? null : t('progress.done', { done, total });
  const announced = useAnnounced(count === null ? step : `${step}, ${count}`);
  const bar = (
    <div
      role="progressbar"
      aria-label={step}
      {...(total === 0 ? {} : { 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': percent })}
      className={`h-1 overflow-hidden rounded-full bg-kumo-line ${inline ? 'w-24 shrink-0 max-xl:w-10' : 'w-full'}`}
    >
      {total === 0 ? (
        <div className="h-full w-1/3 animate-pdf-sweep bg-pdf-accent motion-reduce:w-full motion-reduce:bg-pdf-stripes" />
      ) : (
        <div className="h-full bg-pdf-accent" style={{ width: `${percent}%` }} />
      )}
    </div>
  );
  const stop =
    onStop === null ? null : (
      <Button
        variant="outline"
        size={inline ? 'sm' : 'base'}
        className={inline ? 'shrink-0 pointer-coarse:h-11 max-phone:h-11' : ''}
        disabled={stopping}
        onClick={onStop}
      >
        {stopping ? t('progress.stopping') : stopLabel}
      </Button>
    );
  return (
    <div
      className={
        inline ? 'flex min-w-0 items-center gap-3 text-xs' : 'flex w-full flex-col items-start gap-3'
      }
    >
      <span role="status" className="sr-only">
        {announced}
      </span>
      <div className={`flex min-w-0 items-baseline justify-between gap-3 ${inline ? '' : 'w-full'}`}>
        <span className={`min-w-0 truncate font-semibold ${inline ? 'compact:max-xl:hidden' : ''}`}>
          {step}
        </span>
        {count === null ? null : <span className="shrink-0 text-kumo-subtle tabular-nums">{count}</span>}
      </div>
      {bar}
      {stop}
    </div>
  );
}
