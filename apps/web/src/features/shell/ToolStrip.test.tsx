// @vitest-environment happy-dom
/**
 * The strip of a narrow window: what the armed tool waits for, what is selected, and which areas
 * wait to be erased, each with the way on.
 */

import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { PdfDocumentHandle } from 'pdf-core/engines/pdfjs-handle';
import { SessionStore, type SessionTab } from 'pdf-model';
import { markTargetKey } from 'pdf-ui/tools';
import type { ViewerApi } from 'pdf-ui/viewer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { coreStore, initialCoreState, selectTool } from '../core/core-store';
import { adoptHandle, dropHandle } from '../core/handles';
import { toastStore } from '../core/toast-store';
import { annotationMark, redactionMark, t, writeMarks } from '../marks/marks-fixtures';
import { initialMarksState, marksStore } from '../marks/marks-store';
import { redactionChoicesChanged } from '../marks/redaction-store';
import { initialSaveState, saveStore, viewerChanged } from '../save/save-store';
import { initialSelectionState, selectionStore } from '../selection/selection-store';
import { openEdit } from '../selection/text-edit-fixtures';
import {
  initialTextToolState,
  paragraphOpened,
  paragraphRefused,
  textToolStore,
} from '../selection/text-tool-store';
import { initialShellState, shellStore } from './shell-store';
import { ToolStrip } from './ToolStrip';

let session: SessionStore;
let tabId = '';
const actions = { openDialog: vi.fn(), removeTargets: vi.fn(() => true) };
const button = (name: string) => screen.getByRole('button', { name });

beforeEach(() => {
  vi.clearAllMocks();
  coreStore.set({ ...initialCoreState(), compactViewport: true });
  marksStore.set(initialMarksState());
  saveStore.set(initialSaveState());
  selectionStore.set(initialSelectionState());
  shellStore.set(initialShellState());
  textToolStore.set(initialTextToolState());
  session = new SessionStore();
  const handle = { numPages: 1 } as unknown as PdfDocumentHandle;
  tabId = session.openDocument({ name: 'a.pdf', bytes: new Uint8Array([1]), sha256: 'h', pageCount: 1 }).id;
  adoptHandle(tabId, handle);
  viewerChanged({ document: handle } as unknown as ViewerApi);
});
afterEach(() => {
  cleanup();
  dropHandle(tabId);
});

const show = () => render(<ToolStrip session={session} tier="desktop" t={t} actions={actions} />);
const markAreas = (count: number) =>
  writeMarks(session, tabId, {
    annotations: [],
    measures: [],
    redactions: Array.from({ length: count }, (_, at) => redactionMark(`r${at}`, 0)),
  });

describe('ToolStrip', () => {
  it('is there only in a narrow window and while there is something to say', () => {
    const { container } = show();
    expect(container.firstChild).toBeNull();
    act(() => selectTool('highlight'));
    expect(container.firstChild).not.toBeNull();
    act(() => coreStore.set({ compactViewport: false }));
    expect(container.firstChild).toBeNull();
  });

  it('says what the armed tool waits for, and opens its settings only when asked', async () => {
    selectTool('highlight');
    show();
    expect(screen.getByText(t('tool.tools.highlight.hint'))).toBeTruthy();
    expect(shellStore.get().rightPanel.command).toBeNull();
    await userEvent.click(button(t('shell.menu.settings')));
    expect(shellStore.get().rightPanel.command).toBe('tools.highlight');
    expect(coreStore.get().canvasTool).toBe('highlight');
  });

  it('lets a tool without settings be put away', async () => {
    selectTool('link');
    show();
    await userEvent.click(button(t('op.cancel')));
    expect(coreStore.get().canvasTool).toBe('select');
  });

  it('deletes the selected mark', async () => {
    writeMarks(session, tabId, { annotations: [annotationMark('a1')], measures: [], redactions: [] });
    const key = markTargetKey('annotation', 'a1', 0);
    marksStore.set({
      targets: [{ key, family: 'annotation', id: 'a1', pageIndex: 0, boxes: [[0, 0, 1, 1]], label: 'Note' }],
    });
    selectionStore.set({ selectedKeys: [key] });
    show();
    await userEvent.click(button(t('mark.delete')));
    expect(actions.removeTargets).toHaveBeenCalledExactlyOnceWith([key]);
  });

  it('counts the marked areas, erases them, and leads to their list', async () => {
    selectTool('redact');
    markAreas(2);
    // Chosen in the panel, which is closed again.
    redactionChoicesChanged(tabId, { imageMethod: 'remove', clean: ['info', 'attachments'] });
    show();
    expect(screen.getByText(t('redact.count', { count: 2 }))).toBeTruthy();
    await userEvent.click(button(t('op.apply')));
    expect(actions.openDialog).toHaveBeenCalledExactlyOnceWith('redact', {
      imageMethod: 'remove',
      clean: ['info', 'attachments'],
    });
    await userEvent.click(button(t('redact.review')));
    expect(shellStore.get().rightPanel.command).toBe('tools.redact');
  });

  it('says that areas wait beside whatever else there is to say, and leads back to them', async () => {
    writeMarks(session, tabId, {
      annotations: [annotationMark('a1')],
      measures: [],
      redactions: [redactionMark('r0', 0)],
    });
    const waiting = () => screen.queryByText(t('redact.waiting', { count: 1 }));
    show();
    expect(waiting()).toBeTruthy();
    expect(screen.queryByRole('button', { name: t('op.apply') })).toBeNull();
    act(() => selectTool('highlight'));
    expect(waiting()).toBeTruthy();
    expect(screen.getByText(t('tool.tools.highlight.hint'))).toBeTruthy();
    act(() => {
      selectTool('select');
      selectionStore.set({ selectedKeys: [markTargetKey('annotation', 'a1', 0)] });
    });
    expect(waiting()).toBeTruthy();
    expect(button(t('mark.delete'))).toBeTruthy();
    await userEvent.click(button(t('redact.review')));
    expect(coreStore.get().canvasTool).toBe('redact');
    // The tool's own row counts them now.
    expect(waiting()).toBeNull();
  });

  it('holds the settings, cancel and apply of the paragraph being typed in', async () => {
    const tab = session.active as SessionTab;
    selectTool('text');
    show();
    expect(screen.getByText(t('tool.tools.text-edit.hint'))).toBeTruthy();
    act(() => paragraphOpened(openEdit(tab, 'New words')));
    expect(screen.getByText(t('text.title'))).toBeTruthy();
    await userEvent.click(button(t('shell.menu.settings')));
    expect(shellStore.get().rightPanel.command).toBe('tools.text-edit');
    await userEvent.click(button(t('op.cancel')));
    expect(textToolStore.get().edit).toBeNull();
    expect(toastStore.get().toast?.text).toBe(t('text.discarded'));
    // A paragraph that is as it was is simply left.
    act(() => paragraphOpened(openEdit(tab)));
    await userEvent.click(button(t('op.apply')));
    expect(textToolStore.get().edit).toBeNull();
    expect(coreStore.get().canvasTool).toBe('text');
  });

  it('says why a paragraph cannot be edited, and lets the tool be put away', async () => {
    selectTool('text');
    paragraphRefused('textedit.reason.type3');
    show();
    expect(screen.getByText(t('textedit.reason.type3'))).toBeTruthy();
    expect(screen.queryByRole('button', { name: t('op.apply') })).toBeNull();
    await userEvent.click(button(t('op.cancel')));
    expect(coreStore.get().canvasTool).toBe('select');
  });
});
