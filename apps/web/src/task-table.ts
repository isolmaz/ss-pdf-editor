/**
 * Where every command lives: the six tasks with their tools, and the places of the commands that no
 * task holds. The task row, the tool row and the tool library all read this table, and a
 * command of `commands.ts` is in it exactly once (`task-table.test.ts`).
 *
 * A name is not repeated here: it is the command's own `labelKey`.
 */

import type { MessageKey } from 'pdf-shared';

export type TaskId = 'edit' | 'annotate' | 'pages' | 'fill' | 'protect' | 'document';

/** `row`: a button of the tool row; `more`: an entry of its "More" panel. */
export type ToolLevel = 'row' | 'more';

/**
 * What choosing the tool leaves on screen: an armed tool on the `page`, a side `panel`, a
 * `dialog`, or nothing, because the `action` is done at once.
 */
export type ToolKind = 'page' | 'panel' | 'dialog' | 'action';

export interface TaskTool<Id extends string = string> {
  /** The command that runs it. */
  readonly id: Id;
  readonly level: ToolLevel;
  readonly kind: ToolKind;
  readonly descriptionKey: MessageKey;
  /** What the armed tool waits for. */
  readonly hintKey?: MessageKey;
}

export interface Task {
  readonly id: TaskId;
  readonly labelKey: MessageKey;
  readonly shortLabelKey: MessageKey;
  /** What the canvas waits for while no tool of the task is active. */
  readonly hintKey: MessageKey;
  /** Said under the tools of "More": where to find what people look for here in vain. */
  readonly noteKey?: MessageKey;
  /** In the order of the tool row, then of "More". */
  readonly tools: readonly TaskTool[];
}

/** The tools that have a one-line description, read off the catalogue's keys. */
type DescribedId = MessageKey extends infer Key ? (Key extends `tool.${infer Id}.desc` ? Id : never) : never;

function tool<Id extends DescribedId>(
  id: Id,
  level: ToolLevel,
  kind: ToolKind,
  hintKey?: MessageKey,
): TaskTool<Id> {
  return {
    id,
    level,
    kind,
    descriptionKey: `tool.${id}.desc` as const,
    ...(hintKey === undefined ? {} : { hintKey }),
  };
}

const SELECT_HINT = 'tool.tools.select.hint';

