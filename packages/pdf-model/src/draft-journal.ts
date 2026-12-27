/**
 * The journal as a stored draft holds it.
 *
 * In memory every mark step names the complete mark state before and after it. The states share
 * their marks by reference, so that costs little; JSON has no references, and writing each state
 * in full makes a draft grow with the square of the number of marks. The stored form therefore
 * keeps one list of states, each written as its difference from the state before it, and the
 * journal entries name a state by its place in that list.
 */

import type { JournalEntry, JsonValue } from './journal';
import { DOCUMENT_CHANGE_KIND } from './operations';

/** What turns one state (or a part of it) into the next. */
type StateChange =
  | { readonly value: JsonValue }
  /** Where the lists part, how many items leave there, and the items that take their place. */
  | { readonly splice: readonly [number, number, readonly JsonValue[]] }
  | { readonly patch: Readonly<Record<string, StateChange>>; readonly drop: readonly string[] };

export interface StoredJournal {
  readonly entries: readonly JournalEntry[];
  readonly states: readonly StateChange[];
}

type JsonRecord = Record<string, JsonValue>;

/** The payload members that hold a mark state, per journal op kind. */
const STATE_MEMBERS: ReadonlyMap<string, readonly string[]> = new Map([
  ['document.overlays', ['before', 'after']],
  [DOCUMENT_CHANGE_KIND, ['beforeOverlays', 'afterOverlays']],
]);

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Marks keep their identity from state to state; one that was rebuilt is compared by content. */
function sameItem(left: JsonValue | undefined, right: JsonValue | undefined): boolean {
  return left === right || JSON.stringify(left) === JSON.stringify(right);
}

function spliceBetween(previous: readonly JsonValue[], next: readonly JsonValue[]): StateChange | null {
  const shared = Math.min(previous.length, next.length);
  let start = 0;
  while (start < shared && sameItem(previous[start], next[start])) start += 1;
  let tail = 0;
  while (tail < shared - start && sameItem(previous.at(-1 - tail), next.at(-1 - tail))) tail += 1;
  const removed = previous.length - start - tail;
  const added = next.slice(start, next.length - tail);
  return removed === 0 && added.length === 0 ? null : { splice: [start, removed, added] };
}

function patchBetween(previous: JsonRecord, next: JsonRecord): StateChange | null {
  const patch: Record<string, StateChange> = {};
  for (const [key, value] of Object.entries(next)) {
    if (value === undefined) continue;
    const change = changeBetween(previous[key], value);
    if (change !== null) patch[key] = change;
  }
  const drop = Object.keys(previous).filter((key) => next[key] === undefined);
  return Object.keys(patch).length === 0 && drop.length === 0 ? null : { patch, drop };
}

/** The change from `previous` to `next`, or `null` when they hold the same. */
function changeBetween(previous: JsonValue | undefined, next: JsonValue): StateChange | null {
  if (previous === next) return null;
  if (Array.isArray(previous) && Array.isArray(next)) return spliceBetween(previous, next);
  if (isRecord(previous) && isRecord(next)) return patchBetween(previous, next);
  return { value: next };
}

/** `entry` with every mark state in its payload replaced by what `replace` makes of it. */
function mapStates(entry: JournalEntry, replace: (state: JsonValue) => JsonValue): JournalEntry {
  const { payload } = entry.op;
  const members = STATE_MEMBERS.get(entry.op.kind);
  if (members === undefined || !isRecord(payload)) return entry;
  const mapped = { ...payload };
  for (const member of members) {
    const state = payload[member];
    if (state !== undefined) mapped[member] = replace(state);
  }
  return { ...entry, op: { ...entry.op, payload: mapped } };
}

export function packJournal(journal: readonly JournalEntry[]): StoredJournal {
  const states: StateChange[] = [];
  let last: JsonValue | undefined;
  const entries = journal.map((entry) =>
    mapStates(entry, (state) => {
      const change = changeBetween(last, state);
      if (change !== null) states.push(change);
      last = state;
      return states.length - 1;
    }),
  );
  return { entries, states };
}

/** Storage is untrusted input: a shape `packJournal` does not write ends the whole read. */
function requireShape(holds: boolean): asserts holds {
  if (!holds) throw new TypeError('the stored journal is not readable');
}

function applyChange(previous: JsonValue | undefined, change: unknown): JsonValue {
  requireShape(isRecord(change));
  if ('value' in change) return change.value as JsonValue;
  if ('splice' in change) {
    requireShape(Array.isArray(previous) && Array.isArray(change.splice));
    const [start, removed, added] = change.splice as unknown[];
    requireShape(
      Number.isSafeInteger(start) &&
        Number.isSafeInteger(removed) &&
        (start as number) >= 0 &&
        (removed as number) >= 0 &&
        (start as number) + (removed as number) <= previous.length &&
        Array.isArray(added),
    );
    const end = (start as number) + (removed as number);
    return [...previous.slice(0, start as number), ...(added as JsonValue[]), ...previous.slice(end)];
  }
  requireShape(isRecord(previous) && isRecord(change.patch) && Array.isArray(change.drop));
  const next = { ...previous };
  for (const key of change.drop) delete next[String(key)];
  for (const [key, part] of Object.entries(change.patch)) next[key] = applyChange(previous[key], part);
  return next;
}

/**
 * The journal entries of a stored journal with their mark states in full, or `null` when it is not
 * one `packJournal` wrote. The entries themselves are still unchecked: `parseDraft` validates them
 * the same way whichever form they were stored in.
 */
export function unpackJournal(stored: unknown): readonly unknown[] | null {
  try {
    requireShape(isRecord(stored) && Array.isArray(stored.entries) && Array.isArray(stored.states));
    const states: JsonValue[] = [];
    for (const change of stored.states) states.push(applyChange(states.at(-1), change));
    return (stored.entries as unknown as JournalEntry[]).map((entry) =>
      mapStates(entry, (index) => {
        const state = states[index as number];
        requireShape(state !== undefined);
        return state;
      }),
    );
  } catch {
    return null;
  }
}
