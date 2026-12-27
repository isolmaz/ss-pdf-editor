/**
 * "Smaller PDF…" of the download menu: the Optimize operation as a download of its own. The open
 * document stays as it is, so nothing is lost and there is nothing to confirm first.
 *
 * The form asks for a level named by what it gives; the settings a level stands for are the
 * Optimize form's own fields, which "Custom" shows.
 */

import type { FieldSpec, OperationDialogSpec } from 'pdf-ui/ui';
import type { FormCopy } from '../dialogs/dialogs-store';

const LEVELS = {
  /** Pages become images at a reduced resolution and JPEG quality. */
  high: { mode: 'raster', dpi: 110, quality: 0.5, greyscale: false, scope: 'all' },
  /** The lossless rewrite, and the Info metadata is cleared too. */
  medium: { mode: 'structure', stripMetadata: true },
  /** The lossless rewrite alone: text, links and metadata stay. */
  low: { mode: 'structure', stripMetadata: false },
} as const;

const LEVEL_FIELD: FieldSpec = {
  id: 'level',
  kind: 'radio',
  labelKey: 'export.level',
  defaultValue: 'medium',
  options: [
    { value: 'low', labelKey: 'export.levelLow', hintKey: 'export.levelLow.hint' },
    { value: 'medium', labelKey: 'export.levelMedium', hintKey: 'export.levelMedium.hint' },
    { value: 'high', labelKey: 'export.levelHigh', hintKey: 'export.levelHigh.hint' },
    { value: 'custom', labelKey: 'export.levelCustom', hintKey: 'export.levelCustom.hint' },
  ],
};

function compressedCopy({ introKey: _own, ...spec }: OperationDialogSpec): OperationDialogSpec {
  return {
    ...spec,
    id: COMPRESSED_COPY.id,
    titleKey: 'export.compressed',
    confirmKey: 'op.result.download',
    resultKind: 'download',
    destructive: false,
    fields: [
      LEVEL_FIELD,
      ...spec.fields.map((field) =>
        field.visibleWhen === undefined
          ? { ...field, visibleWhen: { field: 'level', equals: ['custom'] } }
          : field,
      ),
    ],
    run: async (params, context) => {
      const level = LEVELS[params.level as keyof typeof LEVELS] as
        | (typeof LEVELS)[keyof typeof LEVELS]
        | undefined;
      const result = await spec.run({ ...params, ...level }, context);
      const name = `${context.name.replace(/\.pdf$/i, '')}-compressed.pdf`;
      return {
        ...result,
        files: result.files.map((file) => ({ ...file, name })),
        noticeKey: 'export.compressedDone',
        noticeParams: { name, before: result.report.inputBytes, after: result.report.outputBytes },
      };
    },
  };
}

export const COMPRESSED_COPY: FormCopy = { id: 'compress-copy', of: compressedCopy };
