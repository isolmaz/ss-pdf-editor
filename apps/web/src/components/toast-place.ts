/**
 * Where the message is, and what gives way to it. It lies over the page, above whatever bars the layout
 * has under it. It never lies on a dialog or a sheet: one that would reach under the message ends above
 * it for as long as the message stays (`data-makes-room` in `tokens.css`).
 */

import { CANVAS_ID } from '../features/shell/canvas-focus';

const OPEN_SURFACES = ['dialog', 'alertdialog', 'menu']
  .map((role) => `[data-base-ui-portal] [role="${role}"]:not([data-closed])`)
  .join();
const MAKES_ROOM = 'data-makes-room';
/** The space on either side of the message, in pixels. */
const GAP = 16;

/**
 * The boxes of the open dialogs and sheets. A menu has its place from the box around it, which is fixed
 * where the menu is a sheet; a menu beside its button is not one of them.
 */
function openSurfaces(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>(OPEN_SURFACES)]
    .map((surface) =>
      surface.getAttribute('role') === 'menu' ? (surface.parentElement as HTMLElement) : surface,
    )
    .filter((box) => box.hasAttribute('role') || getComputedStyle(box).position === 'fixed');
}

/**
 * End `surface` above the last `room` pixels of the window. The top edge of a dialog stays where it is,
 * or higher; a sheet stands on the window's edge, so it moves up whole.
 */
function makeRoom(surface: HTMLElement, room: number): void {
  const portal = surface.closest<HTMLElement>('[data-base-ui-portal]') as HTMLElement;
  if (!portal.hasAttribute(MAKES_ROOM)) {
    // The layout box: the surface may still be growing or sliding in.
    const top = surface.offsetTop;
    const bottom = top + surface.offsetHeight;
    if (bottom <= window.innerHeight - room) return;
    portal.style.setProperty(
      '--pdf-dialog-top',
      `${bottom < window.innerHeight ? top : Math.min(top, GAP)}px`,
    );
    portal.setAttribute(MAKES_ROOM, '');
  }
  portal.style.setProperty('--pdf-toast-room', `${room}px`);
}

function takeRoomBack(): void {
  for (const portal of document.querySelectorAll(`[${MAKES_ROOM}]`)) portal.removeAttribute(MAKES_ROOM);
}

/** Keep the message in `layer` in its place until the returned function is called. */
export function placeToast(layer: HTMLElement): () => void {
  const frame = layer.parentElement as HTMLElement;
  let canvas: HTMLElement | null = null;
  const place = () => {
    // The editor and the start screen take turns in the frame, and each editor brings a canvas of its own.
    const now = document.getElementById(CANVAS_ID);
    if (now !== canvas) {
      if (canvas !== null) sizes.unobserve(canvas);
      if (now !== null) sizes.observe(now);
      canvas = now;
    }
    const surfaces = openSurfaces();
    const bars =
      canvas === null || surfaces.length > 0
        ? 0
        : frame.getBoundingClientRect().bottom - canvas.getBoundingClientRect().bottom;
    layer.style.bottom = `${bars + GAP}px`;
    for (const surface of surfaces) {
      sizes.observe(surface);
      makeRoom(surface, layer.offsetHeight + 2 * GAP);
    }
  };
  const placeAgain = () => {
    takeRoomBack();
    place();
  };
  const sizes = new ResizeObserver(place);
  sizes.observe(layer);
  // A dialog or a sheet comes and goes with its portal, a child of the body; a screen is a child of the frame.
  const screens = new MutationObserver(place);
  screens.observe(document.body, { childList: true });
  screens.observe(frame, { childList: true });
  window.addEventListener('resize', placeAgain);
  place();
  return () => {
    sizes.disconnect();
    screens.disconnect();
    window.removeEventListener('resize', placeAgain);
    takeRoomBack();
  };
}
