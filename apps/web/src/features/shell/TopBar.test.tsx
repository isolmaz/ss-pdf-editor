// @vitest-environment happy-dom
/**
 * The editor's top bar over a real session and the real menus: what the document menu, undo and redo,
 * Download with its save rows, and the settings menu reach, and what they say about the document.
 */

import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { PdfDocumentHandle } from 'pdf-core/engines/pdfjs-handle';
import { SessionStore, type SessionTab } from 'pdf-model';
import { createTranslator } from 'pdf-shared';
import type { Command } from 'pdf-ui';
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';
import { coreStore, initialCoreState } from '../core/core-store';
import { adoptHandle, dropHandle } from '../core/handles';
import { panelStepsChanged } from '../core/panel-steps';
import { initialToastState, toastStore } from '../core/toast-store';
import { COMPRESSED_COPY } from '../export/compressed-copy';
import { followPageSelection, hideStartScreen, initialOpenState, openStore } from '../open/open-store';
import { documentDownloaded, initialSaveState, saveStore } from '../save/save-store';
import { initialShellState, renameTab, shellStore } from './shell-store';
import { TopBar, type TopBarProps } from './TopBar';

const t = createTranslator('tr');
const handle = { id: 'handle' } as unknown as PdfDocumentHandle;
const NOT_DOWNLOADED = 'Değişiklikler henüz indirilmedi';

let session: SessionStore;
let tabIds: string[];
let ran: string[];
let off: Record<string, string>;
let phone: boolean;
let actions: Record<keyof TopBarProps['actions'], Mock>;

const NAMES = {
  'file.export': 'tool.file.export.label',
  'file.save': 'tool.file.save.label',
  'file.print': 'print.start',
  'edit.undo': 'shell.undo',
  'edit.redo': 'shell.redo',
  'settings.theme.light': 'setting.theme.light',
  'settings.theme.dark': 'setting.theme.dark',
  'settings.theme.system': 'setting.theme.system',
  'help.shortcuts': 'shell.shortcuts.title',
  'help.offline': 'shell.about.offline',
  'help.prepare-offline': 'shell.about.prepare',
  'help.source': 'shell.about.source',
} as const;

function commands(): readonly Command[] {
  return Object.entries(NAMES).map(([id, labelKey]) => ({
    id,
    labelKey,
    group: 'file',
    ...(id === 'settings.theme.dark'
      ? { checked: true }
      : id.startsWith('settings.theme')
        ? { checked: false }
        : {}),
    ...(off[id] === undefined ? {} : { disabled: true, disabledReason: off[id] as never }),
    run: () => ran.push(id),
  }));
}

function show() {
  return render(
    <TopBar
      session={session}
      tier="desktop"
      t={t}
      commands={commands()}
      actions={actions as unknown as TopBarProps['actions']}
    />,
  );
}

function openTab(name: string, file?: unknown): SessionTab {
  const tab = session.openDocument({
    name,
    bytes: new Uint8Array([1]),
    sha256: name,
    pageCount: 2,
    ...(file === undefined ? {} : { handle: file as never }),
  });
  tabIds.push(tab.id);
  adoptHandle(tab.id, handle);
  hideStartScreen();
  return tab;
}

beforeEach(() => {
  phone = false;
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: phone && query.includes('width <'),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  coreStore.set(initialCoreState());
  toastStore.set(initialToastState());
  saveStore.set(initialSaveState());
  openStore.set(initialOpenState());
  shellStore.set(initialShellState());
  session = new SessionStore();
  tabIds = [];
  ran = [];
  off = {};
  actions = {
    openViaPicker: vi.fn(async () => undefined),
    saveActive: vi.fn(async () => true),
    closeTab: vi.fn(),
    openDialog: vi.fn(),
  };
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  for (const id of tabIds) dropHandle(id);
});

const button = (name: string | RegExp) => screen.getByRole('button', { name });
/** Opens the menu behind `name` and returns the names of its rows. */
async function rows(name: string | RegExp) {
  await userEvent.click(button(name));
  const menu = await screen.findByRole('menu');
  return [...menu.querySelectorAll('[role^="menuitem"]')].map(
    (row) => row.getAttribute('aria-label') ?? row.textContent,
  );
}
const choose = async (name: string) => userEvent.click(screen.getByRole('menuitem', { name }));

