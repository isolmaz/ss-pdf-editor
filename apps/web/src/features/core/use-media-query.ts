/**
 * The widths at which the layout changes, for what CSS cannot decide: which elements exist and in
 * which order. Each query matches below the breakpoint of the same name in `tokens.css`; an `em` here
 * is the browser's font size, so a larger one gets the narrow layout.
 */

import { useCallback, useSyncExternalStore } from 'react';

/** The bottom-sheet layout (`--breakpoint-phone`). */
export const PHONE_QUERY = '(width < 37.5em)';
/** Short task words and fewer tools in the row. */
export const NARROW_QUERY = '(width < 48em)';
/** The layout with one column of controls over the page (`--breakpoint-compact`). */
export const COMPACT_QUERY = '(width < 56.25em)';
/** Only one side panel fits beside the page (`--breakpoint-panels`). */
export const ONE_PANEL_QUERY = '(width < 75em)';

/** Whether the window matches `query` now; `false` with no window. */
export function matchesMedia(query: string): boolean {
  return typeof matchMedia === 'function' && matchMedia(query).matches;
}

/** Whether the window matches `query`; the component renders again when that changes. */
export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback(
    (listener: () => void) => {
      const media = matchMedia(query);
      media.addEventListener('change', listener);
      return () => media.removeEventListener('change', listener);
    },
    [query],
  );
  return useSyncExternalStore(subscribe, () => matchesMedia(query));
}
