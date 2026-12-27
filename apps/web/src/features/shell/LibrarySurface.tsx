/**
 * The tool library filled from the task table and the live commands. It carries the icon of every
 * tool, so it is loaded when the library opens (`ShellOverlays.tsx`).
 */

import { createTranslator, isLocaleLoaded, LOCALE_IDS, loadLocale, type Translator } from 'pdf-shared';
import type { Command } from 'pdf-ui';
import { type LibraryTool, ToolLibrary } from 'pdf-ui/library';
import { useEffect, useMemo, useState } from 'react';
import {
  LIBRARY_GROUPS,
  PLACE_LABELS,
  PLACED_COMMANDS,
  type PlacedCommand,
  type PlacedId,
  TASKS,
} from '../../task-table';
import { TOOL_ICONS } from '../../tool-icons';
import { shortcutHint } from '../../useShortcuts';

/** Translators for the languages the interface is not in: a tool is found by its name in any of them. */
function useOtherLanguages(locale: Translator['locale']): readonly Translator[] {
  const [others, setOthers] = useState<readonly Translator[]>([]);
  useEffect(() => {
    let stale = false;
    // A dictionary asked for without a network would stay unavailable for the life of the page.
    const wanted = LOCALE_IDS.filter((id) => id !== locale && (navigator.onLine || isLocaleLoaded(id)));
    void Promise.all(wanted.map(loadLocale)).then(
      () => {
        if (!stale) setOthers(wanted.map((id) => createTranslator(id)));
      },
      () => undefined,
    );
    return () => {
      stale = true;
    };
  }, [locale]);
  return others;
}

export interface LibrarySurfaceProps {
  readonly t: Translator;
  readonly commands: readonly Command[];
  readonly onClose: () => void;
  readonly onChoose: (commandId: string) => void;
  /** Absent while no document is on screen. */
  readonly onFindInDocument?: ((word: string) => void) | undefined;
}

export function LibrarySurface({ t, commands, onClose, onChoose, onFindInDocument }: LibrarySurfaceProps) {
  const others = useOtherLanguages(t.locale);
  const { groups, typed } = useMemo(() => {
    const byId = new Map(commands.map((command) => [command.id, command]));
    const toolOf = (
      { id, descriptionKey }: Pick<PlacedCommand, 'id' | 'descriptionKey'>,
      place: string,
    ): LibraryTool => {
      const command = byId.get(id) as Command;
      // Without a document the choice is still open: the shell asks for the file first.
      const blocked = command.disabled === true && command.disabledReason !== 'cmd.reason.noDocument';
      return {
        id,
        icon: TOOL_ICONS[id as PlacedId],
        name: t(command.labelKey),
        description: descriptionKey === undefined ? undefined : t(descriptionKey),
        place,
        shortcut: command.shortcut,
        otherNames: others.map((other) => other(command.labelKey)),
        keywords: command.keywords ?? [],
        removes: command.removes,
        unavailable: blocked ? t(command.disabledReason ?? 'cmd.reason.notReady') : undefined,
      };
    };
    const placed = (library: PlacedCommand['library']) =>
      PLACED_COMMANDS.filter((entry) => entry.library === library).map((entry) =>
        toolOf(entry, t(PLACE_LABELS[entry.place])),
      );
    return {
      groups: [
        ...TASKS.map((task) => ({
          id: task.id,
          label: t(task.labelKey),
          tools: task.tools.map((tool) =>
            toolOf(
              tool,
              tool.level === 'row' ? t(task.labelKey) : `${t(task.labelKey)} › ${t('shell.more')}`,
            ),
          ),
        })),
        ...LIBRARY_GROUPS.map(({ id, labelKey }) => ({ id, label: t(labelKey), tools: placed(id) })),
      ],
      typed: placed('typed'),
    };
  }, [t, commands, others]);
  return (
    <ToolLibrary
      t={t}
      groups={groups}
      typed={typed}
      shortcut={shortcutHint('help.palette')}
      onClose={onClose}
      onChoose={onChoose}
      onFindInDocument={onFindInDocument}
    />
  );
}
