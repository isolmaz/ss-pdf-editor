/**
 * Escape, one step back per press: an open menu, dialog or sheet, then a drag or an unfinished line,
 * then text editing, then the document search, then the tool with its panel, then the
 * selected marks, then the selected pages.
 *
 * The first two are the business of what is open, and whoever answers the key says so with
 * `preventDefault`. The shell answers only a key that nobody took.
 */

import { useEffect } from 'react';
import { flushSync } from 'react-dom';
import { forgetTyped } from '../dialogs/dialogs-store';
import { clearPageSelection, openStore } from '../open/open-store';
import { closeFind } from '../search/find-store';
import { clearMarkSelection, selectedMarkKeys } from '../selection/selection-store';
import { discardTextEdit, type TextEditHost } from '../selection/text-edit-actions';
import { focusCanvas } from './canvas-focus';
import { putToolAway, shellStore } from './shell-store';

/** What closes itself with Escape and is still in the document while the key is on its way down. */
const OVERLAYS =
  '[aria-modal="true"],[role="dialog"][data-open],[role="alertdialog"][data-open],[role="menu"],[role="listbox"][data-open]';

/** The shell's own steps, the first that applies; whether one did. */
export function stepBack(host: TextEditHost): boolean {
  if (discardTextEdit(host)) return true;
  if (closeFind()) return true;
  // The key refuses an open form, as its Cancel does.
  if (shellStore.get().rightPanel.command !== null) forgetTyped();
  if (putToolAway()) return true;
  // The page organiser covers the marks: there the key is about the pages alone.
  if (shellStore.get().task !== 'pages' && selectedMarkKeys().length > 0) {
    clearMarkSelection();
    return true;
  }
  if (openStore.get().selectedPages.length === 0) return false;
  clearPageSelection();
  return true;
}

export function useEscape({ session, t }: TextEditHost): void {
  useEffect(() => {
    const onEscape = (event: KeyboardEvent) => {
      window.removeEventListener('keydown', onEscape);
      if (event.defaultPrevented) return;
      // On screen before the focus is looked at: what the step closed is gone, and its focus with it.
      if (!flushSync(() => stepBack({ session, t }))) return;
      event.preventDefault();
      // Anywhere but on the page body the focus is where the user has it, or what closed gave it on.
      if (document.activeElement === document.body) focusCanvas();
    };
    // Added while the key goes down, so it is the last listener the key reaches on its way up.
    const onKeyDown = (event: KeyboardEvent) => {
      window.removeEventListener('keydown', onEscape);
      if (event.key === 'Escape' && document.querySelector(OVERLAYS) === null) {
        window.addEventListener('keydown', onEscape);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keydown', onEscape);
    };
  }, [session, t]);
}
