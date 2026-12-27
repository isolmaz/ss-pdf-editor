// @vitest-environment happy-dom
/**
 * The key handler against real keydown events: which keystrokes the shell answers and consumes,
 * and which it leaves to the browser. `F5` is the browser's reload and is not bound (the right panel is
 * `Shift+F4`); the tool letters answer only as plain letters outside a field, a menu and a dialog.
 */

import { cleanup, render, renderHook, screen } from '@testing-library/react';
import type { PdfDocumentHandle } from 'pdf-core';
import { createTranslator } from 'pdf-shared';
import { PagesPanel } from 'pdf-ui';
import { CloseDocumentDialog } from 'pdf-ui/dialog';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type ShellShortcuts, useShellShortcuts } from './useShortcuts';

function shortcuts(): ShellShortcuts {
  const action = () => vi.fn();
  return {
    open: action(),
    save: action(),
    exportDocument: action(),
    print: action(),
    zoomIn: action(),
    zoomOut: action(),
    zoomReset: action(),
    fitWidth: action(),
    nextPage: action(),
    previousPage: action(),
    firstPage: action(),
    lastPage: action(),
    undo: action(),
    redo: action(),
    library: action(),
    toggleLeftDock: action(),
    toggleRightDock: action(),
    armTool: action(),
    reading: action(),
    documentProperties: action(),
  };
}

/** Press `key` with the modifiers; the event reports whether the shell consumed it. */
function press(key: string, modifiers: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...modifiers });
  document.body.dispatchEvent(event);
  return event;
}

afterEach(cleanup);

describe('the arrows on a control that walks itself', () => {
  it.each([
    ['a handle, which resizes with them', 'data-mark-resize'],
    ['a row of choices', 'data-arrow-keys'],
  ])('are the business of %s; elsewhere they move the mark', (_name, attribute) => {
    const nudgeSelection = vi.fn(() => true);
    renderHook(() => useShellShortcuts({ ...shortcuts(), nudgeSelection }));
    const handle = document.body.appendChild(document.createElement('button'));
    handle.setAttribute(attribute, '');
    handle.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }),
    );
    expect(nudgeSelection).not.toHaveBeenCalled();
    handle.remove();
    press('ArrowRight');
    expect(nudgeSelection).toHaveBeenCalledExactlyOnceWith('right');
  });
});

describe('the focus on a tab', () => {
  it('leaves the tabs the keys they walk with, and the shell every other key', () => {
    const [actions, nudgeSelection] = [shortcuts(), vi.fn(() => true)];
    renderHook(() => useShellShortcuts({ ...actions, nudgeSelection }));
    document.body.innerHTML = '<div role="tablist"><button role="tab">Annotate</button></div>';
    const pressOnTab = (key: string) =>
      document
        .querySelector('button')
        ?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    for (const key of ['ArrowRight', 'ArrowLeft', 'Home', 'End']) pressOnTab(key);
    expect(nudgeSelection).not.toHaveBeenCalled();
    expect(actions.firstPage).not.toHaveBeenCalled();
    expect(actions.lastPage).not.toHaveBeenCalled();
    pressOnTab('d');
    expect(actions.armTool).toHaveBeenCalledExactlyOnceWith('ink');
    pressOnTab('PageDown');
    expect(actions.nextPage).toHaveBeenCalledTimes(1);
    document.body.replaceChildren();
  });
});

