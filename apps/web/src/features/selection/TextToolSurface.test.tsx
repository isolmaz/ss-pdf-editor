// @vitest-environment happy-dom
/**
 * The text tool as the user meets it: nothing until the tool is armed on a document whose bytes are
 * frozen, then the outlines; a paragraph that is pointed at opens in its place, and a click on the
 * pages, another tool or another document leaves it.
 */

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SessionStore } from 'pdf-model';
import { createTranslator } from 'pdf-shared';
import type { ViewerApi } from 'pdf-ui/viewer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { coreStore, initialCoreState, selectTool } from '../core/core-store';
import { initialToastState, toastStore } from '../core/toast-store';
import { TextToolSurface } from './TextToolSurface';
import { applyTextEdit } from './text-edit-actions';
import { paragraph } from './text-edit-fixtures';
import { draftChanged, initialTextToolState, textToolBytesFrozen, textToolStore } from './text-tool-store';

vi.mock('./text-edit-actions', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./text-edit-actions')>()),
  applyTextEdit: vi.fn(async () => true),
}));
const seen = vi.hoisted(() => ({ layer: vi.fn(), editor: vi.fn() }));
// The real layer reads the page with the engine; what is under test is what the shell makes of it.
vi.mock('pdf-ui/text-edit', () => ({
  TextLayer: (props: { pageIndex: number; onSelect: (selection: unknown) => void }) => {
    seen.layer(props);
    const pick = (editable: boolean) =>
      props.onSelect({
        ...paragraph,
        pageIndex: props.pageIndex,
        editable,
        reasonKey: editable ? 'textedit.reason.ok' : 'textedit.reason.rotated',
        caret: 3,
      });
    return (
      <section aria-label={`outlines of page ${props.pageIndex}`}>
        <button type="button" onClick={() => pick(true)}>
          paragraph
        </button>
        <button type="button" onClick={() => pick(false)}>
          turned paragraph
        </button>
      </section>
    );
  },
  ParagraphEditor: (props: {
    draft: { text: string };
    onText: (text: string) => void;
    onApply: () => void;
  }) => {
    seen.editor(props);
    return (
      <textarea
        data-paragraph-editor="b1"
        value={props.draft.text}
        onChange={(event) => props.onText(event.target.value)}
        onDoubleClick={props.onApply}
      />
    );
  },
}));

const t = createTranslator('en');
const viewer = {} as unknown as ViewerApi;
const bytes = new Uint8Array([1, 2]);
let session: SessionStore;
const edit = () => textToolStore.get().edit;
const button = (name: string) => screen.findByRole('button', { name });

function Surface({
  layout = 0,
  page = 0,
  on = viewer,
}: {
  layout?: number;
  page?: number;
  on?: ViewerApi | null;
}) {
  return (
    <>
      <div data-page-scroller="">
        <p>page</p>
        <TextToolSurface session={session} viewer={on} layout={layout} currentPage={page} t={t} />
      </div>
      <p>beside</p>
    </>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  coreStore.set(initialCoreState());
  toastStore.set(initialToastState());
  textToolStore.set(initialTextToolState());
  session = new SessionStore();
  session.openDocument({ name: 'a.pdf', bytes: new Uint8Array([1]), sha256: 'a', pageCount: 5 });
});
afterEach(cleanup);

function arm() {
  act(() => {
    selectTool('text');
    textToolBytesFrozen(bytes);
  });
}

describe('TextToolSurface', () => {
  it('shows nothing while the tool is not armed, without a viewer, or before the bytes are frozen', () => {
    const view = render(<Surface />);
    const outlines = () => screen.queryByRole('region');
    act(() => textToolBytesFrozen(bytes));
    expect(outlines()).toBeNull();
    act(() => selectTool('text'));
    view.rerender(<Surface on={null} />);
    expect(outlines()).toBeNull();
    act(() => textToolBytesFrozen(null));
    view.rerender(<Surface />);
    expect(outlines()).toBeNull();
    expect(seen.layer).not.toHaveBeenCalled();
  });

  it('outlines the current page from the frozen bytes, again at each layout', async () => {
    const view = render(<Surface page={3} />);
    arm();
    expect(await screen.findByRole('region', { name: 'outlines of page 3' })).toBeTruthy();
    expect(seen.layer.mock.lastCall?.[0]).toMatchObject({ bytes, pageIndex: 3, layout: 0, editing: null });
    view.rerender(<Surface page={3} layout={1} />);
    expect(seen.layer.mock.lastCall?.[0].layout).toBe(1);
  });

  it('opens a paragraph in its place, with the caret at the click, and keeps the tool', async () => {
    render(<Surface page={1} />);
    arm();
    await userEvent.click(await button('paragraph'));
    const tab = session.active;
    expect(edit()).toMatchObject({ tabId: tab?.id, workingId: tab?.working.id, caret: 3 });
    expect(edit()?.target).toEqual({ ...paragraph, pageIndex: 1 });
    expect(coreStore.get().canvasTool).toBe('text');
    expect(seen.layer.mock.lastCall?.[0].editing).toBe('b1');
    fireEvent.change(await screen.findByRole('textbox'), { target: { value: 'New words' } });
    expect(edit()?.draft.text).toBe('New words');
  });

  it('opens nothing for a paragraph that cannot be edited, and keeps the reason', async () => {
    render(<Surface />);
    arm();
    await userEvent.click(await button('turned paragraph'));
    expect(textToolStore.get()).toMatchObject({ edit: null, refusal: 'textedit.reason.rotated' });
    expect(screen.queryByRole('textbox')).toBeNull();
    act(() => selectTool('select'));
    expect(textToolStore.get().refusal).toBeNull();
  });

  it('applies on a click on the pages outside the paragraph, and on no other', async () => {
    render(<Surface />);
    arm();
    await userEvent.click(await button('paragraph'));
    const field = await screen.findByRole('textbox');
    await userEvent.click(field);
    await userEvent.click(screen.getByText('beside'));
    // A selection dragged out of the field ends in a click on what is around both ends.
    fireEvent.pointerDown(field);
    fireEvent.click(screen.getByText('page'));
    expect(applyTextEdit).not.toHaveBeenCalled();
    await userEvent.click(screen.getByText('page'));
    expect(applyTextEdit).toHaveBeenCalledExactlyOnceWith({ session, t });
  });

  it('does not lose typed text to the paragraph the applying click falls on', async () => {
    render(<Surface />);
    arm();
    await userEvent.click(await button('paragraph'));
    act(() => draftChanged({ text: 'New words' }));
    await userEvent.click(await button('turned paragraph'));
    await userEvent.click(await button('paragraph'));
    expect(edit()?.draft.text).toBe('New words');
    expect(applyTextEdit).toHaveBeenCalledTimes(2);
  });

  it('applies when another tool is chosen', async () => {
    render(<Surface />);
    arm();
    await userEvent.click(await button('paragraph'));
    act(() => selectTool('highlight'));
    await waitFor(() => expect(applyTextEdit).toHaveBeenCalledExactlyOnceWith({ session, t }));
  });

  it('drops the paragraph with its document, offering the typed text back', async () => {
    render(<Surface />);
    arm();
    await userEvent.click(await button('paragraph'));
    act(() => draftChanged({ text: 'New words' }));
    act(() => {
      session.openDocument({ name: 'b.pdf', bytes: new Uint8Array([1]), sha256: 'b', pageCount: 1 });
    });
    expect(edit()).toBeNull();
    expect(toastStore.get().toast).toMatchObject({
      text: t('text.discarded'),
      actions: [{ label: t('text.restore') }],
    });
  });
});