describe('the document menu', () => {
  it('lists the open documents, each with its own close button, and marks the one on screen', async () => {
    openTab('bir.pdf');
    const second = openTab('iki.pdf');
    session.setActive(second.id);
    show();
    expect((await rows(/^iki\.pdf/)).slice(1)).toEqual([
      'bir.pdf',
      'bir.pdf belgesini kapat',
      'iki.pdf',
      'iki.pdf belgesini kapat',
      'Dosya aç…Ctrl+O',
      'Başlangıç ekranı',
      'Yeniden adlandır…',
      'Değişiklik geçmişi',
      'Belgeyi kapat',
    ]);
    expect(screen.getAllByRole('menuitemradio').map((row) => row.getAttribute('aria-checked'))).toEqual([
      'false',
      'true',
    ]);
    await choose('bir.pdf belgesini kapat');
    expect(actions.closeTab).toHaveBeenCalledExactlyOnceWith(tabIds[0]);
  });

  it('opens a file, the start screen and the history, and closes the document', async () => {
    const tab = openTab('bir.pdf');
    show();
    await rows(/^bir\.pdf/);
    await choose('Dosya aç…');
    expect(actions.openViaPicker).toHaveBeenCalledOnce();
    await rows(/^bir\.pdf/);
    await choose('Değişiklik geçmişi');
    expect(shellStore.get().rightPanel.command).toBe('panel.history');
    await rows(/^bir\.pdf/);
    await choose('Belgeyi kapat');
    expect(actions.closeTab).toHaveBeenCalledExactlyOnceWith(tab.id);
    await rows(/^bir\.pdf/);
    await choose('Başlangıç ekranı');
    expect(openStore.get().showHomeScreen).toBe(true);
  });

  it('stops what runs on the document it leaves, but lets a save finish', async () => {
    const first = openTab('bir.pdf');
    const second = openTab('iki.pdf');
    session.setActive(first.id);
    openStore.set({ selectedPages: [0, 1] });
    const stop = followPageSelection(session);
    const running = new AbortController();
    coreStore.set({ operation: running });
    show();
    await rows(/^bir\.pdf/);
    await userEvent.click(screen.getByRole('menuitemradio', { name: 'iki.pdf' }));
    expect(session.active?.id).toBe(second.id);
    expect(running.signal.aborted).toBe(true);
    expect(toastStore.get().toast?.text).toBe(t('op.cancelledBySwitch'));
    expect(openStore.get().selectedPages).toEqual([]);
    stop();

    const saving = new AbortController();
    coreStore.set({ operation: saving });
    toastStore.set(initialToastState());
    act(() => saveStore.set({ saveLock: true }));
    await rows(/^iki\.pdf/);
    await userEvent.click(screen.getByRole('menuitemradio', { name: 'bir.pdf' }));
    expect(session.active?.id).toBe(first.id);
    expect(saving.signal.aborted).toBe(false);
    expect(toastStore.get().toast).toBeNull();
  });

  it('holds the settings on the phone, where the bar has no room for them', async () => {
    phone = true;
    openTab('bir.pdf');
    show();
    expect(screen.queryByRole('button', { name: 'Ayarlar ve yardım' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Başlangıç ekranı' })).toBeNull();
    expect((await rows(/^bir\.pdf/)).slice(-8)).toEqual([
      'Ayarlar',
      'Açık tema',
      'Koyu tema',
      'Sistem teması',
      'Klavye kısayolları',
      'Çevrimdışı hazırlık',
      'Çevrimdışı için hazırla',
      'Kaynak kodu (AGPL-3.0)',
    ]);
    await choose('Ayarlar');
    expect(shellStore.get().settingsOpen).toBe(true);
  });
});

describe('renaming in place', () => {
  const field = () => screen.getByRole('textbox', { name: 'Belge adı' }) as HTMLInputElement;

  it('keeps the trimmed name with Enter, says so, and gives the focus back to the name', async () => {
    const tab = openTab('bir.pdf');
    show();
    act(() => renameTab(tab.id));
    expect([document.activeElement, field().value]).toEqual([field(), 'bir.pdf']);
    await userEvent.clear(field());
    await userEvent.type(field(), '  iki.pdf {Enter}');
    expect(session.active?.name).toBe('iki.pdf');
    expect(toastStore.get().toast?.text).toBe(t('shell.rename.done', { name: 'iki.pdf' }));
    expect(document.activeElement).toBe(button(/^iki\.pdf/));
  });

  it('keeps the name when the user goes on elsewhere, and leaves the focus there', async () => {
    const tab = openTab('bir.pdf');
    show();
    act(() => renameTab(tab.id));
    await userEvent.clear(field());
    await userEvent.type(field(), 'iki.pdf');
    await userEvent.click(screen.getByRole('textbox', { name: 'Belgede ara' }));
    expect(session.active?.name).toBe('iki.pdf');
    expect(shellStore.get().renamingId).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Belgede ara' }));
  });

  it('drops the edit with Escape and an empty name without a word', async () => {
    const tab = openTab('bir.pdf');
    show();
    for (const keys of ['x{Escape}', '{Backspace}{Enter}']) {
      act(() => renameTab(tab.id));
      await userEvent.keyboard(keys);
      expect(session.active?.name).toBe('bir.pdf');
      expect(shellStore.get().renamingId).toBeNull();
    }
    expect(toastStore.get().toast).toBeNull();
  });
});

describe('changes that were not downloaded', () => {
  it('are told from the first change until a download holds them, and again after the next change', () => {
    const tab = openTab('bir.pdf', { name: 'bir.pdf' });
    show();
    expect(screen.queryAllByText(NOT_DOWNLOADED)).toEqual([]);
    act(() => session.setDirty(tab.id, true));
    // The words beside the name, and the same words for the dot that stands in for them.
    expect(screen.getAllByText(NOT_DOWNLOADED)).toHaveLength(2);
    expect(button(`bir.pdf ${NOT_DOWNLOADED}`)).toBeTruthy();
    act(() => documentDownloaded(tab.id, session.active?.working.stateId as string));
    expect(screen.queryAllByText(NOT_DOWNLOADED)).toEqual([]);
    // The file on disk is still the old one, so closing asks as before.
    expect(session.active?.dirty).toBe(true);
    act(() => {
      session.setDirty(tab.id, false);
      session.setDirty(tab.id, true);
    });
    expect(screen.getAllByText(NOT_DOWNLOADED)).toHaveLength(2);
  });
});

describe('undo and redo', () => {
  it('are off with their reason when there is nothing to do, without leaving the tab order', async () => {
    openTab('bir.pdf');
    off = { 'edit.undo': 'cmd.reason.nothingToUndo' };
    show();
    expect(button('Geri al').getAttribute('aria-disabled')).toBe('true');
    expect(button('Geri al').title).toBe(t('cmd.reason.nothingToUndo'));
    await userEvent.click(button('Geri al'));
    await userEvent.click(button('Yinele'));
    expect(ran).toEqual(['edit.redo']);
  });

  it('name the step they take', () => {
    const tab = openTab('bir.pdf');
    session.setOverlays(tab.id, { shape: 1 }, 'ann.tool.shapes');
    show();
    expect(button('Geri al').title).toBe(`Geri al: ${t('ann.tool.shapes')}`);
    expect(button('Yinele').title).toBe('Yinele');
  });

  it('do not name a step of the document while the open panel takes the press', () => {
    const tab = openTab('bir.pdf');
    session.setOverlays(tab.id, { shape: 1 }, 'ann.tool.shapes');
    show();
    act(() => panelStepsChanged({ pending: true, undo: () => {}, redo: null }));
    expect(button('Geri al').title).toBe('Geri al');
    act(() => panelStepsChanged(null));
    expect(button('Geri al').title).toBe(`Geri al: ${t('ann.tool.shapes')}`);
  });

  it('puts no full stop between the step and the shortcut', () => {
    const tab = openTab('bir.pdf');
    session.setOverlays(tab.id, { shape: 1 }, 'ann.data.otherDocument');
    show();
    expect(t('ann.data.otherDocument')).toMatch(/\.$/);
    expect(button('Geri al').title).toBe(`Geri al: ${t('ann.data.otherDocument').slice(0, -1)}`);
  });
});

describe('Download', () => {
  const EXPORTS = [
    'Küçültülmüş PDF…',
    'Görsel olarak… PNG, JPEG, WebP',
    'Metin olarak… düz metin, Markdown',
    'Word, Excel ya da CSV olarak…',
    'Yazdır…',
  ];
  const MORE = 'Diğer indirme ve kaydetme seçenekleri';

  it('downloads at once', async () => {
    openTab('bir.pdf');
    show();
    await userEvent.click(button('İndir'));
    expect(ran).toEqual(['file.export']);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('offers no save row where the browser cannot write files', async () => {
    openTab('bir.pdf');
    show();
    expect((await rows(MORE)).slice(1)).toEqual(EXPORTS);
  });

  it('offers only Save as while the document has no file of its own', async () => {
    vi.stubGlobal('showSaveFilePicker', vi.fn());
    openTab('bir.pdf');
    show();
    expect((await rows(MORE)).slice(1)).toEqual(['Farklı kaydet…', ...EXPORTS]);
    await choose('Farklı kaydet…');
    expect(actions.saveActive).toHaveBeenCalledExactlyOnceWith(undefined, { saveAs: true });
  });

  it('offers to save over the file the document came from, and elsewhere', async () => {
    openTab('bir.pdf', { name: 'bir.pdf' });
    show();
    expect((await rows(MORE)).slice(1, 3)).toEqual(['Özgün dosyanın üzerine kaydet', 'Farklı kaydet…']);
    await choose('Özgün dosyanın üzerine kaydet');
    expect(ran).toEqual(['file.save']);
  });

  it('opens a form for every other format, and the smaller PDF as a copy', async () => {
    openTab('bir.pdf');
    show();
    for (const name of EXPORTS.slice(0, 4)) {
      await rows(MORE);
      await choose(name);
    }
    expect(actions.openDialog.mock.calls).toEqual([
      ['compress', undefined, COMPRESSED_COPY],
      ['export-images'],
      ['export-text'],
      ['export-office'],
    ]);
    await rows(MORE);
    await choose('Yazdır…');
    expect(ran).toEqual(['file.print']);
  });

  it('gives the reason while nothing can be written, and says when a file is being written', () => {
    openTab('bir.pdf');
    off = { 'file.export': 'cmd.reason.notReady' };
    saveStore.set({ saveLock: true });
    show();
    const download = button('İndir') as HTMLButtonElement;
    expect([
      download.getAttribute('aria-disabled'),
      download.title,
      download.getAttribute('aria-busy'),
    ]).toEqual(['true', t('cmd.reason.notReady' as never), 'true']);
    // It keeps the focus of the press that started the download, and does nothing until that is done.
    download.focus();
    expect(document.activeElement).toBe(download);
    download.click();
    expect(ran).toEqual([]);
  });

  it('is one button on the phone, whose menu starts with the PDF', async () => {
    phone = true;
    openTab('bir.pdf');
    show();
    expect(screen.queryByRole('button', { name: MORE })).toBeNull();
    expect((await rows('İndir')).slice(1)).toEqual(['PDF olarak indir', ...EXPORTS]);
    await choose('PDF olarak indir');
    expect(ran).toEqual(['file.export']);
  });
});

describe('the settings menu', () => {
  it('holds the settings, the theme, the shortcuts, offline use and the source', async () => {
    openTab('bir.pdf');
    show();
    expect((await rows('Ayarlar ve yardım')).slice(1)).toEqual([
      'Ayarlar…',
      'Açık tema',
      'Koyu tema',
      'Sistem teması',
      'Klavye kısayolları',
      'Çevrimdışı hazırlık',
      'Çevrimdışı için hazırla',
      'Kaynak kodu (AGPL-3.0)',
    ]);
    expect(screen.getByRole('menuitemradio', { checked: true }).textContent).toBe('Koyu tema');
    await userEvent.click(screen.getByRole('menuitemradio', { name: 'Açık tema' }));
    expect(ran).toEqual(['settings.theme.light']);
  });
});
