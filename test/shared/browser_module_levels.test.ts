import assert from "node:assert/strict";
import { test } from "node:test";
import { UI_STYLE_MODULE_LEVEL } from "../../src/shared/browser_module_protocol.ts";
import { MODULE_FEATURES, MODULE_LEVEL, MODULE_LEVELS } from "../../src/shared/browser_module_levels.ts";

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

test("the ui style level names the line that says the which-key panel reads the packaged look", () => {
  assert.ok(UI_STYLE_MODULE_LEVEL <= MODULE_LEVEL);
  assert.match(MODULE_LEVELS[UI_STYLE_MODULE_LEVEL - 1]!, /ui_styles/);
});