describe('the side panel keys', () => {
  it('toggles the right panel on Shift+F4 and consumes the key, without touching the page panel', () => {
    const actions = shortcuts();
    renderHook(() => useShellShortcuts(actions));

    const event = press('F4', { shiftKey: true });

    expect(actions.toggleRightDock).toHaveBeenCalledTimes(1);
    expect(actions.toggleLeftDock).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(true);
  });

  it.each([
    ['a select', '<select><option>All</option></select>'],
    ['a checkbox', '<input type="checkbox">'],
  ])('answer from %s, where a panel puts the focus', (_name, markup) => {
    const actions = shortcuts();
    renderHook(() => useShellShortcuts(actions));
    document.body.innerHTML = markup;
    const pressInControl = (init: KeyboardEventInit) => {
      const event = new KeyboardEvent('keydown', { key: 'F4', bubbles: true, cancelable: true, ...init });
      document.body.firstElementChild?.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(pressInControl({})).toBe(true);
    expect(actions.toggleLeftDock).toHaveBeenCalledTimes(1);
    expect(pressInControl({ shiftKey: true })).toBe(true);
    expect(actions.toggleRightDock).toHaveBeenCalledTimes(1);
    document.body.replaceChildren();
  });

  it('toggles the page panel on a plain F4', () => {
    const actions = shortcuts();
    renderHook(() => useShellShortcuts(actions));

    const event = press('F4');

    expect(actions.toggleLeftDock).toHaveBeenCalledTimes(1);
    expect(actions.toggleRightDock).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(true);
  });

  it.each<[string, KeyboardEventInit]>([
    ['F5', {}],
    ['Ctrl+F5', { ctrlKey: true }],
    ['Shift+F5', { shiftKey: true }],
    ['Alt+F5', { altKey: true }],
  ])('leaves %s to the browser: no toggle, key not consumed', (_chord, modifiers) => {
    const actions = shortcuts();
    renderHook(() => useShellShortcuts(actions));

    const event = press('F5', modifiers);

    expect(actions.toggleRightDock).not.toHaveBeenCalled();
    expect(actions.toggleLeftDock).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });
});

describe('the tool letters', () => {
  const LETTERS: readonly [string, string][] = [
    ['v', 'select'],
    ['h', 'hand'],
    ['e', 'text'],
    ['t', 'freetext'],
    ['u', 'markup'],
    ['d', 'ink'],
    ['r', 'shapes'],
    ['n', 'note'],
    ['k', 'link'],
    ['m', 'measure'],
    ['x', 'redact'],
  ];

  it.each(LETTERS)('%s arms %s and consumes the key, also as a capital with Caps Lock', (letter, tool) => {
    const actions = shortcuts();
    renderHook(() => useShellShortcuts(actions));

    const event = press(letter);
    press(letter.toUpperCase());

    expect(actions.armTool).toHaveBeenNthCalledWith(1, tool);
    expect(actions.armTool).toHaveBeenCalledTimes(2);
    expect(event.defaultPrevented).toBe(true);
  });

  it.each<[string, KeyboardEventInit]>([
    ['Ctrl', { ctrlKey: true }],
    ['Cmd', { metaKey: true }],
    ['Shift', { shiftKey: true }],
    ['Alt', { altKey: true }],
    ['AltGr', { ctrlKey: true, altKey: true }],
  ])('ignores a letter with %s held, so the browser and the other chords keep it', (_name, modifiers) => {
    const actions = shortcuts();
    renderHook(() => useShellShortcuts(actions));

    const event = press('r', modifiers);

    expect(actions.armTool).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });

  it.each(['input', 'textarea', 'select'])('stands down while the focus is in a %s', (tag) => {
    const actions = shortcuts();
    renderHook(() => useShellShortcuts(actions));
    const field = document.body.appendChild(document.createElement(tag));

    const event = new KeyboardEvent('keydown', { key: 'v', bubbles: true, cancelable: true });
    field.dispatchEvent(event);

    expect(actions.armTool).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
    field.remove();
  });

  it.each([
    ['a select', '<select id="x"><option>All</option></select>', true],
    ['a checkbox', '<input id="x" type="checkbox">', true],
    ['a radio button', '<input id="x" type="radio">', true],
    ['a slider', '<input id="x" type="range">', true],
    ['a colour', '<input id="x" type="color">', true],
    ['a text field', '<input id="x" type="text">', false],
    ['a number field', '<input id="x" type="number">', false],
    ['a search field', '<input id="x" type="search">', false],
    ['a text area', '<textarea id="x"></textarea>', false],
  ])('undoes and redoes the document from %s unless it has an undo of its own', (_name, html, answers) => {
    const actions = shortcuts();
    renderHook(() => useShellShortcuts(actions));
    const host = document.body.appendChild(document.createElement('div'));
    host.innerHTML = html;
    const send = (key: string, modifiers: KeyboardEventInit = {}) => {
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...modifiers });
      host.querySelector('#x')?.dispatchEvent(event);
      return event.defaultPrevented;
    };
    const consumed = [
      send('z', { ctrlKey: true }),
      send('z', { metaKey: true }),
      send('y', { ctrlKey: true }),
      send('Z', { metaKey: true, shiftKey: true }),
    ];
    const plain = [send('v'), send('ArrowDown'), send('Home'), send('Delete')];
    host.remove();

    expect(consumed).toEqual([answers, answers, answers, answers]);
    expect(actions.undo).toHaveBeenCalledTimes(answers ? 2 : 0);
    expect(actions.redo).toHaveBeenCalledTimes(answers ? 2 : 0);
    expect(plain).toEqual([false, false, false, false]);
    expect(actions.armTool).not.toHaveBeenCalled();
  });

  it('leaves undo to a dialog, also from a checkbox in it', () => {
    const actions = shortcuts();
    renderHook(() => useShellShortcuts(actions));
    const dialog = document.body.appendChild(document.createElement('div'));
    dialog.setAttribute('role', 'dialog');
    const box = dialog.appendChild(document.createElement('input'));
    box.type = 'checkbox';
    box.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }),
    );
    dialog.remove();
    expect(actions.undo).not.toHaveBeenCalled();
  });

  it.each([
    ['a menu', '<div role="menu"><button id="x" role="menuitem">Open</button></div>'],
    ['a list', '<ul role="listbox"><li id="x" role="option">Page</li></ul>'],
    ['a select', '<button id="x" role="combobox" aria-expanded="false">Page range</button>'],
    ['a text box', '<div id="x" role="textbox" tabindex="0">Title</div>'],
    ['a number field', '<div id="x" role="spinbutton" tabindex="0" aria-valuenow="3">3</div>'],
    ['a slider', '<div id="x" role="slider" tabindex="0" aria-valuenow="40">40</div>'],
    ['a dialog', '<div role="dialog"><button id="x">OK</button></div>'],
    ['an alert dialog', '<div role="alertdialog"><button id="x">OK</button></div>'],
  ])('stands down inside %s, where typed letters belong to the widget', (_name, html) => {
    const actions = shortcuts();
    renderHook(() => useShellShortcuts(actions));
    const host = document.body.appendChild(document.createElement('div'));
    host.innerHTML = html;

    const event = new KeyboardEvent('keydown', { key: 'n', bubbles: true, cancelable: true });
    host.querySelector('#x')?.dispatchEvent(event);

    expect(actions.armTool).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
    host.remove();
  });

  it('leaves the letter to a focused select button, and answers it again once the focus is back on the page', () => {
    const actions = shortcuts();
    renderHook(() => useShellShortcuts(actions));
    const select = document.body.appendChild(document.createElement('button'));
    select.setAttribute('role', 'combobox');
    select.focus();

    const typed = new KeyboardEvent('keydown', { key: 'v', bubbles: true, cancelable: true });
    select.dispatchEvent(typed);
    expect(actions.armTool).not.toHaveBeenCalled();
    expect(typed.defaultPrevented).toBe(false);

    select.remove();
    press('v');
    expect(actions.armTool).toHaveBeenCalledWith('select');
  });

  it('ignores key repeat: holding a letter does not toggle the tool back and forth', () => {
    const actions = shortcuts();
    renderHook(() => useShellShortcuts(actions));

    press('t');
    const repeat = press('t', { repeat: true });

    expect(actions.armTool).toHaveBeenCalledTimes(1);
    expect(repeat.defaultPrevented).toBe(false);
  });

  it('does not consume the letter when the shell declines it (no document, or it cannot edit)', () => {
    const actions = { ...shortcuts(), armTool: vi.fn(() => false) };
    renderHook(() => useShellShortcuts(actions));

    const event = press('d');

    expect(actions.armTool).toHaveBeenCalledWith('ink');
    expect(event.defaultPrevented).toBe(false);
  });
});

