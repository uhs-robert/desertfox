// The drawn caret of a field with a virtual caret (`box.ts`): a block in vim mode, the span in visual mode and a bar in an insert of the session, or the span that Shift selected there. The browser's own caret is hidden there, because it sits at the end of the text after every write.

import { LAYER_ATTRIBUTE, LAYERS } from "../../shared/layers.ts";
import { show_on_top } from "../top_layer.ts";
import { character_step } from "./box.ts";

// What to draw: the field, the kept selection and whether the field is in an insert. None while no kept field has the focus.
export type CaretView = { field: HTMLInputElement; start: number; end: number; insert: boolean };

// The properties that set the width of the text, copied to the mirror that measures it. A canvas would miss letter spacing and font features.
const TEXT_PROPERTIES = ["font-family", "font-size", "font-weight", "font-style", "font-stretch", "font-variant", "font-kerning", "font-feature-settings", "font-variation-settings", "letter-spacing", "word-spacing", "text-transform"];
const INSERT_BAR_PX = 2;

const px = (value: string): number => Number.parseFloat(value) || 0;

// The text a number field shows: Firefox writes the decimal separator of the field's language (`1,5` under `lang="de"`), with no grouping, so only that character differs from the value.
function shown_text(field: HTMLInputElement): string {
  if (field.type !== "number") return field.value;
  try {
    return /,/.test((1.5).toLocaleString(field.closest("[lang]")?.getAttribute("lang") || undefined)) ? field.value.replace(".", ",") : field.value;
  } catch {
    return field.value;
  }
}

// `read` gives the view to draw now. The drawing follows each frame while a kept field has the focus, so scrolling, a resize and a page's layout shift move the caret with the text.
export function create_caret_drawing(read: () => CaretView | undefined) {
  const host = document.createElement("div");
  // A manual popover, shown again for each field, so it paints above the modal dialog, popover or fullscreen element that holds the field.
  host.popover = "manual";
  host.setAttribute(LAYER_ATTRIBUTE, String(LAYERS.hints));
  host.style.cssText = `all: initial; position: fixed; left: 0; top: 0; z-index: ${LAYERS.hints}; pointer-events: none;`;
  const root = host.attachShadow({ mode: "closed" });
  const cell = document.createElement("div");
  const mirror = document.createElement("span");
  root.append(cell, mirror);
  let frame: number | undefined;
  let drawn = "";

  const width_of = (text: string): number => {
    mirror.textContent = text;
    return mirror.getBoundingClientRect().width;
  };

  function draw(view: CaretView): boolean {
    const { field, insert } = view;
    const rect = field.getBoundingClientRect();
    const style = getComputedStyle(field);
    const text = shown_text(field);
    const signature = () => [rect.left, rect.top, rect.width, rect.height, field.scrollLeft, field.clientWidth, text, view.start, view.end, insert, style.color, style.font, style.textAlign, style.paddingLeft, style.borderLeftWidth, style.letterSpacing, style.wordSpacing].join();
    if (signature() === drawn && host.matches(":popover-open")) return true;
    if (!host.matches(":popover-open")) {
      // A page that stripped the popover attribute makes the show throw, and one that cancels beforetoggle leaves the host closed. Draw nothing then, and stop following until the next wake.
      try {
        show_on_top(host);
      } catch {
        return false;
      }
      if (!host.matches(":popover-open")) return false;
    }
    mirror.style.cssText = `position: absolute; visibility: hidden; white-space: pre; ${TEXT_PROPERTIES.map((name) => `${name}: ${style.getPropertyValue(name)}`).join("; ")}`;
    const text_left = rect.left + px(style.borderLeftWidth) + px(style.paddingLeft);
    // An input's `clientWidth` is the width its text has: the padding and a number field's spin buttons are left out.
    const text_box_width = field.clientWidth;
    const room = text_box_width - width_of(text);
    const align = /right|end/.test(style.textAlign) ? 1 : style.textAlign === "center" ? 0.5 : 0;
    const offset = Math.max(0, room) * align;
    const at = (index: number): number => offset + width_of(text.slice(0, index));
    const left = at(view.start);
    // Offsets from the start of the text box, before its scroll. A block covers the character under the caret, or a space's width past the end of the text.
    const bar = insert && view.end === view.start;
    const right = bar ? left + INSERT_BAR_PX : view.end > view.start ? at(view.end) : view.start < text.length ? at(character_step(text, view.start, false)) : left + width_of(" ");
    // The field scrolls the caret into view, as it does for its own caret. A write scrolls a long text to its end.
    if (left < field.scrollLeft) field.scrollLeft = left;
    else if (right > field.scrollLeft + text_box_width) field.scrollLeft = right - text_box_width;
    // The line height, from text that is never empty: the mirror holds "" for a caret at the start.
    mirror.textContent = "0";
    const height = mirror.getBoundingClientRect().height;
    const visible_left = Math.max(text_left, text_left + left - field.scrollLeft);
    const visible_right = Math.min(text_left + text_box_width, text_left + right - field.scrollLeft);
    cell.style.cssText = `position: fixed; left: ${visible_left}px; top: ${rect.top + (rect.height - height) / 2}px; width: ${Math.max(0, visible_right - visible_left)}px; height: ${height}px; background: ${style.color}; opacity: ${bar ? 1 : 0.4};`;
    drawn = signature();
    return true;
  }

  function tick(): void {
    frame = undefined;
    const view = read();
    if (!view) {
      if (host.matches(":popover-open")) host.hidePopover();
      // The host's inline `all: initial` beats the UA rule that hides a closed popover, so the cell hides itself.
      cell.style.cssText = "display: none";
      drawn = "";
      return;
    }
    if (draw(view)) frame = requestAnimationFrame(tick);
  }

  function wake(): void {
    if (frame !== undefined) cancelAnimationFrame(frame);
    tick();
  }

  return {
    // Something moved, or the focus changed: draw now and follow while a kept field holds the focus.
    wake,
    // A top-layer element can open after the host was shown, and the top layer follows show order: hide and draw again to land on top.
    show_again(): void {
      if (host.matches(":popover-open")) host.hidePopover();
      wake();
    },
  };
}
