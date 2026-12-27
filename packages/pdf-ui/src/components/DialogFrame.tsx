/**
 * The frame every dialog of the shell shares: a head with the title and the close button and an
 * optional foot with the actions stay in place, the content scrolls between them. On the phone it is
 * a bottom sheet.
 */

import { Dialog } from '@cloudflare/kumo/primitives/dialog';
import { X } from '@phosphor-icons/react';
import type { Translator } from 'pdf-shared';
import type { ReactNode } from 'react';

export interface DialogFrameProps {
  readonly t: Translator;
  readonly title: string;
  readonly description?: string;
  /** A width class for the window that has the room. */
  readonly width?: string;
  /** What the dialog runs must not be left behind: Escape, the backdrop and the close button wait. */
  readonly locked?: boolean;
  readonly onClose: () => void;
  /** The actions, right-aligned. */
  readonly foot?: ReactNode;
  readonly children: ReactNode;
}

export function DialogFrame({
  t,
  title,
  description,
  width = 'w-[42rem]',
  locked = false,
  onClose,
  foot,
  children,
}: DialogFrameProps) {
  return (
    <Dialog.Root
      open
      onOpenChange={(_open, details) => {
        // The opener unmounts the dialog; until then it stays as it is.
        details.cancel();
        if (!locked) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-pdf-scrim" />
        <Dialog.Popup
          className={`fixed inset-0 z-50 m-auto flex h-fit max-h-[calc(100dvh-2rem)] max-w-[calc(100vw-2rem)] flex-col rounded-pdf-panel border border-kumo-line bg-kumo-elevated text-sm text-kumo-default shadow-pdf-overlay outline-none max-phone:top-auto max-phone:mb-0 max-phone:max-h-[calc(100dvh-1.5rem)] max-phone:w-full max-phone:max-w-none max-phone:rounded-b-none max-phone:border-x-0 max-phone:border-b-0 ${width}`}
        >
          <div className="flex shrink-0 items-start gap-2 ps-6 pe-4 pt-4 pb-3 max-phone:ps-4 max-phone:pe-2">
            <div className="flex min-w-0 flex-1 flex-col gap-1 pt-1">
              <Dialog.Title className="text-lg font-semibold">{title}</Dialog.Title>
              {description === undefined ? null : (
                <Dialog.Description className="text-sm text-kumo-subtle">{description}</Dialog.Description>
              )}
            </div>
            <Dialog.Close
              aria-label={t('op.close')}
              title={t('op.close')}
              className="flex size-pdf-control shrink-0 items-center justify-center rounded-pdf-control hover:bg-kumo-tint"
            >
              <X aria-hidden="true" className="size-4.5" />
            </Dialog.Close>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-6 pt-1 pb-6 max-phone:px-4 max-phone:pb-4">
            {children}
          </div>
          {foot === undefined ? null : (
            <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-kumo-line px-6 py-3 max-phone:px-4">
              {foot}
            </div>
          )}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
