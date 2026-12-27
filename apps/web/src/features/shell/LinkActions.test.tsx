// @vitest-environment happy-dom
/** Where a selected link leads, as the right panel and the compact strip tell it. */

import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ExistingAnnotation, PdfDocumentHandle } from 'pdf-core';
import { SessionStore } from 'pdf-model';
import { createTranslator } from 'pdf-shared';
import { markTargetKey } from 'pdf-ui/tools';
import type { ViewerApi } from 'pdf-ui/viewer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ACCEL_LABEL } from '../../useShortcuts';
import { coreStore, initialCoreState } from '../core/core-store';
import { dropHandle, replaceHandle } from '../core/handles';
import { dialogsStore, initialDialogsState } from '../dialogs/dialogs-store';
import { existingInventoryRead, formsStore, initialFormsState } from '../forms/forms-store';
import { initialMarksState, marksStore } from '../marks/marks-store';
import { initialSaveState, saveStore, viewerChanged } from '../save/save-store';
import { initialSelectionState, offerLink, selectionStore, selectMarks } from '../selection/selection-store';
import { describeLink } from './LinkActions';
import { showSelectedMarks } from './right-panel';
import { SettingsView } from './SettingsView';
import { initialShellState, openRightPanel, shellStore } from './shell-store';
import { ToolStrip } from './ToolStrip';

const t = createTranslator('en');
const URL_TEXT = `https://example.com/${'long/'.repeat(60)}end?q=1`;
const LINKS = [
  { id: 'web', subtype: 'Link', url: URL_TEXT },
  { id: 'page', subtype: 'Link', dest: [2] },
  { id: 'script', subtype: 'Link', unsafeUrl: 'javascript:alert(1)' },
  { id: 'mail', subtype: 'Link', url: 'mailto:ada@example.com' },
  { id: 'nowhere', subtype: 'Link' },
];
/** In the file, but not among what the page shows. */
const HIDDEN = { id: 'hidden', subtype: 'Link' };
const INVENTORY = [...LINKS, HIDDEN];
const keyOf = (id: string) => markTargetKey('existing', id, 0);
const goToPage = vi.fn();
let session: SessionStore;
let tabId = '';

/** A document whose pages answer with `links`. */
const documentOf = (links: () => Promise<unknown>) =>
  ({
    raw: { numPages: 3, getPage: async () => ({ getAnnotations: links }) },
  }) as unknown as PdfDocumentHandle;
/** Put `handle` on screen in the tab, as an edit does. */
function showDocument(handle: PdfDocumentHandle) {
  replaceHandle(tabId, handle, vi.fn());
  viewerChanged({ document: handle, goToPage } as unknown as ViewerApi);
}

beforeEach(() => {
  vi.clearAllMocks();
  coreStore.set(initialCoreState());
  dialogsStore.set(initialDialogsState());
  formsStore.set(initialFormsState());
  saveStore.set(initialSaveState());
  selectionStore.set(initialSelectionState());
  shellStore.set(initialShellState());
  session = new SessionStore();
  tabId = session.openDocument({ name: 'a.pdf', bytes: new Uint8Array([1]), sha256: 'h', pageCount: 3 }).id;
  showDocument(documentOf(async () => LINKS));
  existingInventoryRead({
    tabId,
    bytesKey: 'source',
    annotations: INVENTORY.map(
      ({ id }) => ({ id, pageIndex: 0, subtype: 'Link', kind: null }) as unknown as ExistingAnnotation,
    ),
  });
  marksStore.set({
    ...initialMarksState(),
    targets: INVENTORY.map(({ id }) => ({
      key: keyOf(id),
      family: 'existing',
      id,
      pageIndex: 0,
      boxes: [[0, 0, 1, 1]],
      label: id,
    })),
  });
});
afterEach(() => {
  cleanup();
  dropHandle(tabId);
});

const surfaces = {
  panel: () =>
    render(
      <SettingsView
        t={t}
        session={session}
        tier="desktop"
        tool={null}
        actions={{ removeTargets: vi.fn(() => true), transformTargets: vi.fn(() => true) }}
      />,
    ),
  strip: () => {
    coreStore.set({ compactViewport: true });
    return render(
      <ToolStrip
        session={session}
        tier="desktop"
        t={t}
        actions={{ openDialog: vi.fn(), removeTargets: vi.fn(() => true) }}
      />,
    );
  },
};

