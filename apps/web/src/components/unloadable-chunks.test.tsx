// @vitest-environment happy-dom
/** The parts of the home screen and the page bar that arrive on demand, when they cannot be loaded. */

import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createTranslator } from 'pdf-shared';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { HomeScreen } from './HomeScreen';
import { PageNavigation } from './PageNavigation';

const unloadable = vi.hoisted(() => () => {
  throw new TypeError('Failed to fetch dynamically imported module: /editor/assets/x-1.js');
});
vi.mock('./HomeToolGrid', () => ({ default: unloadable }));
vi.mock('pdf-ui/zoom', () => ({ ZoomMenu: unloadable }));

const t = createTranslator('en');

beforeEach(() => {
  // React logs a caught render error; the parts here throw on purpose.
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Reflect.deleteProperty(navigator, 'onLine');
});

it('says why the tool list is not there and keeps the home screen', async () => {
  render(
    <HomeScreen
      t={t}
      onPickFiles={vi.fn()}
      onSelectRecent={vi.fn()}
      onStart={vi.fn()}
      commands={[]}
      standaloneCommands={new Set()}
      onRunCommand={vi.fn()}
      activeDocumentName={null}
      openIds={new Set()}
    />,
  );
  await userEvent.click(screen.getByRole('tab', { name: t('home.tab.tools') }));
  expect((await screen.findByRole('alert')).textContent).toBe(
    `${t('error.asset-offline.message')} ${t('error.asset-offline.hint')}`,
  );
  await userEvent.click(screen.getByRole('tab', { name: t('home.tab.start') }));
  expect(screen.getByText(t('home.start.blank.title'))).toBeTruthy();
});

it('raises no error of its own when the tool list fails to load ahead of the click', async () => {
  vi.resetModules();
  vi.doMock('./HomeToolGrid', () => {
    throw new TypeError('Failed to fetch dynamically imported module: /editor/assets/x-1.js');
  });
  const { HomeScreen: Fresh } = await import('./HomeScreen');
  const unhandled = vi.fn();
  process.on('unhandledRejection', unhandled);
  try {
    render(
      <Fresh
        t={t}
        onPickFiles={vi.fn()}
        onSelectRecent={vi.fn()}
        onStart={vi.fn()}
        commands={[]}
        standaloneCommands={new Set()}
        onRunCommand={vi.fn()}
        activeDocumentName={null}
        openIds={new Set()}
      />,
    );
    const tab = screen.getByRole('tab', { name: t('home.tab.tools') });
    await userEvent.hover(tab);
    // Only a later task shows whether the failed load was left unhandled.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(unhandled).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).toBeNull();
    await userEvent.click(tab);
    expect(await screen.findByRole('alert')).toBeTruthy();
  } finally {
    process.off('unhandledRejection', unhandled);
  }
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
