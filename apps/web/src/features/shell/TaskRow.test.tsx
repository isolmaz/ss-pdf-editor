// @vitest-environment happy-dom
/** The task tabs and the entry to every tool. */

import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createTranslator } from 'pdf-shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { coreStore, initialCoreState, selectTool } from '../core/core-store';
import { initialShellState, shellStore } from './shell-store';
import { TaskRow } from './TaskRow';

const t = createTranslator('en');
const tabs = () => screen.getAllByRole('tab');
const selected = () => tabs().filter((tab) => tab.getAttribute('aria-selected') === 'true');

beforeEach(() => {
  coreStore.set(initialCoreState());
  shellStore.set(initialShellState());
  render(<TaskRow t={t} />);
});
afterEach(cleanup);

describe('TaskRow', () => {
  it('shows six tabs with the task of the document on, and nothing else in the tab list', () => {
    const list = screen.getByRole('tablist', { name: 'Tasks' });
    expect([...list.children]).toEqual(tabs());
    expect(tabs()).toHaveLength(6);
    expect(selected()).toEqual([tabs()[0]]);
    expect(list.contains(screen.getByRole('button', { name: /All tools/ }))).toBe(false);
  });

  it('changes the task with a click and puts the active tool away', async () => {
    selectTool('hand');
    await userEvent.click(tabs()[1] as HTMLElement);
    expect(shellStore.get().task).toBe('annotate');
    expect(selected()).toEqual([tabs()[1]]);
    expect(coreStore.get().canvasTool).toBe('select');
  });

  it('is one tab stop: the arrows, Home and End move and select, round both ends', async () => {
    const user = userEvent.setup();
    await user.tab();
    const visited: (string | undefined)[] = [];
    for (const key of ['{ArrowRight}', '{End}', '{ArrowRight}', '{ArrowLeft}', '{Home}']) {
      await user.keyboard(key);
      expect(selected()).toEqual([document.activeElement]);
      visited.push(shellStore.get().task);
    }
    expect(visited).toEqual(['annotate', 'document', 'edit', 'document', 'edit']);
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /All tools/ }));
  });

  it('opens the library with its last entry, and says that it is open', async () => {
    const entry = screen.getByRole('button', { name: /All tools/ });
    expect(entry.getAttribute('aria-expanded')).toBe('false');
    await userEvent.click(entry);
    expect(shellStore.get().libraryOpen).toBe(true);
    expect(entry.getAttribute('aria-expanded')).toBe('true');
  });
});
