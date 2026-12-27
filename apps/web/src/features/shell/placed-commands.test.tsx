// @vitest-environment happy-dom
/**
 * The commands no task holds, in the bars and menus the task table says they are in. The tools of the
 * tasks are in `ToolRow.test.tsx`; a command that is in neither would only be found by typing its name.
 */

import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { PdfDocumentHandle } from 'pdf-core/engines/pdfjs-handle';
import { SessionStore } from 'pdf-model';
import { createTranslator, type MessageKey } from 'pdf-shared';
import type { ViewerApi } from 'pdf-ui/viewer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { recordingHost } from '../../command-host.fixtures';
import { buildCommands } from '../../commands';
import { PLACED_COMMANDS, type PlacedId, type PlaceId } from '../../task-table';
import { coreStore, initialCoreState } from '../core/core-store';
import { adoptHandle, dropHandle } from '../core/handles';
import { hideStartScreen, initialOpenState, openStore } from '../open/open-store';
import { initialSaveState, saveStore, viewerChanged } from '../save/save-store';
import { StatusBar } from './StatusBar';
import { initialShellState, shellStore } from './shell-store';
import { TopBar, type TopBarProps } from './TopBar';

const t = createTranslator('en');
const handle = { id: 'handle' } as unknown as PdfDocumentHandle;
const commands = buildCommands(recordingHost().host);

/** The button that opens the menu of a place; none for what is always in view. */
const OPENERS: Readonly<Partial<Record<PlaceId, RegExp>>> = {
  topBar: undefined,
  statusBar: undefined,
  documentMenu: /report\.pdf/,
  downloadMenu: new RegExp(`^${t('download.more')}$`),
  settingsMenu: new RegExp(`^${t('shell.settingsAndHelp')}$`),
  viewMenu: new RegExp(`^${t('shell.menu.view')}$`),
};

/** The words in the place where they are not the command's own name. */
const WORDS: Readonly<Partial<Record<PlacedId, MessageKey>>> = {
  'edit.rename': 'doc.rename',
  'file.save': 'shell.saveAs',
  'file.print': 'download.print',
  'tools.export-images': 'download.images',
  'tools.export-text': 'download.text',
  'tools.export-office': 'download.office',
  'settings.open': 'settings.openDialog',
};

/** Commands that are a control of the bar itself, though their place is a menu of it. */
const IN_BAR: Readonly<Partial<Record<PlacedId, { opener?: RegExp; words: MessageKey }>>> = {
  'file.export': { words: 'op.result.download' },
  'view.zoom-reset': { opener: new RegExp(t('nav.zoomMenu')), words: 'viewer.zoomReset' },
};

let session: SessionStore;
let tabId: string;

beforeEach(() => {
  vi.stubGlobal('showSaveFilePicker', vi.fn());
  coreStore.set(initialCoreState());
  openStore.set(initialOpenState());
  saveStore.set(initialSaveState());
  shellStore.set(initialShellState());
  session = new SessionStore();
  const tab = session.openDocument({
    name: 'report.pdf',
    bytes: new Uint8Array([1]),
    sha256: 'report',
    pageCount: 3,
  });
  tabId = tab.id;
  adoptHandle(tabId, handle);
  hideStartScreen();
  viewerChanged({ document: handle, getSpreadMode: () => 'single' } as unknown as ViewerApi);
  const actions = { openViaPicker: vi.fn(), saveActive: vi.fn(), closeTab: vi.fn(), openDialog: vi.fn() };
  render(
    <>
      <TopBar
        session={session}
        tier="desktop"
        t={t}
        commands={commands}
        actions={actions as unknown as TopBarProps['actions']}
      />
      <StatusBar session={session} tier="desktop" t={t} commands={commands} />
    </>,
  );
});
afterEach(() => {
  cleanup();
  dropHandle(tabId);
  vi.unstubAllGlobals();
});

describe('a command with a place of its own', () => {
  const placed = PLACED_COMMANDS.filter(({ place }) => place in OPENERS);

  it.each(placed.map(({ id, place }) => [id, place] as const))(
    '%s is in its place: %s',
    async (id, place) => {
      const command = commands.find((item) => item.id === id);
      if (command === undefined) throw new Error(`no command ${id}`);
      const inBar = IN_BAR[id as PlacedId];
      const words = t(inBar?.words ?? WORDS[id as PlacedId] ?? command.labelKey);
      const opener = inBar === undefined ? OPENERS[place] : inBar.opener;
      if (opener !== undefined) await userEvent.click(screen.getByRole('button', { name: opener }));
      // With a menu open only its rows count: the bars behind it are hidden from everyone.
      if (opener !== undefined) await screen.findByRole(/zoom/i.test(opener.source) ? 'dialog' : 'menu');
      const controls = [
        ...document.querySelectorAll<HTMLElement>(
          opener === undefined ? 'button' : '[role^="menuitem"],[role="dialog"] button',
        ),
      ].filter((control) =>
        (control.getAttribute('aria-label') ?? control.textContent ?? '').startsWith(words),
      );
      expect(controls).toHaveLength(1);
      expect(controls[0]?.matches(':disabled,[aria-disabled="true"]')).toBe(false);
    },
  );
});