describe('an open dialog', () => {
  const t = createTranslator('en');
  const CHORDS: readonly (readonly [string, string, KeyboardEventInit])[] = [
    ['Delete', 'Delete', {}],
    ['Backspace', 'Backspace', {}],
    ['Ctrl+Z', 'z', { ctrlKey: true }],
    ['Ctrl+Y', 'y', { ctrlKey: true }],
    ['Ctrl+A', 'a', { ctrlKey: true }],
    ['Ctrl+H', 'h', { ctrlKey: true }],
    ['Ctrl+=', '=', { ctrlKey: true }],
    ['PageDown', 'PageDown', {}],
    ['Home', 'Home', {}],
    ['F4', 'F4', {}],
    ['F9', 'F9', {}],
  ];
  const openDialog = () => {
    const actions = {
      ...shortcuts(),
      deleteSelection: vi.fn(() => true),
      selectAllMarks: vi.fn(() => true),
      findReplace: vi.fn(() => true),
    };
    renderHook(() => useShellShortcuts(actions));
    render(
      <CloseDocumentDialog
        t={t}
        name="a.pdf"
        canSave
        busy={false}
        notice={null}
        onCancel={vi.fn()}
        onSave={vi.fn()}
        onExport={vi.fn()}
        onDiscard={vi.fn()}
      />,
    );
    return actions;
  };
  const pressOn = (target: Element, key: string, modifiers: KeyboardEventInit) => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...modifiers });
    target.dispatchEvent(event);
    return event;
  };

  it.each(CHORDS)('keeps %s from the document behind it, wherever the focus is', (_chord, key, modifiers) => {
    const actions = openDialog();
    const button = screen.getAllByRole('button')[0] as HTMLElement;

    const inside = pressOn(button, key, modifiers);
    // A control that is removed or disabled while it has the focus leaves the focus on the body.
    const unfocused = pressOn(document.body, key, modifiers);

    for (const action of Object.values(actions)) expect(action).not.toHaveBeenCalled();
    expect(inside.defaultPrevented).toBe(false);
    expect(unfocused.defaultPrevented).toBe(false);
  });

  it('leaves the bindings that work from anywhere alone', () => {
    const actions = openDialog();
    const button = screen.getAllByRole('button')[0] as HTMLElement;

    expect(pressOn(button, 's', { ctrlKey: true }).defaultPrevented).toBe(true);
    expect(pressOn(button, 'k', { ctrlKey: true }).defaultPrevented).toBe(true);

    expect(actions.save).toHaveBeenCalledTimes(1);
    expect(actions.library).toHaveBeenCalledTimes(1);
  });
});

