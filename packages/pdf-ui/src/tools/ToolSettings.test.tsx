// @vitest-environment happy-dom
/** The colours of the marker, and the focus of the settings while an operation runs. */

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createTranslator } from 'pdf-shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SettingsGroup, ToolSettings } from './ToolSettings';

const t = createTranslator('en');
afterEach(cleanup);

describe('the marker colours', () => {
  function show(color: string) {
    const onColor = vi.fn();
    const none = vi.fn();
    render(
      <ToolSettings
        t={t}
        tool="highlight"
        color={color}
        opacity={0.4}
        thickness={2}
        fontSize={12}
        shape="square"
        onColor={onColor}
        onOpacity={none}
        onThickness={none}
        onFontSize={none}
        onShape={none}
        onTool={none}
      />,
    );
    return onColor;
  }
  const other = () => screen.getByLabelText<HTMLInputElement>(t('mark.otherColor'), { selector: 'input' });
  const swatch = () => other().closest('label')?.querySelector('span')?.style.backgroundColor;

  it('are chosen with a click, and the one in use is marked', async () => {
    const onColor = show('#ffd400');
    const colours = screen.getByRole('group', { name: t('ann.tool.color') });
    const pressed = [...colours.querySelectorAll('[aria-pressed="true"]')];
    expect(pressed.map((button) => button.getAttribute('aria-label'))).toEqual([t('mark.color.yellow')]);
    expect(swatch()).toBeUndefined();
    await userEvent.click(screen.getByRole('button', { name: t('mark.color.blue') }));
    expect(onColor).toHaveBeenCalledExactlyOnceWith('#82c4ff');
  });

  it('can be any other colour, which is shown beside its name', () => {
    const onColor = show('#123456');
    expect(swatch()).toBe('#123456');
    expect(screen.queryByRole('button', { pressed: true, name: /Yellow|Green|Blue|Pink/ })).toBeNull();
    fireEvent.change(other(), { target: { value: '#00ff00' } });
    expect(onColor).toHaveBeenCalledExactlyOnceWith('#00ff00');
  });
});

describe('the settings while an operation holds the document', () => {
  const group = (disabled: boolean) => (
    <>
      <SettingsGroup label="Settings" disabled={disabled}>
        <button type="button">Rotate</button>
        <button type="button">Move right</button>
      </SettingsGroup>
      <input aria-label="Elsewhere" />
    </>
  );
  const button = () => screen.getByRole('button', { name: 'Move right' });

  it('give the focus back to the button that had it', () => {
    const { rerender } = render(group(false));
    act(() => button().focus());
    rerender(group(true));
    // The browser takes the focus from a control that is disabled.
    act(() => button().blur());
    expect(document.activeElement).toBe(document.body);
    rerender(group(false));
    expect(document.activeElement).toBe(button());
  });

  it('take no focus back that the user has moved on, before or meanwhile', () => {
    const { rerender } = render(group(false));
    const elsewhere = screen.getByRole('textbox', { name: 'Elsewhere' });
    act(() => button().focus());
    act(() => button().blur());
    rerender(group(true));
    rerender(group(false));
    expect(document.activeElement).toBe(document.body);
    act(() => button().focus());
    rerender(group(true));
    act(() => elsewhere.focus());
    rerender(group(false));
    expect(document.activeElement).toBe(elsewhere);
  });
});
