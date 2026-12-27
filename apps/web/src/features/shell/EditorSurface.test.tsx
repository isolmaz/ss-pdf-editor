// @vitest-environment happy-dom
/**
 * The layout frame: which part is where, in which order they are read and focused, and what each is
 * handed. The parts are their own (and tested there); here each is a stand-in with its name.
 */

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { SessionStore } from 'pdf-model';
import { createTranslator } from 'pdf-shared';
import type { ViewerApi } from 'pdf-ui/viewer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exportStore, initialExportState } from '../export/export-store';
import { initialSaveState, saveStore, viewerChanged, viewerRef } from '../save/save-store';
import { EditorSurface, type EditorSurfaceProps } from './EditorSurface';
import { initialShellState, setTask, shellStore } from './shell-store';

type Props = Record<string, unknown>;
const parts = vi.hoisted(() => {
  const captured: Record<string, Record<string, unknown>> = {};
  const standIn = async (name: string) => {
    const { createElement } = await import('react');
    return {
      [name]: (props: Record<string, unknown>) => {
        captured[name] = props;
        return createElement('button', { type: 'button', 'data-part': name }, name);
      },
    };
  };
  return { captured, standIn };
});
vi.mock('./TopBar', () => parts.standIn('TopBar'));
vi.mock('./TaskRow', () => parts.standIn('TaskRow'));
vi.mock('./ToolRow', () => parts.standIn('ToolRow'));
vi.mock('./NoticeRow', () => parts.standIn('NoticeRow'));
vi.mock('./LeftPanelSurface', () => parts.standIn('LeftPanelSurface'));
vi.mock('./ViewerArea', () => parts.standIn('ViewerArea'));
vi.mock('./ViewMenu', () => parts.standIn('PageButton'));
vi.mock('./SidePanel', () => parts.standIn('SidePanel'));
vi.mock('./ToolStrip', () => parts.standIn('ToolStrip'));
vi.mock('./StatusBar', () => parts.standIn('StatusBar'));
vi.mock('../pages/OrganizeSurface', () => parts.standIn('OrganizeSurface'));
vi.mock('../reading/ReadingLayers', () => parts.standIn('ReadingLayers'));
vi.mock('../results/ResultsSurfaces', () => parts.standIn('PrintDialogHost'));

const t = createTranslator('en');
const props = {
  commands: [],
  runTool: vi.fn(),
  dialogContext: { name: 'context' },
  bar: { part: 'bar' },
  notices: { part: 'notices' },
  dock: { part: 'dock' },
  viewer: { part: 'viewer' },
  right: { part: 'right', currentBytes: vi.fn() },
  strip: { part: 'strip' },
  results: { readForPrint: vi.fn(), printProduced: vi.fn() },
};

/** A window with a phone's layout, or a wide one, that can change into the other. */
function stubWindow(phone: boolean) {
  const listeners = new Set<() => void>();
  let narrow = phone;
  vi.stubGlobal('matchMedia', () => ({
    get matches() {
      return narrow;
    },
    addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
  }));
  return (next: boolean) => {
    narrow = next;
    for (const listener of listeners) listener();
  };
}

const mount = (session = new SessionStore()) =>
  render(
    <EditorSurface
      session={session}
      tier="desktop"
      t={t}
      {...(props as unknown as Omit<EditorSurfaceProps, 'session' | 'tier' | 't'>)}
    />,
  );
const part = (name: string) => screen.getByText(name);
const order = () =>
  [...document.querySelectorAll<HTMLElement>('[data-part]')].map((element) => element.dataset.part);
const seen = (name: string) => parts.captured[name] as Props;

