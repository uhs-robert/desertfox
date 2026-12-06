// The built-in UI styles, the one list the `ui_style` setting, the browser module and the page loader share. A test ties it to the folders under `src/ui_styles/`.

export const UI_STYLE_NAMES = ["reticle", "neovim", "terminal", "modern"] as const;
export type UiStyleName = (typeof UI_STYLE_NAMES)[number];

// The styles whose folder holds a `pages.css`. A page of any other style links the Reticle layer.
export const UI_STYLES_WITH_PAGES: readonly UiStyleName[] = ["reticle", "neovim", "terminal", "modern"];

export const DEFAULT_UI_STYLE: UiStyleName = "reticle";

// The one style every reader falls back to when the stored record names none, the name is unknown or its file cannot be read: the record, the command line, the pages and the browser module. It is the default and always packaged.
export const FALLBACK_UI_STYLE: UiStyleName = DEFAULT_UI_STYLE;

// The folder the command line page takes its look from. A name that is not on the list reads as the fallback, so a stored record can never send the page to a path that is not packaged.
export const cmdline_style_folder = (name: unknown): UiStyleName => UI_STYLE_NAMES.find((known) => known === name) ?? FALLBACK_UI_STYLE;

// The folder Home, New Tab, Commands and Settings take their look from: the style's own when it has a pages layer, else Reticle's.
export const pages_style_folder = (name: unknown): UiStyleName => UI_STYLES_WITH_PAGES.find((known) => known === name) ?? FALLBACK_UI_STYLE;
