// The default j and k move a site's own dropdown when a list item holds the focus.

import assert from "node:assert/strict";
import { test } from "node:test";
import "../src/background/command_modules.ts";
import { compile_config } from "../src/background/compile.ts";
import { empty_config } from "../src/shared/config/config_load.ts";
import { DEFAULT_KEYMAP } from "../src/shared/keys/default_keymap.ts";
import { registry } from "../src/shared/registry/builtin.ts";
import type { TreeBranch, TreeLeaf, TreeNode } from "../src/shared/prefix_tree.ts";

const compiled = compile_config({ config: empty_config(), default_keymap: DEFAULT_KEYMAP, get_command: (id) => registry.get(id), enum_sources: {} });
const leaf_of = (mode: "normal", key: string) => compiled.compiled.modes[mode]!.children[key] as TreeLeaf;
const leaf_at = (mode: "normal", keys: string[]) => keys.reduce<TreeBranch>((node, key) => node.children[key] as TreeBranch, compiled.compiled.modes[mode]!) as unknown as TreeLeaf;
const sent = (leaf: TreeLeaf) => [leaf.steps[0]!.invocation.id, leaf.steps[0]!.invocation.args?.key, leaf.steps[0]!.invocation.args?.key_code];

test("the default keymap compiles without a warning about the list keys", () => {
  assert.deepEqual(compiled.warnings.filter((warning) => /"(j|k)"/.test(warning)), []);
});

test("normal mode: gg and G send Home and End when a list item has the focus, and fall back to the scroll", () => {
  for (const [key, sent_key, percent] of [[["g", "g"], "Home", 0], [["G"], "End", 100]] as const) {
    const leaf = leaf_at("normal", [...key]);
    assert.equal(sent(leaf)[1], sent_key);
    assert.match(leaf.when_present ?? "", /role=option.*role=menuitem.*role=listbox.*role=menu/);
    assert.deepEqual([leaf.otherwise?.steps[0]?.invocation.id, leaf.otherwise?.steps[0]?.invocation.args], ["scroll.to", { axis: "y", percent }]);
  }
});

test("normal mode: j and k send an arrow when a list item has the focus, and fall back to the scroll", () => {
  for (const [key, arrow, count] of [["j", "ArrowDown", 10], ["k", "ArrowUp", -10]] as const) {
    const leaf = leaf_of("normal", key);
    assert.equal(sent(leaf)[1], arrow);
    assert.match(leaf.when_present ?? "", /role=option.*role=menuitem.*role=listbox.*role=menu/);
    assert.deepEqual([leaf.otherwise?.steps[0]?.invocation.id, leaf.otherwise?.steps[0]?.invocation.args], ["scroll.lines", { count }]);
  }
});

test("normal mode: the window group is on W, and w, a bare W and wd are unbound", () => {
  const children = compiled.compiled.modes["normal"]!.children;
  assert.equal(children["w"], undefined);
  assert.equal((children["W"] as TreeNode).kind, "branch");
  assert.equal(leaf_at("normal", ["W", "w"]).steps[0]!.invocation.id, "window.new");
});
