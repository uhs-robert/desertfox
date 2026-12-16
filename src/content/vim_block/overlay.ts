// The drawn block of block visual mode in a box of two or more rows. The native selection is one range, so the rows other than the caret's are drawn as tinted rectangles over the box.
// In a textarea the rectangles come from a hidden mirror of the box's text: same font, padding, width and scroll, so the browser wraps it the same way. A mirror whose height differs from the box's, or a box that is scaled, draws nothing and leaves the native selection alone.
// In a contenteditable box the text is the page's own DOM, so each part is a DOM range and its client rectangles are the drawn ones, clipped to the editing host. No mirror, and a mark or a soft wrap needs no handling.

import { LAYER_ATTRIBUTE, LAYERS } from "../../shared/layers.ts";
import { show_on_top } from "../top_layer.ts";

export type Rect = { left: number; top: number; right: number; bottom: number };

// The part of a rectangle inside the clip, or none.
export function clip_rect(rect: Rect, clip: Rect): Rect | undefined {
  const clipped = { left: Math.max(rect.left, clip.left), top: Math.max(rect.top, clip.top), right: Math.min(rect.right, clip.right), bottom: Math.min(rect.bottom, clip.bottom) };
  return clipped.right > clipped.left && clipped.bottom > clipped.top ? clipped : undefined;
}

// Every property that moves a glyph or a line break. A property missing here makes the mirror wrap or measure differently.
const MIRROR_PROPERTIES = ["font-family", "font-size", "font-weight", "font-style", "font-stretch", "font-variant", "font-kerning", "font-feature-settings", "font-variation-settings", "letter-spacing", "word-spacing", "text-transform", "text-indent", "line-height", "tab-size", "white-space", "overflow-wrap", "word-break", "hyphens", "direction", "text-align", "padding-top", "padding-right", "padding-bottom", "padding-left"];

