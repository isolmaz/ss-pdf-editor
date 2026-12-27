// @vitest-environment happy-dom
/** Where the focus goes when the control that had it is gone. */

import { afterEach, expect, it } from 'vitest';
import { CANVAS_ID, focusScreenIfLost } from './canvas-focus';

afterEach(() => document.body.replaceChildren());

it('puts a lost focus on the pages, and leaves one that is somewhere alone', () => {
  document.body.innerHTML = `<button>tool</button><div id="${CANVAS_ID}"><div data-page-scroller tabindex="-1"></div></div>`;
  focusScreenIfLost();
  expect(document.activeElement).toBe(document.querySelector('[data-page-scroller]'));
  document.querySelector('button')?.focus();
  focusScreenIfLost();
  expect(document.activeElement).toBe(document.querySelector('button'));
});