beforeEach(() => {
  shellStore.set(initialShellState());
  saveStore.set(initialSaveState());
  exportStore.set(initialExportState());
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('EditorSurface', () => {
  it('puts the parts in the order they are read on a wide window', () => {
    stubWindow(false);
    mount();
    expect(order().slice(0, 9)).toEqual([
      'TopBar',
      'TaskRow',
      'ToolRow',
      'NoticeRow',
      'LeftPanelSurface',
      'ViewerArea',
      'PageButton',
      'ReadingLayers',
      'OrganizeSurface',
    ]);
    expect(order().indexOf('SidePanel')).toBeGreaterThan(order().indexOf('ViewerArea'));
    expect(order().indexOf('StatusBar')).toBeGreaterThan(order().indexOf('SidePanel'));
  });

  it('puts the tools and the tasks after the page on the phone, where they are below it', () => {
    stubWindow(true);
    mount();
    const at = (name: string) => order().indexOf(name);
    expect([at('TopBar'), at('ViewerArea') < at('ToolStrip')]).toEqual([0, true]);
    expect([at('ToolRow') - at('ToolStrip'), at('TaskRow') - at('ToolRow')]).toEqual([1, 1]);
  });

  it('keeps the pages when the window becomes a phone’s, so they stay where they were read', () => {
    const resize = stubWindow(false);
    mount();
    const pages = part('ViewerArea');
    act(() => resize(true));
    expect(order().indexOf('TaskRow')).toBeGreaterThan(order().indexOf('ViewerArea'));
    expect(part('ViewerArea')).toBe(pages);
  });

  it('takes the focus from the panel and the pages while the organiser covers them', () => {
    stubWindow(false);
    mount();
    const covered = () =>
      ['LeftPanelSurface', 'ViewerArea', 'OrganizeSurface'].map(
        (name) => part(name).closest('[inert]') !== null,
      );
    expect(covered()).toEqual([false, false, false]);
    act(() => setTask('pages'));
    expect(covered()).toEqual([true, true, false]);
  });

  it('hands each part its own actions', () => {
    stubWindow(false);
    mount();
    expect(seen('TopBar').actions).toBe(props.bar);
    expect(seen('NoticeRow').actions).toBe(props.notices);
    expect(seen('LeftPanelSurface').actions).toBe(props.dock);
    expect(seen('OrganizeSurface').actions).toBe(props.dock);
    expect(seen('ViewerArea').actions).toBe(props.viewer);
    expect(seen('SidePanel')).toMatchObject({ actions: props.right, dialogContext: props.dialogContext });
    expect(seen('ToolStrip').actions).toBe(props.strip);
    expect(seen('ToolRow').runTool).toBe(props.runTool);
    expect(seen('PrintDialogHost').onProduced).toBe(props.results.printProduced);
  });

  it('gives the reading layers and the print dialog the viewer and what they read', () => {
    stubWindow(false);
    const viewer = { document: {} } as unknown as ViewerApi;
    act(() => {
      viewerChanged(viewer);
      saveStore.set({ currentPage: 7 });
    });
    mount();
    // The reading layers read the working bytes with the unsaved marks written in, the route a Save
    // reads; print reads them through the results actions, which note the tab they came from.
    expect(seen('ReadingLayers')).toMatchObject({
      viewer,
      viewerRef,
      pageNumber: 7,
      read: props.right.currentBytes,
    });
    expect(seen('PrintDialogHost')).toMatchObject({ viewer, read: props.results.readForPrint });
  });

  it('opens the context menu where the user right-clicks the pages', () => {
    stubWindow(false);
    mount();
    expect(fireEvent.contextMenu(part('ViewerArea'), { clientX: 12, clientY: 34 })).toBe(false);
    expect(exportStore.get().contextMenu).toMatchObject({ x: 12, y: 34, hasSelection: false });
  });

  it('gives the pages the focus once a document is there, unless something else has it', () => {
    stubWindow(false);
    const session = new SessionStore();
    mount(session);
    const viewer = { document: {} } as unknown as ViewerApi;
    const open = (name: string) =>
      act(() => {
        session.openDocument({ name, bytes: new Uint8Array([1]), sha256: name, pageCount: 1 });
        viewerChanged({ ...viewer });
      });
    part('TopBar').focus();
    open('a.pdf');
    expect(document.activeElement).toBe(part('TopBar'));
    part('TopBar').blur();
    open('b.pdf');
    expect(document.activeElement).toBe(screen.getByRole('main'));

    // A new version of it: a control that was disabled meanwhile asks for the focus itself.
    screen.getByRole('main').blur();
    act(() => viewerChanged({ ...viewer }));
    expect(document.activeElement).toBe(document.body);
  });

  it('starts with a link that moves the focus to the pages', () => {
    stubWindow(false);
    mount();
    const skip = screen.getByRole('button', { name: 'Skip to document' });
    expect(skip.compareDocumentPosition(part('TopBar')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    act(() => skip.click());
    expect(document.activeElement).toBe(screen.getByRole('main'));
  });
});
