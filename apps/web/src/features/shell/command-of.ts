import type { MessageKey, Translator } from 'pdf-shared';
import type { Command } from 'pdf-ui';
import type { PlacedId } from '../../task-table';

/** The command `id`, for a surface that has a fixed place for it. */
export function commandOf(commands: readonly Command[], id: PlacedId): Command {
  return commands.find((item) => item.id === id) as Command;
}

/** Why `command` cannot be used now; `undefined` while it can. Every disabled command has a reason. */
export function whyUnavailable(t: Translator, command: Command): string | undefined {
  return command.disabled === true ? t(command.disabledReason as MessageKey) : undefined;
}
