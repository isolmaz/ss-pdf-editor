import type { MessageKey } from 'pdf-shared';
import type { MenuGroup } from 'pdf-ui';
import type { CanvasToolId, NudgeDirection } from 'pdf-ui/tools';
import { useEffect } from 'react';

/**
 * The shell's keyboard layer: the shortcut infrastructure, with undo/redo, the
 * tool library and the side panels.
 *
 * One place owns the bindings so a second, competing handler cannot appear later.
 * `Ctrl+F` and `F3` are the document search's own
 * (`features/search/DocumentSearch.tsx`); this hook covers everything that
 * acts on the shell: open, save, export, zoom, page navigation.
 *
 * **One table, two readers.** `SHELL_SHORTCUTS` is the binding list: the handler
 * below runs from it, the help surface (`ShortcutsDialog`) prints it, and the menu
 * and library hints in `commands.ts` read their display text from it. A chord that
 * is listed is therefore a chord that runs — a second, hand-written shortcut list
 * is the one thing this file exists to prevent.
 *
 * **Modifier tolerance is the contract.** A chord names the modifier it needs and
 * nothing more: `Ctrl+O` also fires with `Shift` down, `Ctrl+=` is reached as the
 * physical `Ctrl` `+`, and the modifier-less keys (`F4`, `PageDown`) keep their
 * meaning whatever else is held. `Shift` is written only where it decides between two
 * bindings — `Ctrl+S` saves, `Ctrl+Shift+S` exports — and there the shifted row comes
 * first, so the more specific chord wins. A chord whose key the browser also gives
 * modified meanings is `bare` instead: the tool letters (`V`, `H`, `E`, `T`, `U`, `D`, `R`, `N`,
 * `K`, `M`, `X`) answer only with no modifier down, so `Ctrl+R`, `Ctrl+D` and the rest stay the
 * browser's own. A bare chord also stands down inside a menu or a list, where typed
 * letters belong to the widget, and ignores key repeat, so holding a letter does not toggle the
 * tool back and forth. `F5` is not bound: it stays the browser's reload; the right panel is
 * `Shift+F4`, beside `F4` for the left one.
 *
 * Editing contexts win: while the focus is in a field, a text area or a
 * `contenteditable` (the form widgets pdf.js renders are fields), the shell stays out
 * of the way — except for the five bindings marked `fromAnywhere`, and `Ctrl+S` is
 * the one that matters most: saving must keep working from anywhere. Undo is
 * deliberately part of the "editing wins" set: `Ctrl+Z` inside a form field must undo
 * the typing, not the document's last operation. A select, a checkbox or a slider has no typing to
 * undo: undo and redo run from there (`fromControls`), and so do the keys of the two side panels, because a
 * panel puts the focus in its first control by itself. Everything else is the control's.
 *
 * An open dialog wins the same way: the document behind it is not what its keys mean, so only the
 * `fromAnywhere` bindings run until it closes.
 *
 * Documented deviations from the usual desktop bindings, because the browser owns the key and a
 * binding that can never fire is dead code: `Ctrl+W` (close tab), `Ctrl+Tab`
 * (switch tab) and `Ctrl+Shift+R` (hard reload in Chromium) are not bound here, and
 * they are not listed as bindings either. Closing and switching tabs stay reachable
 * from the document menu; redaction is reached from the tool row and the tool library.
 */

/**
 * A shell action that can decline.
 *
 * `false` means **this key was not the shell's to answer** — there is no document, no
 * mark is selected, or a native action is the right one for the context — and the
 * binding then neither cancels the key nor stops it, so the engine and the browser
 * keep it.
 *
 * When the shell *does* answer, the key is consumed (see the handler below). That is
 * what makes "one undo, one delete, one select-all" true rather than hopeful:
 * pdf.js's own keyboard manager listens on `window` and acts on `Ctrl+Z`, `Ctrl+A`
 * and the delete keys whenever it has an editor tool armed, so an un-consumed key
 * would run the engine's action as well. The shell's own callbacks also fold that
 * pending native gesture into the session first (`stepHistoryNow` in
 * `features/pages/page-actions.ts`, `deleteMarkSelection` in `features/selection/`), which
 * is what leaves the *journal* as the only history —
 * and a field that is being edited still wins outright, because those bindings are
 * not `fromAnywhere` and are skipped while the focus is in a field.
 */
// `boolean | void`, not `unknown`: only `false` declines, so a handler that returned a
// Promise (an accidental `async`) would read as "handled"; this type rejects it.
// biome-ignore lint/suspicious/noConfusingVoidType: `void` is the "handled" return of a plain callback
type ShellAction = () => boolean | void;

