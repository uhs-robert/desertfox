// The pure cuts of a key tree that build a panel's which-key list.
import assert from "node:assert/strict";
import { test } from "node:test";
import { joined_branches, only_leaves, runs_on_tab_from_panel } from "../../src/shared/key_sets.ts";
import type { TreeBranch, TreeLeaf } from "../../src/shared/prefix_tree.ts";

const leaf = (id: string, mark = id): TreeLeaf => ({ kind: "leaf", label: mark, steps: [{ invocation: { id }, runs_in: "background", count_rule: "none" } as never] });
const branch = (children: TreeBranch["children"]): TreeBranch => ({ kind: "branch", children });

test("only_leaves keeps the accepted leaves with their branches and drops an emptied branch", () => {
  const tree = branch({ a: leaf("x.keep"), g: branch({ h: leaf("x.drop") }), E: branch({ b: leaf("x.keep"), c: leaf("x.drop") }) });
  const cut = only_leaves(({ steps }) => steps[0]!.invocation.id === "x.keep", tree)!;
  assert.deepEqual([Object.keys(cut.children), Object.keys((cut.children["E"] as TreeBranch).children)], [["a", "E"], ["b"]]);
  assert.equal(only_leaves(() => false, tree), undefined);
});

test("joined_branches merges shared prefixes and lets the first win on a shared leaf", () => {
  const joined = joined_branches(branch({ E: branch({ a: leaf("one", "first") }), s: leaf("s") }), branch({ E: branch({ a: leaf("two", "second"), b: leaf("b") }) }));
  const group = joined.children["E"] as TreeBranch;
  assert.deepEqual([Object.keys(joined.children), Object.keys(group.children), (group.children["a"] as TreeLeaf).label], [["E", "s"], ["a", "b"], "first"]);
});

test("runs_on_tab_from_panel takes a leaf of sidebar_panel commands that the router sends to the tab, and no other", () => {
  const walks = () => true;
  assert.equal(runs_on_tab_from_panel(leaf("sidebar_panel.toggle"), walks), true);
  assert.equal(runs_on_tab_from_panel(leaf("sidebar_panel.close"), walks), true);
  assert.equal(runs_on_tab_from_panel(leaf("tab.close"), walks), false, "another command");
  assert.equal(runs_on_tab_from_panel(leaf("sidebar_panel.toggle"), () => false), false, "a key that runs nowhere (EE)");
});
