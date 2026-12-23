// The stop key of a macro recording. While a macro records, the key that started it stops it, as in vim.
// A page swaps it in its own keymap, in normal and in vim mode (`site/page_keymap_resolve.ts`). The browser module's tree and the check of its `run` request swap it here, so a locked page stops a recording the same way.

import { ANY_KEY, current_keymap } from "./prefix_tree.ts";
import type { CompiledKeymap, TreeBranch, TreeLeaf } from "./prefix_tree.ts";

export const STOP_LEAF: TreeLeaf = { kind: "leaf", label: "Stop recording", steps: [{ invocation: { id: "macro.stop" }, runs_in: "background", count_rule: "ignore" }] };

// The record key waits for a register name, so it is a branch whose one child is the capture leaf. Where the user put the key does not matter.
export function with_stop_for_record(node: TreeBranch): TreeBranch {
  const children = Object.fromEntries(
    Object.entries(node.children).map(([token, child]) => {
      if (child.kind === "leaf") return [token, child];
      const capture = child.children[ANY_KEY];
      return [token, capture?.kind === "leaf" && capture.steps[0]?.invocation.id === "macro.record" ? STOP_LEAF : with_stop_for_record(child)];
    }),
  );
  return { ...node, children };
}

// The keymap with the stop key in its normal tree while `recording`, else the keymap itself.
export function keymap_while_recording(keymap: CompiledKeymap | undefined, recording: boolean): CompiledKeymap | undefined {
  const current = current_keymap(keymap);
  const normal = current?.modes.normal;
  return recording && current && normal ? { ...current, modes: { ...current.modes, normal: with_stop_for_record(normal) } } : keymap;
}
