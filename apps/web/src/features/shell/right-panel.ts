/**
 * What the right panel is about, decided in one place for the panel, the compact strip and the
 * commands: the panel tool that was opened, else the settings of the armed tool, else the selected
 * marks. The text tool has settings once a paragraph is pointed at. With none of them there is no panel.
 * The page organiser covers the page and its marks: there only a panel that was opened is shown.
 */

import type { CanvasToolId, StyledMarkTool } from 'pdf-ui/tools';
import type { OperationDialogSpec } from 'pdf-ui/ui';
import { isStyledTool } from '../annotations/annotation-style';
import { coreStore, useCore } from '../core/core-store';
import { dialogsStore, useDialogs } from '../dialogs/dialogs-store';
import { selectionStore, useSelection } from '../selection/selection-store';
import { type TextToolState, textToolStore, useTextTool } from '../selection/text-tool-store';
import { closeRightPanel, openRightPanel, type RightPanelId, shellStore, useShell } from './shell-store';

/** The panel each operation form opens in: the command that asks for it. */
const DIALOG_PANELS: Readonly<Record<string, RightPanelId>> = {
  'add-document': 'file.add',
  'find-replace': 'edit.find-replace',
  'extract-pages': 'page.extract',
  split: 'page.split',
  'remove-blank-pages': 'page.remove-blank',
  'split-two-up': 'page.split-two-up',
  'insert-pages': 'page.insert',
  'replace-pages': 'page.replace',
  'page-boxes': 'page.boxes',
  deskew: 'page.deskew',
  'page-labels': 'page.labels',
  'page-numbers': 'tools.numbering',
  watermark: 'tools.watermark',
  compress: 'tools.optimize',
  impose: 'tools.impose',
  ocr: 'tools.ocr',
  redact: 'tools.redact',
  protect: 'tools.security',
  unlock: 'tools.unlock',
  sanitize: 'tools.sanitize',
  properties: 'tools.properties',
  'export-images': 'tools.export-images',
  'export-text': 'tools.export-text',
  'export-office': 'tools.export-office',
  pdfa: 'tools.pdfa',
  'outline-edit': 'tools.outline-edit',
  'image-edit': 'tools.image-edit',
  sign: 'tools.sign',
  'form-fields': 'tools.form-fields',
  'form-create-field': 'tools.form-create',
  'form-data': 'tools.form-data',
  'xfa-remove': 'tools.xfa-remove',
  'xfa-flatten': 'tools.xfa-flatten',
  'xfa-data': 'tools.xfa-data',
  'link-add': 'tools.link',
};

/** The panel of operation `id`; `copy` when it was asked to write a copy instead of the document. */
export function panelOfDialog(id: string, copy = false): RightPanelId | undefined {
  return copy ? 'download.compressed' : DIALOG_PANELS[id];
}

/** The panels that show something other than an operation's form. */
const VIEW_PANELS = [
  'panel.history',
  'panel.comments',
  'download.details',
  'tools.form-fields',
  'tools.form-detect',
  'tools.properties',
  'tools.redact',
  'tools.redaction-audit',
  'tools.compare',
  'tools.accessibility',
  'tools.pdfa-check',
] as const satisfies readonly RightPanelId[];
export type ViewPanelId = (typeof VIEW_PANELS)[number];

const isView = (command: RightPanelId): command is ViewPanelId =>
  VIEW_PANELS.some((view) => view === command);

/** The tools with settings, and the command that names each. */
const TOOL_PANELS: Readonly<Record<StyledMarkTool | 'measure' | 'redact', RightPanelId>> = {
  highlight: 'tools.highlight',
  underline: 'tools.underline',
  strikeout: 'tools.strikeout',
  squiggly: 'tools.squiggly',
  ink: 'tools.ink',
  shapes: 'tools.shapes',
  note: 'tools.note',
  freetext: 'tools.freetext',
  measure: 'tools.measure-distance',
  redact: 'tools.redact',
};
/** The selected marks as a panel that is asked for. */
const MARKS_PANEL: RightPanelId = 'edit.delete-mark';
/** The paragraph the text tool was pointed at. */
const PARAGRAPH_PANEL: RightPanelId = 'tools.text-edit';
export type SettingsTool = keyof typeof TOOL_PANELS;

const hasParagraph = ({ edit, refusal }: TextToolState): boolean => edit !== null || refusal !== null;

const hasSettings = (tool: CanvasToolId): tool is SettingsTool => tool === 'redact' || isStyledTool(tool);