const TASK_TABLE = [
  {
    id: 'edit',
    labelKey: 'mode.edit',
    shortLabelKey: 'mode.edit',
    hintKey: SELECT_HINT,
    tools: [
      tool('tools.text-edit', 'row', 'page', 'tool.tools.text-edit.hint'),
      tool('tools.freetext', 'row', 'page', 'tool.tools.freetext.hint'),
      tool('tools.image-add', 'row', 'page', 'tool.tools.image-add.hint'),
      tool('tools.link', 'row', 'page', 'tool.tools.link.hint'),
      tool('edit.find-replace', 'row', 'panel'),
      tool('tools.image-edit', 'more', 'panel'),
      tool('tools.watermark', 'more', 'panel'),
    ],
  },
  {
    id: 'annotate',
    labelKey: 'task.annotate',
    shortLabelKey: 'task.annotate',
    hintKey: SELECT_HINT,
    tools: [
      tool('tools.highlight', 'row', 'page', 'tool.tools.highlight.hint'),
      tool('tools.underline', 'row', 'page', 'tool.tools.underline.hint'),
      tool('tools.strikeout', 'row', 'page', 'tool.tools.strikeout.hint'),
      tool('tools.note', 'row', 'page', 'tool.tools.note.hint'),
      tool('tools.ink', 'row', 'page', 'tool.tools.ink.hint'),
      tool('tools.shapes', 'row', 'page', 'tool.tools.shapes.hint'),
      tool('panel.comments', 'row', 'panel'),
      tool('tools.squiggly', 'more', 'page', 'tool.tools.squiggly.hint'),
      tool('edit.select-all-marks', 'more', 'action'),
      tool('tools.measure-distance', 'more', 'page', 'tool.tools.measure-distance.hint'),
      tool('tools.measure-perimeter', 'more', 'page', 'tool.tools.measure-distance.hint'),
      tool('tools.measure-area', 'more', 'page', 'tool.tools.measure-distance.hint'),
    ],
  },
  {
    id: 'pages',
    labelKey: 'panel.pages',
    shortLabelKey: 'panel.pages',
    hintKey: 'task.pages.hint',
    tools: [
      tool('page.insert', 'row', 'panel'),
      tool('page.rotate-left', 'row', 'action'),
      tool('page.rotate-right', 'row', 'action'),
      tool('page.delete', 'row', 'action'),
      tool('page.duplicate', 'row', 'action'),
      tool('page.extract', 'row', 'panel'),
      tool('page.split', 'row', 'panel'),
      tool('file.add', 'more', 'panel'),
      tool('page.replace', 'more', 'panel'),
      tool('page.boxes', 'more', 'panel'),
      tool('tools.numbering', 'more', 'panel'),
      tool('page.deskew', 'more', 'panel'),
      tool('page.labels', 'more', 'panel'),
      tool('page.split-two-up', 'more', 'panel'),
      tool('page.reverse', 'more', 'action'),
      tool('page.remove-blank', 'more', 'panel'),
      tool('tools.impose', 'more', 'panel'),
    ],
  },
  {
    id: 'fill',
    labelKey: 'tools.group.sign',
    shortLabelKey: 'sign.confirm',
    hintKey: SELECT_HINT,
    tools: [
      tool('tools.signature-simple', 'row', 'dialog', 'tool.tools.signature-simple.hint'),
      tool('tools.form-fields', 'row', 'panel'),
      tool('tools.form-create', 'row', 'panel'),
      tool('tools.form-detect', 'row', 'panel'),
      tool('tools.sign', 'row', 'panel'),
      tool('tools.form-data', 'more', 'panel'),
      tool('tools.xfa-fill', 'more', 'dialog'),
      tool('tools.xfa-flatten', 'more', 'panel'),
      tool('tools.xfa-data', 'more', 'panel'),
      tool('tools.xfa-remove', 'more', 'panel'),
    ],
  },
  {
    id: 'protect',
    labelKey: 'task.protect',
    shortLabelKey: 'task.protect.short',
    hintKey: SELECT_HINT,
    tools: [
      tool('tools.redact', 'row', 'page', 'tool.tools.redact.hint'),
      tool('tools.redaction-audit', 'row', 'panel'),
      tool('tools.security', 'row', 'panel'),
      tool('tools.unlock', 'row', 'panel'),
      tool('tools.sanitize', 'row', 'panel'),
      tool('settings.sensitive-session', 'more', 'action'),
      tool('settings.purge-document', 'more', 'action'),
    ],
  },
  {
    id: 'document',
    labelKey: 'task.document',
    shortLabelKey: 'task.document.short',
    hintKey: SELECT_HINT,
    noteKey: 'task.document.note',
    tools: [
      tool('tools.ocr', 'row', 'panel'),
      tool('tools.optimize', 'row', 'panel'),
      tool('tools.compare', 'row', 'panel'),
      tool('tools.accessibility', 'row', 'panel'),
      tool('tools.properties', 'row', 'panel'),
      tool('tools.pdfa-check', 'more', 'panel'),
      tool('tools.pdfa', 'more', 'panel'),
    ],
  },
] as const satisfies readonly Task[];

/** The tasks, in the order of their tabs. */
export const TASKS: readonly Task[] = TASK_TABLE;

/** The task that holds the command `id`; `undefined` for a command with a place of its own. */
export function taskOf(id: string): Task | undefined {
  return TASKS.find((task) => task.tools.some((entry) => entry.id === id));
}

export type PlaceId =
  | 'start'
  | 'topBar'
  | 'taskRow'
  | 'toolRow'
  | 'pages'
  | 'documentMenu'
  | 'downloadMenu'
  | 'settingsMenu'
  | 'viewMenu'
  | 'statusBar'
  | 'leftPanel'
  | 'rightPanel';

export const PLACE_LABELS: Readonly<Record<PlaceId, MessageKey>> = {
  start: 'place.start',
  topBar: 'place.topBar',
  taskRow: 'shell.tasks',
  toolRow: 'place.toolRow',
  pages: 'panel.pages',
  documentMenu: 'place.documentMenu',
  downloadMenu: 'op.result.download',
  settingsMenu: 'settings.open',
  viewMenu: 'shell.menu.view',
  statusBar: 'place.statusBar',
  leftPanel: 'place.leftPanel',
  rightPanel: 'place.rightPanel',
};

export type LibraryGroupId = 'new' | 'download' | 'view';

/** The library's groups after the six tasks. */
export const LIBRARY_GROUPS: readonly { readonly id: LibraryGroupId; readonly labelKey: MessageKey }[] = [
  { id: 'new', labelKey: 'library.group.new' },
  { id: 'download', labelKey: 'op.result.download' },
  { id: 'view', labelKey: 'shell.menu.view' },
];