describe.each(['panel', 'strip'] as const)('a selected link in the %s', (surface) => {
  it('shows the whole address and opens it in a tab that learns nothing of this one', async () => {
    selectMarks([keyOf('web')]);
    surfaces[surface]();
    const open = await screen.findByRole('link', { name: t('op.result.newTab') });
    expect(open.getAttribute('href')).toBe(URL_TEXT);
    expect(open.getAttribute('target')).toBe('_blank');
    expect(open.getAttribute('rel')?.split(' ')).toEqual(expect.arrayContaining(['noopener', 'noreferrer']));
    expect(screen.getByText(URL_TEXT).className).not.toMatch(/truncate|line-clamp|overflow-hidden/);
  });

  it('goes to the page it names', async () => {
    selectMarks([keyOf('page')]);
    surfaces[surface]();
    await userEvent.click(await screen.findByRole('button', { name: t('panel.goToPage', { page: 3 }) }));
    expect(goToPage).toHaveBeenCalledExactlyOnceWith(2);
  });

  it('says why a script does not open, and offers no way to it', async () => {
    selectMarks([keyOf('script')]);
    surfaces[surface]();
    expect(await screen.findByText(t('link.blocked'))).toBeTruthy();
    expect(screen.getByText('javascript:alert(1)')).toBeTruthy();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('opens an address that is no web page without the promise of a tab', async () => {
    selectMarks([keyOf('mail')]);
    surfaces[surface]();
    const open = await screen.findByRole('link', { name: t('shell.open') });
    expect(open.getAttribute('href')).toBe('mailto:ada@example.com');
  });

  it('says only that it does not open when a link names nothing', async () => {
    selectMarks([keyOf('nowhere')]);
    const { container } = surfaces[surface]();
    expect(await screen.findByText(t('link.blocked'))).toBeTruthy();
    expect(container.querySelector('p[dir="ltr"]')).toBeNull();
  });

  it('tells nothing of a link the page does not show, nor of a document that is gone', async () => {
    selectMarks([keyOf('hidden')]);
    const { unmount } = surfaces[surface]();
    await act(async () => {});
    expect(screen.queryByText(t('link.blocked'))).toBeNull();
    unmount();
    showDocument(documentOf(() => Promise.reject(new Error('closed'))));
    selectMarks([keyOf('web')]);
    surfaces[surface]();
    await act(async () => {});
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByRole('button', { name: t('mark.delete') })).toBeTruthy();
  });

  it('follows the document on screen, whichever answers last', async () => {
    const [first, second] = [Promise.withResolvers<unknown>(), Promise.withResolvers<unknown>()];
    showDocument(documentOf(() => first.promise));
    selectMarks([keyOf('web')]);
    surfaces[surface]();
    act(() => showDocument(documentOf(() => second.promise)));
    const address = (url: string) => [{ id: 'web', subtype: 'Link', url }];
    await act(async () => second.resolve(address('https://example.com/new')));
    const open = () => screen.getByRole('link').getAttribute('href');
    expect(open()).toBe('https://example.com/new');
    await act(async () => first.resolve(address('https://example.com/old')));
    expect(open()).toBe('https://example.com/new');
    act(() => showDocument(documentOf(() => new Promise(() => {}))));
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('gives the focus to what follows a link picked with the keyboard, and only then', async () => {
    selectMarks([keyOf('web')]);
    const { unmount } = surfaces[surface]();
    await screen.findByRole('link');
    expect(document.activeElement).toBe(document.body);
    unmount();
    offerLink(keyOf('page'));
    surfaces[surface]();
    const go = await screen.findByRole('button', { name: t('panel.goToPage', { page: 3 }) });
    await waitFor(() => expect(document.activeElement).toBe(go));
  });
});

describe('describeLink', () => {
  const page = { kind: 'page', pageIndex: 2 } as const;
  it('names the target, and says what a click does with each tool', () => {
    const name = 'Go to page 3';
    expect(describeLink(t, page, 'select')).toEqual({
      name,
      hint: `Click to select. ${ACCEL_LABEL}+click: ${name}`,
    });
    expect(describeLink(t, page, 'follow')).toEqual({ name, hint: name });
    expect(describeLink(t, page, 'none')).toEqual({ name, hint: '' });
  });

  it('promises no click for a link that does not open', () => {
    const reason = t('link.blocked');
    expect(describeLink(t, { kind: 'blocked', address: 'file:///a' }, 'select')).toEqual({
      name: reason,
      hint: reason,
    });
  });
});

describe('showSelectedMarks', () => {
  it('takes the place of another view, and of settings that were closed', () => {
    openRightPanel('panel.comments');
    shellStore.set({ settingsClosed: true });
    showSelectedMarks();
    expect(shellStore.get().rightPanel.command).toBe('edit.delete-mark');
    expect(shellStore.get().settingsClosed).toBe(false);
  });

  it('leaves the page of a narrow window free', () => {
    coreStore.set({ compactViewport: true });
    showSelectedMarks();
    expect(shellStore.get().rightPanel.command).toBeNull();
  });
});
