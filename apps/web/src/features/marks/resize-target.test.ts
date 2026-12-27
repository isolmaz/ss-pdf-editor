/** Sizes asked for faster than the file takes them: none is lost, and only the last is written. */

import type { MarkRect, MarkTarget } from 'pdf-ui/tools';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setBusy } from '../core/core-store';
import { dropHandle } from '../core/handles';
import type { WriteFileAnnotation } from './host';
import { existingTarget, type MarksWorld, marksWorld, setEditable, t } from './marks-fixtures';
import { marksStore } from './marks-store';
import { resizeTarget } from './resize-target';

const core = vi.hoisted(() => ({ resizeImageStamp: vi.fn() }));
vi.mock('../../lazy-ops', async (importOriginal) => ({ ...(await importOriginal<object>()), ...core }));

const picture: MarkTarget = { ...existingTarget('p1'), resizable: 'scaled' };
const wide = (width: number): MarkRect => [0, 0, width, 10];

let world: MarksWorld;
let accepts = true;
/** The write holds the document from its call on, as the real one does. */
const writeFileAnnotation = vi.fn<WriteFileAnnotation>(() => {
  if (accepts) setBusy(true);
  return accepts;
});
const ask = (width: number, key = picture.key) =>
  resizeTarget({ session: world.session, t, writeFileAnnotation }, key, wide(width));

/** The widths written so far. */
async function written(): Promise<readonly number[]> {
  core.resizeImageStamp.mockClear();
  for (const [, write] of writeFileAnnotation.mock.calls) {
    await write(new Uint8Array(), new AbortController().signal);
  }
  return core.resizeImageStamp.mock.calls.map(([, request]) => request.rect[2]);
}

/** The write is in the document: new bytes, which the viewer does not show and nobody has read yet. */
function land(): void {
  world.session.applyOperation({
    tabId: world.tab.id,
    bytes: new Uint8Array([9]),
    pageCount: 2,
    labelKey: 'stamp.resize',
    engine: 'mupdf',
    steps: [],
    overlays: null,
  });
  setEditable(world, false);
  marksStore.set({ targets: [] });
  setBusy(false);
}

/** The viewer shows the new bytes and the marks in them are read. */
function list(): void {
  setEditable(world, true);
  marksStore.set({ targets: [picture] });
}

beforeEach(() => {
  accepts = true;
  writeFileAnnotation.mockClear();
  world = marksWorld();
  marksStore.set({ targets: [picture, existingTarget('p2')] });
});
afterEach(() => {
  // Whatever still waits belongs to this document only.
  world.session.closeTab(world.tab.id);
  setBusy(false);
  dropHandle(world.tab.id);
});

describe('resizing a picture in the file', () => {
  it('writes the last size asked for meanwhile, once, when the page lists the picture again', async () => {
    ask(105);
    ask(110);
    ask(115);
    land();
    ask(120);
    setEditable(world, true);
    expect(writeFileAnnotation).toHaveBeenCalledTimes(1);
    list();
    expect(await written()).toEqual([105, 120]);
    land();
    list();
    expect(writeFileAnnotation).toHaveBeenCalledTimes(2);
  });

  it('writes nothing more after a single step, and the next step is a write of its own', async () => {
    ask(105);
    land();
    list();
    expect(writeFileAnnotation).toHaveBeenCalledTimes(1);
    ask(110);
    expect(await written()).toEqual([105, 110]);
  });

  it('drops the waiting steps when the write was stopped or failed', () => {
    ask(105);
    ask(110);
    setBusy(false);
    setBusy(true);
    setBusy(false);
    expect(writeFileAnnotation).toHaveBeenCalledTimes(1);
  });

  it('never writes them into another document', () => {
    ask(105);
    ask(110);
    world.session.openDocument({ name: 'b.pdf', bytes: new Uint8Array([7]), sha256: 'b', pageCount: 2 });
    setBusy(false);
    list();
    expect(writeFileAnnotation).toHaveBeenCalledTimes(1);
  });

  it('drops them when the document went on to another version before the picture was listed', () => {
    ask(105);
    ask(110);
    land();
    world.session.undo(world.tab.id);
    list();
    expect(writeFileAnnotation).toHaveBeenCalledTimes(1);
  });

  it('keeps nothing of a write that was refused', async () => {
    accepts = false;
    ask(105);
    accepts = true;
    ask(110);
    expect(await written()).toEqual([105, 110]);
  });
});
