/**
 * The app's action list. Every capability is described once here — its name, its shortcut, whether
 * it is available and what runs it — and `task-table.ts` says where it lives, so a capability
 * cannot exist on one surface and be missing from the tool library (`Ctrl+K`).
 *
 * The list is a function of live state (`buildCommands`) rather than a constant:
 * enablement genuinely depends on what is open, what is selected and what the
 * device tier allows, and a disabled entry with a reason is better than a hidden
 * one (an unsupported capability is stated, never silently
 * failing).
 */

import { nextZoomStop, type Translator } from 'pdf-shared';
import type { Command } from 'pdf-ui';
import type { LeftPanelView } from 'pdf-ui/left-panel';
import type { CanvasToolId } from 'pdf-ui/tools';
import type { RightPanelId } from './features/shell/shell-store';
import type { PageAction } from './operations';
import { shortcutHint } from './useShortcuts';

/** The public repository that holds this build's source (AGPL-3.0 §13). */
export const SOURCE_URL = 'https://github.com/isolmaz/ss-pdf-editor';

export interface CommandHost {
  readonly t: Translator;
  /** A document is open. */
  readonly hasDocument: boolean;
  /** Editing is allowed: a document is open, the tier is not viewing-only and no operation is running. */
  readonly canEdit: boolean;
  /**
   * How the open document is protected: with a `password` it was opened with, which makes it
   * read-only here, or with `permissions` alone, which it opens without. `none` with no document.
   */
  readonly protection: 'none' | 'password' | 'permissions';
  /** The open document has an XFA form, or may have one: it is `false` only once the file has been read. */
  readonly hasXfa: boolean;
  /** Open an unlocked copy of a document that was opened with its password. */
  readonly unlockCopy: () => void;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly canSave: boolean;
  /** Save verification has finished inspecting the current document version. */
  readonly canExport: boolean;
  /** The facts or the form fields of the current version could not be read: only a retry can open the write. */
  readonly readFailed: boolean;
  readonly selectedPages: readonly number[];
  /** How many pages the document in front has, 0 without one. */
  readonly pageCount: number;
  /** The zoom now, asked when a command runs: the list is not rebuilt for every zoom step. */
  readonly zoom: () => number;
  readonly magnifier: boolean;
  readonly reading: boolean;
  readonly leftDock: boolean;
  readonly rightPanel: boolean;
  readonly openFile: () => void;
  readonly save: () => void;
  readonly exportDocument: () => void;
  readonly print: () => void;
  readonly undo: () => void;
  readonly redo: () => void;
  readonly rename: () => void;
  readonly closeTab: () => void;
  readonly openDialog: (id: string) => void;
  /** Fill a dynamic XFA form in pdf.js's XFA renderer (`pdf-ui/dialogs/XfaFormDialog.tsx`). */
  readonly openXfaForm?: () => void;
  /**
   * The keyboard shortcut list. Help is not a document operation — it answers with no
   * tab open, and there are no bytes to freeze — so it is its own
   * host callback rather than a dialog id in the operation registry
   * (`useShortcuts.ts` owns the bindings it lists).
   */
  readonly showShortcuts: () => void;
  /** The settings dialog: language, theme, privacy, offline. */
  readonly openSettings: () => void;
  /**
   * The batch dialog is not an `OperationDialogSpec`: it works on a **queue of files**, not
   * on the open document, so it has its own host callback rather than a dialog id.
   */
  readonly openBatch: () => void;
  /**
   * The simple signature: draw, type or photograph one, then click where it goes. It is a
   * picture on the page (a `/Stamp`), not the certificate signing `tools.sign` opens.
   */
  readonly openSignature: () => void;
  /** Pick an image file and click where it goes on the page. */
  readonly addImage: () => void;
  /** Arm the ruler in one of its three modes (`ops/measure.ts`). */
  readonly measure: (mode: 'distance' | 'perimeter' | 'area') => void;
  /** Which measure mode is armed, for the menu's check mark. */
  readonly measureMode: 'distance' | 'perimeter' | 'area' | null;
  /** Open the panel of a command beside the page. */
  readonly openPanel: (command: RightPanelId) => void;
  /** Open the panel of the found fields and read the page for fields to add (Prepare form). */
  readonly detectFormFields?: () => void;
  /** Open the left panel on one of its views. */
  readonly openLeftTab: (view: LeftPanelView) => void;
  /** Show the organize grid: every page as a large thumbnail, for putting them in order. */
  readonly openOrganize: () => void;
  readonly pageAction: (action: PageAction) => void;
  readonly setZoom: (zoom: number | 'page-width' | 'page-fit' | 'auto') => void;
  readonly setSpread: (mode: 'single' | 'book') => void;
  readonly toggleFullscreen: () => void;
  readonly toggleReading: () => void;
  readonly toggleMagnifier: () => void;
  readonly openSnapshot: () => void;
  readonly toggleLeftDock: () => void;
  readonly toggleRightPanel: () => void;
  readonly selectAllPages: () => void;
  readonly clearSelection: () => void;
  readonly openLibrary: () => void;
  /**
   * The canvas tools. The arming state is the shell's **one**
   * canonical tool (`CanvasToolId`) rather than a set of per-feature flags: one value
   * per surface means the library's mark, the tool row's pressed button and the layer
   * that actually owns the pointer cannot disagree, which parallel per-feature booleans cannot
   * promise.
   */
  readonly activeTool: CanvasToolId;
  readonly armTool: (tool: CanvasToolId) => void;
  /** What the armed stamp tool places with the next click; `null` when it is not armed. */
  readonly stamp: 'signature' | 'initials' | 'image' | null;
  /** How many marks the common selection holds, for the delete/select-all commands. */
  readonly selectedMarkCount: number;
  /** Removes the whole common selection (one journal step, every mark family). */
  readonly deleteMarkSelection: () => void;
  /** Selects every mark the select tool can act on. */
  readonly selectAllMarks: () => void;
  /** Theme preference and setter for settings commands. */
  readonly theme: 'light' | 'dark' | 'system';
  readonly setTheme: (theme: 'light' | 'dark' | 'system') => void;
  /** Sensitive session state and toggle. */
  readonly sensitiveSession: boolean;
  readonly toggleSensitiveSession: () => void;
  /** User-requested scoped cleanup of this document's stored copies. */
  readonly purgeActiveDocument: () => void;
  /**
   * Offline readiness: the worker's own answer, and the
   * preparation pass that fills the cache. Both are app callbacks rather than an
   * `OfflinePanel`, because the answer is one line and the panel that would hold it
   * would be a surface without content.
   */
  readonly checkOffline: () => void;
  readonly prepareOfflinePackages: () => void;
}

