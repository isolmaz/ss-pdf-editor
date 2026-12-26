/**
 * The byte facts a save is planned on. The wrong answers that matter: a signed file
 * reported as "the signature will break" when the save writes exactly the signed bytes
 * (the warning every export of a just-signed document showed), and an appended revision
 * or a rewrite reported as harmless.
 */

import { type JsonValue, SessionStore, sha256Hex } from 'pdf-model';
import { describe, expect, it } from 'vitest';
import {
  appliedVersionBytes,
  extendsBytes,
  heldByPendingRedactions,
  planSaveExecution,
  signatureWarning,
  signedBytesFate,
} from './save-plan';

const bytes = (...values: number[]) => new Uint8Array(values);

describe('extendsBytes', () => {
  it('holds for an identical file and for one with bytes appended', () => {
    expect(extendsBytes(bytes(1, 2, 3), bytes(1, 2, 3))).toBe(true);
    expect(extendsBytes(bytes(1, 2, 3, 4), bytes(1, 2, 3))).toBe(true);
  });

  it('fails for a shorter output and for a changed byte anywhere in the prefix', () => {
    expect(extendsBytes(bytes(1, 2), bytes(1, 2, 3))).toBe(false);
    expect(extendsBytes(bytes(9, 2, 3, 4), bytes(1, 2, 3))).toBe(false);
    expect(extendsBytes(bytes(1, 2, 9, 4), bytes(1, 2, 3))).toBe(false);
  });
});

describe('signedBytesFate', () => {
  const signed = bytes(37, 80, 68, 70, 1, 2, 3);

  it('calls the signed file itself unchanged — nothing to warn about', () => {
    expect(signedBytesFate(signed.slice(), signed)).toBe('unchanged');
  });

  it('calls a revision after the signed bytes appended — the signature stays valid', () => {
    expect(signedBytesFate(bytes(...signed, 10, 11), signed)).toBe('appended');
  });

  it('calls anything that does not keep the signed bytes rewritten — the signature breaks', () => {
    expect(signedBytesFate(bytes(37, 80, 68, 70, 1, 2, 9), signed)).toBe('rewritten');
    expect(signedBytesFate(bytes(37, 80, 68), signed)).toBe('rewritten');
  });

  it('compares with the signed bytes, not the file the session opened', () => {
    // A signing rewrites the file: the signed version does not extend the original, and
    // saving it unchanged must still read as unchanged.
    const original = bytes(37, 80, 68, 70, 5, 5);
    expect(extendsBytes(signed, original)).toBe(false);
    expect(signedBytesFate(signed.slice(), signed)).toBe('unchanged');
  });
});

