// @vitest-environment happy-dom
/** One line under the tool row: a protected copy before an XFA form before an update. */

import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { PdfDocumentHandle } from 'pdf-core/engines/pdfjs-handle';
import { SessionStore, type SessionTab } from 'pdf-model';
import { createTranslator } from 'pdf-shared';
import type { ViewerApi } from 'pdf-ui/viewer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { coreStore, initialCoreState, setBusy } from '../core/core-store';
import { adoptHandle, dropHandle } from '../core/handles';
import { formInventoryKey, formInventoryRead, formsStore, initialFormsState } from '../forms/forms-store';
import { initialOpenState, openStore } from '../open/open-store';
import { initialSaveState, saveStore, viewerChanged } from '../save/save-store';
import { NoticeRow } from './NoticeRow';
import { initialShellState, shellStore } from './shell-store';

const update = vi.hoisted(() => ({ available: true, reload: vi.fn() }));
vi.mock('../../serviceWorkerUpdate', () => ({
  useServiceWorkerUpdate: () => ({
    updateAvailable: update.available,
    reloadHeld: false,
    reloadToUpdate: update.reload,
    dismissUpdate: vi.fn(),
  }),
}));

const t = createTranslator('en');
const handle = { id: 'handle' } as unknown as PdfDocumentHandle;
const actions = { openDialog: vi.fn(), openXfaForm: vi.fn(), unlockActiveCopy: vi.fn(async () => undefined) };
let session: SessionStore;
let tab: SessionTab;

const lock = (locked: boolean) =>
  act(() => openStore.set({ lockedTabs: new Map(locked ? [[tab.id, 'secret']] : []) }));
const giveXfa = () =>
  act(() =>
    formInventoryRead({
      tabId: tab.id,
      key: formInventoryKey(tab),
      fields: [],
      xfa: { kind: 'static' },
    } as never),
  );

beforeEach(() => {
  vi.clearAllMocks();
  coreStore.set(initialCoreState());
  shellStore.set(initialShellState());
  openStore.set(initialOpenState());
  formsStore.set(initialFormsState());
  update.available = true;
  session = new SessionStore();
  tab = session.openDocument({ name: 'a.pdf', bytes: new Uint8Array([1]), sha256: 'a', pageCount: 1 });
  adoptHandle(tab.id, handle);
  saveStore.set(initialSaveState());
  viewerChanged({ document: handle } as unknown as ViewerApi);
});
afterEach(() => {
  cleanup();
  dropHandle(tab.id);
});

const mount = () => render(<NoticeRow session={session} tier="desktop" t={t} actions={actions} />);
const text = () => screen.getAllByRole('status').map((line) => line.textContent ?? '');

describe('NoticeRow', () => {
  it('shows one notice at a time, the most pressing first', () => {
    mount();
    expect(text()).toEqual([expect.stringContaining(t('update.available'))]);
    giveXfa();
    expect(text()).toEqual([expect.stringContaining(t('xfa.banner.static'))]);
    lock(true);
    expect(text()).toEqual([expect.stringContaining(t('locked.banner'))]);
    lock(false);
    expect(text()).toEqual([expect.stringContaining(t('xfa.banner.static'))]);
  });

  it('takes no room when there is nothing to say', () => {
    update.available = false;
    expect(mount().container.childElementCount).toBe(0);
  });

  it('opens an unlocked copy of a protected document, but not while an operation runs', async () => {
    lock(true);
    mount();
    const button = screen.getByRole('button', { name: t('locked.unlockCopy') });
    await userEvent.click(button);
    expect(actions.unlockActiveCopy).toHaveBeenCalledOnce();
    act(() => setBusy(true));
    expect(button).toHaveProperty('disabled', true);
  });

  it('shows the task of the form tools with the panel an XFA notice opens', async () => {
    giveXfa();
    mount();
    await userEvent.click(screen.getByRole('button', { name: t('xfa.banner.data') }));
    expect(actions.openDialog).toHaveBeenCalledWith('xfa-data');
    expect(shellStore.get().task).toBe('fill');
  });
});
