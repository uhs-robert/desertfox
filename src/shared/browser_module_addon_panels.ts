// The reply of `sidebar_panel.list`: the add-ons that have a sidebar panel in the focused window, for the completion of `sidebar_panel.toggle`. The reply is foreign input, and the titles are other add-ons' own text.
// The text is only listed and matched against what the user types. The id a row inserts must match the add-on id pattern, and the module opens nothing from the title.

import { is_addon_id } from "./browser_module_protocol.ts";
import type { SessionItem } from "./messages/content.ts";

export const MAX_ADDON_PANELS = 32;
export const MAX_ADDON_PANEL_TITLE_CHARS = 48;
// The reply value as JSON text. The kind's own limit leaves room for the escaping inside the reply.
export const MAX_ADDON_PANELS_BYTES = 12_000;

// Control, format and lone surrogate characters go (a lone surrogate costs 6 bytes in JSON), whitespace runs become one space, then the cap.
const cleaned_title = (raw: string): string => [...raw.replace(/[\p{Cc}\p{Cf}\p{Cs}]/gu, " ").replace(/\s+/g, " ").trim()].slice(0, MAX_ADDON_PANEL_TITLE_CHARS).join("");

// A row shows the title alone (the id when the title is empty) and inserts the id. Undefined when the whole reply is refused: text over the byte cap, not JSON, or not a list. A bad or repeated entry is skipped. Only the first MAX_ADDON_PANELS good rows are kept.
export function parse_addon_panels(value: string | undefined): SessionItem[] | undefined {
  if (typeof value !== "string" || new TextEncoder().encode(value).length > MAX_ADDON_PANELS_BYTES) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return undefined;
  }
  if (!Array.isArray(parsed)) return undefined;
  const rows: SessionItem[] = [];
  const seen = new Set<string>();
  for (const entry of parsed) {
    if (rows.length >= MAX_ADDON_PANELS) break;
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) continue;
    const { id, title } = entry as { id?: unknown; title?: unknown };
    if (!is_addon_id(id) || typeof title !== "string" || seen.has(id)) continue;
    seen.add(id);
    rows.push({ name: cleaned_title(title) || id, insert: id, description: "" });
  }
  return rows;
}
