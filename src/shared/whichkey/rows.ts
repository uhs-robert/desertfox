// The rows of a which-key panel: the order, the labels and the groups, built from a compiled keymap tree. The background, the browser module and the command line page's keys panel all read it.

import type { CommandMeta } from "../command.ts";
import type { WhichKeyBorder } from "../config.ts";
import type { WhichKeyPanel, WhichKeyRow } from "../messages/content.ts";
import { shown_steps } from "../keys/mode_parents.ts";
import { LIVE_KEY, token_label } from "../prefix_tree.ts";
import type { TreeBranch, TreeLeaf, TreeNode } from "../prefix_tree.ts";

// The bundle has no command registry, so each leaf of a guard chain carries the label and intent it would show as a row, with the precedence of `row_of`.
function described(leaf: TreeLeaf, find_command: (id: string) => CommandMeta | undefined): TreeLeaf {
  const first = shown_steps(leaf)[0];
  const command = first && find_command(first.invocation.id);
  const label = leaf.label ?? command?.label ?? first?.invocation.id;
  const intent = leaf.intent ?? command?.intent;
  return { ...leaf, ...(label && { label }), ...(intent && { intent }), ...(leaf.otherwise && { otherwise: described(leaf.otherwise, find_command) }) };
}

export function row_of(token: string, node: TreeNode, find_command: (id: string) => CommandMeta | undefined): WhichKeyRow {
  if (node.kind === "branch") return { keys: token, command: `+${node.label ?? token}`, description: "", more: true };
  const first = shown_steps(node)[0];
  const command = first && find_command(first.invocation.id);
  const row: WhichKeyRow = { keys: token_label(token), command: node.label ?? command?.label ?? first?.invocation.id ?? "", description: node.intent ?? command?.intent ?? "", more: false };
  return node.when_focus || node.when_present ? { ...row, chain: described(node, find_command) } : row;
}

// Display order: letters (case-blind, so `t` before `T`), other plain keys, keys with a modifier, groups, Escape last.
// Within a class the order is by key, in code point order. Groups sort by name, case-blind, without the `+`.
function display_rank(row: WhichKeyRow): number {
  if (row.keys === "<Escape>") return 4;
  if (row.more) return 3;
  if (/^<[SACM]+-/.test(row.keys)) return 2;
  return /^[a-zA-Z]$/.test(row.keys) ? 0 : 1;
}

const compare_code_points = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);

export function compare_rows(left: WhichKeyRow, right: WhichKeyRow): number {
  const by_class = display_rank(left) - display_rank(right);
  if (by_class !== 0) return by_class;
  if (left.more) return compare_code_points(left.command.slice(1).toLowerCase(), right.command.slice(1).toLowerCase());
  if (display_rank(left) !== 0) return compare_code_points(left.keys, right.keys);
  return compare_code_points(left.keys.toLowerCase(), right.keys.toLowerCase()) || compare_code_points(right.keys, left.keys);
}

// A prefix that no longer leads anywhere gives no rows. The title is the chain of groups, each part like the group's own row:
// `["+Go", "+Close tabs"]`. A group without a name shows its key. The panel joins the chain.
export function panel_after_prefix(root: TreeBranch | undefined, prefix: string[], find_command: (id: string) => CommandMeta | undefined, border: WhichKeyBorder = "square"): WhichKeyPanel {
  let node: TreeNode | undefined = root;
  const chain: string[] = [];
  for (const token of prefix) {
    node = node?.kind === "branch" ? node.children[token] : undefined;
    if (node?.kind === "branch") chain.push(`+${node.label ?? token}`);
  }
  if (node?.kind !== "branch") return { title: [], rows: [], border };
  const rows = Object.entries(node.children)
    .filter(([token]) => token !== LIVE_KEY)
    .map(([token, child]) => row_of(token, child, find_command))
    .sort(compare_rows);
  return { title: chain.length === 0 ? ["keys"] : chain, rows, border };
}

// Keys that run the same steps under the same label share one row, as `j` and `<ArrowDown>` do. The row sits where its first key sorts.
function merged_rows(children: Record<string, TreeNode>, find_command: (id: string) => CommandMeta | undefined): WhichKeyRow[] {
  const groups = new Map<string, { row: WhichKeyRow; keys: string[] }>();
  const sorted = Object.entries(children)
    .filter(([token]) => token !== LIVE_KEY)
    .map(([token, child]) => ({ child, row: row_of(token, child, find_command) }))
    .sort((left, right) => compare_rows(left.row, right.row));
  for (const { child, row } of sorted) {
    const identity = child.kind === "leaf" ? JSON.stringify([child.steps.map((step) => [step.invocation.id, step.invocation.args]), row.command]) : `+${row.keys}`;
    const group = groups.get(identity);
    if (group) group.keys.push(row.keys);
    else groups.set(identity, { row, keys: [row.keys] });
  }
  return [...groups.values()].map(({ row, keys }) => ({ ...row, keys: keys.join("  ") }));
}

// Everything a list mode takes, for the `?` panel: the keys of the row kind first, a divider, then the shared keys of the `list` mode. A key of the kind tree that differs from the shared tree (a user rebinding) counts as the kind's own.
export function list_mode_rows(kind_tree: TreeBranch, shared_tree: TreeBranch | undefined, find_command: (id: string) => CommandMeta | undefined): WhichKeyRow[] {
  const own: Record<string, TreeNode> = {};
  const shared: Record<string, TreeNode> = {};
  for (const [token, node] of Object.entries(kind_tree.children)) {
    (JSON.stringify(shared_tree?.children[token]) === JSON.stringify(node) ? shared : own)[token] = node;
  }
  const own_rows = merged_rows(own, find_command);
  const shared_rows = merged_rows(shared, find_command);
  const divider: WhichKeyRow = { keys: "", command: "", description: "", more: false, divider: true };
  return own_rows.length > 0 && shared_rows.length > 0 ? [...own_rows, divider, ...shared_rows] : [...own_rows, ...shared_rows];
}