/**
 * A command's shortcut hint is **read from the binding table** (`useShortcuts.ts`)
 * rather than typed here, so a hint cannot name a chord nothing listens for and the
 * help surface cannot list a chord the menu disagrees with. A command whose
 * capability has no binding gets no hint at all.
 */

/**
 * Commands that do not act on the open document: the start screen runs them straight away and
 * stays, where any other one asks for a file first or goes back to the open document.
 */
export const STANDALONE_COMMAND_IDS: ReadonlySet<string> = new Set([
  'file.new',
  'file.merge',
  'file.convert',
  'file.create-images',
  'file.scan',
  'file.repair',
  'file.batch',
  'file.open',
  'settings.open',
  'settings.theme.light',
  'settings.theme.dark',
  'settings.theme.system',
  'help.palette',
  'help.shortcuts',
  'help.offline',
  'help.prepare-offline',
  'help.source',
]);

export function buildCommands(host: CommandHost): readonly Command[] {
  const noDocument = !host.hasDocument;
  const noEdit = !host.canEdit;
  const noSelection = host.selectedPages.length === 0 || noEdit;
  // What a disabled entry says about itself: a document is needed first, then the right to edit it.
  const documentReason = noDocument ? 'cmd.reason.noDocument' : undefined;
  const everyPage = Math.max(host.selectedPages.length, 1) >= host.pageCount;
  const editReason = documentReason ?? (noEdit ? 'cmd.reason.cannotEdit' : undefined);
  const unreadReason = host.readFailed ? 'inspection.failed' : 'cmd.reason.notReady';
  const waitReason = host.protection === 'password' ? 'cmd.reason.locked' : unreadReason;
  const writeReason = documentReason ?? (host.canExport ? 'cmd.reason.noSaveInPlace' : waitReason);
  const xfaReason = host.hasXfa ? undefined : 'error.no-xfa.message';
  const dialog = (id: string) => () => host.openDialog(id);
  const action = (kind: PageAction) => () => host.pageAction(kind);
  /**
   * A canvas tool toggle: arming the tool that is already armed puts the tool away, so
   * one command is both "start" and "stop" and the checked state is never a lie.
   * `checked` is read from the same canonical value the tool row draws with, which is what
   * makes the two agree after a library or context-menu arming.
   */
  const tool = (kind: CanvasToolId) => () => host.armTool(host.activeTool === kind ? 'select' : kind);

  const file: Command[] = [
    {
      id: 'file.new',
      labelKey: 'home.start.blank.title',
      group: 'file',
      // Enabled without a document: it starts one.
      keywords: ['new', 'blank', 'empty', 'yeni', 'bos', 'belge'],
      run: dialog('new-document'),
    },
    {
      id: 'file.open',
      labelKey: 'tool.file.open.label',
      group: 'file',
      shortcut: shortcutHint('file.open'),
      keywords: ['open', 'browse', 'ac', 'dosya sec'],
      run: host.openFile,
    },
    {
      id: 'file.merge',
      labelKey: 'start.merge.title',
      group: 'file',
      keywords: [
        'merge',
        'combine',
        'join',
        'interleave',
        'duplex',
        'double-sided',
        'birlestir',
        'birlestirme',
        'cift tarafli',
        'on arka',
      ],
      run: dialog('merge-files'),
    },
    {
      id: 'file.repair',
      labelKey: 'repair.title',
      group: 'file',
      // Standalone: a damaged file is picked in the dialog, and the repaired copy opens in a new tab.
      keywords: ['repair', 'fix', 'damaged', 'broken', 'corrupt', 'onar', 'bozuk', 'tamir', 'duzelt'],
      run: dialog('repair'),
    },
    {
      id: 'file.convert',
      labelKey: 'home.start.convert.title',
      group: 'file',
      // Standalone: Word, Excel, PowerPoint, HTML, text, CSV or EPUB in, a new PDF tab out.
      keywords: [
        'convert',
        'donustur',
        'word',
        'docx',
        'excel',
        'xlsx',
        'powerpoint',
        'pptx',
        'html',
        'txt',
        'csv',
        'epub',
        'office',
      ],
      run: dialog('convert-to-pdf'),
    },
    {
      id: 'file.save',
      labelKey: 'tool.file.save.label',
      group: 'file',
      shortcut: shortcutHint('file.save'),
      disabled: !host.canSave,
      disabledReason: host.canSave ? undefined : writeReason,
      keywords: ['save', 'save as', 'kaydet', 'farkli kaydet'],
      run: host.save,
    },
    {
      id: 'file.export',
      labelKey: 'tool.file.export.label',
      group: 'file',
      shortcut: shortcutHint('file.export'),
      disabled: !host.canExport,
      disabledReason: host.canExport ? undefined : writeReason,
      keywords: ['download', 'export', 'save as pdf', 'indir', 'disa aktar'],
      run: host.exportDocument,
    },
    {
      id: 'file.add',
      labelKey: 'file.add.title',
      group: 'file',
      disabled: noEdit,
      disabledReason: editReason,
      keywords: ['append', 'add pdf', 'pdf ekle', 'sonuna ekle'],
      run: dialog('add-document'),
    },
    {
      id: 'file.batch',
      labelKey: 'home.start.batch.title',
      group: 'file',
      // Enabled without a document: a batch starts from files on disk, not from the tab.
      keywords: ['batch', 'queue', 'toplu', 'kuyruk'],
      run: host.openBatch,
    },
    {
      id: 'file.create-images',
      labelKey: 'home.start.images.title',
      group: 'file',
      // Standalone: it opens its result as a new tab whether or not a document is open.
      keywords: ['image', 'photo', 'jpg', 'png', 'gorsel', 'resim', 'fotograf'],
      run: dialog('images-to-pdf'),
    },
    {
      id: 'file.scan',
      labelKey: 'scan.command',
      group: 'file',
      // Standalone: the photographs become a new PDF tab, with or without a document open.
      keywords: ['scan', 'camera', 'photo', 'document', 'tara', 'tarama', 'kamera', 'fotograf', 'belge'],
      // Not an operation dialog: the shell opens the scanner for this id (`App.openDialog`).
      run: dialog('scan-camera'),
    },
    {
      id: 'file.print',
      labelKey: 'print.start',
      group: 'file',
      shortcut: shortcutHint('file.print'),
      disabled: noDocument,
      disabledReason: documentReason,
      keywords: ['printer', 'yazici', 'baski', 'cikti'],
      run: host.print,
    },
    {
      id: 'file.close',
      labelKey: 'tool.file.close.label',
      group: 'file',
      disabled: noDocument,
      disabledReason: documentReason,
      keywords: ['tab', 'sekme'],
      run: host.closeTab,
    },
  ];

  const edit: Command[] = [
    {
      id: 'edit.undo',
      labelKey: 'shell.undo',
      group: 'edit',
      shortcut: shortcutHint('edit.undo'),
      disabled: !host.canUndo,
      ...(host.canUndo ? {} : { disabledReason: 'cmd.reason.nothingToUndo' }),
      keywords: ['revert', 'geri'],
      run: host.undo,
    },
    {
      id: 'edit.redo',
      labelKey: 'shell.redo',
      group: 'edit',
      shortcut: shortcutHint('edit.redo'),
      disabled: !host.canRedo,
      ...(host.canRedo ? {} : { disabledReason: 'cmd.reason.nothingToRedo' }),
      keywords: ['again', 'ileri', 'tekrarla'],
      run: host.redo,
    },
    {
      id: 'edit.select-all-pages',
      labelKey: 'tool.edit.select-all-pages.label',
      group: 'edit',
      disabled: noDocument,
      disabledReason: documentReason,
      run: host.selectAllPages,
    },
    {
      id: 'edit.clear-selection',
      labelKey: 'tool.edit.clear-selection.label',
      group: 'edit',
      disabled: noSelection,
      disabledReason: editReason ?? 'cmd.reason.noPages',
      run: host.clearSelection,
    },
    {
      // This deletes selected marks across every family in one journal step,
      // never a page or its underlying document text.
      id: 'edit.delete-mark',
      labelKey: 'tool.edit.delete-mark.label',
      group: 'edit',
      removes: true,
      shortcut: shortcutHint('edit.delete-mark'),
      disabled: noEdit || host.selectedMarkCount === 0,
      disabledReason: editReason ?? 'cmd.reason.noMarks',
      keywords: ['delete', 'remove', 'mark', 'sil', 'isaret', 'not'],
      run: host.deleteMarkSelection,
    },
    {
      // Reachable from the library and the menu as well as the keyboard, and enabled
      // only where it can answer: the select tool with a document open.
      id: 'edit.select-all-marks',
      labelKey: 'ann.selectAll',
      group: 'edit',
      shortcut: shortcutHint('edit.select-all-marks'),
      disabled: noDocument || host.activeTool !== 'select',
      disabledReason: documentReason ?? 'cmd.reason.selectTool',
      keywords: ['select all', 'marks', 'tumunu sec', 'isaret'],
      run: host.selectAllMarks,
    },
    {
      id: 'edit.find-replace',
      labelKey: 'findReplace.title',
      group: 'edit',
      shortcut: shortcutHint('edit.find-replace'),
      disabled: noEdit,
      disabledReason: editReason,
      keywords: ['find', 'replace', 'search', 'bul', 'degistir', 'ara'],
      run: dialog('find-replace'),
    },
    {
      id: 'edit.rename',
      labelKey: 'tool.edit.rename.label',
      group: 'edit',
      disabled: noDocument,
      disabledReason: documentReason,
      keywords: ['file name', 'dosya adi', 'isim', 'ad degistir'],
      run: host.rename,
    },
  ];

  const view: Command[] = [
    {
      id: 'view.zoom-in',
      labelKey: 'viewer.zoomIn',
      group: 'view',
      shortcut: shortcutHint('view.zoom-in'),
      disabled: noDocument,
      disabledReason: documentReason,
      keywords: ['enlarge', 'buyut', 'zoom'],
      run: () => host.setZoom(nextZoomStop(host.zoom(), 'in')),
    },
    {
      id: 'view.zoom-out',
      labelKey: 'viewer.zoomOut',
      group: 'view',
      shortcut: shortcutHint('view.zoom-out'),
      disabled: noDocument,
      disabledReason: documentReason,
      keywords: ['zoom'],
      run: () => host.setZoom(nextZoomStop(host.zoom(), 'out')),
    },
    {
      id: 'view.zoom-reset',
      labelKey: 'viewer.zoomReset',
      group: 'view',
      shortcut: shortcutHint('view.zoom-reset'),
      disabled: noDocument,
      disabledReason: documentReason,
      keywords: ['zoom'],
      run: () => host.setZoom(1),
    },
    {
      id: 'view.fit-width',
      labelKey: 'viewer.fitWidth',
      group: 'view',
      shortcut: shortcutHint('view.fit-width'),
      disabled: noDocument,
      disabledReason: documentReason,
      run: () => host.setZoom('page-width'),
    },
    {
      id: 'view.fit-page',
      labelKey: 'viewer.fitPage',
      group: 'view',
      disabled: noDocument,
      disabledReason: documentReason,
      run: () => host.setZoom('page-fit'),
    },
    {
      id: 'view.single',
      labelKey: 'viewer.singlePage',
      group: 'view',
      disabled: noDocument,
      disabledReason: documentReason,
      keywords: ['one page', 'tekli'],
      run: () => host.setSpread('single'),
    },
    {
      id: 'view.book',
      labelKey: 'tool.view.book.label',
      group: 'view',
      disabled: noDocument,
      disabledReason: documentReason,
      keywords: ['two-page', 'facing', 'side by side', 'spread', 'kitap', 'iki sayfa', 'yan yana'],
      run: () => host.setSpread('book'),
    },
    {
      id: 'view.fullscreen',
      labelKey: 'viewer.fullscreen',
      group: 'view',
      disabled: noDocument,
      disabledReason: documentReason,
      keywords: ['fullscreen', 'presentation', 'sunum'],
      run: host.toggleFullscreen,
    },
    {
      id: 'view.reading',
      labelKey: 'reading.toggle',
      group: 'view',
      shortcut: shortcutHint('view.reading'),
      disabled: noDocument,
      disabledReason: documentReason,
      checked: host.reading,
      keywords: ['read', 'oku'],
      run: host.toggleReading,
    },
    {
      id: 'view.magnifier',
      labelKey: 'tools.magnifier',
      group: 'view',
      disabled: noDocument,
      disabledReason: documentReason,
      checked: host.magnifier,
      keywords: ['loupe', 'mercek'],
      run: host.toggleMagnifier,
    },
    {
      id: 'view.snapshot',
      labelKey: 'tools.snapshot',
      group: 'view',
      disabled: noDocument,
      disabledReason: documentReason,
      keywords: ['snapshot', 'screenshot', 'capture', 'png', 'goruntu'],
      run: host.openSnapshot,
    },
    {
      id: 'view.layers',
      labelKey: 'panel.layers',
      group: 'view',
      disabled: noDocument,
      disabledReason: documentReason,
      keywords: ['layer', 'ocg', 'katman'],
      // The layer write lives behind a tab, so a command that cannot open that tab is
      // not a way in.
      run: () => host.openLeftTab('layers'),
    },
    {
      id: 'view.outline',
      labelKey: 'panel.outline',
      group: 'view',
      disabled: noDocument,
      disabledReason: documentReason,
      keywords: ['bookmark', 'bookmarks', 'contents', 'table of contents', 'yer imi', 'yer imleri'],
      run: () => host.openLeftTab('outline'),
    },
    {
      id: 'panel.attachments',
      labelKey: 'panel.attachments',
      group: 'view',
      disabled: noDocument,
      disabledReason: documentReason,
      keywords: ['attachment', 'embedded file', 'ek', 'ekli dosya'],
      run: () => host.openLeftTab('attachments'),
    },
    {
      id: 'panel.signatures',
      labelKey: 'panel.signatures',
      group: 'view',
      disabled: noDocument,
      disabledReason: documentReason,
      keywords: ['certificate', 'verify', 'sertifika', 'dogrula'],
      run: () => host.openLeftTab('signatures'),
    },
    {
      id: 'view.left-dock',
      labelKey: 'tool.view.left-dock.label',
      group: 'view',
      shortcut: shortcutHint('view.left-dock'),
      checked: host.leftDock,
      disabled: noDocument,
      disabledReason: documentReason,
      keywords: ['sidebar', 'kenar cubugu'],
      run: host.toggleLeftDock,
    },
    {
      id: 'view.right-dock',
      labelKey: 'tool.view.right-dock.label',
      group: 'view',
      shortcut: shortcutHint('view.right-dock'),
      checked: host.rightPanel,
      disabled: noDocument,
      disabledReason: documentReason,
      keywords: ['sidebar', 'kenar cubugu'],
      run: host.toggleRightPanel,
    },
  ];

  // No selection is not a reason to disable a page command: the host falls back to the page
  // on screen (`pageSelection`), and the dialogs open on "current page" the same way.
  const page: Command[] = [
    {
      id: 'page.organize',
      labelKey: 'tools.group.pages',
      group: 'page',
      disabled: noDocument,
      disabledReason: documentReason,
      keywords: [
        'organize',
        'reorder',
        'move pages',
        'sort pages',
        'thumbnails',
        'duzenle',
        'sirala',
        'sayfa tasi',
        'kucuk resim',
      ],
      run: host.openOrganize,
    },
    {
      id: 'page.rotate-left',
      labelKey: 'pages.rotate.left',
      group: 'page',
      disabled: noEdit,
      disabledReason: editReason,
      keywords: ['rotate pages', 'turn', 'counterclockwise', 'sayfa dondur', 'cevir'],
      run: action({ kind: 'rotate', direction: 'left' }),
    },
    {
      id: 'page.rotate-right',
      labelKey: 'pages.rotate.right',
      group: 'page',
      disabled: noEdit,
      disabledReason: editReason,
      keywords: ['rotate pages', 'turn', 'clockwise', 'sayfa dondur', 'cevir'],
      run: action({ kind: 'rotate', direction: 'right' }),
    },
    {
      id: 'page.duplicate',
      labelKey: 'tool.page.duplicate.label',
      group: 'page',
      disabled: noEdit,
      disabledReason: editReason,
      keywords: ['duplicate pages', 'copy page', 'kopyala', 'sayfa kopyala'],
      run: action({ kind: 'duplicate' }),
    },
    {
      id: 'page.delete',
      labelKey: 'ann.remove',
      group: 'page',
      removes: true,
      disabled: noEdit || everyPage,
      disabledReason: editReason ?? (everyPage ? 'cmd.reason.everyPage' : undefined),
      keywords: ['delete pages', 'remove page', 'sayfa sil', 'cikar'],
      run: action({ kind: 'delete' }),
    },
    {
      id: 'page.extract',
      labelKey: 'tool.page.extract.label',
      group: 'page',
      disabled: noEdit,
      disabledReason: editReason,
      keywords: ['extract pages', 'take out', 'sayfa ayikla', 'sayfa cikar', 'ayir'],
      run: dialog('extract-pages'),
    },
    {
      id: 'page.split',
      labelKey: 'split.title',
      group: 'page',
      disabled: noEdit,
      disabledReason: editReason,
      keywords: ['separate', 'divide', 'ayir', 'parcala'],
      run: dialog('split'),
    },
    {
      id: 'page.reverse',
      labelKey: 'tool.page.reverse.label',
      group: 'page',
      disabled: noEdit,
      disabledReason: editReason,
      keywords: ['reverse', 'flip', 'backwards', 'ters', 'tersine', 'cevir'],
      run: action({ kind: 'reverse' }),
    },
    {
      id: 'page.remove-blank',
      labelKey: 'tidy.blank.title',
      group: 'page',
      disabled: noEdit,
      disabledReason: editReason,
      keywords: ['blank', 'empty', 'scan', 'bos', 'tarama'],
      run: dialog('remove-blank-pages'),
    },
    {
      id: 'page.split-two-up',
      labelKey: 'tidy.split.title',
      group: 'page',
      disabled: noEdit,
      disabledReason: editReason,
      keywords: ['two-up', 'facing', 'spread', 'scan', 'half', 'tarama', 'yan yana', 'ikiye'],
      run: dialog('split-two-up'),
    },
  ];

  page.push(
    {
      id: 'page.insert',
      labelKey: 'insert.title',
      group: 'page',
      disabled: noEdit,
      disabledReason: editReason,
      keywords: ['add page', 'insert', 'blank page', 'image', 'sayfa ekle', 'bos sayfa'],
      run: dialog('insert-pages'),
    },
    {
      id: 'page.replace',
      labelKey: 'replace.title',
      group: 'page',
      disabled: noEdit,
      disabledReason: editReason,
      keywords: ['swap pages'],
      run: dialog('replace-pages'),
    },
    {
      id: 'page.boxes',
      labelKey: 'tool.page.boxes.label',
      group: 'page',
      disabled: noEdit,
      disabledReason: editReason,
      keywords: [
        'page boxes',
        'page size',
        'crop',
        'resize',
        'media',
        'trim',
        'bleed',
        'art',
        'sayfa boyutu',
        'sayfa kutulari',
      ],
      run: dialog('page-boxes'),
    },
    {
      id: 'page.deskew',
      labelKey: 'deskew.title',
      group: 'page',
      disabled: noEdit,
      disabledReason: editReason,
      keywords: ['deskew', 'straighten', 'scan', 'tilt', 'skew', 'egik', 'duzelt', 'tarama'],
      run: dialog('deskew'),
    },
    {
      id: 'page.labels',
      labelKey: 'labels.dialog.title',
      group: 'page',
      disabled: noEdit,
      disabledReason: editReason,
      keywords: ['numbering', 'roman', 'prefix', 'romen'],
      run: dialog('page-labels'),
    },
  );

  const tools: Command[] = [
    {
      id: 'tools.numbering',
      labelKey: 'tool.tools.numbering.label',
      group: 'tools',
      disabled: noEdit,
      // Search aliases: how people look for it when the label does not come to mind.
      disabledReason: editReason,
      keywords: ['header', 'footer', 'page number', 'bates', 'ustbilgi', 'altbilgi', 'sayfa numarasi'],
      run: dialog('page-numbers'),
    },
    {
      id: 'tools.watermark',
      labelKey: 'watermark.title',
      group: 'tools',
      disabled: noEdit,
      disabledReason: editReason,
      keywords: ['background', 'arka plan'],
      run: dialog('watermark'),
    },
    {
      id: 'tools.optimize',
      labelKey: 'optimize.title',
      group: 'tools',
      disabled: noEdit,
      disabledReason: editReason,
      keywords: ['optimize', 'compress', 'shrink', 'smaller', 'optimize et', 'sikistir', 'boyut'],
      run: dialog('compress'),
    },
    {
      id: 'tools.impose',
      labelKey: 'tool.tools.impose.label',
      group: 'tools',
      disabled: noEdit,
      disabledReason: editReason,
      keywords: ['page layout', 'n-up', 'sayfa duzeni'],
      run: dialog('impose'),
    },
    {
      id: 'tools.ocr',
      labelKey: 'ocr.title',
      group: 'tools',
      disabled: noEdit,
      disabledReason: editReason,
      keywords: ['scan', 'searchable', 'recognize', 'tarama', 'aranabilir', 'yazi tanima'],
      run: dialog('ocr'),
    },
    {
      id: 'tools.redact',
      labelKey: 'tool.tools.redact.label',
      group: 'tools',
      shortcut: shortcutHint('tools.redact-area'),
      disabled: noEdit,
      disabledReason: editReason,
      checked: host.activeTool === 'redact',
      keywords: ['redaction', 'black out', 'censor', 'karartma', 'sansur', 'gizle'],
      run: tool('redact'),
    },
    {
      id: 'tools.security',
      labelKey: 'tool.tools.security.label',
      group: 'tools',
      disabled: noEdit,
      disabledReason: editReason,
      keywords: ['password', 'protect', 'encrypt', 'lock', 'sifre', 'sifrele', 'kilitle'],
      run: dialog('protect'),
    },
    {
      id: 'tools.unlock',
      labelKey: 'security.unlock.title',
      group: 'tools',
      disabled: host.protection === 'none' || (host.protection === 'permissions' && noEdit),
      disabledReason: documentReason ?? (host.protection === 'none' ? 'cmd.reason.notProtected' : editReason),
      keywords: ['unlock', 'decrypt', 'remove protection', 'sifreyi kaldir', 'kilidi ac', 'korumayi kaldir'],
      run: host.protection === 'password' ? host.unlockCopy : dialog('unlock'),
    },
    {
      id: 'tools.sanitize',
      labelKey: 'tool.tools.sanitize.label',
      group: 'tools',
      disabled: noEdit,
      disabledReason: editReason,
      keywords: ['sanitize', 'clean', 'metadata', 'javascript', 'attachment', 'temizle', 'ust veri', 'gizli'],
      run: dialog('sanitize'),
    },
    {
      id: 'tools.properties',
      labelKey: 'properties.title',
      group: 'tools',
      shortcut: shortcutHint('tools.properties'),
      disabled: noDocument,
      disabledReason: documentReason,
      keywords: ['file info', 'fonts', 'permissions', 'bilgi', 'yazi tipi', 'izinler'],
      run: dialog('properties'),
    },
    {
      id: 'tools.export-images',
      labelKey: 'tool.tools.export-images.label',
      group: 'tools',
      disabled: !host.canExport,
      disabledReason: host.canExport ? undefined : writeReason,
      keywords: [
        'export',
        'export images',
        'pdf to jpg',
        'pdf to image',
        'disa aktar',
        'png',
        'jpg',
        'jpeg',
        'resim',
      ],
      run: dialog('export-images'),
    },
    {
      id: 'tools.export-text',
      labelKey: 'tool.tools.export-text.label',
      group: 'tools',
      disabled: !host.canExport,
      disabledReason: host.canExport ? undefined : writeReason,
      keywords: ['export', 'export text', 'pdf to text', 'disa aktar', 'txt'],
      run: dialog('export-text'),
    },
    {
      id: 'tools.export-office',
      labelKey: 'export.office.option',
      group: 'tools',
      disabled: !host.canExport,
      disabledReason: host.canExport ? undefined : writeReason,
      keywords: [
        'word',
        'excel',
        'docx',
        'xlsx',
        'csv',
        'office',
        'pdf to word',
        'pdf to excel',
        'convert pdf to word',
        'convert to word',
        'worde donustur',
        'tablo',
        'table',
        'export',
        'disa aktar',
      ],
      run: dialog('export-office'),
    },
    {
      id: 'tools.pdfa',
      labelKey: 'pdfa.title',
      group: 'tools',
      // The converted file opens in a new tab, so the source may be read-only.
      disabled: noDocument,
      disabledReason: documentReason,
      keywords: ['pdf/a', 'pdfa', 'archive', 'arsiv', 'archival', 'iso 19005', 'verapdf'],
      run: dialog('pdfa'),
    },
    {
      id: 'tools.pdfa-check',
      labelKey: 'pdfa.command.check',
      group: 'tools',
      disabled: noDocument,
      disabledReason: documentReason,
      keywords: ['pdf/a', 'pdfa', 'check', 'denetim', 'validate', 'dogrula', 'verapdf'],
      run: () => host.openPanel('tools.pdfa-check'),
    },
    {
      id: 'tools.outline-edit',
      labelKey: 'outline.title',
      group: 'tools',
      disabled: noEdit,
      disabledReason: editReason,
      keywords: ['bookmark', 'edit bookmarks', 'contents', 'yer imi', 'yer imlerini duzenle'],
      run: dialog('outline-edit'),
    },
  ];

  tools.unshift(
    {
      id: 'tools.select',
      labelKey: 'tool.tools.select.label',
      group: 'tools',
      shortcut: shortcutHint('tools.select'),
      disabled: noDocument,
      disabledReason: documentReason,
      checked: host.activeTool === 'select',
      keywords: ['selection', 'secim'],
      run: tool('select'),
    },
    {
      id: 'tools.hand',
      labelKey: 'tool.tools.hand.label',
      group: 'tools',
      shortcut: shortcutHint('tools.hand'),
      disabled: noDocument,
      disabledReason: documentReason,
      checked: host.activeTool === 'hand',
      keywords: ['hand', 'scroll', 'el araci'],
      run: tool('hand'),
    },
    {
      id: 'tools.highlight',
      labelKey: 'context.highlight',
      group: 'tools',
      shortcut: shortcutHint('tools.markup'),
      disabled: noEdit,
      disabledReason: editReason,
      checked: host.activeTool === 'highlight',
      keywords: ['marker', 'markup', 'fosforlu', 'isaretle'],
      run: tool('highlight'),
    },
    {
      id: 'tools.text-edit',
      labelKey: 'cmd.textEdit.label',
      group: 'tools',
      shortcut: shortcutHint('tools.text-edit'),
      disabled: noEdit,
      disabledReason: editReason,
      checked: host.activeTool === 'text',
      keywords: ['text', 'paragraph', 'edit', 'metin', 'paragraf', 'duzenle'],
      run: tool('text'),
    },
    {
      id: 'tools.freetext',
      labelKey: 'context.addText',
      group: 'tools',
      shortcut: shortcutHint('tools.freetext'),
      disabled: noEdit,
      disabledReason: editReason,
      checked: host.activeTool === 'freetext',
      keywords: ['text box', 'type', 'typewriter', 'metin kutusu', 'yazi', 'yaz'],
      run: tool('freetext'),
    },
    {
      id: 'tools.underline',
      labelKey: 'context.underline',
      group: 'tools',
      disabled: noEdit,
      disabledReason: editReason,
      checked: host.activeTool === 'underline',
      keywords: ['alti cizili'],
      run: tool('underline'),
    },
    {
      id: 'tools.strikeout',
      labelKey: 'tool.tools.strikeout.label',
      group: 'tools',
      disabled: noEdit,
      disabledReason: editReason,
      checked: host.activeTool === 'strikeout',
      keywords: ['strikeout', 'strike out', 'cross out', 'ustu cizili', 'strikethrough'],
      run: tool('strikeout'),
    },
    {
      id: 'tools.squiggly',
      labelKey: 'ann.tool.squiggly',
      group: 'tools',
      disabled: noEdit,
      disabledReason: editReason,
      checked: host.activeTool === 'squiggly',
      keywords: ['wavy', 'wave', 'dalgali'],
      run: tool('squiggly'),
    },
    {
      id: 'tools.ink',
      labelKey: 'tool.tools.ink.label',
      group: 'tools',
      shortcut: shortcutHint('tools.ink'),
      disabled: noEdit,
      disabledReason: editReason,
      checked: host.activeTool === 'ink',
      keywords: ['pen', 'pencil', 'draw', 'kalem', 'ciz'],
      run: tool('ink'),
    },
    {
      id: 'tools.shapes',
      labelKey: 'ann.tool.shapes',
      group: 'tools',
      shortcut: shortcutHint('tools.shapes'),
      disabled: noEdit,
      disabledReason: editReason,
      checked: host.activeTool === 'shapes',
      keywords: ['square', 'rectangle', 'circle', 'line', 'kare', 'dikdortgen', 'daire', 'cizgi'],
      run: tool('shapes'),
    },
    {
      id: 'tools.note',
      labelKey: 'ann.tool.note',
      group: 'tools',
      shortcut: shortcutHint('tools.note'),
      disabled: noEdit,
      disabledReason: editReason,
      checked: host.activeTool === 'note',
      keywords: ['sticky note', 'comment', 'yapiskan not', 'yorum'],
      run: tool('note'),
    },
    {
      id: 'tools.image-edit',
      labelKey: 'image.title',
      group: 'tools',
      disabled: noEdit,
      disabledReason: editReason,
      keywords: ['image', 'crop image', 'resim', 'gorsel', 'replace'],
      run: dialog('image-edit'),
    },
    {
      id: 'tools.measure-distance',
      labelKey: 'cmd.measureDistance.label',
      group: 'tools',
      shortcut: shortcutHint('tools.measure'),
      disabled: noEdit,
      disabledReason: editReason,
      checked: host.measureMode === 'distance',
      keywords: ['measure', 'olcum', 'mesafe', 'ruler', 'cetvel'],
      run: () => host.measure('distance'),
    },
    {
      id: 'tools.measure-perimeter',
      labelKey: 'cmd.measurePerimeter.label',
      group: 'tools',
      disabled: noEdit,
      disabledReason: editReason,
      checked: host.measureMode === 'perimeter',
      keywords: ['measure', 'olcum', 'cevre'],
      run: () => host.measure('perimeter'),
    },
    {
      id: 'tools.measure-area',
      labelKey: 'cmd.measureArea.label',
      group: 'tools',
      disabled: noEdit,
      disabledReason: editReason,
      checked: host.measureMode === 'area',
      keywords: ['measure', 'olcum', 'alan'],
      run: () => host.measure('area'),
    },
    {
      id: 'tools.compare',
      labelKey: 'tool.tools.compare.label',
      group: 'tools',
      // A comparison reads; it needs a document, not the right to edit one.
      disabled: noDocument,
      disabledReason: documentReason,
      keywords: ['compare', 'karsilastir', 'diff', 'fark'],
      run: () => host.openPanel('tools.compare'),
    },
    {
      id: 'tools.accessibility',
      labelKey: 'panel.a11y',
      group: 'tools',
      disabled: noDocument,
      disabledReason: documentReason,
      keywords: ['accessibility', 'erisilebilirlik', 'tagged', 'etiket', 'alt'],
      run: () => host.openPanel('tools.accessibility'),
    },
    {
      id: 'tools.sign',
      labelKey: 'tool.tools.sign.label',
      group: 'tools',
      // Signing is offered for any open document: a read-only session may still produce a
      // signed copy, and the dialog never writes into the engine's working copy directly —
      // the signed bytes arrive as a session version like any other result.
      disabled: noDocument,
      disabledReason: documentReason,
      keywords: ['digital signature', 'pades', 'pkcs12', 'p12', 'dijital imza', 'sertifika'],
      run: dialog('sign'),
    },
    {
      id: 'tools.signature-simple',
      labelKey: 'sig.command',
      group: 'tools',
      disabled: noEdit,
      disabledReason: editReason,
      checked: host.stamp !== null && host.stamp !== 'image',
      keywords: ['signature', 'imza', 'paraf', 'initials', 'ciz', 'draw', 'e-imza'],
      run: host.openSignature,
    },
    {
      id: 'tools.image-add',
      labelKey: 'img.add.title',
      group: 'tools',
      disabled: noEdit,
      disabledReason: editReason,
      checked: host.stamp === 'image',
      keywords: ['image', 'picture', 'logo', 'stamp', 'gorsel', 'resim', 'fotograf', 'ekle', 'damga', 'kase'],
      run: host.addImage,
    },
    {
      id: 'tools.link',
      labelKey: 'link.tool',
      group: 'tools',
      shortcut: shortcutHint('tools.link'),
      disabled: noEdit,
      disabledReason: editReason,
      checked: host.activeTool === 'link',
      keywords: ['link', 'hyperlink', 'url', 'baglanti', 'kopru'],
      // A link is a drag, not a mark; arming works exactly like the mark tools, which
      // is why the annotation layer owns both gestures.
      run: tool('link'),
    },
    {
      id: 'tools.form-fields',
      labelKey: 'tool.tools.form-fields.label',
      group: 'tools',
      disabled: noEdit,
      disabledReason: editReason,
      keywords: [
        'fill form fields',
        'lock fields',
        'calculate',
        'calculation',
        'form alanlarini doldur',
        'alanlari kilitle',
        'hesapla',
        'hesaplama',
      ],
      run: () => host.openPanel('tools.form-fields'),
    },
    {
      id: 'tools.form-create',
      labelKey: 'form.dialog.create.title',
      group: 'tools',
      disabled: noEdit,
      disabledReason: editReason,
      keywords: ['create form', 'check box', 'text box', 'form olustur', 'onay kutusu'],
      run: dialog('form-create-field'),
    },
    {
      id: 'tools.form-detect',
      labelKey: 'formDetect.panel.start',
      group: 'tools',
      disabled: noEdit || host.detectFormFields === undefined,
      disabledReason: editReason,
      keywords: ['detect', 'prepare form', 'fields', 'flat form', 'alan', 'algila', 'form hazirla'],
      run: () => host.detectFormFields?.(),
    },
    {
      id: 'tools.form-data',
      labelKey: 'form.dialog.data.title',
      group: 'tools',
      disabled: noDocument,
      disabledReason: documentReason,
      run: dialog('form-data'),
    },
    {
      id: 'tools.xfa-fill',
      labelKey: 'xfa.banner.fill',
      group: 'tools',
      disabled: noDocument || !host.hasXfa,
      disabledReason: documentReason ?? xfaReason,
      keywords: ['dynamic form', 'livecycle', 'dinamik form'],
      run: () => host.openXfaForm?.(),
    },
    {
      id: 'tools.xfa-remove',
      labelKey: 'xfa.banner.remove',
      group: 'tools',
      disabled: noEdit || !host.hasXfa,
      disabledReason: documentReason ?? xfaReason ?? editReason,
      keywords: ['acroform', 'static form', 'statik form'],
      run: dialog('xfa-remove'),
    },
    {
      id: 'tools.xfa-flatten',
      labelKey: 'tool.tools.xfa-flatten.label',
      group: 'tools',
      disabled: noDocument || !host.hasXfa,
      disabledReason: documentReason ?? xfaReason,
      keywords: ['xfa', 'flatten', 'dynamic form', 'duzlestir', 'donustur', 'normal pdf'],
      run: dialog('xfa-flatten'),
    },
    {
      id: 'tools.xfa-data',
      labelKey: 'xfa.data.title',
      group: 'tools',
      disabled: noDocument || !host.hasXfa,
      disabledReason: documentReason ?? xfaReason,
      keywords: ['xml', 'datasets', 'import xfa', 'export xfa', 'xfa aktar'],
      run: dialog('xfa-data'),
    },
    {
      id: 'panel.comments',
      labelKey: 'tool.panel.comments.label',
      group: 'tools',
      disabled: noDocument,
      disabledReason: documentReason,
      keywords: [
        'comment',
        'reply',
        'import comments',
        'export comments',
        'xfdf',
        'fdf',
        'json',
        'yorum',
        'yanit',
        'isaret',
        'yorumlari ice aktar',
        'yorumlari disa aktar',
      ],
      run: () => host.openPanel('panel.comments'),
    },
    {
      id: 'panel.history',
      labelKey: 'doc.history',
      group: 'tools',
      disabled: noDocument,
      disabledReason: documentReason,
      keywords: ['history', 'steps', 'gecmis', 'adimlar'],
      run: () => host.openPanel('panel.history'),
    },
    {
      id: 'tools.redaction-audit',
      labelKey: 'tool.tools.redaction-audit.label',
      group: 'tools',
      disabled: noDocument,
      disabledReason: documentReason,
      keywords: ['audit'],
      run: () => host.openPanel('tools.redaction-audit'),
    },
  );

  const settings: Command[] = [
    {
      id: 'settings.open',
      labelKey: 'settings.open',
      group: 'settings',
      keywords: [
        'settings',
        'preferences',
        'ayarlar',
        'tercihler',
        'dil',
        'language',
        'tema',
        'theme',
        'mod',
        'mode',
      ],
      run: host.openSettings,
    },
    {
      id: 'settings.theme.light',
      labelKey: 'setting.theme.light',
      group: 'settings',
      checked: host.theme === 'light',
      keywords: ['theme', 'light', 'tema', 'acik', 'renk', 'beyaz', 'ayarlar'],
      run: () => host.setTheme('light'),
    },
    {
      id: 'settings.theme.dark',
      labelKey: 'setting.theme.dark',
      group: 'settings',
      checked: host.theme === 'dark',
      keywords: ['theme', 'dark', 'tema', 'koyu', 'gece', 'siyah', 'ayarlar'],
      run: () => host.setTheme('dark'),
    },
    {
      id: 'settings.theme.system',
      labelKey: 'setting.theme.system',
      group: 'settings',
      checked: host.theme === 'system',
      keywords: ['theme', 'system', 'tema', 'sistem', 'otomatik', 'ayarlar'],
      run: () => host.setTheme('system'),
    },
    {
      id: 'settings.sensitive-session',
      labelKey: 'settings.sensitive',
      group: 'settings',
      removes: true,
      disabled: noDocument,
      disabledReason: documentReason,
      checked: host.sensitiveSession,
      keywords: ['sensitive', 'session', 'hassas', 'oturum', 'gizli', 'taslak', 'draft', 'guvenlik'],
      run: host.toggleSensitiveSession,
    },
    {
      id: 'settings.purge-document',
      labelKey: 'tool.settings.purge-document.label',
      group: 'settings',
      removes: true,
      disabled: noDocument,
      disabledReason: documentReason,
      keywords: ['purge', 'delete', 'draft', 'vault', 'sil', 'temizle', 'taslak', 'gizlilik', 'mahremiyet'],
      run: host.purgeActiveDocument,
    },
  ];

  const help: Command[] = [
    {
      id: 'help.palette',
      labelKey: 'library.title',
      group: 'help',
      shortcut: shortcutHint('help.palette'),
      run: host.openLibrary,
    },
    {
      id: 'help.shortcuts',
      labelKey: 'shell.shortcuts.title',
      group: 'help',
      // No `disabled`: the list is a property of the build, not of what is open.
      keywords: ['hotkeys', 'keys', 'tuslar', 'help', 'yardim'],
      run: host.showShortcuts,
    },
    {
      id: 'help.offline',
      labelKey: 'shell.about.offline',
      group: 'help',
      // Both commands work without a document: the cache is a property of the build,
      // not of what is open.
      keywords: ['offline', 'cevrimdisi', 'hazirlik', 'package', 'paket', 'cache', 'onbellek'],
      run: host.checkOffline,
    },
    {
      id: 'help.prepare-offline',
      labelKey: 'shell.about.prepare',
      group: 'help',
      keywords: ['offline', 'prepare', 'hazirla', 'indir', 'download', 'paket', 'package'],
      run: host.prepareOfflinePackages,
    },
    {
      id: 'help.source',
      labelKey: 'shell.about.source',
      group: 'help',
      // AGPL-3.0 §13: users of the deployed app are offered its corresponding source.
      keywords: ['source', 'code', 'kaynak', 'kod', 'github', 'agpl', 'license', 'lisans'],
      run: () => {
        window.open(SOURCE_URL, '_blank', 'noopener,noreferrer');
      },
    },
  ];

  return [...file, ...edit, ...view, ...page, ...tools, ...settings, ...help];
}
