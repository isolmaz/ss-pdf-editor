/**
 * The shell's sentences as data: what the shell says when a draft restore
 * ends, when a promise it cannot await rejects, and what a verification table reads as.
 *
 * These are cases a person would only see in the product: a restore that applied
 * **nothing** must say so, a rejected `applyEngineValues` must be caught, and a picker's
 * failure sentence must not replace the message of the document that failed to open. Each
 * of those is a *choice of sentence plus its count*, which is what the descriptors below
 * are — asserting them asserts the behaviour, not the wording, so a translation change does
 * not break the test and a dropped count does.
 */

import type { Translator } from 'pdf-shared';
import { ToolError } from 'pdf-shared';
import { describe, expect, it } from 'vitest';
import {
  appendWarning,
  auditNotice,
  engineValuesNotices,
  noticeLine,
  storageReasonKey,
  storedCopyWarning,
  verificationGroups,
} from './notices';
import type { DocumentFact, FactCheck, WriteVerification } from './operations';

function verification(
  checks: readonly FactCheck[],
  declared: readonly DocumentFact[] = [],
): WriteVerification {
  return {
    state: checks.some((check) => check.verdict === 'degraded') ? 'degraded' : 'verified',
    pageCount: 3,
    operation: { kind: 'declared', steps: [] },
    declared,
    checks,
    sampledPages: [0, 1, 2],
  };
}

describe('engineValuesNotices', () => {
  it('reports a restore that applied nothing instead of staying silent', () => {
    const notices = engineValuesNotices({ applied: 0, carried: 4, dropped: 4 });
    expect(notices).toHaveLength(1);
    expect(notices[0]?.key).toBe('draft.engineValuesLost');
    expect(notices[0]?.params).toEqual({ count: 4 });
  });

  it('never claims a loss of zero, and never hides a real one', () => {
    expect(engineValuesNotices({ applied: 3, carried: 3, dropped: 0 })).toEqual([
      { key: 'draft.engineValues', params: { count: 3 } },
    ]);
    expect(engineValuesNotices({ applied: 2, carried: 3, dropped: 1 })).toEqual([
      { key: 'draft.engineValues', params: { count: 2 } },
      { key: 'draft.engineValuesDropped', params: { count: 1 } },
    ]);
  });
});

describe('verificationGroups', () => {
  const verified: FactCheck = { fact: 'pageOrder', verdict: 'verified' };
  const degraded: FactCheck = { fact: 'textContent', verdict: 'degraded', reason: 'budget' };
  const unsupported: FactCheck = { fact: 'signatures', verdict: 'unsupported', reason: 'trust-policy' };

  it('names what was compared and what could not be, with the reason', () => {
    const groups = verificationGroups(verification([verified, unsupported]));
    expect(groups.map((group) => group.key)).toEqual(['verify.verified', 'verify.unsupported']);
    expect(groups[0]?.facts).toEqual([{ key: 'verify.fact.pageOrder' }]);
    expect(groups[1]?.facts).toEqual([
      { key: 'verify.fact.signatures', reason: 'verify.reason.trust-policy' },
    ]);
  });

  it('leaves the declared group out when the operation declared nothing', () => {
    const groups = verificationGroups(verification([verified, degraded]));
    expect(groups.map((group) => group.key)).toEqual(['verify.verified', 'verify.degraded']);
  });

  it('carries the reason of a shortcut and the changes the operation declared', () => {
    const groups = verificationGroups(verification([verified, degraded], ['textContent']));
    expect(groups.map((group) => group.key)).toEqual([
      'verify.verified',
      'verify.degraded',
      'verify.declared',
    ]);
    expect(groups[1]?.facts).toEqual([{ key: 'verify.fact.textContent', reason: 'verify.reason.budget' }]);
    expect(groups[2]?.facts).toEqual([{ key: 'verify.fact.textContent' }]);
  });
});

describe('verificationGroups parameters', () => {
  it('keeps a fact check’s own numbers with its reason', () => {
    const changed: FactCheck = {
      fact: 'rotation',
      verdict: 'degraded',
      reason: 'changed',
      params: { page: 2 },
    };
    const groups = verificationGroups(verification([changed], ['rotation']));
    expect(groups[0]?.facts).toEqual([
      { key: 'verify.fact.rotation', reason: 'verify.reason.changed', reasonParams: { page: 2 } },
    ]);
  });
});

describe('auditNotice', () => {
  it('separates "nothing to look for" from "looked and found nothing"', () => {
    expect(auditNotice({ terms: 0, contentFindings: 0 })).toEqual({
      key: 'audit.notice.terms',
      params: { count: 0 },
    });
    expect(auditNotice({ terms: 2, contentFindings: 1 })).toEqual({
      key: 'audit.notice.residual',
      params: { count: 1 },
    });
  });
});

describe('noticeLine', () => {
  it('puts the sentences in order, each with its own numbers', () => {
    const t: Translator = Object.assign(
      (key: Parameters<Translator>[0], params?: Readonly<Record<string, string | number>>) =>
        key + JSON.stringify(params ?? {}),
      { locale: 'en' as const },
    );
    expect(noticeLine([{ key: 'draft.engineValues', params: { count: 3 } }, { key: 'op.busy' }], t)).toBe(
      'draft.engineValues{"count":3} op.busy{}',
    );
  });
});

describe('storedCopyWarning', () => {
  // A stub dictionary that echoes the key: the contract is which reason the sentence names.
  const t: Translator = Object.assign(
    (key: Parameters<Translator>[0], params?: Readonly<Record<string, string | number>>) =>
      params === undefined ? key : `${key}[${params.reason}]`,
    { locale: 'en' as const },
  );

  it('names a full store as a full store', () => {
    expect(storedCopyWarning(new DOMException('full', 'QuotaExceededError'), t)).toBe(
      'draft.sourceNotStored[error.quota-exceeded.message]',
    );
  });

  it('keeps the message of a ToolError, and calls any other storage failure a failed write', () => {
    expect(storedCopyWarning(new ToolError('out-of-memory', { engine: 'fs' }), t)).toBe(
      'draft.sourceNotStored[error.out-of-memory.message]',
    );
    expect(storedCopyWarning(new DOMException('locked', 'NoModificationAllowedError'), t)).toBe(
      'draft.sourceNotStored[draft.storageRefused]',
    );
    expect(storedCopyWarning('nope', t)).toBe('draft.sourceNotStored[draft.storageRefused]');
  });
});

describe('storageReasonKey', () => {
  it('names why a write was refused: a ToolError by its own message, a full store, or the browser refusing', () => {
    expect(storageReasonKey(new ToolError('out-of-memory', { engine: 'fs' }))).toBe(
      'error.out-of-memory.message',
    );
    expect(storageReasonKey(new DOMException('full', 'QuotaExceededError'))).toBe(
      'error.quota-exceeded.message',
    );
    expect(storageReasonKey(new DOMException('locked', 'NoModificationAllowedError'))).toBe(
      'draft.storageRefused',
    );
    expect(storageReasonKey('nope')).toBe('draft.storageRefused');
  });
});

describe('appendWarning', () => {
  it('adds the warning after the success line and leaves a clean line alone', () => {
    expect(appendWarning('Opened.', 'Not stored.')).toBe('Opened. Not stored.');
    expect(appendWarning('Opened.', null)).toBe('Opened.');
  });
});
