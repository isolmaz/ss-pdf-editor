// @vitest-environment happy-dom
/**
 * The page organiser as the shell hosts it: on screen exactly in the Pages task of a document with
 * an engine handle; given the page on screen, the selection, the marks and the version; its actions
 * reach the viewer, the stores and the shell's page actions as the exact calls the shell wires. The
 * grid's internals are pdf-ui's own (and tested there); here it is a stand-in that exposes the props
 * the shell wires.
 */

import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { PdfDocumentHandle } from 'pdf-core/engines/pdfjs-handle';
import { SessionStore } from 'pdf-model';
import { createTranslator } from 'pdf-shared';
import type { ViewerApi } from 'pdf-ui/viewer';
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';
import { bumpHandleVersion, coreStore, initialCoreState } from '../core/core-store';
import { adoptHandle, dropHandle } from '../core/handles';
import { formsStore, initialFormsState } from '../forms/forms-store';
import { annotationMark, writeMarks } from '../marks/marks-fixtures';
import { initialOpenState, openStore } from '../open/open-store';
import { initialSaveState, saveStore, viewerChanged } from '../save/save-store';
import { CANVAS_ID } from '../shell/canvas-focus';
import { initialShellState, setTask, shellStore } from '../shell/shell-store';
import { OrganizeSurface, type OrganizeSurfaceProps } from './OrganizeSurface';

type ViewProps = {
  document: unknown;
  currentPage: number;
  selectedPages: readonly number[];
  editing: boolean;
  version: string;
  marks: readonly unknown[];
  onSelectionChange: (pages: readonly number[]) => void;
  onOpenPage: (page: number) => void;
  onPageAction: (action: string) => void;
};

const view = vi.hoisted(() => ({ latest: null as unknown, broken: false }));
vi.mock('pdf-ui/organize', async (original) => {
  const { createElement } = await import('react');
  const button = (label: string, onClick: () => void) =>
    createElement('button', { type: 'button', key: label, onClick }, label);
  return {
    ...(await original<typeof import('pdf-ui/organize')>()),
    OrganizeView: (props: ViewProps) => {
      if (view.broken) throw new Error('offline');
      view.latest = props;
      return createElement(
        'section',
        {
          'aria-label': 'organize grid',
          'data-editing': String(props.editing),
          'data-page': String(props.currentPage),
          'data-selected': props.selectedPages.join(','),
          'data-version': props.version,
          'data-marks': String(props.marks.length),
        },
        button('select pages', () => props.onSelectionChange([1, 2])),
        button('open page', () => props.onOpenPage(3)),
        button('page action', () => props.onPageAction('rotate')),
      );
    },
  };
});

const t = createTranslator('en');
const handle = { id: 'handle' } as unknown as PdfDocumentHandle;
let session: SessionStore;
let tabIds: string[] = [];
let actions: { runPageAction: Mock };

function viewerStub() {
  return { document: handle, goToPage: vi.fn() };
}

function renderSurface() {
  return render(
    <OrganizeSurface
      session={session}
      tier="desktop"
      t={t}
      actions={actions as unknown as OrganizeSurfaceProps['actions']}
    />,
  );
}

function openTab(name = 'a.pdf') {
  const tab = session.openDocument({ name, bytes: new Uint8Array([1]), sha256: name, pageCount: 3 });
  tabIds.push(tab.id);
  adoptHandle(tab.id, handle);
  return tab;
}

beforeEach(() => {
  coreStore.set(initialCoreState());
  saveStore.set(initialSaveState());
  openStore.set(initialOpenState());
  formsStore.set(initialFormsState());
  shellStore.set(initialShellState());
  session = new SessionStore();
  actions = { runPageAction: vi.fn() };
});
afterEach(() => {
  cleanup();
  for (const id of tabIds) dropHandle(id);
  tabIds = [];
});

describe('OrganizeSurface visibility', () => {
  it('shows nothing in the other tasks', () => {
    openTab();
    renderSurface();
    expect(screen.queryByLabelText('organize grid')).toBeNull();
  });

  it('shows the grid in the Pages task, and takes it away with the task', async () => {
    openTab();
    renderSurface();
    act(() => setTask('pages'));
    expect(await screen.findByLabelText('organize grid')).toBeTruthy();
    act(() => setTask('annotate'));
    expect(screen.queryByLabelText('organize grid')).toBeNull();
  });

  it('shows nothing with no document open', () => {
    setTask('pages');
    renderSurface();
    expect(screen.queryByLabelText('organize grid')).toBeNull();
  });

  it('shows nothing until the open document has an engine handle', async () => {
    const tab = session.openDocument({
      name: 'a.pdf',
      bytes: new Uint8Array([1]),
      sha256: 'a',
      pageCount: 1,
    });
    tabIds.push(tab.id);
    act(() => setTask('pages'));
    renderSurface();
    expect(screen.queryByLabelText('organize grid')).toBeNull();
    adoptHandle(tab.id, handle);
    act(() => bumpHandleVersion());
    expect(await screen.findByLabelText('organize grid')).toBeTruthy();
  });
});

