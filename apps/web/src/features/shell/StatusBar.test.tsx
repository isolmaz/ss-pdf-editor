// @vitest-environment happy-dom
/**
 * The bar under the document and the phone's page button: the page field, the buttons and menus that
 * run the shell's own commands, what is left of the bar in the page organiser, and the lines about
 * the document (limits, sensitive session, signatures).
 */

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { PdfDocumentHandle } from 'pdf-core/engines/pdfjs-handle';
import { SessionStore, workingBytesKey } from 'pdf-model';
import { createTranslator } from 'pdf-shared';
import type { ViewerApi } from 'pdf-ui/viewer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { recordingHost } from '../../command-host.fixtures';
import { buildCommands, type CommandHost } from '../../commands';
import { pendingOverlays } from '../../operations';
import { coreStore, initialCoreState } from '../core/core-store';
import { adoptHandle, dropHandle } from '../core/handles';
import { type DocumentFacts, factsStore } from '../facts/facts-store';
import { beginOpening, initialOpenState, openStore } from '../open/open-store';
import { initialSaveState, saveStore, viewerChanged } from '../save/save-store';
import { StatusBar } from './StatusBar';
import { initialShellState, setTask, shellStore } from './shell-store';
import { PageButton } from './ViewMenu';

const t = createTranslator('en');
let session: SessionStore;
let tabId: string;
let spread: 'single' | 'book';
const viewer = {
  goToPage: vi.fn(),
  setZoom: vi.fn(),
  getSpreadMode: () => spread,
};

beforeEach(() => {
  session = new SessionStore();
  const tab = session.openDocument({ name: 'a.pdf', bytes: new Uint8Array([1]), sha256: 'a', pageCount: 6 });
  tabId = tab.id;
  adoptHandle(tab.id, { id: 'handle' } as unknown as PdfDocumentHandle);
  spread = 'single';
  viewer.goToPage.mockReset();
  viewer.setZoom.mockReset();
  coreStore.set(initialCoreState());
  openStore.set(initialOpenState());
  saveStore.set(initialSaveState());
  viewerChanged(viewer as unknown as ViewerApi);
  shellStore.set(initialShellState());
  factsStore.set({ facts: null, failure: null });
});
afterEach(() => {
  cleanup();
  dropHandle(tabId);
});

function setup(overrides: Partial<CommandHost> = {}) {
  const { host, calls } = recordingHost({ t, ...overrides });
  return { props: { session, tier: 'desktop', t, commands: buildCommands(host) } as const, calls };
}

function showBar(overrides: Partial<CommandHost> = {}) {
  const { props, calls } = setup(overrides);
  return { ...render(<StatusBar {...props} />), calls, user: userEvent.setup() };
}

function showPageButton(overrides: Partial<CommandHost> = {}) {
  const { props, calls } = setup(overrides);
  return { ...render(<PageButton {...props} />), calls, user: userEvent.setup() };
}

const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;
const pageField = () => screen.getByRole('textbox', { name: 'Page number' }) as HTMLInputElement;

function withSignatures(signatures: readonly { integrity: string; changesAfterSigning: number }[]) {
  const tab = session.active;
  if (tab === null) throw new Error('no document');
  factsStore.set({
    facts: {
      tabId,
      bytesKey: workingBytesKey(tab),
      fonts: [],
      attachments: [],
      signatures,
      security: { encrypted: false, permissions: [] },
    } as unknown as DocumentFacts,
  });
}

it('walks the pages with its buttons, which stop at the ends', async () => {
  saveStore.set({ currentPage: 2 });
  const { user } = showBar();
  await user.click(button('Previous page'));
  await user.click(button('Next page'));
  expect(viewer.goToPage.mock.calls).toEqual([[1], [3]]);

  act(() => saveStore.set({ currentPage: 0 }));
  expect([button('Previous page').disabled, button('Next page').disabled]).toEqual([true, false]);
  act(() => saveStore.set({ currentPage: 5 }));
  expect([button('Previous page').disabled, button('Next page').disabled]).toEqual([false, true]);
});

it('goes to the page typed in the field, and shows the page on screen again when it is left', async () => {
  const { user } = showBar();
  expect(pageField().value).toBe('1');
  await user.clear(pageField());
  await user.type(pageField(), '4{Enter}');
  expect(viewer.goToPage).toHaveBeenCalledExactlyOnceWith(3);
  await user.clear(pageField());
  await user.type(pageField(), '2');
  await user.tab();
  expect(pageField().value).toBe('1');
  expect(viewer.goToPage).toHaveBeenCalledOnce();
});

