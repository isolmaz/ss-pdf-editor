// @vitest-environment happy-dom
/** The place of a message: above the bars under the page, and never on a dialog. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CANVAS_ID } from '../features/shell/canvas-focus';
import { placeToast } from './toast-place';

const WINDOW = 600;
const TOAST = 46;
/** The message and 16 px on either side of it. */
const ROOM = `${TOAST + 32}px`;

let layer: HTMLElement;
let leave = () => {};

const size = (node: HTMLElement, box: Partial<Record<'offsetTop' | 'offsetHeight', number>>) => {
  for (const [name, value] of Object.entries(box))
    Object.defineProperty(node, name, { configurable: true, value });
};

function openDialog(top: number, height: number): HTMLElement {
  const portal = document.createElement('div');
  portal.setAttribute('data-base-ui-portal', '');
  const dialog = portal.appendChild(document.createElement('div'));
  dialog.setAttribute('role', 'dialog');
  size(dialog, { offsetTop: top, offsetHeight: height });
  document.body.append(portal);
  return portal;
}
const room = (portal: HTMLElement) =>
  portal.hasAttribute('data-makes-room')
    ? [portal.style.getPropertyValue('--pdf-toast-room'), portal.style.getPropertyValue('--pdf-dialog-top')]
    : null;

/** Give the element `id` a lower edge; one that has left the page has none. */
const at = (id: string, bottom: number) => {
  const node = document.getElementById(id) as HTMLElement;
  node.getBoundingClientRect = () => (node.isConnected ? new DOMRect(0, 0, 1024, bottom) : new DOMRect());
  return node;
};
/** Put another screen in the frame: the start screen, or an editor with `bars` pixels under its canvas. */
function showScreen(bars: number | null): void {
  const screen = document.createElement('div');
  if (bars !== null) screen.innerHTML = `<main id="${CANVAS_ID}"></main>`;
  document.getElementById('frame')?.firstElementChild?.replaceWith(screen);
  if (bars !== null) at(CANVAS_ID, WINDOW - bars);
}

/** A menu `height` pixels tall: a sheet on the lower edge of the window, or beside its button. */
function openMenu(height: number, sheet: boolean): HTMLElement {
  const portal = document.createElement('div');
  portal.setAttribute('data-base-ui-portal', '');
  portal.innerHTML = `<div style="position: ${sheet ? 'fixed' : 'absolute'}"><div role="menu"></div></div>`;
  size(portal.firstElementChild as HTMLElement, { offsetTop: WINDOW - height, offsetHeight: height });
  document.body.append(portal);
  return portal;
}

beforeEach(() => {
  vi.stubGlobal('innerHeight', WINDOW);
  document.body.innerHTML = `<div id="frame"><main id="${CANVAS_ID}"></main><div id="layer"></div></div>`;
  at('frame', WINDOW);
  at(CANVAS_ID, WINDOW - 34);
  layer = at('layer', WINDOW);
  size(layer, { offsetHeight: TOAST });
});
afterEach(() => {
  leave();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

describe('placeToast', () => {
  it('stands above the bars under the page', () => {
    leave = placeToast(layer);
    expect(layer.style.bottom).toBe('50px');
  });

  it('follows the screen: over the start screen, and over the canvas of the editor that comes next', async () => {
    leave = placeToast(layer);
    showScreen(null);
    await vi.waitFor(() => expect(layer.style.bottom).toBe('16px'));
    showScreen(100);
    await vi.waitFor(() => expect(layer.style.bottom).toBe('116px'));
  });

  it('follows the bars when the window changes', () => {
    leave = placeToast(layer);
    at(CANVAS_ID, WINDOW - 120);
    window.dispatchEvent(new Event('resize'));
    expect(layer.style.bottom).toBe('136px');
  });

  it('makes a dialog that reaches under it end above it, until the message is gone', () => {
    const portal = openDialog(16, 568);
    leave = placeToast(layer);
    expect(layer.style.bottom).toBe('16px');
    expect(room(portal)).toEqual([ROOM, '16px']);
    leave();
    expect(room(portal)).toBeNull();
  });

  it('does the same for a dialog that opens while the message is there', async () => {
    leave = placeToast(layer);
    const portal = openDialog(16, 568);
    await vi.waitFor(() => expect(room(portal)).toEqual([ROOM, '16px']));
  });

  it('goes under a menu sheet that opens, which may grow up to the top, and back above the bars after it', async () => {
    leave = placeToast(layer);
    const portal = openMenu(200, true);
    await vi.waitFor(() => expect(layer.style.bottom).toBe('16px'));
    expect(room(portal)).toEqual([ROOM, '16px']);
    portal.remove();
    await vi.waitFor(() => expect(layer.style.bottom).toBe('50px'));
  });

  it('stays above the bars with a menu that opens beside its button', () => {
    const portal = openMenu(200, false);
    leave = placeToast(layer);
    expect(layer.style.bottom).toBe('50px');
    expect(room(portal)).toBeNull();
  });

  it('moves a sheet up whole instead of cutting it short', () => {
    const portal = openDialog(WINDOW - 200, 200);
    leave = placeToast(layer);
    expect(room(portal)).toEqual([ROOM, '16px']);
  });

  it('leaves a dialog alone that ends above it', () => {
    const portal = openDialog(100, WINDOW - 100 - TOAST - 32);
    leave = placeToast(layer);
    expect(room(portal)).toBeNull();
  });
});
