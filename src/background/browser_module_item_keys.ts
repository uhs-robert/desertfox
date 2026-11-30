// The keys of item mode on a locked page, for the state's `item_keys` (see docs/design/browser_module.md, "Item mode on about: pages"). The module runs the mode from these tables, so a remap in the keymap's `item` or `item_visual` mode reaches it.

import type { ItemKeyMode, ItemKeyOp, ItemKeyRow, ItemKeys } from "../shared/browser_module_protocol.ts";
import { ITEM_KEY_MODES, ITEM_KEY_OPS, MAX_KEY_ROWS, MAX_SIDEBAR_KEY_TOKENS, item_keys_of } from "../shared/browser_module_protocol.ts";
import { without_list_guard } from "../shared/browser_module_scope.ts";
import type { CheckCommandArgs } from "../shared/browser_module_scope.ts";
import { current_keymap } from "../shared/prefix_tree.ts";
import type { CompiledKeymap, TreeLeaf, TreeNode } from "../shared/prefix_tree.ts";

const MOVES: readonly string[] = ["down", "up", "left", "right", "first", "last", "next_section", "prev_section"];
const ITEM_ACTIONS: readonly string[] = ["open", "open_background", "toggle", "toggle_range", "open_range"];
// These keys run in normal mode, with no row: `I` picks another list, and the module reads the key list's key off the normal tree itself. The tree keys (`za`) have no tree here, so a module with `item_keys_2` gets a dead row for each, and an older one runs them in normal mode (`zo` zooms out).
const NORMAL_COMMANDS: readonly string[] = ["hint.run", "help.whichkey"];

// A site row's own item selector, link or extent names elements of a web page, which these lists are not.
const plain_item_args = (args: Record<string, unknown>): boolean => !args["selector"] && !args["link"] && !args["extent"];

// The op of a leaf of `mode`, "none" for a leaf the module cannot run here, or undefined for a key that runs in normal mode.
function op_of(leaf: TreeLeaf, mode: ItemKeyMode, check_args: CheckCommandArgs, tree_keys_dead: boolean): ItemKeyOp | undefined {
  const steps = leaf.steps.filter((step) => !step.leave);
  const invocations = steps.map((step) => ({ id: step.invocation.id, args: check_args(step.invocation.id, step.invocation.args) }));
  const [first, second] = invocations;
  if (!first) return "none";
  if (NORMAL_COMMANDS.includes(first.id) || (first.id === "page.tree" && !tree_keys_dead)) return undefined;
  if (steps.some((step) => step.capture !== undefined || step.register !== undefined || step.invocation.prompt !== undefined) || invocations.some(({ args }) => args === undefined)) return "none";
  const one = invocations.length === 1;
  const args = first.args!;
  if (one && first.id === "mode.escape") return "escape";
  if (one && first.id === "page.item" && plain_item_args(args)) {
    const direction = String(args["direction"]);
    const extend = args["extend"] === true;
    if (MOVES.includes(direction) && extend === (mode === "item_visual")) return direction as ItemKeyOp;
    if (direction === "other_end" && mode === "item_visual") return "other_end";
    return "none";
  }
  if (one && first.id === "page.item_action" && ITEM_ACTIONS.includes(String(args["action"]))) return args["action"] as ItemKeyOp;
  if (one && first.id === "page.item_focus") return args["direction"] === "next" ? "focus_next" : args["direction"] === "prev" ? "focus_prev" : "none";
  if (one && first.id === "mode.set" && args["mode"] === "item" && mode === "item_visual") return "end_visual";
  if (invocations.length === 2 && second) {
    const current = (step: typeof first) => step.id === "page.item" && step.args!["direction"] === "current" && plain_item_args(step.args!);
    if (current(first) && second.id === "scroll.align") return `align_${String(second.args!["position"])}` as ItemKeyOp;
    if (first.id === "mode.set" && first.args!["mode"] === "item_visual" && current(second) && mode === "item") return "visual";
  }
  return "none";
}

// The modes whose cut was logged, so a sync on every tab change logs it once.
const warned_cuts = new Set<string>();

// Each item mode's own keys of one or two tokens, in key order, Escape left out (the module always takes it). The keys item mode inherits from normal mode get no row and run there. Undefined with no current keymap, so the module starts item mode with Escape alone.
export function item_rows_of(keymap: CompiledKeymap | undefined, check_args: CheckCommandArgs, tree_keys_dead = false): ItemKeys | undefined {
  const current = current_keymap(keymap);
  if (current === undefined) return undefined;
  const tables: ItemKeys = {};
  for (const mode of ITEM_KEY_MODES) {
    const rows: ItemKeyRow[] = [];
    const walk = (node: TreeNode | undefined, keys: string[]): void => {
      if (node?.kind === "branch") {
        if (keys.length < MAX_SIDEBAR_KEY_TOKENS) for (const [key, child] of Object.entries(node.children)) walk(child, [...keys, key]);
        return;
      }
      if (node === undefined || keys.length === 0 || keys.includes("") || keys.includes("<Escape>")) return;
      const op = op_of(without_list_guard(node), mode, check_args, tree_keys_dead);
      if (op !== undefined && (ITEM_KEY_OPS as readonly string[]).includes(op)) rows.push({ keys, op });
    };
    walk((current.modes as Record<string, TreeNode | undefined>)[mode], []);
    if (rows.length > MAX_KEY_ROWS && !warned_cuts.has(mode)) {
      warned_cuts.add(mode);
      console.warn(`DesertFox: locked pages take only the first ${MAX_KEY_ROWS} ${mode} mode keys in key order, and the other ${rows.length - MAX_KEY_ROWS} do nothing there`);
    }
    tables[mode] = rows.sort((a, b) => (a.keys.join(" ") < b.keys.join(" ") ? -1 : 1)).slice(0, MAX_KEY_ROWS);
  }
  return item_keys_of(tables);
}
