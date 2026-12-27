import { a11yPart } from './en-parts/a11y';
import { annotationsPart } from './en-parts/annotations';
import { auditPart } from './en-parts/audit';
import { batchPart } from './en-parts/batch';
import { boxesPart } from './en-parts/boxes';
import { commonPart } from './en-parts/common';
import { comparePart } from './en-parts/compare';
import { contentWritersPart } from './en-parts/contentwriters';
import { convertPart } from './en-parts/convert';
import { deskewPart } from './en-parts/deskew';
import { dialogsPart } from './en-parts/dialogs';
import { docopsPart } from './en-parts/docops';
import { enginesPart } from './en-parts/engines';
import { errorsPart } from './en-parts/errors';
import { filePart } from './en-parts/file';
import { findReplacePart } from './en-parts/findreplace';
import { formDetectPart } from './en-parts/formdetect';
import { formsPart } from './en-parts/forms';
import { homePart } from './en-parts/home';
import { imposePart } from './en-parts/impose';
import { measurePart } from './en-parts/measure';
import { ocrPart } from './en-parts/ocr';
import { officePart } from './en-parts/office';
import { optimizePart } from './en-parts/optimize';
import { pageeditPart } from './en-parts/pageedit';
import { pageopsPart } from './en-parts/pageops';
import { pagesPart } from './en-parts/pages';
import { pdfaPart } from './en-parts/pdfa';
import { propertiesPart } from './en-parts/properties';
import { propsPart } from './en-parts/props';
import { redactPart } from './en-parts/redact';
import { repairPart } from './en-parts/repair';
import { reviewPart } from './en-parts/review';
import { sanitizePart } from './en-parts/sanitize';
import { scanPart } from './en-parts/scan';
import { securityPart } from './en-parts/security';
import { shellPart } from './en-parts/shell';
import { signaturePart } from './en-parts/signature';
import { sigValidatePart } from './en-parts/sigvalidate';
import { stampPart } from './en-parts/stamp';
import { texteditPart } from './en-parts/textedit';
import { uatagsPart } from './en-parts/uatags';
import { verifyPart } from './en-parts/verify';
import { xfaPart } from './en-parts/xfa';
import type { MessageKey } from './tr';

/**
 * English dictionary — complete, maintained locale with full parity to Turkish.
 * Every key declared in `tr` is provided here.
 */
