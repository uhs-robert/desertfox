import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { cmdline_style_folder, FALLBACK_UI_STYLE, pages_style_folder, DEFAULT_UI_STYLE, UI_STYLE_NAMES, UI_STYLES_WITH_PAGES } from "../src/shared/ui_style_names.ts";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("a style with a pages layer links its own, and any other name links the Reticle layer", () => {
  for (const name of UI_STYLES_WITH_PAGES) assert.equal(pages_style_folder(name), name);
  for (const name of ["quickshell", "../reticle", "", undefined, 4, null]) assert.equal(pages_style_folder(name), "reticle", String(name));
});

test("a missing or unknown style name falls back to the default style for the command line and the pages alike", () => {
  assert.equal(FALLBACK_UI_STYLE, DEFAULT_UI_STYLE);
  for (const name of ["quickshell", "../reticle", "", undefined, 4, null]) {
    assert.equal(cmdline_style_folder(name), FALLBACK_UI_STYLE, String(name));
    assert.equal(pages_style_folder(name), FALLBACK_UI_STYLE, String(name));
  }
});

test("every built-in style has a pages layer today, so the fallback serves only a style that is added without one", () => {
  assert.deepEqual([...UI_STYLES_WITH_PAGES].sort(), [...UI_STYLE_NAMES].sort());
});

test("Home, New Tab, Commands and Settings follow the chosen pages layer before the theme sheet", () => {
  for (const file of ["src/help/main.ts", "src/newtab/main.ts"]) assert.match(read(file), /follow_ui_style_pages\(follow_theme\(/, file);
});

test("the toolbar popup links the Reticle layer itself and never follows the chosen style", () => {
  assert.match(read("src/popup/popup.html"), /<link rel="stylesheet" href="ui_styles\/reticle\/pages\.css">/);
  assert.doesNotMatch(read("src/popup/main.ts"), /follow_ui_style/);
});

test("the neovim pages layer holds no Reticle token and no animation", () => {
  const css = read("src/ui_styles/neovim/pages.css");
  assert.doesNotMatch(css, /--reticle-|@keyframes|@font-face|@property|animation:/);
});

test("the Commands cards carry the group number the neovim layer colors by", () => {
  assert.match(read("src/help/commands_view.ts"), /setAttribute\("data-accent"/);
  assert.match(read("src/ui_styles/neovim/pages.css"), /\[data-accent="4"\]/);
});
