import assert from "node:assert/strict";
import { test } from "node:test";
import { STYLE as PANEL_STRUCTURE } from "../../src/shared/whichkey/style.ts";
import { NEOVIM_PANELS } from "../support/ui_style_files.ts";

const PANEL_STYLE = PANEL_STRUCTURE + NEOVIM_PANELS;
const TOAST_STYLE = NEOVIM_PANELS;
const MODE_STYLE = NEOVIM_PANELS;

const THEME_DECLARATION = /--desertfox-(bg|fg|font|radius)\s*:/;

for (const [surface, style] of [["panel", PANEL_STYLE], ["toast", TOAST_STYLE], ["mode badge", MODE_STYLE]] as const) {
  test(`the ${surface} declares no theme variable, so a value set on the page or host reaches it`, () => {
    assert.doesNotMatch(style, THEME_DECLARATION);
    assert.match(style, /var\(--desertfox-bg-core, #(222|0c0e13)\)/);
    assert.match(style, /var\(--desertfox-radius, 6px\)|--bg: var/);
  });
}

test("the panel reads its colors through aliases that carry the fallbacks", () => {
  assert.match(PANEL_STYLE, /--bg: var\(--desertfox-bg-core, #(222|0c0e13)\)/);
  assert.match(PANEL_STYLE, /--fg: var\(--desertfox-fg-core, #(eee|f5f5dc)\)/);
  assert.doesNotMatch(PANEL_STYLE.replace(/--(bg|fg): var\([^)]*\)/g, ""), /var\(--desertfox-(bg|fg)\)/);
});

test("the title sits in the flow so it widens the panel, and the chip is capped below the panel cap", () => {
  assert.doesNotMatch(PANEL_STYLE.match(/\.title \{[^}]*\}/)![0], /position: absolute/);
  assert.match(PANEL_STYLE, /\.chip \{[^}]*max-width: calc\(100vw - 64px\)[^}]*text-overflow: ellipsis/);
});