it('goes nowhere on Enter while nothing has been typed in the field', async () => {
  const { user } = showBar();
  await user.click(pageField());
  await user.keyboard('{Enter}');
  expect(viewer.goToPage).not.toHaveBeenCalled();
  expect(screen.queryByRole('alert')).toBeNull();
});

describe('work that takes a while', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  const pass = (ms: number) => act(() => vi.advanceTimersByTime(ms));
  const work = () => screen.queryByRole('progressbar')?.getAttribute('aria-label') ?? null;

  it.each([
    [false, 'Opening b.pdf'],
    [true, 'Repairing b.pdf'],
  ])('names the file that is opened (repairing: %s), and its button gives it up', (repairing, label) => {
    const cancel = vi.fn();
    showBar();
    act(() => beginOpening({ name: 'b.pdf', repairing, cancel }));
    pass(399);
    expect(work()).toBeNull();
    pass(1);
    expect(work()).toBe(label);
    fireEvent.click(button('Cancel'));
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('stops the running operation, and says so until its engine lets go', () => {
    const operation = new AbortController();
    showBar();
    act(() => coreStore.set({ operation }));
    pass(400);
    expect(work()).toBe(t('op.running'));
    fireEvent.click(button('Stop'));
    expect(operation.signal.aborted).toBe(true);
    expect(button('Stopping…').disabled).toBe(true);
    act(() => coreStore.set({ operation: null, stopping: false }));
    expect(work()).toBeNull();
  });
});

it.each(['0', '7', '2x', '-1'])(
  'says why %s is no page, keeps it in the field and goes nowhere',
  async (typed) => {
    const { user } = showBar();
    await user.clear(pageField());
    await user.type(pageField(), `${typed}{Enter}`);
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toBe('Enter 1–6');
    expect(pageField().getAttribute('aria-describedby')).toBe(alert.id);
    expect(pageField().value).toBe(typed);
    expect(viewer.goToPage).not.toHaveBeenCalled();
  },
);

it('runs the commands of the library for the left panel, the zoom and the fits', async () => {
  const { user, calls } = showBar({ leftDock: false });
  expect(button('Show or hide left panel').getAttribute('aria-pressed')).toBe('false');
  for (const name of ['Show or hide left panel', 'Zoom out', 'Zoom in', 'Fit width', 'Fit page']) {
    await user.click(button(name));
  }
  expect(calls).toEqual([
    ['toggleLeftDock'],
    ['setZoom', 0.9],
    ['setZoom', 1.1],
    ['setZoom', 'page-width'],
    ['setZoom', 'page-fit'],
  ]);
});

it('offers no zoom past the range of the viewer', () => {
  saveStore.set({ zoom: 0.25 });
  showBar();
  expect([button('Zoom out').disabled, button('Zoom in').disabled]).toEqual([true, false]);
  act(() => saveStore.set({ zoom: 4 }));
  expect([button('Zoom out').disabled, button('Zoom in').disabled]).toEqual([false, true]);
});

it('keeps only the view menu in the page organiser, where no single page is on screen', () => {
  showBar();
  act(() => setTask('pages'));
  expect(screen.getAllByRole('button').map((entry) => entry.textContent)).toEqual(['View']);
  expect(screen.queryByRole('textbox')).toBeNull();
});

it('lists the layouts, the modes and the right panel in the view menu, with what is on marked', async () => {
  spread = 'book';
  const { user, calls } = showBar({ reading: true, magnifier: false, rightPanel: false });
  await user.click(button('View'));
  const menu = await screen.findByRole('menu', { name: 'View' });
  const states = [...menu.querySelectorAll('[role^="menuitem"]:not([aria-label])')].map((item) => [
    item.firstElementChild?.nextElementSibling?.textContent,
    item.getAttribute('role'),
    item.getAttribute('aria-checked'),
  ]);
  expect(states).toEqual([
    ['Single page', 'menuitemradio', 'false'],
    ['Two pages', 'menuitemradio', 'true'],
    ['Reading mode', 'menuitemcheckbox', 'true'],
    ['Full screen', 'menuitem', null],
    ['Magnifier', 'menuitemcheckbox', 'false'],
    ['Snapshot', 'menuitem', null],
    ['Show or hide right panel', 'menuitemcheckbox', 'false'],
  ]);
  await user.click(within(menu).getByRole('menuitemradio', { name: /Single page/ }));
  expect(calls).toEqual([['setSpread', 'single']]);
});

it('says for as long as it is so that the session is sensitive', () => {
  showBar();
  expect(screen.queryByText('Sensitive session is on')).toBeNull();
  act(() => session.setSensitive(tabId, true));
  expect(screen.getByText(t('redact.sensitive.on'))).toBeTruthy();
});

it('says that marked areas wait once their tool is put away, and leads back to them', async () => {
  const { user } = showBar();
  act(() =>
    session.setOverlays(
      tabId,
      {
        ...pendingOverlays(session.active),
        redactions: [{ id: 'r', mark: { pageIndex: 0, rect: [0, 0, 1, 1] } }],
      } as never,
      'panel.redaction',
    ),
  );
  expect(screen.getByText(t('redact.waiting', { count: 1 }))).toBeTruthy();
  await user.click(screen.getByRole('button', { name: t('redact.review') }));
  expect(coreStore.get().canvasTool).toBe('redact');
  // The panel of the tool says it now.
  expect(screen.queryByText(t('redact.waiting', { count: 1 }))).toBeNull();
});

it('tells a broken signature from one with later changes and from an intact one', () => {
  showBar();
  const line = (key: 'status.signatures' | 'status.signatureModified', count: number) => t(key, { count });
  act(() => withSignatures([{ integrity: 'valid', changesAfterSigning: 0 }]));
  expect(screen.getByText(line('status.signatures', 1))).toBeTruthy();
  act(() =>
    withSignatures([
      { integrity: 'valid', changesAfterSigning: 2 },
      { integrity: 'valid', changesAfterSigning: 1 },
    ]),
  );
  expect(screen.getByText(line('status.signatureModified', 2))).toBeTruthy();
  act(() =>
    withSignatures([
      { integrity: 'valid', changesAfterSigning: 2 },
      { integrity: 'invalid', changesAfterSigning: 0 },
    ]),
  );
  expect(screen.getByText(t('status.signatureBroken'))).toBeTruthy();
  expect(screen.queryByText(line('status.signatureModified', 2))).toBeNull();
});

it('opens the view sheet from the page button of the phone, with what the bar and the left panel have', async () => {
  saveStore.set({ currentPage: 1 });
  const { user, calls } = showPageButton();
  const opener = button('Page 2 of 6. View options');
  expect(opener.textContent).toBe('2 / 6');
  await user.click(opener);
  const sheet = await screen.findByRole('dialog', { name: 'View' });
  const rows = within(sheet)
    .getAllByRole('button')
    .filter((entry) => entry.getAttribute('aria-label') === null);
  expect(rows.map((entry) => entry.textContent)).toEqual([
    t('viewer.zoomReset'),
    'Fit width',
    'Fit page',
    'Outline',
    'Layers',
    'Attachments',
    'Signatures',
    'Single page',
    'Two pages',
    'Reading mode',
    'Full screen',
    'Magnifier',
    'Snapshot',
  ]);
  expect(within(sheet).getByRole('button', { name: 'Single page' }).getAttribute('aria-pressed')).toBe(
    'true',
  );
  await user.click(within(sheet).getByRole('button', { name: 'Outline' }));
  expect(calls).toEqual([['openLeftTab', 'outline']]);
  expect(screen.queryByRole('dialog', { name: 'View' })).toBeNull();
});

it('zooms in steps from the view sheet, which stays open, within the range of the viewer', async () => {
  saveStore.set({ zoom: 0.9 });
  const { user, calls } = showPageButton();
  await user.click(button('Page 1 of 6. View options'));
  const sheet = await screen.findByRole('dialog', { name: 'View' });
  expect(within(sheet).getByText('90%')).toBeTruthy();
  await user.click(button('Zoom in'));
  await user.click(button('Zoom out'));
  expect(calls.map(([name]) => name)).toEqual(['setZoom', 'setZoom']);
  expect(screen.getByRole('dialog', { name: 'View' })).toBe(sheet);
  act(() => saveStore.set({ zoom: 4 }));
  expect([button('Zoom out').disabled, button('Zoom in').disabled]).toEqual([false, true]);
});

it('closes the view sheet from its close button, and leaves the page as it was', async () => {
  const { user, calls } = showPageButton();
  await user.click(button('Page 1 of 6. View options'));
  await user.click(await screen.findByRole('button', { name: t('panel.close') }));
  expect(screen.queryByRole('dialog', { name: 'View' })).toBeNull();
  expect([calls, viewer.goToPage.mock.calls]).toEqual([[], []]);
});

it('leaves the page button out of the page organiser', () => {
  showPageButton();
  act(() => setTask('pages'));
  expect(screen.queryByRole('button')).toBeNull();
});

it('goes to the page typed in the view sheet and closes it', async () => {
  const { user } = showPageButton();
  await user.click(button('Page 1 of 6. View options'));
  await user.clear(pageField());
  await user.type(pageField(), '5{Enter}');
  expect(viewer.goToPage).toHaveBeenCalledExactlyOnceWith(4);
  expect(screen.queryByRole('dialog', { name: 'View' })).toBeNull();
});
