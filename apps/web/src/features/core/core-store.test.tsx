// @vitest-environment happy-dom
/**
 * The core store's intent-named actions: what each one writes, which fields move together in
 * one notification, and the rules that follow a change of tool (the stamp's picture, the
 * markup look). Components read it with `useCore`.
 */

import { act, cleanup, render, screen } from '@testing-library/react';
import { createTranslator } from 'pdf-shared';
import type { StampSource } from 'pdf-ui/dialog';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  armStampTool,
  beginOperation,
  bumpHandleVersion,
  cancelOperation,
  compactViewportChanged,
  coreStore,
  endOperation,
  formRunChanged,
  initialCoreState,
  isBusy,
  isCompactViewport,
  operationRunning,
  pressTool,
  refuseBusy,
  selectShape,
  selectTool,
  setBusy,
  useCore,
} from './core-store';
import { clearToasts, toastStore } from './toast-store';
import { isMarkupTool } from './tools';
import { holdDocument } from './write.fixtures';

const initial = coreStore.get();
const stamp = { role: 'signature', bytes: new Uint8Array([1]) } as unknown as StampSource;

beforeEach(() => {
  localStorage.clear();
  coreStore.set(initial);
  clearToasts();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the starting state', () => {
  it('tells a compact window from a wide one', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    expect(isCompactViewport()).toBe(false);
    expect(initialCoreState()).toMatchObject({ compactViewport: false });

    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    expect(isCompactViewport()).toBe(true);
    expect(initialCoreState()).toMatchObject({ compactViewport: true });
  });

  it('treats a page with no media queries as a desktop', () => {
    vi.stubGlobal('matchMedia', undefined);
    expect(isCompactViewport()).toBe(false);
  });

  it('starts on the select tool with nothing running', () => {
    expect(initialCoreState()).toMatchObject({
      canvasTool: 'select',
      markupTool: 'highlight',
      pendingStamp: null,
      busy: false,
    });
  });
});

describe('the busy gate', () => {
  it('is read at the moment of the call, not from a render', () => {
    expect(isBusy()).toBe(false);
    setBusy(true);
    expect(isBusy()).toBe(true);
    setBusy(false);
    expect(isBusy()).toBe(false);
  });

  it('counts handle swaps', () => {
    bumpHandleVersion();
    bumpHandleVersion();
    expect(coreStore.get().handleVersion).toBe(2);
  });
});

describe('refusing a gesture the busy gate closed', () => {
  it('says the document is busy, in the language it is given', () => {
    refuseBusy(createTranslator('en'));
    expect(toastStore.get().toast).toMatchObject({ text: createTranslator('en')('op.busy') });
  });
});

describe('the running operation', () => {
  it('registers the controller of the operation that began, and runs nothing otherwise', () => {
    expect(operationRunning()).toBe(false);
    const controller = holdDocument();
    expect(operationRunning()).toBe(true);
    expect(coreStore.get().operation).toBe(controller);
    expect(controller.signal.aborted).toBe(false);
  });

  it('is never replaced: the document is taken once, until it is free again', () => {
    const running = holdDocument();
    expect(beginOperation()).toBeNull();
    expect(coreStore.get()).toMatchObject({ operation: running, busy: true });
    expect(running.signal.aborted).toBe(false);
    endOperation(running);
    setBusy(true);
    expect(beginOperation()).toBeNull();
    setBusy(false);
    formRunChanged(true);
    expect(beginOperation()).toBeNull();
    formRunChanged(false);
    expect(beginOperation()).not.toBeNull();
  });

  it('aborts the running operation on Cancel, and does nothing when none runs', () => {
    expect(() => cancelOperation()).not.toThrow();
    const controller = holdDocument();
    cancelOperation();
    expect(controller.signal.aborted).toBe(true);
    expect(operationRunning()).toBe(true);
  });

  it('releases only the operation that owns the document', () => {
    const first = holdDocument();
    endOperation(first);
    expect(operationRunning()).toBe(false);
    expect(isBusy()).toBe(false);
    const second = holdDocument();
    endOperation(first);
    expect(coreStore.get().operation).toBe(second);
    expect(isBusy()).toBe(true);
    endOperation(second);
    expect(isBusy()).toBe(false);
  });
});