// A computed transform that only moves the box (`translateZ(0)`, a translate) keeps the glyphs where the mirror puts them. One that scales, turns or skews does not.
const MOVES_ONLY = /^(none|matrix\(1, 0, 0, 1,|matrix3d\(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0,)/;

// The box is not scaled or turned when it has no such transform and its drawn size is its layout size, in both directions.
const unscaled = (field: HTMLTextAreaElement, rect: DOMRect, style: CSSStyleDeclaration): boolean =>
  MOVES_ONLY.test(style.transform) && [style.rotate, style.scale].every((value) => !value || value === "none") && Math.abs(rect.width - field.offsetWidth) < 1.5 && Math.abs(rect.height - field.offsetHeight) < 1.5;

// What the overlay needs of a contenteditable box.
export type RangeSource = { host_: HTMLElement; edge_at_: (index: number) => { node: Node; offset: number } | undefined };

export function create_block_overlay() {
  const host = document.createElement("div");
  // A manual popover shown again for each box, so it paints above a modal dialog that holds the box.
  host.popover = "manual";
  host.setAttribute(LAYER_ATTRIBUTE, String(LAYERS.hints));
  host.style.cssText = `all: initial; position: fixed; left: 0; top: 0; z-index: ${LAYERS.hints}; pointer-events: none;`;
  const root = host.attachShadow({ mode: "closed" });
  const mirror = document.createElement("div");
  const tint = document.createElement("div");
  // The opacity sits on the layer, so rectangles that overlap (a bold run or a chip inside a part) paint one tint and not a darker one.
  tint.style.cssText = "opacity: 0.4;";
  root.append(mirror, tint);
  let frame: number | undefined;
  let drawn = "";
  // The signature of the last wrap mismatch: the mirror is not rebuilt until the box changes.
  let failed = "";
  // The element that must stay connected, and a draw of the parts for one frame.
  let current: { element: HTMLElement; draw: () => boolean } | undefined;

  // The host is shown as a top-layer popover, or false when the page stripped the popover or cancelled the show.
  function open(): boolean {
    if (host.matches(":popover-open")) return true;
    // A page that stripped the popover attribute makes the show throw.
    try {
      show_on_top(host);
    } catch {
      return false;
    }
    // A page can cancel the toggle, which leaves the host closed.
    return host.matches(":popover-open");
  }

  function tint_rects(rects: Rect[]): void {
    tint.replaceChildren(
      ...rects.map((at) => {
        const cell = document.createElement("div");
        cell.style.cssText = `position: fixed; left: ${at.left}px; top: ${at.top}px; width: ${at.right - at.left}px; height: ${at.bottom - at.top}px; background: Highlight;`;
        return cell;
      }),
    );
  }

  // The parts as client rectangles, clipped to the editing host so a scrolled host hides the rows outside it.
  function paint_ranges(source: RangeSource, parts: [number, number][]): boolean {
    const clip = source.host_.getBoundingClientRect();
    const rects: Rect[] = [];
    for (const [from, to] of parts) {
      const first = from < to ? source.edge_at_(from) : undefined;
      const last = from < to ? source.edge_at_(to) : undefined;
      const range = document.createRange();
      if (first && last) {
        range.setStart(first.node, first.offset);
        range.setEnd(last.node, last.offset);
      }
      for (const piece of first && last ? Array.from(range.getClientRects()) : []) {
        const clipped = clip_rect(piece, clip);
        if (clipped) rects.push(clipped);
      }
    }
    const signature = rects.map((at) => `${at.left},${at.top},${at.right},${at.bottom}`).join("|");
    if (signature === drawn && host.matches(":popover-open")) return true;
    if (!open()) return false;
    tint_rects(rects);
    drawn = signature;
    return true;
  }

  function paint(field: HTMLTextAreaElement, parts: [number, number][]): boolean {
    const rect = field.getBoundingClientRect();
    const style = getComputedStyle(field);
    const signature = [rect.left, rect.top, rect.width, rect.height, field.scrollTop, field.scrollLeft, field.clientWidth, field.clientHeight, field.value, parts.join(), MIRROR_PROPERTIES.map((name) => style.getPropertyValue(name)).join()].join("|");
    if (!unscaled(field, rect, style)) return false;
    if (signature === drawn && host.matches(":popover-open")) return true;
    if (signature === failed) return false;
    if (!open()) return false;
    const border_left = Number.parseFloat(style.borderLeftWidth) || 0;
    const border_top = Number.parseFloat(style.borderTopWidth) || 0;
    mirror.style.cssText = `position: fixed; visibility: hidden; overflow: hidden; box-sizing: border-box; border: 0; margin: 0; left: ${rect.left + border_left}px; top: ${rect.top + border_top}px; width: ${field.clientWidth}px; height: ${field.clientHeight}px; ${MIRROR_PROPERTIES.map((name) => `${name}: ${style.getPropertyValue(name)}`).join("; ")}`;
    mirror.textContent = field.value;
    mirror.scrollTop = field.scrollTop;
    mirror.scrollLeft = field.scrollLeft;
    // Another height means another wrap, and the rectangles would land on the wrong text.
    if (Math.abs(mirror.scrollHeight - field.scrollHeight) > 1) return (failed = signature), false;
    const clip = mirror.getBoundingClientRect();
    const text = mirror.firstChild;
    const range = document.createRange();
    const rects: Rect[] = [];
    for (const [from, to] of parts) {
      if (!text || from >= to || to > field.value.length) continue;
      range.setStart(text, from);
      range.setEnd(text, to);
      for (const piece of Array.from(range.getClientRects())) {
        const clipped = clip_rect(piece, clip);
        if (clipped) rects.push(clipped);
      }
    }
    tint_rects(rects);
    drawn = signature;
    return true;
  }

  function tick(): void {
    frame = undefined;
    if (!current?.element.isConnected) return clear();
    // A frame that cannot draw (a resize mid-wrap) hides the tint and tries again on the next.
    if (!current.draw()) hide();
    frame = requestAnimationFrame(tick);
  }

  function hide(): void {
    if (host.matches(":popover-open")) host.hidePopover();
    tint.replaceChildren();
    drawn = "";
  }

  // Ends the drawing and forgets the box's text, which a password box must not outlive the session.
  function clear(): void {
    current = undefined;
    if (frame !== undefined) cancelAnimationFrame(frame);
    hide();
    mirror.textContent = "";
    failed = "";
  }

  return {
    // Draw these parts of the box's text now, and follow the box each frame until `clear_`.
    show_(field: HTMLTextAreaElement | RangeSource, parts: [number, number][]): void {
      // A property read, not an `in` test: the build renames `host_`, and a string would not match.
      const rich = (field as RangeSource).host_ ? (field as RangeSource) : undefined;
      current = rich ? { element: rich.host_, draw: () => paint_ranges(rich, parts) } : { element: field as HTMLTextAreaElement, draw: () => paint(field as HTMLTextAreaElement, parts) };
      if (frame !== undefined) cancelAnimationFrame(frame);
      tick();
    },
    clear_: clear,
  };
}
