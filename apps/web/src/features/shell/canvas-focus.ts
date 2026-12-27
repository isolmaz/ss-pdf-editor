/** The part of the editor that shows the document, and how the focus gets there. */

export const CANVAS_ID = 'document-canvas';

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
