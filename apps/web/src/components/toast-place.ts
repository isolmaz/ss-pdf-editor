/**
 * Where the message is, and what gives way to it. It lies over the page, above whatever bars the layout
 * has under it. It never lies on a dialog: one that would reach under the message ends above it for as
 * long as the message stays (`data-makes-room` in `tokens.css`).
 */

import { CANVAS_ID } from '../features/shell/canvas-focus';

const OPEN_DIALOGS =
  '[data-base-ui-portal] [role="dialog"]:not([data-closed]), [data-base-ui-portal] [role="alertdialog"]:not([data-closed])';
const MAKES_ROOM = 'data-makes-room';
/** The space on either side of the message, in pixels. */
const GAP = 16;

/** End `dialog` above the last `room` pixels of the window. Its top edge stays where it is, or higher. */
function makeRoom(dialog: HTMLElement, room: number): void {
  const portal = dialog.closest<HTMLElement>('[data-base-ui-portal]') as HTMLElement;
  if (!portal.hasAttribute(MAKES_ROOM)) {
    // The layout box: the surface may still be growing or sliding in.
    if (dialog.offsetTop + dialog.offsetHeight <= window.innerHeight - room) return;
    portal.style.setProperty('--pdf-dialog-top', `${dialog.offsetTop}px`);
    portal.setAttribute(MAKES_ROOM, '');
  }
  portal.style.setProperty('--pdf-toast-room', `${room}px`);
}

function takeRoomBack(): void {
  for (const portal of document.querySelectorAll(`[${MAKES_ROOM}]`)) portal.removeAttribute(MAKES_ROOM);
}

/** Keep the message in `layer` in its place until the returned function is called. */
export function placeToast(layer: HTMLElement): () => void {
  const canvas = document.getElementById(CANVAS_ID);
  const frame = layer.parentElement as HTMLElement;
  const place = () => {
    const dialogs = document.querySelectorAll<HTMLElement>(OPEN_DIALOGS);
    const bars =
      canvas === null || dialogs.length > 0
        ? 0
        : frame.getBoundingClientRect().bottom - canvas.getBoundingClientRect().bottom;
    layer.style.bottom = `${bars + GAP}px`;
    for (const dialog of dialogs) {
      sizes.observe(dialog);
      makeRoom(dialog, layer.offsetHeight + 2 * GAP);
    }
  };
  const placeAgain = () => {
    takeRoomBack();
    place();
  };
  const sizes = new ResizeObserver(place);
  sizes.observe(layer);
  if (canvas !== null) sizes.observe(canvas);
  // A dialog comes and goes with its portal, a child of the body.
  const portals = new MutationObserver(place);
  portals.observe(document.body, { childList: true });
  window.addEventListener('resize', placeAgain);
  place();
  return () => {
    sizes.disconnect();
    portals.disconnect();
    window.removeEventListener('resize', placeAgain);
    takeRoomBack();
  };
}
