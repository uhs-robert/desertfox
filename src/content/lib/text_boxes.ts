// Where the text of a box is drawn: the hidden mirror that stands in for a textarea's text, and the box of each character for vim's motions over screen rows.
// A textarea gives no boxes for its own text. A contenteditable box is the page's own DOM, so its characters are measured as DOM ranges.

import type { BoxOf } from "../../shared/vim_edit/index.ts";

// What measuring needs of a contenteditable box.
export type RangeSource = { host_: HTMLElement; edge_at_: (index: number) => { node: Node; offset: number } | undefined };

// Every property that moves a glyph or a line break. A property missing here makes the mirror wrap or measure differently.
export const MIRROR_PROPERTIES = ["font-family", "font-size", "font-weight", "font-style", "font-stretch", "font-variant", "font-kerning", "font-feature-settings", "font-variation-settings", "letter-spacing", "word-spacing", "text-transform", "text-indent", "line-height", "tab-size", "white-space", "overflow-wrap", "word-break", "hyphens", "direction", "text-align", "text-align-last", "padding-top", "padding-right", "padding-bottom", "padding-left"];

// Lays the field's text out in `mirror` over the field, so the browser wraps it the same way. False when it did not: the heights differ.
export function fit_mirror(mirror: HTMLElement, field: HTMLTextAreaElement, style: CSSStyleDeclaration, rect: DOMRect): boolean {
  const border_left = Number.parseFloat(style.borderLeftWidth) || 0;
  const border_top = Number.parseFloat(style.borderTopWidth) || 0;
  // `clientWidth` is a whole number, and a fraction of a pixel less can wrap a word that just fits. The computed width keeps the fraction, and no scale of the box is in it.
  const outside = style.boxSizing === "border-box" ? 0 : ["padding-left", "padding-right", "border-left-width", "border-right-width"].reduce((sum, name) => sum + Number.parseFloat(style.getPropertyValue(name)), 0);
  const scrollbar = field.offsetWidth - field.clientWidth - Math.round(border_left + Number.parseFloat(style.borderRightWidth));
  // The three whole numbers are rounded apart, so at a fractional display scale they can differ by 1 with no scrollbar.
  const width = Number.parseFloat(style.width) + outside - border_left - (Number.parseFloat(style.borderRightWidth) || 0) - (scrollbar > 1 ? scrollbar : 0);
  mirror.style.cssText = `position: fixed; visibility: hidden; overflow: hidden; box-sizing: border-box; border: 0; margin: 0; left: ${rect.left + border_left}px; top: ${rect.top + border_top}px; width: ${width}px; height: ${field.clientHeight}px; ${MIRROR_PROPERTIES.map((name) => `${name}: ${style.getPropertyValue(name)}`).join("; ")}`;
  // A textarea draws a row after a last line break, and a block of text only once something stands on it.
  mirror.textContent = field.value.endsWith("\n") ? `${field.value}\u200b` : field.value;
  mirror.scrollTop = field.scrollTop;
  mirror.scrollLeft = field.scrollLeft;
  return Math.abs(mirror.scrollHeight - field.scrollHeight) <= 1;
}

let holder: HTMLElement | undefined;
let mirror: HTMLElement | undefined;

// The mirror stays in the page for one turn of the event loop, which covers the motion that asked for it, and then leaves with its copy of the text.
function textarea_boxes(field: HTMLTextAreaElement): BoxOf | undefined {
  // With no wrap a row is a line, and measuring a very long one takes far too long.
  if (/^(pre|nowrap)$/.test(getComputedStyle(field).whiteSpace)) return undefined;
  if (!holder) {
    holder = document.createElement("div");
    holder.style.cssText = "all: initial;";
    mirror = document.createElement("div");
    holder.attachShadow({ mode: "closed" }).append(mirror);
  }
  const at = mirror!;
  document.documentElement.append(holder);
  queueMicrotask(() => {
    holder!.remove();
    at.textContent = "";
  });
  if (!fit_mirror(at, field, getComputedStyle(field), field.getBoundingClientRect())) return undefined;
  const range = document.createRange();
  const text = at.firstChild;
  const origin = at.getBoundingClientRect().left - at.scrollLeft;
  return (from, to) => {
    if (!text) return undefined;
    range.setStart(text, from);
    range.setEnd(text, to);
    return drawn_box(range, origin);
  };
}

// A range can also report the empty edge of the text before it, which at a wrap stands on the row above. So only a piece with a width is the character.
function drawn_box(range: Range, origin: number): ReturnType<BoxOf> {
  const piece = Array.from(range.getClientRects()).find((rect) => rect.width > 0 && rect.height > 0);
  return piece && { left: piece.left - origin, top: piece.top, bottom: piece.bottom };
}

function range_boxes({ host_, edge_at_ }: RangeSource): BoxOf {
  const range = document.createRange();
  // The element that scrolls the page has moved its own rectangle by its `scrollLeft` already, such as an editable body in a quirks-mode page.
  const origin = host_.getBoundingClientRect().left - (host_ === document.scrollingElement ? 0 : host_.scrollLeft);
  return (from, to) => {
    const first = edge_at_(from);
    const last = edge_at_(to);
    if (!first || !last) return undefined;
    range.setStart(first.node, first.offset);
    range.setEnd(last.node, last.offset);
    return drawn_box(range, origin);
  };
}

// None for a box whose text does not wrap or cannot be measured: an input, or a code editor.
export function row_boxes_of(box: object): BoxOf | undefined {
  if (box instanceof HTMLTextAreaElement) return textarea_boxes(box);
  // A property read, not an `in` test: the build renames `edge_at_`, and a string would not match.
  return (box as RangeSource).edge_at_ ? range_boxes(box as RangeSource) : undefined;
}
