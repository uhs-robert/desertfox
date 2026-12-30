// The extension side of the browser module channel (`src/shared/browser_module_protocol.ts`). While the `browser_module` setting is on, it keeps the module's state in `storage.session`:
// the toolbar switch, the single-key bindings and the locked-page key tree the module may run, and per tab the mode and whether DesertFox is live there. It also reads the module's hello and records what became of it.
// Everything here is a copy rebuilt from stored data (the keymap, the disabled flag, the tab mode records), so a background restart loses nothing. An extension reload empties `storage.session`, and the module then claims nothing until the start writes the state again.

import { resolve_mode_parents } from "../shared/keys/mode_parents.ts";
import { ANY_KEY, COMPILED_KEYMAP_STORAGE_KEY, current_keymap, LIVE_KEY } from "../shared/prefix_tree.ts";
import type { CompiledKeymap, TreeBranch, TreeLeaf, TreeNode } from "../shared/prefix_tree.ts";
import type { BadgeMode, CommandMeta, Mode, VimBadgeMode } from "../shared/command.ts";
import { RuntimeRefusal } from "../shared/command.ts";
import { panel_after_prefix, workspace_slots_of } from "./list_keys.ts";
import { ADDON_PANEL_KEYS, ADDON_POPUP_KEYS, only_own_keys, only_panel_list_keys } from "../shared/key_sets.ts";
import { place_of } from "./surfaces.ts";
import type { CommandPlace } from "./surfaces.ts";
import type { OwnKeys } from "../shared/key_sets.ts";
import type { WhichKeyPanel } from "../shared/messages/content.ts";
import { CONFIG_STATUS_STORAGE_KEY, DISABLED_STORAGE_KEY, MACRO_RECORDING_PRIVATE_STORAGE_KEY, MACRO_RECORDING_STORAGE_KEY, TAB_MODE_STORAGE_PREFIX } from "../shared/config/storage_keys.ts";
import type { DevtoolsAction, DevtoolsKeyRow, WhichKeyRootMode, ItemKeys, ItemKeyMode, GrabKeyRow, AddressTree, BarConfig, ModuleNoticeId, CaretKeyMode, CaretKeyOp, CaretKeyRow, CaretKeys, BarFields, BarToast, InsertKeyCommandId, InsertKeyRow, HintModeKeyRow, VimFieldKeys, KeyRow, KindTable, SidebarKeyRow, TabRangeKeyRow, ModuleArgs, ModuleMessage, ModuleReply, ModuleRequest, ModuleState, ModuleStatus, ScopeNode, ScopeTree, TabState, WhichKeyModeSource, WhichKeyTable, WhichKeyTablePanel, WhichKeyLimits, KeymapModeName, KeymapModes, ModuleHello, ReplayField } from "../shared/browser_module_protocol.ts";
import {
  BROWSER_MODULE_HELLO_STORAGE_KEY,
  BROWSER_MODULE_PROTOCOL_VERSION,
  BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY,
  BROWSER_MODULE_FROM_MODULE_STORAGE_KEY,
  BROWSER_MODULE_STATE_STORAGE_KEY,
  BROWSER_MODULE_STATUS_STORAGE_KEY,
  bar_config_of,
  bar_fields_of,
  bar_theme_of,
  ui_style_of,
  CARET_KEY_MODES,
  caret_keys_of,
  is_reserved_caret_key,
  DEVTOOLS_FLAGGED_KEYS,
  DEVTOOLS_TOOL_SECOND_KEYS,
  DEVTOOLS_TREE_KEYS,
  DEVTOOLS_VISUAL_KEYS,
  DEVTOOLS_CMDLINE_KEY,
  has_hello_feature,
  KEYMAP_MODE_FEATURES,
  KEYMAP_MODE_NAMES,
  DEVTOOLS_ROWS_LIST,
  validate_module_hello,
  HELLO_MIN_INTERVAL_MS,
  MESSAGE_MIN_GAP_MS,
  is_sidebar_command_id,
  CHROME_HINT_COMMAND_ID,
  NORMAL_ONCE_COMMAND_ID,
  chrome_hint_keys_of,
  hint_mode_keys_of,
  MAX_HINT_MODE_KEYS,
  MAX_CHROME_HINT_BINDINGS,
  MAX_CHROME_HINT_KEY_TOKENS,
  MAX_SIDEBAR_KEY_TOKENS,
  sidebar_keys_of,
  STRIP_FIND_COMMAND_IDS,
  STRIP_MARKS_COMMAND_IDS,
  STRIP_TAB_KEYS_COMMAND_IDS,
  STRIP_DROP_COMMAND_IDS,
  SIDEBAR_ONCE_KIND,
  HELD_KEYS_TAKE_KIND,
  MAX_HELD_KEY_CHARS,
  tab_range_keys_of,
  normal_once_keys_of,
  focus_keys_of,
  MAX_PANE_GROUPS,
  MAX_SIDEBAR_GROUPS,
  pane_groups_of,
  sidebar_groups_of,
  MAX_NORMAL_ONCE_KEYS,
  MAX_FOCUS_KEYS,
  insert_keys_of,
  vim_field_keys_of,
  INSERT_SEQUENCE_COMMAND_IDS,
  MAX_INSERT_SEQUENCE_KEYS,
  INSERT_KEY_COMMAND_IDS,
  MAX_INSERT_KEY_ROWS,
  MODE_KEY_COMMAND_IDS,
  MAX_KEY_ROWS,
  module_key_rows,
  module_which_key_limits,
  module_tab_range_rows,
  module_reads_style,
  MAX_NOTICE_COUNT,
  MAX_STATE_TABS,
  MAX_STATE_SURFACES,
  MODULE_NOTICES,
  NOTICE_MIN_GAP_MS,
  MAX_TOAST_CHARS,
  status_of_hello,
  EXTENSION_TO_MODULE_KINDS,
  message_list_bytes,
  reply_fits,
  MAX_MESSAGES,
  MODULE_TO_EXTENSION_KINDS,
  validate_message,
  validate_message_list,
  VISUAL_REPORT_MODES,
  MAX_NOTICE_COUNTS,
  MEDIA_MODE_ACTIONS,
  validate_module_state,
  surfaces_of,
  validate_scope_tree,
  json_bytes,
  DEFAULT_CHAT_PROMPT,
  ROOT_LIST_COMMAND_ID,
  MAX_KEY_CHARS,
  MAX_WHICH_KEY_BYTES,
  MAX_WHICH_KEY_DELAY_MS,
  MAX_WHICH_KEY_LABEL_CHARS,
  LEGACY_MAX_WHICH_KEY_PANELS,
  MAX_WHICH_KEY_PANELS,
  MAX_WHICH_KEY_MODE_PANELS,
  MAX_WHICH_KEY_ROWS,
  MAX_WORKSPACE_SLOT,
  LEGACY_MAX_WHICH_KEY_KEYMAP_MODES,
  WHICH_KEY_LIST_MODES,
  FIND_CHAR_OPS,
  VISUAL_ONLY_OPS,
  MAX_WHICH_KEY_SKIP,
  MAX_WHICH_KEY_TITLE_PARTS,
  which_key_table_of,
} from "../shared/browser_module_protocol.ts";
import { DEFAULT_SETTINGS, DEFAULT_TOAST_ERROR_MS, DEFAULT_TOAST_MS } from "../shared/default_settings.ts";
import type { ToastKind } from "../shared/messages/tab.ts";
import { keymap_while_recording } from "../shared/macro_stop_key.ts";
import { address_trees_of_keymap, HINT_LINE_WORD, hint_features_of, MODE_COMMAND_ID, native_allowed_by, native_leaf, page_hint_action_of, range_run_of, scope_tree_of } from "../shared/browser_module_scope.ts";
import type { CheckCommandArgs, HintFeatures } from "../shared/browser_module_scope.ts";
import { THEME_STORAGE_KEY } from "../shared/theme/apply.ts";
import { grab_rows_of } from "./browser_module_grab_keys.ts";
import { media_rows_of } from "./browser_module_media_keys.ts";
import { item_rows_of } from "./browser_module_item_keys.ts";
import { keymap_mode_rows_of } from "./browser_module_keymap_modes.ts";
import { window_rows_of } from "./window_keys.ts";
import { is_reply, is_too_old, MAX_ERROR_CHARS } from "../shared/browser_module_protocol.ts";
import { UI_STYLE_NAMES } from "../shared/ui_style_names.ts";
import { touches_settings } from "../shared/storage_watch.ts";
import { keep_chain, warn_and_go } from "../shared/swallow.ts";
import { is_chord } from "../shared/keys/token.ts";
import { badge_of_record, mode_of_record } from "./tab_modes.ts";
import type { TabModeRecord } from "./tab_modes.ts";

type SessionStorage = Pick<typeof browser.storage.session, "get" | "set" | "remove">;

export type { CheckCommandArgs } from "../shared/browser_module_scope.ts";

// A leaf the module may run: one step, no guard, no key to wait for, and a command from the protocol's list whose args the registry accepts. Anything else stays with the content script.
// The mode commands stay out of the rows: a table that is capped at MAX_KEY_ROWS could push a scroll key out, and the module's own fallbacks cover them where no tree is.
function row_of(key: string, node: TreeNode, check_args: CheckCommandArgs): KeyRow | undefined {
  const native = node.kind === "leaf" ? native_leaf(node, check_args, (id) => !(MODE_KEY_COMMAND_IDS as readonly string[]).includes(id)) : undefined;
  // Caret and visual mode are `mode.set` leaves that become module commands, so the id test above does not see them.
  return native && !native.native.startsWith("mode.") ? { key, id: native.native, args: native.args } : undefined;
}

// The single-key normal bindings the module may run, in key order. The scope tree beside them holds sequences and counts, for a module that reads it.
export function key_rows_of(keymap: CompiledKeymap | undefined, check_args: CheckCommandArgs): KeyRow[] {
  const children = keymap?.modes.normal?.children ?? {};
  const rows = Object.entries(children).flatMap(([key, node]) => row_of(key, node, check_args) ?? []);
  return rows.sort((a, b) => (a.key < b.key ? -1 : 1)).slice(0, MAX_KEY_ROWS);
}

// `page.send_key` as the insert table takes it: a plain Escape to the focused element, with every other arg at its default.
const sends_plain_escape = (args: Record<string, unknown>): boolean =>
  args["key"] === "Escape" && args["key_code"] === 27 && (args["target"] === undefined || args["target"] === "") && args["times"] === 1 && ["ctrl", "shift", "alt", "meta", "keypress", "focus"].every((name) => args[name] === false);

// `<C-r>` is a branch whose one child is the capture of the register name, since `register.paste` takes the name as a key. The module waits for that next key itself.
const is_register_paste_branch = (node: TreeNode): boolean => {
  if (node.kind !== "branch") return false;
  const only = Object.entries(node.children);
  const [token, leaf] = only[0] ?? [];
  if (only.length !== 1 || token !== "" || leaf?.kind !== "leaf" || leaf.steps.length !== 1 || leaf.when_focus !== undefined || leaf.when_present !== undefined || leaf.otherwise !== undefined || leaf.otherwise_page !== undefined) return false;
  const step = leaf.steps[0]!;
  return step.invocation.id === "register.paste" && step.capture === "name" && step.register === undefined && step.invocation.prompt === undefined;
};

const insert_path_of = (row: InsertKeyRow): string => ("keys" in row ? row.keys.join(" ") : row.key);

// The keymap's insert mode, as the keys the module takes in a text field: keys whose leaf runs one command of the protocol's fixed list. Other rows (such as the external editor) stay with the page code. A sequence such as `jk` is a row with `keys` and goes out only with `sequences` (a module with the `insert_seq` feature), and only when it ends in a leaf of INSERT_SEQUENCE_COMMAND_IDS. Undefined when there is no current keymap, so the module keeps its plain Escape.
export function insert_rows_of(keymap: CompiledKeymap | undefined, check_args: CheckCommandArgs, sequences = false): InsertKeyRow[] | undefined {
  const current = current_keymap(keymap);
  if (current === undefined) return undefined;
  // The compiler drops an insert mode whose keys were all unbound. The empty table says so, and the module then blurs no field and ends no insert mode on its own Escape.
  const insert_tree = (current.modes as Record<string, TreeNode | undefined>)["insert"];
  if (insert_tree?.kind !== "branch") return [];
  const rows: InsertKeyRow[] = [];
  const walk = (node: TreeNode, keys: string[]): void => {
    if (is_register_paste_branch(node)) {
      if (keys.length === 1) rows.push({ key: keys[0]!, id: "register.paste" });
      return;
    }
    if (node.kind === "branch") {
      if (sequences && keys.length < MAX_INSERT_SEQUENCE_KEYS) for (const [key, child] of Object.entries(node.children)) if (key !== "") walk(child, [...keys, key]);
      return;
    }
    if (node.steps.length !== 1 || node.when_focus !== undefined || node.when_present !== undefined || node.otherwise !== undefined || node.otherwise_page !== undefined) return;
    const { invocation, capture, register } = node.steps[0]!;
    if (capture !== undefined || register !== undefined || invocation.prompt !== undefined || !(INSERT_KEY_COMMAND_IDS as readonly string[]).includes(invocation.id)) return;
    const args = check_args(invocation.id, invocation.args);
    if (args === undefined || (invocation.id === "page.send_key" && !sends_plain_escape(args))) return;
    const id = invocation.id as InsertKeyCommandId;
    if (keys.length === 1) rows.push({ key: keys[0]!, id });
    else if ((INSERT_SEQUENCE_COMMAND_IDS as readonly string[]).includes(id)) rows.push({ keys, id });
  };
  for (const [key, node] of Object.entries(insert_tree.children)) walk(node, [key]);
  return insert_keys_of(rows.sort((a, b) => (insert_path_of(a) < insert_path_of(b) ? -1 : 1)).slice(0, MAX_INSERT_KEY_ROWS)) ?? [];
}

// The keys of a vim session in a search box of the history or bookmarks sidebar: the one-key leaves of insert mode that run `vim.enter`, those of vim mode that run `mode.escape`, and the chords of vim mode that begin a `vim.*` binding. Any other chord stays Firefox's there.
export function vim_field_keys_of_keymap(keymap: CompiledKeymap | undefined, escape: boolean): VimFieldKeys | undefined {
  const current = current_keymap(keymap);
  const modes = current?.modes as Record<string, TreeNode | undefined> | undefined;
  const leaf_id = (node: TreeNode | undefined): string | undefined => (node?.kind === "leaf" && node.steps.length === 1 ? node.steps[0]!.invocation.id : undefined);
  const keys_of = (tree: TreeNode | undefined, wanted: (node: TreeNode) => boolean): string[] => (tree?.kind === "branch" ? Object.entries(tree.children).flatMap(([key, node]) => (key !== "" && wanted(node) ? [key] : [])) : []);
  const runs_vim = (node: TreeNode): boolean => (node.kind === "leaf" ? node.steps.every((step) => step.invocation.id.startsWith("vim.")) : Object.values(node.children).some(runs_vim));
  const enter = keys_of(modes?.insert, (node) => leaf_id(node) === "vim.enter");
  if (enter.length === 0 && !escape) return undefined;
  return vim_field_keys_of({ escape, enter, leave: keys_of(modes?.vim, (node) => leaf_id(node) === "mode.escape"), chords: keys_of(modes?.vim, runs_vim).filter(is_chord) });
}

