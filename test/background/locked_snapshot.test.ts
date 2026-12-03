import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { BROWSER_MODULE_PROTOCOL_VERSION, snapshot_cap, validate_snapshot } from "../../src/shared/browser_module_protocol.ts";
import { BUILT_IN_THEME_NAMES } from "../../src/shared/theme_names.ts";
import { load_theme } from "../../src/shared/theme/load.ts";
import { UI_STYLE_NAMES } from "../../src/shared/ui_style_names.ts";

// A locked page reads the stored theme through the module's snapshot, so the style text travels with it and must fit the 16 KB cap.
test("the theme record with each style and each built-in theme fits the snapshot cap and passes its check", () => {
  for (const style of UI_STYLE_NAMES) {
    const file = new URL(`../../src/ui_styles/${style}/panels.css`, import.meta.url);
    if (!existsSync(file)) continue;
    const panels = readFileSync(file, "utf8");
    for (const name of BUILT_IN_THEME_NAMES) {
      for (const intensity of [1, 3, 5] as const) {
        const theme = load_theme(name, intensity)!;
        const value = { dark: theme.dark, light: theme.light, ui_style: { name: style, panels } };
        const checked = validate_snapshot("theme", { v: BROWSER_MODULE_PROTOCOL_VERSION, value });
        assert.equal(checked.ok, true, `${style} with ${name}: ${checked.ok ? "" : checked.problem}`);
      }
    }
  }
});

test("a panels text of 9 KB still fits with the largest built-in theme, so a style has that much room", () => {
  const room = 9 * 1024;
  const largest = Math.max(...BUILT_IN_THEME_NAMES.map((name) => JSON.stringify({ v: BROWSER_MODULE_PROTOCOL_VERSION, value: { dark: load_theme(name, 3)!.dark, light: load_theme(name, 3)!.light, ui_style: { name: "neovim", panels: "x".repeat(room) } } }).length));
  assert.ok(largest < snapshot_cap("theme"), `${largest} of ${snapshot_cap("theme")}`);
});
