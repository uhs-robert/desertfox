// `m` in a visual mode: the right-click menu at the selection, through the pick that a hint shares.

import type { Outcome } from "../../shared/messages/content.ts";
import { ask_for_context_menu, open_menu_or_fall_back, send_right_click } from "../lib/context_menu.ts";
import { character_box, frame_offset, scroll_to_index } from "./screen_line.ts";
import type { Span } from "./selection_state.ts";
import type { TextModel } from "./text_model.ts";

// The last character of the selection, scrolled into view: its center in this script's window, and the element that holds it, or the shadow host for text directly in a shadow root. A line break has no box, so the search steps back to the character before it. The scroll is instant, so the point read next is where the page stands.
export function menu_place(model: TextModel, span: Span): { at: { x: number; y: number }; target: Element } | undefined {
  for (let index = span.to - 1; index >= span.from; index--) {
    scroll_to_index(model, index, { instant_: true });
    const box = character_box(model, index);
    if (!box) continue;
    const node = model.point_at_(index).node;
    return { at: { x: box.x + box.width / 2, y: box.y + box.height / 2 }, target: node.nodeType === Node.ELEMENT_NODE ? (node as Element) : (node.parentElement ?? (node.parentNode as ShadowRoot).host) };
  }
}

// Leaves visual mode and keeps the page selection, so a click on it keeps it and Firefox offers the items for selected text. Nothing changes when no selected text shows.
export async function open_menu_at_selection(model: TextModel, span: Span, mode: { release_selection_: () => void; leave_: () => void }): Promise<Outcome> {
  const place = menu_place(model, span);
  if (!place) return { ok: false, message: "No selected text shows" };
  // The module takes the point in this window. A page event takes it in the window of its own target, which a same-site frame offsets.
  const shift = frame_offset(place.target.ownerDocument);
  mode.release_selection_();
  mode.leave_();
  return (await open_menu_or_fall_back(ask_for_context_menu, place.at, () => send_right_click(place.target, { x: place.at.x - shift.x, y: place.at.y - shift.y }))) ?? { ok: true };
}
