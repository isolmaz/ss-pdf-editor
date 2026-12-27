import { useEffect } from 'react';
import { compactLayoutChanged } from '../shell/shell-store';
import { compactViewportChanged } from './core-store';
import { COMPACT_QUERY } from './use-media-query';

/** What `watchCompactViewport` needs of the `MediaQueryList` of `COMPACT_QUERY`. */
export type CompactViewportQuery = Pick<
  MediaQueryList,
  'matches' | 'addEventListener' | 'removeEventListener'
>;

/** Report every crossing of the compact breakpoint to the core store; returns the stop function. */
export function watchCompactViewport(media: CompactViewportQuery): () => void {
  const onChange = () => {
    compactViewportChanged(media.matches);
    compactLayoutChanged();
  };
  media.addEventListener('change', onChange);
  return () => media.removeEventListener('change', onChange);
}

/** Keep the compact layout (and the panels, which cover the page in it) in step with the window. */
export function useCompactViewport(): void {
  useEffect(() => watchCompactViewport(window.matchMedia(COMPACT_QUERY)), []);
}
