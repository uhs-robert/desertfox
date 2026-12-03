// The text of a built-in ui style's files, for the tests that check the look a style gives a surface.

import { readFileSync } from "node:fs";

export const ui_style_file = (style: string, file: "panels.css" | "cmdline.css"): string => readFileSync(new URL(`../../src/ui_styles/${style}/${file}`, import.meta.url), "utf8");

export const NEOVIM_PANELS = ui_style_file("neovim", "panels.css");
export const NEOVIM_CMDLINE = ui_style_file("neovim", "cmdline.css");