// The key that closed the focused tab in an older module's sidebar.
const OLD_MODULE_CLOSE_KEY = "d";

// The sidebar mode's keys of one or two tokens (`gg`) whose leaf runs one sidebar command, in key order. The rest of the mode stays out: the module runs nothing else there.
// The `strip_find`, `strip_marks`, `strip_tab_keys` and `strip_drop` commands go only to a module that says that hello feature, since an older module knows none of their ids.
// An older module cannot duplicate, so a `sidebar.duplicate` row stays out, and its key goes on as an unbound key there. The default `d` is the exception: it keeps the close it had there until the module is installed again.
export function sidebar_rows_of(keymap: CompiledKeymap | undefined, check_args: CheckCommandArgs, strip_find = false, strip_marks = false, strip_tab_keys = false, strip_drop = false): SidebarKeyRow[] {
  const sidebar_tree = (keymap?.modes as Record<string, TreeNode | undefined> | undefined)?.sidebar;
  const rows: SidebarKeyRow[] = [];
  const walk = (node: TreeNode | undefined, keys: string[]): void => {
    if (node === undefined) return;
    if (node.kind === "branch") {
      if (keys.length < MAX_SIDEBAR_KEY_TOKENS) for (const [key, child] of Object.entries(node.children)) walk(child, [...keys, key]);
      return;
    }
    if (keys.length === 0 || node.steps.length !== 1 || node.when_focus !== undefined || node.when_present !== undefined || node.otherwise !== undefined || node.otherwise_page !== undefined) return;
    const { invocation, capture, register } = node.steps[0]!;
    if (capture !== undefined || register !== undefined || invocation.prompt !== undefined || !is_sidebar_command_id(invocation.id) || !check_args(invocation.id, invocation.args)) return;
    if (!strip_tab_keys && invocation.id === "sidebar.duplicate") {
      if (keys.join(" ") === OLD_MODULE_CLOSE_KEY) rows.push({ keys, id: "sidebar.close_item" });
      return;
    }
    if ((strip_find || !STRIP_FIND_COMMAND_IDS.includes(invocation.id)) && (strip_marks || !STRIP_MARKS_COMMAND_IDS.includes(invocation.id)) && (strip_tab_keys || !STRIP_TAB_KEYS_COMMAND_IDS.includes(invocation.id)) && (strip_drop || !STRIP_DROP_COMMAND_IDS.includes(invocation.id))) rows.push({ keys, id: invocation.id });
  };
  walk(sidebar_tree, []);
  const sorted = rows.sort((a, b) => (a.keys.join(" ") < b.keys.join(" ") ? -1 : 1)).slice(0, MAX_KEY_ROWS);
  return sidebar_keys_of(sorted) ?? [];
}

// ---- The tab range in the vertical strip: `v` there starts it, and the keys of the `tab_visual` mode drive it, each sent back by the module (`range_run_of`).

// The `tab_visual` keys of one or two tokens that the strip's range runs, in key order. Each leaf's args must pass the schema, as for the sidebar table.
// `row_limit` is what the module's hello says it reads (`module_tab_range_rows`).
export function tab_range_rows_of(keymap: CompiledKeymap | undefined, check_args: CheckCommandArgs, row_limit = MAX_KEY_ROWS): TabRangeKeyRow[] {
  const range_tree = (current_keymap(keymap)?.modes as Record<string, TreeNode | undefined> | undefined)?.["tab_visual"];
  const rows: TabRangeKeyRow[] = [];
  const container_rows: TabRangeKeyRow[] = [];
  const walk = (node: TreeNode | undefined, keys: string[]): void => {
    if (node?.kind === "branch") {
      if (keys.length < MAX_SIDEBAR_KEY_TOKENS) for (const [key, child] of Object.entries(node.children)) walk(child, [...keys, key]);
      return;
    }
    const run = range_run_of(keymap, "tab_visual", keys);
    // The prompted step's args are checked once the line has its text.
    if (!run || node?.kind !== "leaf" || !node.steps.every(({ invocation }) => invocation === run.line || check_args(invocation.id, invocation.args))) return;
    const reopens = node.steps.some(({ invocation }) => invocation.id === "tab.act" && invocation.args?.["action"] === "reopen");
    (reopens ? container_rows : rows).push({ keys, kind: run.kind, ...(run.line && { line: true as const }) });
  };
  walk(range_tree, []);
  const by_keys = (a: TabRangeKeyRow, b: TabRangeKeyRow) => (a.keys.join(" ") < b.keys.join(" ") ? -1 : 1);
  // The container rows are per user and the cap drops the whole table when passed, so they fill only the room the base rows leave and the last of them go first.
  const base = rows.sort(by_keys).slice(0, row_limit);
  const sorted = [...base, ...container_rows.sort(by_keys).slice(0, row_limit - base.length)].sort(by_keys);
  return tab_range_keys_of(sorted) ?? [];
}

// ---- Caret and visual mode on a parent-process about: page: the module runs the moves itself, from these tables.

// The op the module runs for a leaf's checked args, or undefined for a command it has no op for (a page find). A yank into a register stays out: registers live in the extension.
function caret_op_of(id: string, args: Record<string, unknown>): CaretKeyOp | undefined {
  if (id === "visual.act") {
    if (args["action"] === "swap") return "swap";
    if (args["action"] === "menu") return "menu";
    if (args["action"] === "ask") return `ask_${(args["prompt"] as string | undefined) || DEFAULT_CHAT_PROMPT}` as CaretKeyOp;
    return args["action"] === "yank" && (args["register"] ?? "") === "" ? "yank" : undefined;
  }
  if (id === "visual.object") {
    const inner = args["scope"] === "inner";
    if (args["object"] === "sentence") return inner ? "object_sentence_inner" : "object_sentence";
    return inner ? "object_word_inner" : "object_word";
  }
  if (id === "mode.set") return args["mode"] === "caret" ? "to_caret" : args["mode"] === "visual" ? "to_visual" : args["mode"] === "visual_line" ? "to_visual_line" : undefined;
  const back = args["direction"] === "back";
  if (id === "caret.find") return args["till"] === true ? (back ? "find_till_back" : "find_till_forward") : back ? "find_char_back" : "find_char_forward";
  if (id === ROOT_LIST_COMMAND_ID) return "which_key";
  if (id !== "caret.move") return undefined;
  if (args["unit"] === "find_repeat") return back ? "find_repeat_back" : "find_repeat";
  const big = args["big"] === true;
  if (args["unit"] === "word" && big) return back ? "big_word_back" : "big_word_forward";
  if (args["unit"] === "word_end") return big ? (back ? "big_word_end_back" : "big_word_end_forward") : back ? "word_end_back" : "word_end_forward";
  if (big) return undefined;
  switch (args["unit"]) {
    case "char":
      return back ? "char_back" : "char_forward";
    case "line":
      return back ? "line_up" : "line_down";
    case "word":
      return back ? "word_back" : "word_forward";
    // The page ignores the direction of the line and text ends, so the module does too.
    case "line_start":
      return "line_start";
    case "line_first":
      return "line_first";
    case "line_end":
      return "line_end";
    case "start":
      return "text_start";
    case "end":
      return "text_end";
    default:
      return undefined;
  }
}

// The modes whose cut was logged, so a sync on every tab change logs it once.
const warned_caret_cuts = new Set<string>();

// The keys from the mode's tree to the leaf of a row: a find row ends before its character.
export const caret_leaf_keys_of = ({ keys, op }: CaretKeyRow): string[] => (FIND_CHAR_OPS.includes(op) ? [...keys, ANY_KEY] : keys);

// Each caret mode's keys of one or two tokens whose plain leaf runs one command with a module op, in key order, with the rows of the key list last, so a cut drops them before any move. The reserved keys stay out (arrows and Escape). Undefined with no current keymap, so the module keeps its fixed tables. A mode the compiler dropped, because the user unbound all its keys, gets an empty table.
export function caret_rows_of(keymap: CompiledKeymap | undefined, check_args: CheckCommandArgs, row_limit = MAX_KEY_ROWS): CaretKeys | undefined {
  const current = current_keymap(keymap);
  if (current === undefined) return undefined;
  const tables: CaretKeys = {};
  for (const mode of CARET_KEY_MODES) {
    const rows: CaretKeyRow[] = [];
    const walk = (node: TreeNode | undefined, keys: string[]): void => {
      if (node?.kind === "branch") {
        if (keys.length < MAX_SIDEBAR_KEY_TOKENS) for (const [key, child] of Object.entries(node.children)) walk(child, [...keys, key]);
        return;
      }
      if (node === undefined || keys.length === 0 || keys.some(is_reserved_caret_key) || node.steps.length !== 1 || node.when_focus !== undefined || node.when_present !== undefined || node.otherwise !== undefined || node.otherwise_page !== undefined) return;
      const { invocation, capture } = node.steps[0]!;
      // A find's leaf waits under ANY_KEY for its character, which the module reads itself, so the row is the keys before it. Its other child repeats a live find, which the module has no highlights for.
      const captures_char = capture === "char" && invocation.id === "caret.find" && keys.at(-1) === ANY_KEY && keys.length > 1;
      if ((capture !== undefined && !captures_char) || keys.includes(LIVE_KEY) || invocation.prompt !== undefined) return;
      // The validator wants the character, and any one gives the same op.
      const args = check_args(invocation.id, captures_char ? { ...invocation.args, char: "x" } : invocation.args);
      const op = args && caret_op_of(invocation.id, args);
      if (op) rows.push({ keys: captures_char ? keys.slice(0, -1) : keys, op });
    };
    walk((current.modes as Record<string, TreeNode | undefined>)[mode], []);
    if (rows.length > row_limit && !warned_caret_cuts.has(mode)) {
      warned_caret_cuts.add(mode);
      console.warn(`DesertFox: locked pages take only the first ${row_limit} ${mode} mode keys in key order, and the other ${rows.length - row_limit} do nothing there`);
    }
    const opens_list = (row: CaretKeyRow): number => Number(row.op === "which_key");
    tables[mode] = rows.sort((a, b) => opens_list(a) - opens_list(b) || (a.keys.join(" ") < b.keys.join(" ") ? -1 : 1)).slice(0, row_limit);
  }
  return caret_keys_of(tables);
}

// The normal-mode bindings that run `hint.browser` alone, as key token lists in key order. The module takes them with the focus in Firefox's own dialogs and windows, where no content script hears them.
export function chrome_hint_keys_of_keymap(keymap: CompiledKeymap | undefined): string[][] {
  const bindings: string[][] = [];
  const walk = (node: TreeNode | undefined, keys: string[]): void => {
    if (node === undefined) return;
    if (node.kind === "branch") {
      if (keys.length < MAX_CHROME_HINT_KEY_TOKENS) for (const [key, child] of Object.entries(node.children)) walk(child, [...keys, key]);
      return;
    }
    if (keys.length === 0 || node.steps.length !== 1 || node.when_focus !== undefined || node.when_present !== undefined || node.otherwise !== undefined || node.otherwise_page !== undefined) return;
    const { invocation, capture, register } = node.steps[0]!;
    if (capture === undefined && register === undefined && invocation.prompt === undefined && invocation.id === CHROME_HINT_COMMAND_ID) bindings.push(keys);
  };
  walk(keymap?.modes.normal, []);
  const sorted = bindings.sort((a, b) => (a.join(" ") < b.join(" ") ? -1 : 1)).slice(0, MAX_CHROME_HINT_BINDINGS);
  return chrome_hint_keys_of(sorted) ?? [];
}

// The `browser` chords bound to `mode.normal_once` alone, in key order.
export function normal_once_keys_of_keymap(keymap: CompiledKeymap | undefined): string[] {
  const chords = Object.entries(current_keymap(keymap)?.modes.browser?.children ?? {}).flatMap(([key, node]) => (node.kind === "leaf" && node.steps.length === 1 && node.steps[0]!.invocation.id === NORMAL_ONCE_COMMAND_ID ? [key] : []));
  return normal_once_keys_of(chords.sort().slice(0, MAX_NORMAL_ONCE_KEYS)) ?? [];
}

// The commands that move the focus on purpose. A leaf with one of them leaves the focus where it went, so the sidebar's one-shot prefix does not pull it back.
export const FOCUS_COMMAND_IDS: readonly string[] = ["pane.focus", "pane.focus_side", "browser.focus_page", "sidebar_panel.toggle", "sidebar_panel.close"];

// The key paths of the scope tree's forward leaves that run a focus command, found on the compiled normal tree.
export function focus_keys_of_keymap(keymap: CompiledKeymap | undefined, tree: ScopeTree): string[] {
  const paths: string[] = [];
  const walk = (scope: ScopeTree, node: TreeNode | undefined, path: string[]): void => {
    for (const [token, child] of Object.entries(scope.children)) {
      const compiled = node?.kind === "branch" ? node.children[token] : undefined;
      if (child === "forward") {
        if (compiled?.kind === "leaf" && compiled.steps.some((step) => FOCUS_COMMAND_IDS.includes(step.invocation.id))) paths.push([...path, token].join(" "));
      } else if (!("native" in child)) walk(child, compiled, [...path, token]);
    }
  };
  walk(tree, current_keymap(keymap)?.modes.normal, []);
  return focus_keys_of(paths.slice(0, MAX_FOCUS_KEYS)) ?? [];
}

// Modifier chords such as `<C-e>` or `<A-x>`: DevTools and the sidebar pass those on, so they never open the group.
const is_modifier_chord = (token: string): boolean => /^<[ACMDS]*[ACMD][ACMDS]*-/.test(token);

// The one-key prefixes of the compiled normal tree that are pane groups, in tree order and capped. A prefix is one when `pane.*` leaves are more than half of its children, so the default `e` counts (it also holds `ep` and `es`), a mixed prefix such as `g` or `,` with a stray pane leaf does not, and a partial move leaves both the old and the new key in the list. The module falls back to `e` when the list is empty.
export function pane_groups_of_keymap(keymap: CompiledKeymap | undefined): string[] {
  const normal = current_keymap(keymap)?.modes.normal;
  if (normal?.kind !== "branch") return [];
  const groups: string[] = [];
  for (const [token, node] of Object.entries(normal.children)) {
    if (node.kind !== "branch" || is_modifier_chord(token)) continue;
    const children = Object.values(node.children);
    const pane_leaves = children.filter((child) => child.kind === "leaf" && child.steps.some((step) => step.invocation.id.startsWith("pane."))).length;
    if (pane_leaves * 2 > children.length) groups.push(token);
  }
  return pane_groups_of(groups.slice(0, MAX_PANE_GROUPS)) ?? [];
}

