// The pure cuts of a key tree that build a panel's which-key list.
import assert from "node:assert/strict";
import { test } from "node:test";
import { only_leaves, only_panel_list_keys } from "../../src/shared/key_sets.ts";
import type { TreeBranch, TreeLeaf } from "../../src/shared/prefix_tree.ts";

const leaf = (id: string, mark = id): TreeLeaf => ({ kind: "leaf", label: mark, steps: [{ invocation: { id }, runs_in: "background", count_rule: "none" } as never] });
const branch = (children: TreeBranch["children"]): TreeBranch => ({ kind: "branch", children });

test("only_leaves keeps the accepted leaves with their branches and drops an emptied branch", () => {
  const tree = branch({ a: leaf("x.keep"), g: branch({ h: leaf("x.drop") }), E: branch({ b: leaf("x.keep"), c: leaf("x.drop") }) });
  const cut = only_leaves(({ steps }) => steps[0]!.invocation.id === "x.keep", tree)!;
  assert.deepEqual([Object.keys(cut.children), Object.keys((cut.children["E"] as TreeBranch).children)], [["a", "E"], ["b"]]);
  assert.equal(only_leaves(() => false, tree), undefined);
});

const walks = (invocations: readonly { id: string; prompt?: unknown }[]) => invocations.every(({ prompt }) => !prompt);
const guarded = (main: TreeLeaf, otherwise: TreeLeaf): TreeLeaf => ({ ...main, when_focus: "input", otherwise });
const prompting: TreeLeaf = { kind: "leaf", steps: [{ invocation: { id: "sidebar_panel.toggle", prompt: { param: "panel" } }, runs_in: "background", count_rule: "none" } as never] };

test("only_panel_list_keys lists a leaf of sidebar_panel commands that the router sends to the tab, and no other", () => {
  const tree = branch({ E: branch({ b: leaf("sidebar_panel.toggle"), x: leaf("sidebar_panel.close"), E: prompting }), d: leaf("tab.close") });
  const cut = only_panel_list_keys({}, walks, tree)!;
  assert.deepEqual(Object.keys(cut.children), ["E"]);
  assert.deepEqual(Object.keys((cut.children["E"] as TreeBranch).children), ["b", "x"], "EE asks for a value and tab.close is no sidebar key");
});

test("only_panel_list_keys lists a guarded leaf only when every arm of its guards runs on the tab", () => {
  const tree = branch({ a: guarded(leaf("sidebar_panel.close"), leaf("sidebar_panel.toggle")), b: guarded(leaf("sidebar_panel.close"), prompting), c: guarded(leaf("sidebar_panel.close"), leaf("tab.close")) });
  assert.deepEqual(Object.keys(only_panel_list_keys({}, walks, tree)!.children), ["a"]);
});

test("only_panel_list_keys keeps the place's own keys", () => {
  const tree = branch({ j: leaf("scroll.lines"), d: leaf("tab.close") });
  assert.deepEqual(Object.keys(only_panel_list_keys({ "scroll.lines": {} }, walks, tree)!.children), ["j"]);
});
