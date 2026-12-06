import assert from "node:assert/strict";
import { test } from "node:test";
import { CMDLINE_POSITIONS, PLACEMENTS, resolve_placement, STYLE_PLACEMENTS } from "../src/shared/ui_style_placement.ts";
import { UI_STYLE_NAMES } from "../src/shared/ui_style_names.ts";

test("every style with a default place is a built-in style, and its place is one of the three", () => {
  for (const [name, placement] of Object.entries(STYLE_PLACEMENTS)) {
    assert.ok((UI_STYLE_NAMES as readonly string[]).includes(name), name);
    assert.ok(PLACEMENTS.includes(placement), `${name}: ${placement}`);
  }
});

test("the setting offers `style` and the three places", () => {
  assert.deepEqual(CMDLINE_POSITIONS, ["style", "bottom", "top", "center"]);
});

test("the setting wins over the style, `style` takes the style's place, and anything else reads as the bottom", (t) => {
  STYLE_PLACEMENTS.neovim = "top";
  t.after(() => void delete STYLE_PLACEMENTS.neovim);
  assert.equal(resolve_placement("center", "neovim"), "center");
  assert.equal(resolve_placement("style", "neovim"), "top");
  assert.equal(resolve_placement(undefined, "neovim"), "top");
  assert.equal(resolve_placement("style", "reticle"), "bottom");
  assert.equal(resolve_placement(undefined, undefined), "bottom");
  // Stored values are foreign input: a name on the object's prototype is no style.
  assert.equal(resolve_placement("left", "constructor"), "bottom");
  assert.equal(resolve_placement("style", "__proto__"), "bottom");
});
