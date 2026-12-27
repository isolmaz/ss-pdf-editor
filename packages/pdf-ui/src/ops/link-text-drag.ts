/**
 * The text under a link, for the tools that mark text.
 *
 * pdf.js lays a link's box over the words it covers. A drag that starts there is the browser's
 * drag of the link itself, which cancels the pointer gesture and leaves no mark. Stopping that
 * drag is not enough: the press never reached the text, so the browser selects none of it. The
 * words between the press and the pointer are therefore selected here, and the release marks
 * them as it marks any other selection. A press that does not move starts no drag, so a plain
 * click still opens the link.
 */

import { type ClickSuppression, caretAt, pageGestureAt } from './mark-interaction';

/** Listens while a tool that marks text is armed; returns what stops it. */
export function selectTextUnderLinks(click: ClickSuppression): () => void {
  let dragging = false;
  let anchored = false;

  const selectTo = (clientX: number, clientY: number): void => {
    // pdf.js's own name for a layer whose text is being selected: the links over it let the
    // pointer through. pdf.js takes it back at the release.
    document
      .elementFromPoint(clientX, clientY)
      ?.closest('.page')
      ?.querySelector('.textLayer')
      ?.classList.add('selecting');
    const caret = caretAt(clientX, clientY);
    // Off the words the caret is in the layer's own box, and a selection up to there would run
    // to the end of the page: the last word reached stays the end.
    if (!(caret?.node instanceof Text) || caret.node.parentElement?.closest('.textLayer') == null) return;
    const selection = window.getSelection();
    if (anchored) selection?.extend(caret.node, caret.offset);
    else selection?.collapse(caret.node, caret.offset);
    anchored = true;
  };

  const onDragStart = (event: DragEvent): void => {
    if (!pageGestureAt(event.clientX, event.clientY).onLink) return;
    event.preventDefault();
    window.getSelection()?.removeAllRanges();
    dragging = true;
    anchored = false;
    selectTo(event.clientX, event.clientY);
  };
  const onPointerMove = (event: PointerEvent): void => {
    if (dragging) selectTo(event.clientX, event.clientY);
  };
  const onPointerEnd = (event: PointerEvent): void => {
    // The drag was a selection: a click that ends it on the link does not open the link.
    if (dragging && event.type === 'pointerup') click.suppress();
    dragging = false;
  };

  window.addEventListener('dragstart', onDragStart, true);
  window.addEventListener('pointermove', onPointerMove, true);
  window.addEventListener('pointerup', onPointerEnd, true);
  window.addEventListener('pointercancel', onPointerEnd, true);
  return () => {
    window.removeEventListener('dragstart', onDragStart, true);
    window.removeEventListener('pointermove', onPointerMove, true);
    window.removeEventListener('pointerup', onPointerEnd, true);
    window.removeEventListener('pointercancel', onPointerEnd, true);
  };
}
