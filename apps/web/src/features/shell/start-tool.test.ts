// @vitest-environment happy-dom
/** Starting a tool of the table, as the library and the tool row do. */

import type { Command } from 'pdf-ui';
import { beforeEach, describe, expect, it } from 'vitest';
import { coreStore, initialCoreState, selectTool } from '../core/core-store';
import { CANVAS_ID } from './canvas-focus';
import { initialShellState, openRightPanel, setTask, shellStore } from './shell-store';
import { startTool } from './start-tool';

const command = (id: string, run: () => void = () => {}): Command => ({
  id,
  labelKey: 'library.title',
  group: 'tools',
  run,
});

beforeEach(() => {
  coreStore.set(initialCoreState());
  shellStore.set(initialShellState());
  document.body.innerHTML = `<button></button><main id="${CANVAS_ID}" tabindex="-1"><div tabindex="-1" data-page-scroller></div></main>`;
  document.querySelector('button')?.focus();
});

describe('startTool', () => {
  it('shows the task of the tool before the tool starts', () => {
    let during: unknown;
    startTool(
      command('tools.ocr', () => {
        during = shellStore.get().task;
      }),
    );
    expect(during).toBe('document');
  });

  it('puts the tool and the panel that were active away, in the same task too', () => {
    setTask('annotate');
    selectTool('ink');
    openRightPanel('panel.comments');
    startTool(command('tools.note', () => selectTool('note')));
    expect(coreStore.get().canvasTool).toBe('note');
    expect(shellStore.get().rightPanel.command).toBeNull();
  });

  it('leaves the open panel alone for an action, which works on what is there', () => {
    setTask('annotate');
    openRightPanel('panel.comments');
    startTool(command('edit.select-all-marks'));
    expect(shellStore.get().rightPanel.command).toBe('panel.comments');
  });

  it('changes no task for a command with a place of its own', () => {
    setTask('fill');
    startTool(command('view.reading'));
    expect(shellStore.get().task).toBe('fill');
  });

  it('moves the focus to the pages for a tool used on them, and only then', () => {
    startTool(command('tools.ocr'));
    expect(document.activeElement?.tagName).toBe('BUTTON');
    startTool(command('tools.ink', () => selectTool('ink')));
    expect(document.activeElement?.hasAttribute('data-page-scroller')).toBe(true);
  });

  it('leaves the button that was used for the pages the organiser shows', () => {
    startTool(command('page.organize'));
    expect(document.activeElement?.hasAttribute('data-page-scroller')).toBe(true);
  });

  it('moves the focus to the organiser while it covers the pages', () => {
    document.querySelector('[data-page-scroller]')?.setAttribute('inert', '');
    startTool(command('tools.ink', () => selectTool('ink')));
    expect(document.activeElement?.id).toBe(CANVAS_ID);
  });
});
