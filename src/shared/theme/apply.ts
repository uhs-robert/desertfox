// Turns the stored theme into CSS for one surface and keeps it current. Runs in pages and in the lazy content bundles, never in content.js.

import { ROLES } from "./roles.ts";
import type { RoleColors } from "./roles.ts";
import { token_name } from "./tokens.ts";
import { watch_stored } from "../storage_watch.ts";
import { cmdline_style_folder, pages_style_folder } from "../ui_style_names.ts";

// The theme in force as `{ dark, light }` role colors, from the `theme` and `light_intensity` settings under any live `set`. Rewritten at every publish.
export const THEME_STORAGE_KEY = "desertfox_theme";

// `style.css` then `style.d/*.css` as text, for the surfaces the content script draws. Rewritten at every publish.
export const USER_CSS_STORAGE_KEY = "desertfox_user_css";

// The light set is already the one `light_intensity` picked. `font` holds the font custom properties that are set (`--desertfox-font-family`, `--desertfox-font-family-mono`, `--desertfox-font-scale`) with their CSS values, already canonical, so this size-guarded module carries no names for them. A record written before the font settings has none and reads as unset.
// `ui_style` is the chosen style's `panels.css` text with its name, which every surface of a page draws its look from. A record written before the setting has none, and a surface then shows its structure only.
export type StoredUiStyle = { name: string; panels: string };
// `cmdline_position` is the setting of that name, here so the command line page reads its place with its look, before it draws. A record without it reads as `style`.
export type StoredTheme = { dark: RoleColors; light: RoleColors; font?: Record<`--desertfox-font-${string}`, string>; ui_style?: StoredUiStyle; cmdline_position?: string };

// Dark is the base block and light sits under the system's light scheme. A value that is not a string is skipped, because the stored
// value can come from a hand-edited local theme. `selector` is the inner element of the surface: a block on the host would lose to the hex blocks that pages still declare there.
export function theme_css(theme: StoredTheme, selector: string): string {
  const block = (colors: RoleColors) => ROLES.filter((role) => typeof colors?.[role] === "string").map((role) => `${token_name(role)}: ${colors[role]};`).join(" ");
  const base = [block(theme.dark), ...Object.entries(theme.font ?? {}).map(([name, value]) => `${name}: ${value};`)].filter(Boolean).join(" ");
  return `${selector} { ${base} }\n@media (prefers-color-scheme: light) { ${selector} { ${block(theme.light)} } }`;
}

// How long a surface or page stays hidden (a page transparent) for its first reads. A hung read must not hide it for good. A read that returns later still applies.
export const FIRST_READ_DEADLINE_MS = 1000;

// DesertFox's own pages declare --desertfox-font and --desertfox-radius on :root for the page, and a custom property inherits into a shadow root that `all: initial` does not reset. A panel host resets both to the guaranteed-invalid value, so each panel takes its own var() fallback, on every page. The theme and user sheets sit on the panel's own class and still win.
export const PANEL_HOST_TOKEN_RESET = "--desertfox-font: initial; --desertfox-radius: initial;";

// A page stays transparent until every read its entry point started has returned or the deadline has passed, so no default color or missing user
// rule shows first. Without storage nothing returns, so nothing is held. Each call returns that read's one-shot release.
let page_reads_pending = 0;
let page_deadline: ReturnType<typeof setTimeout> | undefined;
function show_page(): void {
  clearTimeout(page_deadline);
  page_deadline = undefined;
  document.documentElement.style.opacity = "";
}
function hold_page_for_first_read(): () => void {
  if (typeof browser === "undefined") return () => {};
  // Opacity, not visibility: Firefox does not focus a visibility-hidden input, and nothing focuses it again at the reveal.
  document.documentElement.style.opacity = "0";
  page_deadline ??= setTimeout(show_page, FIRST_READ_DEADLINE_MS);
  page_reads_pending++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--page_reads_pending === 0) show_page();
  };
}

// A page that is not a shadow root. The sheet goes at the end of the head, so it follows the built-in styles.
export function follow_theme(selector: string): HTMLStyleElement {
  const sheet = document.createElement("style");
  document.head.append(sheet);
  const release = hold_page_for_first_read();
  watch_stored<StoredTheme>(THEME_STORAGE_KEY, (theme) => {
    sheet.textContent = theme ? theme_css(theme, selector) : "";
    release();
  });
  return sheet;
}

// The user's own CSS on a page that is not a shadow root. Call it after `follow_theme`, so the user rules follow the theme sheet and win.
export function follow_user_css(): HTMLStyleElement {
  const sheet = document.createElement("style");
  document.head.append(sheet);
  const release = hold_page_for_first_read();
  watch_stored<string>(USER_CSS_STORAGE_KEY, (css) => {
    sheet.textContent = css ?? "";
    release();
  });
  return sheet;
}

// Links one file of the chosen ui style, named by the stored record. The link goes before the theme sheet, so the theme still wins at equal
// specificity. The page stays transparent until the file loads or fails, so it never shows a frame without its look. `live` false links once, so
// a page that is open keeps its style until it is opened again. `on_switch` runs once the new file has replaced a loaded one, so a page can redo what depends on the look.
export function follow_ui_style_file(file: "cmdline.css" | "pages.css", live: boolean, theme_sheet: HTMLStyleElement, on_switch?: () => void): void {
  const release = hold_page_for_first_read();
  const page = document;
  // `active` is the loaded sheet. `pending` is a switch still loading, which a failed load drops and leaves `active` as it was.
  let active: HTMLLinkElement | undefined;
  let pending: HTMLLinkElement | undefined;
  watch_stored<StoredTheme>(THEME_STORAGE_KEY, (theme) => {
    const folder = file === "cmdline.css" ? cmdline_style_folder(theme?.ui_style?.name) : pages_style_folder(theme?.ui_style?.name);
    const href = `ui_styles/${folder}/${file}`;
    if ((active || pending) && !live) return;
    if (pending?.getAttribute("href") === href) return;
    pending?.remove();
    pending = undefined;
    if (active?.getAttribute("href") === href) return;
    const next = page.createElement("link");
    next.rel = "stylesheet";
    next.setAttribute("href", href);
    next.onload = () => {
      if (pending !== next) return;
      const switched = active !== undefined;
      active?.remove();
      active = next;
      pending = undefined;
      release();
      if (switched) on_switch?.();
    };
    next.onerror = () => {
      if (pending === next) {
        next.remove();
        pending = undefined;
      }
      release();
    };
    pending = next;
    theme_sheet.before(next);
  });
}

// Home, New Tab, Commands and Settings link the pages layer of the chosen style, or Reticle's when the style has none. A change of style swaps it on the open page.
export const follow_ui_style_pages = (theme_sheet: HTMLStyleElement, on_switch?: () => void): void => follow_ui_style_file("pages.css", true, theme_sheet, on_switch);
