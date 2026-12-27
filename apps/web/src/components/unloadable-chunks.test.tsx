// @vitest-environment happy-dom
/** The part of the page bar that arrives on demand, when it cannot be loaded. */

import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createTranslator } from 'pdf-shared';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PageNavigation } from './PageNavigation';

const unloadable = vi.hoisted(() => () => {
  throw new TypeError('Failed to fetch dynamically imported module: /editor/assets/x-1.js');
});
vi.mock('pdf-ui/zoom', () => ({ ZoomMenu: unloadable }));

const t = createTranslator('en');

beforeEach(() => {
  // React logs a caught render error; the menu here throws on purpose.
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Reflect.deleteProperty(navigator, 'onLine');
});

it('keeps the zoom as plain text, with the zoom buttons beside it', async () => {
  const onZoomChange = vi.fn();
  render(
    <PageNavigation
      t={t}
      currentPage={0}
      pageCount={5}
      onGoToPage={vi.fn()}
      zoom={1}
      onZoomChange={onZoomChange}
      onToggleFullscreen={vi.fn()}
    />,
  );
  // The menu's chunk settles in a later task than the first paint.
  await vi.waitFor(() => expect(console.error).toHaveBeenCalled());
  expect(screen.getByText('100%')).toBeTruthy();
  await userEvent.click(screen.getByRole('button', { name: t('nav.zoomIn') }));
  expect(onZoomChange).toHaveBeenCalledTimes(1);
});
