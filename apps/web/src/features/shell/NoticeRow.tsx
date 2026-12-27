/**
 * The one line under the tool row for what concerns the whole document or the app. At most one notice
 * is there, the most pressing first: a protected copy, then an XFA form, then an update.
 */

import { Lock } from '@phosphor-icons/react';
import type { SessionStore } from 'pdf-model';
import type { DeviceTier, Translator } from 'pdf-shared';
import { Button } from 'pdf-ui/ui';
import { UpdateBanner } from '../../components/UpdateBanner';
import { useCore } from '../core/core-store';
import { XfaBanner } from '../forms/FormsSurface';
import { useCurrentXfa } from '../forms/forms-store';
import type { ShellActions } from './shell-actions';
import { setTask } from './shell-store';
import { useEditState } from './use-edit-state';

export interface NoticeRowProps {
  readonly session: SessionStore;
  readonly tier: DeviceTier;
  readonly t: Translator;
  readonly actions: Pick<ShellActions, 'openDialog' | 'openXfaForm' | 'unlockActiveCopy'>;
}

export function NoticeRow({ session, tier, t, actions }: NoticeRowProps) {
  const { activeTab, canEdit, locked } = useEditState(session, tier);
  const busy = useCore((state) => state.busy);
  const xfa = useCurrentXfa(activeTab);
  if (locked) {
    return (
      <div
        role="status"
        className="flex min-h-9 shrink-0 items-center gap-3 border-b border-kumo-line bg-kumo-base px-4 py-1 text-xs text-kumo-default"
      >
        <Lock aria-hidden="true" className="size-4 shrink-0" />
        <span className="min-w-0 flex-1">{t('locked.banner')}</span>
        <Button
          size="sm"
          shape="base"
          className="max-phone:min-h-11 pointer-coarse:min-h-11"
          disabled={busy}
          onClick={() => void actions.unlockActiveCopy()}
        >
          {t('locked.unlockCopy')}
        </Button>
      </div>
    );
  }
  if (xfa !== null) {
    return (
      <XfaBanner
        t={t}
        tab={activeTab}
        canEdit={canEdit}
        onFill={actions.openXfaForm}
        onOpenDialog={(id) => {
          setTask('fill');
          actions.openDialog(id);
        }}
      />
    );
  }
  return <UpdateBanner t={t} />;
}
