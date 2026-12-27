/**
 * The narrow error boundaries of the shell. A panel, a dialog or a mark layer that arrives through
 * a lazy chunk can fail to load (offline, a release that replaced the file) without the editor
 * around it being any less usable, so it is contained here instead of reaching the root
 * recovery screen (`recovery.tsx`), which takes the whole app away.
 */

import { failureLine, type Translator } from 'pdf-shared';
import { type ReactNode, Suspense } from 'react';
import { ErrorBoundary } from '../../recovery';
import { showNotice } from '../core/core-store';

export interface SurfaceBoundaryProps {
  readonly t: Translator;
  readonly children: ReactNode;
}

/**
 * Around the dock's panel. The failure is said in the panel's place, with the tabs still
 * there; the caller keys it by the tab, so another tab starts clean.
 */
export function PanelBoundary({ t, children }: SurfaceBoundaryProps) {
  return (
    <ErrorBoundary
      fallback={(error) => (
        <p role="alert" className="p-2 text-xs text-kumo-danger">
          {failureLine(error, t)}
        </p>
      )}
    >
      {children}
    </ErrorBoundary>
  );
}

/**
 * Around a layer over the pages (the ruler, the text blocks, the reading-order boxes). It draws
 * nothing once it has failed, and the notice line says why.
 */
export function LayerBoundary({ t, children }: SurfaceBoundaryProps) {
  return (
    <ErrorBoundary fallback={() => null} onCatch={(error) => showNotice(failureLine(error, t))}>
      {children}
    </ErrorBoundary>
  );
}

export interface DialogBoundaryProps extends SurfaceBoundaryProps {
  /** Close the dialog; for one that asks something, the answer that changes nothing. */
  readonly onClose: () => void;
}

/**
 * Around a lazy dialog, in place of its `Suspense`. A dialog that fails is closed, so the shell
 * is not left waiting for an answer nobody can give, and the notice line says why.
 */
export function DialogBoundary({ t, onClose, children }: DialogBoundaryProps) {
  return (
    <ErrorBoundary
      fallback={() => null}
      onCatch={(error) => {
        onClose();
        showNotice(failureLine(error, t));
      }}
    >
      <Suspense fallback={null}>{children}</Suspense>
    </ErrorBoundary>
  );
}
