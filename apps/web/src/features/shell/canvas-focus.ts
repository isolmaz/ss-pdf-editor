/** The part of the editor that shows the document, and how the focus gets there. */

import { TOOL_ROW_ID } from './TaskRow';

export const CANVAS_ID = 'document-canvas';

/** Move the focus to the tool row, on the button it was on last. */
export function focusTools(): void {
  document.getElementById(TOOL_ROW_ID)?.querySelector<HTMLElement>('[tabindex="0"]')?.focus();
}

/** Move the focus to the pages, or to the page organiser while it covers them. */
export function focusCanvas(): void {
  const canvas = document.getElementById(CANVAS_ID);
  const pages = canvas?.querySelector<HTMLElement>('[data-page-scroller]');
  if (pages && pages.closest('[inert]') === null) pages.focus();
  else
    (
      canvas?.querySelector<HTMLElement>('[data-organize-view] [data-page-option][tabindex="0"]') ?? canvas
    )?.focus();
}
