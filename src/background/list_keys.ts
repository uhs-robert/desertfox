// Answers which-key: the keys that can follow a typed prefix, read from the compiled keymap.

import type { CommandMeta } from "../shared/command.ts";
import type { PageInfo } from "../shared/engines/index.ts";
import type { BoundInvocation } from "../shared/invocation.ts";
import { only_own_keys } from "../shared/key_sets.ts";
import type { OwnKeys } from "../shared/key_sets.ts";
import type { WhichKeyBorder } from "../shared/config.ts";
import type { ListKeys, MarkItem, RegisterItem, WhichKeyPanel, WhichKeyRow } from "../shared/messages/content.ts";
import { PREVIOUS_MARK } from "../shared/mark_names.ts";
import { mark_text, shorten_address } from "../shared/mark_text.ts";
import type { QuickmarkTable } from "../shared/quickmark_names.ts";
import { UNNAMED_REGISTER } from "../shared/register_names.ts";
import { ANY_KEY, LIVE_KEY, token_label } from "../shared/prefix_tree.ts";
import { stored_keymap } from "./keymap_source.ts";
import type { CompiledKeymap, TreeBranch, TreeLeaf, TreeNode } from "../shared/prefix_tree.ts";

import { is_available } from "./availability.ts";
import { page_mode_trees_for } from "./page_keymap.ts";
import { shown_steps } from "../shared/keys/mode_parents.ts";
import { normal_tree_for, site_columns_for } from "../shared/site/site_columns.ts";
import { warn_and_go } from "../shared/swallow.ts";
import type { WorkspaceRow } from "./workspaces.ts";

// The modes where the matcher reads `"` as the register prefix.
const REGISTER_PREFIX_MODES: readonly string[] = ["normal", "caret", "visual", "visual_line"];

type KeymapStorage = Pick<typeof browser.storage.local, "get">;

// The bundle has no command registry, so each leaf of a guard chain carries the label and intent it would show as a row, with the precedence of `row_of`.
function described(leaf: TreeLeaf, find_command: (id: string) => CommandMeta | undefined): TreeLeaf {
  const first = shown_steps(leaf)[0];
  const command = first && find_command(first.invocation.id);
  const label = leaf.label ?? command?.label ?? first?.invocation.id;
  const intent = leaf.intent ?? command?.intent;
  return { ...leaf, ...(label && { label }), ...(intent && { intent }), ...(leaf.otherwise && { otherwise: described(leaf.otherwise, find_command) }) };
}