export interface ShellShortcuts {
  readonly open: () => void;
  readonly save: () => void;
  readonly exportDocument: () => void;
  readonly print: () => void;
  readonly zoomIn: () => void;
  readonly zoomOut: () => void;
  readonly zoomReset: () => void;
  readonly fitWidth: () => void;
  /**
   * Page navigation declines (`false`) while a presentation is on: the presentation turns the
   * page keys itself, and a key both answered would turn two pages.
   */
  readonly nextPage: ShellAction;
  readonly previousPage: ShellAction;
  readonly firstPage: ShellAction;
  readonly lastPage: ShellAction;
  /** Editing, tool library and side panels. */
  readonly undo: ShellAction;
  readonly redo: ShellAction;
  readonly library: () => void;
  readonly toggleLeftDock: () => void;
  readonly toggleRightDock: () => void;
  /**
   * Arms a canvas tool, or puts the pointer back in select when it is the armed one (a second
   * press). Declines (`false`) while no document is open or the tool writes and the document is
   * not editable, so the letter is not swallowed to mean nothing.
   */
  readonly armTool: (tool: ShortcutTool) => boolean;
  readonly reading: () => void;
  readonly documentProperties: () => void;
  /** Opens find and replace; `false` when no editable document is open. */
  readonly findReplace?: () => boolean;
  /** Deletes the common layer's whole selection; `false` when there is nothing to delete. */
  readonly deleteSelection?: () => boolean;
  /** Moves the selection one step; `false` when there is none or it cannot be moved. */
  readonly nudgeSelection?: (direction: NudgeDirection) => boolean;
  /** Selects every mark of the common selection; `false` unless the select tool can answer. */
  readonly selectAllMarks?: () => boolean;
}

/** What a tool shortcut arms: a canvas tool, or `markup` for the markup button's last-used look. */
export type ShortcutTool = CanvasToolId | 'markup';

/**
 * One key chord, split into its parts so the matcher and the printed form are the
 * same fact. `key`/`alias` are `KeyboardEvent.key` values; single characters are
 * compared case-insensitively, named keys (`PageDown`, `F4`) exactly.
 */
export interface ShortcutChord {
  readonly key: string;
  /** A second key that fires the same chord — `'+'` beside `'='`, as the browser reports them. */
  readonly alias?: string;
  /** `Ctrl` (or `Cmd` on macOS) must be held. */
  readonly accel?: boolean;
  /**
   * `Shift` must be held. Left out, `Shift` is not part of the chord and is ignored:
   * the row that owns the shifted form is listed ahead of its plain sibling instead.
   */
  readonly shift?: boolean;
  /**
   * No modifier at all is held — not `Ctrl`, `Cmd`, `Shift` or `Alt`. For a key whose modified forms
   * belong to the browser, so the chord does not swallow them: the single tool letters.
   */
  readonly bare?: boolean;
}

/**
 * One shell binding.
 *
 * `id` is the command id where the capability has one (`commands.ts` builds the menu
 * and library from the same ids), so the menu hint, the library hint and this row
 * name one binding rather than three look-alikes.
 */
export interface ShellShortcut {
  readonly id: string;
  readonly group: MenuGroup;
  readonly labelKey: MessageKey;
  readonly chords: readonly ShortcutChord[];
  /** The tool a tool shortcut arms. */
  readonly tool?: ShortcutTool;
  /** A `bare` binding that also answers a key held down. */
  readonly repeats?: boolean;
  /** Runs while a field owns the focus or a dialog is open; every other binding stands down there. */
  readonly fromAnywhere?: boolean;
  /** Runs while a control that holds no text has the focus (a select, a checkbox, a slider). */
  readonly fromControls?: boolean;
  /**
   * Runs the binding. Returning `false` declines the key: the shell neither cancels
   * nor stops it, and the search continues with the next row. Every other return —
   * including the usual `undefined` — counts as handled.
   */
  // biome-ignore lint/suspicious/noConfusingVoidType: see `ShellAction` — `void` counts as handled
  readonly run: (shortcuts: ShellShortcuts) => boolean | void;
}

/**
 * The shell's bindings, in the order the help surface lists them — which is also the
 * order the handler tries them, first match wins. A row that owns a shifted chord
 * (`Ctrl+Shift+S`) therefore stands in front of the plain row it shares a key with
 * (`Ctrl+S`), because `Shift` is not part of the plain chord.
 *
 * `PageUp`/`PageDown`/`Home`/`End` are page navigation, not scrolling: the viewer
 * keeps the scroll keys for the page canvas.
 */
