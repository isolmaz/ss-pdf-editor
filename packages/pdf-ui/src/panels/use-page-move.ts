/**
 * A move of pages, from the page list or the organiser. It may have to wait, or be refused, so
 * nothing on screen says it happened before it did: the shell selects the moved pages at their new
 * place once the move has run, and that is when the focus and the message go along.
 */

import { useEffect, useRef } from 'react';
import type { PageMoveAction } from './PagesPanel';

export interface PageMove {
  /** Ask for `pages` (in document order) to be moved to `toIndex` in the order that remains. */
  readonly move: (toIndex: number, pages: readonly number[]) => void;
  /** The user has chosen other pages: a move under way takes nothing along any more. */
  readonly forget: () => void;
}

export function usePageMove(
  selection: readonly number[],
  onPageAction: (action: PageMoveAction) => void,
  onMoved: (toIndex: number) => void,
): PageMove {
  const asked = useRef<{ readonly toIndex: number; readonly count: number } | null>(null);
  const moved = useRef(onMoved);
  useEffect(() => {
    moved.current = onMoved;
  });
  useEffect(() => {
    const move = asked.current;
    if (move === null || selection.length !== move.count) return;
    if (selection.some((page, offset) => page !== move.toIndex + offset)) return;
    asked.current = null;
    moved.current(move.toIndex);
  }, [selection]);
  return {
    move: (toIndex, pages) => {
      asked.current = { toIndex, count: pages.length };
      onPageAction({ kind: 'move', toIndex, pages });
    },
    forget: () => {
      asked.current = null;
    },
  };
}
