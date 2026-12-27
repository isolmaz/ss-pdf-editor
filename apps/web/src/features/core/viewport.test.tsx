// @vitest-environment happy-dom
/**
 * The compact-viewport watcher: a crossing of the breakpoint reaches the stores (closing the
 * panels, which cover the page there), and the hook stops watching when the shell unmounts.
 */

import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { closeLeftPanel, openLeftPanel, shellStore } from '../shell/shell-store';
import { coreStore } from './core-store';
import { useCompactViewport, watchCompactViewport } from './viewport';

/** A media query list the test can flip, with the `change` event a browser fires. */
function fakeMedia() {
  const target = new EventTarget();
  const media = Object.assign(target, { matches: false }) as EventTarget & { matches: boolean };
  return {
    media: media as unknown as MediaQueryList,
    cross(matches: boolean) {
      media.matches = matches;
      target.dispatchEvent(new Event('change'));
    },
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('watchCompactViewport', () => {
  it('reports each crossing to the store, and stops when told to', () => {
    const { media, cross } = fakeMedia();
    // One list stands for every query: compact is asked for first.
    vi.spyOn(window, 'matchMedia').mockReturnValue(media);
    localStorage.clear();
    openLeftPanel();
    const stop = watchCompactViewport(media);

    cross(true);
    expect(coreStore.get().compactViewport).toBe(true);
    expect(shellStore.get().leftPanel.open).toBe(false);

    // Open over the page, then beside it again: as it was left before the window narrowed.
    openLeftPanel();
    closeLeftPanel();
    cross(false);
    expect(coreStore.get().compactViewport).toBe(false);
    expect(shellStore.get().leftPanel.open).toBe(true);

    stop();
    cross(true);
    expect(coreStore.get().compactViewport).toBe(false);
  });
});

describe('useCompactViewport', () => {
  it('watches the window’s compact query while mounted', () => {
    const { media, cross } = fakeMedia();
    const query = vi.spyOn(window, 'matchMedia').mockReturnValue(media);
    function Shell() {
      useCompactViewport();
      return null;
    }
    const { unmount } = render(<Shell />);
    expect(query).toHaveBeenCalledWith('(width < 56.25em)');

    cross(true);
    expect(coreStore.get().compactViewport).toBe(true);

    unmount();
    cross(false);
    expect(coreStore.get().compactViewport).toBe(true);
  });
});