/**
 * One tool letter. `id` is the command id where the tool has a menu command (so the menu hint
 * comes from here), `key` is the plain letter.
 */
function toolShortcut(id: string, tool: ShortcutTool, key: string, labelKey: MessageKey): ShellShortcut {
  return { id, group: 'tools', labelKey, chords: [{ key, bare: true }], tool, run: (s) => s.armTool(tool) };
}

/** An arrow key moves the selected marks; with none selected it scrolls the page as ever. */
function nudgeShortcut(direction: NudgeDirection, key: string, labelKey: MessageKey): ShellShortcut {
  return {
    id: `edit.nudge-${direction}`,
    group: 'edit',
    labelKey,
    chords: [{ key, bare: true }],
    repeats: true,
    run: (shortcuts) => shortcuts.nudgeSelection?.(direction) ?? false,
  };
}

export const SHELL_SHORTCUTS: readonly ShellShortcut[] = [
  // File — the four gestures that must work from anywhere.
  {
    id: 'file.open',
    group: 'file',
    labelKey: 'tool.file.open.label',
    chords: [{ key: 'o', accel: true }],
    fromAnywhere: true,
    run: (shortcuts) => shortcuts.open(),
  },
  {
    // `Ctrl+Shift+S` exports, so the shifted row is tried before `Ctrl+S` saves.
    id: 'file.export',
    group: 'file',
    labelKey: 'tool.file.export.label',
    chords: [{ key: 's', accel: true, shift: true }],
    fromAnywhere: true,
    run: (shortcuts) => shortcuts.exportDocument(),
  },
  {
    id: 'file.save',
    group: 'file',
    labelKey: 'tool.file.save.label',
    chords: [{ key: 's', accel: true }],
    fromAnywhere: true,
    run: (shortcuts) => shortcuts.save(),
  },
  {
    id: 'file.print',
    group: 'file',
    labelKey: 'print.start',
    chords: [{ key: 'p', accel: true }],
    fromAnywhere: true,
    run: (shortcuts) => shortcuts.print(),
  },

  // Edit — `Ctrl+Shift+Z` redoes and `Ctrl+Y` is the other redo, so both are tried
  // before `Ctrl+Z` undoes.
  {
    id: 'edit.redo',
    group: 'edit',
    labelKey: 'shell.redo',
    chords: [
      { key: 'z', accel: true, shift: true },
      { key: 'y', accel: true },
    ],
    fromControls: true,
    run: (shortcuts) => shortcuts.redo(),
  },
  {
    id: 'edit.undo',
    group: 'edit',
    labelKey: 'shell.undo',
    chords: [{ key: 'z', accel: true }],
    fromControls: true,
    run: (shortcuts) => shortcuts.undo(),
  },
  {
    // The selected mark on the page, not a page or a text selection: `Delete` inside a
    // field belongs to the field, which is why this binding is not `fromAnywhere`. It
    // answers the **whole** common selection — every mark family at once — and declines
    // the key when there is nothing selected.
    id: 'edit.delete-mark',
    group: 'edit',
    labelKey: 'tool.edit.delete-mark.label',
    chords: [{ key: 'Delete' }, { key: 'Backspace' }],
    run: (shortcuts) => shortcuts.deleteSelection?.() ?? false,
  },
  nudgeShortcut('left', 'ArrowLeft', 'ann.tool.moveLeft'),
  nudgeShortcut('up', 'ArrowUp', 'ann.tool.moveUp'),
  nudgeShortcut('down', 'ArrowDown', 'ann.tool.moveDown'),
  nudgeShortcut('right', 'ArrowRight', 'ann.tool.moveRight'),
  {
    // `Ctrl/Cmd+A` selects the marks the select tool acts on. It answers only in that
    // tool with a document open and something to select: anywhere else — a native
    // tool armed, the hand, or a page with no marks — it declines, so the page's own
    // text selection and the engine's own select-all keep their meaning. Inside a field
    // it is already out of reach (`fromAnywhere` is absent).
    id: 'edit.select-all-marks',
    group: 'edit',
    labelKey: 'ann.selectAll',
    chords: [{ key: 'a', accel: true }],
    run: (shortcuts) => shortcuts.selectAllMarks?.() ?? false,
  },
  {
    // `Ctrl+H`, the find-and-replace chord of every word processor; `Ctrl+F` is the
    // document search.
    id: 'edit.find-replace',
    group: 'edit',
    labelKey: 'findReplace.title',
    chords: [{ key: 'h', accel: true }],
    run: (shortcuts) => shortcuts.findReplace?.() ?? false,
  },

  // View
  {
    id: 'view.zoom-in',
    group: 'view',
    labelKey: 'viewer.zoomIn',
    chords: [{ key: '=', alias: '+', accel: true }],
    run: (shortcuts) => shortcuts.zoomIn(),
  },
  {
    id: 'view.zoom-out',
    group: 'view',
    labelKey: 'viewer.zoomOut',
    chords: [{ key: '-', accel: true }],
    run: (shortcuts) => shortcuts.zoomOut(),
  },
  {
    id: 'view.zoom-reset',
    group: 'view',
    labelKey: 'viewer.zoomReset',
    chords: [{ key: '1', accel: true }],
    run: (shortcuts) => shortcuts.zoomReset(),
  },
  {
    id: 'view.fit-width',
    group: 'view',
    labelKey: 'viewer.fitWidth',
    chords: [{ key: '0', accel: true }],
    run: (shortcuts) => shortcuts.fitWidth(),
  },
  {
    id: 'view.reading',
    group: 'view',
    labelKey: 'reading.toggle',
    // F9, the reader-view key of Edge and Firefox. Not `Ctrl+H`: find and replace owns that
    // chord (the word processors' key), and the earlier row would always win.
    chords: [{ key: 'F9' }],
    run: (shortcuts) => shortcuts.reading(),
  },
  {
    // Ahead of `F4`, which fires with any modifier held. Not `F5`: that is the browser's reload.
    id: 'view.right-dock',
    group: 'view',
    labelKey: 'tool.view.right-dock.label',
    chords: [{ key: 'F4', shift: true }],
    fromControls: true,
    run: (shortcuts) => shortcuts.toggleRightDock(),
  },
  {
    id: 'view.left-dock',
    group: 'view',
    labelKey: 'tool.view.left-dock.label',
    chords: [{ key: 'F4' }],
    fromControls: true,
    run: (shortcuts) => shortcuts.toggleLeftDock(),
  },
  {
    id: 'tools.properties',
    group: 'tools',
    labelKey: 'properties.title',
    chords: [{ key: 'd', accel: true, shift: true }],
    run: (shortcuts) => shortcuts.documentProperties(),
  },
  // The tool letters, as the common PDF editors have them. Plain letters only (`bare`).
  toolShortcut('tools.select', 'select', 'v', 'tool.tools.select.label'),
  toolShortcut('tools.hand', 'hand', 'h', 'tool.tools.hand.label'),
  toolShortcut('tools.text-edit', 'text', 'e', 'cmd.textEdit.label'),
  toolShortcut('tools.freetext', 'freetext', 't', 'context.addText'),
  toolShortcut('tools.markup', 'markup', 'u', 'toolbar.markup'),
  toolShortcut('tools.ink', 'ink', 'd', 'tool.tools.ink.label'),
  toolShortcut('tools.shapes', 'shapes', 'r', 'ann.tool.shapes'),
  toolShortcut('tools.note', 'note', 'n', 'ann.tool.note'),
  toolShortcut('tools.link', 'link', 'k', 'link.tool'),
  toolShortcut('tools.measure', 'measure', 'm', 'toolbar.measure'),
  toolShortcut('tools.redact-area', 'redact', 'x', 'tool.tools.redact.label'),

  // Page navigation
  {
    id: 'page.next',
    group: 'page',
    labelKey: 'nav.nextPage',
    chords: [{ key: 'PageDown' }],
    run: (shortcuts) => shortcuts.nextPage(),
  },
  {
    id: 'page.previous',
    group: 'page',
    labelKey: 'nav.prevPage',
    chords: [{ key: 'PageUp' }],
    run: (shortcuts) => shortcuts.previousPage(),
  },
  {
    id: 'page.first',
    group: 'page',
    labelKey: 'shell.shortcuts.firstPage',
    chords: [{ key: 'Home' }],
    run: (shortcuts) => shortcuts.firstPage(),
  },
  {
    id: 'page.last',
    group: 'page',
    labelKey: 'shell.shortcuts.lastPage',
    chords: [{ key: 'End' }],
    run: (shortcuts) => shortcuts.lastPage(),
  },

  // Help
  {
    id: 'help.palette',
    group: 'help',
    labelKey: 'library.title',
    chords: [{ key: 'k', accel: true }],
    fromAnywhere: true,
    run: (shortcuts) => shortcuts.library(),
  },
];

