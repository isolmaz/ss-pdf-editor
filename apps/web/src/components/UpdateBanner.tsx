import { ArrowClockwise, X } from '@phosphor-icons/react';
import type { Translator } from 'pdf-shared';
import { Button } from 'pdf-ui/ui';
import { useServiceWorkerUpdate } from '../serviceWorkerUpdate';

export interface UpdateBannerProps {
  readonly t: Translator;
}

export function UpdateBanner({ t }: UpdateBannerProps) {
  const { updateAvailable, reloadHeld, reloadToUpdate, dismissUpdate } = useServiceWorkerUpdate();

  if (!updateAvailable) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="flex min-h-9 shrink-0 items-center gap-3 border-b border-kumo-line bg-kumo-base px-4 py-1 text-xs text-kumo-default select-none"
    >
      <ArrowClockwise aria-hidden="true" className="size-4 shrink-0" />
      <span className="min-w-0 flex-1">{t(reloadHeld ? 'update.saveFirst' : 'update.available')}</span>
      <Button size="sm" shape="base" onClick={reloadToUpdate}>
        {t('update.refresh')}
      </Button>
      <button
        type="button"
        onClick={dismissUpdate}
        title={t('op.close')}
        aria-label={t('op.close')}
        className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-pdf-control hover:bg-kumo-tint pointer-coarse:size-11 max-phone:size-11"
      >
        <X aria-hidden="true" className="size-4" />
      </button>
    </div>
  );
}
