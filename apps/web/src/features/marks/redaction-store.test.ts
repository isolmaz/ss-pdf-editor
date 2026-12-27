/** The words a document's applied redactions removed: kept per tab, joined, and forgotten with the tab. */

import { beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_REDACTION_CHOICES,
  erasedWordsOf,
  initialRedactionState,
  markedWordsRead,
  redactedWordsForgotten,
  redactedWordsRead,
  redactionChoicesChanged,
  redactionChoicesOf,
  redactionStore,
} from './redaction-store';

beforeEach(() => redactionStore.set(initialRedactionState()));

describe('the erased words', () => {
  it('are empty for a tab nothing was redacted on', () => {
    expect(erasedWordsOf('a')).toEqual([]);
  });

  it('join what an earlier redaction on the same tab erased, without repeating a word', () => {
    redactedWordsRead('a', ['alpha', 'beta']);
    redactedWordsRead('a', ['beta', 'gamma']);
    redactedWordsRead('b', ['delta']);
    expect(erasedWordsOf('a')).toEqual(['alpha', 'beta', 'gamma']);
    expect(erasedWordsOf('b')).toEqual(['delta']);
  });

  it('change nothing when a redaction erased no word', () => {
    const before = redactionStore.get();
    redactedWordsRead('a', []);
    expect(redactionStore.get()).toBe(before);
  });

  it('are forgotten with the tab, and only that tab`s', () => {
    redactedWordsRead('a', ['alpha']);
    redactedWordsRead('b', ['delta']);
    redactedWordsForgotten('a');
    expect(erasedWordsOf('a')).toEqual([]);
    expect(erasedWordsOf('b')).toEqual(['delta']);
  });

  it('change nothing when the tab had none', () => {
    const before = redactionStore.get();
    redactedWordsForgotten('never');
    expect(redactionStore.get()).toBe(before);
  });
});

describe('the words under the marks that wait', () => {
  it('are kept by mark, a mark over no words has none, and closing the tab forgets them', () => {
    const area = { pageIndex: 0, space: 'app-v1', rect: [0, 0, 10, 10] } as const;
    markedWordsRead('a', 'm1', area, 'alpha');
    markedWordsRead('a', 'm2', area, '');
    markedWordsRead('b', 'm3', area, 'delta');
    expect([...(redactionStore.get().marked.get('a') ?? [])]).toEqual([['m1', { area, words: 'alpha' }]]);
    redactionChoicesChanged('a', { imageMethod: 'none', clean: ['info'] });
    redactedWordsForgotten('a');
    expect(redactionChoicesOf('a')).toEqual(DEFAULT_REDACTION_CHOICES);
    expect([...redactionStore.get().marked.keys()]).toEqual(['b']);
  });
});
