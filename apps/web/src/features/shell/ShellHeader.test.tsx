// @vitest-environment happy-dom
/**
 * The start screen has its bar, and an open document has none here: its own is in the editor chunk.
 * The bar's internals are its own (and tested there); here it is a stand-in with the wired props.
 */

import { act, cleanup, render, screen } from '@testing-library/react';
import type { PdfDocumentHandle } from 'pdf-core/engines/pdfjs-handle';
import { SessionStore } from 'pdf-model';
import { createTranslator } from 'pdf-shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { coreStore, initialCoreState } from '../core/core-store';
import { adoptHandle, dropHandle } from '../core/handles';
import { hideStartScreen, initialOpenState, openStore, showStartScreen } from '../open/open-store';
import { initialSaveState, saveStore } from '../save/save-store';
import { type EditorSurfaces, editorStore, initialEditorState } from './editor-store';
import { ShellHeader } from './ShellHeader';
import { initialShellState, shellStore } from './shell-store';

type Props = Record<string, unknown>;

vi.mock('../open/OpenSurfaces', async (original) => {
  const { createElement } = await import('react');
  return {
    ...(await original<typeof import('../open/OpenSurfaces')>()),
    StartHeader: (props: Props) => {
      return createElement(
        'header',
        {
          'aria-label': 'home header',
          'data-title': String(props.title),
          'data-document': String(props.activeDocumentName),
        },
        createElement('button', { type: 'button', onClick: props.onSettings as () => void }, 'home settings'),
        createElement('button', { type: 'button', onClick: props.onLibrary as () => void }, 'home library'),
      );
    },
  };
});
const t = createTranslator('en');
const handle = { id: 'handle' } as unknown as PdfDocumentHandle;
let session: SessionStore;
let tabIds: string[];

function renderHeader() {
  return render(<ShellHeader session={session} tier="desktop" t={t} />);
}

function openTab(name: string) {
  const tab = session.openDocument({
    name,
    bytes: new Uint8Array([1]),
    sha256: name,
    pageCount: 2,
  });
  tabIds.push(tab.id);
  adoptHandle(tab.id, handle);
  hideStartScreen();
}

beforeEach(() => {
  coreStore.set(initialCoreState());
  saveStore.set(initialSaveState());
  openStore.set(initialOpenState());
  shellStore.set(initialShellState());
  // The header only checks that the editor chunk has arrived; none of its surfaces render here.
  editorStore.set({ surfaces: {} as EditorSurfaces, loading: null });
  session = new SessionStore();
  tabIds = [];
});
afterEach(() => {
  cleanup();
  for (const id of tabIds) dropHandle(id);
});

describe('ShellHeader on the start screen', () => {
  it('shows the home header with no document, naming none', () => {
    renderHeader();
    const header = screen.getByLabelText('home header');
    expect(header.dataset.title).toBe('SsPdfEditor');
    expect(header.dataset.document).toBe('null');
  });

  it('shows the home header over an open document when the start screen is asked for, naming it', () => {
    openTab('open.pdf');
    renderHeader();
    expect(screen.queryByLabelText('home header')).toBeNull();
    act(() => showStartScreen());
    expect(screen.getByLabelText('home header').dataset.document).toBe('open.pdf');
  });

  it('keeps the home header over an open document until the editor chunk has arrived', () => {
    editorStore.set(initialEditorState());
    openTab('open.pdf');
    renderHeader();
    expect(screen.getByLabelText('home header').dataset.document).toBe('open.pdf');
    act(() => editorStore.set({ surfaces: {} as EditorSurfaces }));
    expect(screen.queryByLabelText('home header')).toBeNull();
  });
});