/** The printed form of a named key; a single character prints as its upper-case self. */
const KEY_LABELS: Readonly<Record<string, string>> = {
  '=': '+',
  PageDown: 'PageDown',
  PageUp: 'PageUp',
  Home: 'Home',
  End: 'End',
  Delete: 'Delete',
  Backspace: 'Backspace',
  F4: 'F4',
  F9: 'F9',
  ArrowLeft: '←',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowRight: '→',
};

/** The name of the key `accel` stands for on this machine; the handler takes either. */
export const ACCEL_LABEL = /Mac|iP(hone|ad|od)/.test(globalThis.navigator?.platform ?? '') ? '⌘' : 'Ctrl';

/** `Ctrl+Shift+S` (`⌘+Shift+S` on macOS), `PageDown`, `Ctrl++` — derived from the chord, never written twice. */
export function chordLabel(chord: ShortcutChord): string {
  const parts: string[] = [];
  if (chord.accel === true) parts.push(ACCEL_LABEL);
  if (chord.shift === true) parts.push('Shift');
  parts.push(KEY_LABELS[chord.key] ?? chord.key.toUpperCase());
  return parts.join('+');
}

/** The display text for one binding: its chords, in order, separated by ` / `. */
export function shortcutLabel(binding: ShellShortcut): string {
  return binding.chords.map(chordLabel).join(' / ');
}

