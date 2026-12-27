// @vitest-environment happy-dom
/**
 * The left panel is on screen exactly while the shell store says so and a document with an engine
 * handle is open; what the user does in it reaches the viewer, the stores and the shell's actions as
 * the exact calls the shell wires. The panel's internals are pdf-ui's own (and tested there); here it
 * is a stand-in that exposes the props the shell wires.
 */

import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { PdfDocumentHandle } from 'pdf-core/engines/pdfjs-handle';
import { SessionStore } from 'pdf-model';
import { createTranslator } from 'pdf-shared';
import type { ViewerApi } from 'pdf-ui/viewer';
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';
import { bumpHandleVersion, coreStore, initialCoreState } from '../core/core-store';
import { adoptHandle, dropHandle } from '../core/handles';
import { clearToasts, initialToastState, toastStore } from '../core/toast-store';
import { COMPACT_QUERY } from '../core/use-media-query';
import { formsStore, initialFormsState } from '../forms/forms-store';
import { annotationMark, writeMarks } from '../marks/marks-fixtures';
import { initialOpenState, openStore } from '../open/open-store';
import { initialSaveState, saveStore, viewerChanged } from '../save/save-store';
import { findStore } from '../search/find-store';
import { LeftPanelSurface, type LeftPanelSurfaceProps } from './LeftPanelSurface';
import { initialShellState, setTask, shellStore } from './shell-store';

type PanelProps = {
  document: unknown;
  currentPage: number;
  selectedPages: readonly number[];
  editing: boolean;
  version: string;
  marks: readonly unknown[];
  view: string;
  overlay: boolean;
  searchQuery: string;
  onClose: () => void;
  onSelectionChange: (pages: readonly number[]) => void;
  onPageAction: (action: string) => void;
  onGoToPage: (page: number) => void;
  onNotice: (message: string) => void;
  onHighlightQuery: (query: string, occurrence: number) => void;
  onLayersChanged: () => void;
  onEditOutline: () => void;
  onWriteLayers: (request: unknown) => void;
  onAddAttachments: (files: readonly File[]) => void;
  onRemoveAttachments: (names: readonly string[]) => void;
  onViewChange: (view: string) => void;
};

const panel = vi.hoisted(() => ({ latest: null as unknown }));
vi.mock('pdf-ui/left-panel', async () => {
  const { createElement } = await import('react');
  const button = (label: string, onClick: () => void) =>
    createElement('button', { type: 'button', key: label, onClick }, label);
  return {
    LeftPanel: (props: PanelProps) => {
      panel.latest = props;
      return createElement(
        'section',
        {
          'aria-label': 'left panel stand-in',
          'data-editing': String(props.editing),
          'data-page': String(props.currentPage),
          'data-selected': props.selectedPages.join(','),
          'data-version': props.version,
          'data-marks': String(props.marks.length),
          'data-view': props.view,
          'data-overlay': String(props.overlay),
          'data-query': props.searchQuery,
        },
        button('hide', props.onClose),
        button('select pages', () => props.onSelectionChange([1, 2])),
        button('page action', () => props.onPageAction('rotate')),
        button('go to page', () => props.onGoToPage(3)),
        button('notice', () => props.onNotice('panel said')),
        button('highlight', () => props.onHighlightQuery('needle', 2)),
        button('layers changed', props.onLayersChanged),
        button('edit outline', props.onEditOutline),
        button('write layers', () => props.onWriteLayers({ hidden: ['L1'] })),
        button('add attachments', () => props.onAddAttachments([new File(['x'], 'x.txt')])),
        button('remove attachments', () => props.onRemoveAttachments(['x.txt'])),
        button('change view', () => props.onViewChange('outline')),
      );
    },
  };
});

const t = createTranslator('en');

/** The window is, or is not, too narrow for a panel beside the page. */
function compact(matches: boolean): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: matches && query === COMPACT_QUERY,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
}

