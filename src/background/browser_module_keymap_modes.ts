// The rows of the keymap modes the browser module matches on surfaces of its own, for the state's `keymap_modes` (KEYMAP_MODE_OPS in the protocol). The module walks each surface by these rows, so a remap in the keymap's mode reaches it.

import type { KeymapModeName, KeymapModeOp, KeymapModes } from "../shared/browser_module_protocol.ts";
import { KEYMAP_MODE_FEATURES, KEYMAP_MODE_NAMES, KEYMAP_MODE_OPS, MAX_KEY_ROWS, MAX_SEQUENCE_KEYS, keymap_modes_of } from "../shared/browser_module_protocol.ts";
import type { CheckCommandArgs } from "../shared/browser_module_scope.ts";
import { current_keymap } from "../shared/prefix_tree.ts";
import type { CompiledKeymap, TreeLeaf, TreeNode } from "../shared/prefix_tree.ts";

type Invocation = { id: string; args: Record<string, unknown>; count?: number };

const op_named = <M extends KeymapModeName>(mode: M, name: unknown): KeymapModeOp<M> | undefined => ((KEYMAP_MODE_OPS[mode] as readonly unknown[]).includes(name) ? (name as KeymapModeOp<M>) : undefined);

// Each mode's map from one checked invocation to its op, or undefined for a leaf the module does not run there.
const OP_OF: { [M in KeymapModeName]: (invocation: Invocation) => KeymapModeOp<M> | undefined } = {
  popup: ({ id, args }) => {
    if (id === "popup.move") return op_named("popup", args["direction"]);
    if (id === "popup.activate") return "activate";
    if (id === "popup.close") return "close";
    if (id === "help.whichkey") return "which_key";
    return undefined;
  },
  devtools: ({ id, args, count }) => {
    // An op carries no count and the line of the `cmdline` op opens empty, so a binding that sets either is left out.
    if (count !== undefined) return undefined;
    if (id === "devtools.move") return op_named("devtools", args["direction"]);
    if (id === "devtools.search") return op_named("devtools", `search_${String(args["step"])}`);
    if (id === "devtools.tool") return op_named("devtools", `tool_${String(args["direction"])}`);
    if (id === "devtools.hints") return "hints";
    if (id === "devtools.visual") return "visual";
    if (id === "tab.next") return "tab_next";
    if (id === "tab.prev") return "tab_prev";
    if (id === "cmdline.open") return args["text"] === undefined || args["text"] === "" ? "cmdline" : undefined;
    if (id === "help.whichkey") return "which_key";
    return undefined;
  },
};

// A leaf of one plain step: no guard, capture, register or prompt, which the module cannot answer off a page.
function invocation_of(leaf: TreeLeaf, check_args: CheckCommandArgs): Invocation | undefined {
  if (leaf.when_focus !== undefined || leaf.when_present !== undefined || leaf.otherwise !== undefined || leaf.otherwise_page !== undefined) return undefined;
  const steps = leaf.steps.filter((step) => !step.leave);
  const step = steps.length === 1 ? steps[0] : undefined;
  if (!step || step.capture !== undefined || step.register !== undefined || step.invocation.prompt !== undefined) return undefined;
  const args = check_args(step.invocation.id, step.invocation.args);
  return args && { id: step.invocation.id, args, ...(step.invocation.count !== undefined && { count: step.invocation.count }) };
}

// The modes whose cut was logged, so a sync on every tab change logs it once.
const warned_cuts = new Set<string>();

// The rows of each of `hello_modes`, the modes whose feature the module said in its hello, and of each mode with no feature (KEYMAP_MODE_FEATURES), in key order. A mode the keymap does not bind gets no rows, so its surface keeps the fixed keys. Undefined with no current keymap or no mode left.
export function keymap_mode_rows_of(keymap: CompiledKeymap | undefined, check_args: CheckCommandArgs, hello_modes: readonly KeymapModeName[]): KeymapModes | undefined {
  const current = current_keymap(keymap);
  if (current === undefined) return undefined;
  const tables: Record<string, { keys: string[]; op: string }[]> = {};
  for (const name of KEYMAP_MODE_NAMES) {
    if (KEYMAP_MODE_FEATURES[name] !== undefined && !hello_modes.includes(name)) continue;
    const root = (current.modes as Record<string, TreeNode | undefined>)[name];
    if (root?.kind !== "branch") continue;
    const rows: { keys: string[]; op: string }[] = [];
    const walk = (node: TreeNode, keys: string[]): void => {
      if (node.kind === "branch") {
        if (keys.length < MAX_SEQUENCE_KEYS) for (const [key, child] of Object.entries(node.children)) if (key !== "") walk(child, [...keys, key]);
        return;
      }
      const invocation = invocation_of(node, check_args);
      const op = invocation && OP_OF[name](invocation);
      if (op !== undefined) rows.push({ keys, op });
    };
    walk(root, []);
    if (rows.length > MAX_KEY_ROWS && !warned_cuts.has(name)) {
      warned_cuts.add(name);
      console.warn(`DesertFox: the browser module takes only the first ${MAX_KEY_ROWS} ${name} mode keys in key order, and the other ${rows.length - MAX_KEY_ROWS} do nothing there`);
    }
    tables[name] = rows.sort((a, b) => (a.keys.join(" ") < b.keys.join(" ") ? -1 : 1)).slice(0, MAX_KEY_ROWS);
  }
  return keymap_modes_of(tables);
}
