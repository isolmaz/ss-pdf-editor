// @vitest-environment happy-dom
/**
 * The context menu follows the export store: it is on screen exactly while the store says so, and
 * what the user chooses reaches the shell as the exact calls the shell wires.
 */

import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createTranslator } from 'pdf-shared';
import type { ViewerApi } from 'pdf-ui/viewer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { coreStore, initialCoreState } from '../core/core-store';
import { initialOpenState, openStore } from '../open/open-store';
import { initialSaveState, saveStore } from '../save/save-store';
import { ContextMenuHost } from './ExportSurfaces';
import { exportStore, initialExportState, openContextMenu } from './export-store';

const t = createTranslator('en');

beforeEach(() => {
  exportStore.set(initialExportState());
  coreStore.set(initialCoreState());
  openStore.set(initialOpenState());
  saveStore.set(initialSaveState());
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('ContextMenuHost', () => {
  function host(overrides: { viewer?: ViewerApi | null; canEdit?: boolean } = {}) {
    const setRedactionMarks = vi.fn();
    const onPageAction = vi.fn();
    const viewer = { current: overrides.viewer === undefined ? null : overrides.viewer };
    render(
      <ContextMenuHost
        t={t}
        canEdit={overrides.canEdit ?? true}
        viewer={viewer}
        setRedactionMarks={setRedactionMarks}
        onPageAction={onPageAction}
      />,
    );
    return { setRedactionMarks, onPageAction };
  }

  /** A browser selection whose one client rectangle sits on page 2. */
  function selectWords(text: string) {
    const removeAllRanges = vi.fn();
    vi.spyOn(window, 'getSelection').mockReturnValue({
      isCollapsed: false,
      rangeCount: 1,
      toString: () => text,
      getRangeAt: () => ({
        getClientRects: () => [{ left: 10, top: 20, right: 60, bottom: 32, width: 50, height: 12 }],
      }),
      removeAllRanges,
    } as unknown as Selection);
    return removeAllRanges;
  }
  const pageViewer = (setZoom = vi.fn()) =>
    ({
      pointToPage: (x: number, y: number) => ({ pageIndex: 2, x, y }),
      // The selection's lines are merged along the page's own direction, so the page's turn is read.
      pageGeometry: () => ({ x: 0, y: 0, width: 600, height: 800, rotation: 0 as const }),
      setZoom,
    }) as unknown as ViewerApi;

  it('renders nothing until the store holds a menu, and closes through it', async () => {
    const user = userEvent.setup();
    host();
    expect(screen.queryByRole('menu')).toBeNull();

    act(() => openContextMenu({ x: 5, y: 6, hasSelection: false, pageIndex: null }));
    expect(screen.getByRole('menu')).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: 'Copy' })).toBeNull();

    await user.keyboard('{Escape}');
    expect(exportStore.get().contextMenu).toBeNull();
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('offers the selection entries only when words are selected, and arms the markup tools', async () => {
    const user = userEvent.setup();
    host();
    act(() => openContextMenu({ x: 5, y: 6, hasSelection: true, selectedText: 'words', pageIndex: null }));

    await user.click(screen.getByRole('menuitem', { name: t('context.highlight') }));
    expect(coreStore.get().canvasTool).toBe('highlight');
    expect(exportStore.get().contextMenu).toBeNull();

    act(() => openContextMenu({ x: 5, y: 6, hasSelection: true, selectedText: 'words', pageIndex: null }));
    await user.click(screen.getByRole('menuitem', { name: t('context.underline') }));
    expect(coreStore.get().canvasTool).toBe('underline');

    act(() => openContextMenu({ x: 5, y: 6, hasSelection: true, selectedText: 'words', pageIndex: null }));
    await user.click(screen.getByRole('menuitem', { name: t('context.strikeout') }));
    expect(coreStore.get().canvasTool).toBe('strikeout');
  });

  it('copies the selected words to the clipboard', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn(() => Promise.resolve());
    vi.spyOn(navigator.clipboard, 'writeText').mockImplementation(writeText);
    host();
    act(() => openContextMenu({ x: 5, y: 6, hasSelection: true, selectedText: 'words', pageIndex: null }));

    await user.click(screen.getByRole('menuitem', { name: t('context.copy') }));

    expect(writeText).toHaveBeenCalledWith('words');
  });

  it('copies nothing when the menu carries no selected text', async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    host();
    act(() => openContextMenu({ x: 5, y: 6, hasSelection: true, pageIndex: null }));

    await user.click(screen.getByRole('menuitem', { name: t('context.copy') }));

    expect(writeText).not.toHaveBeenCalled();
  });

  it('turns the selected words into pending redaction areas and arms the redact tool', async () => {
    const user = userEvent.setup();
    const removeAllRanges = selectWords('secret');
    const { setRedactionMarks } = host({ viewer: pageViewer() });
    act(() => openContextMenu({ x: 5, y: 6, hasSelection: true, selectedText: 'secret', pageIndex: null }));

    await user.click(screen.getByRole('menuitem', { name: t('context.redact') }));

    expect(setRedactionMarks).toHaveBeenCalledTimes(1);
    const change = setRedactionMarks.mock.calls[0]?.[0] as (marks: readonly unknown[]) => readonly unknown[];
    const existing = { id: 'old', mark: {} };
    const next = change([existing]) as { id: string; mark: unknown }[];
    expect(next[0]).toBe(existing);
    expect(next).toHaveLength(2);
    expect(next[1]?.mark).toEqual({ pageIndex: 2, space: 'app-v1', rect: [10, 20, 60, 32] });
    expect(next[1]?.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(removeAllRanges).toHaveBeenCalledTimes(1);
    expect(coreStore.get().canvasTool).toBe('redact');
  });

  it('arms the redact tool and marks nothing when the selection covers no page', async () => {
    const user = userEvent.setup();
    vi.spyOn(window, 'getSelection').mockReturnValue({ isCollapsed: true, rangeCount: 0 } as Selection);
    const { setRedactionMarks } = host({ viewer: pageViewer() });
    act(() => openContextMenu({ x: 5, y: 6, hasSelection: true, selectedText: 'secret', pageIndex: null }));

    await user.click(screen.getByRole('menuitem', { name: t('context.redact') }));

    expect(setRedactionMarks).not.toHaveBeenCalled();
    expect(coreStore.get().canvasTool).toBe('redact');
  });

  it('arms the redact tool and marks nothing while no viewer is mounted', async () => {
    const user = userEvent.setup();
    const { setRedactionMarks } = host({ viewer: null });
    act(() => openContextMenu({ x: 5, y: 6, hasSelection: true, selectedText: 'secret', pageIndex: null }));

    await user.click(screen.getByRole('menuitem', { name: t('context.redact') }));

    expect(setRedactionMarks).not.toHaveBeenCalled();
    expect(coreStore.get().canvasTool).toBe('redact');
  });

  it('arms the note tool to add a note', async () => {
    const user = userEvent.setup();
    host();
    act(() => openContextMenu({ x: 5, y: 6, hasSelection: true, selectedText: 'words', pageIndex: null }));

    await user.click(screen.getByRole('menuitem', { name: t('context.addNote') }));

    expect(coreStore.get().canvasTool).toBe('note');
  });

  it('runs the page actions on the page it was opened on, else on the page on screen', async () => {
    const user = userEvent.setup();
    const { onPageAction } = host();
    // Another page is selected in the page list.
    openStore.set({ selectedPages: [1] });
    saveStore.set({ currentPage: 6 });
    for (const [pageIndex, page] of [
      [4, 4],
      [null, 6],
    ] as const) {
      const pages = [page];
      for (const [key, action] of [
        ['context.rotateCW', { kind: 'rotate', direction: 'right', pages }],
        ['context.rotateCCW', { kind: 'rotate', direction: 'left', pages }],
        ['context.deletePage', { kind: 'delete', pages }],
      ] as const) {
        act(() => openContextMenu({ x: 5, y: 6, hasSelection: false, pageIndex }));
        await user.click(screen.getByRole('menuitem', { name: t(key) }));
        expect(onPageAction).toHaveBeenLastCalledWith(action);
      }
    }
    expect(onPageAction).toHaveBeenCalledTimes(6);
  });

  it('arms the text, free text and ink tools', async () => {
    const user = userEvent.setup();
    host();
    for (const [key, tool] of [
      ['context.addText', 'freetext'],
      ['context.editText', 'text'],
      ['context.drawInk', 'ink'],
    ] as const) {
      act(() => openContextMenu({ x: 5, y: 6, hasSelection: false, pageIndex: null }));
      await user.click(screen.getByRole('menuitem', { name: t(key) }));
      expect(coreStore.get().canvasTool).toBe(tool);
    }
  });

  it('fits the page width on the viewer on screen, and does nothing without one', async () => {
    const user = userEvent.setup();
    const setZoom = vi.fn();
    const withViewer = host({ viewer: pageViewer(setZoom) });
    expect(withViewer.onPageAction).not.toHaveBeenCalled();
    act(() => openContextMenu({ x: 5, y: 6, hasSelection: false, pageIndex: null }));
    await user.click(screen.getByRole('menuitem', { name: t('context.fitWidth') }));
    expect(setZoom).toHaveBeenCalledWith('page-width');
    cleanup();

    host({ viewer: null });
    act(() => openContextMenu({ x: 5, y: 6, hasSelection: false, pageIndex: null }));
    await user.click(screen.getByRole('menuitem', { name: t('context.fitWidth') }));
    expect(exportStore.get().contextMenu).toBeNull();
  });

  it('disables the entries that write while the document cannot be edited', () => {
    host({ canEdit: false });
    act(() => openContextMenu({ x: 5, y: 6, hasSelection: false, pageIndex: null }));
    expect(
      (screen.getByRole('menuitem', { name: t('context.deletePage') }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(
      (screen.getByRole('menuitem', { name: t('context.fitWidth') }) as HTMLButtonElement).disabled,
    ).toBe(false);
  });
});
