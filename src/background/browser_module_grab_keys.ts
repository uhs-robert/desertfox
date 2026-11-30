// The grab mode's keys on a locked page, for the state's `grab_keys` (see docs/design/browser_module.md, "Grab on locked pages"). The module runs the mode from this table, so a remap in the keymap's `grab` mode reaches it.

import type { GrabKeyOp, GrabKeyRow } from "../shared/browser_module_protocol.ts";
import { GRAB_KEY_OPS, MAX_GRAB_KEY_ROWS, grab_keys_of } from "../shared/browser_module_protocol.ts";
import type { CheckCommandArgs } from "../shared/browser_module_scope.ts";
import { resolve_mode_parents } from "../shared/keys/mode_parents.ts";
import { current_keymap } from "../shared/prefix_tree.ts";
import type { CompiledKeymap, TreeLeaf } from "../shared/prefix_tree.ts";

function op_of(leaf: TreeLeaf, check_args: CheckCommandArgs): GrabKeyOp | undefined {
  if (leaf.when_focus !== undefined || leaf.when_present !== undefined || leaf.otherwise !== undefined || leaf.otherwise_page !== undefined) return undefined;
  const steps = leaf.steps.filter((step) => !step.leave);
  const step = steps.length === 1 ? steps[0] : undefined;
  if (!step || step.capture !== undefined || step.register !== undefined || step.invocation.prompt !== undefined) return undefined;
  const { id } = step.invocation;
  if (id === "grab.drop") return "drop";
  if (id === "grab.cancel") return "cancel";
  if (id === "help.whichkey") return "which_key";
  const args = id === "grab.move" || id === "grab.step" ? check_args(id, step.invocation.args) : undefined;
  const op = id === "grab.move" ? args?.["direction"] : args?.["scale"];
  return (GRAB_KEY_OPS as readonly unknown[]).includes(op) ? (op as GrabKeyOp) : undefined;
}

// The one-key rows of the keymap's `grab` mode, in key order. Undefined with no current keymap or no grab mode, so the module keeps its fixed table.
export function grab_rows_of(keymap: CompiledKeymap | undefined, check_args: CheckCommandArgs): GrabKeyRow[] | undefined {
  const current = current_keymap(keymap);
  const grab = current && resolve_mode_parents(current.modes, current.mode_parents).grab;
  if (grab?.kind !== "branch") return undefined;
  const rows: GrabKeyRow[] = [];
  for (const [key, child] of Object.entries(grab.children)) {
    const op = key !== "" && key !== "<Escape>" && child.kind === "leaf" ? op_of(child, check_args) : undefined;
    if (op) rows.push({ key, op });
  }
  return grab_keys_of(rows.sort((a, b) => (a.key < b.key ? -1 : 1)).slice(0, MAX_GRAB_KEY_ROWS));
}
