import type { Translator } from 'pdf-shared';
import { useId, useState } from 'react';

export interface PageFieldProps {
  readonly t: Translator;
  /** The page on screen, 0-based. */
  readonly currentPage: number;
  readonly pageCount: number;
  readonly onGoToPage: (pageIndex: number) => void;
}

/** The number of the page on screen; typing another one and Enter goes there. */
export function PageField({ t, currentPage, pageCount, onGoToPage }: PageFieldProps) {
  /** What is being typed; `null` while the field shows the page on screen. */
  const [typed, setTyped] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  const messageId = useId();
  return (
    <form
      className="relative flex items-center gap-1.5 text-sm"
      onSubmit={(event) => {
        event.preventDefault();
        if (typed === null) return;
        const text = typed.trim();
        const page = /^\d+$/.test(text) ? Number(text) : Number.NaN;
        if (page >= 1 && page <= pageCount) {
          onGoToPage(page - 1);
          setTyped(null);
        } else {
          // Say so and keep what was typed, so the mistake is in front of the reader.
          setInvalid(true);
        }
      }}
    >
      <input
        type="text"
        inputMode="numeric"
        aria-label={t('nav.pageNumber')}
        value={typed ?? String(currentPage + 1)}
        aria-invalid={invalid}
        aria-describedby={invalid ? messageId : undefined}
        onChange={(event) => {
          setTyped(event.target.value);
          setInvalid(false);
        }}
        onFocus={(event) => event.currentTarget.select()}
        onBlur={() => {
          setTyped(null);
          setInvalid(false);
        }}
        className="h-pdf-control w-10 min-w-pdf-control rounded-pdf-control border border-pdf-control-line bg-kumo-base px-1 text-center tabular-nums text-kumo-default aria-invalid:border-kumo-danger"
      />
      <span className="whitespace-nowrap tabular-nums text-kumo-subtle">/ {pageCount}</span>
      {invalid ? (
        <span
          id={messageId}
          role="alert"
          className="absolute end-0 bottom-full z-30 mb-2 whitespace-nowrap rounded-pdf-control border border-kumo-line bg-kumo-elevated px-2 py-1 text-xs text-kumo-danger shadow-pdf-overlay"
        >
          {t('nav.pageInvalid', { count: pageCount })}
        </span>
      ) : null}
    </form>
  );
}