describe('tools', () => {
  it('arms a tool and puts the pointer back on select', () => {
    selectTool('ink');
    expect(coreStore.get().canvasTool).toBe('ink');
    selectTool('select');
    expect(coreStore.get().canvasTool).toBe('select');
  });

  it('remembers the last markup look, and only a markup look', () => {
    selectTool('underline');
    expect(coreStore.get().markupTool).toBe('underline');
    selectTool('ink');
    expect(coreStore.get().markupTool).toBe('underline');
    selectTool('squiggly');
    selectTool('select');
    expect(coreStore.get().markupTool).toBe('squiggly');
    expect(isMarkupTool('strikeout')).toBe(true);
    expect(isMarkupTool('ink')).toBe(false);
  });

  it('arms the stamp tool with its picture in one change, and any other tool drops the picture', () => {
    const seen: (typeof initial)[] = [];
    coreStore.subscribe(() => seen.push(coreStore.get()));

    armStampTool(stamp);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ canvasTool: 'stamp', pendingStamp: stamp });

    selectTool('select');
    expect(coreStore.get()).toMatchObject({ canvasTool: 'select', pendingStamp: null });

    coreStore.set({ pendingStamp: stamp });
    selectTool('stamp');
    expect(coreStore.get()).toMatchObject({ canvasTool: 'stamp', pendingStamp: stamp });
  });

  it('arming the tool already armed changes nothing, not even a picture set beside it', () => {
    coreStore.set({ pendingStamp: stamp });
    const before = coreStore.get();
    selectTool('select');
    expect(coreStore.get()).toBe(before);
  });

  it('answers the letter of a tool: arms it, and a second press puts the pointer back on select', () => {
    pressTool('ink');
    expect(coreStore.get().canvasTool).toBe('ink');
    pressTool('ink');
    expect(coreStore.get().canvasTool).toBe('select');
    pressTool('select');
    expect(coreStore.get().canvasTool).toBe('select');
  });

  it('answers the markup letter: arms the look used last, and puts any of the four away', () => {
    pressTool('markup');
    expect(coreStore.get().canvasTool).toBe('highlight');
    selectTool('squiggly');
    pressTool('markup');
    expect(coreStore.get().canvasTool).toBe('select');
    pressTool('markup');
    expect(coreStore.get().canvasTool).toBe('squiggly');
  });

  it('chooses the shape the next shape mark carries', () => {
    selectShape('circle');
    expect(coreStore.get().shape).toBe('circle');
  });
});

describe('the compact layout', () => {
  it('follows the window over the breakpoint', () => {
    compactViewportChanged(true);
    expect(coreStore.get().compactViewport).toBe(true);
    compactViewportChanged(false);
    expect(coreStore.get().compactViewport).toBe(false);
  });
});

describe('useCore', () => {
  it('renders the selected part and follows it, ignoring changes elsewhere', () => {
    const renders: boolean[] = [];
    function Busy() {
      const busy = useCore((state) => state.busy);
      renders.push(busy);
      return <output>{String(busy)}</output>;
    }
    render(<Busy />);

    act(() => selectShape('circle'));
    expect(renders).toEqual([false]);

    act(() => setBusy(true));
    expect(screen.getByRole('status').textContent).toBe('true');
    expect(renders).toEqual([false, true]);
  });
});
describe('the starting state', () => {
  it('tells a compact window from a wide one', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    expect(isCompactViewport()).toBe(false);
    expect(initialCoreState()).toMatchObject({ compactViewport: false });

    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    expect(isCompactViewport()).toBe(true);
    expect(initialCoreState()).toMatchObject({ compactViewport: true });
  });

  it('treats a page with no media queries as a desktop', () => {
    vi.stubGlobal('matchMedia', undefined);
    expect(isCompactViewport()).toBe(false);
  });

  it('starts on the select tool with nothing running', () => {
    expect(initialCoreState()).toMatchObject({
      canvasTool: 'select',
      markupTool: 'highlight',
      pendingStamp: null,
      busy: false,
    });
  });
});

describe('the busy gate', () => {
  it('is read at the moment of the call, not from a render', () => {
    expect(isBusy()).toBe(false);
    setBusy(true);
    expect(isBusy()).toBe(true);
    setBusy(false);
    expect(isBusy()).toBe(false);
  });

  it('counts handle swaps', () => {
    bumpHandleVersion();
    bumpHandleVersion();
    expect(coreStore.get().handleVersion).toBe(2);
  });
});

describe('refusing a gesture the busy gate closed', () => {
  it('says the document is busy, in the language it is given', () => {
    refuseBusy(createTranslator('en'));
    expect(toastStore.get().toast).toMatchObject({ text: createTranslator('en')('op.busy') });
  });
});

