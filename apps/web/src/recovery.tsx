/**
 * What the shell does when React cannot render it.
 *
 * Without a boundary, one component that throws while rendering unmounts the whole tree and
 * leaves a white page. The commonest cause is not a bug: a `lazy()` chunk the browser cannot
 * fetch (offline with the chunk not cached, a release that replaced the hashed file) rejects
 * inside its `Suspense`, and nothing above catches it. `RootBoundary` catches it and shows a
 * recovery screen in the interface language: what happened (`failureLine`: "connect and
 * reload" offline, "the app was updated, reload" online, the generic sentence for a bug),
 * what happens to the open documents, a button that downloads the ones no file holds, and one that
 * reloads the page.
 *
 * This module is in the first-paint chunk, so it is deliberately small: no icons, no Kumo
 * components (a failing component library must not take the recovery screen with it), and it
 * sits outside `components/` and `features/`, which the React Compiler would otherwise
 * memoise for no gain.
 */

import { createTranslator, failureLine } from 'pdf-shared';
import { getStoredLocale } from 'pdf-ui/ui';
import { Component, type ErrorInfo, type ReactNode, useState } from 'react';
import type { UnsavedDocument } from './features/save/crash-save';

export interface ErrorBoundaryProps {
  readonly children: ReactNode;
  /** What stands in for the children once one of them has thrown while rendering. */
  readonly fallback: (error: unknown) => ReactNode;
  /** Told once per caught error, after the fallback is chosen. */
  readonly onCatch?: (error: unknown, info: ErrorInfo) => void;
}

interface ErrorBoundaryState {
  /** Boxed: anything can be thrown, `undefined` and `0` included. */
  readonly caught: { readonly error: unknown } | null;
}

/**
 * A React error boundary. It does not reset itself: a failed `lazy()` payload stays rejected
 * for the page's lifetime, so trying the children again would only throw again. A caller that
 * wants a fresh start gives it a new `key`.
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = { caught: null };

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return { caught: { error } };
  }

  override componentDidCatch(error: unknown, info: ErrorInfo): void {
    this.props.onCatch?.(error, info);
  }

  override render(): ReactNode {
    const { caught } = this.state;
    return caught === null ? this.props.children : this.props.fallback(caught.error);
  }
}

const BUTTON = 'h-9 rounded-md bg-pdf-accent px-4 text-sm font-semibold text-pdf-on-accent hover:opacity-90';

/**
 * The screen that replaces a shell that crashed. The words come from the stored interface
 * language, read here and not from the shell's own state, which is gone.
 */
function RecoveryScreen({
  error,
  unsaved,
}: {
  readonly error: unknown;
  readonly unsaved: RootBoundaryProps['unsaved'];
}) {
  const t = createTranslator(getStoredLocale());
  const [documents] = useState(unsaved);
  const [saving, setSaving] = useState(false);
  /** What became of each document, one line each; `null` until the user asked. */
  const [outcome, setOutcome] = useState<string | null>(null);

  const save = async () => {
    if (saving) return;
    setSaving(true);
    const lines: string[] = [];
    for (const { name, unappliedRedactions, download } of documents) {
      try {
        await download(t);
        lines.push(t('recovery.saved', { name }));
        if (unappliedRedactions) lines.push(t('recovery.redactions', { name }));
      } catch (failure) {
        lines.push(`${name}: ${failureLine(failure, t)}`);
      }
    }
    setOutcome(lines.join('\n'));
    setSaving(false);
  };

  return (
    <main className="grid min-h-dvh place-items-center bg-kumo-base p-6 text-kumo-default">
      <div role="alert" className="flex max-w-lg flex-col items-start gap-3">
        <h1 className="text-lg font-semibold">{t('recovery.title')}</h1>
        <p className="text-sm">{failureLine(error, t)}</p>
        <p className="text-sm text-kumo-subtle">{t('recovery.drafts')}</p>
        {documents.length === 0 ? null : (
          <button type="button" aria-disabled={saving} onClick={() => void save()} className={BUTTON}>
            {t('recovery.save')}
          </button>
        )}
        {outcome === null ? null : <p className="whitespace-pre-line text-sm">{outcome}</p>}
        <button type="button" onClick={() => window.location.reload()} className={BUTTON}>
          {t('recovery.reload')}
        </button>
      </div>
    </main>
  );
}

export interface RootBoundaryProps {
  readonly children: ReactNode;
  /**
   * The shell has crashed. Called before anyone has read the screen: the place to save what the
   * screen promises (the open documents' drafts), since the shell's own autosave went with it.
   */
  readonly onCrash: () => void;
  /** The open documents with changes no file holds, for the screen to offer a download of. */
  readonly unsaved: () => readonly UnsavedDocument[];
}

/** The boundary around the whole app: the recovery screen instead of a white page. */
export function RootBoundary({ children, onCrash, unsaved }: RootBoundaryProps) {
  return (
    <ErrorBoundary onCatch={onCrash} fallback={(error) => <RecoveryScreen error={error} unsaved={unsaved} />}>
      {children}
    </ErrorBoundary>
  );
}