const CONTAINER_LEAF_IDS = ["tab.reopen_in_container", "open.url"];
const is_container_leaf = (node: TreeNode): boolean => node.kind === "leaf" && node.steps.some(({ invocation }) => CONTAINER_LEAF_IDS.includes(invocation.id) && typeof invocation.args?.["container"] === "string");
const holds_container_leaf = (node: TreeNode): boolean => (node.kind === "branch" ? Object.values(node.children).some(holds_container_leaf) : is_container_leaf(node));

// The one-key prefixes of the compiled normal tree that hold container keys (`c` and `C` by default), capped, so a remapped prefix follows. A prefix that begins a row of the sidebar table stays out: that row wins in the strip. Modifier chords stay out, as for pane groups.
export function sidebar_groups_of_keymap(keymap: CompiledKeymap | undefined, sidebar_keys: readonly SidebarKeyRow[]): string[] {
  const normal = current_keymap(keymap)?.modes.normal;
  if (normal?.kind !== "branch") return [];
  const taken = new Set(sidebar_keys.map((row) => row.keys[0]));
  const groups = Object.entries(normal.children).filter(([token, node]) => node.kind === "branch" && !is_modifier_chord(token) && !taken.has(token) && holds_container_leaf(node)).map(([token]) => token);
  return sidebar_groups_of(groups.slice(0, MAX_SIDEBAR_GROUPS)) ?? [];
}

// The single keys of hint mode bound to `mode.escape` or `help.whichkey`, for the module's sessions. A key the picker takes itself (a character, Tab, Shift-Tab, Enter, Space, Backspace) never reaches the keymap in a session, and plain Escape always ends one, so neither gets a row.
const PICKER_KEYS = new Set(["<Tab>", "<S-Tab>", "<Enter>", "<Space>", "<Backspace>", "<Escape>"]);
const HINT_MODE_OPS: Record<string, HintModeKeyRow["op"]> = { "mode.escape": "escape", "help.whichkey": "whichkey" };
export function hint_mode_keys_of_keymap(keymap: CompiledKeymap | undefined): HintModeKeyRow[] {
  const hint = keymap?.modes.hint;
  if (hint?.kind !== "branch") return [];
  const rows: HintModeKeyRow[] = [];
  for (const [key, node] of Object.entries(hint.children).sort(([a], [b]) => (a < b ? -1 : 1))) {
    if ([...key].length === 1 || PICKER_KEYS.has(key) || node.kind !== "leaf" || node.steps.length !== 1 || node.when_focus !== undefined || node.when_present !== undefined || node.otherwise !== undefined || node.otherwise_page !== undefined) continue;
    const { invocation, capture, register } = node.steps[0]!;
    const op = Object.hasOwn(HINT_MODE_OPS, invocation.id) ? HINT_MODE_OPS[invocation.id] : undefined;
    if (op !== undefined && capture === undefined && register === undefined && invocation.prompt === undefined) rows.push({ key, op });
  }
  return hint_mode_keys_of(rows.slice(0, MAX_HINT_MODE_KEYS)) ?? [];
}

// The compiled branch cut to the keys of the scope tree, so the panels list only what the module runs on a locked page, with the labels and group names of the full tree.
function branch_in_scope(branch: TreeBranch, scope: ScopeTree): TreeBranch {
  const children: Record<string, TreeNode> = {};
  for (const [token, child] of Object.entries(branch.children)) {
    const kept = Object.hasOwn(scope.children, token) ? scope.children[token] : undefined;
    if (kept === undefined) continue;
    const scoped_branch = typeof kept === "object" && "children" in kept ? kept : undefined;
    if (child.kind === "leaf" && !scoped_branch) children[token] = child;
    else if (child.kind === "branch" && scoped_branch) children[token] = branch_in_scope(child, scoped_branch);
  }
  return { ...branch, children };
}

// The scope tree with the hint keys the module starts (`hint_keys`) added as leaves, so the which-key panels list them: the tree itself leaves a hint leaf out, because the module turns it into a start. A key the page hint mapping refuses stays out, so a panel lists only hints that run.
export function tree_with_hint_keys(tree: ScopeTree, keymap: CompiledKeymap | undefined, features: HintFeatures): ScopeTree {
  const grown = structuredClone(tree);
  const set = (at: Record<string, ScopeNode>, token: string, node: ScopeNode): void => void Object.defineProperty(at, token, { value: node, enumerable: true, writable: true, configurable: true });
  for (const typed of tree.hint_keys ?? []) {
    if (!page_hint_action_of(keymap, typed, features).ok) continue;
    const tokens = typed.split(" ");
    const last = tokens.pop()!;
    let at: Record<string, ScopeNode> | undefined = grown.children;
    for (const token of tokens) {
      const next: ScopeNode | undefined = Object.hasOwn(at, token) ? at[token] : undefined;
      if (next === undefined) set(at, token, { children: {} });
      else if (typeof next === "string" || !("children" in next)) {
        at = undefined;
        break;
      }
      at = (at[token] as { children: Record<string, ScopeNode> }).children;
    }
    if (at && !Object.hasOwn(at, last)) set(at, last, "forward");
  }
  return grown;
}

// A slot number the table can carry. A higher one keeps its plain row on a locked page.
const is_table_slot = (slot: number | undefined): boolean => Number.isInteger(slot) && slot! >= 1 && slot! <= MAX_WORKSPACE_SLOT;

const shown_text = (text: string, max_chars: number): string => text.replace(/[\p{Cc}\p{Cf}]/gu, "").slice(0, max_chars);

// The page hint keys that run over sidebar rows, by the module's own rule: a tab, a background tab, a window or a copy of an address on links, and a follow on links, buttons, every box or prose. The actions and filters the sidebar refuses (hover, focus, download, text and picture copies, images, inputs) stay out.
const SIDEBAR_LINK_ACTIONS: readonly string[] = ["tab", "background", "window", "yank"];
const SIDEBAR_FOLLOW_FILTERS: readonly (string | undefined)[] = [undefined, "links", "buttons", "every", "prose"];
export function sidebar_page_hint_keys_of(keymap: CompiledKeymap | undefined, tree: ScopeTree, features: HintFeatures): string[][] {
  return (tree.hint_keys ?? []).filter((typed) => {
    const choice = page_hint_action_of(keymap, typed, features);
    if (!choice.ok) return false;
    return choice.action === "follow" ? SIDEBAR_FOLLOW_FILTERS.includes(choice.filter) : SIDEBAR_LINK_ACTIONS.includes(choice.action) && choice.filter !== "images";
  }).map((typed) => typed.split(" "));
}

// The rows of the state's own tables, which the module matches outside the tree: the sidebar table, the `hint.browser` bindings and the page hint keys the sidebar also takes, and the strip's tab range and the second keys of the DevTools `g` prefix, which the module matches in code, and the rows of the keymap modes, the item, grab and caret tables and the table pushed to DevTools, for their root lists.
export type ModeTableRows = { surface_keys?: OwnKeys; addon_popup_keys?: OwnKeys; sidebar_keys: SidebarKeyRow[]; chrome_hint_keys: string[][]; page_hint_keys?: string[][]; tab_range_keys: TabRangeKeyRow[]; devtools_keys?: readonly { keys: string; label: string }[]; keymap_modes?: KeymapModes; item_keys?: ItemKeys; grab_keys?: GrabKeyRow[]; caret_keys?: CaretKeys; media_pass?: readonly string[]; devtools_table?: readonly DevtoolsKeyRow[] };

// What the root list of DevTools calls each action of the pushed table. The rows of `tool.prefix` are its second keys instead.
const DEVTOOLS_ACTION_LABELS: Record<Exclude<DevtoolsAction, "tool.prefix">, string> = { "tree.down": "Next row", "tree.up": "Previous row", "tree.collapse": "Collapse the row", "tree.expand": "Expand the row", "hints.start": "Hints", "visual.start": "Start visual mode", "search.focus": "Search the Inspector", "search.next": "Next match", "search.prev": "Previous match", "tab.next": "Next tab", "tab.prev": "Previous tab", "cmdline.open": "Command line" };

// The rows the module takes in DevTools: those past the tree keys go only to a module whose hello names their feature, since an older module refuses a table with an action it does not know.
const devtools_table_for = (hello: ModuleHello | undefined): DevtoolsKeyRow[] => [...DEVTOOLS_TREE_KEYS, ...DEVTOOLS_FLAGGED_KEYS.flatMap(({ feature, keys }) => (has_hello_feature(hello, feature) ? keys : [])), ...(has_hello_feature(hello, "devtools_cmdline") ? [DEVTOOLS_CMDLINE_KEY] : [])];

const says_keymap_mode = (hello: ModuleHello, name: KeymapModeName): boolean => {
  const feature = KEYMAP_MODE_FEATURES[name];
  return feature !== undefined && has_hello_feature(hello, feature);
};

const node_at = (node: TreeNode | undefined, keys: string[]): TreeNode | undefined => keys.reduce<TreeNode | undefined>((at, token) => (at?.kind === "branch" && Object.hasOwn(at.children, token) ? at.children[token] : undefined), node);

// One branch of the compiled leaves on `paths`, each read from the mode tree that binds it, so a panel lists only the rows a table holds. A group takes its label from the first of `label_trees` with a labeled branch on its path.
function branch_of_rows(paths: { keys: string[]; tree: TreeNode | undefined; sent_as?: string }[], label_trees: (TreeNode | undefined)[]): TreeBranch {
  const root: TreeBranch = { kind: "branch", children: {} };
  const set = (at: TreeBranch, token: string, node: TreeNode): void => void Object.defineProperty(at.children, token, { value: node, enumerable: true, writable: true, configurable: true });
  for (const { keys, tree, sent_as } of paths) {
    const bound = node_at(tree, keys);
    if (bound?.kind !== "leaf") continue;
    // A row sent as another command shows that command, so the list says what the key does there. The bound leaf's own label and intent describe the other command.
    const leaf: TreeLeaf = sent_as === undefined || bound.steps[0]?.invocation.id === sent_as ? bound : { kind: "leaf", steps: [{ ...bound.steps[0]!, invocation: { id: sent_as } }] };
    let at: TreeBranch | undefined = root;
    for (const [index, token] of keys.slice(0, -1).entries()) {
      const next: TreeNode | undefined = Object.hasOwn(at.children, token) ? at.children[token] : undefined;
      if (next?.kind === "leaf") {
        at = undefined;
        break;
      }
      if (next === undefined) {
        const label = label_trees.map((label_tree) => node_at(label_tree, keys.slice(0, index + 1))).find((node) => node?.kind === "branch" && node.label !== undefined)?.label;
        set(at, token, { kind: "branch", children: {}, ...(label !== undefined && { label }) });
      }
      at = at.children[token] as TreeBranch;
    }
    const last = keys.at(-1)!;
    if (at && !Object.hasOwn(at.children, last)) set(at, last, leaf);
  }
  return root;
}

// Deletes panels from `panels` until at most `max` stay, the longest key paths first, and returns the paths deleted. Equal lengths go in reverse path order, so the same keymap always loses the same panels. A top-level panel goes only once no deeper one is left.
function drop_deepest_panels(panels: Record<string, WhichKeyTablePanel>, max: number): string[] {
  const depth = (path: string): number => path.split(" ").length;
  const dropped = Object.keys(panels).sort((a, b) => depth(b) - depth(a) || (a < b ? 1 : -1)).slice(0, Math.max(0, Object.keys(panels).length - max));
  for (const path of dropped) delete panels[path];
  return dropped;
}

// The first rows that fit the limit. The last plain keys go before any group, because a group row stands for many keys.
export function rows_within_limit<Row extends { more?: boolean }>(rows: readonly Row[], limit: number): Row[] {
  let over = rows.length - limit;
  const kept = [...rows].reverse().filter((row) => row.more || over-- <= 0).reverse();
  return kept.slice(0, limit);
}

const EMPTY_BRANCH: TreeBranch = { kind: "branch", children: {} };

// What `which_key_table_of_keymap` takes besides the hint features: `max_panels` is the panel count the module reads, and `media_root` says the module has the hello feature `media_which_key_root`.
export type WhichKeyTableOptions = { mode_rows?: ModeTableRows; max_panels?: number; media_root?: boolean; limits?: WhichKeyLimits };

