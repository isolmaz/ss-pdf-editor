// @vitest-environment happy-dom
/** Escape: one press takes one step back, the first that applies. */

import { act, cleanup, render, renderHook } from '@testing-library/react';
import { SessionStore } from 'pdf-model';
import { createTranslator } from 'pdf-shared';
import type { OperationDialogSpec } from 'pdf-ui/ui';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { coreStore, initialCoreState, selectTool, useCore } from '../core/core-store';
import {
  dialogsStore,
  fieldTyped,
  initialDialogsState,
  operationDialogOpened,
} from '../dialogs/dialogs-store';
import { initialOpenState, openStore, selectPages } from '../open/open-store';
import { closeFind, findStore, openFind } from '../search/find-store';
import { initialSelectionState, selectionStore, selectMarks } from '../selection/selection-store';
import { openEdit } from '../selection/text-edit-fixtures';
import { initialTextToolState, paragraphOpened, textToolStore } from '../selection/text-tool-store';
import { CANVAS_ID } from './canvas-focus';
import { initialShellState, openRightPanel, setTask, shellStore, useShell } from './shell-store';
import { useEscape } from './use-escape';

const session = new SessionStore();

/** What Escape can still take back. */
const state = () => ({
  find: findStore.get().open,
  tool: coreStore.get().canvasTool,
  panel: shellStore.get().rightPanel.command,
  marks: selectionStore.get().selectedKeys.length,
  pages: openStore.get().selectedPages.length,
});

function press(target: EventTarget = document.body): boolean {
  const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

beforeEach(() => {
  coreStore.set(initialCoreState());
  shellStore.set(initialShellState());
  dialogsStore.set(initialDialogsState());
  openStore.set(initialOpenState());
  selectionStore.set(initialSelectionState());
  textToolStore.set(initialTextToolState());
  closeFind();
  renderHook(() => useEscape({ session, t: createTranslator('en') }));
});
afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

describe('Escape', () => {
  it('closes the search, then puts the tool and its panel away, then clears the selection', () => {
    selectMarks(['a', 'b']);
    selectTool('ink');
    openRightPanel('tools.ink');
    openFind();
    press();
    expect(state()).toMatchObject({ find: false, tool: 'ink', panel: 'tools.ink', marks: 2 });
    press();
    expect(state()).toMatchObject({ tool: 'select', panel: null, marks: 2 });
    expect(press()).toBe(true);
    expect(state()).toMatchObject({ marks: 0 });
    // Nothing is left: the key belongs to the browser again.
    expect(press()).toBe(false);
  });

  it('leaves the paragraph being typed in before the search and the tool', () => {
    const tab = session.openDocument({
      name: 'a.pdf',
      bytes: new Uint8Array([1]),
      sha256: 'a',
      pageCount: 1,
    });
    selectTool('text');
    paragraphOpened(openEdit(tab, 'New words'));
    openFind();
    expect(press()).toBe(true);
    expect(textToolStore.get().edit).toBeNull();
    expect(state()).toMatchObject({ find: true, tool: 'text' });
    press();
    press();
    expect(state()).toMatchObject({ find: false, tool: 'select' });
  });

  describe('and the focus', () => {
    /** The page, its list, the tool row, and a panel that is there while a tool is active. */
    function Editor() {
      const armed = useCore((state) => state.canvasTool !== 'select');
      const panel = useShell((state) => state.rightPanel.command !== null);
      return (
        <>
          <div role="toolbar">
            <button type="button" />
          </div>
          <div role="listbox">
            <div role="option" aria-selected="true" tabIndex={0} />
          </div>
          <main id={CANVAS_ID} tabIndex={-1} />
          {armed || panel ? <input /> : null}
        </>
      );
    }
    const focused = (selector: string): HTMLElement => {
      const element = document.querySelector<HTMLElement>(selector) as HTMLElement;
      element.focus();
      return element;
    };
    beforeEach(() => void render(<Editor />));

    it('gives the pages the focus the panel had', () => {
      act(() => openRightPanel('tools.ocr'));
      press(focused('input'));
      expect(document.querySelector('input')).toBeNull();
      expect(document.activeElement?.id).toBe(CANVAS_ID);
    });

    it('gives the pages a focus that was nowhere', () => {
      act(() => selectTool('ink'));
      press();
      expect(document.activeElement?.id).toBe(CANVAS_ID);
    });

    it.each(['[role="toolbar"] button', '[role="option"]'])('leaves it on %s', (selector) => {
      act(() => selectTool('text'));
      const element = focused(selector);
      press(element);
      expect(state().tool).toBe('select');
      expect(document.activeElement).toBe(element);
    });

    it('puts the tool away from a field of its settings, unless the field used the key', () => {
      act(() => selectTool('measure'));
      const field = focused('input');
      field.addEventListener('keydown', (event) => event.preventDefault(), { once: true });
      press(field);
      expect(state().tool).toBe('measure');
      expect(document.activeElement).toBe(field);
      press(field);
      expect(state().tool).toBe('select');
      expect(document.activeElement?.id).toBe(CANVAS_ID);
    });
  });

  it('refuses the open form: what was typed in it does not come back', () => {
    operationDialogOpened(
      { tabId: 'tab', workingId: 'w', name: 'a.pdf', pageCount: 1, bytes: new Uint8Array([1]) },
      { id: 'split' } as unknown as OperationDialogSpec,
    );
    fieldTyped('page', '2');
    openRightPanel('page.split');
    openFind();
    press();
    expect(dialogsStore.get().typed.get('tab')).toEqual({ split: { page: '2' } });
    press();
    expect(dialogsStore.get().typed.get('tab')).toEqual({});
  });

  it('clears the pages, not the marks, in the page organiser', () => {
    setTask('pages');
    selectPages([0, 1]);
    selectMarks(['a']);
    press();
    expect(state()).toMatchObject({ pages: 0, marks: 1 });
    expect(press()).toBe(false);
  });

  it('beside the page, puts the tool away first, then clears the marks and last the selected pages', () => {
    selectPages([0, 1]);
    selectMarks(['a']);
    selectTool('ink');
    press();
    expect(state()).toMatchObject({ tool: 'select', marks: 1, pages: 2 });
    press();
    expect(state()).toMatchObject({ marks: 0, pages: 2 });
    expect(press()).toBe(true);
    expect(state()).toMatchObject({ pages: 0 });
    expect(press()).toBe(false);
  });

  it('leaves the key to an open menu, dialog or sheet', () => {
    selectTool('ink');
    for (const markup of ['<div role="menu"></div>', '<div role="dialog" aria-modal="true"></div>']) {
      document.body.innerHTML = markup;
      // The overlay takes itself away before the key reaches the window.
      document.body.addEventListener('keydown', () => document.body.replaceChildren(), { once: true });
      press();
      expect(state().tool).toBe('ink');
    }
    press();
    expect(state().tool).toBe('select');
  });

  it('does nothing when the canvas used the key, even a listener added after the shell', () => {
    selectTool('ink');
    const cancelDrag = (event: Event) => event.preventDefault();
    window.addEventListener('keydown', cancelDrag);
    press();
    expect(state().tool).toBe('ink');
    window.removeEventListener('keydown', cancelDrag);
    press();
    expect(state().tool).toBe('select');
  });
});
