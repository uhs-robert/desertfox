import assert from "node:assert/strict";
import { test } from "node:test";
import "../src/background/command_modules.ts";
import { compile_config } from "../src/background/compile.ts";
import { DEFAULT_SITE_ROWS } from "../src/background/default_site_rows.ts";
import { empty_config } from "../src/shared/config/config_load.ts";
import { DEFAULT_KEYMAP } from "../src/shared/keys/default_keymap.ts";
import { registry } from "../src/shared/registry/builtin.ts";
import { resolve_which_key_border, STYLE_BORDERS, WHICH_KEY_BORDER_VALUES, WHICH_KEY_SHAPES } from "../src/shared/ui_style_borders.ts";
import { SETTINGS_TABLE } from "../src/shared/settings_table.ts";
import { UI_STYLE_NAMES } from "../src/shared/ui_style_names.ts";

test("every built-in style declares one shape, and the setting offers `style` and the three shapes", () => {
  assert.deepEqual(Object.keys(STYLE_BORDERS).sort(), [...UI_STYLE_NAMES].sort());
  for (const shape of Object.values(STYLE_BORDERS)) assert.ok(WHICH_KEY_SHAPES.includes(shape));
  assert.deepEqual(WHICH_KEY_BORDER_VALUES, ["style", "square", "round", "chamfer"]);
  assert.deepEqual((SETTINGS_TABLE.which_key_border as { values: readonly string[] }).values, WHICH_KEY_BORDER_VALUES);
});

test("`style` takes the style's shape: square for the three older styles and round for modern", () => {
  for (const name of ["reticle", "neovim", "terminal"]) assert.equal(resolve_which_key_border("style", name), "square", name);
  assert.equal(resolve_which_key_border("style", "modern"), "round");
  assert.equal(resolve_which_key_border(undefined, "modern"), "round");
});

test("a named shape wins for every style, modern included", () => {
  for (const name of UI_STYLE_NAMES) for (const shape of WHICH_KEY_SHAPES) assert.equal(resolve_which_key_border(shape, name), shape, `${name} ${shape}`);
});

test("stored values are foreign input: an unknown shape follows the style like the default, and an unknown style reads as square", () => {
  assert.equal(resolve_which_key_border("wavy", "modern"), "round");
  assert.equal(resolve_which_key_border("style", "constructor"), "square");
  assert.equal(resolve_which_key_border("style", "__proto__"), "square");
  assert.equal(resolve_which_key_border("style", undefined), "square");
  assert.equal(resolve_which_key_border("wavy", "reticle"), "square");
});

test("the compiled keymap carries the resolved shape, so a module of any level reads a shape it knows", () => {
  const shape_of = (settings: object) => compile_config({ config: { ...empty_config(), settings: settings as never }, default_keymap: DEFAULT_KEYMAP, default_site_rows: DEFAULT_SITE_ROWS, get_command: (id) => registry.get(id), enum_sources: {} }).compiled.which_key_border;
  assert.equal(shape_of({}), "square");
  assert.equal(shape_of({ ui_style: "modern" }), "round");
  assert.equal(shape_of({ ui_style: "modern", which_key_border: "square" }), "square");
  assert.equal(shape_of({ ui_style: "modern", which_key_border: "chamfer" }), "chamfer");
  assert.equal(shape_of({ ui_style: "terminal", which_key_border: "style" }), "square");
  assert.equal(shape_of({ ui_style: "reticle" }), "square");
});

test("with which_key_border left at `style`, the shape follows a change of ui_style", () => {
  const shape_of = (ui_style: string) => compile_config({ config: { ...empty_config(), settings: { ui_style, which_key_border: "style" } as never }, default_keymap: DEFAULT_KEYMAP, default_site_rows: DEFAULT_SITE_ROWS, get_command: (id) => registry.get(id), enum_sources: {} }).compiled.which_key_border;
  assert.deepEqual(["modern", "terminal", "modern", "neovim"].map(shape_of), ["round", "square", "round", "square"]);
});
