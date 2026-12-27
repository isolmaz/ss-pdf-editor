// @vitest-environment happy-dom
/** An on-screen keyboard takes its height from the shell, and the paragraph is scrolled into the rest. */

import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useKeyboardInset } from './use-keyboard-inset';

const inset = () => document.documentElement.style.getPropertyValue('--keyboard-inset');
let view: EventTarget & { height: number; offsetTop: number; scale: number };
const scrolled = vi.fn();

beforeEach(() => {
  view = Object.assign(new EventTarget(), { height: 800, offsetTop: 0, scale: 1 });
  vi.stubGlobal('visualViewport', view);
  vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(800);
  const field = document.createElement('textarea');
  field.dataset.paragraphEditor = 'b1';
  field.scrollIntoView = scrolled;
  document.body.append(field);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

function resize(change: Partial<typeof view>) {
  Object.assign(view, change);
  view.dispatchEvent(new Event('resize'));
}

describe('useKeyboardInset', () => {
  it('gives up the height the keyboard covers, and brings the paragraph into what is left', () => {
    renderHook(() => useKeyboardInset(true));
    expect(inset()).toBe('0px');
    expect(scrolled).not.toHaveBeenCalled();
    resize({ height: 460 });
    expect(inset()).toBe('340px');
    expect(scrolled).toHaveBeenCalledExactlyOnceWith({ block: 'nearest' });
    resize({ height: 460, offsetTop: 100 });
    expect(inset()).toBe('240px');
    resize({ height: 800, offsetTop: 0 });
    expect(inset()).toBe('0px');
  });

  it('takes a pinch for no keyboard', () => {
    renderHook(() => useKeyboardInset(true));
    resize({ height: 400, scale: 2 });
    expect(inset()).toBe('0px');
  });

  it('gives the height back when the typing ends, and follows nothing outside it', () => {
    const { rerender } = renderHook(({ typing }) => useKeyboardInset(typing), {
      initialProps: { typing: true },
    });
    resize({ height: 460 });
    rerender({ typing: false });
    expect(inset()).toBe('');
    resize({ height: 400 });
    expect(inset()).toBe('');
  });
});
