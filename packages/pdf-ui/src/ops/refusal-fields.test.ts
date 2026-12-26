/**
 * Which field a refused dialog points at. Each dialog runs for real; the answer has to be a field
 * the dialog shows for the values it was given, or the mark would land on nothing.
 */

import { ToolError } from 'pdf-shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { pkcs12Fixture } from '../../../pdf-core/src/signature-pkcs12.fixtures';
import { initialParams, isVisible } from '../dialogs/fields';
import type { DialogParams, OperationDialogSpec } from '../dialogs/types';
import { refusedField } from '../dialogs/useOperationRun';
import { removeFontOrigin, runDialog, textPdf, useFontOrigin } from '../pdf-fixtures';
import { createFieldDialog, formDataDialog, formFieldsDialog } from './forms';
import { linkAddDialog } from './link-add';
import { protectDialog, unlockDialog } from './security';
import { signDialog } from './sign';
import { pageNumbersDialog, watermarkDialog } from './stamp';

const link = { pageIndex: 0, rect: [10, 10, 60, 30] as const };
const damaged = new File(['neither'], 'data.json');
const cases: readonly [string, OperationDialogSpec, DialogParams][] = [
  ['text', watermarkDialog, { text: ' ' }],
  ['text', watermarkDialog, { text: '😀' }],
  ['image', watermarkDialog, { type: 'image' }],
  ['template', pageNumbersDialog, { template: '' }],
  ['template', pageNumbersDialog, { template: '第 {page}' }],
  ['firstPageTemplate', pageNumbersDialog, { differentFirst: true, firstPageTemplate: '' }],
  ['firstPageTemplate', pageNumbersDialog, { differentFirst: true, firstPageTemplate: '第' }],
  ['fills', formFieldsDialog, { fills: 'no sign' }],
  ['calculations', formFieldsDialog, { calculations: 'no sign' }],
  ['calculations', formFieldsDialog, { calculations: 'a = b' }],
  ['options', createFieldDialog, { kind: 'dropdown', options: '' }],
  ['name', createFieldDialog, { name: 'a.b' }],
  ['file', formDataDialog, { mode: 'import' }],
  ['file', formDataDialog, { mode: 'import', file: [damaged] }],
  ['uri', linkAddDialog, { kind: 'uri', uri: '' }],
  ['uri', linkAddDialog, { kind: 'uri', uri: 'ftp://example.com' }],
  ['file', signDialog, {}],
  ['userPassword', protectDialog, { userPassword: '' }],
  ['userPassword', protectDialog, { userPassword: 'a=b', ownerPassword: 'c,d' }],
  ['ownerPassword', protectDialog, { userPassword: 'open', ownerPassword: 'c,d' }],
  ['ownerPassword', protectDialog, { permissionsOnly: true, ownerPassword: 'a=b' }],
];

describe('refusedField', () => {
  beforeEach(useFontOrigin);
  afterEach(removeFontOrigin);

  const refusal = async (
    spec: OperationDialogSpec,
    params: DialogParams,
    bytes?: Uint8Array,
  ): Promise<string | null> => {
    const failure = await runDialog(spec, params, bytes ?? (await textPdf([['page']])), { link }).then(
      () => null,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(ToolError);
    const field = refusedField(spec, failure as ToolError);
    const shown = spec.fields.find((candidate) => candidate.id === field);
    const values = { ...initialParams(spec.fields), ...params };
    expect(shown !== undefined && isVisible(shown, values, spec.fields)).toBe(true);
    return field;
  };

  it.each(cases)('points at %s', async (field, spec, params) => {
    expect(await refusal(spec, params)).toBe(field);
  });

  it('points at the password that does not open a locked document', async () => {
    const locked = await runDialog(protectDialog, { userPassword: 'open' }, await textPdf([['page']]));
    const bytes = locked.files[0]?.bytes ?? new Uint8Array();
    expect(await refusal(unlockDialog, { password: 'wrong' }, bytes)).toBe('password');
    const params = { oldPassword: 'wrong', userPassword: 'next' };
    expect(await refusal(protectDialog, params, bytes)).toBe('oldPassword');
  });

  it('points at the password of a certificate that does not open', async () => {
    const { bytes } = await pkcs12Fixture();
    const file = [new File([bytes as BlobPart], 'kimlik.p12')];
    expect(await refusal(signDialog, { file, password: 'yanlis' })).toBe('password');
  });
});
