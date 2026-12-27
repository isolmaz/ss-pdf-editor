// @vitest-environment happy-dom
/**
 * The redaction feature's markup as the user meets it: the layer that marks areas only while the
 * redact tool is armed and marking is allowed, and the panel of the areas that wait to be erased.
 */

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { PdfDocumentHandle } from 'pdf-core/engines/pdfjs-handle';
import { SessionStore } from 'pdf-model';
import { dialogById } from 'pdf-ui/ui';
import type { ViewerApi } from 'pdf-ui/viewer';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { pendingOverlays } from '../../operations';
import { coreStore, initialCoreState, selectTool } from '../core/core-store';
import { adoptHandle, dropHandle } from '../core/handles';
import { viewerChanged } from '../save/save-store';
import { existingTarget, redactionTarget, t } from './marks-fixtures';
import { initialMarksState, marksStore } from './marks-store';
import { RedactionMarkLayer, RedactionSettings } from './RedactionSurfaces';
import { writeRedactions } from './redaction';
import { DEFAULT_REDACTION_CHOICES, initialRedactionState, redactionStore } from './redaction-store';
import { resizeTarget } from './resize-target';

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
  redactionStore.set(initialRedactionState());
});
afterEach(cleanup);

describe('RedactionMarkLayer', () => {
  function mount(enabled = true) {
    const session = new SessionStore();
    session.openDocument({ name: 'a.pdf', bytes: new Uint8Array([1]), sha256: 'h', pageCount: 1 });
    const view = render(
      <RedactionMarkLayer t={t} viewer={viewer} session={session} enabled={enabled} suspended={false} />,
    );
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
    const open = () =>
      render(<RedactionSettings t={t} session={session} canEdit={over.canEdit ?? true} actions={actions} />);
    open();
    await screen.findByRole('list', { name: t('redact.count', { count: 2 }) });
    return { ...actions, session, open };
  }

  it('removes one area through the one removal intent', async () => {
    const { removeTargets } = await mount();
    await userEvent.click(
      screen.getByRole('button', { name: `${t('redact.removeMark')}: ${t('redact.row', { page: 3 })}` }),
    );
    expect(removeTargets).toHaveBeenCalledWith(['redaction:r2']);
  });

  it('goes to the page of the area that is clicked', async () => {
    await mount();
    const goToPage = vi.fn();
    act(() => viewerChanged({ ...viewer, goToPage }));
    await userEvent.click(screen.getByRole('button', { name: t('redact.row', { page: 3 }) }));
    expect(goToPage).toHaveBeenCalledExactlyOnceWith(2);
    act(() => viewerChanged(null));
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

  /** The panel as it opens: its picture choice and which boxes are ticked. */
  const shownChoices = () => [
    screen.getByRole<HTMLSelectElement>('combobox', { name: t('redact.images') }).value,
    ...[t('redact.alsoInfo'), t('redact.alsoAttachments')].map(
      (name) => screen.getByRole<HTMLInputElement>('checkbox', { name }).checked,
    ),
  ];

  it('keeps what was chosen for the document while the panel is closed, and starts another from the defaults', async () => {
    const { session, openDialog, open } = await mount();
    const first = session.active?.id ?? '';
    await userEvent.selectOptions(screen.getByRole('combobox', { name: t('redact.images') }), 'remove');
    await userEvent.click(screen.getByRole('checkbox', { name: t('redact.alsoInfo') }));
    await userEvent.click(screen.getByRole('checkbox', { name: t('redact.alsoAttachments') }));

    cleanup();
    open();
    expect(shownChoices()).toEqual(['remove', true, true]);
    await userEvent.click(screen.getByRole('button', { name: t('tool.redact.apply') }));
    expect(openDialog).toHaveBeenLastCalledWith('redact', {
      imageMethod: 'remove',
      clean: ['info', 'attachments'],
    });

    act(() => {
      session.openDocument({ name: 'b.pdf', bytes: new Uint8Array([2]), sha256: 'i', pageCount: 1 });
    });
    expect(shownChoices()).toEqual(['pixels', false, false]);
    act(() => session.setActive(first));
    expect(shownChoices()).toEqual(['remove', true, true]);
  });

  it('names a mark by the words it covers now, after a resize and after undoing it', async () => {
    const { session } = await mount();
    // One line of ten glyphs, each 10 px wide, at the top of page 1.
    const text = document.createElement('div');
    text.dataset.activeViewer = '';
    text.innerHTML = '<div class="textLayer"><span>abcdefghij</span></div>';
    document.body.append(text);
    const line = text.querySelector('span') as HTMLElement;
    line.getBoundingClientRect = () => new DOMRect(0, 0, 100, 10);
    vi.spyOn(Range.prototype, 'getBoundingClientRect').mockImplementation(function (this: Range) {
      return new DOMRect(this.startOffset * 10, 0, 10, 10);
    });
    const row = () => screen.getAllByRole('listitem')[0]?.textContent;
    const named = (words: string) => t('redact.rowText', { page: 1, text: words });
    const tabId = session.active?.id ?? '';
    const handle = { numPages: 3 } as unknown as PdfDocumentHandle;
    adoptHandle(tabId, handle);
    let onScreen = true;
    const pageRect = () => (onScreen ? viewer.pageRect(0) : null);
    act(() => viewerChanged({ ...viewer, document: handle, pageRect }));
    act(() => writeRedactions(session, (marks) => [...marks]));
    expect(row()).toBe(named('a'));

    marksStore.set({ targets: [redactionTarget('r1')] });
    const host = { session, t, writeFileAnnotation: vi.fn() };
    act(() => resizeTarget(host, redactionTarget('r1').key, [0, 0, 40, 10]));
    expect(row()).toBe(named('abcd'));
    act(() => void session.undo(tabId));
    expect(row()).toBe(named('a'));

    // A page that is not on the screen shows no words: the row does not keep the old ones.
    onScreen = false;
    act(() => resizeTarget(host, redactionTarget('r1').key, [0, 0, 60, 10]));
    expect(row()).toBe(t('redact.row', { page: 1 }));
    act(() => viewerChanged(null));
    dropHandle(tabId);
    text.remove();
    vi.restoreAllMocks();
  });

  it('reads no words while an operation changes the document, only once the new pages show', async () => {
    const session = new SessionStore();
    session.openDocument({ name: 'a.pdf', bytes: new Uint8Array([1]), sha256: 'h', pageCount: 2 });
    const text = document.createElement('div');
    text.dataset.activeViewer = '';
    text.innerHTML = '<div class="textLayer"><span>Public</span></div>';
    document.body.append(text);
    const line = text.querySelector('span') as HTMLElement;
    line.getBoundingClientRect = () => new DOMRect(0, 0, 100, 10);
    vi.spyOn(Range.prototype, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, 5, 5));
    // The marks of the new version arrive while the old document is on screen, and is still the tab's.
    const handle = { numPages: 2 } as unknown as PdfDocumentHandle;
    adoptHandle(session.active?.id ?? '', handle);
    viewerChanged({ ...viewer, document: handle });
    writeRedactions(session, () => [
      { id: 'r1:0', mark: { pageIndex: 0, space: 'app-v1', rect: [0, 0, 10, 10] } },
    ]);
    const actions = { removeTargets: vi.fn(() => true), openDialog: vi.fn() };
    const ui = (canEdit: boolean) => (
      <RedactionSettings t={t} session={session} canEdit={canEdit} actions={actions} />
    );
    const { rerender } = render(ui(false));
    const row = async () => (await screen.findByRole('listitem')).textContent;
    expect(await row()).toBe(t('redact.row', { page: 1 }));

    // The new pages are shown before their text is drawn.
    const drawn = text.firstElementChild as HTMLElement;
    drawn.remove();
    line.textContent = 'Secret';
    rerender(ui(true));
    expect(await row()).toBe(t('redact.row', { page: 1 }));
    text.append(document.createElement('canvas'));
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(await row()).toBe(t('redact.row', { page: 1 }));
    text.append(drawn);
    await vi.waitFor(async () => {
      expect(await row()).toBe(t('redact.rowText', { page: 1, text: 'Secret' }));
    });
    act(() => viewerChanged(null));
    dropHandle(session.active?.id ?? '');
    text.remove();
    vi.restoreAllMocks();
  });

  it('starts from what the operation itself starts from', async () => {
    const operation = await dialogById('redact');
    const defaults = Object.fromEntries(
      (operation?.fields ?? []).map((field) => [
        field.id,
        'defaultValue' in field ? field.defaultValue : null,
      ]),
    );
    expect(defaults).toEqual(DEFAULT_REDACTION_CHOICES);
  });

  it('erases nothing on a document that cannot be edited', async () => {
    await mount({ canEdit: false });
    expect(screen.getByRole('button', { name: t('tool.redact.apply') }).hasAttribute('disabled')).toBe(true);
  });
});
