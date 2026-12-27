/**
 * The frame of the settings beside the page: a head with the name and the close button, the
 * content, which scrolls between them, and an optional foot. `sheet` puts the same frame over the
 * page as a modal surface, for a window with no room beside it.
 */

import { Dialog } from '@cloudflare/kumo/primitives/dialog';
import { X } from '@phosphor-icons/react';
import type { Translator } from 'pdf-shared';
import { type ReactNode, useEffect, useId, useRef } from 'react';

export interface PanelSurfaceProps {
  readonly t: Translator;
  readonly title: string;
  readonly sheet: boolean;
  /**
   * The panel was opened to be filled in: its first field takes the focus, and the control that
   * opened it gets it back. A panel that follows the armed tool leaves the focus on the page.
   */
  readonly takesFocus: boolean;
  /** Takes the focus when the control that opened the panel is gone or covered. */
  readonly onFocusLost?: () => void;
  /** `byEscape` for a sheet that was closed with that key. */
  readonly onClose: (byEscape: boolean) => void;
  readonly children: ReactNode;
}

const FIRST_FIELD =
  'input:not([type="file"]):not(:disabled), select:not(:disabled), textarea:not(:disabled), [role="combobox"], [role="radio"], [role="checkbox"]';

const CLOSE_CLASS =
  'flex size-7 shrink-0 items-center justify-center rounded-pdf-control text-kumo-default hover:bg-kumo-tint pointer-coarse:size-11 max-phone:size-11';
const HEAD_CLASS = 'flex min-h-11 shrink-0 items-center gap-2 ps-4 pe-2';

export function PanelSurface({
  t,
  title,
  sheet,
  takesFocus,
  onFocusLost,
  onClose,
  children,
}: PanelSurfaceProps) {
  const titleId = useId();
  const titleRef = useRef<HTMLHeadingElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const focusLost = useRef(onFocusLost);
  useEffect(() => {
    focusLost.current = onFocusLost;
  });

  useEffect(() => {
    if (sheet || !takesFocus) return;
    const body = bodyRef.current as HTMLDivElement;
    const opener = document.activeElement;
    const title = titleRef.current as HTMLHeadingElement;
    const enter = () => {
      const field = body.querySelector<HTMLElement>(FIRST_FIELD);
      field?.focus();
      return field !== null;
    };
    // The fields can arrive with a chunk of their own: until then the title holds the place.
    const arrival = new MutationObserver(() => {
      if (document.activeElement !== title || enter()) arrival.disconnect();
    });
    // A field that opened with the panel has the focus already.
    if (!body.contains(opener) && !enter()) {
      title.focus();
      arrival.observe(body, { childList: true, subtree: true });
    }
    return () => {
      arrival.disconnect();
      // The panel took the focus with it; anywhere else, the user has moved on.
      const active = document.activeElement;
      if (active !== document.body && active !== title && !body.contains(active)) return;
      if (
        opener instanceof HTMLElement &&
        opener !== document.body &&
        opener.isConnected &&
        opener.closest('[inert]') === null
      ) {
        opener.focus();
      } else focusLost.current?.();
    };
  }, [sheet, takesFocus]);

  // What is shown can be replaced while it has the focus (the document changed under it). The panel is
  // still there: its title takes the focus, not the empty page. A sheet keeps the focus itself.
  useEffect(() => {
    if (sheet) return;
    const body = bodyRef.current as HTMLDivElement;
    let holder: Element | null = body.contains(document.activeElement) ? document.activeElement : null;
    const entered = (event: FocusEvent) => {
      holder = event.target as Element;
    };
    const left = (event: FocusEvent) => {
      const from = event.target as Element;
      // Some browsers say this for a removed element too: only one that is still there was left.
      queueMicrotask(() => {
        if (from.isConnected && from === holder && from !== document.activeElement) holder = null;
      });
    };
    const replaced = new MutationObserver(() => {
      if (holder === null || body.contains(holder)) return;
      holder = null;
      if (document.activeElement === document.body) titleRef.current?.focus();
    });
    body.addEventListener('focusin', entered);
    body.addEventListener('focusout', left);
    replaced.observe(body, { childList: true, subtree: true });
    return () => {
      replaced.disconnect();
      body.removeEventListener('focusin', entered);
      body.removeEventListener('focusout', left);
    };
  }, [sheet]);

  if (!sheet) {
    return (
      <section
        aria-labelledby={titleId}
        className="flex h-full w-pdf-panel-right shrink-0 flex-col border-s border-kumo-line bg-kumo-base text-sm text-kumo-default"
      >
        <header className={HEAD_CLASS}>
          <h2
            ref={titleRef}
            id={titleId}
            tabIndex={-1}
            className="min-w-0 flex-1 text-base font-semibold outline-none"
          >
            {title}
          </h2>
          <button
            type="button"
            aria-label={t('panel.close')}
            onClick={() => onClose(false)}
            className={CLOSE_CLASS}
          >
            <X aria-hidden="true" className="size-4" />
          </button>
        </header>
        <div ref={bodyRef} className="flex min-h-0 flex-1 flex-col">
          {children}
        </div>
      </section>
    );
  }
  return (
    // Always open and without a trigger, so it only ever asks to close.
    <Dialog.Root open onOpenChange={(_open, { reason }) => onClose(reason === 'escape-key')}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-pdf-scrim" />
        <Dialog.Popup
          initialFocus={titleRef}
          className="fixed inset-x-0 bottom-0 z-50 flex max-h-[85dvh] flex-col rounded-t-pdf-panel border-t border-kumo-line bg-kumo-elevated text-sm text-kumo-default shadow-pdf-overlay outline-none transition-transform duration-180 ease-out data-starting-style:translate-y-full"
        >
          <div className={HEAD_CLASS}>
            <Dialog.Title
              ref={titleRef}
              tabIndex={-1}
              className="min-w-0 flex-1 text-lg font-semibold outline-none"
            >
              {title}
            </Dialog.Title>
            <Dialog.Close aria-label={t('panel.close')} className={CLOSE_CLASS}>
              <X aria-hidden="true" className="size-4.5" />
            </Dialog.Close>
          </div>
          <div ref={bodyRef} className="flex min-h-0 flex-1 flex-col">
            {children}
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** The part of a panel that scrolls. */
export function PanelBody({ children }: { readonly children: ReactNode }) {
  return <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 pb-4">{children}</div>;
}

/** At most two actions that stay in view while the body scrolls. */
export function PanelFoot({ children }: { readonly children: ReactNode }) {
  return (
    <div className="flex shrink-0 items-center justify-end gap-2 border-t border-kumo-line px-4 py-3">
      {children}
    </div>
  );
}
