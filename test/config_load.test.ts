import assert from "node:assert/strict";
import { test } from "node:test";
import { CONFIG_FORMAT_VERSION } from "../src/shared/config.ts";
import { checked_edit_layer, pick_config } from "../src/shared/config/config_load.ts";
import { merge_layers } from "../src/shared/config_build/merge.ts";
import { SETTING_SPECS } from "../src/shared/settings_schema.ts";

// "arrow" was a built-in site row name before the arrow mode was removed. An older save may still list it.
const OLD_LIST = ["arrow", "sheets"];

test("a stored edit layer with the removed arrow row keeps the other rows off, with no warning", () => {
  assert.deepEqual(checked_edit_layer({ default_site_rows_off: OLD_LIST }), { default_site_rows_off: ["sheets"] });
});

test("a built files config with the removed arrow row keeps the other rows off, with no warning", () => {
  const loaded = pick_config({ format_version: CONFIG_FORMAT_VERSION, settings: { default_site_rows_off: OLD_LIST } });
  assert.deepEqual(loaded.config.settings.default_site_rows_off, ["sheets"]);
  assert.deepEqual(loaded.warnings, []);
});

test("build-config reads a settings file with the removed arrow row without a problem", () => {
  const problems: string[] = [];
  const merged = merge_layers({ settings: [{ file: "settings.toml", data: { default_site_rows_off: OLD_LIST } }] }, problems);
  assert.deepEqual(problems, []);
  assert.deepEqual(merged.settings.default_site_rows_off, ["sheets"]);
});

test("a newly set list that names arrow stays an error", () => {
  assert.equal(SETTING_SPECS.default_site_rows_off.check(OLD_LIST), false);
});
