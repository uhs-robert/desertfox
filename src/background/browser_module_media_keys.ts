// The media mode's keys on a locked page, for the state's `media_keys` (see docs/design/browser_module.md, "Media on locked pages"). The module runs the mode from this table, so a remap in the keymap's `media` mode reaches it.

import type { MediaKeyAction, MediaKeyRow, MediaKeyValue, MediaKeys, ScopeTree, ScopeNode } from "../shared/browser_module_protocol.ts";
import { MAX_MEDIA_KEY_ROWS, MAX_MEDIA_PASS_KEYS, MAX_SIDEBAR_KEY_TOKENS, MEDIA_KEY_ACTIONS, MODULE_MEDIA_VALUES, media_keys_of } from "../shared/browser_module_protocol.ts";
import type { CheckCommandArgs } from "../shared/browser_module_scope.ts";
import { resolve_mode_parents } from "../shared/keys/mode_parents.ts";
import { current_keymap } from "../shared/prefix_tree.ts";
import type { CompiledKeymap, TreeLeaf, TreeNode } from "../shared/prefix_tree.ts";

// `q` types `media quality `. No site player runs on a locked page, so the row says so at once, as the line would on Enter.
const QUALITY_TEXT = /^media quality\b/;

function row_of(leaf: TreeLeaf, keys: string[], check_args: CheckCommandArgs, which_key: boolean, info: boolean): MediaKeyRow | undefined {
  if (leaf.when_focus !== undefined || leaf.when_present !== undefined || leaf.otherwise !== undefined || leaf.otherwise_page !== undefined) return undefined;
  // The leave step a parent's key carries is how it runs, not what it does.
  const steps = leaf.steps.filter((step) => !step.leave);
  const step = steps.length === 1 ? steps[0] : undefined;
  if (!step || step.capture !== undefined || step.register !== undefined || step.invocation.prompt !== undefined) return undefined;
  const { id } = step.invocation;
  if (id === "mode.escape") return { keys, action: "leave" };
  if (id === "help.whichkey") return !which_key ? undefined : { keys, action: "which_key" };
  if (id === "cmdline.open") return QUALITY_TEXT.test(String(step.invocation.args?.["text"] ?? "")) ? { keys, action: "quality" } : undefined;
  if (id !== "media.act") return undefined;
  // A percent seek has no default count, so the args are checked with one: the module fills the typed count.
  const given = step.invocation.args;
  const args = check_args(id, given) ?? (given?.["value"] === "percent" ? check_args(id, { ...given, times: 1 }) : undefined);
  const action = args?.["action"];
  const value = args?.["value"];
  if (action === "enter" || (action === "info" && !info) || !(MEDIA_KEY_ACTIONS as readonly unknown[]).includes(action)) return undefined;
  if (value !== undefined && !(MODULE_MEDIA_VALUES as readonly unknown[]).includes(value)) return undefined;
  return { keys, action: action as MediaKeyAction, ...(value !== undefined && { value: value as MediaKeyValue }) };
}

const leaf_paths = (node: TreeNode, keys: string[], into: string[]): string[] => {
  if (node.kind === "leaf") into.push(keys.join(" "));
  else for (const [token, child] of Object.entries(node.children)) leaf_paths(child, [...keys, token], into);
  return into;
};

const scope_paths = (node: ScopeNode, keys: string[], into: string[]): string[] => {
  if (typeof node === "string" || "native" in node) into.push(keys.join(" "));
  else for (const [token, child] of Object.entries(node.children)) scope_paths(child, [...keys, token], into);
  return into;
};

// What the media mode leaves to the module's normal walk. A first key whose group mostly runs in the web page's media mode passes whole: the hints (`;`, `f`) and the line keys (`:`, `A`). The walk takes the whole group under it, so a key of the group that the web mode leaves out (`;fF`, `;fe`) runs here as well. Any other key that the web mode runs as a two-key path (`sh`, `tM`, `Wh`) passes as that exact path, so the rest of its group (`Wc`, `td`) stays the page's. A first key of the mode's own section or of a row stays the mode's.
function pass_keys_of(tree: ScopeTree | undefined, media: TreeNode, own: ReadonlySet<string>): string[] {
  if (!tree || media.kind !== "branch") return [];
  const media_paths = new Set(leaf_paths(media, [], []));
  const walked = new Map<string, string[]>();
  for (const [token, child] of Object.entries(tree.children)) walked.set(token, scope_paths(child, [token], []));
  for (const path of tree.hint_keys ?? []) {
    const first = path.split(" ")[0]!;
    walked.set(first, [...(walked.get(first) ?? []), path]);
  }
  const free = [...walked].filter(([token]) => !own.has(token));
  const groups = free.filter(([, paths]) => 2 * paths.filter((path) => media_paths.has(path)).length > paths.length).map(([token]) => token);
  const exact = free.filter(([token]) => !groups.includes(token)).flatMap(([, paths]) => paths.filter((path) => path.split(" ").length === 2 && media_paths.has(path)));
  return [...groups.sort(), ...exact.sort()].slice(0, MAX_MEDIA_PASS_KEYS);
}

// The rows of the keymap's `media` mode with its parent's keys resolved in, in key order, and the first keys left to the normal walk. Undefined with no current keymap or no media mode, so the module starts no media mode.
export function media_rows_of(keymap: CompiledKeymap | undefined, tree: ScopeTree | undefined, check_args: CheckCommandArgs, which_key = false, info = false): MediaKeys | undefined {
  const current = current_keymap(keymap);
  const media = current && resolve_mode_parents(current.modes, current.mode_parents).media;
  if (!media) return undefined;
  const rows: MediaKeyRow[] = [];
  const walk = (node: TreeNode, keys: string[]): void => {
    if (node.kind === "branch") {
      if (keys.length < MAX_SIDEBAR_KEY_TOKENS) for (const [token, child] of Object.entries(node.children)) walk(child, [...keys, token]);
      return;
    }
    const row = keys.length > 0 && !keys.includes("") ? row_of(node, keys, check_args, which_key, info) : undefined;
    if (row) rows.push(row);
  };
  walk(media, []);
  const sorted = rows.sort((a, b) => (a.keys.join(" ") < b.keys.join(" ") ? -1 : 1)).slice(0, MAX_MEDIA_KEY_ROWS);
  const own = new Set([...Object.keys(current.modes.media?.children ?? {}), ...sorted.map((row) => row.keys[0]!)]);
  return media_keys_of({ rows: sorted, pass: pass_keys_of(tree, media, own) });
}
