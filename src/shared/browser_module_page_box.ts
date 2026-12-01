// The request and the reply of `page_box.read`: the rect of a page the browser module read where DesertFox's own page code does not run. The reply is foreign input.

export const PAGE_BOX_READ_KIND = "page_box.read";

// Firefox lays out no page past this many CSS px, so a number above it is no page position. The module keeps the same cap (browser_module/desertfox-page-box.js).
export const MAX_PAGE_PX = 17_895_700;
export const is_page_px = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= MAX_PAGE_PX;

// Four numbers at the cap fit well within it.
const MAX_VALUE_CHARS = 128;

// CSS px of the top document, or undefined for anything but the JSON text of exactly four page positions with a size.
export function parse_page_box(value: string | undefined): { x: number; y: number; width: number; height: number } | undefined {
  if (typeof value !== "string" || value.length > MAX_VALUE_CHARS) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return undefined;
  }
  if (!Array.isArray(parsed) || parsed.length !== 4 || !parsed.every(is_page_px)) return undefined;
  const [x, y, width, height] = parsed as [number, number, number, number];
  return width > 0 && height > 0 ? { x, y, width, height } : undefined;
}
