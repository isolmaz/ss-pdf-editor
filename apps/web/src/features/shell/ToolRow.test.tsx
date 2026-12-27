// @vitest-environment happy-dom
/** The tools of a task: which are in the row, which in "More", and what a press does. */

import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createTranslator } from 'pdf-shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { recordingHost } from '../../command-host.fixtures';
import { buildCommands, type CommandHost } from '../../commands';
import { TASKS, type TaskId } from '../../task-table';
import { coreStore, initialCoreState, selectTool } from '../core/core-store';
import { closeReading, toggleReading } from '../reading/reading-store';
import { initialShellState, openRightPanel, setTask, shellStore } from './shell-store';
import { ToolRow } from './ToolRow';

const t = createTranslator('en');
const runTool = vi.fn<(id: string) => void>();

/** A window `width` em wide. */
function windowOf(width: number): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: width < Number(/width < ([\d.]+)em/.exec(query)?.[1]),
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

function mount(task: TaskId, host: Partial<CommandHost> = {}) {
  setTask(task);
  const commands = buildCommands(recordingHost({ activeTool: coreStore.get().canvasTool, ...host }).host);
  const view = render(<ToolRow t={t} commands={commands} runTool={runTool} />);
  const nameOf = (id: string) => {
    const command = commands.find((item) => item.id === id);
    if (command === undefined) throw new Error(`no command ${id}`);
    return t(command.labelKey);
  };
  return { ...view, nameOf };
}

const row = () => screen.getByRole('toolbar');
const inRow = () => within(row()).getAllByRole('button').slice(0, -1);
const more = () => within(row()).getAllByRole('button').at(-1) as HTMLElement;
const names = (elements: readonly HTMLElement[]) =>
  elements.map((element) => element.getAttribute('aria-label') ?? element.textContent);
const pressed = () => names(inRow().filter((button) => button.getAttribute('aria-pressed') === 'true'));

beforeEach(() => {
  windowOf(90);
  runTool.mockClear();
  coreStore.set(initialCoreState());
  shellStore.set(initialShellState());
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the reach of every tool', () => {
  it.each(TASKS.map((task) => [task.id, task] as const))(
    'has each tool of %s in the row or in "More", and runs it from there',
    async (id, task) => {
      const { nameOf } = mount(id);
      const user = userEvent.setup();
      const shown = names(inRow());
      for (const tool of task.tools) {
        const name = nameOf(tool.id);
        if (tool.level === 'row') {
          await user.click(within(row()).getByRole('button', { name }));
        } else {
          expect(shown).not.toContain(name);
          await user.click(more());
          const item = tool.id === 'settings.sensitive-session' ? 'menuitemcheckbox' : 'menuitem';
          await user.click(await screen.findByRole(item, { name }));
        }
        expect(runTool, tool.id).toHaveBeenLastCalledWith(tool.id);
      }
      expect(runTool).toHaveBeenCalledTimes(task.tools.length);
    },
  );

  it.each([
    [90, 'annotate', 9, 'More', 5],
    [50, 'annotate', 5, '+9 tools', 13],
    [40, 'annotate', 4, '+10 tools', 13],
    [30, 'annotate', 4, '+10 tools', 13],
    [30, 'pages', 4, '+13 tools', 17],
  ] as const)(
    'in a %i em wide window %s shows %i buttons and "%s" with %i tools',
    async (width, task, buttons, label, listed) => {
      windowOf(width);
      mount(task);
      expect(inRow()).toHaveLength(buttons);
      expect(more().textContent).toBe(label);
      await userEvent.click(more());
      const menu = await screen.findByRole('menu');
      const items = within(menu)
        .getAllByRole('menuitem')
        .filter((item) => item.getAttribute('aria-label') !== t('op.close'));
      expect(items).toHaveLength(listed);
    },
  );

  it('has no Select and no Pan in the page organiser', () => {
    mount('pages');
    expect(names(inRow())).not.toEqual(expect.arrayContaining(['Select']));
    expect(names(inRow())).not.toEqual(expect.arrayContaining(['Pan']));
  });
});

describe('a setting of a task', () => {
  it('is no active tool while it is on: it has a mark in "More", and a press switches it off', async () => {
    const { nameOf } = mount('protect', { sensitiveSession: true });
    const name = nameOf('settings.sensitive-session');
    expect(pressed()).toEqual(['Select']);
    expect(names(inRow())).not.toContain(name);
    await userEvent.click(more());
    const item = await screen.findByRole('menuitemcheckbox', { name });
    expect(item.getAttribute('aria-checked')).toBe('true');
    await userEvent.click(item);
    expect(runTool).toHaveBeenCalledExactlyOnceWith('settings.sensitive-session');
  });
});

