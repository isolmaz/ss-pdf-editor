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

beforeEach(() => {
  vi.stubGlobal('innerHeight', WINDOW);
  document.body.innerHTML = `<div id="frame"><main id="${CANVAS_ID}"></main><div id="layer"></div></div>`;
  const at = (id: string, bottom: number) => {
    const node = document.getElementById(id) as HTMLElement;
    node.getBoundingClientRect = () => new DOMRect(0, 0, 1024, bottom);
    return node;
  };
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

  it('leaves a dialog alone that ends above it', () => {
    const portal = openDialog(100, WINDOW - 100 - TOAST - 32);
    leave = placeToast(layer);
    expect(room(portal)).toBeNull();
  });
});
