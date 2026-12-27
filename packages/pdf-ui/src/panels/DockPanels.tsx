/**
 * The dock panels whose modules carry a **writer**.
 *
 * Each of these three panels is the only consumer of an operation module that
 * loads an engine: the properties panel needs the font reader, the signature
 * verifier and the embedded-file writer; the form panel needs the form writer; the
 * audit panel needs the byte-level auditor. None of them is visible
 * before a tab is opened, so re-exporting them through one module gives the shell
 * a single dynamic-import boundary — and keeps a capability nobody has asked for
 * out of the first paint, which is what its budget is for.
 *
 * The re-export is the whole file: the panels themselves stay where they are, so
 * nothing about their own surface changes.
 */

export { AccessibilityPanel, type AccessibilityPanelProps } from './AccessibilityPanel';
export { CommentsPanel, type CommentsPanelProps, type ReviewTarget } from './CommentsPanel';
export { ComparePanel, type ComparePanelProps } from './ComparePanel';
export { FormDetectPanel, type FormDetectPanelProps, type FormDetectPhase } from './FormDetectPanel';
export { FormPanel, type FormPanelProps } from './FormPanel';
export { PdfAPanel, type PdfAPanelProps } from './PdfAPanel';
export { PropertiesPanel, type PropertiesPanelProps } from './PropertiesPanel';
export type { PanelSteps } from './panel-steps';
export { ReadingOrderLayer, type ReadingOrderLayerProps } from './ReadingOrderLayer';
export { RedactionAuditPanel, type RedactionAuditPanelProps } from './RedactionAuditPanel';
export { type RedactionChoices, RedactionPanel, type RedactionPanelProps } from './RedactionPanel';
export { type AccessibilityView, readingOrderStore, useReadingOrder } from './reading-order-store';
export type { Taken, Typed, TypedProps } from './typed';
