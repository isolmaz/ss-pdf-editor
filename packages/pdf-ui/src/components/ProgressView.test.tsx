// @vitest-environment happy-dom
/** Work under way: when it shows, what the bar claims, and the button that stops it. */

import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { createTranslator } from 'pdf-shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProgressView, useLasting } from './ProgressView';

const t = createTranslator('en');
const pages = (done: number) => ({ labelKey: 'op.running' as const, done, total: 6 });

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('useLasting', () => {
  it('is true after 400 ms of work, false at once when it ends, and counts anew', () => {
    const { result, rerender } = renderHook(({ active }) => useLasting(active), {
      initialProps: { active: true },
    });
    act(() => vi.advanceTimersByTime(399));
    expect(result.current).toBe(false);
    act(() => vi.advanceTimersByTime(1));
    expect(result.current).toBe(true);
    rerender({ active: false });
    expect(result.current).toBe(false);
    rerender({ active: true });
    expect(result.current).toBe(false);
  });
});

describe('ProgressView', () => {
  it('names the step, counts what is done and gives the bar its value', () => {
    render(<ProgressView t={t} progress={pages(2.5)} stopping={false} onStop={vi.fn()} />);
    const bar = screen.getByRole('progressbar', { name: t('op.running') });
    expect(bar.getAttribute('aria-valuenow')).toBe('42');
    expect(screen.getByText('2 of 6 done')).toBeTruthy();
  });

  it('invents no figure for work of unknown length', () => {
    render(<ProgressView t={t} label="Opening a.pdf" stopping={false} onStop={null} />);
    expect(screen.getByRole('progressbar', { name: 'Opening a.pdf' }).hasAttribute('aria-valuenow')).toBe(
      false,
    );
    expect(screen.queryByText(/of/)).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('asks once: the button is off until the work has ended', () => {
    const onStop = vi.fn();
    const { rerender } = render(<ProgressView t={t} stopping={false} onStop={onStop} />);
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(onStop).toHaveBeenCalledOnce();
    rerender(<ProgressView t={t} stopping onStop={onStop} />);
    expect((screen.getByRole('button', { name: 'Stopping…' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('announces a running count at most every ten seconds', () => {
    const { rerender } = render(<ProgressView t={t} progress={pages(1)} stopping={false} onStop={null} />);
    const said = screen.getByRole('status');
    rerender(<ProgressView t={t} progress={pages(2)} stopping={false} onStop={null} />);
    act(() => vi.advanceTimersByTime(9_000));
    expect(said.textContent).toContain('1 of 6');
    act(() => vi.advanceTimersByTime(1_000));
    expect(said.textContent).toContain('2 of 6');
  });
});
