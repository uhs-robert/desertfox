// `q` and `@` in the visual modes of vim mode, which a page's keymap holds beside the user's own keys.

import { STOP_LEAF } from "./macro_stop_key.ts";
import { capture_branch } from "./prefix_tree.ts";
import type { LeafStep, TreeBranch } from "./prefix_tree.ts";

const macro_branch = (id: string, count_rule: LeafStep["count_rule"]): TreeBranch => capture_branch({ kind: "leaf", steps: [{ ...STOP_LEAF.steps[0]!, invocation: { id }, count_rule, capture: "reg" }] });

// Visual mode reads `q` and `@` itself and always runs the macro commands with them, whatever the user bound to those keys. It gives them back as these two tokens (`vim_session/vim_macro.ts`), which no key press makes.
export const VISUAL_MACRO_KEYS = { "<q>": macro_branch("macro.record", "ignore"), "<@>": macro_branch("macro.play", { param: "count" }) };

export const with_visual_macro_keys = (vim: TreeBranch): TreeBranch => ({ ...vim, children: { ...vim.children, ...VISUAL_MACRO_KEYS } });
