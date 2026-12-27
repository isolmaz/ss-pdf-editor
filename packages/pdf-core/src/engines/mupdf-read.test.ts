/** Several readers over one opened document: each answers as it does alone, and the file is opened once. */

import { PDFDocument } from 'mupdf';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { listPdfFonts } from '../ops/pdf-fonts';
import { inspectProtection } from '../ops/security';
import { verifySignatures } from '../ops/signature-status';
import {
  appendRevision,
  concat,
  documentObjects,
  fromLatin1,
  latin1,
} from '../ops/signature-status.fixtures';
import { detachedCmsSignature } from '../signature-cms';
import { generateKey, issueCertificate } from '../signature-trust.fixtures';
import { withSharedDocument } from './mupdf-read';

function document(options: string): Uint8Array {
  const doc = new PDFDocument();
  const font = doc.addObject({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica' });
  doc.insertPage(0, doc.addPage([0, 0, 200, 200], 0, { Font: { F: font } }, 'BT /F 9 Tf (a) Tj ET'));
  // The name alone makes the signature reader open the file.
  doc.addStream('/ByteRange', {});
  const bytes = new Uint8Array(doc.saveToBuffer(options).asUint8Array());
  doc.destroy();
  return bytes;
}

const PROTECTION = 'encrypt=aes-256,user-password=u,owner-password=o,permissions=-3904';

/** A file whose one signature covers all of it, written protected and signed as it is stored. */
async function signedAndLocked(): Promise<Uint8Array> {
  const range = '[0 1000000000 1000000000 1000000000]';
  const plain = appendRevision(new Uint8Array(), {
    objects: documentObjects(
      `<< /Type /Sig /Filter /Adobe.PPKLite /SubFilter /adbe.pkcs7.detached /ByteRange ${range} /Contents <${'00'.repeat(4096)}> >>`,
    ),
    size: 6,
  });
  const doc = PDFDocument.openDocument(plain.bytes, 'application/pdf') as PDFDocument;
  const text = latin1(new Uint8Array(doc.saveToBuffer(PROTECTION).asUint8Array()));
  doc.destroy();
  const contents = /\/Contents\s*<(0+)>/.exec(text);
  if (contents === null) throw new Error('no placeholder to sign');
  const start = contents.index + contents[0].indexOf('<');
  const end = contents.index + contents[0].length;
  const numbers = `[0 ${[start, end, text.length - end].map((value) => String(value).padStart(10, '0')).join(' ')}]`;
  const ranged = text.replace(range, numbers);
  const keyPair = await generateKey({ kind: 'EC', curve: 'P-256' });
  const signer = await issueCertificate({
    subject: 'Signer',
    keyPair,
    notBefore: new Date(Date.UTC(2026, 0, 1)),
    notAfter: new Date(Date.UTC(2027, 0, 1)),
    keyUsage: ['digitalSignature'],
  });
  const { der } = await detachedCmsSignature(
    fromLatin1(ranged.slice(0, start) + ranged.slice(end)),
    { certificate: signer.der, privateKey: keyPair.privateKey },
    { signedAt: new Date(Date.UTC(2026, 5, 1)) },
  );
  const hex = Array.from(der, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return concat(
    fromLatin1(`${ranged.slice(0, start)}<${hex.padEnd(end - start - 2, '0')}>`),
    fromLatin1(ranged.slice(end)),
  );
}

const readAll = (bytes: Uint8Array) =>
  Promise.all([listPdfFonts(bytes), inspectProtection(bytes), verifySignatures(bytes)]);

afterEach(() => {
  vi.restoreAllMocks();
});

describe('withSharedDocument', () => {
  it('answers every reader from one opened document, as each answers alone', async () => {
    const bytes = document('');
    const opened = vi.spyOn(PDFDocument, 'openDocument');
    const alone = await readAll(bytes);
    expect(opened).toHaveBeenCalledTimes(3);
    opened.mockClear();
    expect(await withSharedDocument(bytes, () => readAll(bytes))).toEqual(alone);
    expect(opened).toHaveBeenCalledTimes(1);
    // The shared document is gone with the call: the next reader opens its own.
    expect(await listPdfFonts(bytes)).toEqual(alone[0]);
    expect(opened).toHaveBeenCalledTimes(2);
  });

  it('closes the document when a reader fails, and refuses fonts behind a password', async () => {
    const locked = document('encrypt=aes-256,user-password=u,owner-password=o');
    const closed = vi.spyOn(PDFDocument.prototype, 'destroy');
    await expect(withSharedDocument(locked, () => listPdfFonts(locked))).rejects.toMatchObject({
      code: 'encrypted-unsupported',
    });
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['open', 'u'],
    ['owner', 'o'],
  ])(
    'reads what the %s password unlocks, beside the protection as the file stores it',
    async (_name, password) => {
      // Object streams put the font dictionaries themselves behind the encryption.
      const locked = document(`${PROTECTION},objstms=yes`);
      const [before, fonts, after] = await withSharedDocument(locked, async (unlock) => {
        const stored = await inspectProtection(locked);
        unlock(password);
        return [stored, await listPdfFonts(locked), await inspectProtection(locked)] as const;
      });
      expect(before).toEqual(await inspectProtection(locked));
      expect(before).toMatchObject({ encrypted: true, needsPassword: true, permissions: { print: false } });
      expect(fonts).toEqual(await listPdfFonts(document('objstms=yes')));
      expect(fonts.map(({ baseFont }) => baseFont)).toEqual(['Helvetica']);
      expect(after.encrypted).toBe(true);
    },
  );

  it('stays locked for a password that does not open it', async () => {
    const locked = document(PROTECTION);
    await expect(
      withSharedDocument(locked, async (unlock) => {
        unlock('wrong');
        return await listPdfFonts(locked);
      }),
    ).rejects.toMatchObject({ code: 'encrypted-unsupported' });
  });

  it('judges the signature of an unlocked document by the bytes that are stored', async () => {
    const locked = await signedAndLocked();
    const read = (bytes: Uint8Array) =>
      withSharedDocument(bytes, async (unlock) => {
        unlock('u');
        // Every reader leaves the document unlocked for the next one.
        await Promise.all([listPdfFonts(bytes), inspectProtection(bytes)]);
        return await verifySignatures(bytes);
      });
    expect(await read(locked)).toMatchObject([
      { fieldName: 'Sig1', signer: 'Signer', integrity: 'valid', coverage: 'covers-whole-document' },
    ]);
    const changed = locked.slice();
    // The version digit in the header.
    changed[7] = (changed[7] ?? 0) ^ 1;
    expect(await read(changed)).toMatchObject([{ fieldName: 'Sig1', integrity: 'invalid' }]);
  });
});
