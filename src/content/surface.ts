// A closed shadow root on the page for one small surface. A surface style must not declare --desertfox-bg-core, -fg-core,
// -font or -radius: a declaration shadows a value the page or host sets. Write each default as a var() fallback.

import { LAYER_ATTRIBUTE } from "../shared/layers.ts";
import { FIRST_READ_DEADLINE_MS, PANEL_HOST_TOKEN_RESET, theme_css, THEME_STORAGE_KEY, USER_CSS_STORAGE_KEY } from "../shared/theme/apply.ts";
import { watch_stored } from "../shared/storage_watch.ts";
import { load_style_fonts } from "./panel_fonts.ts";
import { show_on_top } from "./top_layer.ts";
import type { StoredTheme } from "../shared/theme/apply.ts";

// Each surface holds, after its built-in structure, the ui style sheet (the look), a theme sheet and then a user CSS sheet, so user CSS wins and the theme's tokens beat any default the look sets. Every surface of the
// bundle shares one storage read and one change listener, which the first surface starts. Only surfaces whose host is on the
// page are followed: a host that left the page (the hint view builds a new one for each run) is dropped at the next surface
// created or storage change, and `mount_surface` follows it again with the latest values.
type Sheets = { selector: string; host: HTMLElement; look: HTMLStyleElement; theme: HTMLStyleElement; user: HTMLStyleElement };
const surfaces = new Set<Sheets>();
const sheets_of_host = new WeakMap<HTMLElement, Sheets>();
let theme: StoredTheme | undefined;
let user_css = "";
let watching = false;
// Each surface is hidden until the first reads return and the style's fonts are in the page's font set, or the deadline passes, so the var() fallbacks and the fallback face never show and a hung read cannot
// hide a surface for good. The content script has no synchronous storage. A read that returns after the deadline still applies.
let first_reads_pending = 3;
let waiting_for_reads = true;
// The first font load that counts is the one of the latest record, so a style change while it is pending moves the gate to the new style's faces.
let fonts_gate_open = false;
let latest_font_load = 0;

const reveal = (host: HTMLElement) => { host.style.visibility = ""; };

function stop_waiting(): void {
  waiting_for_reads = false;
  surfaces.forEach((sheets) => reveal(sheets.host));
}

function first_read_done(): void {
  if (--first_reads_pending === 0) stop_waiting();
}

// The look and the theme arrive in one record, so a surface never shows a new theme with an old look.
const fill_theme = (sheets: Sheets) => {
  sheets.look.textContent = theme?.ui_style?.panels ?? "";
  sheets.theme.textContent = theme ? theme_css(theme, sheets.selector) : "";
};

function drop_hidden_surfaces(): void {
  for (const sheets of surfaces) if (!sheets.host.isConnected) surfaces.delete(sheets);
}

function watch_once(): void {
  if (watching) return;
  watching = true;
  if (typeof browser === "undefined") stop_waiting();
  else setTimeout(stop_waiting, FIRST_READ_DEADLINE_MS);
  let theme_read = false;
  let user_css_read = false;
  watch_stored<StoredTheme>(THEME_STORAGE_KEY, (value) => {
    theme = value;
    const fonts = load_style_fonts(theme?.ui_style?.name);
    const this_load = ++latest_font_load;
    if (!theme_read) { theme_read = true; first_read_done(); }
    if (!fonts_gate_open) {
      void fonts.then(() => {
        if (this_load !== latest_font_load || fonts_gate_open) return;
        fonts_gate_open = true;
        first_read_done();
      });
    }
    drop_hidden_surfaces();
    surfaces.forEach(fill_theme);
  });
  watch_stored<string>(USER_CSS_STORAGE_KEY, (value) => {
    user_css = value ?? "";
    if (!user_css_read) { user_css_read = true; first_read_done(); }
    drop_hidden_surfaces();
    for (const sheets of surfaces) sheets.user.textContent = user_css;
  });
}

// The reads start when the bundle loads, so they are done before the first panel draws. A page with no `browser` (a unit test) waits for its first surface.
if (typeof browser !== "undefined") watch_once();

export function create_surface(class_name: string, style: string, layer: number): { host: HTMLElement; text: HTMLElement } {
  const host = document.createElement("div");
  host.setAttribute("popover", "manual");
  host.setAttribute(LAYER_ATTRIBUTE, String(layer));
  host.style.cssText = `all: initial; ${PANEL_HOST_TOKEN_RESET} position: fixed; z-index: ${layer};`;
  const root = host.attachShadow({ mode: "closed" });
  const style_element = document.createElement("style");
  style_element.textContent = style;
  const text = document.createElement("div");
  text.className = class_name;
  drop_hidden_surfaces();
  const sheets: Sheets = { selector: `.${class_name}`, host, look: document.createElement("style"), theme: document.createElement("style"), user: document.createElement("style") };
  fill_theme(sheets);
  sheets.user.textContent = user_css;
  surfaces.add(sheets);
  sheets_of_host.set(host, sheets);
  watch_once();
  if (waiting_for_reads) host.style.visibility = "hidden";
  root.append(style_element, sheets.look, sheets.theme, sheets.user, text);
  return { host, text };
}

// Mounts a surface in the top layer, above any modal dialog or popover (see `show_on_top`).
export function mount_surface(host: HTMLElement): void {
  const sheets = sheets_of_host.get(host);
  if (sheets && !surfaces.has(sheets)) {
    surfaces.add(sheets);
    fill_theme(sheets);
    sheets.user.textContent = user_css;
    if (!waiting_for_reads) reveal(host);
  }
  show_on_top(host);
}