describe('a view that selects pages', () => {
  const withMarks = () => ({
    ...shortcuts(),
    deleteSelection: vi.fn(() => true),
    selectAllMarks: vi.fn(() => true),
  });
  const pressIn = (target: Element, key: string, modifiers: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...modifiers });
    target.dispatchEvent(event);
    return event;
  };

  it('keeps Ctrl+A and Delete from selecting and deleting marks on the page behind it', () => {
    const actions = withMarks();
    renderHook(() => useShellShortcuts(actions));
    const host = document.body.appendChild(document.createElement('div'));
    host.innerHTML = '<section data-owns-select-keys=""><div id="x" tabindex="0">Page 1</div></section>';
    const inside = host.querySelector('#x') as Element;

    const selectAll = pressIn(inside, 'a', { ctrlKey: true });
    const remove = pressIn(inside, 'Delete');

    expect(actions.selectAllMarks).not.toHaveBeenCalled();
    expect(actions.deleteSelection).not.toHaveBeenCalled();
    expect(selectAll.defaultPrevented).toBe(false);
    expect(remove.defaultPrevented).toBe(false);
    host.remove();
  });

  it('leaves Ctrl+A in the page list to the list, which selects its pages', () => {
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        observe() {}
        disconnect() {}
      },
    );
    const actions = withMarks();
    renderHook(() => useShellShortcuts(actions));
    const onSelectionChange = vi.fn();
    render(
      <PagesPanel
        documentId="a"
        document={{ pageCount: 3, getPageLabels: async () => null } as unknown as PdfDocumentHandle}
        t={createTranslator('en')}
        currentPage={0}
        selectedPages={[0]}
        onSelectionChange={onSelectionChange}
        onGoToPage={vi.fn()}
        onPageAction={vi.fn()}
        editing
      />,
    );
    const page = screen.getByRole('option', { name: 'Go to page 1' });

    pressIn(page, 'a', { ctrlKey: true });
    pressIn(page, 'Delete');

    expect(onSelectionChange).toHaveBeenCalledExactlyOnceWith([0, 1, 2]);
    expect(actions.selectAllMarks).not.toHaveBeenCalled();
    expect(actions.deleteSelection).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('still answers the same keys anywhere else, and every other chord inside the view', () => {
    const actions = withMarks();
    renderHook(() => useShellShortcuts(actions));
    const host = document.body.appendChild(document.createElement('div'));
    host.innerHTML = '<section data-owns-select-keys=""><div id="x" tabindex="0">Page 1</div></section>';

    expect(press('a', { ctrlKey: true }).defaultPrevented).toBe(true);
    expect(press('Delete').defaultPrevented).toBe(true);
    expect(actions.selectAllMarks).toHaveBeenCalledTimes(1);
    expect(actions.deleteSelection).toHaveBeenCalledTimes(1);

    const undo = pressIn(host.querySelector('#x') as Element, 'z', { ctrlKey: true });
    expect(actions.undo).toHaveBeenCalledTimes(1);
    expect(undo.defaultPrevented).toBe(true);
    host.remove();
  });
});
