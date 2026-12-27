/**
 * Writers and readers the shell runs only on a user action, loaded on their first call.
 *
 * Each export has the signature of the function it stands for, so a call site does not
 * change; the module behind it becomes its own chunk instead of part of the shell's first
 * paint, which sits near its budget (`BUILD_BUDGETS`). Only modules that nothing else in the entry graph imports by value are listed
 * here — a module that is also imported statically stays in the entry chunk whatever this
 * file does.
 *
 * A failed chunk load rejects that one call; the next call imports again (`import()` is
 * not memoised on failure).
 */

type Lazy<F extends (...args: never[]) => Promise<unknown>> = (...args: Parameters<F>) => ReturnType<F>;

export const removePdfAnnotations: Lazy<
  typeof import('pdf-core/ops/annotation-remove').removePdfAnnotations
> = async (...args) => (await import('pdf-core/ops/annotation-remove')).removePdfAnnotations(...args);

export const applyLayerWrite: Lazy<typeof import('pdf-core/ops/layer-write').applyLayerWrite> = async (
  ...args
) => (await import('pdf-core/ops/layer-write')).applyLayerWrite(...args);

export const addAttachments: Lazy<typeof import('pdf-core/ops/attachments-write').addAttachments> = async (
  ...args
) => (await import('pdf-core/ops/attachments-write')).addAttachments(...args);

export const removeAttachments: Lazy<
  typeof import('pdf-core/ops/attachments-write').removeAttachments
> = async (...args) => (await import('pdf-core/ops/attachments-write')).removeAttachments(...args);

export const auditRedactedDocument: Lazy<
  typeof import('pdf-core/ops/redact-audit').auditRedactedDocument
> = async (...args) => (await import('pdf-core/ops/redact-audit')).auditRedactedDocument(...args);

export const withSharedDocument: typeof import('pdf-core/engines/mupdf-read').withSharedDocument = async (
  ...args
) => (await import('pdf-core/engines/mupdf-read')).withSharedDocument(...args);

export const listPdfFonts: Lazy<typeof import('pdf-core/ops/pdf-fonts').listPdfFonts> = async (...args) =>
  (await import('pdf-core/ops/pdf-fonts')).listPdfFonts(...args);

export const addImageStamp: Lazy<typeof import('pdf-core/ops/image-stamp').addImageStamp> = async (...args) =>
  (await import('pdf-core/ops/image-stamp')).addImageStamp(...args);

export const resizeImageStamp: Lazy<typeof import('pdf-core/ops/image-stamp').resizeImageStamp> = async (
  ...args
) => (await import('pdf-core/ops/image-stamp')).resizeImageStamp(...args);

export const convertToPdf: Lazy<typeof import('pdf-core/ops/convert').convertToPdf> = async (...args) =>
  (await import('pdf-core/ops/convert')).convertToPdf(...args);

export const repairDocument: Lazy<typeof import('pdf-core/ops/repair').repairDocument> = async (...args) =>
  (await import('pdf-core/ops/repair')).repairDocument(...args);

export const imagesToPdf: Lazy<typeof import('pdf-core/ops/images').imagesToPdf> = async (...args) =>
  (await import('pdf-core/ops/images')).imagesToPdf(...args);

export const syncXfaDatasets: Lazy<typeof import('pdf-core/ops/xfa-form').syncXfaDatasets> = async (
  ...args
) => (await import('pdf-core/ops/xfa-form')).syncXfaDatasets(...args);

export const inspectXfa: Lazy<typeof import('pdf-core/ops/xfa-form').inspectXfa> = async (...args) =>
  (await import('pdf-core/ops/xfa-form')).inspectXfa(...args);

export const verifySignatures: Lazy<typeof import('pdf-core/ops/signature-status').verifySignatures> = async (
  ...args
) => (await import('pdf-core/ops/signature-status')).verifySignatures(...args);

export const inspectProtection: Lazy<typeof import('pdf-core/ops/security').inspectProtection> = async (
  ...args
) => (await import('pdf-core/ops/security')).inspectProtection(...args);

export const readPageText: Lazy<typeof import('pdf-core/text-source').readPageText> = async (...args) =>
  (await import('pdf-core/text-source')).readPageText(...args);

export const readDocumentText: Lazy<typeof import('pdf-core/text-source').readDocumentText> = async (
  ...args
) => (await import('pdf-core/text-source')).readDocumentText(...args);

export const drawSavedValues: Lazy<typeof import('pdf-core/ops/form-appearance').drawSavedValues> = async (
  ...args
) => (await import('pdf-core/ops/form-appearance')).drawSavedValues(...args);

export const listPdfImages: Lazy<typeof import('pdf-core/ops/image-edit').listPdfImages> = async (...args) =>
  (await import('pdf-core/ops/image-edit')).listPdfImages(...args);

export const readFormFields: Lazy<typeof import('pdf-core/ops/forms').readFormFields> = async (...args) =>
  (await import('pdf-core/ops/forms')).readFormFields(...args);

export const fillFormFields: Lazy<typeof import('pdf-core/ops/forms').fillFormFields> = async (...args) =>
  (await import('pdf-core/ops/forms')).fillFormFields(...args);

export const composeDocument: Lazy<typeof import('pdf-core/ops/compose').composeDocument> = async (...args) =>
  (await import('pdf-core/ops/compose')).composeDocument(...args);

export const writeAnnotationsToFile: Lazy<
  typeof import('pdf-core/ops/annotation-shapes').writeAnnotationsToFile
> = async (...args) => (await import('pdf-core/ops/annotation-shapes')).writeAnnotationsToFile(...args);