// The which-key table for the module (`WhichKeyTable`): one panel per branch path of the scope tree, from the rows the page's panel shows, and with `mode_rows` the panel sets of `modes`. `limits` is how much of it the module reads. Over the panel limit the deepest panels are left out first. Over the byte limit the mode lists past the names every module reads go first, then the deepest panels, then the other mode lists. Undefined when which-key is off or the table still fails.
export function which_key_table_of_keymap(keymap: CompiledKeymap | undefined, tree: ScopeTree, find_command: (id: string) => (CommandMeta & CommandPlace) | undefined, features: HintFeatures, { mode_rows, max_panels = LEGACY_MAX_WHICH_KEY_PANELS, media_root = false, limits = module_which_key_limits(undefined) }: WhichKeyTableOptions = {}): WhichKeyTable | undefined {
  const normal = current_keymap(keymap)?.modes.normal;
  const delay_ms = Math.min(Math.round(keymap?.which_key_delay_ms ?? 0), MAX_WHICH_KEY_DELAY_MS);
  if (!normal || !(delay_ms >= 0)) return undefined;
  const border = keymap?.which_key_border ?? "square";
  const shown = branch_in_scope(normal, tree_with_hint_keys(tree, keymap, features));
  const panels: Record<string, WhichKeyTablePanel> = {};
  const table_panel_of = (panel: WhichKeyPanel, max_rows = MAX_WHICH_KEY_ROWS, slots?: ReadonlyMap<string, number>): WhichKeyTablePanel | undefined => {
    const rows = rows_within_limit(panel.rows, max_rows).map(({ keys: row_keys, command, more }) => ({ keys: shown_text(row_keys, MAX_KEY_CHARS), command: shown_text(command, MAX_WHICH_KEY_LABEL_CHARS), ...(more && { more: true as const }), ...(is_table_slot(slots?.get(row_keys)) && { slot: slots!.get(row_keys)! }) }));
    return rows.length > 0 ? { title: panel.title.slice(-MAX_WHICH_KEY_TITLE_PARTS).map((part) => shown_text(part, MAX_WHICH_KEY_LABEL_CHARS)), rows } : undefined;
  };
  const add_panels = (into: Record<string, WhichKeyTablePanel>, top: TreeBranch, branch: TreeBranch, path: string[]): void => {
    for (const [token, child] of Object.entries(branch.children)) {
      if (child.kind !== "branch" || token === "") continue;
      const keys = [...path, token];
      const panel = table_panel_of(panel_after_prefix(top, keys, find_command, border), MAX_WHICH_KEY_ROWS, workspace_slots_of(child));
      if (panel) Object.defineProperty(into, keys.join(" "), { value: panel, enumerable: true, writable: true, configurable: true });
      add_panels(into, top, child, keys);
    }
  };
  // A module refuses the whole table for one panel set over its limit, so a set keeps its shallowest panels.
  const panel_set_of = (name: string, branch: TreeBranch): Record<string, WhichKeyTablePanel> => {
    const set: Record<string, WhichKeyTablePanel> = {};
    add_panels(set, branch, branch, []);
    const dropped = drop_deepest_panels(set, MAX_WHICH_KEY_MODE_PANELS);
    if (dropped.length > 0) console.warn(`DesertFox: the ${name} which-key panels are over the limit of ${MAX_WHICH_KEY_MODE_PANELS} panels, so these deepest panels were left out: ${dropped.join(", ")}`);
    return set;
  };
  const modes: Partial<Record<WhichKeyModeSource, Record<string, WhichKeyTablePanel>>> = {};
  const modes_tree = current_keymap(keymap)?.modes as Record<string, TreeNode | undefined> | undefined;
  // Each keymap mode lists only the rows it sends, so a leaf the module does not run there stays off its panels. Its root list stays with a delay of 0, as the tree's does.
  const mode_lists: NonNullable<WhichKeyTable["keymap_modes"]> = {};
  for (const [name, rows] of Object.entries(mode_rows?.keymap_modes ?? {}) as [KeymapModeName, { keys: string[] }[]][]) {
    const branch = branch_of_rows(rows.map(({ keys }) => ({ keys, tree: modes_tree?.[name] })), [modes_tree?.[name]]);
    const mode_panels = delay_ms > 0 ? panel_set_of(name, branch) : {};
    const mode_root = table_panel_of(panel_after_prefix(branch, [], find_command, border));
    // The `devtools` rows have a name of their own, so a module that does not run them keeps drawing the pushed table's list under `devtools`. With every key unbound the entry still goes out, so the module draws no list of keys that do not run.
    if (mode_root || Object.keys(mode_panels).length > 0 || name === "devtools") mode_lists[name === "devtools" ? DEVTOOLS_ROWS_LIST : name] = { panels: mode_panels, ...(mode_root && { root: mode_root }) };
  }
  const mode_branches: Record<Exclude<WhichKeyModeSource, "devtools">, TreeBranch> = {
    // The sidebar lists its own rows, then the normal keys it also runs (;C and the page hint keys). Its own row wins on a shared path. The rest of the normal keys do not run there. A key that does nothing (`sidebar.inert`) is no key to show.
    sidebar: branch_of_rows([...(mode_rows?.sidebar_keys ?? []).filter(({ id }) => id !== "sidebar.inert").map(({ keys, id }) => ({ keys, tree: modes_tree?.["sidebar"], sent_as: id })), ...(mode_rows?.chrome_hint_keys ?? []).map((keys) => ({ keys, tree: normal })), ...(mode_rows?.page_hint_keys ?? []).map((keys) => ({ keys, tree: normal }))], [modes_tree?.["sidebar"], normal]),
    range: branch_of_rows((mode_rows?.tab_range_keys ?? []).map(({ keys }) => ({ keys, tree: modes_tree?.["tab_visual"] })), [modes_tree?.["tab_visual"], normal]),
    // The sidebar panel of another add-on lists the keys of its own set, as `list_keys` once did in the panel, and the sidebar keys that run there on the tab (`Eb`, `Ex`). The rest of the tab's keys run there too and stay off the list.
    surface: (mode_rows?.surface_keys && only_panel_list_keys(mode_rows.surface_keys, (invocations) => place_of(invocations, find_command, "sidebar") === "tab", normal)) ?? EMPTY_BRANCH,
    // The toolbar popup lists its own set, which is smaller than the panel's. A module below level 4 never attaches a popup, so it ignores this source.
    addon_popup: (mode_rows?.addon_popup_keys && only_own_keys(mode_rows.addon_popup_keys, normal)) ?? { kind: "branch", children: {} },
  };
  // Item, grab and the caret modes always take Escape, so their tables hold no row for it.
  const own_rows = (rows: readonly string[][], tree: TreeNode | undefined): TreeBranch => branch_of_rows([...rows, ["<Escape>"]].map((keys) => ({ keys, tree })), [tree]);
  const item_rows = (mode: ItemKeyMode): TreeBranch | undefined => {
    const rows = mode_rows?.item_keys?.[mode]?.filter(({ op }) => op !== "none");
    return rows && own_rows(rows.map(({ keys }) => keys), modes_tree?.[mode]);
  };
  const caret_rows = (mode: CaretKeyMode): TreeBranch | undefined => {
    const rows = mode_rows?.caret_keys?.[mode]?.filter(({ op }) => mode !== "caret" || !VISUAL_ONLY_OPS.includes(op));
    return rows && own_rows(rows.map(caret_leaf_keys_of), modes_tree?.[mode]);
  };
  const current = current_keymap(keymap);
  const resolved_modes = current && resolve_mode_parents(current.modes, current.mode_parents);
  const root_branches: Record<Exclude<WhichKeyRootMode, "devtools" | "media">, TreeBranch | undefined> = {
    ...mode_branches,
    item: item_rows("item"),
    item_visual: item_rows("item_visual"),
    grab: mode_rows?.grab_keys && own_rows(mode_rows.grab_keys.map(({ key }) => [key]), resolved_modes?.grab),
    caret: caret_rows("caret"),
    visual: caret_rows("visual"),
    visual_line: caret_rows("visual_line"),
  };
  for (const [mode, branch] of Object.entries(root_branches) as [Exclude<WhichKeyRootMode, "devtools" | "media">, TreeBranch | undefined][]) {
    const mode_root = branch && table_panel_of(panel_after_prefix(branch, [], find_command, border));
    if (mode_root) mode_lists[mode] = { panels: {}, root: mode_root };
  }
  const devtools_rows = (mode_rows?.devtools_table ?? []).flatMap(({ key, action }) => (action === "tool.prefix" ? DEVTOOLS_TOOL_SECOND_KEYS.map(({ keys, label }) => ({ keys: `${key} ${keys}`, command: label })) : [{ keys: key, command: DEVTOOLS_ACTION_LABELS[action] }]));
  if (devtools_rows.length > 0) mode_lists.devtools = { panels: {}, root: { title: ["keys"], rows: devtools_rows } };
  // The media mode's list is its own keys with the parent's resolved in, as the web page's panel shows them.
  const media_tree = resolved_modes?.media;
  const media_branch = media_root ? media_tree : undefined;
  const media = media_branch?.kind === "branch" ? table_panel_of(panel_after_prefix(media_branch, [], find_command, border)) : undefined;
  // The media mode's groups on a locked page, from the same pass list the module gets (`media_keys.pass`), so a path the module does not run is never listed. The root list goes out here too, as `keymap:media`, for a module with `media_which_key_root`.
  const media_pass_paths = (mode_rows?.media_pass ?? []).map((path) => ({ keys: path.split(" "), tree: media_tree }));
  const media_panels = delay_ms > 0 && media_pass_paths.length > 0 ? panel_set_of("media", branch_of_rows(media_pass_paths, [media_tree])) : {};
  if (media || Object.keys(media_panels).length > 0) mode_lists.media = { panels: media_panels, ...(media && { root: media }) };
  // A delay of 0 turns the prefix panels off. The root lists stay, as on a page, where the command ignores the delay.
  if (delay_ms > 0) {
    add_panels(panels, shown, shown, []);
    for (const [source, branch] of Object.entries(mode_branches) as [Exclude<WhichKeyModeSource, "devtools">, TreeBranch][]) {
      const set = panel_set_of(source, branch);
      if (Object.keys(set).length > 0) modes[source] = set;
    }
    // The `g` group of DevTools: the module owns its second keys, so the rows come from the caller and only the group name from the keymap.
    if (mode_rows?.devtools_keys && mode_rows.devtools_keys.length > 0) {
      const group = normal.children["g"];
      const name = group?.kind === "branch" && group.label ? group.label : "g";
      modes.devtools = { g: { title: [shown_text(`+${name}`, MAX_WHICH_KEY_LABEL_CHARS)], rows: mode_rows.devtools_keys.map(({ keys, label }) => ({ keys: shown_text(keys, MAX_KEY_CHARS), command: shown_text(label, MAX_WHICH_KEY_LABEL_CHARS) })) } };
    }
  }
  const dropped = drop_deepest_panels(panels, max_panels);
  if (dropped.length > 0) console.warn(`DesertFox: the which-key panels of locked pages are over the limit of ${max_panels} panels, so these deepest panels were left out: ${dropped.join(", ")}`);
  const skip = keymap?.which_key_skip?.slice(0, MAX_WHICH_KEY_SKIP);
  const root = table_panel_of(panel_after_prefix(shown, [], find_command, border), limits.root_rows);
  // The hint mode key list is the `hint` tree whole: the scope tree cuts the normal keys only, and a session lists all its keys.
  const hint_branch = current_keymap(keymap)?.modes.hint;
  const hint = hint_branch?.kind === "branch" ? table_panel_of(panel_after_prefix(hint_branch, [], find_command, border)) : undefined;
  const table = { delay_ms, ...(skip && skip.length > 0 && { skip }), border, panels, ...(root && { root }), ...(hint && { hint }) };
  // The mode sets stay while the trim below fits the table. They go only in the fallback for a table that fails for another reason.
  const list_modes = WHICH_KEY_LIST_MODES.filter((name) => mode_lists[name] !== undefined).slice(0, limits.modes);
  const keymap_modes: NonNullable<WhichKeyTable["keymap_modes"]> = Object.fromEntries(list_modes.map((name) => [name, mode_lists[name]]));
  const candidate = { ...table, ...(Object.keys(modes).length > 0 && { modes }), ...(list_modes.length > 0 && { keymap_modes }) };
  // Panels at real density pass the panel limit and then the byte limit, so parts go one at a time until the table fits, not the whole table.
  const is_over = (): boolean => (json_bytes(candidate) ?? Number.POSITIVE_INFINITY) > MAX_WHICH_KEY_BYTES;
  const left_out: string[] = [];
  const drop_lists_past = (kept: number): void => {
    while (list_modes.length > kept && is_over()) {
      const name = list_modes.pop()!;
      delete keymap_modes[name];
      left_out.push(`the ${name} list`);
    }
  };
  // The popup's set and list go before anything else. A module below level 4 never attaches a popup, so its table must not lose a panel set or list to them.
  if (is_over() && modes.addon_popup) {
    delete modes.addon_popup;
    left_out.push("the popup keys");
  }
  if (is_over() && keymap_modes.addon_popup) {
    delete keymap_modes.addon_popup;
    list_modes.splice(list_modes.indexOf("addon_popup"), 1);
    left_out.push("the addon_popup list");
  }
  drop_lists_past(LEGACY_MAX_WHICH_KEY_KEYMAP_MODES);
  while (Object.keys(panels).length > 0 && is_over()) left_out.push(...drop_deepest_panels(panels, Object.keys(panels).length - 1));
  drop_lists_past(0);
  if (left_out.length > 0) console.warn(`DesertFox: the which-key panels of locked pages are over the limit of ${MAX_WHICH_KEY_BYTES} bytes, so these were left out: ${left_out.join(", ")}`);
  const checked = which_key_table_of(candidate) ?? which_key_table_of(table);
  if (!checked) console.warn(`DesertFox: the which-key panels of locked pages were left out, because they are over the limit of ${MAX_WHICH_KEY_BYTES} bytes`);
  return checked;
}

// The mode the bar shows, for a tab and for a panel or popup alike. A module with `bar_vim` gets the vim part of the session (`vim_insert`), `vim_replace` only with `bar_vim_replace`, else `vim_insert`, and `vim_visual_block` only with `bar_vim_block`, else `vim_visual`. An older one skips a mode it does not know and keeps the last, so it gets insert mode for the whole session.
export const shown_mode_of = (mode: Mode, badge: VimBadgeMode | undefined, with_vim: boolean, with_replace: boolean, with_block: boolean): BadgeMode => {
  const shown = with_vim ? badge ?? mode : mode === "vim" ? "insert" : mode;
  return shown === "vim_replace" && !with_replace ? "vim_insert" : shown === "vim_visual_block" && !with_block ? "vim_visual" : shown;
};
export const tab_state_of = (record: TabModeRecord, with_vim = false, with_replace = false, with_block = false): TabState => ({ mode: shown_mode_of(mode_of_record(record), badge_of_record(record), with_vim, with_replace, with_block), live: record.live === true });

// The tab id of a tab mode key, or undefined for the manual insert hold key that shares the prefix.
export const tab_id_of_key = (key: string): string | undefined => (key.startsWith(TAB_MODE_STORAGE_PREFIX) && /^\d{1,10}$/.test(key.slice(TAB_MODE_STORAGE_PREFIX.length)) ? key.slice(TAB_MODE_STORAGE_PREFIX.length) : undefined);

// Whether a boolean setting is on in the stored config status, which holds the settings in force. The status is written in the same `set` as the change event that asks, while `get_config` updates after it.
export async function stored_setting_on(storage: Pick<typeof browser.storage.local, "get">, name: "browser_module" | "blur_on_load" | "vim_on_escape" | "browser_relative_tab_numbers"): Promise<boolean> {
  const status = (await storage.get(CONFIG_STATUS_STORAGE_KEY))[CONFIG_STATUS_STORAGE_KEY] as { settings?: Record<string, unknown> } | undefined;
  return status?.settings?.[name] === true;
}
export const module_setting_on = (storage: Pick<typeof browser.storage.local, "get">): Promise<boolean> => stored_setting_on(storage, "browser_module");

// The bar settings in the stored config status, or undefined while `browser_bar` is off. A value the status lacks or the protocol refuses reads as the default.
export async function read_bar_config(storage: Pick<typeof browser.storage.local, "get">): Promise<BarConfig | undefined> {
  const status = (await storage.get(CONFIG_STATUS_STORAGE_KEY))[CONFIG_STATUS_STORAGE_KEY] as { settings?: Record<string, unknown> } | undefined;
  const settings = status?.settings ?? {};
  if (settings.browser_bar === false) return undefined;
  return bar_config_of({ left: settings.browser_bar_left, right: settings.browser_bar_right, border: settings.browser_bar_border, mode_style: settings.browser_bar_mode_style, look: settings.browser_bar_look, focus_edge: settings.browser_focus_edge }) ?? { left: [...DEFAULT_SETTINGS.browser_bar_left], right: [...DEFAULT_SETTINGS.browser_bar_right], border: DEFAULT_SETTINGS.browser_bar_border, mode_style: DEFAULT_SETTINGS.browser_bar_mode_style, look: DEFAULT_SETTINGS.browser_bar_look, focus_edge: DEFAULT_SETTINGS.browser_focus_edge };
}

// The recorder rewrites its key on every recorded step. Only a recording that starts or ends changes the tree.
const recording_flipped = (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>): boolean =>
  [MACRO_RECORDING_STORAGE_KEY, MACRO_RECORDING_PRIVATE_STORAGE_KEY].some((key) => key in changes && (changes[key]!.oldValue === undefined) !== (changes[key]!.newValue === undefined));

