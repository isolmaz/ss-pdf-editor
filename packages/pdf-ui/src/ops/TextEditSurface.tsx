/**
 * The text-editing surface's own module boundary.
 *
 * The outlines read the page's structured text and build font metric tables
 * (`pdf-core/text-source` → `pdf-text-engine`), and applying an edit pulls the writer op. That is
 * code nobody needs until the user arms the text tool, so the shell reaches it through
 * `pdf-ui/text-edit` with a dynamic import — the same pattern `pdf-ui/printing` and
 * `pdf-ui/library` use.
 *
 * The re-export is the whole file: no behaviour lives here.
 */

export { ParagraphEditor, type ParagraphEditorProps } from './ParagraphEditor';
export { ParagraphSettings, type ParagraphSettingsProps } from './ParagraphSettings';
export { type TextBlockSelection, TextLayer, type TextLayerProps } from './TextLayer';
export { findParagraph, runsOver, type TextDraft, type TextEditTarget, writeTextEdit } from './text-edit';
