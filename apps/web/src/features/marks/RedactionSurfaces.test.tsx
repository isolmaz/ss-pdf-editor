// @vitest-environment happy-dom
/**
 * The redaction feature's markup as the user meets it: the layer that marks areas only while the
 * redact tool is armed and marking is allowed, and the panel of the areas that wait to be erased.
 */

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SessionStore } from 'pdf-model';
import type { ViewerApi } from 'pdf-ui/viewer';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { pendingOverlays } from '../../operations';
import { coreStore, initialCoreState, selectTool } from '../core/core-store';
import { existingTarget, redactionTarget, t } from './marks-fixtures';
import { initialMarksState, marksStore } from './marks-store';
import { RedactionMarkLayer, RedactionSettings } from './RedactionSurfaces';
import { writeRedactions } from './redaction';

const viewer = {
  pointToPage: vi.fn<ViewerApi['pointToPage']>(() => null),
  pageGeometry: () => ({ x: 0, y: 0, width: 600, height: 800, rotation: 0 }),
  pageRect: () => ({ x: 0, y: 0, width: 600, height: 800 }),
  containerRect: () => ({ x: 0, y: 0, width: 600, height: 800 }),
} as unknown as ViewerApi;

// The panel is lazy: its module is loaded up front, so the first test does not pay for a cold import.
beforeAll(async () => {
  await import('pdf-ui/panels');
}, 120_000);

beforeEach(() => {
  coreStore.set(initialCoreState());
  marksStore.set(initialMarksState());
});
afterEach(cleanup);

describe('RedactionMarkLayer', () => {
  function mount(enabled = true) {
    const session = new SessionStore();
    session.openDocument({ name: 'a.pdf', bytes: new Uint8Array([1]), sha256: 'h', pageCount: 1 });
    const view = render(<RedactionMarkLayer t={t} viewer={viewer} session={session} enabled={enabled} />);
    return { session, view };
  }

  it('shows nothing until the redact tool is armed', () => {
    const { view } = mount();
    expect(view.container.firstChild).toBeNull();
    act(() => selectTool('redact'));
    expect(view.container.firstChild).not.toBeNull();
  });

  it('marks the dragged area through the page mapping of the viewer, and stays armed for the next one', () => {
    HTMLElement.prototype.setPointerCapture = vi.fn();
    HTMLElement.prototype.hasPointerCapture = vi.fn(() => false);
    vi.mocked(viewer.pointToPage).mockImplementation((x, y) => ({ pageIndex: 0, x, y }));
    selectTool('redact');
    const { session, view } = mount();
    const layer = view.container.querySelector('[data-redaction-layer]') as HTMLElement;
    expect(within(layer).getByText(t('redact.mode.box'))).toBeTruthy();
    fireEvent.pointerDown(layer, { button: 0, clientX: 10, clientY: 10, pointerId: 1 });
    fireEvent.pointerMove(layer, { clientX: 50, clientY: 30, pointerId: 1 });
    fireEvent.pointerUp(layer, { clientX: 50, clientY: 30, pointerId: 1 });
    const marks = pendingOverlays(session.active).redactions;
    expect(marks).toHaveLength(1);
    expect(marks[0]?.mark).toEqual({ pageIndex: 0, space: 'app-v1', rect: [10, 10, 50, 30] });
    expect(coreStore.get().canvasTool).toBe('redact');
  });

  it('shows nothing on a document that cannot be marked, even with the tool armed', () => {
    selectTool('redact');
    const { view } = mount(false);
    expect(view.container.firstChild).toBeNull();
  });
});

describe('RedactionSettings', () => {
  async function mount(over: { canEdit?: boolean } = {}) {
    const session = new SessionStore();
    session.openDocument({ name: 'a.pdf', bytes: new Uint8Array([1]), sha256: 'h', pageCount: 3 });
    writeRedactions(session, () => [
      { id: 'r1', mark: { pageIndex: 0, space: 'app-v1', rect: [0, 0, 10, 10] } },
      { id: 'r2', mark: { pageIndex: 2, space: 'app-v1', rect: [0, 0, 10, 10] } },
    ]);
    marksStore.set({ targets: [redactionTarget('r1'), existingTarget('e1'), redactionTarget('r2')] });
    const actions = { removeTargets: vi.fn(() => true), openDialog: vi.fn() };
    render(<RedactionSettings t={t} session={session} canEdit={over.canEdit ?? true} actions={actions} />);
    await screen.findByRole('list', { name: t('redact.count', { count: 2 }) });
    return actions;
  }

  it('removes one area through the one removal intent', async () => {
    const { removeTargets } = await mount();
    await userEvent.click(
      screen.getByRole('button', { name: `${t('redact.removeMark')}: ${t('redact.row', { page: 3 })}` }),
    );
    expect(removeTargets).toHaveBeenCalledWith(['redaction:r2']);
  });

  it('clears the marked areas and no other mark', async () => {
    const { removeTargets } = await mount();
    await userEvent.click(screen.getByRole('button', { name: t('redact.clearAll') }));
    expect(removeTargets).toHaveBeenCalledWith(['redaction:r1', 'redaction:r2']);
  });

  it('erases through the redaction run, with the chosen values', async () => {
    const { openDialog } = await mount();
    await userEvent.click(screen.getByRole('button', { name: t('tool.redact.apply') }));
    expect(openDialog).toHaveBeenCalledExactlyOnceWith('redact', { imageMethod: 'pixels', clean: [] });
  });

  it('erases nothing on a document that cannot be edited', async () => {
    await mount({ canEdit: false });
    expect(screen.getByRole('button', { name: t('tool.redact.apply') }).hasAttribute('disabled')).toBe(true);
  });
});