export type BrowserModuleDeps = {
  session: SessionStorage;
  // Whether the setting is on (`module_setting_on`).
  is_on: () => Promise<boolean>;
  read_disabled: () => Promise<boolean>;
  // The global `blur_on_load`. Locked pages match no site rule, so the global value is the one in force there.
  read_blur_on_load?: () => Promise<boolean>;
  // The `browser_relative_tab_numbers` setting.
  read_relative_tab_numbers?: () => Promise<boolean>;
  // The `vim_on_escape` setting, which lets Escape start vim mode in a sidebar search box too.
  read_vim_on_escape?: () => Promise<boolean>;
  read_keymap: () => Promise<CompiledKeymap | undefined>;
  // Whether a macro records in any window. The tree then holds the stop key in place of the record key. A tab of the other privacy gets the swap too, and the run check judges it by the tab's own recording.
  read_recording?: () => Promise<boolean>;
  // Whether a macro records in the normal windows and in the private ones, for the trees' `records_keys` and `records_private_keys`. Without it the module reports no key.
  read_recording_in?: (is_private: boolean) => Promise<boolean>;
  read_tab_records: () => Promise<Record<string, TabModeRecord>>;
  check_args: CheckCommandArgs;
  // The commands a locked page runs (`locked_page_command_ids`). With them the state carries the scope tree, so the module takes key sequences and counts too.
  locked_commands?: ReadonlySet<string>;
  // The registry's lookup, for the labels of the which-key table. Without it the state has no table.
  find_command?: (id: string) => (CommandMeta & CommandPlace) | undefined;
  // The status bar's inputs. Without them the bar counts as off.
  // The bar settings, or undefined while `browser_bar` is off.
  read_bar_config?: () => Promise<BarConfig | undefined>;
  // The stored theme, `{ dark, light }` role colors.
  read_theme?: () => Promise<unknown>;
  // The bar appeared or went away, so the pages must ask for their keymap again (the corner badge hides while the bar shows).
  on_bar_change?: () => void;
  // The allow list of each direction. A test passes its own.
  kinds?: { from_module: KindTable; from_extension: KindTable };
  // One handler per kind the module may request. Handlers run outside the queue and at the same time, so one may await `send`. Each reply is written when its handler settles, so replies can land in any order, and the module matches each to its request by `reply_to`. The text it gives is the reply's `value`, within its kind's limit. A handler that throws gives an error reply when the kind expects one. A push may run twice after a background restart, because its id leaves no trace here, so a handler is idempotent.
  handlers: Record<string, (args: ModuleArgs) => Promise<string | void>>;
  // `notice.show`: a toast on the tab, through the path a refusal takes to a locked page, and whether a tab id names an open tab. Without both, a notice shows nothing.
  show_notice?: (tab_id: number, id: string, text: string, kind: ToastKind) => Promise<void>;
  tab_exists?: (tab_id: number) => Promise<boolean>;
  // Tells the user, on the tab they are on, that a key came too late to run.
  refuse_late_key?: (refusal: { id: string; message: string }) => Promise<unknown>;
  // Whether the page code of the panel of this surface id still runs there (`surfaces.ts`), so a late report writes no entry.
  is_live_surface?: (surface: number) => Promise<boolean>;
  // Hears each change of the status the settings page shows: `undefined` when the setting turns off, else the result of the last hello check.
  on_status?: (status: ModuleStatus | undefined) => void;
  // Hears each reply the module sends to a request of the extension.
  on_reply?: (reply: ModuleReply) => void;
  now: () => number;
  // Runs `run` once after `ms`.
  later: (run: () => void, ms: number) => void;
};

export type SurfaceReport = { mode: Mode; badge?: VimBadgeMode } | { bar: Record<string, unknown> } | { list: true };

// After a write of tab changes failed, the wait before the state is written again.
const TAB_REPAIR_DELAY_MS = 1000;

// The requests that carry a key the user pressed. One that waited past its age limit (`is_too_old`) did nothing, and the user hears of it. Every other kind is a report, a page's own call or a read that only draws a list.
export const PRESSED_KEY_KINDS: ReadonlySet<string> = new Set(["run", "chrome_hints.want", "chrome_hints.key", "devtools_hints.ask", "devtools_cmdline.ask", "strip_find.ask", "tab_close.ask", "page_hints.want", "tab_range.start", "tab_range.key", "register.read", "page_position", "macro.replay_stop", "vim_field.keys"]);
// The module notes the place before a jump on its own, after a key that ran.
const presses_key = ({ kind, args }: ModuleRequest): boolean => PRESSED_KEY_KINDS.has(kind) && !(kind === "page_position" && args["op"] === "jump.push");

// The gap makes a burst of late keys, or a held key, one notice.
export const LATE_KEY_NOTICE_ID = "browser_module.late_key";
export const LATE_KEY_NOTICE_TEXT = "DesertFox was busy, so your key did not run. Press it again";
export const LATE_KEY_NOTICE_GAP_MS = 2000;

