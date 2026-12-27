/**
 * Command registry.
 *
 * One description per user action, consumed by every surface that offers it — the
 * menus, the tool row and the `Ctrl+K` tool library. Every action therefore has an
 * accessible name, a shortcut hint and a single implementation, which is what
 * "every mouse action has a keyboard equivalent" needs in practice.
 *
 * Commands are built by the app on every render (they close over live state) and
 * passed down; the components stay presentational so the library, the menus and
 * the tool row can never drift apart.
 */

import type { MessageKey } from 'pdf-shared';

export type MenuGroup = 'file' | 'edit' | 'view' | 'page' | 'tools' | 'settings' | 'help';

export const MENU_GROUP_KEYS: Record<MenuGroup, MessageKey> = {
  file: 'shell.menu.file',
  edit: 'shell.menu.edit',
  view: 'shell.menu.view',
  page: 'shell.menu.page',
  tools: 'shell.menu.tools',
  settings: 'shell.menu.settings',
  help: 'shell.menu.help',
};

export interface Command {
  readonly id: string;
  readonly labelKey: MessageKey;
  readonly group: MenuGroup;
  /** Display-only hint (the binding itself lives in one table, `useShortcuts`). */
  readonly shortcut?: string;
  readonly disabled?: boolean;
  /** Why the command is unavailable: shown on its entry while it is disabled, and only then. */
  readonly disabledReason?: MessageKey;
  readonly checked?: boolean;
  /** Running it removes something at once: a search does not offer it for Enter on part of its name. */
  readonly removes?: boolean;
  readonly keywords?: readonly string[];
  readonly run: () => void;
}
