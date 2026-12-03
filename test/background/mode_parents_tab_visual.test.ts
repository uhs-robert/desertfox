// Tab range mode, which the strip runs: its own keys move and act, and any other normal key ends the range and then runs.

import assert from "node:assert/strict";
import { test } from "node:test";
import "../../src/background/command_modules.ts";
import { compile_config } from "../../src/background/compile.ts";
import { empty_config } from "../../src/shared/config/config_load.ts";
import { DEFAULT_KEYMAP } from "../../src/shared/keys/default_keymap.ts";
import { with_resolved_modes } from "../../src/shared/keys/mode_parents.ts";
import type { TreeBranch, TreeLeaf } from "../../src/shared/prefix_tree.ts";
import { registry } from "../../src/shared/registry/builtin.ts";

const { compiled, warnings } = compile_config({ config: empty_config(), default_keymap: DEFAULT_KEYMAP, get_command: (id) => registry.get(id), enum_sources: { search_engines: ["site"], containers: [] } });

const leaves_of = (node: TreeBranch | undefined, path = ""): Map<string, TreeLeaf> =>
  new Map(Object.entries(node?.children ?? {}).flatMap(([token, child]) => (child.kind === "leaf" ? [[path + token, child] as const] : [...leaves_of(child, path + token)])));

const resolved = with_resolved_modes(compiled).modes;
const own = leaves_of(compiled.modes.tab_visual);
const ids_of = (leaf: TreeLeaf | undefined) => leaf?.steps.map((step) => step.invocation.id);

test("the default keymap compiles with no warnings, with gg a motion and no key both leaf and prefix", () => {
  assert.deepEqual(warnings, []);
  assert.deepEqual(ids_of(own.get("gg")), ["tab.visual"]);
});

test("gv is free in normal mode, and a binding of the removed tab.visual_enter warns as an unknown command", () => {
  assert.equal(leaves_of(compiled.modes.normal).get("gv"), undefined);
  const { warnings: user_warnings } = compile_config({ config: { ...empty_config(), keymap: { normal: { xx: { id: "tab.visual_enter" } } } as never }, default_keymap: DEFAULT_KEYMAP, get_command: (id) => registry.get(id), enum_sources: {} });
  assert.equal(user_warnings.length, 1);
  assert.match(user_warnings[0]!, /unknown command "tab.visual_enter"/);
});

test("each motion and action key is bound, and an action ends the range except close", () => {
  for (const key of ["j", "k", "gg", "G"]) assert.deepEqual(ids_of(own.get(key)), ["tab.visual"], key);
  for (const key of ["d", "p", "m", "r", "R", "u", "U", "WD", "ba", "bd"]) assert.deepEqual(ids_of(own.get(key)), ["tab.act", "mode.set"], key);
  for (const key of ["gA", "gd", "yy", "ym", "yo", "yt"]) assert.deepEqual(ids_of(own.get(key)), ["tab.act", "mode.set"], key);
  for (const key of ["x", "X"]) assert.deepEqual(ids_of(own.get(key)), ["tab.act"], key);
  assert.equal(own.get("o"), undefined);
  const args_of = (key: string) => own.get(key)?.steps[0]?.invocation.args;
  assert.deepEqual([args_of("d"), args_of("x"), args_of("X")], [{ action: "duplicate" }, { action: "close", force: false }, { action: "close", force: true }]);
  // Normal mode's D closes the active tab, so the range drops it, and the strip's own D takes the key.
  assert.equal(own.get("D"), undefined);
  assert.equal(leaves_of(resolved.tab_visual).get("D"), undefined);
  assert.deepEqual([args_of("yy"), args_of("ym"), args_of("yo"), args_of("yt")].map((args) => (args as { format?: string }).format), ["plain", "markdown", "org", "title"]);
  assert.equal(own.get("yu"), undefined, "yu is gone");
  assert.equal(own.get("b"), undefined, "b alone is a prefix now");
  assert.deepEqual(["gA", "gd", "R", "u", "U", "WD", "ba", "bd"].map((key) => args_of(key)), [{ action: "group", group: "" }, { action: "ungroup" }, { action: "reload", hard: true }, { action: "unload" }, { action: "load" }, { action: "detach" }, { action: "bookmark", folder: "" }, { action: "unbookmark" }]);
  assert.deepEqual(ids_of(own.get("<Escape>")), ["mode.escape"]);
});

