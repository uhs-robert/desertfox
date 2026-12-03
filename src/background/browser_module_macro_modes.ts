// The key rows of the module's own modes that a macro records and replays on a locked page (see docs/design/browser_module.md, "Keys on locked pages", the recording points).
// A mode joins `MACRO_MODE_TABLES` with the module feature that reports and replays its keys. Until then its keys record nothing, and its steps stop a locked replay with "needs a page DesertFox runs on".

import { CARET_KEY_MODES, module_key_rows } from "../shared/browser_module_protocol.ts";
import type { MacroMode, ModuleHello } from "../shared/browser_module_protocol.ts";
import { mode_leaf_at } from "../shared/browser_module_scope.ts";
import type { CheckCommandArgs } from "../shared/browser_module_scope.ts";
import type { BoundInvocation } from "../shared/invocation.ts";
import type { CompiledKeymap } from "../shared/prefix_tree.ts";
import { item_rows_of } from "./browser_module_item_keys.ts";
import { caret_leaf_keys_of, caret_rows_of } from "./browser_module.ts";
import { media_rows_of } from "./browser_module_media_keys.ts";

// `record`: the keys whose leaf the extension records when the module reports them. `replay`: the keys a replay may send the module, a subset of `record`.
export type MacroModeRows = { record: string[][]; replay: string[][] };
// `hello` is the module's, so a table has the rows that module was sent.
export type MacroModeTable = (keymap: CompiledKeymap | undefined, check_args: CheckCommandArgs, hello?: ModuleHello) => MacroModeRows | undefined;

// The item presses that may wait for the user's own Enter on a page control, which a replay cannot give. They record, so the macro replays whole on a web page, and a locked replay stops at them.
const WAITS_FOR_USER_ENTER: Readonly<Record<string, readonly unknown[]>> = { "page.item_action": ["open", "open_background", "toggle", "toggle_range", "open_range"] };
const waits_for_user_enter = ({ id, args }: BoundInvocation): boolean => WAITS_FOR_USER_ENTER[id]?.includes(args?.["action"]) === true;

const ESCAPE: readonly string[] = ["<Escape>"];
// The module ends caret mode on Escape and takes a visual mode back to caret mode with no step, so a leaf that enters another mode (`mode.set visual`) is no leave and records nothing.
const leaves_mode = ({ id, args }: BoundInvocation): boolean => id === "mode.escape" || (id === "mode.set" && args?.["mode"] === "normal");

// The rows of a mode from its table's key lists. A mode whose table leaves out Escape, because the module always takes it, records Escape when the keymap's mode binds it to a leave. No replay row holds a press that waits for the user's Enter.
export function macro_rows_of(keymap: CompiledKeymap | undefined, mode: MacroMode, table_keys: readonly string[][]): MacroModeRows {
  const plain_steps = (keys: readonly string[]) => (mode_leaf_at(keymap, mode, keys)?.steps ?? []).filter((step) => !step.leave).map((step) => step.invocation);
  const escape_bound = !table_keys.some((keys) => keys.join(" ") === ESCAPE[0]) && plain_steps(ESCAPE).length > 0 && plain_steps(ESCAPE).every(leaves_mode);
  const record = [...table_keys.map((keys) => [...keys]), ...(escape_bound ? [[...ESCAPE]] : [])];
  return { record, replay: record.filter((keys) => !plain_steps(keys).some(waits_for_user_enter)) };
}

// The media mode's which-key row shows a list and records nothing. Its `info` row is the one a module with `media_info` gets.
const media_table: MacroModeTable = (keymap, check_args) => {
  const keys = media_rows_of(keymap, undefined, check_args, false, true)?.rows.map((row) => row.keys);
  return keys && macro_rows_of(keymap, "media", keys);
};

// An item mode's rows are the ones in the state's `item_keys`. A row the module cannot run (op `none`) records and replays nothing.
const item_table = (mode: "item" | "item_visual"): MacroModeTable => (keymap, check_args) => {
  const rows = item_rows_of(keymap, check_args)?.[mode];
  return rows && macro_rows_of(keymap, mode, rows.filter(({ op }) => op !== "none").map(({ keys }) => keys));
};

// The caret, visual and line visual modes read the tables the module runs (`caret_rows_of`), which hold only the keys with a module op. A find row (`f`) waits for its character, so its record row ends in ANY_KEY, the character the module reports with it. The row of the key list shows a list and records nothing.
const caret_tables = Object.fromEntries(CARET_KEY_MODES.map((mode): [MacroMode, MacroModeTable] => [mode, (keymap, check_args, hello) => macro_rows_of(keymap, mode, caret_rows_of(keymap, check_args, module_key_rows(hello))?.[mode]?.filter(({ op }) => op !== "which_key").map(caret_leaf_keys_of) ?? [])]));

export const MACRO_MODE_TABLES: Partial<Record<MacroMode, MacroModeTable>> = { ...caret_tables, media: media_table, item: item_table("item"), item_visual: item_table("item_visual") };

export function macro_mode_rows(keymap: CompiledKeymap | undefined, check_args: CheckCommandArgs, tables = MACRO_MODE_TABLES, hello?: ModuleHello): Partial<Record<MacroMode, MacroModeRows>> {
  const rows: Partial<Record<MacroMode, MacroModeRows>> = {};
  for (const [mode, table] of Object.entries(tables) as [MacroMode, MacroModeTable][]) {
    const found = table(keymap, check_args, hello);
    if (found) rows[mode] = found;
  }
  return rows;
}
