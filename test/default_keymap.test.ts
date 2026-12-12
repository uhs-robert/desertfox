// The default j and k move a site's own dropdown when a list item holds the focus.

import assert from "node:assert/strict";
import { test } from "node:test";
import "../src/background/command_modules.ts";
import { compile_config } from "../src/background/compile.ts";
import { empty_config } from "../src/shared/config/config_load.ts";
import { DEFAULT_KEYMAP } from "../src/shared/keys/default_keymap.ts";
import { registry } from "../src/shared/registry/builtin.ts";
import { send_key, type SendKeyArgs } from "../src/content/lib/send_key.ts";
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

test("normal mode: j and k send their arrow keydown to the focused list item, where the site's own script moves the selection", () => {
  for (const [key, arrow, key_code] of [["j", "ArrowDown", 40], ["k", "ArrowUp", 38]] as const) {
    const invocation = leaf_of("normal", key).steps[0]!.invocation;
    assert.equal(invocation.id, "page.send_key");
    const log: string[] = [];
    const menu_item = { dispatchEvent: (event: Event) => (log.push(`${event.type} ${(event as unknown as KeyboardEvent).key} ${(event as unknown as KeyboardEvent).keyCode}`), true) } as unknown as EventTarget;
    const doc = { querySelector: () => null, activeElement: menu_item };
    send_key(doc, invocation.args as unknown as SendKeyArgs, (type, init) => ({ type, key: init.key, keyCode: init.keyCode }) as unknown as Event);
    assert.deepEqual(log, [`keydown ${arrow} ${key_code}`, `keyup ${arrow} ${key_code}`], key);
  }
});

test("normal mode: the window group is on W and the workspace group on w, with no leaf on a bare W or w", () => {
  const children = compiled.compiled.modes["normal"]!.children;
  assert.equal((children["w"] as TreeNode).kind, "branch");
  assert.equal((children["W"] as TreeNode).kind, "branch");
  assert.equal(leaf_at("normal", ["W", "w"]).steps[0]!.invocation.id, "window.new");
});

test("normal mode: WW opens a window at a typed URL, and Wo, wo, tgo and eo keep only this window, workspace, tab group or pane", () => {
  assert.deepEqual(leaf_at("normal", ["W", "W"]).steps[0]!.invocation, { id: "window.new", prompt: { param: "url" } });
  for (const [keys, id] of [[["W", "o"], "window.close_others"], [["w", "o"], "workspace.close_others"], [["t", "g", "o"], "tabgroup.close_others"], [["e", "o"], "pane.close_other"]] as const) assert.equal(leaf_at("normal", [...keys]).steps[0]!.invocation.id, id, keys.join(""));
});

test("normal mode: ww is the workspace picker, w1 to w9 are slots, and wn, wr and wx are the other workspace keys", () => {
  assert.equal(leaf_at("normal", ["w", "w"]).steps[0]!.invocation.id, "workspace.open");
  for (let slot = 1; slot <= 9; slot += 1) assert.deepEqual(leaf_at("normal", ["w", String(slot)]).steps[0]!.invocation, { id: "workspace.slot", args: { slot } });
  assert.deepEqual(leaf_at("normal", ["w", "n"]).steps[0]!.invocation, { id: "workspace.new", prompt: { param: "name" } });
  assert.deepEqual(leaf_at("normal", ["w", "m"]).steps.map(({ invocation: { id, args, prompt } }) => [id, args?.["action"], prompt]), [["tab.act", "workspace", { param: "workspace" }]]);
  assert.deepEqual(leaf_at("normal", ["t", "g", "w"]).steps[0]!.invocation, { id: "tabgroup.workspace", prompt: { param: "workspace" } });
  assert.equal((compiled.compiled.modes["normal"]!.children["t"] as TreeBranch).children["w"], undefined, "tw is bound");
  assert.equal(leaf_at("normal", ["w", "r"]).steps[0]!.invocation.id, "workspace.rename");
  assert.equal(leaf_at("normal", ["w", "x"]).steps[0]!.invocation.id, "workspace.close");
});

test("normal mode: 0 and ^ scroll fully left, as the counterpart to $", () => {
  for (const key of ["0", "^"]) {
    const invocation = leaf_of("normal", key).steps[0]!.invocation;
    assert.deepEqual([invocation.id, invocation.args], ["scroll.to", { axis: "x", percent: 0 }], key);
  }
});

test("the vim section binds the word search keys to vim.search", () => {
  const vim = compiled.compiled.modes["vim" as "normal"]!.children;
  const invocation = (key: string) => (vim[key] as TreeLeaf).steps[0]!.invocation;
  assert.deepEqual(["*", "#", "n", "N"].map((key) => invocation(key).id), ["vim.search", "vim.search", "vim.search", "vim.search"]);
  assert.deepEqual(["*", "#", "n", "N"].map((key) => [invocation(key).args?.direction, invocation(key).args?.last]), [["forward", false], ["back", false], ["forward", true], ["back", true]]);
});