const handle = { id: 'handle' } as unknown as PdfDocumentHandle;
let session: SessionStore;
let tabId: string;
let actions: {
  runPageAction: Mock;
  openDialog: Mock;
  writeLayers: Mock;
  attachments: { write: Mock };
};

function viewerStub() {
  return {
    document: handle,
    goToPage: vi.fn(),
    find: vi.fn(),
    refreshOptionalContent: vi.fn(async () => undefined),
  };
}

function renderPanel() {
  return render(
    <LeftPanelSurface
      session={session}
      tier="desktop"
      t={t}
      actions={actions as unknown as LeftPanelSurfaceProps['actions']}
    />,
  );
}

function openTab() {
  const tab = session.openDocument({ name: 'a.pdf', bytes: new Uint8Array([1]), sha256: 'a', pageCount: 3 });
  tabId = tab.id;
  adoptHandle(tab.id, handle);
  return tab;
}

beforeEach(() => {
  coreStore.set(initialCoreState());
  clearToasts();
  toastStore.set(initialToastState());
  localStorage.clear();
  shellStore.set({ ...initialShellState(), leftPanel: { open: true, view: 'pages' } });
  compact(false);
  saveStore.set(initialSaveState());
  openStore.set(initialOpenState());
  formsStore.set(initialFormsState());
  session = new SessionStore();
  actions = {
    runPageAction: vi.fn(),
    openDialog: vi.fn(),
    writeLayers: vi.fn(async () => undefined),
    attachments: { write: vi.fn(async () => undefined) },
  };
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  if (tabId !== undefined) dropHandle(tabId);
});

describe('LeftPanelSurface visibility', () => {
  it('shows nothing while the left panel is closed', () => {
    openTab();
    shellStore.set({ leftPanel: { open: false, view: 'pages' } });
    renderPanel();
    expect(screen.queryByLabelText('left panel stand-in')).toBeNull();
  });

  it('shows nothing with no document open', () => {
    renderPanel();
    expect(screen.queryByLabelText('left panel stand-in')).toBeNull();
  });

  it('shows nothing until the open document has an engine handle', () => {
    const tab = session.openDocument({
      name: 'a.pdf',
      bytes: new Uint8Array([1]),
      sha256: 'a',
      pageCount: 1,
    });
    tabId = tab.id;
    renderPanel();
    expect(screen.queryByLabelText('left panel stand-in')).toBeNull();
    adoptHandle(tab.id, handle);
    act(() => bumpHandleVersion());
    expect(screen.getByLabelText('left panel stand-in')).toBeTruthy();
  });

  it('hides when the panel asks to be closed', async () => {
    openTab();
    renderPanel();
    await userEvent.click(screen.getByRole('button', { name: 'hide' }));
    expect(shellStore.get().leftPanel.open).toBe(false);
    expect(screen.queryByLabelText('left panel stand-in')).toBeNull();
  });
});

describe('LeftPanelSurface panel inputs', () => {
  it('hands the panel the document, the page, the selection, the version and the visible marks', () => {
    const tab = openTab();
    writeMarks(session, tab.id, { annotations: [annotationMark('a1')], measures: [], redactions: [] });
    saveStore.set({ currentPage: 4 });
    openStore.set({ selectedPages: [0, 2] });
    findStore.set({ query: 'needle' });
    renderPanel();
    const view = screen.getByLabelText('left panel stand-in');
    expect(panel.latest).toMatchObject({ document: handle });
    expect(view.dataset.page).toBe('4');
    expect(view.dataset.selected).toBe('0,2');
    expect(view.dataset.marks).toBe('1');
    expect(view.dataset.version).toBe(session.active?.working.stateId);
    expect(view.dataset.view).toBe('pages');
    expect(view.dataset.query).toBe('needle');
  });

  it('lets the panel edit only once the viewer shows this document', () => {
    openTab();
    renderPanel();
    expect(screen.getByLabelText('left panel stand-in').dataset.editing).toBe('false');
    act(() => viewerChanged(viewerStub() as unknown as ViewerApi));
    expect(screen.getByLabelText('left panel stand-in').dataset.editing).toBe('true');
  });

  it('lies over the page in a compact window, makes way for the page it goes to, and is not there in the organiser', async () => {
    compact(true);
    openTab();
    const viewer = viewerStub();
    act(() => viewerChanged(viewer as unknown as ViewerApi));
    renderPanel();
    expect(screen.getByLabelText('left panel stand-in').dataset.overlay).toBe('true');
    await userEvent.click(screen.getByRole('button', { name: 'go to page' }));
    expect(viewer.goToPage).toHaveBeenCalledWith(3);
    expect(screen.queryByLabelText('left panel stand-in')).toBeNull();

    act(() => {
      setTask('pages');
      shellStore.set({ leftPanel: { open: true, view: 'pages' } });
    });
    expect(screen.queryByLabelText('left panel stand-in')).toBeNull();
  });

  it('stays beside the page when it goes to one, and under the organiser', async () => {
    openTab();
    renderPanel();
    expect(screen.getByLabelText('left panel stand-in').dataset.overlay).toBe('false');
    await userEvent.click(screen.getByRole('button', { name: 'go to page' }));
    act(() => setTask('pages'));
    expect(screen.getByLabelText('left panel stand-in')).toBeTruthy();
  });
});

