/**
 * The stored form of a draft: every mark state is written once, as its difference from the state
 * before it, so a long run of marks costs what the marks cost and comes back step for step.
 */

import { describe, expect, it } from 'vitest';
import { type Draft, draftFor, parseDraft, serializeDraft } from './drafts';
import type { JournalEntry, JsonValue } from './journal';
import { SessionStore } from './session';

interface Mark {
  readonly [key: string]: JsonValue;
}

const stroke = (index: number): Mark => ({
  id: `stroke-${index}`,
  kind: 'ink',
  strokes: [Array.from({ length: 120 }, (_unused, point) => index + point / 7)],
});

function sessionWith(...states: JsonValue[]): SessionStore {
  const store = new SessionStore();
  const tab = store.openDocument({
    id: 'draft',
    name: 'marks.pdf',
    bytes: new Uint8Array([1]),
    sha256: 'a',
    pageCount: 1,
  });
  for (const state of states) store.setOverlays(tab.id, state, 'ann.engineEdit');
  return store;
}

/** The states drawing `count` strokes leaves, each sharing the marks of the one before. */
function strokes(count: number): JsonValue[] {
  const states: JsonValue[] = [];
  let annotations: Mark[] = [];
  for (let index = 0; index < count; index += 1) {
    annotations = [...annotations, stroke(index)];
    states.push({ annotations, measures: [], redactions: [] });
  }
  return states;
}

function draftOf(store: SessionStore): Draft {
  const tab = store.active;
  if (tab === null) throw new Error('no tab');
  return draftFor({
    id: tab.id,
    name: tab.name,
    pageCount: 1,
    size: 1,
    dirty: tab.dirty,
    sourceKey: 'src-a',
    journal: tab.journal.entries,
    journalCursor: tab.journal.cursor,
    stateId: tab.working.stateId,
    savedState: tab.savedState,
    ...(tab.working.overlays === undefined ? {} : { overlays: tab.working.overlays }),
    now: 1,
  });
}

const read = (text: string): Draft | null => parseDraft(JSON.parse(text) as unknown);
const plain = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

describe('a draft with a long run of marks', () => {
  it('grows with the marks, not with their square', () => {
    const size = (count: number) => serializeDraft(draftOf(sessionWith(...strokes(count)))).length;
    const small = size(50);
    expect(size(200)).toBeLessThan(small * 4.5);
  });

  it('writes 500 pen strokes and restores each of them as its own undo step', () => {
    const store = sessionWith(...strokes(500));
    const restored = read(serializeDraft(draftOf(store)));
    if (restored === null) throw new Error('the draft did not read back');
    expect(restored.journal).toHaveLength(500);

    const target = new SessionStore();
    const tab = target.openDocument({
      name: 'marks.pdf',
      bytes: new Uint8Array([1]),
      sha256: 'a',
      pageCount: 1,
    });
    target.restoreHistory(tab.id, restored, []);
    const marks = () =>
      ((target.active?.working.overlays ?? { annotations: [] }) as { annotations: Mark[] }).annotations;
    expect(marks()).toEqual(Array.from({ length: 500 }, (_unused, index) => stroke(index)));
    for (let left = 499; left >= 0; left -= 1) {
      target.undo(tab.id);
      expect(marks()).toHaveLength(left);
    }
    target.redo(tab.id);
    expect(marks()).toEqual([stroke(0)]);
  });
});

