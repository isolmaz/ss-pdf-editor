import { Popover } from '@cloudflare/kumo/primitives/popover';
import { CaretDown } from '@phosphor-icons/react';
import { formatPercent, parseZoomPercent, type Translator, ZOOM_STOPS } from 'pdf-shared';
import { useId, useState } from 'react';
import { Tooltip } from '../components/Tooltip';

export interface ZoomMenuProps {
  readonly t: Translator;
  readonly zoom: number;
  readonly onZoomChange: (zoom: number) => void;
  /** The key of the actual size, shown beside its name. */
  readonly actualSizeShortcut?: string | undefined;
}

const ITEM_CLASS =
  'flex min-h-pdf-control items-center rounded-pdf-control px-2 text-sm tabular-nums hover:bg-kumo-tint';
const CURRENT_CLASS = 'bg-pdf-accent-tint font-semibold text-pdf-accent';

/**
 * The zoom control of the status bar: the percentage on a button, and the menu behind it.
 *
 * The button opens a small panel with the standard stops, the actual size and a typed value, so the
 * number on the button is the one the menu changes. The panel is a popover (portalled and kept
 * inside the viewport); Escape and a press outside close it and focus returns to the button.
 */
export function ZoomMenu({ t, zoom, onZoomChange, actualSizeShortcut }: ZoomMenuProps) {
  const [open, setOpen] = useState(false);
  const zoomText = formatPercent(zoom, t.locale);
  const choose = (next: number) => {
    onZoomChange(next);
    setOpen(false);
  };
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Tooltip label={t('nav.zoomMenu')} side="top">
        <Popover.Trigger
          aria-label={`${t('nav.zoomMenu')} (${zoomText})`}
          className="flex min-h-pdf-control min-w-16 items-center justify-center gap-1.5 rounded-pdf-control px-1.5 text-sm tabular-nums hover:bg-kumo-tint"
        >
          {zoomText}
          <CaretDown aria-hidden="true" className="size-3 shrink-0 text-kumo-subtle" />
        </Popover.Trigger>
      </Tooltip>
      <Popover.Portal>
        <Popover.Positioner side="top" align="center" sideOffset={8} collisionPadding={8} className="z-50">
          <Popover.Popup
            aria-label={t('nav.zoomMenu')}
            className="flex w-60 flex-col gap-1 rounded-pdf-panel border border-kumo-line bg-kumo-elevated p-1.5 text-kumo-default shadow-pdf-overlay"
          >
            <div className="grid grid-cols-3 gap-0.5">
              {ZOOM_STOPS.map((stop) => (
                <button
                  key={stop}
                  type="button"
                  aria-current={Math.abs(stop - zoom) < 0.005 ? 'true' : undefined}
                  onClick={() => choose(stop)}
                  className={`${ITEM_CLASS} ${Math.abs(stop - zoom) < 0.005 ? CURRENT_CLASS : ''}`}
                >
                  {formatPercent(stop, t.locale)}
                </button>
              ))}
            </div>
            <hr className="border-kumo-line" />
            <button type="button" onClick={() => choose(1)} className={`${ITEM_CLASS} justify-between`}>
              {t('viewer.zoomReset')}
              {actualSizeShortcut === undefined ? null : (
                <span aria-hidden="true" className="text-xs text-kumo-subtle">
                  {actualSizeShortcut}
                </span>
              )}
            </button>
            <ZoomValue t={t} zoom={zoom} onChoose={choose} />
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** The typed value; it starts as the current percentage each time the panel opens. */
function ZoomValue({
  t,
  zoom,
  onChoose,
}: {
  readonly t: Translator;
  readonly zoom: number;
  readonly onChoose: (zoom: number) => void;
}) {
  const [text, setText] = useState(String(Math.round(zoom * 100)));
  const [invalid, setInvalid] = useState(false);
  const invalidId = useId();
  return (
    <form
      className="flex flex-col gap-1 border-t border-kumo-line px-2 pt-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        const parsed = parseZoomPercent(text);
        setInvalid(parsed === null);
        if (parsed !== null) onChoose(parsed);
      }}
    >
      <label className="flex items-center justify-between gap-2 text-sm text-kumo-subtle">
        {t('nav.zoomCustom')}
        <input
          type="text"
          inputMode="numeric"
          value={text}
          aria-invalid={invalid}
          aria-describedby={invalid ? invalidId : undefined}
          onChange={(event) => {
            setText(event.target.value);
            setInvalid(false);
          }}
          className="h-pdf-control w-18 rounded-pdf-control border border-pdf-control-line bg-kumo-base px-2 text-end text-sm tabular-nums text-kumo-default aria-invalid:border-kumo-danger"
        />
      </label>
      {invalid ? (
        <span id={invalidId} role="alert" className="text-xs text-kumo-danger">
          {t('nav.zoomInvalid')}
        </span>
      ) : null}
    </form>
  );
}