export type PanelSubject =
  | { readonly kind: 'operation'; readonly command: RightPanelId; readonly spec: OperationDialogSpec }
  | { readonly kind: 'view'; readonly command: ViewPanelId }
  | { readonly kind: 'tool'; readonly tool: SettingsTool }
  | { readonly kind: 'paragraph' }
  | { readonly kind: 'marks' };

interface PanelState {
  readonly command: RightPanelId | null;
  readonly spec: OperationDialogSpec | null;
  readonly tool: CanvasToolId;
  readonly paragraph: boolean;
  readonly selected: boolean;
  /** The page organiser is on screen. */
  readonly organizing: boolean;
}

/** Whether the open form belongs to the panel that is asked for. */
export function formBelongsTo(command: RightPanelId | null, spec: OperationDialogSpec): boolean {
  return command !== null && (command === panelOfDialog(spec.id) || command === panelOfDialog(spec.id, true));
}

function subjectOf(state: PanelState): PanelSubject | null {
  const { command, spec, tool, paragraph, selected, organizing } = state;
  if (command !== null) {
    if (spec !== null && formBelongsTo(command, spec)) return { kind: 'operation', command, spec };
    if (isView(command)) return { kind: 'view', command };
  }
  if (organizing) return null;
  if (hasSettings(tool)) return { kind: 'tool', tool };
  if (tool === 'text' && paragraph) return { kind: 'paragraph' };
  return selected ? { kind: 'marks' } : null;
}

/** The panel that was asked for is over (its form was applied, its tool was put away). */
export function isSpent(command: RightPanelId | null, subject: PanelSubject | null): boolean {
  if (command === null || subject?.kind === 'operation' || subject?.kind === 'view') return false;
  if (subject?.kind === 'paragraph') return command !== PARAGRAPH_PANEL;
  return subject?.kind === 'tool'
    ? command !== TOOL_PANELS[subject.tool]
    : command !== MARKS_PANEL || subject === null;
}

export function usePanelSubject(): PanelSubject | null {
  const command = useShell((state) => state.rightPanel.command);
  const spec = useDialogs((state) => state.dialogSpec);
  const tool = useCore((state) => state.canvasTool);
  const paragraph = useTextTool(hasParagraph);
  const selected = useSelection((state) => state.selectedKeys.length > 0);
  const organizing = useShell((state) => state.task === 'pages');
  return subjectOf({ command, spec, tool, paragraph, selected, organizing });
}

/**
 * Whether the panel is on screen. Settings of a tool or a mark stand beside the page by themselves,
 * unless the user closed them; over the page they open only when they are asked for.
 */
export function useRightPanelOpen(): boolean {
  const subject = usePanelSubject();
  const asked = useShell((state) => state.rightPanel.command !== null);
  const closed = useShell((state) => state.settingsClosed);
  const compact = useCore((state) => state.compactViewport);
  return subject !== null && (asked || (!compact && !closed));
}

/** Open the settings of the armed tool or of the selected marks. */
export function openSettingsPanel(): void {
  const { canvasTool, compactViewport } = coreStore.get();
  shellStore.set({ settingsClosed: false });
  if (!compactViewport) return;
  if (hasSettings(canvasTool)) openRightPanel(TOOL_PANELS[canvasTool]);
  else openRightPanel(canvasTool === 'text' ? PARAGRAPH_PANEL : MARKS_PANEL);
}

/**
 * Put the selected marks in the panel beside the page, in place of another view. A form that is being
 * filled in stays, and so does the page of a narrow window, where the strip speaks for the marks.
 */
export function showSelectedMarks(): void {
  if (coreStore.get().compactViewport || dialogsStore.get().dialogSpec !== null) return;
  shellStore.set({ settingsClosed: false });
  if (shellStore.get().rightPanel.command !== null) openRightPanel(MARKS_PANEL);
}

/** Close the panel. The armed tool stays armed and the selection stays selected. */
export function hideRightPanel(): void {
  closeRightPanel();
  shellStore.set({ settingsClosed: true });
}

/** Shift+F4: close the panel, bring back the settings that were closed, or open the comments. */
export function toggleRightPanel(): void {
  const { rightPanel, settingsClosed, task } = shellStore.get();
  const { canvasTool, compactViewport } = coreStore.get();
  const settings =
    task !== 'pages' &&
    (hasSettings(canvasTool) ||
      (canvasTool === 'text' && hasParagraph(textToolStore.get())) ||
      selectionStore.get().selectedKeys.length > 0);
  if (rightPanel.command !== null || (settings && !settingsClosed && !compactViewport)) hideRightPanel();
  else if (settings) openSettingsPanel();
  else openRightPanel('panel.comments');
}