describe('signatureWarning', () => {
  const opened = bytes(37, 80, 68, 70, 1, 1);
  const signedInSession = bytes(37, 80, 68, 70, 2, 2, 2);
  /** Signatures per file, by identity: the verifier the save path passes in. */
  const verifier = (signed: readonly Uint8Array[]) => {
    const asked: Uint8Array[] = [];
    const verify = async (file: Uint8Array) => {
      asked.push(file);
      return signed.includes(file) ? ['signature'] : [];
    };
    return { verify, asked };
  };

  it('warns when an edit already rewrote a signed opened file, even if the save writes that edit as is', async () => {
    // The reviewed defect: the edited version is the output, so comparing with it alone
    // said "unchanged" and the broken signature of the opened file went unannounced.
    const edited = bytes(37, 80, 68, 70, 9, 9);
    const { verify } = verifier([opened]);
    expect(await signatureWarning(edited.slice(), opened, edited, verify)).toEqual({
      fate: 'rewritten',
      signatures: ['signature'],
    });
  });

  it('stays silent when the export is exactly the file the session signed', async () => {
    const { verify } = verifier([signedInSession]);
    expect(await signatureWarning(signedInSession.slice(), opened, signedInSession, verify)).toBeNull();
  });

  it('announces a revision after a signature the session wrote', async () => {
    const { verify } = verifier([signedInSession]);
    const output = bytes(...signedInSession, 10);
    expect(await signatureWarning(output, opened, signedInSession, verify)).toEqual({
      fate: 'appended',
      signatures: ['signature'],
    });
  });

  it('warns when a later edit rewrote a file the session signed, the edit being the output', async () => {
    // Sign, then rotate: the newest version is the rewritten file, so the signed one is
    // only in the history before it.
    const edited = bytes(37, 80, 68, 70, 7, 7, 7, 7);
    const { verify } = verifier([signedInSession]);
    expect(await signatureWarning(edited.slice(), opened, edited, verify, [signedInSession])).toEqual({
      fate: 'rewritten',
      signatures: ['signature'],
    });
  });

  it('lets a rewrite win over an append when both files are signed', async () => {
    const { verify } = verifier([opened, signedInSession]);
    const output = bytes(...signedInSession, 10);
    expect((await signatureWarning(output, opened, signedInSession, verify))?.fate).toBe('rewritten');
  });

  it('lets a rewrite win over an append whichever file reports it', async () => {
    // The opened file is kept (the output only appends to it) while the file the session
    // produced is not: the produced file's rewrite has to override the earlier append.
    const output = bytes(...opened, 7);
    const verify = async (file: Uint8Array) => (file === opened ? ['opened'] : ['produced']);
    expect(await signatureWarning(output, opened, signedInSession, verify)).toEqual({
      fate: 'rewritten',
      signatures: ['produced'],
    });
  });

  it('keeps the first append it found when a later signed file is appended to as well', async () => {
    // Both files are kept by the output (it extends the opened file and the produced one),
    // so neither is a rewrite and the opened file's finding stands.
    const produced = bytes(...opened, 5);
    const output = bytes(...produced, 6);
    const verify = async (file: Uint8Array) => (file === opened ? ['opened'] : ['produced']);
    expect(await signatureWarning(output, opened, produced, verify)).toEqual({
      fate: 'appended',
      signatures: ['opened'],
    });
  });

  it('judges a signed version known by its size and hash like one whose bytes are held', async () => {
    const recorded = async (file: Uint8Array) => ({
      size: file.length,
      sha256: await sha256Hex(file),
      signatures: [{ signer: 'Signer', fieldName: 'Signature1' }],
    });
    const { verify } = verifier([opened]);
    const appended = bytes(...opened, 7);
    // The opened file's append stands beside a second append, and yields to a rewrite.
    const kept = [await recorded(opened)];
    expect((await signatureWarning(appended, opened, null, verify, [], kept))?.signatures).toEqual([
      'signature',
    ]);
    const lost = [await recorded(signedInSession)];
    expect(await signatureWarning(appended, opened, null, verify, [], lost)).toEqual({
      fate: 'rewritten',
      signatures: [{ signer: 'Signer', fieldName: 'Signature1' }],
    });
    // Once a rewrite is certain the first finding is the one named.
    expect((await signatureWarning(bytes(9), opened, null, verify, [], lost))?.signatures).toEqual([
      'signature',
    ]);
  });

  it('stops asking once a rewrite is certain', async () => {
    const { verify, asked } = verifier([opened, signedInSession]);
    await signatureWarning(bytes(9, 9), opened, signedInSession, verify);
    expect(asked).toEqual([opened]);
  });

  it('never asks the verifier about a file the output keeps unchanged', async () => {
    const { verify, asked } = verifier([opened]);
    expect(await signatureWarning(opened.slice(), opened, null, verify)).toBeNull();
    expect(asked).toEqual([]);
  });

  it('says nothing about a rewrite of an unsigned document', async () => {
    const { verify } = verifier([]);
    expect(await signatureWarning(bytes(1, 2), opened, null, verify)).toBeNull();
  });
});