describe('LeftPanelSurface handlers', () => {
  it('writes the page selection, the view and the notice the panel reports to the stores', async () => {
    openTab();
    renderPanel();
    await userEvent.click(screen.getByRole('button', { name: 'select pages' }));
    expect(openStore.get().selectedPages).toEqual([1, 2]);
    await userEvent.click(screen.getByRole('button', { name: 'change view' }));
    expect(shellStore.get().leftPanel).toEqual({ open: true, view: 'outline' });
    await userEvent.click(screen.getByRole('button', { name: 'notice' }));
    expect(toastStore.get().toast).toMatchObject({ kind: 'problem', text: 'panel said' });
  });

  it('routes the panel requests to the shell actions', async () => {
    openTab();
    renderPanel();
    await userEvent.click(screen.getByRole('button', { name: 'page action' }));
    expect(actions.runPageAction).toHaveBeenCalledWith('rotate');
    await userEvent.click(screen.getByRole('button', { name: 'edit outline' }));
    expect(actions.openDialog).toHaveBeenLastCalledWith('outline-edit');
    await userEvent.click(screen.getByRole('button', { name: 'write layers' }));
    expect(actions.writeLayers).toHaveBeenCalledWith({ hidden: ['L1'] });
    const file = new File(['x'], 'x.txt');
    act(() => (panel.latest as PanelProps).onAddAttachments([file]));
    expect(actions.attachments.write).toHaveBeenLastCalledWith({ add: [file] });
    await userEvent.click(screen.getByRole('button', { name: 'remove attachments' }));
    expect(actions.attachments.write).toHaveBeenLastCalledWith({ remove: ['x.txt'] });
  });

  it('drives the viewer for page jumps, searches and layer refreshes', async () => {
    openTab();
    const viewer = viewerStub();
    act(() => viewerChanged(viewer as unknown as ViewerApi));
    renderPanel();
    await userEvent.click(screen.getByRole('button', { name: 'go to page' }));
    expect(viewer.goToPage).toHaveBeenCalledWith(3);
    await userEvent.click(screen.getByRole('button', { name: 'highlight' }));
    expect(viewer.find).toHaveBeenCalledWith('needle', 2);
    await userEvent.click(screen.getByRole('button', { name: 'layers changed' }));
    expect(viewer.refreshOptionalContent).toHaveBeenCalledTimes(1);
  });

  it('does nothing for viewer requests while no viewer is mounted', async () => {
    openTab();
    renderPanel();
    await userEvent.click(screen.getByRole('button', { name: 'go to page' }));
    await userEvent.click(screen.getByRole('button', { name: 'highlight' }));
    await userEvent.click(screen.getByRole('button', { name: 'layers changed' }));
    expect(screen.getByLabelText('left panel stand-in')).toBeTruthy();
    expect(toastStore.get().toast).toBeNull();
  });
});
