/**
 * What the user has typed in a panel and not applied. The words are the user's work and the panel is
 * not: it closes with its task, its document or its version. The host keeps them (`onTyped`) and
 * hands them back (`typed`) when the panel opens again.
 */

import { useCallback, useState } from 'react';

export type Typed = Readonly<Record<string, unknown>>;

export interface TypedProps {
  /** What was typed when the panel was last open. Read once, when it opens. */
  readonly typed?: Typed | undefined;
  /** Told each change; `undefined` once the words were applied or dropped. */
  readonly onTyped?: ((id: string, value: unknown) => void) | undefined;
}

/** The texts of the fields the user has changed, and the way to change them. */
export function useTyped({
  typed,
  onTyped,
}: TypedProps): [Readonly<Record<string, string>>, (id: string, value: string | undefined) => void] {
  const [values, setValues] = useState<Readonly<Record<string, string>>>(() =>
    Object.fromEntries(
      Object.entries(typed ?? {}).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
    ),
  );
  const change = useCallback(
    (id: string, value: string | undefined) => {
      setValues((current) => {
        const { [id]: _previous, ...others } = current;
        return value === undefined ? others : { ...others, [id]: value };
      });
      onTyped?.(id, value);
    },
    [onTyped],
  );
  return [values, change];
}

/**
 * What a host answers to words it was handed: `false` when it did not take them (the document was
 * busy, the write failed). A promise settles once that is known.
 */
export type Taken = undefined | boolean | Promise<boolean>;

export function whenTaken(answer: Taken, taken: () => void, refused?: () => void): void {
  const settle = (result: undefined | boolean) => (result === false ? refused?.() : taken());
  if (answer instanceof Promise) void answer.then(settle);
  else settle(answer);
}