describe('planSaveExecution', () => {
  const master = bytes(37, 80, 68, 70, 1, 2, 3);
  const tabOf = () =>
    new SessionStore().openDocument({ name: 'a.pdf', bytes: master, sha256: 'hash', pageCount: 1 });
  const input = (baseBytes: Uint8Array) => ({
    tab: tabOf(),
    baseBytes,
    encryptedOutput: false,
    executedSteps: [{ id: 'pdfjs.saveDocument', engine: 'pdfjs', note: 'engine save' }],
  });

  it('calls a save incremental only when the output keeps every byte of the opened file', () => {
    expect(planSaveExecution(input(bytes(...master, 9))).plan.incremental).toBe(true);
    expect(planSaveExecution(input(bytes(37, 80, 68, 70, 9, 9, 9, 9))).plan.incremental).toBe(false);
  });

  it('reports the steps this run executed and the encryption of the output', () => {
    const plan = planSaveExecution({ ...input(master), encryptedOutput: true });
    expect(plan.steps.map((step) => step.id)).toEqual(['pdfjs.saveDocument']);
    expect(plan.plan.encrypted).toBe(true);
  });

  /** A journal whose entries cover every payload shape the plan must read or skip. */
  const tabWithHistory = (undone: number) => {
    const tab = tabOf();
    const add = (kind: string, payload: JsonValue) =>
      tab.journal.append({ labelKey: kind, engine: 'model', op: { kind, payload } });
    add('document.change', { engine: 'mupdf', steps: ['rotate'], after: 'v1' });
    add('highlight', { engine: 'pdfjs', steps: ['stamp'], after: 'v-highlight' });
    add('document.change', null);
    add('document.change', ['stamp']);
    add('document.change', { engine: 'x', steps: 'ab', after: 7 });
    add('document.change', { engine: 5, steps: ['watermark'], after: 'v-bad-engine' });
    add('document.change', { engine: 'pdfjs', steps: ['bates', 3], after: 'v2' });
    add('document.change', { engine: 'mupdf', steps: ['metadata'], after: 'v3' });
    for (let count = 0; count < undone; count += 1) tab.journal.undo();
    return tab;
  };

  it('lists only the string steps of well-formed applied document changes', () => {
    const plan = planSaveExecution({ ...input(master), tab: tabWithHistory(0) });
    expect(plan.appliedSteps).toEqual([
      { id: 'rotate', engine: 'mupdf', note: 'already applied' },
      { id: 'bates', engine: 'pdfjs', note: 'already applied' },
      { id: 'metadata', engine: 'mupdf', note: 'already applied' },
    ]);
  });

  it('leaves the steps of an undone entry out of the plan', () => {
    const plan = planSaveExecution({ ...input(master), tab: tabWithHistory(1) });
    expect(plan.appliedSteps.map((step) => step.id)).toEqual(['rotate', 'bates']);
  });

  it('returns the bytes of the versions the applied history produced, not undone or malformed ones', () => {
    const snapshots = ['v1', 'v2', 'v3', 'v-highlight', 'v-bad-engine', '7'].map((id, index) => ({
      id,
      bytes: bytes(index),
    }));
    expect(appliedVersionBytes(tabWithHistory(0), snapshots)).toEqual([
      bytes(0),
      bytes(1),
      bytes(2),
      bytes(3),
      bytes(4),
    ]);
    expect(appliedVersionBytes(tabWithHistory(1), snapshots)).toEqual([
      bytes(0),
      bytes(1),
      bytes(3),
      bytes(4),
    ]);
  });
});

describe('heldByPendingRedactions', () => {
  it('holds every dialog whose file leaves the tab, and the ones that move pages under the marks', () => {
    // Word, text, split and protect download a file; PDF/A and extract open a new tab.
    expect(heldByPendingRedactions({ resultKind: 'download' })).toBe(true);
    expect(heldByPendingRedactions({ resultKind: 'new-tab' })).toBe(true);
    expect(heldByPendingRedactions({ resultKind: 'replace', changesPageGeometry: true })).toBe(true);
  });

  it('lets a change to the tab itself and a new blank or converted document through', () => {
    expect(heldByPendingRedactions({ resultKind: 'replace' })).toBe(false);
    expect(heldByPendingRedactions({ resultKind: 'new-tab', standalone: true })).toBe(false);
  });
});
