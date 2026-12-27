import { useEffect } from 'react';

/**
 * Keep the text being typed clear of an on-screen keyboard. A browser lays the keyboard over the page
 * instead of making the window shorter; the shell gives that height up (`--keyboard-inset`), so the
 * strip stands on the keyboard and the pages scroll in what is left.
 */
export function useKeyboardInset(typing: boolean): void {
  useEffect(() => {
    const view = window.visualViewport;
    if (!typing || view == null) return;
    const root = document.documentElement;
    const follow = () => {
      // Zoomed in with two fingers, the visible part is smaller without a keyboard.
      const covered = view.scale > 1.01 ? 0 : root.clientHeight - view.height - view.offsetTop;
      root.style.setProperty('--keyboard-inset', `${Math.max(0, Math.round(covered))}px`);
      if (covered > 0)
        document.querySelector('[data-paragraph-editor]')?.scrollIntoView({ block: 'nearest' });
    };
    follow();
    view.addEventListener('resize', follow);
    return () => {
      view.removeEventListener('resize', follow);
      root.style.removeProperty('--keyboard-inset');
    };
  }, [typing]);
}