describe('the active tool', () => {
  it('is Select while no tool is armed and no panel is open', () => {
    mount('edit');
    expect(pressed()).toEqual(['Select']);
  });

  it('stays marked while its panel is open, also in a task whose tools are panels', () => {
    setTask('document');
    openRightPanel('tools.ocr');
    const { nameOf } = mount('document');
    expect(pressed()).toEqual([nameOf('tools.ocr')]);
  });

  it('is shown last in the row when it comes from "More", until it is put away', () => {
    setTask('annotate');
    selectTool('squiggly');
    const { nameOf, rerender } = mount('annotate');
    expect(names(inRow()).at(-1)).toBe(nameOf('tools.squiggly'));
    expect(pressed()).toEqual([nameOf('tools.squiggly')]);
    act(() => selectTool('select'));
    rerender(<ToolRow t={t} commands={buildCommands(recordingHost().host)} runTool={runTool} />);
    expect(names(inRow())).not.toContain(nameOf('tools.squiggly'));
  });

  it('goes back to Select with a second press, whether it is armed or a panel', async () => {
    setTask('annotate');
    selectTool('ink');
    const { nameOf } = mount('annotate');
    await userEvent.click(within(row()).getByRole('button', { name: nameOf('tools.ink') }));
    expect(coreStore.get().canvasTool).toBe('select');
    act(() => openRightPanel('panel.comments'));
    await userEvent.click(within(row()).getByRole('button', { name: nameOf('panel.comments') }));
    expect(shellStore.get().rightPanel.command).toBeNull();
    expect(runTool).not.toHaveBeenCalled();
  });

  it('says what the canvas waits for, and how to get back to Select', () => {
    const { rerender, container } = mount('annotate');
    const hint = () => container.querySelector('p')?.textContent;
    expect(hint()).toBe('Click an item on the page to select it');
    act(() => selectTool('ink'));
    const commands = buildCommands(recordingHost({ activeTool: 'ink' }).host);
    rerender(<ToolRow t={t} commands={commands} runTool={runTool} />);
    expect(hint()).toBe('Drag on the page to draw · Esc returns to selection');
  });

  it('asks for nothing on the page while reading mode covers it', () => {
    const { container } = mount('annotate');
    const hint = () => container.querySelector('p')?.textContent;
    act(toggleReading);
    expect(hint()).toBeFalsy();
    act(closeReading);
    expect(hint()).toBe('Click an item on the page to select it');
  });
});

describe('a tool that cannot be used', () => {
  it('keeps the focus while the change it made is written, and does nothing until then', async () => {
    const user = userEvent.setup();
    const { rerender, nameOf } = mount('pages');
    const name = nameOf('page.rotate-right');
    const rotate = within(row()).getByRole('button', { name });
    await user.click(rotate);
    runTool.mockClear();
    rerender(
      <ToolRow t={t} commands={buildCommands(recordingHost({ canEdit: false }).host)} runTool={runTool} />,
    );
    expect(document.activeElement).toBe(rotate);
    expect(rotate.getAttribute('aria-disabled')).toBe('true');
    await user.keyboard('{Enter}');
    expect(runTool).not.toHaveBeenCalled();
  });

  it('is disabled in the row and in "More", and says why', async () => {
    const { nameOf } = mount('fill', { hasXfa: false, canEdit: false });
    const button = within(row()).getByRole('button', { name: nameOf('tools.form-create') });
    expect(button).toHaveProperty('disabled', true);
    expect(button.getAttribute('aria-description')).toBe(t('cmd.reason.cannotEdit'));
    await userEvent.click(more());
    const item = await screen.findByRole('menuitem', { name: nameOf('tools.xfa-data') });
    expect(item.getAttribute('aria-disabled')).toBe('true');
    expect(item.textContent).toContain(t('error.no-xfa.message'));
    await userEvent.click(item);
    expect(runTool).not.toHaveBeenCalled();
  });
});

describe('the keyboard', () => {
  it('has one tab stop and moves with the arrows, Home and End over what can be used', async () => {
    const { nameOf } = mount('protect', { protection: 'none' });
    const user = userEvent.setup();
    const at = () => document.activeElement?.textContent;
    await user.tab();
    expect(at()).toBe('Select');
    await user.keyboard('{End}');
    expect(document.activeElement).toBe(more());
    await user.keyboard('{ArrowLeft}');
    expect(at()).toBe(nameOf('tools.sanitize'));
    // "Remove password" is off for a document without one.
    await user.keyboard('{ArrowLeft}');
    expect(at()).toBe(nameOf('tools.security'));
    await user.keyboard('{Home}{ArrowLeft}');
    expect(document.activeElement).toBe(more());
    await user.keyboard('{ArrowRight}{ArrowRight}');
    expect(at()).toBe('Pan');
    const stops = within(row())
      .getAllByRole('button')
      .filter((button) => button.tabIndex === 0);
    expect(stops).toEqual([document.activeElement]);
  });

  it('opens "More" with the down arrow and gives the focus back with Escape', async () => {
    mount('edit');
    const user = userEvent.setup();
    act(() => more().focus());
    await user.keyboard('{ArrowDown}');
    expect(await screen.findByRole('menu')).toBeTruthy();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(more());
  });
});
