// The range of visual item mode: two ends in the list of items, the anchor where `v` was pressed and the cursor that the keys move. Only keys and last known places are kept, never nodes, because a page that redraws its list replaces them.

import { LINK } from "./pick.ts";

// The key that finds the item again after a redraw, and the place it last stood at.
export type End = [key: string, index: number];

const href_of = (item: Element) => (item.matches(LINK) ? item : item.querySelector(LINK))?.getAttribute("href");
const id_of = (item: Element) => item.getAttribute("data-id");

// One scheme for the whole read, never one per item, so two keys never mix schemes: the link address when every item has its own, else `data-id`, else the row index, each key marked with its scheme so a change of scheme never matches the keys of the other.
export function keys_of(items: readonly Element[]): string[] {
  for (const [scheme, read] of [["h", href_of], ["d", id_of]] as const) {
    const values = items.map((item) => read(item) ?? "");
    if (values.every(Boolean) && new Set(values).size === values.length) return values.map((value) => scheme + value);
  }
  return items.map((_, index) => `i${index}`);
}

const end_at = (keys: readonly string[], index: number): End => [keys[index]!, index];

// The places of both ends in a fresh read: the item of the same key, else the item that now stands at the last known place, clamped to the list (the nearest neighbour of a removed item). Undefined for an empty list, which ends the selection. A partial loss never does.
export const settle = (keys: readonly string[], ends: readonly End[]): number[] | undefined => (keys.length ? ends.map(([key, index]) => (keys.includes(key) ? keys.indexOf(key) : Math.min(index, keys.length - 1))) : undefined);

export type SelectionDeps = {
  items_: () => Element[];
  in_visual_: () => boolean;
  // Makes the item the start of the next move, so a cursor that follows a redrawn node keeps its place.
  follow_: (item: Element) => void;
  // The whole list is gone.
  ended_: () => void;
};

export function create_selection(deps: SelectionDeps) {
  // The anchor, then the cursor.
  let ends: End[] | undefined;
  // The next land sets both ends, as `v` does.
  let restart = false;
  const read = () => {
    const items = deps.items_();
    return { items, keys: keys_of(items) };
  };
  // Finds both ends again and stores what it found, so the next read is exact. The selection ends with the mode, however the mode ended.
  const resolve = () => {
    const held = deps.in_visual_() ? ends : undefined;
    if (!held) return (ends = undefined);
    const { items, keys } = read();
    const places = settle(keys, held);
    if (!places) return (ends = undefined), deps.ended_(), undefined;
    ends = places.map((place) => end_at(keys, place));
    return { items, keys, anchor_: places[0]!, cursor_: places[1]! };
  };

  return {
    start_next_land_: (on: boolean) => void (restart = on),
    // A land of the cursor: the item takes the cursor, or both ends on a start. Lands outside visual item mode touch nothing.
    land_: (item: Element) => {
      if (!deps.in_visual_()) return;
      const before = restart ? undefined : resolve();
      const { items, keys } = read();
      const end = end_at(keys, items.indexOf(item));
      if (end[1] >= 0) ends = [before ? ends![0]! : end, end];
    },
    // Finds both ends again after a redraw and hands back the cursor's item, for the box, the items of the range in document order, for the selected boxes and the count, and the whole list with its keys and the range's places in it, for the actions.
    tick_: () => {
      const found = resolve();
      if (!found) return undefined;
      const { items, anchor_, cursor_ } = found;
      const [from_, to_] = [Math.min(anchor_, cursor_), Math.max(anchor_, cursor_)];
      deps.follow_(items[cursor_]!);
      return { cursor_: items[cursor_]!, range_: items.slice(from_, to_ + 1), list_: items, keys_: found.keys, from_, to_, anchor_ };
    },
    // The other end becomes the cursor.
    swap_: (): Element | undefined => {
      const found = resolve();
      if (!found) return undefined;
      ends = [ends![1]!, ends![0]!];
      return found.items[found.anchor_];
    },
  };
}
export type ItemSelection = ReturnType<typeof create_selection>;