/**
 * The hint a menu or library entry shows for a binding.
 *
 * `commands.ts` builds its entries from command ids, so the lookup is by id and a
 * command that has no binding gets no hint — rather than a hand-written string that
 * could name a key nothing listens for.
 */
export function shortcutHint(id: string): string | undefined {
  const binding = SHELL_SHORTCUTS.find((candidate) => candidate.id === id);
  return binding === undefined ? undefined : shortcutLabel(binding);
}

/** A name with its shortcut after it, as a tooltip prints it; the bare name when there is none. */
export function withShortcut(name: string, shortcut: string | undefined): string {
  return shortcut === undefined ? name : `${name} (${shortcut})`;
}

/** One section of the help surface: a menu group and the bindings it holds. */
export interface ShellShortcutGroup {
  readonly group: MenuGroup;
  readonly rows: readonly {
    readonly id: string;
    readonly labelKey: MessageKey;
    readonly keys: string;
  }[];
}

/**
 * The help surface's data, grouped by the table's own order — the file actions first,
 * because that is the order a reader looks for them in.
 */
export const SHELL_SHORTCUT_GROUPS: readonly ShellShortcutGroup[] = (() => {
  const groups: { group: MenuGroup; rows: ShellShortcutGroup['rows'][number][] }[] = [];
  for (const binding of SHELL_SHORTCUTS) {
    const row = { id: binding.id, labelKey: binding.labelKey, keys: shortcutLabel(binding) };
    const current = groups[groups.length - 1];
    if (current === undefined || current.group !== binding.group) {
      groups.push({ group: binding.group, rows: [row] });
    } else {
      current.rows.push(row);
    }
  }
  return groups;
})();

/**
 * Whether a dialog owns the key: the focus is inside one, or one is open and the focus is on the
 * page body, where a control leaves it when it is disabled or removed while focused.
 */
export function dialogOwnsKey(target: EventTarget | null): boolean {
  const inside = target instanceof Element && target.closest('[role="dialog"],[role="alertdialog"]') !== null;
  return (
    inside || document.querySelector('[role="dialog"][data-open],[role="alertdialog"][data-open]') !== null
  );
}

/** The `input` types that hold no text, so the browser has nothing to undo in them. */
const TEXTLESS_INPUTS = new Set(['checkbox', 'radio', 'range', 'color', 'button', 'submit', 'reset', 'file']);

/** What the focused field keeps for itself: every key (`text`), or every key but undo (`control`). */
function fieldKind(target: EventTarget | null): 'text' | 'control' | null {
  if (!(target instanceof HTMLElement)) return null;
  if (target.isContentEditable || target.tagName === 'TEXTAREA') return 'text';
  if (target.tagName === 'SELECT') return 'control';
  if (!(target instanceof HTMLInputElement)) return null;
  return TEXTLESS_INPUTS.has(target.type) ? 'control' : 'text';
}

