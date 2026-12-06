import assert from "node:assert/strict";
import { test } from "node:test";
import { MODULE_FEATURES, MODULE_LEVEL, MODULE_LEVELS, NEEDED_MODULE_LEVEL } from "../../src/shared/browser_module_levels.ts";

test("the level counts the lines of MODULE_LEVELS, one line of text each", () => {
  assert.equal(MODULE_LEVEL, MODULE_LEVELS.length);
  assert.ok(MODULE_LEVEL >= 1);
  for (const line of MODULE_LEVELS) assert.match(line, /^[^\n]+$/);
});

test("each feature has one part and a minimum level from 1 up to MODULE_LEVEL", () => {
  const features = Object.values(MODULE_FEATURES).flatMap((row) => Object.entries(row));
  assert.equal(new Set(features.map(([feature]) => feature)).size, features.length, "a feature in two parts");
  for (const [feature, minimum] of features) assert.ok(Number.isInteger(minimum) && minimum >= 1 && minimum <= MODULE_LEVEL, feature);
});

test("the needed level is the highest minimum of any feature, at most the module level", () => {
  const minimums = Object.values(MODULE_FEATURES).flatMap((row) => Object.values(row));
  assert.equal(NEEDED_MODULE_LEVEL, Math.max(...minimums));
  assert.ok(NEEDED_MODULE_LEVEL <= MODULE_LEVEL);
});

test("each feature above level 1 has its minimum at the line of MODULE_LEVELS that says it", () => {
  assert.equal(MODULE_FEATURES.sidebar.strip_range_rows, 3);
  assert.match(MODULE_LEVELS[MODULE_FEATURES.sidebar.strip_range_rows - 1]!, /range table may hold 64 rows/);
  assert.equal(MODULE_FEATURES.whichkey.which_key_ui_style, 5);
  assert.match(MODULE_LEVELS[MODULE_FEATURES.whichkey.which_key_ui_style - 1]!, /ui_styles/);
  assert.equal(MODULE_FEATURES.whichkey.which_key_ui_style_terminal, 10);
  assert.match(MODULE_LEVELS[MODULE_FEATURES.whichkey.which_key_ui_style_terminal - 1]!, /terminal look/);
  assert.equal(MODULE_FEATURES.whichkey.which_key_ui_style_modern, 11);
  assert.match(MODULE_LEVELS[MODULE_FEATURES.whichkey.which_key_ui_style_modern - 1]!, /modern look/);
});