export interface PlacedCommand<Id extends string = string> {
  readonly id: Id;
  readonly place: PlaceId;
  /**
   * The library group that lists it, in the order of this list; `typed` when only a search finds
   * it, and `self` for the command that opens the library.
   */
  readonly library: LibraryGroupId | 'typed' | 'self';
  readonly descriptionKey?: MessageKey;
}

function listed<Id extends DescribedId>(id: Id, place: PlaceId, library: LibraryGroupId): PlacedCommand<Id> {
  return { id, place, library, descriptionKey: `tool.${id}.desc` as const };
}

const PLACE_TABLE = [
  listed('file.open', 'start', 'new'),
  listed('file.new', 'start', 'new'),
  listed('file.convert', 'start', 'new'),
  listed('file.create-images', 'start', 'new'),
  listed('file.scan', 'start', 'new'),
  listed('file.merge', 'start', 'new'),
  listed('file.batch', 'start', 'new'),
  listed('file.repair', 'start', 'new'),
  listed('file.export', 'downloadMenu', 'download'),
  listed('file.save', 'downloadMenu', 'download'),
  listed('tools.export-images', 'downloadMenu', 'download'),
  listed('tools.export-text', 'downloadMenu', 'download'),
  listed('tools.export-office', 'downloadMenu', 'download'),
  listed('file.print', 'downloadMenu', 'download'),
  listed('view.single', 'viewMenu', 'view'),
  listed('view.book', 'viewMenu', 'view'),
  listed('view.reading', 'viewMenu', 'view'),
  listed('view.fullscreen', 'viewMenu', 'view'),
  listed('view.magnifier', 'viewMenu', 'view'),
  listed('view.snapshot', 'viewMenu', 'view'),
  listed('view.outline', 'leftPanel', 'view'),
  listed('tools.outline-edit', 'leftPanel', 'view'),
  listed('view.layers', 'leftPanel', 'view'),
  listed('panel.attachments', 'leftPanel', 'view'),
  listed('panel.signatures', 'leftPanel', 'view'),
  { id: 'page.organize', place: 'pages', library: 'typed' },
  { id: 'tools.select', place: 'toolRow', library: 'typed' },
  { id: 'tools.hand', place: 'toolRow', library: 'typed' },
  { id: 'edit.undo', place: 'topBar', library: 'typed' },
  { id: 'edit.redo', place: 'topBar', library: 'typed' },
  { id: 'edit.delete-mark', place: 'rightPanel', library: 'typed' },
  { id: 'edit.select-all-pages', place: 'pages', library: 'typed' },
  { id: 'edit.clear-selection', place: 'pages', library: 'typed' },
  { id: 'edit.rename', place: 'documentMenu', library: 'typed' },
  { id: 'panel.history', place: 'documentMenu', library: 'typed' },
  { id: 'file.close', place: 'documentMenu', library: 'typed' },
  { id: 'view.zoom-in', place: 'statusBar', library: 'typed' },
  { id: 'view.zoom-out', place: 'statusBar', library: 'typed' },
  { id: 'view.zoom-reset', place: 'statusBar', library: 'typed' },
  { id: 'view.fit-width', place: 'statusBar', library: 'typed' },
  { id: 'view.fit-page', place: 'statusBar', library: 'typed' },
  { id: 'view.left-dock', place: 'statusBar', library: 'typed' },
  { id: 'view.right-dock', place: 'viewMenu', library: 'typed' },
  { id: 'settings.open', place: 'settingsMenu', library: 'typed' },
  { id: 'settings.theme.light', place: 'settingsMenu', library: 'typed' },
  { id: 'settings.theme.dark', place: 'settingsMenu', library: 'typed' },
  { id: 'settings.theme.system', place: 'settingsMenu', library: 'typed' },
  { id: 'help.shortcuts', place: 'settingsMenu', library: 'typed' },
  { id: 'help.offline', place: 'settingsMenu', library: 'typed' },
  { id: 'help.prepare-offline', place: 'settingsMenu', library: 'typed' },
  { id: 'help.source', place: 'settingsMenu', library: 'typed' },
  { id: 'help.palette', place: 'taskRow', library: 'self' },
] as const satisfies readonly PlacedCommand[];

/** The commands that no task holds, with the place each one has instead. */
export const PLACED_COMMANDS: readonly PlacedCommand[] = PLACE_TABLE;

/** The id of every command the table places. */
export type PlacedId =
  | (typeof TASK_TABLE)[number]['tools'][number]['id']
  | (typeof PLACE_TABLE)[number]['id'];
