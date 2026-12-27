// @vitest-environment happy-dom
/**
 * The panel of marked areas: how many there are, each on its 1-based page with the words under it,
 * removing one or all, going to one, and erasing with the chosen handling of images and information.
 */

import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createTranslator } from 'pdf-shared';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type RedactionChoices, RedactionPanel, type RedactionPanelProps } from './RedactionPanel';

afterEach(cleanup);

const t = createTranslator('en');
const MARKS = [
  { id: 'a', pageIndex: 0, words: 'Confidential number 4711 on page one' },
  { id: 'b', pageIndex: 4 },
];

function show(props: Partial<RedactionPanelProps> = {}) {
  const handlers = {
    onRemove: vi.fn(),
    onClear: vi.fn(),
    onGoToPage: vi.fn(),
    onApply: vi.fn(),
    onChoicesChange: vi.fn(),
  };
  /** The caller keeps the choices, as the shell does. */
  function Held() {
    const [choices, setChoices] = useState<RedactionChoices>({ imageMethod: 'pixels', clean: [] });
    handlers.onChoicesChange.mockImplementation(setChoices);
    return <RedactionPanel t={t} marks={MARKS} canEdit choices={choices} {...handlers} {...props} />;
  }
  render(<Held />);
  return { ...handlers, user: userEvent.setup() };
}

const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;
const APPLY = t('tool.redact.apply');

describe('RedactionPanel', () => {
  it('explains how to make the first mark and offers nothing to clear or apply', () => {
    show({ marks: [] });
    expect(screen.getByText(t('redact.marks.empty'))).toBeTruthy();
    expect(screen.queryByRole('list')).toBeNull();
    expect(screen.queryByRole('button', { name: t('redact.clearAll') })).toBeNull();
    expect(button(APPLY).disabled).toBe(true);
  });

  it('says that marking has not erased anything yet', () => {
    show();
    expect(screen.getByText(t('redact.help'))).toBeTruthy();
  });

  it('lists each mark on its 1-based page with the first words under it, and removes or finds one', async () => {
    const { onRemove, onClear, onGoToPage, user } = show();
    const items = within(screen.getByRole('list', { name: t('redact.count', { count: 2 }) }));
    expect(items.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      t('redact.rowText', { page: 1, text: 'Confidential number 4711 on…' }),
      t('redact.row', { page: 5 }),
    ]);
    const second = t('redact.row', { page: 5 });
    await user.click(button(second));
    expect(onGoToPage).toHaveBeenCalledExactlyOnceWith(4);
    await user.click(button(`${t('redact.removeMark')}: ${second}`));
    expect(onRemove).toHaveBeenCalledExactlyOnceWith('b');
    await user.click(button(t('redact.clearAll')));
    expect(onClear).toHaveBeenCalledOnce();
  });

  it('reports each choice as the values of the operation, and shows the ones it is given', async () => {
    const { onApply, onChoicesChange, user } = show();
    const box = (name: string) => screen.getByRole<HTMLInputElement>('checkbox', { name });
    await user.selectOptions(screen.getByRole('combobox', { name: t('redact.images') }), 'remove');
    expect(onChoicesChange).toHaveBeenLastCalledWith({ imageMethod: 'remove', clean: [] });
    await user.click(box(t('redact.alsoAttachments')));
    await user.click(box(t('redact.alsoInfo')));
    expect(onChoicesChange).toHaveBeenLastCalledWith({
      imageMethod: 'remove',
      clean: ['info', 'attachments'],
    });
    expect([box(t('redact.alsoInfo')).checked, box(t('redact.alsoAttachments')).checked]).toEqual([
      true,
      true,
    ]);
    await user.click(box(t('redact.alsoInfo')));
    expect(onChoicesChange).toHaveBeenLastCalledWith({ imageMethod: 'remove', clean: ['attachments'] });
    await user.click(button(APPLY));
    expect(onApply).toHaveBeenCalledTimes(1);
  });

  it('neither erases nor drops a mark while the document cannot be changed', () => {
    show({ canEdit: false });
    expect(button(APPLY).disabled).toBe(true);
    expect(button(t('redact.clearAll')).disabled).toBe(true);
  });
});
