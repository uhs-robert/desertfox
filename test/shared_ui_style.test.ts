import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { test } from "node:test";
import { DEFAULT_SETTINGS } from "../src/shared/config.ts";
import { SETTING_SPECS } from "../src/shared/settings_schema.ts";
import { SETTINGS_TABLE } from "../src/shared/settings_table.ts";
import { UI_STYLE_NAMES, UI_STYLES_WITH_PAGES } from "../src/shared/ui_style_names.ts";

const STYLE_FOLDERS = readdirSync(new URL("../src/ui_styles/", import.meta.url), { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name);

test("the ui_style values are the style folders", () => {
  assert.deepEqual([...UI_STYLE_NAMES].sort(), STYLE_FOLDERS.sort());
  assert.deepEqual([...SETTINGS_TABLE.ui_style.values].sort(), STYLE_FOLDERS.sort());
});

test("every style with a pages layer has the file", () => {
  for (const name of UI_STYLES_WITH_PAGES) {
    assert.ok(readdirSync(new URL(`../src/ui_styles/${name}/`, import.meta.url)).includes("pages.css"), name);
  }
});

test("ui_style takes a style name and nothing else", () => {
  const check = SETTING_SPECS.ui_style.check;
  for (const name of UI_STYLE_NAMES) assert.equal(check(name), true, name);
  assert.equal(check("quickshell"), false);
  assert.equal(check(""), false);
  assert.equal(check(3), false);
  assert.ok(check(DEFAULT_SETTINGS.ui_style));
});
