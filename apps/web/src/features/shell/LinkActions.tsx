/** Where the selected link leads, and the way there: in the right panel and in the compact strip. */

import type { PdfDocumentHandle } from 'pdf-core/engines/pdfjs-handle';
import type { SessionStore } from 'pdf-model';
import type { DeviceTier, Translator } from 'pdf-shared';
import { type LinkClick, type LinkDescription, type LinkTarget, readLinkTargets } from 'pdf-ui/tools';
import { useEffect, useRef, useState } from 'react';
import { ACCEL_LABEL } from '../../useShortcuts';
import { useCore } from '../core/core-store';
import { useExistingAnnotations } from '../forms/forms-store';
import { useMarks } from '../marks/marks-store';
import { currentViewer } from '../save/save-store';
import { linkFocused, useSelection } from '../selection/selection-store';
import { hideRightPanel } from './right-panel';
import { useEditState } from './use-edit-state';

/** The name and the tooltip of a link on the page. */
export function describeLink(t: Translator, target: LinkTarget, click: LinkClick): LinkDescription {
  const name =
    target.kind === 'page'
      ? t('panel.goToPage', { page: target.pageIndex + 1 })
      : target.kind === 'address'
        ? target.url
        : t('link.blocked');
  if (click === 'none') return { name, hint: '' };
  return {
    name,
    hint:
      click === 'select' && target.kind !== 'blocked'
        ? t('link.hint', { key: ACCEL_LABEL, target: name })
        : name,
  };
}

interface SelectedLink {
  readonly key: string;
  readonly target: LinkTarget;
}

/** The one selected link with its target, once the document has answered; `null` for any other selection. */
export function useSelectedLink(session: SessionStore, tier: DeviceTier): SelectedLink | null {
  const { activeTab, activeHandle } = useEditState(session, tier);
  const keys = useSelection((state) => state.selectedKeys);
  const mark = useMarks((state) => state.targets.find((target) => target.key === keys[0]));
  const existing = useExistingAnnotations(activeTab);
  const [read, setRead] = useState<{
    readonly document: PdfDocumentHandle;
    readonly pageIndex: number;
    readonly targets: ReadonlyMap<string, LinkTarget>;
  } | null>(null);
  const link =
    keys.length === 1 && mark?.family === 'existing'
      ? existing?.find(
          (item) => item.subtype === 'Link' && item.id === mark.id && item.pageIndex === mark.pageIndex,
        )
      : undefined;
  const pageIndex = link?.pageIndex;
  useEffect(() => {
    if (activeHandle === null || pageIndex === undefined) return;
    let current = true;
    readLinkTargets(activeHandle, pageIndex).then(
      (targets) => {
        if (current) setRead({ document: activeHandle, pageIndex, targets });
      },
      // The document was closed while its page was read; its selection goes with it.
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [activeHandle, pageIndex]);
  if (link === undefined || mark === undefined || read === null) return null;
  if (read.document !== activeHandle || read.pageIndex !== pageIndex) return null;
  const target = read.targets.get(link.id);
  return target === undefined ? null : { key: mark.key, target };
}

/** The address in full, however long it is, and why a link does not open. */
export function LinkDetails({ t, target }: { readonly t: Translator; readonly target: LinkTarget }) {
  if (target.kind === 'page') return null;
  const address = target.kind === 'address' ? target.url : target.address;
  return (
    <div className="flex flex-col gap-1 text-sm">
      {address === null ? null : (
        <p dir="ltr" className="max-h-24 select-text overflow-y-auto break-all">
          {address}
        </p>
      )}
      {target.kind === 'blocked' ? <p className="text-kumo-subtle">{t('link.blocked')}</p> : null}
    </div>
  );
}

const ACTION =
  'flex h-pdf-control shrink-0 items-center rounded-pdf-control border border-pdf-control-line px-3 font-medium hover:bg-kumo-tint';

/** Goes to the page or opens the address; nothing for a link that does not open. */
export function LinkButton({ t, link }: { readonly t: Translator; readonly link: SelectedLink }) {
  const { key, target } = link;
  const compact = useCore((state) => state.compactViewport);
  const wanted = useSelection((state) => state.linkToFocus === key);
  const action = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!wanted) return;
    action.current?.focus();
    linkFocused();
  }, [wanted]);
  const hold = (element: HTMLElement | null) => {
    action.current = element;
  };
  if (target.kind === 'blocked') return null;
  if (target.kind === 'address') {
    return (
      <a ref={hold} href={target.url} target="_blank" rel="noopener noreferrer nofollow" className={ACTION}>
        {t(/^https?:/.test(target.url) ? 'op.result.newTab' : 'shell.open')}
      </a>
    );
  }
  return (
    <button
      ref={hold}
      type="button"
      className={ACTION}
      onClick={() => {
        // The settings sheet covers the page it goes to.
        if (compact) hideRightPanel();
        currentViewer()?.goToPage(target.pageIndex);
      }}
    >
      {t('panel.goToPage', { page: target.pageIndex + 1 })}
    </button>
  );
}
