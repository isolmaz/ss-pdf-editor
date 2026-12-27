/** A host that keeps what is typed in a panel, as the shell does, for a panel that is closed and opened again. */

import type { Typed, TypedProps } from './typed';

export function keptWords() {
  let typed: Typed = {};
  return {
    /** What the panel gets when it opens now. */
    props: (): TypedProps => ({
      typed,
      onTyped: (id, value) => {
        const { [id]: _previous, ...others } = typed;
        typed = value === undefined ? others : { ...others, [id]: value };
      },
    }),
    all: () => typed,
  };
}
