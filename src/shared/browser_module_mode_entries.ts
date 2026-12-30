// The module commands that enter a mode of the module itself. One table, read by a key leaf (`native_leaf` in browser_module_scope.ts), by the module's `mode.start` request and by the extension's typed `:mode` line (background/browser_module_mode_line.ts), so a mode maps to the same command whichever way it starts.

import type { NativeLeaf, StartMode } from "./browser_module_protocol.ts";

type ModeEntry = Pick<NativeLeaf, "native" | "args">;

// Caret and visual mode: the commands of the `visual_mode` feature.
export const MODE_ENTRIES: Readonly<Record<string, ModeEntry>> = {
  caret: { native: "mode.caret", args: {} },
  visual: { native: "mode.visual", args: { line: 0 } },
  visual_line: { native: "mode.visual", args: { line: 1 } },
};

// Insert and ignore mode are the module's own `mode.set`, a command of the `mode_keys` feature. A key leaf reaches them through the generic native path, so they stay out of `MODE_ENTRIES`.
export const START_MODE_ENTRIES: Readonly<Record<StartMode, ModeEntry>> = {
  ...(MODE_ENTRIES as Readonly<Record<"caret" | "visual" | "visual_line", ModeEntry>>),
  insert: { native: "mode.set", args: { mode: "insert" } },
  ignore: { native: "mode.set", args: { mode: "ignore" } },
};
