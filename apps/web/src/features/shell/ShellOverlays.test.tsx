// @vitest-environment happy-dom
/**
 * The tool library and the settings dialog mount only while the shell store says they are open. Their
 * internals are pdf-ui's own; here they are stand-ins that expose the props the shell wires.
 */

import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { PdfDocumentHandle } from 'pdf-core/engines/pdfjs-handle';
import { SessionStore } from 'pdf-model';
import { createTranslator, LIMITS } from 'pdf-shared';
import { afterEach, beforeAll, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';
import { annotationsStore, initialAnnotationsState } from '../annotations/annotations-store';
import { coreStore, initialCoreState } from '../core/core-store';
import { adoptHandle } from '../core/handles';
import { hideStartScreen, initialOpenState, openStore } from '../open/open-store';
import { initialSaveState, saveStore } from '../save/save-store';
import { findStore, initialFindState } from '../search/find-store';
import type { LibrarySurfaceProps } from './LibrarySurface';
import { LibraryHost, SettingsHost, type SettingsHostProps } from './ShellOverlays';
import { initialShellState, openLibrary, openSettings, shellStore } from './shell-store';

vi.mock('./LibrarySurface', async () => {
  const { createElement } = await import('react');
  return {
    LibrarySurface: (props: LibrarySurfaceProps) =>
      createElement(
        'section',
        { 'aria-label': 'library' },
        createElement('button', { type: 'button', onClick: props.onClose }, 'close library'),
        createElement('button', { type: 'button', onClick: () => props.onChoose('tools.ocr') }, 'choose'),
        props.onFindInDocument === undefined
          ? null
          : createElement(
              'button',
              { type: 'button', onClick: () => props.onFindInDocument?.('quarterly') },
              'find',
            ),
      ),
  };
});
vi.mock('pdf-ui/dialog', async () => {
  const { createElement } = await import('react');
  return {
    SettingsDialog: (props: {
      author: string;
      onAuthorChange: (author: string) => void;
      sensitive: boolean | null;
      onClose: () => void;
      onToggleSensitive: () => void;
      onPurgeDocument: () => void;
      onDeleteLocalData: () => void;
      onPrepareOffline: (extra?: string) => void;
      onCheckOffline: () => void;
      onShowShortcuts: () => void;
      memory?: { budgetBytes: number };
      tier: string;
    }) =>
      createElement(
        'section',
        {
          'aria-label': 'settings',
          'data-author': props.author,
          'data-sensitive': String(props.sensitive),
          'data-budget': String(props.memory?.budgetBytes),
          'data-tier': props.tier,
        },
        createElement('button', { type: 'button', onClick: () => props.onAuthorChange('Ada') }, 'author'),
        createElement('button', { type: 'button', onClick: props.onClose }, 'close settings'),
        createElement('button', { type: 'button', onClick: props.onToggleSensitive }, 'sensitive'),
        createElement('button', { type: 'button', onClick: props.onPurgeDocument }, 'purge'),
        createElement('button', { type: 'button', onClick: props.onDeleteLocalData }, 'delete all'),
        createElement(
          'button',
          { type: 'button', onClick: () => props.onPrepareOffline('pdfa') },
          'prepare offline',
        ),
        createElement('button', { type: 'button', onClick: props.onCheckOffline }, 'check offline'),
        createElement('button', { type: 'button', onClick: props.onShowShortcuts }, 'shortcuts'),
      ),
  };
});

type SettingsSpies = Record<keyof SettingsHostProps['actions'], Mock>;

// The hosts load their dialogs lazily: resolve the (mocked) modules up front so the first
// open does not wait on a cold import. Static imports would defeat the point.
beforeAll(async () => {
  await import('./LibrarySurface');
  await import('pdf-ui/dialog');
}, 120_000);

const t = createTranslator('en');
const handle = { id: 'h' } as unknown as PdfDocumentHandle;
let session: SessionStore;

afterEach(cleanup);

beforeEach(() => {
  annotationsStore.set(initialAnnotationsState());
  coreStore.set(initialCoreState());
  shellStore.set(initialShellState());
  openStore.set(initialOpenState());
  saveStore.set(initialSaveState());
  findStore.set(initialFindState());
  session = new SessionStore();
});

describe('LibraryHost', () => {
  const mount = (runTool: (id: string) => void = vi.fn()) =>
    render(
      <>
        <button type="button" onKeyDown={openLibrary}>
          thumbnail
        </button>
        <LibraryHost session={session} tier="desktop" t={t} commands={[]} runTool={runTool} />
      </>,
    );

  it('mounts the library only while it is open', async () => {
    const user = userEvent.setup();
    mount();
    expect(screen.queryByLabelText('library')).toBeNull();
    act(() => openLibrary());
    await user.click(await screen.findByRole('button', { name: 'close library' }));
    expect(shellStore.get().libraryOpen).toBe(false);
    expect(screen.queryByLabelText('library')).toBeNull();
  });

  it('gives the focus back to where the user was when its shortcut is pressed inside it', async () => {
    const user = userEvent.setup();
    let returnTo: Element | null = null;
    mount(() => {
      returnTo = document.activeElement;
    });
    const thumbnail = screen.getByRole('button', { name: 'thumbnail' });
    thumbnail.focus();
    act(() => openLibrary());
    (await screen.findByRole('button', { name: 'close library' })).focus();
    act(() => openLibrary());
    await user.click(screen.getByRole('button', { name: 'choose' }));
    expect(returnTo).toBe(thumbnail);
  });

  it('is closed, with the focus back where the user was, before the chosen tool runs', async () => {
    const user = userEvent.setup();
    // A dialog the tool opens takes what has the focus now as the place to return it to.
    const seen: unknown[] = [];
    mount((id) => seen.push(id, shellStore.get().libraryOpen, document.activeElement?.textContent));
    screen.getByRole('button', { name: 'thumbnail' }).focus();
    await user.keyboard('k');
    await user.click(await screen.findByRole('button', { name: 'choose' }));
    expect(seen).toEqual(['tools.ocr', false, 'thumbnail']);
  });

  it('carries a word to the search of the open document, and has none to offer without one', async () => {
    const user = userEvent.setup();
    const asked: string[] = [];
    saveStore.set({
      ...initialSaveState(),
      viewer: { find: (word: string) => asked.push(word) } as never,
    });
    mount();
    screen.getByRole('button', { name: 'thumbnail' }).focus();
    await user.keyboard('k');
    await screen.findByLabelText('library');
    expect(screen.queryByRole('button', { name: 'find' })).toBeNull();

    const tab = session.openDocument({
      name: 'a.pdf',
      bytes: new Uint8Array([1]),
      sha256: 'a',
      pageCount: 1,
    });
    adoptHandle(tab.id, handle);
    act(() => hideStartScreen());
    await user.click(await screen.findByRole('button', { name: 'find' }));
    expect(asked).toEqual(['quarterly']);
    expect(findStore.get()).toMatchObject({ open: true, query: 'quarterly', focusRequests: 1 });
    expect(shellStore.get().libraryOpen).toBe(false);
  });
});

describe('SettingsHost', () => {
  function actions(): SettingsSpies {
    return {
      toggleSensitiveSession: vi.fn(),
      purgeActiveDocument: vi.fn(async () => undefined),
      deleteLocalData: vi.fn(async () => undefined),
      prepareOfflinePackages: vi.fn(async () => undefined),
      checkOffline: vi.fn(async () => undefined),
      showShortcuts: vi.fn(),
    };
  }

  function mount(given: SettingsSpies) {
    return render(<SettingsHost session={session} tier="desktop" t={t} actions={given} />);
  }

  it('mounts nothing while the dialog is closed', () => {
    mount(actions());
    expect(screen.queryByLabelText('settings')).toBeNull();
  });

  it('shows no sensitive flag with no document, and closes on request', async () => {
    const user = userEvent.setup();
    mount(actions());
    act(() => openSettings());
    const dialog = await screen.findByLabelText('settings');
    expect(dialog.getAttribute('data-sensitive')).toBe('null');
    await user.click(screen.getByRole('button', { name: 'close settings' }));
    expect(shellStore.get().settingsOpen).toBe(false);
  });

  it('shows the global author and a change sets it for the marks to come and for the next visit', async () => {
    const user = userEvent.setup();
    annotationsStore.set({ ...initialAnnotationsState(), author: 'Grace' });
    mount(actions());
    act(() => openSettings());
    expect((await screen.findByLabelText('settings')).getAttribute('data-author')).toBe('Grace');
    await user.click(screen.getByRole('button', { name: 'author' }));
    expect(annotationsStore.get().author).toBe('Ada');
    expect(screen.getByLabelText('settings').getAttribute('data-author')).toBe('Ada');
    expect(localStorage.getItem('pdf_editor_author_v1')).toBe('Ada');
  });

  it("shows the active document's sensitive flag", async () => {
    const tab = session.openDocument({
      name: 'a.pdf',
      bytes: new Uint8Array([1]),
      sha256: 'a',
      pageCount: 1,
    });
    adoptHandle(tab.id, handle);
    hideStartScreen();
    session.setSensitive(tab.id, true);
    mount(actions());
    act(() => openSettings());
    expect((await screen.findByLabelText('settings')).getAttribute('data-sensitive')).toBe('true');
  });

  it('measures the memory while it is open, against the limits of this device', async () => {
    mount(actions());
    act(() => openSettings());
    const dialog = await screen.findByLabelText('settings');
    expect(dialog.getAttribute('data-budget')).toBe(String(LIMITS.desktop.renderCacheBytes));
    expect(dialog.getAttribute('data-tier')).toBe('desktop');
  });

  it('hands each control to the shell action it names', async () => {
    const user = userEvent.setup();
    const given = actions();
    mount(given);
    act(() => openSettings());
    await screen.findByLabelText('settings');
    await user.click(screen.getByRole('button', { name: 'sensitive' }));
    expect(given.toggleSensitiveSession).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'purge' }));
    expect(given.purgeActiveDocument).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'delete all' }));
    expect(given.deleteLocalData).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'prepare offline' }));
    expect(given.prepareOfflinePackages).toHaveBeenCalledExactlyOnceWith('pdfa');
    await user.click(screen.getByRole('button', { name: 'check offline' }));
    expect(given.checkOffline).toHaveBeenCalledTimes(1);
    expect(shellStore.get().settingsOpen).toBe(true);
  });

  it('closes the dialog before it shows the shortcuts', async () => {
    const user = userEvent.setup();
    const given = actions();
    given.showShortcuts.mockImplementation(() => {
      expect(shellStore.get().settingsOpen).toBe(false);
    });
    mount(given);
    act(() => openSettings());
    await user.click(await screen.findByRole('button', { name: 'shortcuts' }));
    expect(given.showShortcuts).toHaveBeenCalledTimes(1);
    expect(shellStore.get().settingsOpen).toBe(false);
  });
});