describe('the running operation', () => {
  it('registers the controller of the operation that began, and runs nothing otherwise', () => {
    expect(operationRunning()).toBe(false);
    const controller = holdDocument();
    expect(operationRunning()).toBe(true);
    expect(coreStore.get().operation).toBe(controller);
    expect(controller.signal.aborted).toBe(false);
  });

  it('aborts the running operation on Cancel, and does nothing when none runs', () => {
    expect(() => cancelOperation()).not.toThrow();
    const controller = holdDocument();
    cancelOperation();
    expect(controller.signal.aborted).toBe(true);
    expect(operationRunning()).toBe(true);
  });

  it('releases only the operation that owns the document', () => {
    const first = holdDocument();
    endOperation(first);
    expect(operationRunning()).toBe(false);
    expect(isBusy()).toBe(false);
    const second = holdDocument();
    endOperation(first);
    expect(coreStore.get().operation).toBe(second);
    expect(isBusy()).toBe(true);
    endOperation(second);
    expect(isBusy()).toBe(false);
  });
});

describe('tools', () => {
  it('arms a tool and puts the pointer back on select', () => {
    selectTool('ink');
    expect(coreStore.get().canvasTool).toBe('ink');
    selectTool('select');
    expect(coreStore.get().canvasTool).toBe('select');
  });

  it('remembers the last markup look, and only a markup look', () => {
    selectTool('underline');
    expect(coreStore.get().markupTool).toBe('underline');
    selectTool('ink');
    expect(coreStore.get().markupTool).toBe('underline');
    selectTool('squiggly');
    selectTool('select');
    expect(coreStore.get().markupTool).toBe('squiggly');
    expect(isMarkupTool('strikeout')).toBe(true);
    expect(isMarkupTool('ink')).toBe(false);
  });

  it('arms the stamp tool with its picture in one change, and any other tool drops the picture', () => {
    const seen: (typeof initial)[] = [];
    coreStore.subscribe(() => seen.push(coreStore.get()));

    armStampTool(stamp);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ canvasTool: 'stamp', pendingStamp: stamp });

    selectTool('select');
    expect(coreStore.get()).toMatchObject({ canvasTool: 'select', pendingStamp: null });

    coreStore.set({ pendingStamp: stamp });
    selectTool('stamp');
    expect(coreStore.get()).toMatchObject({ canvasTool: 'stamp', pendingStamp: stamp });
  });

  it('arming the tool already armed changes nothing, not even a picture set beside it', () => {
    coreStore.set({ pendingStamp: stamp });
    const before = coreStore.get();
    selectTool('select');
    expect(coreStore.get()).toBe(before);
  });

  it('answers the letter of a tool: arms it, and a second press puts the pointer back on select', () => {
    pressTool('ink');
    expect(coreStore.get().canvasTool).toBe('ink');
    pressTool('ink');
    expect(coreStore.get().canvasTool).toBe('select');
    pressTool('select');
    expect(coreStore.get().canvasTool).toBe('select');
  });

  it('answers the markup letter: arms the look used last, and puts any of the four away', () => {
    pressTool('markup');
    expect(coreStore.get().canvasTool).toBe('highlight');
    selectTool('squiggly');
    pressTool('markup');
    expect(coreStore.get().canvasTool).toBe('select');
    pressTool('markup');
    expect(coreStore.get().canvasTool).toBe('squiggly');
  });

  it('chooses the shape the next shape mark carries', () => {
    selectShape('circle');
    expect(coreStore.get().shape).toBe('circle');
  });
});

describe('the compact layout', () => {
  it('follows the window over the breakpoint', () => {
    compactViewportChanged(true);
    expect(coreStore.get().compactViewport).toBe(true);
    compactViewportChanged(false);
    expect(coreStore.get().compactViewport).toBe(false);
  });
});

describe('useCore', () => {
  it('renders the selected part and follows it, ignoring changes elsewhere', () => {
    const renders: boolean[] = [];
    function Busy() {
      const busy = useCore((state) => state.busy);
      renders.push(busy);
      return <output>{String(busy)}</output>;
    }
    render(<Busy />);

    act(() => selectShape('circle'));
    expect(renders).toEqual([false]);

    act(() => setBusy(true));
    expect(screen.getByRole('status').textContent).toBe('true');
    expect(renders).toEqual([false, true]);
  });
});
