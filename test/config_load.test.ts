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

// `sticky` was a field of a site mode before the option was removed. An older save may still hold it, true or false.
const STICKY_RULES = [
  { site: "https://off.test/*", off: true },
  { site: "https://pass.test/*", pass: "j" },
  { site: "https://mode.test/*", modes: { pick: { label: "PICK", sticky: true, bind: { a: "tab.next" } }, other: { label: "OTHER", sticky: false, bind: { b: "tab.next" } } } },
];
const SAVED_RULES = [STICKY_RULES[0], STICKY_RULES[1], { site: "https://mode.test/*", modes: { pick: { label: "PICK", bind: { a: "tab.next" } }, other: { label: "OTHER", bind: { b: "tab.next" } } } }];

test("a stored edit layer with a sticky site mode keeps every rule, without the field", () => {
  assert.deepEqual(checked_edit_layer({ site_rules: STICKY_RULES }), { site_rules: SAVED_RULES });
});

test("a built files config with a sticky site mode keeps every rule, with no warning", () => {
  const loaded = pick_config({ format_version: CONFIG_FORMAT_VERSION, settings: { site_rules: STICKY_RULES } });
  assert.deepEqual(loaded.config.settings.site_rules, SAVED_RULES);
  assert.deepEqual(loaded.warnings, []);
});

test("build-config reads a settings file with a sticky site mode without a problem", () => {
  const problems: string[] = [];
  const merged = merge_layers({ settings: [{ file: "settings.toml", data: { site_rules: STICKY_RULES } }] }, problems);
  assert.deepEqual(problems, []);
  assert.deepEqual(merged.settings.site_rules, SAVED_RULES);
});

test("a newly set list with a sticky site mode, or another unknown mode field, stays an error", () => {
  assert.equal(SETTING_SPECS.site_rules.check(STICKY_RULES), false);
  assert.equal(SETTING_SPECS.site_rules.check([{ site: "https://a.test/*", modes: { pick: { label: "P", bogus: true, bind: { a: "tab.next" } } } }]), false);
  assert.deepEqual(checked_edit_layer({ site_rules: [{ site: "https://a.test/*", modes: { pick: { label: "P", bogus: true, bind: { a: "tab.next" } } } }] }), {});
});