export function create_browser_module(deps: BrowserModuleDeps) {
  let queue: Promise<unknown> = Promise.resolve();
  // The tab changes of the last step in the queue, while that step waits. A change joins them, so a burst of tabs takes one write of the state and a key the module forwards does not wait behind one per tab.
  // Any other work put in the queue ends the batch. A close that joined a batch ahead of a toast or bar report of its tab would let that report write the closed tab back.
  type TabChange = { tab_id: string; record: TabModeRecord | undefined };
  let open_batch: { changes: TabChange[]; written: Promise<void> } | undefined;
  const enqueue = <T>(step: () => Promise<T>): Promise<T> => {
    open_batch = undefined;
    const run = queue.then(step);
    queue = keep_chain(run);
    return run;
  };

  // A limiter runs `task` at most once per `gap` ms, in the queue. It is marked pending at once when a read is asked for, so a burst joins the read that is already waiting, and that read takes the latest values. The gap is checked when the read runs.
  // The hello waits a second. The message list waits only a short gap, so a call the module starts, or a held key that starts one, is not slowed by the hello's limit.
  const limited = (gap: number, task: () => Promise<void>): (() => void) => {
    let last = Number.NEGATIVE_INFINITY;
    let pending = false;
    const run = async (): Promise<void> => {
      const wait = last + gap - deps.now();
      if (wait > 0) return void deps.later(() => void enqueue(run), wait);
      pending = false;
      last = deps.now();
      await task();
    };
    return () => {
      if (pending) return;
      pending = true;
      void enqueue(run);
    };
  };

  const read_state = async (): Promise<ModuleState | undefined> => {
    const checked = validate_module_state((await deps.session.get(BROWSER_MODULE_STATE_STORAGE_KEY))[BROWSER_MODULE_STATE_STORAGE_KEY]);
    return checked.ok ? checked.value : undefined;
  };

  // A state that fails its own validator is never written: the module would refuse it anyway.
  const write_state = async (state: ModuleState): Promise<void> => {
    if (validate_module_state(state).ok) await deps.session.set({ [BROWSER_MODULE_STATE_STORAGE_KEY]: state });
  };

  // What each tab last reported for the bar, in memory only: the pending keys of a private tab must not reach the disk, and a restart empties them.
  const bars = new Map<string, BarFields>();
  // The pending keys and count of the child frame that holds a tab's focus. While one is set it stands in for the top frame's own, which the tab's entry in `bars` may still hold.
  const child_keys = new Map<string, Pick<BarFields, "pending" | "count">>();
  // The keys each child frame of a tab last reported, kept when the top frame's report ends the child's own entry. The focus coming back to the frame shows them again.
  const frame_keys = new Map<string, Map<number, Pick<BarFields, "pending" | "count">>>();
  // Whether the bar is up: the settings are on and the module said in its hello that it built the bar. Pages ask on their first key, so they get this copy and no storage read.
  let bar_seen = false;
  // The message each tab shows in the bar, in memory only like `bars`. The module hides it at `until`, and a tab entry drops it once `until` has passed.
  const toasts = new Map<string, BarToast>();
  let toast_count = 0;
  // The caret or visual mode the module reports for each tab, in memory only like `bars`: a tab with no DesertFox page code has no record to keep it in, and the module reports `normal` when the mode ends.
  const visual_modes = new Map<string, Mode>();
  // What the last hello said, kept so that a sync needs no hello read: the hello has its own limiter.
  let hello_bar = false;
  // Whether the last hello said the module shows the root list. An older module refuses a whole tree that holds the `help.whichkey` leaf, so the leaf goes only to one that says so.
  let hello_root_list = false;
  // Whether the last hello said the module runs caret and visual mode. An older module refuses a whole tree that holds a native command it does not know, so the mode leaves go only to one that says so.
  let hello_visual = false;
  // Whether that hello says the bar draws toasts. An older module builds a bar that ignores the field, so its refusals stay desktop notices.
  let hello_message = false;
  // Whether that hello says the bar draws the parts of a vim session.
  let hello_vim = false;
  // Whether that hello says the bar draws Replace mode.
  let hello_replace = false;
  // Whether that hello says the bar draws block visual mode.
  let hello_block = false;
  // Whether that hello says the module holds the keys of an insert mode sequence in a text field.
  let hello_insert_seq = false;
  let hello_vim_field = false;
  // Whether that hello says the module defines the mode commands, so the tree may carry them.
  let hello_mode_keys = false;
  // The hello features that change which page hint keys the module runs: `hb`, `hf`, `hx`, `ht`, `hint_frames`, the visual picks, `hint_media`, `hint_inspect`, `hint_grab`, `hint_media_mode`, `hint_grab_move`, `item_mode` and `hint_context_menu`.
  let hello_hints: Required<HintFeatures> = hint_features_of(undefined);
  // The same for `strip_find`: the module runs the find line of the vertical strip, so it gets the n and N rows of the sidebar table.
  let hello_strip_find = false;
  // The same for `strip_marks`: Space, J and K in the vertical strip.
  let hello_strip_marks = false;
  // The same for `strip_tab_keys`: d duplicates in the vertical strip.
  let hello_strip_tab_keys = false;
  // The same for `strip_drop`: M drops the selected tabs in the vertical strip. An older module keeps M as the normal key.
  let hello_strip_drop = false;
  // The same for `which_key_256`: without it the module drops a table of more than 64 panels whole, so the table is trimmed to that.
  let hello_which_key_256 = false;
  // The same for `media_which_key`: `?` in the media mode.
  let hello_media_which_key = false;
  // The same for `media_which_key_root`: the media mode's key list, the root of `keymap_modes.media`.
  let hello_media_which_key_root = false;
  // The same for `media_info`: `i` in the media mode.
  let hello_media_info = false;
  // The keymap modes whose feature that hello says (KEYMAP_MODE_FEATURES), so each gets its rows and panels. A mode with no feature needs no hello.
  let hello_keymap_modes: readonly KeymapModeName[] = [];
  // The same for `item_keys_2`: the tree keys of item mode get a dead row.
  let hello_item_keys_2 = false;
  // The rows that hello lets the module take in DevTools, for their root list.
  let hello_devtools_table: readonly DevtoolsKeyRow[] = [];
  // Whether that hello says the module reads the caret tables. An older module keeps its fixed table, so it gets none.
  let hello_caret_keys = false;
  // The most rows per caret table that hello says (`k`), 32 without it.
  let hello_caret_key_rows = MAX_KEY_ROWS;
  // How much of the which-key table that hello says the module reads (`m` and `r`).
  let hello_which_key_limits = module_which_key_limits(undefined);
  let hello_tab_range_rows = module_tab_range_rows(undefined);
  // The styles whose packaged ui_styles file that hello's module reads. A module that reads none gets no `ui_style` in the state.
  let hello_ui_styles: readonly string[] = [];
  // Whether that hello says the module starts hints for a typed `hint` line, so `;;` opens the line there.
  let hello_cmdline_hints = false;
  // Whether that hello says the module holds keys on the tabs of the state's `replay`. An older module ignores the field, so it gets no tab numbers.
  let hello_replay_stop = false;
  // The last `replay` field handed to `replay_changed`, which a full sync writes again. A sync that read the replay live at its end could miss the one `finished` write, which the queue still holds, and drop the held keys. A restarted background starts with none.
  let published_replay: ReplayField | undefined;
  // The module keeps the DevTools key table in memory only, so each new hello gets it again.
  let devtools_keys_sent = false;
  // Counts each reset of `devtools_keys_sent`, so a send that a newer hello overtook does not mark the newer hello as served.
  let hello_generation = 0;

  // The visual table goes first, so the module knows the mode's keys before `v` can start it.
  const send_devtools_tables = async (stored_hello: unknown): Promise<boolean> => {
    const hello = validate_module_hello(stored_hello);
    const said = hello.ok ? hello.value : undefined;
    if (has_hello_feature(said, "devtools_visual") && !(await send_now("devtools.visual_keys", { keys: DEVTOOLS_VISUAL_KEYS })).ok) return false;
    return (await send_now("devtools.keys", { keys: devtools_table_for(said) })).ok;
  };
  const bar_built = (stored_hello: unknown): boolean => {
    const hello = validate_module_hello(stored_hello);
    return hello.ok && hello.value.v === BROWSER_MODULE_PROTOCOL_VERSION && has_hello_feature(hello.value, "bar");
  };
  const visual_built = (stored_hello: unknown): boolean => {
    const hello = validate_module_hello(stored_hello);
    return hello.ok && hello.value.v === BROWSER_MODULE_PROTOCOL_VERSION && has_hello_feature(hello.value, "visual_mode");
  };
  const root_list_built = (stored_hello: unknown): boolean => {
    const hello = validate_module_hello(stored_hello);
    return hello.ok && hello.value.v === BROWSER_MODULE_PROTOCOL_VERSION && has_hello_feature(hello.value, "which_key_root");
  };
  // A change of the answer tells the pages to ask again. The bar going away also drops what the tabs reported, which would otherwise show again, stale, when the bar returns.
  const set_bar_seen = (now: boolean): boolean => {
    if (now === bar_seen) return false;
    bar_seen = now;
    if (!now) {
      bars.clear();
      toasts.clear();
      child_keys.clear();
      frame_keys.clear();
    }
    deps.on_bar_change?.();
    return true;
  };

  // The tabs whose record says a load began and no page has taken over yet.
  const loading = new Set<string>();
  const live_toast = (id: string): BarToast | undefined => {
    const toast = toasts.get(id);
    if (toast && toast.until <= deps.now()) toasts.delete(id);
    return toasts.get(id);
  };
  // A load hides the page's own fields but not the toast, which the page never reported.
  const tab_with_bar = (id: string, tab: TabState | undefined, entry = true): TabState => {
    const toast = live_toast(id);
    const held = visual_modes.get(id);
    // A page with DesertFox's own script shows the mode it reports. A state entry of a tab with none holds the module's mode from an earlier write, which `held` replaces or ends. A fresh record keeps its own mode, a child frame's included, and takes `held` only over normal.
    const written = tab?.mode ?? "normal";
    const overridable = (VISUAL_REPORT_MODES as readonly string[]).includes(written);
    const mode = tab?.live === true || !overridable ? written : entry ? (held ?? "normal") : written === "normal" ? (held ?? "normal") : written;
    const base = { mode, live: tab?.live ?? false, ...(toast && { toast }) };
    if (loading.has(id)) return base;
    const { pending: _, count: __, ...top } = bars.get(id) ?? {};
    return { ...base, ...(child_keys.has(id) ? { ...top, ...child_keys.get(id) } : bars.get(id)) };
  };
  // A tab that began a load shows no bar fields, from a record change or from a report. A load that leaves the old page in place brings them back at its end, because the page's own report is kept and its content script has nothing new to send.
  const tab_of_record = (id: string, record: TabModeRecord): TabState => {
    if (record.awaiting_commit) loading.add(id);
    else loading.delete(id);
    return tab_with_bar(id, tab_state_of(record, hello_vim, hello_replace, hello_block), false);
  };

  const kinds = deps.kinds ?? { from_module: MODULE_TO_EXTENSION_KINDS, from_extension: EXTENSION_TO_MODULE_KINDS };
  // Ids of messages of the module that were handled, kept to skip them when the module rewrites its list. A copy: the replies in the extension's own list say the same for the requests that expect one.
  const handled = new Set<string>();
  // Ids of requests whose handler has not settled. Kept apart from `handled`, whose oldest ids drop, so a rewrite never starts a running request again.
  const running = new Set<string>();
  // Ids of requests of a `scrub` kind whose answer in the extension's list still holds its value, which the next write takes out.
  const scrubbed_next = new Set<string>();
  let start_scrubbed = false;
  // Ids of the requests this background instance wrote before its start scrub landed, which the scrub keeps: a call queued before the first sync is still waiting for its answer.
  const own_request_ids = new Set<string>();
  let sent = 0;

  const read_outbox = async (): Promise<ModuleMessage[]> => {
    const list = validate_message_list((await deps.session.get(BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY))[BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY] ?? [], kinds.from_extension);
    return list.ok ? list.value.messages : [];
  };

  // The answers of a `scrub` kind that `goes` names, with their value taken out. The bare `reply_to` stays, so the request still counts as answered.
  const without_values = (messages: ModuleMessage[], goes: (id: string) => boolean): ModuleMessage[] => messages.map((message) => ("reply_to" in message && message.value !== undefined && goes(message.reply_to) ? (({ value: _, ...bare }) => bare)(message) : message));

  // The newest messages that fit both caps. The list is rewritten whole, and a message that falls off the front is one the module has had time to read.
  // Each write takes the value out of the scrub answers written before it, but not out of `fresh`, the answer it adds: the module heard each earlier write with the value in it.
  // An id leaves `scrubbed_next` only once a write without its value landed, so a failed write leaves it for the next one.
  const write_outbox = async (messages: ModuleMessage[], fresh?: string): Promise<void> => {
    const stale = [...scrubbed_next].filter((id) => id !== fresh);
    let kept = without_values(messages, (id) => stale.includes(id)).slice(-MAX_MESSAGES);
    while (kept.length > 0 && new TextEncoder().encode(JSON.stringify(kept)).length > message_list_bytes(kinds.from_extension)) kept = kept.slice(1);
    if (!validate_message_list(kept, kinds.from_extension).ok) return;
    await deps.session.set({ [BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY]: kept });
    for (const id of stale) scrubbed_next.delete(id);
  };

  const add_reply = async (reply: ModuleReply, scrub: boolean): Promise<void> => {
    if (scrub && reply.value !== undefined) scrubbed_next.add(reply.reply_to);
    await write_outbox([...(await read_outbox()), reply], reply.reply_to);
  };

  // A session that holds field text ended, so its answers lose their value now. With `every` (a background start), every answer loses it, because no memory says which answers held text and the module heard each one when it was written. A start also drops the requests of a `scrub` kind that an earlier background left: the module keeps the answer to such a request, which holds typed keys, until the request leaves the list, and no waiting call is left to take it back.
  const scrub_outbox = async (every: boolean): Promise<void> => {
    const outbox = await read_outbox();
    const left_over = (message: ModuleMessage): boolean => every && !is_reply(message) && kinds.from_extension[message.kind]?.scrub === true && !own_request_ids.has(message.id);
    const scrubbed = without_values(outbox, (id) => every || scrubbed_next.has(id)).filter((message) => !left_over(message));
    if (scrubbed.length !== outbox.length || scrubbed.some((message, index) => message !== outbox[index])) await write_outbox(scrubbed);
    else scrubbed_next.clear();
  };

  // The module says a tab entered or left caret or visual mode. On a page in the parent process only the badge reads it. On any other page a stale or forged claim can keep the module's normal keys off that tab, but it cannot make a key run. It counts only while the module said it runs the modes, and never past the state's tab cap.
  const report_visual_mode = async (args: ModuleArgs): Promise<void> => {
    const id = String(args.tab_id);
    const mode = args.mode;
    if (!hello_visual || !Number.isInteger(args.tab_id) || !(VISUAL_REPORT_MODES as readonly unknown[]).includes(mode)) return;
    if (mode === "normal") visual_modes.delete(id);
    else if (visual_modes.has(id) || visual_modes.size < MAX_STATE_TABS) visual_modes.set(id, mode as Mode);
    else return;
    await enqueue(async () => {
      const state = await read_state();
      if (state === undefined || !(await deps.is_on())) return;
      if (!(id in state.tabs) && Object.keys(state.tabs).length >= MAX_STATE_TABS) return;
      await write_state({ ...state, tabs: { ...state.tabs, [id]: tab_with_bar(id, state.tabs[id]) } });
    });
  };

  // The module asks for a toast after an action it ran. Only the id and the count come from it: the text is the table's, and the tab is only checked to exist, never read. Each tab gets at most one per NOTICE_MIN_GAP_MS, as the module is not trusted to limit itself.
  const delivered_notice_at = new Map<number, number>();
  // A tab whose `tab_exists` lookup is still pending. The gap's expiry never touches it, so no second notice for the tab starts while the first waits.
  const notice_lookups = new Set<number>();
  const show_module_notice = async (args: ModuleArgs): Promise<void> => {
    const { tab_id, notice, n, ns } = args;
    if (!deps.show_notice || !deps.tab_exists || typeof tab_id !== "number" || !Number.isInteger(tab_id) || typeof notice !== "string" || !Object.hasOwn(MODULE_NOTICES, notice)) return;
    if (n !== undefined && (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > MAX_NOTICE_COUNT)) return;
    if (ns !== undefined && (!Array.isArray(ns) || ns.length > MAX_NOTICE_COUNTS || Array.from(ns as unknown[]).some((each) => typeof each !== "number" || !Number.isInteger(each) || each < 0 || each > MAX_NOTICE_COUNT))) return;
    const { kind, text: template } = MODULE_NOTICES[notice as ModuleNoticeId];
    const text = template(n, ns as number[] | undefined);
    if (text === undefined) return;
    const now = deps.now();
    for (const [id, at] of delivered_notice_at) if (now - at >= NOTICE_MIN_GAP_MS) delivered_notice_at.delete(id);
    if (notice_lookups.has(tab_id) || delivered_notice_at.has(tab_id)) return;
    notice_lookups.add(tab_id);
    try {
      if (!(await deps.tab_exists(tab_id))) return;
    } finally {
      notice_lookups.delete(tab_id);
    }
    delivered_notice_at.set(tab_id, deps.now());
    await deps.show_notice(tab_id, `module_notice.${notice}`, text, kind);
  };

  const started_at = deps.now();
  let late_key_notice_at = Number.NEGATIVE_INFINITY;
  // The id of an entry of the module's list that is a key the user pressed and waited too long here. After a restart nothing tells a key the last background ran from one it dropped, so a key from before the start counts as neither.
  const late_key_id = (item: unknown): string | undefined => {
    const checked = validate_message(item, kinds.from_module);
    if (!checked.ok || is_reply(checked.value)) return undefined;
    const { id, sent_at } = checked.value;
    return presses_key(checked.value) && sent_at !== undefined && sent_at >= started_at && is_too_old(checked.value, kinds.from_module, deps.now()) ? id : undefined;
  };
  // Runs outside the queue, because the toast takes a turn in it.
  const show_late_key_notice = async (): Promise<void> => {
    const now = deps.now();
    if (now - late_key_notice_at < LATE_KEY_NOTICE_GAP_MS) return;
    late_key_notice_at = now;
    await deps.refuse_late_key?.({ id: LATE_KEY_NOTICE_ID, message: LATE_KEY_NOTICE_TEXT });
  };

  const handlers: BrowserModuleDeps["handlers"] = { ...deps.handlers, "visual.report": report_visual_mode, "notice.show": show_module_notice };

  const run_request = async (request: ModuleRequest): Promise<ModuleReply | undefined> => {
    const row = kinds.from_module[request.kind]!;
    const reply = (ok: boolean, error?: string, value?: string): ModuleReply | undefined =>
      row.reply ? { v: BROWSER_MODULE_PROTOCOL_VERSION, reply_to: request.id, ok, ...(error === undefined ? {} : { error }), ...(typeof value === "string" ? { value } : {}) } : undefined;
    const handler = handlers[request.kind];
    if (handler === undefined) return reply(false, "no handler for this kind");
    try {
      const answered = reply(true, undefined, (await handler(request.args)) ?? undefined);
      return answered === undefined || reply_fits(answered, row) ? answered : reply(false, "the answer is too large");
    } catch (error) {
      // A refusal is our own text for the user, and any other error stays out of the reply.
      return reply(false, error instanceof RuntimeRefusal ? error.message.slice(0, MAX_ERROR_CHARS) : "the request failed");
    }
  };

  // Handles each message of the module list that is new. Refusals go out in one rewrite of the extension's list, and each handler's reply when it settles.
  const answer_module_messages = async (): Promise<void> => {
    const list = (await deps.session.get(BROWSER_MODULE_FROM_MODULE_STORAGE_KEY))[BROWSER_MODULE_FROM_MODULE_STORAGE_KEY];
    const checked = validate_message_list(list, kinds.from_module, deps.now());
    if (!checked.ok) return;
    const outbox = await read_outbox();
    const answered = new Set(outbox.flatMap((message) => ("reply_to" in message ? [message.reply_to] : [])));
    const seen = (id: string) => handled.has(id) || running.has(id) || answered.has(id);
    const replies: ModuleMessage[] = [];
    for (const message of checked.value.messages) {
      if ("reply_to" in message) {
        if (!handled.has(`reply:${message.reply_to}`)) deps.on_reply?.(message);
        handled.add(`reply:${message.reply_to}`);
      } else if (!seen(message.id)) {
        handled.add(message.id);
        running.add(message.id);
        const scrub = kinds.from_module[message.kind]!.scrub === true;
        void run_request(message)
          .finally(() => running.delete(message.id))
          // A reply that settles after the setting went off is dropped: the off sync removed the list, and the reply can hold page text.
          .then((reply) => (reply ? enqueue(async () => (await deps.is_on()) && add_reply(reply, scrub)) : scrub && enqueue(async () => (await deps.is_on()) && scrub_outbox(false))))
          .catch(warn_and_go("browser_module.reply"));
      }
    }
    // Read from the list itself: a refusal names no kind, and a late push is in neither part of the checked list.
    const late_keys = (list as unknown[]).map(late_key_id).filter((id) => id !== undefined && !seen(id)) as string[];
    if (late_keys.length > 0) void show_late_key_notice().catch(warn_and_go("browser_module.late_key_notice"));
    for (const { id, error } of checked.value.refused) {
      if (seen(id)) continue;
      handled.add(id);
      replies.push({ v: BROWSER_MODULE_PROTOCOL_VERSION, reply_to: id, ok: false, error });
    }
    for (const id of late_keys) handled.add(id);
    // A bounded memory: the oldest ids go first.
    for (const id of handled) if (handled.size > 4 * MAX_MESSAGES) handled.delete(id);
    if (replies.length > 0) await write_outbox([...outbox, ...replies]);
  };

  const read_hello_status = async (): Promise<void> => {
    if (!(await deps.is_on())) return;
    const generation = hello_generation;
    const hello = (await deps.session.get(BROWSER_MODULE_HELLO_STORAGE_KEY))[BROWSER_MODULE_HELLO_STORAGE_KEY];
    const status = status_of_hello(hello);
    await deps.session.set({ [BROWSER_MODULE_STATUS_STORAGE_KEY]: status });
    deps.on_status?.(status);
    if (status.result === "matched" && !devtools_keys_sent) {
      const sent = await send_devtools_tables(hello);
      if (generation === hello_generation) devtools_keys_sent = sent;
    }
    // The rewrite takes the dropped reports out of the state too.
    hello_bar = bar_built(hello);
    const checked_hello = validate_module_hello(hello);
    hello_message = hello_bar && checked_hello.ok && has_hello_feature(checked_hello.value, "bar_message");
    const had_vim_labels = `${hello_vim}${hello_replace}${hello_block}`;
    hello_vim = hello_bar && checked_hello.ok && has_hello_feature(checked_hello.value, "bar_vim");
    hello_replace = hello_bar && checked_hello.ok && has_hello_feature(checked_hello.value, "bar_vim_replace");
    hello_block = hello_bar && checked_hello.ok && has_hello_feature(checked_hello.value, "bar_vim_block");
    const root_list_changed = hello_root_list !== root_list_built(hello);
    hello_root_list = root_list_built(hello);
    const visual_changed = hello_visual !== visual_built(hello);
    hello_visual = visual_built(hello);
    // A module that went away takes its modes with it.
    if (!hello_visual) visual_modes.clear();
    const had_mode_keys = hello_mode_keys;
    hello_mode_keys = checked_hello.ok && has_hello_feature(checked_hello.value, "mode_keys");
    const had_hint_features = JSON.stringify(hello_hints);
    hello_hints = hint_features_of(checked_hello.ok ? checked_hello.value : undefined);
    const had_which_key_256 = hello_which_key_256;
    hello_which_key_256 = checked_hello.ok && has_hello_feature(checked_hello.value, "which_key_256");
    const had_strip_find = hello_strip_find;
    hello_strip_find = checked_hello.ok && has_hello_feature(checked_hello.value, "strip_find");
    const had_strip_marks = hello_strip_marks;
    hello_strip_marks = checked_hello.ok && has_hello_feature(checked_hello.value, "strip_marks");
    const had_strip_tab_keys = hello_strip_tab_keys;
    hello_strip_tab_keys = checked_hello.ok && has_hello_feature(checked_hello.value, "strip_tab_keys");
    const had_insert_seq = hello_insert_seq;
    hello_insert_seq = checked_hello.ok && has_hello_feature(checked_hello.value, "insert_seq");
    const had_vim_field = hello_vim_field;
    hello_vim_field = checked_hello.ok && has_hello_feature(checked_hello.value, "vim_field");
    const had_strip_drop = hello_strip_drop;
    hello_strip_drop = checked_hello.ok && has_hello_feature(checked_hello.value, "strip_drop");
    const had_media_info = hello_media_info;
    hello_media_info = checked_hello.ok && has_hello_feature(checked_hello.value, "media_info");
    const had_media_which_key = hello_media_which_key;
    hello_media_which_key = checked_hello.ok && has_hello_feature(checked_hello.value, "media_which_key");
    const had_media_which_key_root = hello_media_which_key_root;
    hello_media_which_key_root = checked_hello.ok && has_hello_feature(checked_hello.value, "media_which_key_root");
    const had_keymap_modes = hello_keymap_modes.join(" ");
    hello_keymap_modes = checked_hello.ok ? KEYMAP_MODE_NAMES.filter((name) => says_keymap_mode(checked_hello.value, name)) : [];
    const had_item_keys_2 = hello_item_keys_2;
    hello_item_keys_2 = checked_hello.ok && has_hello_feature(checked_hello.value, "item_keys_2");
    const had_devtools_table = hello_devtools_table;
    hello_devtools_table = checked_hello.ok ? devtools_table_for(checked_hello.value) : [];
    const had_caret_keys = hello_caret_keys;
    const had_caret_key_rows = hello_caret_key_rows;
    hello_caret_keys = checked_hello.ok && has_hello_feature(checked_hello.value, "caret_keys");
    hello_caret_key_rows = checked_hello.ok ? module_key_rows(checked_hello.value) : MAX_KEY_ROWS;
    const caret_rows_changed = hello_caret_key_rows !== had_caret_key_rows;
    const had_which_key_limits = JSON.stringify(hello_which_key_limits);
    hello_which_key_limits = module_which_key_limits(checked_hello.ok ? checked_hello.value : undefined);
    const which_key_limits_changed = JSON.stringify(hello_which_key_limits) !== had_which_key_limits;
    const had_ui_styles = hello_ui_styles.join(" ");
    hello_ui_styles = UI_STYLE_NAMES.filter((name) => module_reads_style(checked_hello.ok ? checked_hello.value : undefined, name));
    const had_tab_range_rows = hello_tab_range_rows;
    hello_tab_range_rows = module_tab_range_rows(checked_hello.ok ? checked_hello.value : undefined);
    const had_cmdline_hints = hello_cmdline_hints;
    hello_cmdline_hints = checked_hello.ok && has_hello_feature(checked_hello.value, "cmdline_hints");
    hello_replay_stop = checked_hello.ok && has_hello_feature(checked_hello.value, "macro_replay_stop");
    const bar_changed = set_bar_seen(!!(await deps.read_bar_config?.()) && hello_bar);
    if (bar_changed || `${hello_vim}${hello_replace}${hello_block}` !== had_vim_labels || root_list_changed || JSON.stringify(hello_devtools_table) !== JSON.stringify(had_devtools_table) || hello_mode_keys !== had_mode_keys || JSON.stringify(hello_hints) !== had_hint_features || hello_strip_find !== had_strip_find || hello_strip_marks !== had_strip_marks || hello_strip_tab_keys !== had_strip_tab_keys || hello_strip_drop !== had_strip_drop || hello_which_key_256 !== had_which_key_256 || hello_media_which_key !== had_media_which_key || hello_media_which_key_root !== had_media_which_key_root || hello_media_info !== had_media_info || hello_item_keys_2 !== had_item_keys_2 || hello_keymap_modes.join(" ") !== had_keymap_modes || hello_caret_keys !== had_caret_keys || caret_rows_changed || which_key_limits_changed || hello_tab_range_rows !== had_tab_range_rows || hello_ui_styles.join(" ") !== had_ui_styles || hello_cmdline_hints !== had_cmdline_hints || visual_changed || hello_insert_seq !== had_insert_seq || hello_vim_field !== had_vim_field) await sync_now();
  };

  const read_messages = async (): Promise<void> => {
    if (await deps.is_on()) await answer_module_messages();
  };

  const request_hello_read = limited(HELLO_MIN_INTERVAL_MS, read_hello_status);
  const request_messages_read = limited(MESSAGE_MIN_GAP_MS, read_messages);

  const sync_now = async (): Promise<void> => {
    if (!start_scrubbed && (await deps.is_on())) {
      await scrub_outbox(true);
      start_scrubbed = true;
      own_request_ids.clear();
    }
    if (!(await deps.is_on())) {
      hello_bar = false;
      hello_root_list = false;
      hello_visual = false;
      visual_modes.clear();
      hello_message = false;
      hello_vim = false;
      hello_replace = false;
      hello_block = false;
      hello_mode_keys = false;
      hello_hints = hint_features_of(undefined);
      hello_strip_find = false;
      hello_strip_marks = false;
      hello_strip_tab_keys = false;
      hello_strip_drop = false;
      hello_insert_seq = false;
      hello_vim_field = false;
      hello_which_key_256 = false;
      hello_media_which_key = false;
      hello_media_which_key_root = false;
      hello_media_info = false;
      hello_keymap_modes = [];
      hello_item_keys_2 = false;
      hello_devtools_table = [];
      hello_caret_keys = false;
      hello_caret_key_rows = MAX_KEY_ROWS;
      hello_which_key_limits = module_which_key_limits(undefined);
      hello_tab_range_rows = module_tab_range_rows(undefined);
      hello_ui_styles = [];
      hello_cmdline_hints = false;
      hello_replay_stop = false;
      devtools_keys_sent = false;
      hello_generation++;
      set_bar_seen(false);
      repair_due = false;
      await deps.session.remove([BROWSER_MODULE_STATE_STORAGE_KEY, BROWSER_MODULE_STATUS_STORAGE_KEY, BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY]);
      deps.on_status?.(undefined);
      return;
    }
    const bar = await deps.read_bar_config?.();
    set_bar_seen(!!bar && hello_bar);
    // The panels' entries outlive a rewrite, as they come only from the panels' own reports.
    // Their mode is resolved again from what each page reported, because the hello that says which vim labels the bar knows can come after the report.
    const kept = (await read_state())?.surfaces;
    const surfaces = kept && Object.fromEntries(Object.entries(kept).map(([id, entry]) => [id, entry.reported ? { ...entry, mode: shown_mode_of(entry.reported.mode, entry.reported.badge, hello_vim, hello_replace, hello_block) } : entry]));
    const disabled = await deps.read_disabled();
    const records = await deps.read_tab_records();
    const tabs: Record<string, TabState> = {};
    for (const [key, record] of Object.entries(records)) {
      const id = tab_id_of_key(key);
      if (id !== undefined && Object.keys(tabs).length < MAX_STATE_TABS) tabs[id] = tab_of_record(id, record);
    }
    // A locked page has no record, so its live toast would vanish from the rewrite.
    for (const id of [...toasts.keys()]) if (!(id in tabs) && live_toast(id) && Object.keys(tabs).length < MAX_STATE_TABS) tabs[id] = tab_with_bar(id, undefined);
    for (const id of visual_modes.keys()) if (!(id in tabs) && Object.keys(tabs).length < MAX_STATE_TABS) tabs[id] = tab_with_bar(id, undefined);
    const stored_theme = await deps.read_theme?.();
    const bar_theme = bar_theme_of(stored_theme);
    const ui_style = ui_style_of((stored_theme as { ui_style?: { name?: unknown } } | undefined)?.ui_style?.name);
    const blur_on_load = (await deps.read_blur_on_load?.()) === true;
    const relative_tab_numbers = (await deps.read_relative_tab_numbers?.()) === true;
    const stored = disabled ? undefined : await deps.read_keymap();
    const recording = (await deps.read_recording?.()) === true;
    const keymap = keymap_while_recording(stored, recording);
    const sidebar_keys = sidebar_rows_of(keymap, deps.check_args, hello_strip_find, hello_strip_marks, hello_strip_tab_keys, hello_strip_drop);
    const tab_range_keys = tab_range_rows_of(keymap, deps.check_args, hello_tab_range_rows);
    const chrome_hint_keys = chrome_hint_keys_of_keymap(keymap);
    const window_keys = window_rows_of(stored, deps.check_args);
    const keymap_modes = keymap_mode_rows_of(keymap, deps.check_args, hello_keymap_modes);
    const grab_keys = hello_hints.grab_moves ? grab_rows_of(keymap, deps.check_args) : undefined;
    const item_keys = hello_hints.items ? item_rows_of(keymap, deps.check_args, hello_item_keys_2) : undefined;
    const caret_keys = hello_caret_keys ? caret_rows_of(keymap, deps.check_args, hello_caret_key_rows) : undefined;
    // A tree over its cap is left out, and the module falls back to the single keys, which stay.
    // The root list keys stay with the page until the module says it shows the list and the table carries the list.
    const line_commands = deps.locked_commands && (hello_cmdline_hints ? new Set([...deps.locked_commands, HINT_LINE_WORD]) : deps.locked_commands);
    const locked_keys = (check_args: CheckCommandArgs) => {
      const scope = keymap && line_commands && scope_tree_of(keymap, line_commands, check_args, native_allowed_by(hello_mode_keys));
      const fits = scope && validate_scope_tree(scope).ok ? scope : undefined;
      // The one table of the media mode: the panel groups and the state's `media_keys` list the same pass paths.
      const media_keys = hello_hints.media_modes ? media_rows_of(keymap, fits, deps.check_args, hello_media_which_key, hello_media_info) : undefined;
      return { fits, which_key: fits && deps.find_command ? which_key_table_of_keymap(keymap, fits, deps.find_command, hello_hints, { mode_rows: { sidebar_keys, chrome_hint_keys, page_hint_keys: sidebar_page_hint_keys_of(keymap, fits, { links: hello_hints.links, filters: hello_hints.filters, states: hello_hints.states, texts: hello_hints.texts }), tab_range_keys, surface_keys: ADDON_PANEL_KEYS, addon_popup_keys: ADDON_POPUP_KEYS, devtools_keys: DEVTOOLS_TOOL_SECOND_KEYS, devtools_table: hello_devtools_table, ...(item_keys && { item_keys }), ...(grab_keys && { grab_keys }), ...(caret_keys && { caret_keys }), ...(keymap_modes && { keymap_modes }), ...(media_keys && { media_pass: media_keys.pass }) }, max_panels: hello_which_key_256 ? MAX_WHICH_KEY_PANELS : LEGACY_MAX_WHICH_KEY_PANELS, media_root: hello_media_which_key_root, limits: hello_which_key_limits }) : undefined, check_args, media_keys };
    };
    // Without the `v` hello feature only caret and visual mode are refused. Ignore and insert mode are the module's older `mode.set` leaves.
    // An older module refuses the whole tree for one `media.act` action it does not know, so the media mode's actions wait for `hint_media_mode`, and `info` for `media_info`.
    const with_media_mode: CheckCommandArgs = (id, args) => {
      const checked = deps.check_args(id, args);
      const action = String(checked?.["action"]);
      return id === "media.act" && ((!hello_hints.media_modes && MEDIA_MODE_ACTIONS.includes(action)) || (!hello_media_info && action === "info")) ? undefined : checked;
    };
    const with_visual: CheckCommandArgs = hello_visual ? with_media_mode : (id, args) => {
      const checked = with_media_mode(id, args);
      return id === MODE_COMMAND_ID && (VISUAL_REPORT_MODES as readonly unknown[]).includes(checked?.["mode"]) ? undefined : checked;
    };
    const without_root_list: CheckCommandArgs = (id, args) => (id === ROOT_LIST_COMMAND_ID ? undefined : with_visual(id, args));
    let locked = locked_keys(hello_root_list ? with_visual : without_root_list);
    if (hello_root_list && !locked.which_key?.root) locked = locked_keys(without_root_list);
    const { fits, which_key } = locked;
    // While a macro records, the module reports the native keys it runs in the windows of that privacy (`macro.step`). A tree that the flags push past its cap goes out without them, so the stop key still works.
    const recording_flags = { ...((await deps.read_recording_in?.(false)) === true && { records_keys: true as const }), ...((await deps.read_recording_in?.(true)) === true && { records_private_keys: true as const }) };
    const recorded = (tree: ScopeTree): ScopeTree => {
      const flagged = { ...tree, ...recording_flags };
      return validate_scope_tree(flagged).ok ? flagged : tree;
    };
    // The pages of site rules take the same checked leaves, so the root list leaf follows the same hello rule there.
    const address_trees = fits && line_commands ? address_trees_of_keymap(stored, line_commands, locked.check_args, native_allowed_by(hello_mode_keys), recording) : [];
    const normal_once_keys = normal_once_keys_of_keymap(keymap);
    const focus_keys = fits ? focus_keys_of_keymap(keymap, fits) : [];
    const pane_groups = pane_groups_of_keymap(keymap);
    const sidebar_groups = sidebar_groups_of_keymap(keymap, sidebar_keys);
    const insert_keys = insert_rows_of(keymap, deps.check_args, hello_insert_seq);
    // Only with a handler for its keys, so a module never enters a mode where no key acts.
    const vim_field = hello_vim_field && Object.hasOwn(handlers, "vim_field.keys") ? vim_field_keys_of_keymap(keymap, (await deps.read_vim_on_escape?.()) === true) : undefined;
    // A module reads the wait only beside sequence rows, which only a module with `insert_seq` gets.
    const insert_timeout_ms = insert_keys?.some((row) => "keys" in row) && keymap?.timeoutlen !== undefined ? keymap.timeoutlen : undefined;
    const hint_mode_keys = hint_mode_keys_of_keymap(keymap);
    const { media_keys } = locked;
    await write_state({ v: BROWSER_MODULE_PROTOCOL_VERSION, enabled: !disabled, keys: key_rows_of(keymap, locked.check_args), tabs, ...(sidebar_keys.length > 0 && { sidebar_keys }), ...(normal_once_keys.length > 0 && { normal_once_keys }), ...(focus_keys.length > 0 && { focus_keys }), ...(pane_groups.length > 0 && { pane_groups }), ...(sidebar_groups.length > 0 && { sidebar_groups }), ...(chrome_hint_keys.length > 0 && { chrome_hint_keys }), ...(bar_theme && { bar_theme }), ...(ui_style && hello_ui_styles.includes(ui_style) && { ui_style }), ...(bar && { bar }), ...(blur_on_load ? { blur_on_load } : {}), ...(relative_tab_numbers && { relative_tab_numbers: true as const }), ...(fits && { tree: recorded(fits) }), ...(address_trees.length > 0 && { address_trees: address_trees.map((entry) => ({ ...entry, tree: recorded(entry.tree) })) }), page_hints: true, hint_reload: true, ...(which_key && { which_key }), ...(insert_keys && { insert_keys }), ...(insert_timeout_ms !== undefined && { insert_timeout_ms }), hint_mode_keys, ...(tab_range_keys.length > 0 && { tab_range_keys }), ...(caret_keys && { caret_keys }), ...(media_keys && { media_keys }), ...(hello_hints.grab_moves && keymap?.grab_step_px !== undefined && { grab_step_px: keymap.grab_step_px }), ...(grab_keys && { grab_keys }), ...(item_keys && { item_keys }), ...(keymap_modes && { keymap_modes }), ...(window_keys.length > 0 && { window_keys }), ...replay_part(published_replay), ...(surfaces && { surfaces }), ...(vim_field && { vim_field }) });
    repair_due = false;
    request_hello_read();
    request_messages_read();
  };

  // A write of tab changes failed, so the state lacks them. A full sync makes it good: the records are in storage, and the rest of a tab's entry is in the maps above, which hold the changes already.
  let repair_due = false;
  let repair_timer = false;
  const repair_now = async (): Promise<void> => {
    if (!repair_due) return;
    try {
      await sync_now();
    } catch (error) {
      repair_later();
      throw error;
    }
  };
  const repair_later = (): void => {
    repair_due = true;
    if (repair_timer) return;
    repair_timer = true;
    deps.later(() => {
      repair_timer = false;
      void enqueue(repair_now).catch(warn_and_go("browser_module.repair_tabs"));
    }, TAB_REPAIR_DELAY_MS);
  };

  const forget_tab = (tab_id: string): void => {
    for (const kept of [bars, toasts, visual_modes, child_keys, frame_keys, loading]) kept.delete(tab_id);
  };

  const write_tab_changes = async (changes: readonly TabChange[]): Promise<void> => {
    if (!(await deps.is_on())) return;
    const state = await read_state();
    // No state yet: a full sync is on its way or the setting just turned off.
    if (state === undefined) return;
    const tabs = { ...state.tabs };
    let changed = false;
    // In order, not only the last per tab: a page that took over in between took the old page's half-typed keys with it.
    for (const { tab_id, record } of changes) {
      // A tab that closed, or whose new page took over, has nothing half-typed any more.
      if (record === undefined) forget_tab(tab_id);
      // A tab with no entry has nothing to clear, so a close need not rewrite the whole state.
      if (record === undefined && !(tab_id in tabs)) continue;
      changed = true;
      if (record === undefined) delete tabs[tab_id];
      else if (tab_id in tabs || Object.keys(tabs).length < MAX_STATE_TABS) tabs[tab_id] = tab_of_record(tab_id, record);
    }
    if (repair_due) await sync_now();
    else if (changed) await write_state({ ...state, tabs });
  };

  const tabs_changed_now = async (changes: readonly TabChange[]): Promise<void> => {
    try {
      await write_tab_changes(changes);
    } catch (error) {
      // A step that failed before it reached the maps leaves a closed tab in them, and the repair would write it back.
      for (const { tab_id, record } of changes) if (record === undefined) forget_tab(tab_id);
      repair_later();
      throw error;
    }
  };

  // Resolves once the write that holds the change landed, and rejects when that write failed.
  const tab_changed = (tab_id: string, record: TabModeRecord | undefined): Promise<void> => {
    if (open_batch) {
      open_batch.changes.push({ tab_id, record });
      return open_batch.written;
    }
    const changes: TabChange[] = [{ tab_id, record }];
    const written = enqueue(() => {
      // A change that comes from here on waits for the next write.
      if (open_batch?.changes === changes) open_batch = undefined;
      return tabs_changed_now(changes);
    });
    open_batch = { changes, written };
    return written;
  };

  // A content frame reports what the bar shows. The top frame's report replaces the tab's entry and ends the child's keys, unless it is marked `child`: then a child frame holds the focus, the report has no keys of its own, and the child's keys stay. A child frame says only what it has half-typed. `site` never reaches a private tab.
  const bar_report_now = async (tab_id: string, frame_id: number, incognito: boolean, raw: Record<string, unknown>): Promise<void> => {
    // A report in flight when the bar went away must not fill the maps again.
    if (!bar_seen) return;
    const { site, pending, count, ...rest } = bar_fields_of(raw);
    const before = JSON.stringify([bars.get(tab_id), child_keys.get(tab_id)]);
    if (frame_id !== 0) {
      const keys = { ...(pending && { pending }), ...(count && { count }) };
      set_child_keys(tab_id, keys);
      const frames = frame_keys.get(tab_id) ?? new Map();
      if (Object.keys(keys).length === 0) frames.delete(frame_id);
      else frames.set(frame_id, keys);
      frame_keys.set(tab_id, frames);
    } else {
      if (raw.child !== true) child_keys.delete(tab_id);
      const own = raw.child === true ? {} : { ...(pending && { pending }), ...(count && { count }) };
      const top: BarFields = { ...own, ...rest, ...(!incognito && site !== undefined && { site }) };
      if (Object.keys(top).length === 0) bars.delete(tab_id);
      else bars.set(tab_id, top);
    }
    await publish_bar(tab_id, before);
  };

  const set_child_keys = (tab_id: string, keys: Pick<BarFields, "pending" | "count">): void => {
    if (Object.keys(keys).length === 0) child_keys.delete(tab_id);
    else child_keys.set(tab_id, keys);
  };

  // Writes the tab's entry when the bar fields differ from `before`.
  const publish_bar = async (tab_id: string, before: string): Promise<void> => {
    if (JSON.stringify([bars.get(tab_id), child_keys.get(tab_id)]) === before) return;
    const state = await read_state();
    if (state === undefined || !(await deps.is_on())) return;
    if (!(tab_id in state.tabs) && Object.keys(state.tabs).length >= MAX_STATE_TABS) return;
    await write_state({ ...state, tabs: { ...state.tabs, [tab_id]: tab_with_bar(tab_id, { mode: state.tabs[tab_id]?.mode ?? "normal", live: state.tabs[tab_id]?.live ?? false }) } });
  };

  // Puts a message in the bar's slot of the tab. Gives false when the bar is not up, the tab is private and the extension may not run there, or the state has no room, so the caller falls back to a notification.
  const toast_now = async (tab_id: string, text: string, kind: ToastKind): Promise<boolean> => {
    if (!bar_seen || !hello_message) return false;
    const state = await read_state();
    if (state === undefined || !(await deps.is_on())) return false;
    if (!(tab_id in state.tabs) && Object.keys(state.tabs).length >= MAX_STATE_TABS) return false;
    const keymap = await deps.read_keymap();
    const ms = (kind === "error" ? keymap?.toast_error_ms : keymap?.toast_ms) || (kind === "error" ? DEFAULT_TOAST_ERROR_MS : DEFAULT_TOAST_MS);
    // One line: a message with a line break or a control character would draw as a gap or not at all.
    const line = text.replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim().slice(0, MAX_TOAST_CHARS);
    if (line === "") return false;
    toasts.set(tab_id, { id: toast_count++, text: line, kind, until: deps.now() + ms });
    await write_state({ ...state, tabs: { ...state.tabs, [tab_id]: tab_with_bar(tab_id, state.tabs[tab_id]) } });
    return true;
  };

  // A child frame took the focus: its own half-typed keys, which the top frame's report may have dropped, show again. The frame's mode report says it, so it sends no second one.
  const bar_focus_now = async (tab_id: string, frame_id: number): Promise<void> => {
    if (!bar_seen || frame_id === 0) return;
    const before = JSON.stringify([bars.get(tab_id), child_keys.get(tab_id)]);
    set_child_keys(tab_id, frame_keys.get(tab_id)?.get(frame_id) ?? {});
    await publish_bar(tab_id, before);
  };

  // The extension starts a call. The kind must be on the extension's allow list and the args must pass its check. Nothing is written while the setting is off. The id comes back so a caller can match the reply.
  // `on_id` hears the id before the request is written, so a caller can wait for its reply before the module can answer. It returns false to take the request back unwritten, for a caller whose reason to send went away while the send waited its turn.
  const send_now = async (kind: string, args: ModuleArgs, on_id?: (id: string) => boolean | void): Promise<{ ok: true; id: string } | { ok: false; problem: string }> => {
    if (!(await deps.is_on())) return { ok: false, problem: "the browser module setting is off" };
    const request = { v: BROWSER_MODULE_PROTOCOL_VERSION, id: `x${deps.now().toString(36)}-${sent++}`, kind, args, sent_at: deps.now() };
    const checked = validate_message(request, kinds.from_extension);
    if (!checked.ok) return checked;
    if (on_id?.(request.id) === false) return { ok: false, problem: "the caller took the request back" };
    if (!start_scrubbed) own_request_ids.add(request.id);
    await write_outbox([...(await read_outbox()), checked.value]);
    return { ok: true, id: request.id };
  };

  // Takes a request back out of the list the module reads, so a module that wakes up later does not run a call the user already saw refused. Nothing is written when the request is not there.
  const withdraw_now = async (id: string): Promise<void> => {
    const outbox = await read_outbox();
    if (outbox.some((message) => !is_reply(message) && message.id === id)) await write_outbox(outbox.filter((message) => is_reply(message) || message.id !== id));
  };

  // A panel's report: its mode, its bar fields, or one more ask for the root list. The id is the one the module named for the panel's call, never a value of the panel's message.
  const surface_report_now = async (surface: number, report: SurfaceReport): Promise<void> => {
    const state = await read_state();
    if (state === undefined || !(await deps.is_on()) || !(await deps.is_live_surface?.(surface))) return;
    const id = String(surface);
    const before = state.surfaces?.[id];
    const { pending, count, pass, once } = "bar" in report ? bar_fields_of(report.bar) : (before ?? {});
    const entry = surfaces_of({ [id]: { mode: "mode" in report ? shown_mode_of(report.mode, report.badge, hello_vim, hello_replace, hello_block) : (before?.mode ?? "normal"), pending, count, pass, once, list: "list" in report ? (before?.list ?? 0) + 1 : before?.list, reported: "mode" in report ? { mode: report.mode, badge: report.badge } : before?.reported } })?.[id];
    if (entry === undefined || JSON.stringify(entry) === JSON.stringify(before)) return;
    // Browser ids count up, so at the cap the lowest is the oldest panel.
    const others = Object.keys(state.surfaces ?? {}).filter((other) => other !== id).sort((a, b) => Number(a) - Number(b)).slice(-(MAX_STATE_SURFACES - 1));
    await write_state({ ...state, surfaces: { ...Object.fromEntries(others.map((other) => [other, state.surfaces![other]!])), [id]: entry } });
  };

  // The panels that are gone, or every panel.
  const forget_surfaces_now = async (surfaces: number[] | undefined): Promise<void> => {
    const state = await read_state();
    if (state?.surfaces === undefined) return;
    const kept = surfaces === undefined ? [] : Object.entries(state.surfaces).filter(([id]) => !surfaces.includes(Number(id)));
    if (kept.length === Object.keys(state.surfaces).length) return;
    const { surfaces: _, ...rest } = state;
    await write_state({ ...rest, ...(kept.length > 0 && { surfaces: Object.fromEntries(kept) }) });
  };

  const replay_part = (replay: ReplayField | undefined) => (hello_replay_stop && replay ? { replay } : {});
  // Only the field changes, so the trees are not built again for each tab the replay reaches.
  const replay_changed_now = async (replay: ReplayField | undefined): Promise<void> => {
    published_replay = replay;
    const state = await read_state();
    if (state === undefined || !(await deps.is_on())) return;
    const without: ModuleState = { ...state };
    delete without.replay;
    await write_state({ ...without, ...replay_part(replay) });
  };

  const sync = (): Promise<void> => enqueue(sync_now);

  return {
    // Run at each background start, and after anything that changes the setting, the keymap or the switch.
    sync,
    // The value is the one at the change: a finished replay's tabs are read once and gone at the next change.
    replay_changed: (replay: ReplayField | undefined) => enqueue(() => replay_changed_now(replay)),
    // The about: trees in the state the module reads now, for the run check.
    published_address_trees: async (): Promise<readonly AddressTree[]> => (await read_state())?.address_trees ?? [],
    tab_changed,
    bar_report: (tab_id: number, frame_id: number, incognito: boolean, raw: Record<string, unknown>) => enqueue(() => bar_report_now(String(tab_id), frame_id, incognito, raw)),
    bar_focus: (tab_id: number, frame_id: number) => enqueue(() => bar_focus_now(String(tab_id), frame_id)),
    bar_active: (): Promise<boolean> => Promise.resolve(bar_seen),
    surface_report: (surface: number, report: SurfaceReport) => enqueue(() => surface_report_now(surface, report)),
    forget_surfaces: (surfaces: number[] | undefined) => enqueue(() => forget_surfaces_now(surfaces)),
    // `allow_private` is whether the extension may run in private windows, the same gate the module's bar has.
    show_toast: (tab_id: number, is_private: boolean, allow_private: boolean, text: string, kind: ToastKind) => (is_private && !allow_private ? Promise.resolve(false) : enqueue(() => toast_now(String(tab_id), text, kind))),
    send: (kind: string, args: ModuleArgs = {}, on_id?: (id: string) => boolean | void) => enqueue(() => send_now(kind, args, on_id)),
    withdraw: (id: string) => enqueue(() => withdraw_now(id)),
    // A vim session in a sidebar search box went with a clean-up, so its answers lose the box's text now.
    scrub_answers: () => enqueue(async () => void ((await deps.is_on()) && (await scrub_outbox(false)))),
    // Ask for a read. Each has its own limiter, which decides when it runs.
    read_hello: request_hello_read,
    read_messages: request_messages_read,
    // The one `storage.onChanged` listener.
    storage_changed(changes: Record<string, { oldValue?: unknown; newValue?: unknown }>, area: string): void {
      if (area === "session") {
        if (BROWSER_MODULE_HELLO_STORAGE_KEY in changes) {
          devtools_keys_sent = false;
          hello_generation++;
          request_hello_read();
        }
        if (BROWSER_MODULE_FROM_MODULE_STORAGE_KEY in changes) request_messages_read();
        if (recording_flipped(changes)) void sync();
        return;
      }
      if (area !== "local") return;
      // A change of the setting alone leaves the compiled keymap as it is, so the settings status counts too.
      if (COMPILED_KEYMAP_STORAGE_KEY in changes || THEME_STORAGE_KEY in changes || DISABLED_STORAGE_KEY in changes || touches_settings(changes, area)) void sync();
      for (const [key, change] of Object.entries(changes)) {
        const id = tab_id_of_key(key);
        if (id !== undefined) void tab_changed(id, change.newValue as TabModeRecord | undefined).catch(warn_and_go("browser_module.tab_changed"));
      }
    },
  };
}

// `<A-o>` with the focus in Firefox's own sidebar, where no page hears it. Runs beside the page's own arm, which acts only in a page with the focus, so the two never both hold the keys. The reply only says whether the module armed. No hello flag gates the send: a module older than the kind refuses it, which reads as not armed.
export async function arm_sidebar_once(call: (kind: string, args: ModuleArgs) => Promise<{ ok: boolean }>): Promise<boolean> {
  return (await call(SIDEBAR_ONCE_KIND, {})).ok;
}

// The keys typed in the sidebar while a one-shot line key opens the line in a page with DesertFox's page code, which the module held. "" when the module has none, refuses or is older than the kind. A tab with no page code gets them through the module's own line instead.
export async function take_held_keys(call: (kind: string, args: ModuleArgs) => Promise<{ ok: boolean; value?: string }>): Promise<string> {
  const taken = await call(HELD_KEYS_TAKE_KIND, {});
  return taken.ok && typeof taken.value === "string" ? [...taken.value.replace(/[\p{Cc}\p{Cf}]/gu, "")].slice(0, MAX_HELD_KEY_CHARS).join("") : "";
}
