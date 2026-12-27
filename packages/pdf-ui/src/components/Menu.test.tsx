// @vitest-environment happy-dom
/** Where the focus is once a menu has closed, and what is behind the sheet of the phone. */

import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createTranslator } from 'pdf-shared';
import { useEffect, useRef, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Menu, MenuItem } from './Menu';

const t = createTranslator('en');

function Renaming() {
  const [editing, setEditing] = useState(false);
  if (editing) {
    return (
      // biome-ignore lint/a11y/noAutofocus: the field stands in the place of the button that was used
      <input aria-label="name" autoFocus />
    );
  }
  return (
    <Menu t={t} label="document" trigger={<button type="button">report.pdf</button>}>
      <MenuItem label="Rename" onSelect={() => setEditing(true)} />
      <MenuItem label="Pin" onSelect={() => {}} />
    </Menu>
  );
}

function Pane() {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => ref.current?.focus(), []);
  return <section ref={ref} aria-label="reading" tabIndex={-1} />;
}

function Reading() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Menu t={t} label="view" trigger={<button type="button">View</button>}>
        <MenuItem label="Reading mode" onSelect={() => setOpen(true)} />
      </Menu>
      {open ? <Pane /> : null}
    </>
  );
}

/** Longer than the menu takes to hand the focus back. */
async function settle(): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, 100);
  await promise;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the page behind an open menu', () => {
  it.each([
    ['is hidden from a screen reader on the phone, where the menu is a sheet', true],
    ['stays there beside a menu that covers little of it', false],
  ])('%s', async (_what, phone) => {
    vi.stubGlobal('matchMedia', () => ({ matches: phone }));
    const user = userEvent.setup();
    render(<Renaming />);
    const page = () => screen.queryByRole('button', { name: 'report.pdf' });
    const trigger = page();
    // Chrome does not hide what holds the focus, so the page may not be hidden before it has moved.
    const focusedWhenHidden: boolean[] = [];
    const setAttribute = Element.prototype.setAttribute;
    vi.spyOn(Element.prototype, 'setAttribute').mockImplementation(function (this: Element, name, value) {
      if (name === 'aria-hidden' && this.parentElement === document.body && this.contains(trigger))
        focusedWhenHidden.push(this.contains(document.activeElement));
      setAttribute.call(this, name, value);
    });
    await user.click(trigger as HTMLElement);
    const menu = await screen.findByRole('menu');
    expect(screen.getByRole('menuitem', { name: 'Pin' })).toBeTruthy();
    await waitFor(() => expect(menu.contains(document.activeElement)).toBe(true));
    expect(focusedWhenHidden).toEqual(phone ? [false] : []);
    expect(page()).toBe(phone ? null : trigger);
    await user.keyboard('{Escape}');
    expect(page()).toBe(trigger);
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });
});

describe('the focus after a menu', () => {
  it('goes back to the trigger', async () => {
    const user = userEvent.setup();
    render(<Renaming />);
    const trigger = screen.getByRole('button', { name: 'report.pdf' });
    await user.click(trigger);
    await user.click(await screen.findByRole('menuitem', { name: 'Pin' }));
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it('stays in the field an item put in the place of the trigger', async () => {
    const user = userEvent.setup();
    render(
      <>
        <button type="button">page</button>
        <Renaming />
      </>,
    );
    screen.getByRole('button', { name: 'page' }).focus();
    await user.click(screen.getByRole('button', { name: 'report.pdf' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Rename' }));
    await settle();
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'name' }));
  });

  it('stays in the pane an item opened beside the trigger', async () => {
    const user = userEvent.setup();
    render(<Reading />);
    await user.click(screen.getByRole('button', { name: 'View' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Reading mode' }));
    await settle();
    expect(document.activeElement).toBe(screen.getByRole('region', { name: 'reading' }));
  });
});
