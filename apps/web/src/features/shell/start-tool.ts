import type { Command } from 'pdf-ui';
import { taskOf } from '../../task-table';
import { coreStore, selectTool } from '../core/core-store';
import { focusCanvas } from './canvas-focus';
import { closeRightPanel, setTask } from './shell-store';

/**
 * Run a tool of the task table: its task comes on screen first, and the tool that was active is put
 * away. An action works on what is there, so it leaves the active tool alone. An armed tool is used
 * on the page and the organiser is the page, so the focus goes there. A command with a place of its own only runs.
 */
export function startTool(command: Command): void {
  const task = taskOf(command.id);
  if (task !== undefined) {
    setTask(task.id);
    if (task.tools.some(({ id, kind }) => id === command.id && kind !== 'action')) {
      selectTool('select');
      closeRightPanel();
    }
  }
  command.run();
  if (coreStore.get().canvasTool !== 'select' || command.id === 'page.organize') focusCanvas();
}