/**
 * Widgets that own the navigation keys (Home, End, Page Up/Down) and the plain letters while the
 * focus is inside them: the ARIA composite roles, the controls that take typed or arrowed values
 * (a select's `combobox` button, a `textbox`, a `spinbutton`, a `slider`), and a list that walks its
 * own rows (`data-owns-page-keys`).
 */
const COMPOSITE_WIDGETS =
  '[role="menubar"],[role="menu"],[role="listbox"],[role="tree"],[role="grid"],[role="combobox"],[role="textbox"],[role="spinbutton"],[role="slider"],[data-owns-page-keys]';

/** The keys a row of tabs walks with. It keeps the focus after a click, so every other key is the shell's. */
const TAB_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End']);

/**
 * Whether the focus sits in a composite widget (a menu, the thumbnail list, a slider):
 * those handle the page-navigation keys themselves, and the shell answering first (it
 * listens in the capture phase) would stop the widget from ever seeing them.
 */
export function inCompositeWidget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(COMPOSITE_WIDGETS) !== null;
}

/**
 * Whether `event` is the chord: the key (or its alias) matches, and every modifier the
 * chord *names* is held. A modifier the chord does not name is not checked — the
 * printed `Ctrl++` arrives as `'+'` with `Shift` down, which this chord does not demand,
 * and `F4` fires with `Shift`, `Ctrl` or `Alt` down. A `bare`
 * chord is the exception: it needs every modifier up.
 *
 * Single characters compare case-insensitively (`KeyboardEvent.key` reports `'S'`
 * while Shift is held); named keys (`PageDown`, `F4`) compare exactly.
 */
function chordMatches(chord: ShortcutChord, event: KeyboardEvent, accel: boolean): boolean {
  if (chord.accel === true && !accel) return false;
  if (chord.shift === true && !event.shiftKey) return false;
  if (chord.bare === true && (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)) return false;
  const same = (candidate: string) =>
    candidate.length === 1 ? candidate === event.key.toLowerCase() : candidate === event.key;
  return same(chord.key) || (chord.alias !== undefined && same(chord.alias));
}

export function useShellShortcuts(shortcuts: ShellShortcuts): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const accel = event.ctrlKey || event.metaKey;
      const field = fieldKind(event.target);
      const dialog = dialogOwnsKey(event.target);
      const composite =
        inCompositeWidget(event.target) ||
        (TAB_KEYS.has(event.key) &&
          event.target instanceof Element &&
          event.target.closest('[role="tablist"]') !== null);
      // A row of tools or choices walks its own buttons with the arrows, and a handle of a mark resizes it.
      const walksItself =
        event.target instanceof Element &&
        event.target.closest('[role="toolbar"],[role="radiogroup"],[data-mark-resize],[data-arrow-keys]') !==
          null;
      const ownsSelection =
        event.target instanceof Element && event.target.closest('[data-owns-select-keys]') !== null;
      for (const binding of SHELL_SHORTCUTS) {
        if (binding.fromAnywhere !== true) {
          if (dialog || field === 'text') continue;
          if (field === 'control' && binding.fromControls !== true) continue;
        }
        const bare = binding.chords.some((chord) => chord.bare === true);
        if (composite && (binding.group === 'page' || bare)) continue;
        if (walksItself && binding.repeats === true) continue;
        // In a view that selects pages (the page list, the organize grid) Ctrl+A selects pages, and
        // Delete never removes the marks on them.
        if (ownsSelection && (binding.id === 'edit.select-all-marks' || binding.id === 'edit.delete-mark')) {
          continue;
        }
        if (bare && event.repeat && binding.repeats !== true) continue;
        if (!binding.chords.some((chord) => chordMatches(chord, event, accel))) continue;
        /**
         * **One owner per key.** `false` means the shell did not answer: the row is
         * skipped and the event keeps travelling, so the engine's own keyboard manager
         * (which listens on `window` for `Ctrl+Z`, `Delete` and `Ctrl+A` whenever an
         * editor tool is armed) or the browser still gets it. When the shell *does*
         * answer, the key is consumed with `stopPropagation` — without that, arming a
         * native tool would run two undos, two deletes or two select-alls for one
         * keystroke, which is the defect this listener exists to prevent.
         *
         * The listener runs in the **capture** phase for the same reason: pdf.js
         * registers its own `keydown` on `window` before this one (the viewer mounts
         * inside the shell), so a bubble-phase handler could only ever act after the
         * engine had already acted.
         */
        const result = binding.run(shortcuts);
        if (result === false) continue;
        event.preventDefault();
        event.stopPropagation();
        return;
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [shortcuts]);
}
