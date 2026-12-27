// @vitest-environment happy-dom
/** Where the focus goes when a panel that was filled in closes. */

import { cleanup, render, screen } from '@testing-library/react';
import { createTranslator } from 'pdf-shared';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PanelSurface } from './PanelSurface';

const t = createTranslator('en');
const onFocusLost = vi.fn();
let opener: HTMLButtonElement;

const show = (fields: boolean) =>
  render(
    <PanelSurface
      t={t}
      title="Watermark"
      sheet={false}
      takesFocus
      onFocusLost={onFocusLost}
      onClose={() => {}}
    >
      {fields ? <input aria-label="text" /> : null}
    </PanelSurface>,
    // Effects run twice, as they do when React brings a hidden panel back.
    { wrapper: StrictMode },
  );

beforeEach(() => {
  onFocusLost.mockClear();
  opener = document.body.appendChild(document.createElement('button'));
  opener.focus();
});
afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

describe('the focus of a panel', () => {
  it.each([true, false])('goes back to the opener (with fields: %s)', (fields) => {
    const { unmount } = show(fields);
    expect(document.activeElement).toBe(
      fields ? screen.getByRole('textbox') : screen.getByRole('heading', { name: 'Watermark' }),
    );
    unmount();
    expect(document.activeElement).toBe(opener);
    expect(onFocusLost).not.toHaveBeenCalled();
  });

  it('goes to the title when what had it is replaced, and stays away when it was elsewhere', async () => {
    const panel = (key: string) => (
      <PanelSurface t={t} title="Tags" sheet={false} takesFocus={false} onClose={() => {}}>
        <button key={key} type="button">
          Write
        </button>
      </PanelSurface>
    );
    const { rerender } = render(panel('v1'));
    screen.getByRole('button', { name: 'Write' }).focus();
    rerender(panel('v2'));
    const title = screen.getByRole('heading', { name: 'Tags' });
    await vi.waitFor(() => expect(document.activeElement).toBe(title));

    screen.getByRole('button', { name: 'Write' }).focus();
    screen.getByRole('button', { name: 'Write' }).blur();
    await Promise.resolve();
    rerender(panel('v3'));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(document.activeElement).toBe(document.body);
  });

  it('is the host’s to place when the opener is covered', () => {
    const { unmount } = show(true);
    opener.setAttribute('inert', '');
    unmount();
    expect(onFocusLost).toHaveBeenCalledOnce();
  });
});
