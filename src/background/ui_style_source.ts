// The style text the background puts into the stored theme: the packaged `ui_styles/<name>/panels.css`, read once per name.
// The background reads it, so no page fetches an extension file and the package needs no web-accessible entry.

import { warn_and_go } from "../shared/swallow.ts";
import type { StoredUiStyle } from "../shared/theme/apply.ts";
import { FALLBACK_UI_STYLE } from "../shared/ui_style_names.ts";

const cache = new Map<string, string>();

async function panels_of(name: string, read_text: (path: string) => Promise<string>): Promise<string | undefined> {
  const cached = cache.get(name);
  if (cached !== undefined) return cached;
  const text = await read_text(`ui_styles/${name}/panels.css`).catch(warn_and_go(`ui style ${name}`));
  if (text !== undefined) cache.set(name, text);
  return text;
}

// A style whose file cannot be read falls back to the Reticle style (`FALLBACK_UI_STYLE`), so a surface never draws structure only while a style is in force.
export async function load_ui_style(name: string, read_text: (path: string) => Promise<string>): Promise<StoredUiStyle | undefined> {
  for (const candidate of name === FALLBACK_UI_STYLE ? [name] : [name, FALLBACK_UI_STYLE]) {
    const panels = await panels_of(candidate, read_text);
    if (panels !== undefined) return { name: candidate, panels };
  }
  return undefined;
}

export const read_packaged_text = async (path: string): Promise<string> => {
  const response = await fetch(browser.runtime.getURL(path));
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
  return response.text();
};
