/** Which tools the tool row shows: as many as fit, and always the active one. */

export interface RowSpace {
  /** What the tools and the gaps between them can take. */
  readonly width: number;
  readonly gap: number;
  /** The width of the button of each tool, by its command. */
  readonly buttons: ReadonlyMap<string, number>;
}

/**
 * The tools of `row` that are shown, in order. Tools leave from the end when there are more than
 * `limit` or when they do not fit `space` (`null`: not measured, all fit). The `active` tool is shown
 * last when it is not among them, in the place of another if need be.
 */
export function shownTools(
  row: readonly string[],
  active: string | null,
  limit: number,
  space: RowSpace | null,
): readonly string[] {
  const fitting = (tools: readonly string[], most: number, reserved: number): readonly string[] => {
    let left = space === null ? Number.POSITIVE_INFINITY : space.width - reserved;
    const from = tools.findIndex((id, index) => {
      left -= space === null ? 0 : (space.buttons.get(id) ?? 0) + (index === 0 ? 0 : space.gap);
      return index >= most || left < 0;
    });
    return from === -1 ? tools : tools.slice(0, from);
  };
  const shown = fitting(row, limit, 0);
  if (active === null || shown.includes(active)) return shown;
  const reserved = space === null ? 0 : (space.buttons.get(active) ?? 0) + space.gap;
  const others = fitting(
    row.filter((id) => id !== active),
    limit - 1,
    reserved,
  );
  return [...others, active];
}
