/** The part of the editor that shows the document, and how the focus gets there. */

export const CANVAS_ID = 'document-canvas';
/** The tool row, which the task tabs control. */
export const TOOL_ROW_ID = 'tool-row';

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

/**
 * Put a focus that fell to the page body, because its control is gone, on what is on screen: the
 * pages, or the first control of the start screen.
 */
export function focusScreenIfLost(): void {
  if (document.activeElement !== document.body) return;
  if (document.getElementById(CANVAS_ID) !== null) focusCanvas();
  else document.querySelector<HTMLElement>('main button')?.focus();
}
