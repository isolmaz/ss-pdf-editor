/**
 * A signature made in the session, then broken by later edits: the save warns about it also when
 * the memory budget has dropped the signed version, and after the session came back from a draft.
 * The signing, the verifier, the session and the draft are the real ones.
 */

import type { PdfDocumentHandle } from 'pdf-core';
import { build, TWO_LINES } from 'pdf-core/ops/redact.fixtures';
import { signPdf } from 'pdf-core/ops/sign';
import { verifySignatures } from 'pdf-core/ops/signature-status';
import { generateKey, issueCertificate } from 'pdf-core/signature-trust.fixtures';
import { draftFor, parseDraft, SessionStore, serializeDraft, signedVersionsOf } from 'pdf-model';
import { createTranslator } from 'pdf-shared';
import { beforeAll, describe, expect, it } from 'vitest';
import { writeContext } from './features/core/write.fixtures';
import { applyProducedBytes } from './operations';
import { signatureWarning } from './save-plan';

const MIB = 1024 * 1024;
const t = createTranslator('en');
const handle = {} as PdfDocumentHandle;
let source: Uint8Array;
let signed: { readonly bytes: Uint8Array; readonly steps: readonly string[] };

beforeAll(async () => {
  source = await build([TWO_LINES]);
  const keyPair = await generateKey({ kind: 'EC', curve: 'P-256' });
  const certificate = await issueCertificate({
    subject: 'İmza Deneme',
    keyPair,
    notBefore: new Date(Date.UTC(2026, 0, 1)),
    notAfter: new Date(Date.UTC(2027, 0, 1)),
    keyUsage: ['digitalSignature'],
  });
  const out = await signPdf(
    source,
    { identity: { certificate: certificate.der, privateKey: keyPair.privateKey } },
    { signal: new AbortController().signal },
  );
  signed = { bytes: out.bytes, steps: out.report.steps };
});

/** A session that signed the document. */
async function signedSession(): Promise<SessionStore> {
  const store = new SessionStore();
  const tab = store.openDocument({ name: 'a.pdf', bytes: source, sha256: 'a', pageCount: 1 });
  const next = await applyProducedBytes(
    writeContext({ store, t, tab, handle }),
    signed.bytes,
    1,
    { key: 'tool.tools.sign.label' },
    'mupdf',
    signed.steps,
  );
  await next.destroy();
  return store;
}

/** An edit that rewrites the file. */
function rewrite(store: SessionStore, bytes: Uint8Array): void {
  store.applyOperation({
    tabId: active(store).id,
    bytes,
    pageCount: 1,
    labelKey: 'ann.engineEdit',
    engine: 'mupdf',
    steps: ['rotate'],
    overlays: null,
  });
}

function active(store: SessionStore) {
  const tab = store.active;
  if (tab === null) throw new Error('no tab');
  return tab;
}

/** The warning a save of `output` owes, judged from what the session still knows. */
const warn = (store: SessionStore, output: Uint8Array) =>
  signatureWarning(output, source, null, verifySignatures, [], signedVersionsOf(active(store)));

const broken = {
  fate: 'rewritten',
  signatures: [{ signer: 'İmza Deneme', fieldName: expect.any(String) }],
};

describe('a signature made in the session', () => {
  it('is warned about when later edits broke it and its version is gone from memory', async () => {
    const store = await signedSession();
    for (let edit = 0; edit < 4; edit += 1) rewrite(store, new Uint8Array(25 * MIB));
    expect(store.snapshotsFor(active(store).id).some((item) => item.bytes === signed.bytes)).toBe(false);
    expect(await warn(store, new Uint8Array(25 * MIB))).toEqual(broken);
  });

  it('is kept by the signed file itself and by a revision after it', async () => {
    const store = await signedSession();
    expect(await warn(store, signed.bytes.slice())).toBeNull();
    const revised = new Uint8Array([...signed.bytes, 10]);
    expect(await warn(store, revised)).toEqual({ ...broken, fate: 'appended' });
    expect(await warn(store, signed.bytes.slice(0, 100))).toEqual(broken);
    // The step taken back takes its signature with it.
    store.undo(active(store).id);
    expect(await warn(store, revised)).toBeNull();
  });

  it.each([
    ['with its history', true],
    ['without its history', false],
  ])('is warned about after a draft brought the session back %s', async (_name, withHistory) => {
    const store = await signedSession();
    const edited = new Uint8Array([1, 2, 3]);
    rewrite(store, edited);
    const tab = active(store);
    const { bytes: _bytes, ...working } = tab.working.produced as NonNullable<typeof tab.working.produced>;
    const draft = parseDraft(
      JSON.parse(
        serializeDraft(
          draftFor({
            id: tab.id,
            name: tab.name,
            pageCount: 1,
            size: 1,
            dirty: true,
            sourceKey: 'src-a',
            journal: withHistory ? tab.journal.entries : [],
            signedVersions: withHistory ? tab.signedBefore : signedVersionsOf(tab),
            workingId: working.id,
            snapshots: [{ ...working, key: 'snapshot-working' }],
            now: 1,
          }),
        ),
      ),
    );
    if (draft === null) throw new Error('the draft did not read back');
    const target = new SessionStore();
    const restored = target.openDocument({ name: 'a.pdf', bytes: source, sha256: 'a', pageCount: 1 });
    target.restoreHistory(restored.id, draft, [{ ...working, bytes: edited }]);
    expect(await warn(target, edited)).toEqual(broken);
  });
});