function row_of(token: string, node: TreeNode, find_command: (id: string) => CommandMeta | undefined): WhichKeyRow {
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

function compare_rows(left: WhichKeyRow, right: WhichKeyRow): number {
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

// What the active page can run. Keys whose command needs slots the page cannot fill are left out, and so are groups left empty.
// `site_engine_label_of` answers for a `site_keys` key: the label of the engine the page selects, or undefined when none fits. Without it such a key is hidden.
export type PageAvailability = { page: PageInfo | undefined; requirement_of: (invocation: BoundInvocation) => string[]; site_engine_label_of?: (invocation: BoundInvocation) => string | undefined };

const fits_page = (invocation: BoundInvocation, availability: PageAvailability): boolean =>
  is_available(availability.requirement_of(invocation), availability.page) && (invocation.site_search === undefined || availability.site_engine_label_of?.(invocation) !== undefined);

// A `site_keys` leaf is labeled at compile time from its first engine, so on a page it reads the label of the engine the page selects.
function labeled_for_page(leaf: TreeLeaf, availability: PageAvailability): TreeLeaf {
  const invocation = leaf.steps[0]?.invocation;
  const label = invocation?.site_search ? availability.site_engine_label_of?.(invocation) : undefined;
  return label ? { ...leaf, label } : leaf;
}

export function without_unavailable(node: TreeBranch, availability: PageAvailability): TreeBranch | undefined {
  const children: Record<string, TreeNode> = {};
  for (const [token, child] of Object.entries(node.children)) {
    if (child.kind === "branch") {
      const kept = without_unavailable(child, availability);
      if (kept) children[token] = kept;
    } else if (child.steps.every((step) => fits_page(step.invocation, availability))) {
      children[token] = labeled_for_page(child, availability);
    }
  }
  return Object.keys(children).length === 0 ? undefined : { ...node, children };
}

// Everything beyond the request is optional: the page the keys are for, and one reader per stored list that fills a capture row.
export type ListKeysOptions = {
  availability?: PageAvailability;
  addresses?: readonly (string | undefined)[];
  // The keys of a place that is no page of a tab, which then are all the rows.
  own?: OwnKeys;
  registers?: () => Promise<RegisterItem[]>;
  marks?: () => Promise<MarkItem[]>;
  quickmarks?: () => Promise<QuickmarkTable>;
  macros?: () => Promise<RegisterItem[]>;
  workspaces?: () => Promise<WorkspaceRow[]>;
  // The name of the container the asking tab is in, as the container keys name it.
  current_container?: () => Promise<string | undefined>;
};

export async function list_keys(
  storage: KeymapStorage,
  find_command: (id: string) => CommandMeta | undefined,
  request: Pick<ListKeys, "mode" | "prefix">,
  { availability, addresses = [], own, registers, marks, quickmarks, macros, workspaces, current_container }: ListKeysOptions = {},
): Promise<WhichKeyPanel> {
  const keymap = await stored_keymap(storage);
  // The register prefix is no key of the tree: it waits for a register name, so the panel lists the registers that hold something. A user binding of `"` keeps its own tree.
  if (registers && request.prefix.length === 1 && request.prefix[0] === UNNAMED_REGISTER && REGISTER_PREFIX_MODES.includes(request.mode) && !keymap?.modes[request.mode as keyof CompiledKeymap["modes"]]?.children[UNNAMED_REGISTER]) {
    const items = await registers().catch(warn_and_go("list_keys.registers", [] as RegisterItem[]));
    return { title: ["registers"], rows: items.map(({ name, description }) => ({ keys: name, command: description, description: "", more: false })), border: keymap?.which_key_border ?? "square" };
  }
  const mode_root = keymap?.modes[request.mode as keyof CompiledKeymap["modes"]];
  // The panel lists what the page's key rule leaves and the page's mode binds, the same trees the page gets from `read_keymap`.
  const columns = site_columns_for(keymap, addresses);
  const page_normal = keymap && normal_tree_for(keymap.modes.normal, columns);
  const mode_binds = keymap && page_normal && !page_normal.all_off ? page_mode_trees_for(keymap, columns, addresses[0])[request.mode as keyof CompiledKeymap["modes"]] : undefined;
  const listed = mode_binds ?? (request.mode === "normal" ? page_normal?.tree : mode_root);
  const root = listed && own ? only_own_keys(own, listed) : listed;
  const shown = root && availability ? without_unavailable(root, availability) : root;
  const panel = panel_after_prefix(shown, request.prefix, find_command, keymap?.which_key_border);
  const marked = marks ? await with_page_marks(panel, shown, request.prefix, marks) : panel;
  const quickmarked = quickmarks ? await with_quickmarks(marked, shown, request.prefix, quickmarks) : marked;
  const with_macros = macros ? await with_stored_macros(quickmarked, shown, request.prefix, macros) : quickmarked;
  const named = workspaces ? await with_workspace_names(with_macros, shown, request.prefix, workspaces) : with_macros;
  return current_container ? with_container_mark(named, shown, request.prefix, current_container) : named;
}

// The row of the container keys that reopens in the asking tab's container reads as the current item, like the current workspace. The rows are found by their command, so the panel follows a rebound prefix.
async function with_container_mark(panel: WhichKeyPanel, root: TreeBranch | undefined, prefix: string[], current_container: () => Promise<string | undefined>): Promise<WhichKeyPanel> {
  let node: TreeNode | undefined = root;
  for (const token of prefix) node = node?.kind === "branch" ? node.children[token] : undefined;
  if (node?.kind !== "branch") return panel;
  const container_of = (leaf: TreeLeaf): unknown => {
    const first = shown_steps(leaf)[0]?.invocation;
    return first?.id === "tab.reopen_in_container" || (first?.id === "tab.act" && first.args?.["action"] === "reopen") ? first.args?.["container"] : undefined;
  };
  const names = new Map<string, unknown>();
  for (const [token, child] of Object.entries(node.children)) if (child.kind === "leaf") names.set(token_label(token), container_of(child));
  if (![...names.values()].some((name) => typeof name === "string")) return panel;
  const current = await current_container().catch(warn_and_go("list_keys.current_container", undefined));
  return current === undefined ? panel : { ...panel, rows: panel.rows.map((row) => (names.get(row.keys) === current ? { ...row, current: true as const } : row)) };
}

// What the `w` panel says of a workspace: its name, its tab count and a sound mark, and in words when this window or another one shows it.
export const workspace_text = ({ name, count, sound, current, muted }: WorkspaceRow) => `${name} (${count}${sound ? ", sound" : ""})${current ? " (current)" : ""}${muted ? " shown in another window" : ""}`;

// The keys of each row right under `branch` that runs `workspace.slot`, with its number, as `panel_after_prefix` labels the rows. The page's `w` panel and the module's table both read it, so they mark the same rows.
export function workspace_slots_of(branch: TreeBranch): Map<string, number> {
  const slots = new Map<string, number>();
  for (const [token, child] of Object.entries(branch.children)) {
    const first = child.kind === "leaf" ? shown_steps(child)[0] : undefined;
    const slot = first?.invocation.id === "workspace.slot" ? first.invocation.args?.["slot"] : undefined;
    if (typeof slot === "number") slots.set(token_label(token), slot);
  }
  return slots;
}

// The number rows of a workspace group read their workspace's text once the window has workspaces, and a number with no workspace has no row.
// More workspaces than number keys exist when numbers above 9 are held, and the `ww` row says so. The rows are found by their command, so the panel follows a rebound prefix.
async function with_workspace_names(panel: WhichKeyPanel, root: TreeBranch | undefined, prefix: string[], workspaces: () => Promise<WorkspaceRow[]>): Promise<WhichKeyPanel> {
  let node: TreeNode | undefined = root;
  for (const token of prefix) node = node?.kind === "branch" ? node.children[token] : undefined;
  if (node?.kind !== "branch") return panel;
  const slot_of = workspace_slots_of(node);
  const open_keys = new Set<string>();
  for (const [token, child] of Object.entries(node.children)) {
    const first = child.kind === "leaf" ? shown_steps(child)[0] : undefined;
    if (first?.invocation.id === "workspace.open") open_keys.add(token_label(token));
  }
  if (slot_of.size === 0) return panel;
  const named = await workspaces().catch(warn_and_go("list_keys.workspaces", [] as WorkspaceRow[]));
  if (named.length === 0) return panel;
  const beyond_keys = named.filter((candidate) => candidate.num > Math.max(...slot_of.values())).length;
  const rows = panel.rows.flatMap((row): WhichKeyRow[] => {
    const slot = slot_of.get(row.keys);
    if (slot === undefined) return [open_keys.has(row.keys) && beyond_keys > 0 ? { ...row, command: `${row.command} (and ${beyond_keys} more by name)` } : row];
    const found = named.find((candidate) => candidate.num === slot);
    return found ? [{ ...row, command: workspace_text(found), description: "", ...(found.muted && { muted: true as const }), ...(found.current && { current: true as const }) }] : [];
  });
  return { ...panel, rows };
}

// The capture row `<key>` under `go` and `gn` says a key is expected. Once a quickmark exists the rows name the keys with their addresses.
async function with_quickmarks(panel: WhichKeyPanel, root: TreeBranch | undefined, prefix: string[], quickmarks: () => Promise<QuickmarkTable>): Promise<WhichKeyPanel> {
  let node: TreeNode | undefined = root;
  for (const token of prefix) node = node?.kind === "branch" ? node.children[token] : undefined;
  const capture = node?.kind === "branch" && Object.keys(node.children).length === 1 ? node.children[ANY_KEY] : undefined;
  if (capture?.kind !== "leaf" || !capture.steps.every((step) => step.invocation.id === "quickmark.open" || step.invocation.id === "quickmark.add")) return panel;
  const rows = Object.entries(await quickmarks().catch(warn_and_go("list_keys.quickmarks", {} as QuickmarkTable))).map(([key, url]) => ({ keys: key, command: shorten_address(url), description: "", more: false })).sort(compare_rows);
  return rows.length === 0 ? panel : { ...panel, rows };
}

// The capture row under `q` or `@` says a register key is expected. Once a macro is stored the rows name the macros, with their step counts.
async function with_stored_macros(panel: WhichKeyPanel, root: TreeBranch | undefined, prefix: string[], macros: () => Promise<RegisterItem[]>): Promise<WhichKeyPanel> {
  let node: TreeNode | undefined = root;
  for (const token of prefix) node = node?.kind === "branch" ? node.children[token] : undefined;
  const capture = node?.kind === "branch" && Object.keys(node.children).length === 1 ? node.children[ANY_KEY] : undefined;
  if (capture?.kind !== "leaf" || !capture.steps.every((step) => step.invocation.id === "macro.record" || step.invocation.id === "macro.play")) return panel;
  const items = await macros().catch(warn_and_go("list_keys.macros", [] as RegisterItem[]));
  return items.length === 0 ? panel : { ...panel, rows: items.map(({ name, description }) => ({ keys: name, command: description, description: "", more: false })) };
}

// The capture row `<key>` under a mark key says a key is expected. Once the page has marks the rows name them instead, with the scroll offset. Global marks follow with their address.
async function with_page_marks(panel: WhichKeyPanel, root: TreeBranch | undefined, prefix: string[], marks: () => Promise<MarkItem[]>): Promise<WhichKeyPanel> {
  let node: TreeNode | undefined = root;
  for (const token of prefix) node = node?.kind === "branch" ? node.children[token] : undefined;
  const capture = node?.kind === "branch" && Object.keys(node.children).length === 1 ? node.children[ANY_KEY] : undefined;
  if (capture?.kind !== "leaf" || !capture.steps.every((step) => step.invocation.id === "mark.add" || step.invocation.id === "mark.jump")) return panel;
  const stored = await marks().catch(warn_and_go("list_keys.marks", [] as MarkItem[]));
  const shown_items = capture.steps[0]?.invocation.id === "mark.add" ? stored.filter((item) => item.key !== PREVIOUS_MARK) : stored;
  if (shown_items.length === 0) return panel;
  const rows_of = (items: MarkItem[]) => items.map(mark_row).sort(compare_rows);
  // The page's own marks first, then the global ones, each in key order.
  return { ...panel, rows: [...rows_of(shown_items.filter((item) => item.url === undefined)), ...rows_of(shown_items.filter((item) => item.url !== undefined))] };
}

function mark_row({ key, ...position }: MarkItem): WhichKeyRow {
  return { keys: key, command: mark_text(position), description: "", more: false };
}