export const en: Record<MessageKey, string> = {
  ...annotationsPart,
  ...dialogsPart,
  ...pageeditPart,
  ...contentWritersPart,
  ...batchPart,
  ...a11yPart,
  ...comparePart,
  ...measurePart,
  ...texteditPart,
  ...propsPart,
  ...auditPart,
  ...boxesPart,
  ...deskewPart,
  ...formsPart,
  ...commonPart,
  ...docopsPart,
  ...enginesPart,
  ...errorsPart,
  ...filePart,
  ...homePart,
  ...imposePart,
  ...ocrPart,
  ...optimizePart,
  ...pageopsPart,
  ...pagesPart,
  ...propertiesPart,
  ...redactPart,
  ...securityPart,
  ...shellPart,
  ...signaturePart,
  ...convertPart,
  ...officePart,
  ...findReplacePart,
  ...reviewPart,
  ...scanPart,
  ...sanitizePart,
  ...formDetectPart,
  ...stampPart,
  ...uatagsPart,
  ...verifyPart,
  ...sigValidatePart,
  ...xfaPart,
  ...pdfaPart,
  ...repairPart,

  'open.progress': 'Opening the document…',
  'open.pdfFilter': 'PDF document',
  'open.pickerFailed': 'The file picker could not open; drag the file in instead.',
  'open.empty': 'This file is empty.',
  'open.notPdf': 'This is not a PDF file.',
  'open.unreadable':
    'The file could not be read: {name}. It may have been moved, deleted or locked by another program.',
  'open.refusedBusy': 'Not opened, because another operation is running: {name}. Open it again afterwards.',
  'open.indexDamaged':
    'This file opened, but it is damaged and other readers may refuse it. Use “Repair PDF” in the File menu before you send it.',
  'save.done': 'Saved: {name}',
  'save.changedMeanwhile':
    'No file was written: the document changed while it was being prepared. Try again.',
  'export.explained': 'No in-place saving here: the document was downloaded as a new file.',
  'panel.pages': 'Pages',
  'panel.outline': 'Outline',
  'panel.outline.loading': 'Reading the outline…',
  'panel.outline.empty': 'This document has no outline.',
  'panel.outline.noTarget': '{title}: this bookmark leads to no page or web address.',
  'panel.goToPage': 'Go to page {page}',
  'draft.restored': '{count} draft(s) restored; the document and its change journal are ready.',
  'draft.restoredNoHistory':
    '{count} draft(s) restored with their unsaved changes; earlier steps cannot be undone for {withoutHistory} of them.',
  'draft.corrupt':
    '{count} draft file(s) corrupted and could not be read. “Delete all local data” in Settings removes them.',
  'draft.openElsewhere':
    '“{name}” is open in another window of the editor. Switch to that window to keep working on it.',
  'draft.engineValues': '{count} form/annotation edit(s) restored; save before closing or they are lost.',
  'draft.engineValuesDropped':
    '{count} edit(s) could not be carried in the draft; keep the document open to save them.',
  'draft.engineValuesLost':
    'None of the {count} form/annotation edit(s) carried by the draft could be restored; make the edits again in the document.',
  'draft.sourceNotStored':
    'This document is open, but its recovery copy could not be stored yet: until a draft save succeeds, unsaved changes would not survive a closed tab or a crash. {reason}',
  'draft.storageRefused': "The browser's storage refused the write.",
  'viewer.singlePage': 'Single page',
  'viewer.book': 'Two-page spread',
  'viewer.fullscreen': 'Full screen',
  'shell.menu.file': 'File',
  'shell.menu.edit': 'Edit',
  'shell.menu.view': 'View',
  'shell.menu.page': 'Page',
  'shell.menu.tools': 'Tools',
  'shell.menu.settings': 'Settings',
  'shell.menu.help': 'Help',
  'cmd.reason.noDocument': 'Open a document first.',
  'cmd.reason.cannotEdit': 'This document cannot be edited right now.',
  'cmd.reason.notProtected': 'This document is not protected.',
  'cmd.reason.noPages': 'Select one or more pages first.',
  'cmd.reason.noMarks': 'Select a mark first.',
  'cmd.reason.selectTool': 'Switch to the Selection tool first.',
  'cmd.reason.nothingToUndo': 'Nothing to undo.',
  'cmd.reason.nothingToRedo': 'Nothing to redo.',
  'theme.light': 'Light theme',
  'theme.dark': 'Dark theme',
  'theme.system': 'System theme',
  'setting.theme.light': 'Light theme',
  'setting.theme.dark': 'Dark theme',
  'setting.theme.system': 'System theme',
  'setting.sensitiveSession': 'Sensitive session (disable persistent drafts)',
  'setting.purgeDocument': 'Delete stored copies of this document',
  'vault.purged':
    '{count} stored item(s) of this document were deleted from this browser. This is not secure erasure: bytes already on disk are not overwritten. Downloads, the original file and backups are untouched.',
  'vault.incomplete':
    'The list of stored copies could not be read completely, so nothing was deleted. “Delete all local data” in Settings also removes files that cannot be read.',
  'vault.purgedClosedDrafts':
    '{count} stored item(s) and {drafts} draft(s) left by closed windows were deleted for this document. This is not secure erasure. Downloads, the original file and backups are untouched.',
  'vault.copyKeptClosedDrafts':
    'The draft of this document and {count} draft(s) left by closed windows were deleted. Its stored copy stays: another open tab or window of the editor is using it.',
  'vault.copyKept':
    'The draft of this document was deleted, but its stored copy stays: another open tab or window of the editor is using it.',
  'vault.copyUnchecked':
    'The draft of this document was deleted, but a copy may still be stored: the other drafts and windows could not be checked. Clearing this site’s data in the browser removes it.',
  'vault.closedDrafts':
    'Sensitive session: persistent draft disabled. {count} draft(s) that closed windows had left of this document were deleted too.',
  'vault.allDeleted':
    'Everything the editor had stored in this browser was deleted. Downloads, original files and backups are untouched, and bytes already on disk are not overwritten.',
  'vault.allDeletedPartly':
    'These could not be deleted and are still stored: {items}. Everything else was deleted.',
  'vault.allOtherWindows':
    'Nothing was deleted: the editor is open in another window. Close the other windows, then try again.',
  'vault.allWindowsUnknown':
    'Nothing was deleted: this browser cannot tell whether the editor is open in another window. Close all its windows, then clear this site’s data in the browser settings.',
  'vault.store.documents': 'drafts, document copies and certificates',
  'vault.store.handles': 'links to recent files',
  'vault.store.models': 'language models',
  'vault.store.settings': 'recent files, signatures and settings',
  'vault.store.offline': 'offline files',
  'vault.purgeNoChannel':
    'This browser cannot check the other windows, so nothing was deleted: a copy another window is using could be lost.',
  'batch.folder.watch': 'Watch folder',
  'batch.folder.watching': 'Watching folder',
  'batch.folder.stop': 'Stop watching',
  'batch.folder.scanned': '{count} PDF files queued from folder.',
  'shell.open': 'Open',
  'shell.tasks': 'Tasks',
  'shell.openTabs': 'Open documents',
  'shell.closeTab': 'Close tab',
  'shell.commandPalette': 'Search commands',
  'shell.commandPaletteHint': 'Search commands (Ctrl+K)',
  'shell.commandPaletteShort': 'Search',
  'shell.backToDocument': 'Back to document',
  'shell.status.memory': 'Memory',
  'shell.deviceTier.desktop': 'Desktop limits',
  'shell.deviceTier.mobile': 'Mobile limits',
  'shell.deviceTier.desktopHint':
    "Page and size limits come from the desktop profile, chosen from this device's memory.",
  'shell.deviceTier.mobileHint':
    "Page and size limits come from the mobile profile, chosen from this device's memory.",
  'nav.controls': 'Page and view controls',
  'shell.save': 'Save',
  'shell.export': 'Export',

  'tab.dirty': 'Unsaved changes',

  'viewer.rendering': 'Preparing pages…',
  'viewer.find.label': 'Find in document',
  'viewer.find.placeholder': 'Find…',
  'viewer.find.matches': '{current} of {total} matches',
  'viewer.find.noMatches': 'No matches',
  'viewer.find.scanning': 'Scanning…',
  'viewer.find.previous': 'Previous match',
  'viewer.find.next': 'Next match',
  'viewer.find.close': 'Close find',
  'viewer.page': 'Page',
  'viewer.of': 'of',
  'viewer.zoomIn': 'Zoom in',
  'viewer.zoomOut': 'Zoom out',
  'viewer.zoomReset': 'Actual size (100%)',
  'viewer.fitWidth': 'Fit width',
  'viewer.fitPage': 'Fit page',
  'viewer.privacyNote': 'The document never leaves your device.',

  'limit.warn.pages': 'Large document: editing may feel slower.',
  'limit.viewingOnly.pages': 'This document is large for mobile; editing is off, viewing stays on.',
  'limit.viewingOnly.bytes': 'This document is large for mobile; editing is off, viewing stays on.',
  'limit.blocked.pages': 'The document exceeds the page limit.',
  'limit.blocked.bytes': 'The document exceeds the size limit.',

  'error.unsupported.message': 'This feature is not available for this document.',
  'error.unsupported.hint': 'Save the document differently and try again.',
  'error.password-required.message': 'This document is password-protected.',
  'error.password-required.hint': 'Enter the password and try again.',
  'error.wrong-password.message': 'Wrong password.',
  'error.wrong-password.hint': 'Check the password and try again.',
  'error.encrypted-unsupported.message': 'Encrypted documents cannot be opened for this operation.',
  'error.encrypted-unsupported.hint': 'Remove the password first and try again.',
  'error.corrupt-document.message': 'The document looks damaged.',
  'error.corrupt-document.hint': 'Try opening the file in another reader.',
  'error.unsupported-format.message': 'This file format is not supported.',
  'error.unsupported-format.hint': 'Pick a PDF file.',
  'error.file-too-large.message': 'The file exceeds the size limit.',
  'error.file-too-large.hint': 'Reduce the file size and try again.',
  'error.page-limit.message': 'The document exceeds the page limit.',
  'error.page-limit.hint': 'Open it in parts.',
  'error.quota-exceeded.message': 'Browser storage is full.',
  'error.quota-exceeded.hint': 'Free space or export the file.',
  'error.out-of-memory.message': 'Not enough memory.',
  'error.out-of-memory.hint': 'Close other tabs and try again.',
  'error.aborted.message': 'The operation was cancelled.',
  'error.aborted.hint': 'You can start it again any time.',
  'error.timeout.message': 'The operation timed out.',
  'error.timeout.hint': 'Try again with a smaller range.',
  'error.write-failed.message': 'Could not write to the file.',
  'error.write-failed.hint': 'Check the destination and retry with Export.',
  'error.redaction-geometry-unknown.message':
    'Legacy redaction mark coordinates cannot be interpreted safely.',
  'error.redaction-geometry-unknown.hint':
    'Clear the marks and draw or search again. Your document was not changed.',
  'error.redaction-incomplete.message':
    'Redaction was not applied: an image or drawing under a mark cannot be fully erased from this document.',
  'error.redaction-incomplete.hint':
    'Your document was not changed. Enlarge the mark to cover the whole image and try again.',
  'error.redaction-no-marks.message': 'Draw a mark on the page first.',
  'error.redaction-no-marks.hint':
    'Draw a box over the area to erase with the Permanent redaction tool, then apply.',
  'error.measurement-refused.message': 'The measurement on page {page} cannot be saved.',
  'error.measurement-refused.hint': 'Select the measurement, delete it and measure again.',
  'error.typed-text-refused.message':
    'The typed text on page {page} has characters that none of the available fonts contain: {chars}',
  'error.typed-text-refused.hint': 'Select that text, delete it and type it again without these characters.',
  'error.link-address-missing.message': 'Enter the address the link opens.',
  'error.link-address-missing.hint': 'Start it with https://, http:// or mailto:.',
  'error.link-address-refused.message': 'A link cannot open this address.',
  'error.link-address-refused.hint': 'Enter an address that starts with https://, http:// or mailto:.',
  'error.verification-failed.message': 'Saving could not be verified; the original file is kept.',
  'error.verification-failed.hint': 'The document stays dirty; use Export to create a new file.',
  'error.conflict.message': 'The file changed after you opened it.',
  'error.conflict.hint':
    'Choose Overwrite to replace the file with your version, Save as to write a new file, or Cancel.',
  'error.asset-missing.message': 'A required package is not downloaded.',
  'error.asset-missing.hint':
    'Connect to the internet and try again, or prepare it under Settings, Offline use.',
  'error.asset-hash-mismatch.message': 'A package failed verification.',
  'error.asset-hash-mismatch.hint': 'Download the package again.',
  'error.asset-offline.message': 'This part of the editor is not on this device yet.',
  'error.asset-offline.hint': 'Connect to the internet and reload the page.',
  'error.asset-stale.message':
    'This part of the editor could not be loaded; the app has probably been updated since this page was opened.',
  'error.asset-stale.hint':
    'Reload the page to get the new version; if it keeps failing, check your connection.',
  'error.font-missing.message': 'A required font is missing.',
  'error.font-missing.hint': 'Download the font pack or choose another font.',
  'error.ocr-language-missing.message': 'The selected OCR language is not installed.',
  'error.ocr-language-missing.hint':
    'Connect to the internet and try again. Settings, Offline use downloads Turkish and English for later.',
  'error.voice-unavailable.message': 'No local voice in the document’s language was found on this device.',
  'error.voice-unavailable.hint': 'Install a local voice for that language in your operating system.',
  'error.permission-denied.message': 'File access was denied.',
  'error.permission-denied.hint': 'Grant permission or use Export to download.',
  'error.pdfa-failed.message': 'The PDF/A converter could not run.',
  'error.pdfa-failed.hint': 'Try the file again; if it keeps failing, reload the page and try once more.',
  'error.pdfa-not-compliant.message': 'The file could not be made PDF/A compliant.',
  'error.pdfa-not-compliant.hint': 'See the violations in the check result; another PDF/A level may work.',
  'error.internal.message': 'Something unexpected went wrong.',
  'error.internal.hint': 'Try again; report it if it keeps happening.',
  'panel.attachments': 'Attachments',
  'panel.attachments.empty': 'This document has no attachments.',
  'panel.attachments.save': 'Save attachment',
  'panel.layers': 'Layers',
  'panel.layers.empty': 'This document has no layers.',
  'panel.signatures': 'Signatures',
  'panel.signatures.empty': 'This document has no signature fields.',
  'panel.signatures.unsigned': 'Unsigned field',
  'panel.signatures.signed': 'Signed',
  'panel.search': 'Results',
  'panel.search.empty': 'No matches.',
  'panel.search.count': '{count} matches',
  'panel.search.running': 'Searching…',
  'print.title': 'Print',
  'print.range': 'Page range',
  'print.rangeAll': 'All pages',
  'print.rangeCurrent': 'Current view',
  'print.rangeCustom': 'Range',
  'print.rangePlaceholder': 'e.g. 1-3, 5, 8-10',
  'print.scale': 'Scale',
  'print.scaleFit': 'Fit to page',
  'print.scaleActual': 'Actual size',
  'print.start': 'Print',
  'print.cancel': 'Cancel',
  'print.invalidRange': 'Could not read the range: {value}',
  'print.emptyRange': 'No pages in the selected range.',
  'print.preparing': 'Preparing pages: {done}/{total}',
  'reading.toggle': 'Reading mode',
  'reading.voice': 'Read aloud',
  'reading.play': 'Read',
  'reading.pause': 'Pause',
  'reading.stop': 'Stop',
  'reading.rate': 'Rate',
  'reading.noLocalVoice': 'There is no local {language} voice on this device; read-aloud is unavailable.',
  'reading.empty': 'No readable text was found on this page.',
  'reading.page': 'Page {page}',
  'tools.snapshot': 'Snapshot',
  'tools.snapshotCopy': 'Copy to clipboard',
  'tools.snapshotCopied': 'Snapshot copied to the clipboard.',
  'tools.snapshotDownload': 'Download PNG',
  'tools.snapshotReduced': 'The view is too large for full resolution, so the image has less detail.',
  'tools.snapshotSaved': 'Snapshot saved: {name}',
  'tools.magnifier': 'Magnifier',
  'close.title': 'Close "{name}"?',
  'close.body': 'You have unsaved changes. Do you want to save before closing?',
  'close.exportHint':
    'Export starts a download; we cannot confirm the file reached the disk, and the document stays open. After checking it, Close without saving deletes the draft.',
  'close.discard': 'Close without saving',
  'close.save': 'Save and close',
  'conflict.body':
    'Overwrite replaces the file with your version, and whatever changed in it since is lost. Save as writes your version to a new file and leaves this one alone.',
  'conflict.overwrite': 'Overwrite',
  'inspection.loading': 'Inspecting document…',
  'inspection.failed': 'Document details could not be read. Saving and exporting are stopped; try again.',
  'inspection.fonts.failed':
    'The fonts of this document could not be read. Saving and exporting still work; try again.',
  'inspection.attachments.failed':
    'The attachments of this document could not be read. Saving and exporting still work; try again.',
  'inspection.retry': 'Retry inspection',
  'lang.select': 'Language',

  // Tools Rail
  'tools.backToAll': 'Back to all tools',
  'tools.group.pages': 'Organize pages',
  'tools.rotate': 'Rotate pages',
  'tools.rotateDesc': 'Rotate pages 90° clockwise or counterclockwise',
  'tools.delete': 'Delete pages',
  'tools.deleteDesc': 'Remove selected pages from document',
  'tools.extract': 'Extract pages',
  'tools.extractDesc': 'Save specific pages as a separate PDF',
  'tools.split': 'Split document',
  'tools.splitDesc': 'Split by page ranges or page count',
  'tools.combine': 'Add document',
  'tools.combineDesc': 'Insert and merge another PDF file',
  'tools.group.export': 'Convert and export',
  'tools.exportOptions': 'Export options',
  'tools.exportOptionsDesc': 'PDF, compressed, images, text',
  'tools.compress': 'Reduce file size',
  'tools.compressDesc': 'Reduce file size without sacrificing quality',
  'tools.exportImages': 'Export pages as images',
  'tools.exportImagesDesc': 'Save pages as high-resolution PNG, JPEG or WebP',
  'tools.exportText': 'Export text',
  'tools.exportTextDesc': 'Extract text content as plain text or Markdown',
  'tools.group.sign': 'Fill and sign',
  'tools.sign': 'Sign document',
  'tools.signDesc': 'Cryptographically sign using local PKCS#12 certificate',
  'tools.formFill': 'Fill form fields',
  'tools.formFillDesc': 'Fill and manage interactive form inputs',
  'tools.formCreate': 'Add form field',
  'tools.formCreateDesc': 'Create text box, checkbox or push button',
  'tools.group.security': 'Security and redaction',
  'tools.protect': 'Protect with password',
  'tools.protectDesc': 'AES-256 encryption and permission restrictions',
  'tools.unlock': 'Remove password',
  'tools.unlockDesc': 'Remove security from unlocked PDF',
  'tools.redact': 'Permanent redaction',
  'tools.redactDesc': 'Permanently erase text and visual content',
  'tools.group.stamp': 'Numbering and watermark',
  'tools.pageNumbers': 'Page numbers and headers/footers',
  'tools.pageNumbersDesc': 'Stamp page numbers onto header or footer',
  'tools.watermark': 'Add watermark',
  'tools.watermarkDesc': 'Overlay text watermark across pages',
  'tools.searchCommands': 'Search all commands (Ctrl+K)',

  // Export Dialog
  'export.title': 'Export options',
  'export.thisPdf': 'This PDF ({size:bytes})',
  'export.compressed': 'Compressed PDF',
  'export.fileFormats': 'File formats',
  'export.imageFormat': 'Image format',
  'export.textFormat': 'Text format',
  'export.downloadPdf': 'Download PDF',
  'export.downloadCompressed': 'Download compressed PDF',
  'export.compressedDone':
    'Compressed copy downloaded: {name} ({before:bytes} → {after:bytes}). The open document is unchanged.',
  'export.downloadImages': 'Download images',
  'export.downloadText': 'Download text file',
  'export.levelHigh': 'Smaller file',
  'export.levelMedium': 'Balanced',
  'export.levelLow': 'Higher quality',

  // Context Menu
  'context.selection': 'Text selection actions',
  'context.highlight': 'Highlight',
  'context.underline': 'Underline',
  'context.strikeout': 'Strikethrough',
  'context.copy': 'Copy text',
  'context.redact': 'Redact selection',
  'context.addNote': 'Add note',
  'context.pageAndEdit': 'Page and edit',
  'context.rotateCW': 'Rotate right',
  'context.rotateCCW': 'Rotate left',
  'context.deletePage': 'Delete this page',
  'context.editText': 'Edit text',
  'context.addText': 'Add text',
  'context.drawInk': 'Freehand drawing',
  'context.fitWidth': 'Fit width',

  // Toolbars & Nav
  'toolbar.hand': 'Hand tool',

  'update.available': 'A new update is available. Refresh to apply changes.',
  'update.refresh': 'Refresh',
  'update.saveFirst':
    'A new version is ready, but this tab holds unsaved work, so it was not reloaded. Save it, then reload.',
};
