/**
 * What the reader has to know about the open document for as long as it is so: it is too large to
 * edit here, it leaves no copy on the device, a signature in it was broken or changed, or areas are
 * marked for redaction whose content is still in it.
 */

import { EyeSlash, Info, SealCheck, SealWarning, ShieldCheck } from '@phosphor-icons/react';
import type { SessionTab } from 'pdf-model';
import type { LimitVerdict, MessageKey, Translator } from 'pdf-shared';
import type { ReactNode } from 'react';
import { pendingOverlays } from '../../operations';
import { useCore } from '../core/core-store';
import { useCurrentSignatures } from '../facts/facts-store';
import { reviewRedactions } from '../marks/redaction';

const LIMIT_MESSAGES: Readonly<Record<string, MessageKey>> = {
  'warn.pages': 'limit.warn.pages',
  'viewing-only.pages': 'limit.viewingOnly.pages',
  'viewing-only.bytes': 'limit.viewingOnly.bytes',
  'blocked.pages': 'limit.blocked.pages',
  'blocked.bytes': 'limit.blocked.bytes',
};

export interface StatusNoticesProps {
  readonly t: Translator;
  readonly tab: SessionTab;
  readonly verdict: LimitVerdict;
}

export function StatusNotices({ t, tab, verdict }: StatusNoticesProps) {
  const signatures = useCurrentSignatures(tab);
  // The panel of the armed tool, and the strip of a narrow window, say it themselves.
  const elsewhere = useCore((state) => state.canvasTool === 'redact' || state.compactViewport);
  const waiting = elsewhere ? 0 : pendingOverlays(tab).redactions.length;
  const limit = verdict.kind === 'ok' ? undefined : LIMIT_MESSAGES[`${verdict.kind}.${verdict.reason}`];
  // Three different facts, three different words: a signature that does not verify is not
  // “modified after signing”, and a document with no signature says nothing at all.
  const broken = signatures.some((entry) => entry.integrity === 'invalid');
  const after = signatures.reduce((most, entry) => Math.max(most, entry.changesAfterSigning), 0);
  return (
    <>
      {waiting === 0 ? null : (
        <>
          <Notice
            icon={<EyeSlash className="size-4 text-kumo-danger" />}
            text={t('redact.waiting', { count: waiting })}
          />
          <button
            type="button"
            onClick={reviewRedactions}
            className="min-h-6 shrink-0 rounded-pdf-control px-1.5 text-xs font-medium text-pdf-accent hover:bg-kumo-tint pointer-coarse:min-h-11"
          >
            {t('redact.review')}
          </button>
        </>
      )}
      {limit === undefined ? null : <Notice icon={<Info className="size-4" />} text={t(limit)} />}
      {tab.sensitive ? (
        <Notice icon={<ShieldCheck className="size-4" />} text={t('redact.sensitive.on')} />
      ) : null}
      {signatures.length === 0 ? null : broken ? (
        <Notice
          icon={<SealWarning className="size-4 text-kumo-danger" />}
          text={t('status.signatureBroken')}
        />
      ) : after > 0 ? (
        <Notice
          icon={<SealWarning className="size-4" />}
          text={t('status.signatureModified', { count: after })}
        />
      ) : (
        <Notice
          icon={<SealCheck className="size-4" />}
          text={t('status.signatures', { count: signatures.length })}
        />
      )}
    </>
  );
}

function Notice({ icon, text }: { readonly icon: ReactNode; readonly text: string }) {
  return (
    <span title={text} className="flex min-w-4 items-center gap-1.5 text-xs">
      <span aria-hidden="true" className="shrink-0">
        {icon}
      </span>
      <span className="truncate">{text}</span>
    </span>
  );
}