test("the range's w and W groups hold wn, wm, Wa and WD only, and each prompted key keeps the range and asks last", () => {
  const taken = leaves_of(resolved.tab_visual);
  assert.deepEqual([...taken.keys()].filter((key) => /^w/i.test(key)).sort(), ["WD", "Wa", "wm", "wn"]);
  const prompted = [["wn", "workspace_new", "workspace"], ["wm", "workspace", "workspace"], ["Wa", "attach", "window"], ["ga", "group", "group"], ["gw", "group_workspace", "workspace"], ["bA", "bookmark", "folder"]] as const;
  for (const [key, action, param] of prompted) {
    const steps = taken.get(key)!.steps.map(({ invocation }) => invocation);
    assert.deepEqual(steps.map(({ id, args, prompt }) => [id, args?.["action"] ?? args?.["mode"], prompt?.param]), [["tab.visual", "keep", undefined], ["mode.set", "normal", undefined], ["tab.act", action, param]], key);
  }
});

test("a user's own W leaf in the range stays and drops Wa and WD", () => {
  const compile = (keymap: Record<string, unknown>) => leaves_of(with_resolved_modes(compile_config({ config: { ...empty_config(), keymap } as never, default_keymap: DEFAULT_KEYMAP, get_command: (id) => registry.get(id), enum_sources: { search_engines: ["site"], containers: [] } }).compiled).modes.tab_visual);
  const taken = compile({ tab_visual: { W: { id: "tab.act", args: { action: "attach" } } } });
  assert.deepEqual([...taken.keys()].filter((key) => key.startsWith("W")), ["W"]);
  assert.deepEqual(taken.get("W")!.steps[0]!.invocation.args, { action: "attach", window: "" });
});

test("a new normal w key stays out of the range, and a user can unbind the range's own", () => {
  const compile = (keymap: Record<string, unknown>) => leaves_of(with_resolved_modes(compile_config({ config: { ...empty_config(), keymap } as never, default_keymap: DEFAULT_KEYMAP, get_command: (id) => registry.get(id), enum_sources: { search_engines: ["site"], containers: [] } }).compiled).modes.tab_visual);
  const w_keys = (leaves: Map<string, TreeLeaf>) => [...leaves.keys()].filter((key) => key.startsWith("w")).sort();
  assert.deepEqual(w_keys(compile({ normal: { wq: { id: "tab.next" } } })), ["wm", "wn"]);
  assert.deepEqual(w_keys(compile({ tab_visual: { wn: null, wm: null } })), []);
});

test("any other normal key ends the range first and then runs, as in visual item mode", () => {
  const taken = leaves_of(resolved.tab_visual);
  for (const key of ["J", "gt", "<C-d>", ":", "f"]) assert.deepEqual(ids_of(taken.get(key))?.slice(0, 1), ["mode.set"], key);
  assert.deepEqual(ids_of(taken.get("J")), ["mode.set", "tab.next"]);
  assert.equal(compiled.mode_parents?.tab_visual?.leave?.invocation.id, "mode.set");
});

test("with container keys, c is a branch of the range, and a user's own normal c key still ends the range and runs there", () => {
  const config = { ...empty_config(), keymap: { container_keys: { w: "Work" }, normal: { cx: { id: "tab.next" } } } };
  const result = compile_config({ config, default_keymap: DEFAULT_KEYMAP, get_command: (id) => registry.get(id), enum_sources: { search_engines: ["site"], containers: ["Work"] } });
  const own_leaves = leaves_of(result.compiled.modes.tab_visual);
  assert.deepEqual(ids_of(own_leaves.get("cw")), ["tab.act"]);
  assert.equal(own_leaves.get("cx"), undefined);
  const taken = leaves_of(with_resolved_modes(result.compiled).modes.tab_visual);
  assert.deepEqual(ids_of(taken.get("cx")), ["mode.set", "tab.next"]);
  assert.deepEqual(ids_of(taken.get("cw")), ["tab.act"]);
});
