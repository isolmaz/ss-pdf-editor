import type { Command } from 'pdf-ui';
import type { PlacedId } from '../../task-table';

/** The command `id`, for a surface that has a fixed place for it. */
export function commandOf(commands: readonly Command[], id: PlacedId): Command {
  const command = commands.find((item) => item.id === id);
  if (command === undefined) throw new Error(`No command ${id}`);
  return command;
}