describe('the stored journal', () => {
  it('brings back every kind of change between two mark states', () => {
    const [a, b, c, d] = [stroke(1), stroke(2), stroke(3), stroke(4)] as [Mark, Mark, Mark, Mark];
    const store = sessionWith(
      { annotations: [a, b, c], measures: [], redactions: [] },
      // Changed in the middle, removed at the start, reordered, and equal but rebuilt objects.
      { annotations: [a, { ...b, contents: 'note' }, c], measures: [], redactions: [] },
      { annotations: [c], measures: [d], redactions: [] },
      { annotations: [d, c, a], measures: [d], redactions: [] },
      { annotations: [stroke(4), stroke(3), stroke(1)], measures: [stroke(4)], redactions: [] },
      // A member that comes, changes inside, and goes.
      { annotations: [], measures: [], engineValues: { entries: [{ key: 'f', value: 'A' }], dropped: 0 } },
      { annotations: [], measures: [], engineValues: { entries: [{ key: 'f', value: 'Ab' }], dropped: 1 } },
      { annotations: [], measures: [], engineValues: undefined } as unknown as JsonValue,
      null,
      { annotations: [a], measures: [] },
    );
    const draft = draftOf(store);
    expect(read(serializeDraft(draft))?.journal).toEqual(plain(draft.journal));
  });

  it('brings back byte operations between marks, a redo tail and entries it does not know', () => {
    const store = sessionWith(...strokes(3));
    const id = store.active?.id as string;
    store.applyOperation({
      tabId: id,
      bytes: new Uint8Array([2]),
      pageCount: 1,
      labelKey: 'ann.engineEdit',
      engine: 'mupdf',
      steps: ['stamp'],
      overlays: { annotations: [], measures: [], redactions: [] },
    });
    store.setOverlays(id, { annotations: [stroke(9)], measures: [], redactions: [] }, 'ann.engineEdit');
    store.undo(id);
    const draft = draftOf(store);
    const foreign: JournalEntry = {
      ...(draft.journal[0] as JournalEntry),
      id: 'foreign',
      seq: draft.journal.length,
      op: { kind: 'other', payload: null },
    };
    // Payloads other builds left: no mark states at all, and no payload.
    const change: JournalEntry = {
      ...foreign,
      id: 'change',
      seq: foreign.seq + 1,
      op: { kind: 'document.change', payload: { before: null, after: 'version' } },
    };
    const empty: JournalEntry = {
      ...foreign,
      id: 'empty',
      seq: foreign.seq + 2,
      op: { kind: 'document.change', payload: null },
    };
    const journal = [...draft.journal, foreign, change, empty];
    const restored = read(serializeDraft({ ...draft, journal }));
    expect(restored?.journal).toEqual(plain(journal));
    expect(restored?.journalCursor).toBe(4);
  });

  it('reads a draft whose journal entries carry their mark lists in full', () => {
    const draft = draftOf(sessionWith(...strokes(3)));
    const restored = read(JSON.stringify(draft));
    expect(restored?.journal).toEqual(plain(draft.journal));
    expect(restored?.overlays).toEqual(plain(draft.overlays));
  });

  it.each([
    ['states that are not a list', { entries: [], states: 1 }],
    ['entries that are not a list', { entries: 1, states: [] }],
    ['a state that is not a change', { entries: [], states: [7] }],
    ['a state of no known kind', { entries: [], states: [{}] }],
    ['a splice of something that is not a list', { entries: [], states: [{ splice: [0, 0, []] }] }],
    ['a splice without its parts', { entries: [], states: [{ value: [] }, { splice: null }] }],
    ['a splice past the end', { entries: [], states: [{ value: [1] }, { splice: [1, 1, []] }] }],
    ['a splice before the start', { entries: [], states: [{ value: [1] }, { splice: [-1, 0, []] }] }],
    ['a splice of a negative length', { entries: [], states: [{ value: [1] }, { splice: [0, -1, []] }] }],
    ['a splice without items', { entries: [], states: [{ value: [1] }, { splice: [0, 0, 5] }] }],
    ['a patch of something that is not a record', { entries: [], states: [{ patch: {}, drop: [] }] }],
    ['a patch without its parts', { entries: [], states: [{ value: {} }, { patch: 1, drop: [] }] }],
    ['a patch without a drop list', { entries: [], states: [{ value: {} }, { patch: {}, drop: 1 }] }],
    [
      'a reference to a state that is not stored',
      { entries: [{ op: { kind: 'document.overlays', payload: { before: 0, after: 3 } } }], states: [] },
    ],
    ['an entry that is not a record', { entries: [null], states: [] }],
  ])('is unreadable with %s', (_name, journal) => {
    const draft = JSON.parse(serializeDraft(draftOf(sessionWith()))) as Record<string, unknown>;
    expect(parseDraft({ ...draft, journalCursor: 0 })).not.toBeNull();
    expect(parseDraft({ ...draft, journal, journalCursor: 0 })).toBeNull();
  });
});