describe('OrganizeSurface that cannot be loaded', () => {
  beforeEach(() => {
    view.broken = true;
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    view.broken = false;
    vi.restoreAllMocks();
  });

  it('says so in the place of the pages, and shows them once a new try works', async () => {
    openTab();
    setTask('pages');
    renderSurface();
    const alert = await screen.findByRole('alert');
    expect(within(alert).getByRole('heading', { name: t('organize.failed') })).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: t('organize.retry') }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    view.broken = false;
    await userEvent.click(screen.getByRole('button', { name: t('organize.retry') }));
    expect(await screen.findByLabelText('organize grid')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('has a way back to the document', async () => {
    openTab();
    setTask('annotate');
    setTask('pages');
    renderSurface();
    await userEvent.click(await screen.findByRole('button', { name: t('organize.back') }));
    expect(shellStore.get().task).toBe('annotate');
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('OrganizeSurface inputs', () => {
  it('hands the grid the document, the page on screen, the selection, the version and the visible marks', async () => {
    const tab = openTab();
    writeMarks(session, tab.id, { annotations: [annotationMark('a1')], measures: [], redactions: [] });
    saveStore.set({ currentPage: 2 });
    openStore.set({ selectedPages: [0, 2] });
    setTask('pages');
    renderSurface();
    const grid = await screen.findByLabelText('organize grid');
    expect(view.latest).toMatchObject({ document: handle });
    expect(grid.dataset.page).toBe('2');
    expect(grid.dataset.selected).toBe('0,2');
    expect(grid.dataset.marks).toBe('1');
    expect(grid.dataset.version).toBe(session.active?.working.stateId);
  });

  it('lets the grid edit only once the viewer shows this document', async () => {
    openTab();
    setTask('pages');
    renderSurface();
    const grid = await screen.findByLabelText('organize grid');
    expect(grid.dataset.editing).toBe('false');
    act(() => viewerChanged(viewerStub() as unknown as ViewerApi));
    expect(grid.dataset.editing).toBe('true');
  });
});

describe('OrganizeSurface actions', () => {
  it('writes the selection to the open store the page panel shares', async () => {
    openTab();
    setTask('pages');
    renderSurface();
    await userEvent.click(await screen.findByRole('button', { name: 'select pages' }));
    expect(openStore.get().selectedPages).toEqual([1, 2]);
  });

  it('opens a page in the task the organiser was reached from, and keeps the selection', async () => {
    openTab();
    const viewer = viewerStub();
    act(() => viewerChanged(viewer as unknown as ViewerApi));
    openStore.set({ selectedPages: [1, 2] });
    setTask('annotate');
    setTask('pages');
    renderSurface();
    await userEvent.click(await screen.findByRole('button', { name: 'open page' }));
    expect(viewer.goToPage).toHaveBeenCalledExactlyOnceWith(3);
    expect(shellStore.get().task).toBe('annotate');
    expect(screen.queryByLabelText('organize grid')).toBeNull();
    expect(openStore.get().selectedPages).toEqual([1, 2]);
  });

  it('leaves the focus on the pages when what closed it goes with it, and on a control that stays', async () => {
    openTab();
    document.body.insertAdjacentHTML(
      'beforeend',
      `<main id="${CANVAS_ID}" tabindex="-1"><div data-page-scroller tabindex="-1"></div></main><button id="tab"></button>`,
    );
    const pages = document.querySelector<HTMLElement>('[data-page-scroller]');
    const tab = document.getElementById('tab');
    setTask('pages');
    renderSurface();
    await userEvent.click(await screen.findByRole('button', { name: 'open page' }));
    expect(document.activeElement).toBe(pages);

    act(() => setTask('pages'));
    tab?.focus();
    act(() => setTask('annotate'));
    expect(document.activeElement).toBe(tab);
    pages?.parentElement?.remove();
    tab?.remove();
  });

  it('does not fail when no viewer is mounted yet', async () => {
    openTab();
    setTask('pages');
    renderSurface();
    await userEvent.click(await screen.findByRole('button', { name: 'open page' }));
    expect(shellStore.get().task).toBe('edit');
  });

  it('runs the shell’s page action', async () => {
    openTab();
    setTask('pages');
    renderSurface();
    await userEvent.click(await screen.findByRole('button', { name: 'page action' }));
    expect(actions.runPageAction).toHaveBeenCalledExactlyOnceWith('rotate');
  });
});
