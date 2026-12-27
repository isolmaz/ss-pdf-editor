/** The task table against the command list: a command it misses has no place in the interface. */

import { createTranslator, loadLocale } from 'pdf-shared';
import { beforeAll, describe, expect, it } from 'vitest';
import { recordingHost } from './command-host.fixtures';
import { buildCommands } from './commands';
import { LIBRARY_GROUPS, PLACED_COMMANDS, TASKS } from './task-table';

const commands = buildCommands(recordingHost().host);
const taskTools = TASKS.flatMap((task) => task.tools);

/** What `ids` lacks of the command list, repeats, or names without a command behind it. */
function faults(ids: readonly string[]) {
  const known = commands.map((command) => command.id);
  return {
    missing: known.filter((id) => !ids.includes(id)),
    repeated: ids.filter((id, index) => ids.indexOf(id) !== index),
    unknown: ids.filter((id) => !known.includes(id)),
  };
}
const NONE = { missing: [], repeated: [], unknown: [] };

describe('the task table', () => {
  it('places each command exactly once', () => {
    expect(faults([...taskTools, ...PLACED_COMMANDS].map((entry) => entry.id))).toEqual(NONE);
  });

  it('gives each command one entry in the library, under a task, in a group or for a search', () => {
    const inGroup = (group: string) =>
      PLACED_COMMANDS.filter((entry) => entry.library === group).map((entry) => entry.id);
    // The library does not list the command that opens it.
    expect(inGroup('self')).toEqual(['help.palette']);
    expect(
      faults([
        ...taskTools.map((entry) => entry.id),
        ...LIBRARY_GROUPS.flatMap((group) => inGroup(group.id)),
        ...inGroup('typed'),
        ...inGroup('self'),
      ]),
    ).toEqual(NONE);
  });

  it('puts the tools of a row before those of its "More" panel', () => {
    for (const { id, tools } of TASKS) {
      const levels = tools.map((entry) => entry.level);
      expect(levels.lastIndexOf('row'), id).toBeLessThan(levels.indexOf('more'));
    }
  });
});

describe('in each language', () => {
  beforeAll(async () => {
    await loadLocale('tr');
    await loadLocale('en');
  });

  it.each(['tr', 'en'] as const)('has no two commands with the same %s name', (locale) => {
    const t = createTranslator(locale);
    const names = commands.map((command) => t(command.labelKey));
    expect(names.filter((name, index) => names.indexOf(name) !== index)).toEqual([]);
  });
});
