// @vitest-environment happy-dom
/** The settings of the open paragraph: everything but its text, which is typed on the page. */

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createTranslator } from 'pdf-shared';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ParagraphSettings } from './ParagraphSettings';
import type { TextDraft, TextEditTarget } from './text-edit';

afterEach(cleanup);

const own = { fontSize: 12.494999885559082, leading: 14.993999862670897 };
const target = { block: { style: own } } as unknown as TextEditTarget;
const slanted = { block: { style: { ...own, italic: true } } } as unknown as TextEditTarget;
const start: TextDraft = {
  text: 'Words',
  align: 'left',
  ...own,
  font: 'auto',
  color: '#1c1c1c',
  hyphenate: false,
};

function show(busy = false, onRestore?: () => void, italic = false) {
  const seen = { draft: start };
  const calls = { onDelete: vi.fn(), onCancel: vi.fn(), onApply: vi.fn() };
  function Host() {
    const [draft, setDraft] = useState(start);
    seen.draft = draft;
    return (
      <ParagraphSettings
        t={createTranslator('en')}
        target={italic ? slanted : target}
        draft={draft}
        busy={busy}
        onRestore={onRestore}
        onChange={(change) => setDraft((now) => ({ ...now, ...change }))}
        {...calls}
      />
    );
  }
  render(<Host />);
  return { seen, ...calls };
}
const number = (name: string) => screen.getByRole<HTMLInputElement>('spinbutton', { name });

describe('ParagraphSettings', () => {
  it('has no field for the text', () => {
    show();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(document.querySelector('textarea')).toBeNull();
  });

  it('shows two decimals at most, and keeps the exact number of a value that is back where it was', async () => {
    const { seen } = show();
    const size = number('Font size');
    expect([size.value, number('Line spacing').value]).toEqual(['12.49', '14.99']);
    await userEvent.click(size);
    await userEvent.tab();
    expect(seen.draft).toBe(start);
    fireEvent.change(size, { target: { value: '12.5' } });
    expect(seen.draft.fontSize).toBe(12.5);
    fireEvent.change(size, { target: { value: '12.49' } });
    expect(seen.draft.fontSize).toBe(own.fontSize);
    expect(seen.draft.leading).toBe(own.leading);
  });

  it('takes another line spacing, and the paragraph’s own back exactly', () => {
    const { seen } = show();
    const spacing = number('Line spacing');
    fireEvent.change(spacing, { target: { value: '18' } });
    expect(seen.draft.leading).toBe(18);
    fireEvent.change(spacing, { target: { value: '14.99' } });
    expect(seen.draft.leading).toBe(own.leading);
    expect(seen.draft.fontSize).toBe(own.fontSize);
  });

  it('changes the face, alignment, colour and hyphenation', async () => {
    const { seen } = show();
    await userEvent.selectOptions(
      screen.getByRole('combobox', { name: 'Font family' }),
      'noto-sans-semibold',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Justify' }));
    fireEvent.change(screen.getByLabelText('Color', { selector: 'input' }), { target: { value: '#cc0000' } });
    await userEvent.click(screen.getByRole('checkbox', { name: 'Hyphenate at line ends' }));
    expect(seen.draft).toEqual({
      ...start,
      font: 'noto-sans-semibold',
      align: 'justify',
      color: '#cc0000',
      hyphenate: true,
    });
  });

  it('says before applying that a slanted paragraph is written upright, and nothing of an upright one', () => {
    const line = 'This paragraph is in italics; applying the change writes it upright.';
    show();
    expect(screen.queryByText(line)).toBeNull();
    cleanup();
    show(false, undefined, true);
    expect(screen.getByText(line)).toBeTruthy();
  });

  it('offers the text that was left only while there is one', async () => {
    show();
    expect(screen.queryByRole('button', { name: 'Restore' })).toBeNull();
    cleanup();
    const onRestore = vi.fn();
    show(false, onRestore);
    expect(screen.getByText('Text change discarded.')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Restore' }));
    expect(onRestore).toHaveBeenCalledOnce();
  });

  it('deletes, cancels and applies, and none of them while the text is being written', async () => {
    const { onDelete, onCancel, onApply } = show();
    for (const [name, call] of [
      ['Delete paragraph', onDelete],
      ['Cancel', onCancel],
      ['Apply', onApply],
    ] as const) {
      await userEvent.click(screen.getByRole('button', { name }));
      expect(call).toHaveBeenCalledOnce();
    }
    cleanup();
    show(true);
    for (const button of screen.getAllByRole('button')) {
      expect(button.closest('button[disabled], fieldset[disabled]')).not.toBeNull();
    }
  });
});
