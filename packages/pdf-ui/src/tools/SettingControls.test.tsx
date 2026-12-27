// @vitest-environment happy-dom
/** The keyboard in a row of options (one tab stop, and the arrows choose inside it) and in a number field. */

import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { NumberField, Segmented } from './SettingControls';

afterEach(cleanup);

const OPTIONS = [
  { value: 'square', label: 'Square' },
  { value: 'circle', label: 'Circle' },
  { value: 'line', label: 'Line' },
];

function show(first: string) {
  const onChange = vi.fn();
  function Row() {
    const [value, setValue] = useState(first);
    return (
      <>
        <Segmented
          label="Shape"
          options={OPTIONS}
          value={value}
          onChange={(next) => {
            onChange(next);
            setValue(next);
          }}
        />
        <button type="button">After</button>
      </>
    );
  }
  render(<Row />);
  return onChange;
}
const focused = () => document.activeElement?.textContent;
const pressed = () => screen.getAllByRole('button', { pressed: true }).map((button) => button.textContent);

it('is one tab stop, on the option that is chosen', async () => {
  show('circle');
  await userEvent.tab();
  expect(focused()).toBe('Circle');
  await userEvent.tab();
  expect(focused()).toBe('After');
  await userEvent.tab({ shift: true });
  expect(focused()).toBe('Circle');
});

it('starts at the first option when none is chosen', async () => {
  show('');
  await userEvent.tab();
  expect(focused()).toBe('Square');
});

it('chooses with the arrows, around both ends', async () => {
  const onChange = show('square');
  await userEvent.tab();
  await userEvent.keyboard('{ArrowRight}{ArrowDown}');
  expect([focused(), ...pressed()]).toEqual(['Line', 'Line']);
  await userEvent.keyboard('{ArrowRight}');
  expect([focused(), ...pressed()]).toEqual(['Square', 'Square']);
  await userEvent.keyboard('{ArrowLeft}{ArrowUp}');
  expect([focused(), ...pressed()]).toEqual(['Circle', 'Circle']);
  expect(onChange.mock.calls.flat()).toEqual(['circle', 'line', 'square', 'line', 'circle']);
});

it('leaves the other keys and the shortcuts with an arrow alone', async () => {
  const onChange = show('square');
  await userEvent.tab();
  await userEvent.keyboard('{Home}{Control>}{ArrowRight}{/Control}{Alt>}{ArrowRight}{/Alt}');
  expect(onChange).not.toHaveBeenCalled();
  expect(focused()).toBe('Square');
});

it('takes a typed number on Enter, brought within its bounds', async () => {
  const onChange = vi.fn();
  function Size() {
    const [value, setValue] = useState(12);
    onChange.mockImplementation(setValue);
    return <NumberField label="Size" unit="pt" min={6} max={72} value={value} onChange={onChange} />;
  }
  render(<Size />);
  const field = screen.getByRole<HTMLInputElement>('spinbutton', { name: 'Size' });
  await userEvent.clear(field);
  await userEvent.type(field, '2');
  expect(onChange).not.toHaveBeenCalled();
  await userEvent.keyboard('{Enter}');
  expect(onChange).toHaveBeenCalledExactlyOnceWith(6);
  expect(field.value).toBe('6');
  expect(document.activeElement).toBe(field);
});
