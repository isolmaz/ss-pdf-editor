// @vitest-environment happy-dom
/** The tools of a task: which are in the row, which in "More", and what a press does. */

import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createTranslator, type MessageKey } from 'pdf-shared';
import type { Command } from 'pdf-ui';
import type { StampSource } from 'pdf-ui/dialog';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { recordingHost } from '../../command-host.fixtures';
import { buildCommands, type CommandHost } from '../../commands';
import { TASKS, type TaskId } from '../../task-table';
import { armStampTool, coreStore, initialCoreState, selectTool, useCore } from '../core/core-store';
import { armMeasure, useMeasureMode } from '../measure/measure-store';
import { closeReading, toggleReading } from '../reading/reading-store';
import { focusTools } from './canvas-focus';
import { panelOfDialog } from './right-panel';
import { initialShellState, openRightPanel, type RightPanelId, setTask, shellStore } from './shell-store';
import { startTool } from './start-tool';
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

describe('the keyboard', () => {
  it('comes back from the pages to the button it was on last', () => {
    mount('annotate');
    const [first, , third] = inRow() as [HTMLElement, HTMLElement, HTMLElement];
    focusTools();
    expect(document.activeElement).toBe(first);
    act(() => third.focus());
    act(() => third.blur());
    act(focusTools);
    expect(document.activeElement).toBe(third);
  });

  it('stays in the open menu, whose keys are not those of the row', async () => {
    mount('annotate');
    await userEvent.click(more());
    const items = within(await screen.findByRole('menu')).getAllByRole('menuitem');
    // The menu has no use for the arrow to the side, which the row would answer.
    await userEvent.keyboard('{End}{ArrowRight}');
    expect(document.activeElement).toBe(items.at(-1));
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

describe('every tool that stays on screen', () => {
  const picture = (role: StampSource['role']): StampSource => ({
    role,
    bytes: new Uint8Array([1]),
    dataUrl: 'data:,',
    pixelWidth: 1,
    pixelHeight: 1,
  });
  let stampRole: StampSource['role'];

  /** The row with commands that arm and open what the shell's do, once their dialog is answered. */
  function LiveRow() {
    const activeTool = useCore((state) => state.canvasTool);
    const stamp = useCore((state) => state.pendingStamp?.role ?? null);
    const measureMode = useMeasureMode();
    const { host } = recordingHost({
      activeTool,
      stamp,
      measureMode,
      armTool: selectTool,
      measure: armMeasure,
      openSignature: () => armStampTool(picture(stampRole)),
      addImage: () => armStampTool(picture('image')),
      openPanel: openRightPanel,
      openDialog: (id) => openRightPanel(panelOfDialog(id) as RightPanelId),
      detectFormFields: () => openRightPanel('tools.form-detect'),
    });
    const commands = buildCommands(host);
    return (
      <ToolRow
        t={t}
        commands={commands}
        runTool={(id) => {
          runTool(id);
          startTool(commands.find((command) => command.id === id) as Command);
        }}
      />
    );
  }

  const staying = TASKS.flatMap((task) =>
    task.tools.filter(({ kind }) => kind !== 'action').map((tool) => ({ ...tool, task: task.id })),
  );
  /** Its dialog holds the whole form, and nothing of it is left on the page. */
  const MODAL = 'tools.xfa-fill';
  const cases = staying
    .filter(({ id }) => id !== MODAL)
    .map((tool) => ({ ...tool, name: tool.id, role: 'signature' as StampSource['role'] }));
  const signature = cases.find(({ id }) => id === 'tools.signature-simple') as (typeof cases)[number];

  it.each([...cases, { ...signature, name: `${signature.id} with initials`, role: 'initials' as const }])(
    '$name is marked with its own hint, and a second press puts it away',
    async ({ id, task, level, kind, hintKey, role }) => {
      stampRole = role;
      setTask(task);
      const { container } = render(<LiveRow />);
      const name = t(
        buildCommands(recordingHost().host).find((command) => command.id === id)?.labelKey as MessageKey,
      );
      const user = userEvent.setup();
      if (level === 'row') await user.click(within(row()).getByRole('button', { name }));
      else {
        await user.click(more());
        await user.click(await screen.findByRole('menuitem', { name }));
      }
      await waitFor(() => expect(pressed()).toEqual([name]));
      expect(container.querySelector('p')?.textContent).toBe(
        kind === 'panel' ? '' : `${t(hintKey as MessageKey)} · ${t('shell.escToSelect')}`,
      );
      await user.click(within(row()).getByRole('button', { name }));
      expect(coreStore.get().canvasTool).toBe('select');
      expect(shellStore.get().rightPanel.command).toBeNull();
      expect(pressed()).toEqual(task === 'pages' ? [] : ['Select']);
      expect(runTool).toHaveBeenCalledExactlyOnceWith(id);
    },
  );

  it('is the link while the form for the drawn area is open, which waits for nothing on the page', async () => {
    setTask('edit');
    const { container } = render(<LiveRow />);
    // The area is drawn: the tool is done and its form is open.
    act(() => openRightPanel('tools.link'));
    const name = t('link.tool');
    expect(pressed()).toEqual([name]);
    expect(container.querySelector('p')?.textContent).toBe('');
    await userEvent.click(within(row()).getByRole('button', { name }));
    expect(shellStore.get().rightPanel.command).toBeNull();
    expect(runTool).not.toHaveBeenCalled();
  });

  it('is the armed measure alone while the panel holds the settings all three share', () => {
    setTask('annotate');
    act(() => armMeasure('area'));
    openRightPanel('tools.measure-distance');
    render(<LiveRow />);
    expect(pressed()).toHaveLength(1);
    expect(inRow().at(-1)?.getAttribute('aria-pressed')).toBe('true');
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
