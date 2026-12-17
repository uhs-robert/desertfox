import { media_rows_of } from "../../src/background/browser_module_media_keys.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import "../../src/background/command_modules.ts";
import { compile_config } from "../../src/background/compile.ts";
import { caret_rows_of, chrome_hint_keys_of_keymap, create_browser_module, rows_within_limit, sidebar_page_hint_keys_of, sidebar_rows_of, tab_range_rows_of, tree_with_hint_keys, which_key_table_of_keymap } from "../../src/background/browser_module.ts";
import { DEFAULT_SITE_ROWS } from "../../src/background/default_site_rows.ts";
import { grab_rows_of } from "../../src/background/browser_module_grab_keys.ts";
import { keymap_mode_rows_of } from "../../src/background/browser_module_keymap_modes.ts";
import { item_rows_of } from "../../src/background/browser_module_item_keys.ts";
import { panel_after_prefix } from "../../src/background/list_keys.ts";
import { BROWSER_MODULE_HELLO_STORAGE_KEY, MEDIA_MODE_ACTIONS, BROWSER_MODULE_STATE_STORAGE_KEY, DEVTOOLS_CMDLINE_KEY, DEVTOOLS_FLAGGED_KEYS, DEVTOOLS_TOOL_SECOND_KEYS, DEVTOOLS_TREE_KEYS, HELLO_MIN_INTERVAL_MS, KEYMAP_MODE_NAMES, LEGACY_MAX_WHICH_KEY_KEYMAP_MODES, MAX_WHICH_KEY_KEYMAP_MODES, MAX_WHICH_KEY_ROOT_ROWS, MAX_WHICH_KEY_ROWS, MAX_WHICH_KEY_BYTES, MAX_WHICH_KEY_LABEL_CHARS, MAX_WHICH_KEY_MODE_PANELS, MAX_WHICH_KEY_PANELS, WHICH_KEY_LIST_MODES, which_key_table_of } from "../../src/shared/browser_module_protocol.ts";
import { MACRO_RECORDING_PRIVATE_STORAGE_KEY, MACRO_RECORDING_STORAGE_KEY } from "../../src/shared/config/storage_keys.ts";
import type { ModuleState, ScopeTree, WhichKeyLimits, WhichKeyTable } from "../../src/shared/browser_module_protocol.ts";
import { resolve_mode_parents } from "../../src/shared/keys/mode_parents.ts";
import { keymap_while_recording } from "../../src/shared/macro_stop_key.ts";
import { hello_of, hello_with } from "../support/module_hello.ts";
import { address_trees_of_keymap, locked_page_command_ids, native_allowed_by, page_hint_action_of, scope_tree_of } from "../../src/shared/browser_module_scope.ts";
import { empty_config } from "../../src/shared/config/config_load.ts";
import { DEFAULT_KEYMAP } from "../../src/shared/keys/default_keymap.ts";
import { ADDON_PANEL_KEYS, ADDON_POPUP_KEYS } from "../../src/shared/key_sets.ts";
import type { CompiledKeymap } from "../../src/shared/prefix_tree.ts";
import { registry } from "../../src/shared/registry/builtin.ts";
import { check_args } from "../../src/shared/registry/check_args.ts";

const find_command = (id: string) => registry.get(id);
const real_check = (id: string, args: Record<string, unknown> | undefined) => {
  const command = registry.get(id);
  const checked = command && check_args(command, args);
  return checked?.ok ? checked.args : undefined;
};
const LOCKED = locked_page_command_ids(registry.list());
const compiled = (config = empty_config()): CompiledKeymap => compile_config({ config, default_keymap: DEFAULT_KEYMAP, default_site_rows: DEFAULT_SITE_ROWS, get_command: find_command, enum_sources: {} }).compiled;
const DEFAULT_KEYMAP_COMPILED = compiled();
const DEFAULT_TREE = scope_tree_of(DEFAULT_KEYMAP_COMPILED, LOCKED, real_check);
// The tree the panels show: the keys the module runs, and the hint keys it starts.
const SHOWN_TREE = tree_with_hint_keys(DEFAULT_TREE, DEFAULT_KEYMAP_COMPILED, { links: true });
const table_of = (keymap = DEFAULT_KEYMAP_COMPILED, tree = DEFAULT_TREE) => which_key_table_of_keymap(keymap, tree, find_command, { links: true });

// The rows of the state's sidebar, hint and range tables, as the sync builds them.
const mode_rows_of = (keymap = DEFAULT_KEYMAP_COMPILED, tree = scope_tree_of(keymap, LOCKED, real_check), hello_flags = true) => ({ sidebar_keys: sidebar_rows_of(keymap, real_check), chrome_hint_keys: chrome_hint_keys_of_keymap(keymap), page_hint_keys: sidebar_page_hint_keys_of(keymap, tree, { links: hello_flags, filters: hello_flags, states: hello_flags, texts: hello_flags }), tab_range_keys: tab_range_rows_of(keymap, real_check), devtools_keys: DEVTOOLS_TOOL_SECOND_KEYS });
const panel_rows = (panel: { rows: { keys: string; command: string }[] } | undefined) => panel?.rows.map((row) => `${row.keys} ${row.command}`);

// Every branch path of the scope tree, the root left out.
function branch_paths(tree: ScopeTree, path: string[] = []): string[] {
  return Object.entries(tree.children).flatMap(([token, child]) => (typeof child === "object" && "children" in child ? [[...path, token].join(" "), ...branch_paths(child, [...path, token])] : []));
}

test("the default table has a panel for every branch of the locked-page tree and passes its own validator", () => {
  const table = table_of()!;
  assert.ok(table);
  assert.deepEqual(Object.keys(table.panels).sort(), branch_paths(SHOWN_TREE).filter((path) => !path.split(" ").includes("")).sort());
  assert.deepEqual(which_key_table_of(table), table);
  assert.equal(table.delay_ms, DEFAULT_KEYMAP_COMPILED.which_key_delay_ms);
  assert.equal(table.border, "square");
});

test("the table's root panel lists the first keys of the scope tree, as the page's manual list does", () => {
  const table = full_table();
  const page = panel_after_prefix(DEFAULT_KEYMAP_COMPILED.modes.normal, [], find_command);
  assert.deepEqual(table.root!.title, ["keys"]);
  // `item_mode`, the last flag, adds the first key `I`.
  const shown_tree = tree_with_hint_keys(DEFAULT_TREE, DEFAULT_KEYMAP_COMPILED, { links: true, filters: true, states: true, texts: true, frames: true, visuals: true, media: true, inspects: true, grabs: true, media_modes: true, grab_moves: true, items: true });
  const first_keys = Object.keys(shown_tree.children).filter((token) => token !== "");
  assert.ok(first_keys.includes("I"));
  const listed = table.root!.rows.map((row) => row.keys);
  assert.deepEqual(listed.filter((keys) => !first_keys.includes(keys)), []);
  assert.equal(listed.length, Math.min(first_keys.length, MAX_WHICH_KEY_ROOT_ROWS));
  // More first keys than the module takes leave out plain keys only, and every group stays.
  const groups = branch_paths(shown_tree).filter((path) => first_keys.includes(path));
  assert.deepEqual(groups.filter((token) => !listed.includes(token)), []);
  const page_labels = new Map(page.rows.map((row) => [row.keys, row.command]));
  for (const row of table.root!.rows) assert.equal(row.command, page_labels.get(row.keys), row.keys);
  assert.deepEqual(which_key_table_of(table), table);
});

test("the root list keeps the E group and <S-Escape>, the only key that leaves ignore mode, with and without the optional tables", () => {
  for (const table of [table_of()!, full_table()]) {
    const listed = table.root!.rows.map((row) => row.keys);
    assert.ok(listed.includes("E") && listed.includes("<S-Escape>"));
  }
});

test("the table's hint panel lists the hint mode keys whole, as content hint mode's manual list does", () => {
  const table = table_of()!;
  const page = panel_after_prefix(DEFAULT_KEYMAP_COMPILED.modes.hint, [], find_command);
  assert.ok(table.hint);
  assert.deepEqual(table.hint.title, ["keys"]);
  assert.deepEqual(table.hint.rows.map((row) => [row.keys, row.command]), page.rows.map((row) => [row.keys, row.command.slice(0, MAX_WHICH_KEY_LABEL_CHARS)]));
  assert.ok(table.hint.rows.some((row) => row.keys === "<A-?>"));
  assert.deepEqual(which_key_table_of(table), table);
});

const media_table_of = (media_which_key: boolean) => which_key_table_of_keymap(DEFAULT_KEYMAP_COMPILED, DEFAULT_TREE, find_command, { links: true }, { media_which_key });

test("the table's media panel lists the media mode keys with its parent's keys resolved in, and only a module with media_which_key gets it", () => {
  const table = media_table_of(true)!;
  const page = panel_after_prefix(resolve_mode_parents(DEFAULT_KEYMAP_COMPILED.modes, DEFAULT_KEYMAP_COMPILED.mode_parents).media, [], find_command);
  assert.ok(table.media);
  assert.deepEqual(table.media.rows.map((row) => [row.keys, row.command]), page.rows.map((row) => [row.keys, row.command.slice(0, MAX_WHICH_KEY_LABEL_CHARS)]));
  assert.ok(table.media.rows.length > 10);
  assert.ok(JSON.stringify(table).length < MAX_WHICH_KEY_BYTES);
  assert.deepEqual(which_key_table_of(table), table);
  assert.equal(media_table_of(false)!.media, undefined);
});

test("the media list goes out twice with the flag, as the table's media panel and as keymap_modes.media.root, and neither without it", () => {
  const table = media_table_of(true)!;
  assert.deepEqual(table.keymap_modes?.media?.root, table.media);
  assert.deepEqual(which_key_table_of(table)?.keymap_modes?.media?.root, table.media);
  const without = media_table_of(false)!;
  assert.equal(without.keymap_modes?.media?.root, undefined);
  assert.equal(without.keymap_modes?.media, undefined);
});

test("each row is a key the module runs or a hint key it starts under its path, so no caret or other key a locked page cannot run is listed", () => {
  const table = table_of()!;
  for (const [path, panel] of Object.entries(table.panels)) {
    let node: ScopeTree = SHOWN_TREE;
    for (const token of path.split(" ")) node = node.children[token] as ScopeTree;
    const tokens = Object.keys(node.children).map((token) => (token === "" ? "<key>" : token));
    for (const row of panel.rows) assert.ok(tokens.includes(row.keys), `${path} ${row.keys}`);
    assert.equal(panel.rows.length, Object.keys(node.children).length, path);
  }
  const caret_commands = new Set(registry.list().filter((command) => command.id.startsWith("caret.")).map((command) => command.label));
  for (const panel of Object.values(table.panels)) for (const row of panel.rows) assert.ok(!caret_commands.has(row.command), row.command);
});

test("the hint groups are in the table, and only hint keys a page session runs are listed", () => {
  const table = table_of()!;
  const rows = (path: string) => table.panels[path]!.rows.map((row) => row.keys);
  assert.ok(Object.keys(table.panels).includes(";"), "the ; group has a panel");
  for (const key of ["l", "I", "y", "B", "n", "r"]) assert.ok(rows(";").includes(key), key);
  assert.ok(rows("; y").includes("I") && rows("; y").includes("l"));
  assert.ok(!rows(";").includes("x"), "the delete group is no hint a page session runs");
  assert.ok(table.root!.rows.some((row) => row.keys === ";") && table.root!.rows.some((row) => row.keys === "W"));
  for (const typed of DEFAULT_TREE.hint_keys!) {
    const tokens = typed.split(" ");
    const panel = tokens.length === 1 ? table.root! : table.panels[tokens.slice(0, -1).join(" ")];
    assert.equal(panel?.rows.some((row) => row.keys === tokens.at(-1)) ?? false, page_hint_action_of(DEFAULT_KEYMAP_COMPILED, typed, { links: true }).ok, typed);
  }
});

test("the hover, double click and download keys are listed only for a module that says hx", () => {
  const rows = (table: ReturnType<typeof table_of>, path: string) => table!.panels[path]?.rows.map((row) => row.keys) ?? [];
  const with_states = which_key_table_of_keymap(DEFAULT_KEYMAP_COMPILED, DEFAULT_TREE, find_command, { links: true, filters: true, states: true });
  const without = which_key_table_of_keymap(DEFAULT_KEYMAP_COMPILED, DEFAULT_TREE, find_command, { links: true, filters: true });
  for (const [path, key] of [["; h", "b"], ["; 2", "b"], ["; d", "l"], ["; d", "I"]] as const) {
    assert.ok(rows(with_states, path).includes(key), `${path} ${key} missing with hx`);
    assert.ok(!rows(without, path).includes(key), `${path} ${key} listed without hx`);
  }
  assert.ok(!rows(with_states, "; 2").includes("l"), "a double click on links is listed");
});

test("a panel shows the page panel's rows for the same keys: the label, the group names and the order, with no description", () => {
  const table = table_of()!;
  const page = panel_after_prefix(DEFAULT_KEYMAP_COMPILED.modes.normal, ["g"], find_command);
  const page_rows = new Map(page.rows.map((row) => [row.keys, row]));
  assert.deepEqual(table.panels["g"]!.title, page.title);
  for (const row of table.panels["g"]!.rows) {
    assert.equal(row.command, page_rows.get(row.keys)?.command, row.keys);
    assert.equal(row.more === true, page_rows.get(row.keys)?.more, row.keys);
    assert.equal("description" in row, false);
  }
  const order = page.rows.map((row) => row.keys).filter((key) => table.panels["g"]!.rows.some((row) => row.keys === key));
  assert.deepEqual(table.panels["g"]!.rows.map((row) => row.keys), order);
});

// The rows of every mode with a root list of its own.
const all_mode_rows_of = (keymap = DEFAULT_KEYMAP_COMPILED) => ({ ...mode_rows_of(keymap), item_keys: item_rows_of(keymap, real_check, true)!, grab_keys: grab_rows_of(keymap, real_check)!, caret_keys: caret_rows_of(keymap, real_check, 64)!, devtools_table: [...DEVTOOLS_TREE_KEYS, ...DEVTOOLS_FLAGGED_KEYS.flatMap(({ keys }) => keys), DEVTOOLS_CMDLINE_KEY] });

const ALL_LIMITS: WhichKeyLimits = { modes: MAX_WHICH_KEY_KEYMAP_MODES, root_rows: MAX_WHICH_KEY_ROOT_ROWS };

// The table a module with every hello feature gets.
const full_table = (keymap = DEFAULT_KEYMAP_COMPILED, limits = ALL_LIMITS) => {
  const keymap_modes = keymap_mode_rows_of(keymap, real_check, KEYMAP_MODE_NAMES)!;
  const tree = scope_tree_of(keymap, LOCKED, real_check);
  const mode_rows = { ...all_mode_rows_of(keymap), sidebar_keys: sidebar_rows_of(keymap, real_check, true, true), keymap_modes, media_pass: media_rows_of(keymap, tree, real_check, true, true)!.pass, surface_keys: ADDON_PANEL_KEYS, addon_popup_keys: ADDON_POPUP_KEYS };
  return which_key_table_of_keymap(keymap, tree, find_command, { links: true, filters: true, states: true, texts: true, frames: true, visuals: true, media: true, inspects: true, grabs: true, media_modes: true, grab_moves: true, items: true }, { mode_rows, max_panels: MAX_WHICH_KEY_PANELS, media_which_key: true, limits })!;
};

test("each mode of the module with keys of its own has a root list of those keys, with which-key off too", () => {
  for (const which_key_delay_ms of [DEFAULT_KEYMAP_COMPILED.which_key_delay_ms, 0]) {
    const keymap = { ...DEFAULT_KEYMAP_COMPILED, which_key_delay_ms };
    const table = which_key_table_of_keymap(keymap, DEFAULT_TREE, find_command, { links: true }, { mode_rows: all_mode_rows_of(keymap) })!;
    const roots = table.keymap_modes!;
    const keys = (mode: keyof typeof roots) => roots[mode]!.root!.rows.map((row) => row.keys);
    for (const key of ["j", "k", "g", "G", "<Enter>", "l", "h", "d", "x", "/", "v", "<Escape>"]) assert.ok(keys("sidebar").includes(key), `sidebar ${key}`);
    assert.ok(!keys("sidebar").includes("o"), "a normal key is in the sidebar list");
    assert.ok(!keys("sidebar").includes("D"), "the row that does nothing is in the sidebar list");
    for (const key of ["j", "d", "y", "<Escape>"]) assert.ok(keys("range").includes(key), `range ${key}`);
    for (const key of ["j", "<Enter>", "v", "<Escape>"]) assert.ok(keys("item").includes(key), `item ${key}`);
    for (const key of ["j", "o", "<Escape>"]) assert.ok(keys("item_visual").includes(key), `item_visual ${key}`);
    for (const key of ["h", "[", "<Enter>", "?", "<A-?>", "<Escape>"]) assert.ok(keys("grab").includes(key), `grab ${key}`);
    assert.ok(roots.devtools!.root!.rows.some((row) => row.keys === "g t" && row.command === "Next tool"));
    assert.ok(roots.devtools!.root!.rows.some((row) => row.keys === "g T" && row.command === "Previous tool"));
    assert.ok(!keys("devtools").includes("g"), "the bare g does nothing alone");
    assert.deepEqual(which_key_table_of(table), table);
  }
});

test("a key the item tables take and drop is in no item list", () => {
  const item_keys = { item: [{ keys: ["j"], op: "down" as const }, { keys: ["k"], op: "none" as const }] };
  const roots = which_key_table_of_keymap(DEFAULT_KEYMAP_COMPILED, DEFAULT_TREE, find_command, { links: true }, { mode_rows: { ...mode_rows_of(), item_keys } })!.keymap_modes!;
  assert.deepEqual(roots.item!.root!.rows.map((row) => row.keys).sort(), ["<Escape>", "j"]);
  assert.deepEqual([roots.item_visual, roots.grab, roots.devtools], [undefined, undefined, undefined], "a mode with no table has no list");
});

test("the DevTools list follows the rows the hello lets the module take", async () => {
  const keys = async (hello: Record<string, unknown>) => {
    const { module, state } = setup({ hello });
    await module.sync();
    return state()?.which_key?.keymap_modes?.devtools?.root?.rows.map((row) => row.keys);
  };
  assert.deepEqual(await keys(hello_with("whichkey")), ["j", "k", "h", "l"]);
  assert.deepEqual((await keys(hello_with("whichkey", "devtools")))?.filter((key) => ["g t", "g T", "J", "K", "/"].includes(key)), ["/", "g t", "g T", "J", "K"]);
});

test("a new hello with the devtools part off rebuilds the DevTools list", async () => {
  const { module, config, state, data, timers } = setup({ hello: hello_with("whichkey", "devtools") });
  await module.sync();
  data.set(BROWSER_MODULE_HELLO_STORAGE_KEY, hello_with("whichkey"));
  config.now += HELLO_MIN_INTERVAL_MS + 1;
  module.read_hello();
  timers.splice(0).forEach((run) => run());
  for (let turn = 0; turn < 4; turn++) await module.tab_changed("0", undefined);
  assert.deepEqual(state()?.which_key?.keymap_modes?.devtools?.root?.rows.map((row) => row.keys), ["j", "k", "h", "l"]);
});

test("the default table stays small beside its cap", () => {
  const with_modes = full_table();
  assert.ok(with_modes.media && with_modes.keymap_modes?.popup && with_modes.keymap_modes.sidebar && with_modes.keymap_modes.visual_line, "the lists are not measured");
  assert.ok(with_modes.modes?.sidebar && with_modes.modes.range && with_modes.modes.devtools, "the sets are not measured");
  assert.deepEqual(Object.keys(with_modes.keymap_modes!).sort(), [...WHICH_KEY_LIST_MODES].sort(), "every name, within the limit of a module with `m`");
  assert.ok(with_modes.keymap_modes.surface?.root && with_modes.keymap_modes.addon_popup?.root, "the panels' and the popups' lists are not measured");
  const bytes = new TextEncoder().encode(JSON.stringify(with_modes)).length;
  // A user keymap's own rows keep at least 30% of the cap.
  assert.ok(bytes < MAX_WHICH_KEY_BYTES * 0.7, `${bytes} bytes`);
});

test("which-key off sends only the root list, and the skip list and the border follow the settings", () => {
  const off = table_of({ ...DEFAULT_KEYMAP_COMPILED, which_key_delay_ms: 0 })!;
  assert.deepEqual([off.delay_ms, off.panels], [0, {}], "no prefix panels, as the page draws none");
  assert.deepEqual(off.root, table_of()!.root, "the root list ships, as the page's command ignores the delay");
  assert.deepEqual(which_key_table_of(off), off);
  assert.equal(which_key_table_of_keymap(undefined, DEFAULT_TREE, find_command, {}), undefined);
  const table = table_of({ ...DEFAULT_KEYMAP_COMPILED, which_key_skip: ["g"], which_key_border: "chamfer", which_key_delay_ms: 450 })!;
  assert.deepEqual([table.skip, table.border, table.delay_ms], [["g"], "chamfer", 450]);
});

test("a user's group name keeps its text with control and bidi characters taken out, cut to the label limit", () => {
  const keymap = DEFAULT_KEYMAP_COMPILED;
  const normal = keymap.modes.normal!;
  const g = normal.children["g"]!;
  const named = { ...keymap, modes: { ...keymap.modes, normal: { ...normal, children: { ...normal.children, g: { ...g, label: `Go‮\u0007${"x".repeat(100)}` } } } } } as CompiledKeymap;
  const title = table_of(named)!.panels["g"]!.title[0]!;
  assert.equal(title.length, 60);
  assert.match(title, /^\+Gox+$/);
});

test("a table over the panel limit drops its deepest panels first and keeps the rest, with one warning", (t) => {
  const warn = t.mock.method(console, "warn", () => undefined);
  const keymap = DEFAULT_KEYMAP_COMPILED;
  const leaf = keymap.modes.normal!.children["J"]!;
  const groups = Object.fromEntries(Array.from({ length: 70 }, (_, index) => [`x${index}`, { kind: "branch" as const, children: { a: leaf } }]));
  const normal = { ...keymap.modes.normal!, children: { ...keymap.modes.normal!.children, s: { kind: "branch" as const, children: groups } } };
  const wide = { ...keymap, modes: { ...keymap.modes, normal } } as CompiledKeymap;
  const tree = scope_tree_of(wide, LOCKED, real_check);
  const table = which_key_table_of_keymap(wide, tree, find_command, { links: true }, { mode_rows: mode_rows_of(wide, tree) });
  assert.ok(table);
  const paths = Object.keys(table.panels);
  assert.ok(paths.length <= 64);
  for (const kept of ["g", ";", "z", "e", "s"]) assert.ok(paths.includes(kept), kept);
  assert.ok(table.modes?.devtools?.g);
  assert.ok(paths.every((path) => path.split(" ").length <= 2));
  assert.equal(warn.mock.callCount(), 1);
});

test("a table of only top-level groups over the limit still loses panels down to the limit", (t) => {
  t.mock.method(console, "warn", () => undefined);
  const keymap = DEFAULT_KEYMAP_COMPILED;
  const children = Object.fromEntries(Array.from({ length: 70 }, (_, index) => [`<F${index + 1}>`, { kind: "branch" as const, children: { a: keymap.modes.normal!.children["J"]! } }]));
  const wide = { ...keymap, modes: { ...keymap.modes, normal: { kind: "branch" as const, children } } } as CompiledKeymap;
  const tree = scope_tree_of(wide, LOCKED, real_check);
  assert.equal(Object.keys(table_of(wide, tree)!.panels).length, 64);
});

// A keymap with `groups` panels under `s` besides the default ones.
function keymap_with_groups(groups: number): CompiledKeymap {
  const keymap = DEFAULT_KEYMAP_COMPILED;
  const leaf = keymap.modes.normal!.children["J"]!;
  const children = Object.fromEntries(Array.from({ length: groups }, (_, index) => [`x${index}`, { kind: "branch" as const, children: { a: leaf } }]));
  const normal = { ...keymap.modes.normal!, children: { ...keymap.modes.normal!.children, s: { kind: "branch" as const, children } } };
  return { ...keymap, modes: { ...keymap.modes, normal } } as CompiledKeymap;
}

test("a module without which_key_256 gets at most 64 panels and one with it gets up to 256", async (t) => {
  t.mock.method(console, "warn", () => undefined);
  const wide = keymap_with_groups(200);
  for (const [hello, expected] of [[hello_with("visual"), 64], [hello_with("whichkey", "visual"), 239]] as const) {
    const { module, config, state } = setup({ hello });
    config.keymap = wide;
    await module.sync();
    const count = Object.keys(state()?.which_key?.panels ?? {}).length;
    assert.equal(count, expected, JSON.stringify(hello));
  }
});

test("a table over 256 panels trims to 256 and the validator keeps all of them", (t) => {
  t.mock.method(console, "warn", () => undefined);
  const table = which_key_table_of_keymap(keymap_with_groups(300), scope_tree_of(keymap_with_groups(300), LOCKED, real_check), find_command, { links: true }, { max_panels: MAX_WHICH_KEY_PANELS });
  assert.equal(Object.keys(table!.panels).length, MAX_WHICH_KEY_PANELS);
  assert.equal(MAX_WHICH_KEY_PANELS, 256);
  assert.ok(which_key_table_of(table));
});

test("panels of real density over the byte limit trim deepest first and the table is still sent", (t) => {
  const warn = t.mock.method(console, "warn", () => undefined);
  const keymap = DEFAULT_KEYMAP_COMPILED;
  const leaf = keymap.modes.normal!.children["J"]!;
  const rows = Object.fromEntries(["a", "b", "c", "d", "e", "f", "g"].map((key) => [key, leaf]));
  const groups = Object.fromEntries(Array.from({ length: 200 }, (_, index) => [`x${index}`, { kind: "branch" as const, children: rows }]));
  const normal = { ...keymap.modes.normal!, children: { ...keymap.modes.normal!.children, s: { kind: "branch" as const, children: groups } } };
  const wide = { ...keymap, modes: { ...keymap.modes, normal } } as CompiledKeymap;
  const tree = scope_tree_of(wide, LOCKED, real_check);
  const table = which_key_table_of_keymap(wide, tree, find_command, { links: true }, { mode_rows: mode_rows_of(wide, tree), max_panels: MAX_WHICH_KEY_PANELS });
  assert.ok(table, "a table is sent");
  const paths = Object.keys(table.panels);
  assert.ok(paths.length > 64 && paths.length < 205, `${paths.length} panels`);
  for (const kept of ["g", ";", "z", "e", "s"]) assert.ok(paths.includes(kept), kept);
  assert.ok(table.modes?.devtools?.g, "the DevTools panel stays");
  assert.ok(new TextEncoder().encode(JSON.stringify(table)).length <= MAX_WHICH_KEY_BYTES);
  assert.ok(warn.mock.calls.some((call) => /bytes, so these were left out/.test(String(call.arguments[0]))));
});

// The state the background writes, with the default keymap and the locked-page commands.
function setup({ which_key_delay_ms = DEFAULT_KEYMAP_COMPILED.which_key_delay_ms, on = true, disabled = false, with_lookup = true, hello = hello_with("whichkey", "visual") as Record<string, unknown> | null } = {}) {
  const data = new Map<string, unknown>();
  const timers: (() => void)[] = [];
  if (hello) data.set(BROWSER_MODULE_HELLO_STORAGE_KEY, hello);
  const config = { keymap: { ...DEFAULT_KEYMAP_COMPILED, which_key_delay_ms } as CompiledKeymap, on, disabled, now: 0, recording: false, recording_private: false };
  const module = create_browser_module({
    session: {
      get: async (key: string | string[]) => Object.fromEntries([key].flat().filter((name) => data.has(name)).map((name) => [name, data.get(name)])),
      set: async (items: Record<string, unknown>) => void Object.entries(items).forEach(([key, value]) => data.set(key, structuredClone(value))),
      remove: async (keys: string | string[]) => void [keys].flat().forEach((key) => data.delete(key)),
    } as never,
    is_on: async () => config.on,
    read_disabled: async () => config.disabled,
    read_keymap: async () => config.keymap,
    read_tab_records: async () => ({}),
    read_recording: async () => config.recording,
    read_recording_in: async (is_private: boolean) => config.recording && is_private === config.recording_private,
    check_args: real_check,
    locked_commands: LOCKED,
    ...(with_lookup && { find_command }),
    handlers: {},
    now: () => config.now,
    later: (run: () => void) => void timers.push(run),
  });
  const state = () => data.get(BROWSER_MODULE_STATE_STORAGE_KEY) as ModuleState | undefined;
  // A sync asks for a hello read behind itself, and a hello that changed the leaf asks for another sync.
  const sync = async () => {
    await module.sync();
    for (let turn = 0; turn < 4; turn++) await module.tab_changed("0", undefined);
  };
  return { module: { ...module, sync }, config, state, data, timers };
}

test("the state carries the table beside the tree, and a keymap change rewrites it", async () => {
  const { module, config, state } = setup({ hello: hello_with("whichkey", "visual") });
  await module.sync();
  // No hello yet, so the mode keys are not in the tree and not in the table.
  // Nor `aa` and the media actions that wait for `hint_media_mode` (`am`, `ac`, `ar`, `ai`, `a,`, `a.`).
  const pre_mode_check = (id: string, args: Record<string, unknown> | undefined) => (id === "media.act" && MEDIA_MODE_ACTIONS.includes(String(args?.["action"])) ? undefined : real_check(id, args));
  const pre_hello_tree = scope_tree_of(DEFAULT_KEYMAP_COMPILED, LOCKED, pre_mode_check, native_allowed_by(false));
  assert.deepEqual(state()?.which_key, which_key_table_of_keymap(DEFAULT_KEYMAP_COMPILED, pre_hello_tree, find_command, {}, { mode_rows: { ...mode_rows_of(DEFAULT_KEYMAP_COMPILED, pre_hello_tree, false), surface_keys: ADDON_PANEL_KEYS, addon_popup_keys: ADDON_POPUP_KEYS, devtools_table: DEVTOOLS_TREE_KEYS, caret_keys: caret_rows_of(DEFAULT_KEYMAP_COMPILED, real_check, 64)!, keymap_modes: keymap_mode_rows_of(DEFAULT_KEYMAP_COMPILED, real_check, [])! }, max_panels: MAX_WHICH_KEY_PANELS, limits: { modes: MAX_WHICH_KEY_KEYMAP_MODES, root_rows: MAX_WHICH_KEY_ROOT_ROWS } }));
  assert.ok(state()?.which_key?.modes?.sidebar?.["g"], "the state's table has no sidebar panels");
  config.keymap = { ...config.keymap, which_key_border: "round" };
  await module.sync();
  assert.equal((state()?.which_key as WhichKeyTable).border, "round");
  config.keymap = { ...config.keymap, which_key_delay_ms: 0 };
  await module.sync();
  assert.deepEqual([state()?.which_key?.delay_ms, state()?.which_key?.panels], [0, {}], "which-key off, the root list only");
});

test("no table while DesertFox is switched off, with no registry lookup, or once the setting is off", async () => {
  const off = setup({ disabled: true });
  await off.module.sync();
  assert.equal(off.state()?.which_key, undefined);
  const no_lookup = setup({ with_lookup: false });
  await no_lookup.module.sync();
  assert.ok(no_lookup.state()?.tree);
  assert.equal(no_lookup.state()?.which_key, undefined);
  const consent = setup();
  await consent.module.sync();
  consent.config.on = false;
  await consent.module.sync();
  assert.equal(consent.state(), undefined, "the setting off removes the state and the table with it");
});

const root_leaf_keys = (state: ModuleState | undefined) => Object.entries(state?.tree?.children ?? {}).filter(([, node]) => typeof node === "object" && "native" in node && node.native === "help.whichkey").map(([token]) => token);

test("the help.whichkey leaf goes only to a module whose hello says it shows the root list, so an older module keeps its whole tree", async () => {
  const old = setup({ hello: { v: 1, module_version: "1" } });
  await old.module.sync();
  assert.deepEqual(root_leaf_keys(old.state()), []);
  assert.ok(Object.keys(old.state()?.tree?.children ?? {}).length > 10, "the other keys stay");
  assert.equal(old.state()?.keys.some((row) => row.id === "help.whichkey"), false);
  const none = setup({ hello: null });
  await none.module.sync();
  assert.deepEqual(root_leaf_keys(none.state()), []);
  const current = setup();
  await current.module.sync();
  assert.deepEqual(root_leaf_keys(current.state()), ["<A-?>"]);
  assert.ok(Object.hasOwn((current.state()?.tree?.children["," ] as ScopeTree).children, "?"));
});

test("the leaf stays out when no root ships, so the key stays with the page", async () => {
  const no_lookup = setup({ with_lookup: false });
  await no_lookup.module.sync();
  assert.deepEqual(root_leaf_keys(no_lookup.state()), []);
});

test("a hello that gains the flag rewrites the state with the leaf, and one that loses it takes the leaf out", async () => {
  const { module, state, config, data, timers } = setup({ hello: null });
  await module.sync();
  assert.deepEqual(root_leaf_keys(state()), []);
  for (const [hello, leaf_keys] of [[hello_with("whichkey"), ["<A-?>"]], [{ v: 1, module_version: "2" }, []]] as const) {
    data.set(BROWSER_MODULE_HELLO_STORAGE_KEY, hello);
    config.now += HELLO_MIN_INTERVAL_MS + 1;
    timers.splice(0).forEach((run) => run());
    module.read_hello();
    for (let turn = 0; turn < 4; turn++) await module.tab_changed("0", undefined);
    assert.deepEqual(root_leaf_keys(state()), leaf_keys);
  }
});

// The mode leaves for caret and visual mode, `v`, `V` and `gV`, in the tree the state carries.
const MODE_LEAF_KEYS = [["v"], ["V"], ["g", "V"]];
const leaf_at = (tree: ScopeTree | undefined, keys: string[]) => {
  let node: unknown = tree;
  for (const key of keys) node = (node as ScopeTree | undefined)?.children?.[key];
  return node;
};
async function mode_leaves_for(hello: Record<string, unknown> | null) {
  const world = setup({ hello });
  await world.module.sync();
  return MODE_LEAF_KEYS.map((keys) => leaf_at(world.state()?.tree, keys));
}

test("the visual part turns the caret and visual leaves on", async () => {
  const leaves = await mode_leaves_for(hello_with("visual"));
  assert.deepEqual(leaves.map((node) => (node as { native: string }).native), ["mode.caret", "mode.visual", "mode.caret"]);
});

test("a hello without the visual part, or with no level, keeps the mode leaves off", async () => {
  for (const hello of [hello_of({ off: ["visual"] }), { v: 1, module_version: "1", f: "v", b: "2" }]) {
    assert.ok((await mode_leaves_for(hello)).every((node) => node === undefined), JSON.stringify(hello));
  }
});

test("an older module with no f, and a state with no hello yet, get no mode leaves", async () => {
  assert.ok((await mode_leaves_for({ v: 1, module_version: "0.9", bar: true, which_key_root: true })).every((node) => node === undefined));
  assert.ok((await mode_leaves_for(null)).every((node) => node === undefined));
});

test("a module with the commands part but not the visual part gets the insert leaves and no caret or visual leaves", async () => {
  const world = setup({ hello: hello_with("commands") });
  await world.module.sync();
  assert.ok(MODE_LEAF_KEYS.every((keys) => leaf_at(world.state()?.tree, keys) === undefined));
  assert.deepEqual(leaf_at(world.state()?.tree, ["i"]), { native: "mode.insert", args: {} });
});

test("an about: page's tree has no caret or visual leaf for a hello without the visual part, and has them with it", async () => {
  const keymap = compile_config({ config: { ...empty_config(), settings: { site_rules: [{ site: "about:config", bind: { Q: { id: "page.reload" } } }] } as never }, default_keymap: DEFAULT_KEYMAP, default_site_rows: [], get_command: (id) => registry.get(id), enum_sources: {} }).compiled;
  for (const [hello, expected] of [[hello_with("commands"), false], [hello_with("commands", "visual"), true]] as const) {
    const { module, state, config } = setup({ hello });
    config.keymap = keymap;
    await module.sync();
    assert.ok(state()?.address_trees?.[0]?.tree.children["Q"], "the about: tree is there");
    assert.deepEqual(MODE_LEAF_KEYS.map((keys) => leaf_at(state()?.address_trees?.[0]?.tree, keys) !== undefined), MODE_LEAF_KEYS.map(() => expected));
  }
});

test("a module without the hb feature gets panels with no link-only hint keys, and one with it gets them", () => {
  const without = which_key_table_of_keymap(DEFAULT_KEYMAP_COMPILED, DEFAULT_TREE, find_command, {})!;
  const keys = (table: WhichKeyTable, path: string) => table.panels[path]?.rows.map((row) => row.keys) ?? [];
  // `f` and `F` run on any module, the rest of the group needs `hb`.
  assert.ok(without.root!.rows.some((row) => row.keys === "f"));
  assert.ok(!keys(without, "W").includes("h"), "the W panel lists Wh for a module without hb");
  for (const key of ["l", "I", "n", "r", "Y"]) assert.ok(!keys(without, ";").includes(key), key);
  assert.ok(keys(table_of()!, ";").includes("l") && keys(table_of()!, "W").includes("h"));
});

test("the help.whichkey leaf follows the hello flag on an about: page's tree too", async () => {
  const keymap = compile_config({ config: { ...empty_config(), settings: { site_rules: [{ site: "about:config", bind: { Q: { id: "page.reload" } } }] } as never }, default_keymap: DEFAULT_KEYMAP, default_site_rows: [], get_command: (id) => registry.get(id), enum_sources: {} }).compiled;
  const root_leaves = (state: ModuleState | undefined) => Object.entries(state?.address_trees?.[0]?.tree.children ?? {}).filter(([, node]) => typeof node === "object" && "native" in node && node.native === "help.whichkey").map(([token]) => token);
  for (const [hello, expected] of [[hello_with("whichkey"), ["<A-?>"]], [hello_of({ off: ["whichkey"] }), []]] as const) {
    const { module, state, config } = setup({ hello: { ...hello } });
    config.keymap = { ...keymap, which_key_delay_ms: 500 };
    await module.sync();
    assert.ok(state()?.address_trees?.[0]?.tree.children["Q"], "the about: tree is there");
    assert.deepEqual(root_leaves(state()), expected);
    assert.deepEqual(root_leaf_keys(state()), expected);
  }
});

test("the module's own hello decides whether the hover, double click and download keys are listed", async () => {
  const keys_in = async (hints: boolean, path: string) => {
    const { module, state } = setup({ hello: hints ? hello_of() : hello_of({ off: ["chrome-hints"] }) });
    await module.sync();
    return state()?.which_key?.panels[path]?.rows.map((row) => row.keys) ?? [];
  };
  for (const [path, key] of [["; h", "b"], ["; 2", "b"], ["; d", "l"]] as const) {
    assert.ok((await keys_in(true, path)).includes(key), `${path} ${key} missing with hint_states`);
    assert.ok(!(await keys_in(false, path)).includes(key), `${path} ${key} listed without the chrome-hints part`);
  }
});

test("the devtools set holds the g group with the labels of its second keys, and a delay of 0 or no rows leave it out", () => {
  const table = which_key_table_of_keymap(DEFAULT_KEYMAP_COMPILED, DEFAULT_TREE, find_command, { links: true }, { mode_rows: mode_rows_of() })!;
  assert.deepEqual(Object.keys(table.modes!.devtools!), ["g"]);
  assert.deepEqual([table.modes!.devtools!["g"]!.title, panel_rows(table.modes!.devtools!["g"])], [["+Go"], ["t Next tool", "T Previous tool"]]);
  assert.deepEqual(which_key_table_of(table), table);
  const without = which_key_table_of_keymap(DEFAULT_KEYMAP_COMPILED, DEFAULT_TREE, find_command, { links: true }, { mode_rows: { ...mode_rows_of(), devtools_keys: [] } })!;
  assert.equal(without.modes?.devtools, undefined);
  assert.equal(which_key_table_of_keymap({ ...DEFAULT_KEYMAP_COMPILED, which_key_delay_ms: 0 }, DEFAULT_TREE, find_command, { links: true }, { mode_rows: mode_rows_of() })!.modes, undefined);
});

test("the sidebar panel set lists the sidebar's own rows and the hint.browser binding, and the range set the range's prefixes", () => {
  const table = which_key_table_of_keymap(DEFAULT_KEYMAP_COMPILED, DEFAULT_TREE, find_command, { links: true }, { mode_rows: mode_rows_of() })!;
  assert.deepEqual(Object.keys(table.modes!.sidebar!).sort(), [";", "; B", "; n", "; r", "; y", "W", "g"]);
  assert.deepEqual([table.modes!.sidebar!["g"]!.title, panel_rows(table.modes!.sidebar!["g"])], [["+Go"], ["g First row"]]);
  assert.ok(panel_rows(table.modes!.sidebar![";"])?.includes("C Hint browser buttons"), "the hint.browser binding is not listed under ;");
  assert.notDeepEqual(table.modes!.sidebar!["g"]!.rows, table.panels["g"]!.rows, "the sidebar g lists the Go group");
  assert.deepEqual(Object.keys(table.modes!.range!).sort(), ["W", "b", "g", "w", "y"]);
  assert.deepEqual([table.modes!.range!["b"]!.title, panel_rows(table.modes!.range!["b"])], [["+Bookmark"], ["a Bookmark the tabs", "A Bookmark the tabs, pick the folder", "d Remove the bookmarks of the tabs"]]);
  assert.deepEqual([table.modes!.range!["w"]!.title, panel_rows(table.modes!.range!["w"])], [["+Workspaces"], ["m Move the tabs to a workspace", "n New workspace with the tabs"]]);
  assert.deepEqual([table.modes!.range!["W"]!.title, panel_rows(table.modes!.range!["W"])], [["+Windows"], ["a Move the tabs to another window", "D Move the tabs to a new window"]]);
  assert.deepEqual(panel_rows(table.modes!.range!["g"]), ["a Add the tabs to a group", "A Put the tabs in a new group", "d Take the tabs out of their groups", "g Extend to the first tab", "w Move the groups of the tabs to a workspace"]);
  assert.equal(table.modes!.range!["y"]!.title[0], "+Copy");
  assert.deepEqual(table.modes!.range!["y"]!.rows.map((row) => row.keys), ["m", "o", "t", "y"]);
  assert.deepEqual(which_key_table_of(table), table);
});

test("the default keymap binds hint.browser to ;C alone, with no modifier variant and nothing under g", () => {
  assert.deepEqual(chrome_hint_keys_of_keymap(DEFAULT_KEYMAP_COMPILED), [[";", "C"]]);
});

test("the sidebar panel set lists the page hint keys that run over rows, and the follow and link keys, and none of hover, focus, download or the text copies", () => {
  const table = which_key_table_of_keymap(DEFAULT_KEYMAP_COMPILED, DEFAULT_TREE, find_command, { links: true, filters: true, states: true, texts: true }, { mode_rows: mode_rows_of() })!;
  const sidebar = table.modes!.sidebar!;
  assert.deepEqual(panel_rows(sidebar["W"]), ["h Click element in new window"]);
  assert.deepEqual(sidebar["; y"]!.rows.map((row) => row.keys), ["l"], "a text or picture copy is listed");
  assert.deepEqual(sidebar["; B"]!.rows.map((row) => row.keys), ["l"]);
  const follow = sidebar[";"]!.rows.map((row) => row.keys);
  for (const key of ["l", "b", "a", "t"]) assert.ok(follow.includes(key), `; ${key} (follow) is not listed`);
  assert.ok(!follow.includes("i") && !follow.includes("f"), "a follow on inputs or a focus key is listed");
  const listed = Object.values(sidebar).flatMap((panel) => panel.rows.map((row) => row.command)).join("|");
  assert.doesNotMatch(listed, /hover|focus|double|download|copy text|image|input/i);
  assert.ok(Object.keys(sidebar).length <= MAX_WHICH_KEY_MODE_PANELS, "the default keymap is over the mode panel cap");
});

test("an older module's d, sent as the close, is listed as the close and not as the duplicate", () => {
  const labels = (strip_tab_keys: boolean) => {
    const rows = { ...all_mode_rows_of(), sidebar_keys: sidebar_rows_of(DEFAULT_KEYMAP_COMPILED, real_check, true, true, strip_tab_keys) };
    const root = which_key_table_of_keymap(DEFAULT_KEYMAP_COMPILED, DEFAULT_TREE, find_command, { links: true }, { mode_rows: rows })!.keymap_modes!.sidebar!.root!;
    return Object.fromEntries(root.rows.filter((row) => row.keys === "d" || row.keys === "x").map((row) => [row.keys, row.command]));
  };
  assert.deepEqual(labels(false), { d: "Close the tab", x: "Close the tab" });
  assert.deepEqual(labels(true), { d: "Duplicate the tab", x: "Close the tab" });
});

test("a sidebar row on the path of a page hint key wins in the sidebar panel", () => {
  const keymap = compiled({ ...empty_config(), keymap: { sidebar: { ";y": { id: "sidebar.first", label: "First row" } } } as never });
  const table = which_key_table_of_keymap(keymap, scope_tree_of(keymap, LOCKED, real_check), find_command, { links: true, filters: true, states: true, texts: true }, { mode_rows: mode_rows_of(keymap) })!;
  assert.equal(table.modes!.sidebar![";"]!.rows.find((row) => row.keys === "y")?.command, "First row");
  assert.equal(table.modes!.sidebar!["; y"], undefined, "the hint's prefix panel shadows the sidebar row");
});

test("the panel sets follow the keymap: a remapped prefix moves its panel, and with no rows or which-key off there is no set", () => {
  const keymap = compiled({ ...empty_config(), keymap: { sidebar: { gg: null, zf: { id: "sidebar.first", label: "First row" } }, normal: { ";C": null, ",B": { id: "hint.browser" } }, tab_visual: { yy: null, ym: null, yo: null, yt: null } } as never });
  const table = which_key_table_of_keymap(keymap, scope_tree_of(keymap, LOCKED, real_check), find_command, { links: true }, { mode_rows: mode_rows_of(keymap) })!;
  assert.deepEqual(Object.keys(table.modes!.sidebar!).sort(), [",", "; B", "; n", "; r", "; y", ";", "W", "z"].sort());
  assert.deepEqual(table.modes!.sidebar![","]!.rows.map((row) => row.keys), ["B"]);
  assert.deepEqual(panel_rows(table.modes!.sidebar!["z"]), ["f First row"]);
  assert.deepEqual(Object.keys(table.modes!.range!).sort(), ["W", "b", "g", "w"]);
  assert.equal(which_key_table_of_keymap(DEFAULT_KEYMAP_COMPILED, DEFAULT_TREE, find_command, {})!.modes, undefined, "no rows gave a set");
  const off = which_key_table_of_keymap({ ...DEFAULT_KEYMAP_COMPILED, which_key_delay_ms: 0 }, DEFAULT_TREE, find_command, { links: true }, { mode_rows: mode_rows_of() })!;
  assert.equal(off.modes, undefined);
});

test("the validator keeps the known panel sets, drops an unknown source and refuses a bad set or one over its cap", () => {
  const table = which_key_table_of_keymap(DEFAULT_KEYMAP_COMPILED, DEFAULT_TREE, find_command, { links: true }, { mode_rows: mode_rows_of() })!;
  const panel = table.modes!.sidebar!["g"]!;
  assert.deepEqual(which_key_table_of({ ...table, modes: { ...table.modes, devtools_later: { g: panel } } })?.modes, table.modes);
  assert.equal(which_key_table_of({ ...table, modes: { sidebar: { g: { title: [], rows: [] } } } }), undefined);
  assert.equal(which_key_table_of({ ...table, modes: { sidebar: { "g\u0000": panel } } }), undefined);
  assert.equal(which_key_table_of({ ...table, modes: [] }), undefined);
  const many = Object.fromEntries(Array.from({ length: MAX_WHICH_KEY_MODE_PANELS + 1 }, (_, index) => [`<F${index + 1}>`, panel]));
  assert.equal(which_key_table_of({ ...table, modes: { range: many } }), undefined);
});

test("a panel set over its limit loses its deepest panels, and the other sets, the lists and the panels stay", (t) => {
  t.mock.method(console, "warn", () => undefined);
  const sidebar = Object.fromEntries(Array.from({ length: MAX_WHICH_KEY_MODE_PANELS + 1 }, (_, index) => [`<F${index + 1}>j`, { id: "sidebar.down", label: "Next row" }]));
  const keymap = compiled({ ...empty_config(), keymap: { sidebar } as never });
  const rows = mode_rows_of(keymap);
  assert.ok(rows.sidebar_keys.length > MAX_WHICH_KEY_MODE_PANELS, "the keymap did not make enough prefixes");
  const table = which_key_table_of_keymap(keymap, scope_tree_of(keymap, LOCKED, real_check), find_command, { links: true }, { mode_rows: rows })!;
  assert.equal(Object.keys(table.modes!.sidebar!).length, MAX_WHICH_KEY_MODE_PANELS);
  assert.ok(table.modes!.range && table.keymap_modes?.sidebar?.root);
  assert.ok(table.root && Object.keys(table.panels).length > 0);
});

test("the text copy keys are listed only for a module that says hint_texts, in the table and from the module's own hello", async () => {
  const rows = (table: ReturnType<typeof table_of>, path: string) => table!.panels[path]?.rows.map((row) => row.keys) ?? [];
  const with_texts = which_key_table_of_keymap(DEFAULT_KEYMAP_COMPILED, DEFAULT_TREE, find_command, { links: true, filters: true, states: true, texts: true });
  const without = which_key_table_of_keymap(DEFAULT_KEYMAP_COMPILED, DEFAULT_TREE, find_command, { links: true, filters: true, states: true });
  for (const key of ["t", "h", "c", "i"]) {
    assert.ok(rows(with_texts, "; y").includes(key), `; y ${key} missing with ht`);
    assert.ok(!rows(without, "; y").includes(key), `; y ${key} listed without ht`);
  }
  const keys_in = async (hello: Record<string, unknown>) => {
    const { module, state } = setup({ hello });
    await module.sync();
    return state()?.which_key?.panels["; y"]?.rows.map((row) => row.keys) ?? [];
  };
  assert.ok((await keys_in(hello_of())).includes("t"));
  assert.ok(!(await keys_in(hello_of({ off: ["chrome-hints"] }))).includes("t"));
});

const settle = async (module: { tab_changed: (id: string, record: undefined) => Promise<void> }) => {
  for (let turn = 0; turn < 4; turn++) await module.tab_changed("0", undefined);
};

test("a recording starting or ending rewrites the tree with the stop key in place of the record key", async () => {
  const { module, config, state } = setup();
  await module.sync();
  assert.deepEqual(state()?.tree?.children["q"], { children: { "": "forward" } });
  config.recording = true;
  module.storage_changed({ [MACRO_RECORDING_STORAGE_KEY]: { newValue: { register: "a", steps: [] } } }, "session");
  await settle(module);
  assert.equal(state()?.tree?.children["q"], "forward");
  assert.equal(state()?.tree?.records_keys, true, "the module reports its native keys while a macro records");
  assert.equal(state()?.tree?.records_private_keys, undefined, "only for the windows of the recording's privacy");
  assert.equal(state()?.which_key?.root?.rows.find((row) => row.keys === "q")?.command, "Stop recording");
  config.recording = false;
  module.storage_changed({ [MACRO_RECORDING_PRIVATE_STORAGE_KEY]: { oldValue: { register: "a", steps: [] } } }, "session");
  await settle(module);
  assert.deepEqual(state()?.tree?.children["q"], { children: { "": "forward" } });
  assert.equal(state()?.tree?.records_keys, undefined);
});

test("a private recording asks for the private windows' keys only", async () => {
  const { module, config, state } = setup();
  await module.sync();
  [config.recording, config.recording_private] = [true, true];
  module.storage_changed({ [MACRO_RECORDING_PRIVATE_STORAGE_KEY]: { newValue: { register: "a", steps: [] } } }, "session");
  await settle(module);
  assert.deepEqual([state()?.tree?.records_keys, state()?.tree?.records_private_keys], [undefined, true]);
});

test("a recorded step rewrites the recording key but not the state, so a held key does not sync at key repeat", async () => {
  const { module, config, state } = setup();
  await module.sync();
  config.recording = true;
  const started = { register: "a", steps: [] };
  module.storage_changed({ [MACRO_RECORDING_STORAGE_KEY]: { newValue: started } }, "session");
  await settle(module);
  assert.equal(state()?.tree?.children["q"], "forward");
  // A sync after this change would read recording false and swap q back, so a swap that stays proves no sync ran.
  config.recording = false;
  module.storage_changed({ [MACRO_RECORDING_STORAGE_KEY]: { oldValue: started, newValue: { register: "a", steps: [{ id: "tab.next" }] } } }, "session");
  await settle(module);
  assert.equal(state()?.tree?.children["q"], "forward", "a steps-only change synced");
});

test("a site bind under the record key leaves the stop key on the about: tree and the global tree", () => {
  const site = compiled({ ...empty_config(), settings: { site_rules: [{ site: "about:support", bind: { qx: { id: "tab.pin" } } }] } as never });
  const idle = address_trees_of_keymap(site, LOCKED, real_check);
  assert.notEqual(idle[0]!.tree.children["q"], "forward", "idle, q is a prefix of qx");
  const recording = address_trees_of_keymap(site, LOCKED, real_check, undefined, true);
  assert.equal(recording[0]!.tree.children["q"], "forward");
  assert.equal(scope_tree_of(keymap_while_recording(site, true), LOCKED, real_check).children["q"], "forward");
});

// ---- The limits of the module: the names of `keymap_modes` (`m`) and the rows of the first-key list (`r`).

// `count` plain keys and `groups` groups bound on top of the default ones, all keys the module runs.
const with_first_keys = (count: number, groups = 0): CompiledKeymap => {
  const leaf = DEFAULT_KEYMAP_COMPILED.modes.normal!.children["J"]!;
  const plain = Object.fromEntries(Array.from({ length: count }, (_, index) => [`<F${index + 20}>`, leaf]));
  const grouped = Object.fromEntries(Array.from({ length: groups }, (_, index) => [`<C-F${index + 20}>`, { kind: "branch" as const, children: { a: leaf } }]));
  const normal = { ...DEFAULT_KEYMAP_COMPILED.modes.normal!, children: { ...DEFAULT_KEYMAP_COMPILED.modes.normal!.children, ...plain, ...grouped } };
  return { ...DEFAULT_KEYMAP_COMPILED, modes: { ...DEFAULT_KEYMAP_COMPILED.modes, normal } } as CompiledKeymap;
};

test("rows_within_limit drops the last plain keys before any group, and a list that fits stays as it is", () => {
  const rows = [{ keys: "a" }, { keys: "b" }, { keys: "g", more: true }, { keys: "z", more: true }];
  assert.deepEqual(rows_within_limit(rows, 4), rows);
  assert.deepEqual(rows_within_limit(rows, 3).map((row) => row.keys), ["a", "g", "z"]);
  assert.deepEqual(rows_within_limit(rows, 1).map((row) => row.keys), ["g"], "groups alone over the limit keep the first");
});

test("the root list holds 80 rows for a module without r and 96 with it, and the groups stay", () => {
  const default_rows = full_table().root!.rows;
  const keymap = with_first_keys(40, 2);
  for (const [limits, kept] of [[undefined, MAX_WHICH_KEY_ROWS], [{ modes: 8, root_rows: 80 }, MAX_WHICH_KEY_ROWS], [ALL_LIMITS, MAX_WHICH_KEY_ROOT_ROWS]] as const) {
    const rows = which_key_table_of_keymap(keymap, scope_tree_of(keymap, LOCKED, real_check), find_command, { links: true, filters: true, states: true, texts: true, frames: true, visuals: true, media: true, inspects: true, grabs: true, media_modes: true, grab_moves: true, items: true }, { max_panels: MAX_WHICH_KEY_PANELS, media_which_key: true, ...(limits && { limits }) })!.root!.rows;
    assert.equal(rows.length, kept);
    const groups = rows.filter((row) => row.more).map((row) => row.keys);
    for (const { keys } of default_rows.filter((row) => row.more)) assert.ok(groups.includes(keys), keys);
    assert.ok(groups.includes("<C-F20>") && groups.includes("<C-F21>"));
  }
  const few = with_first_keys(MAX_WHICH_KEY_ROWS + 1 - default_rows.length);
  assert.equal(full_table(few).root!.rows.length, 81, "81 first keys lose no line with r");
  assert.equal(full_table(few, module_limits({})).root!.rows.length, 80);
});

const module_limits = (hello: { m?: number; r?: number }): WhichKeyLimits => ({ modes: hello.m ?? 8, root_rows: hello.r ?? 80 });

test("a module without m gets at most eight lists, the ones it draws among them, and one with m gets all in the fixed order", () => {
  const all = full_table();
  assert.deepEqual(Object.keys(all.keymap_modes!), WHICH_KEY_LIST_MODES);
  const older = full_table(DEFAULT_KEYMAP_COMPILED, module_limits({}));
  assert.deepEqual(Object.keys(older.keymap_modes!), WHICH_KEY_LIST_MODES.slice(0, LEGACY_MAX_WHICH_KEY_KEYMAP_MODES));
  for (const name of ["popup", "sidebar", "range", "item", "item_visual", "grab", "devtools"] as const) assert.deepEqual(older.keymap_modes![name], all.keymap_modes![name], name);
  assert.equal(Object.keys(full_table(DEFAULT_KEYMAP_COMPILED, { modes: 3, root_rows: 80 }).keymap_modes!).length, 3);
  for (const table of [all, older]) assert.deepEqual(which_key_table_of(table), table);
});

test("each caret mode's list holds the keys the module runs there, the list key and Escape, with the web page's labels", () => {
  const table = full_table();
  for (const mode of ["caret", "visual", "visual_line"] as const) {
    const rows = table.keymap_modes![mode]!.root!.rows;
    const keys = rows.map((row) => row.keys);
    const sent = caret_rows_of(DEFAULT_KEYMAP_COMPILED, real_check, 64)![mode]!;
    assert.deepEqual([...keys].sort(), [...new Set([...sent.map((row) => row.keys[0]!), "<Escape>"])].sort(), mode);
    assert.ok(keys.includes("<A-?>"));
    for (const key of ["/", "n", "N", "*", "#", "<C-[>", "<ArrowDown>"]) assert.ok(!keys.includes(key), `${mode} lists ${key}`);
    const web = new Map(panel_after_prefix(DEFAULT_KEYMAP_COMPILED.modes[mode], [], find_command).rows.map((row) => [row.keys, row]));
    for (const row of rows) assert.deepEqual([row.command, row.more === true], [web.get(row.keys)?.command, web.get(row.keys)?.more === true], `${mode} ${row.keys}`);
    assert.deepEqual(table.keymap_modes![mode]!.panels, {});
  }
});

test("a caret list follows a remap, leaves out a visual-only key in caret mode and an unbound Escape, and stays with no list key", () => {
  const keymap = compiled({ ...empty_config(), keymap: { caret: { j: "", x: { id: "caret.move", args: { unit: "line" } }, o: { id: "visual.act", args: { action: "swap" } }, "<A-?>": "", "<Escape>": "" } } as never });
  const keys = full_table(keymap).keymap_modes!.caret!.root!.rows.map((row) => row.keys);
  assert.ok(keys.includes("x") && keys.includes("k"));
  for (const gone of ["j", "o", "<A-?>", "<Escape>"]) assert.ok(!keys.includes(gone), gone);
});

test("over the byte cap the lists past the eighth go before any prefix panel, and the other lists only after the last panel", (t) => {
  t.mock.method(console, "warn", () => undefined);
  const bytes = (table: WhichKeyTable) => new TextEncoder().encode(JSON.stringify(table)).length;
  // Groups under a first key of their own, one panel each.
  const grown = (groups: number, rows: number): CompiledKeymap => {
    const leaf = { ...DEFAULT_KEYMAP_COMPILED.modes.normal!.children["J"]!, label: "x".repeat(60) };
    const children = Object.fromEntries(Array.from({ length: groups }, (_, index) => [`x${index}`, { kind: "branch" as const, children: Object.fromEntries(Array.from({ length: rows }, (_, row) => [`k${row}`, leaf])) }]));
    const normal = { ...DEFAULT_KEYMAP_COMPILED.modes.normal!, children: { ...DEFAULT_KEYMAP_COMPILED.modes.normal!.children, "<F20>": { kind: "branch" as const, children } } };
    return { ...DEFAULT_KEYMAP_COMPILED, modes: { ...DEFAULT_KEYMAP_COMPILED.modes, normal } } as CompiledKeymap;
  };
  const default_panels = Object.keys(full_table().panels).length;
  let saw_lists_go = false;
  let saw_panels_go = false;
  for (let groups = 1; groups <= 100; groups++) {
    const table = full_table(grown(groups, 5));
    assert.ok(bytes(table) <= MAX_WHICH_KEY_BYTES, `${groups} groups`);
    assert.ok(table.root && table.modes?.sidebar, `${groups} groups`);
    const lists = Object.keys(table.keymap_modes!);
    assert.deepEqual(lists, WHICH_KEY_LIST_MODES.slice(0, lists.length), "the lists go from the end");
    const lost_panels = Object.keys(table.panels).length < default_panels + 1 + groups;
    if (lists.length < WHICH_KEY_LIST_MODES.length) saw_lists_go = true;
    if (lost_panels) {
      saw_panels_go = true;
      assert.equal(lists.length, LEGACY_MAX_WHICH_KEY_KEYMAP_MODES, `${groups} groups lost a panel and kept a list past the eighth`);
    } else assert.ok(lists.length >= LEGACY_MAX_WHICH_KEY_KEYMAP_MODES);
  }
  assert.ok(saw_lists_go && saw_panels_go, "the keymaps did not reach the cap");
});

test("over the byte cap the popup's set and list go before any panel, panel set or other list", (t) => {
  t.mock.method(console, "warn", () => undefined);
  const grown = (groups: number): CompiledKeymap => {
    const leaf = { ...DEFAULT_KEYMAP_COMPILED.modes.normal!.children["J"]!, label: "x".repeat(60) };
    const children = Object.fromEntries(Array.from({ length: groups }, (_, index) => [`x${index}`, { kind: "branch" as const, children: Object.fromEntries(Array.from({ length: 5 }, (_, row) => [`k${row}`, leaf])) }]));
    const normal = { ...DEFAULT_KEYMAP_COMPILED.modes.normal!, children: { ...DEFAULT_KEYMAP_COMPILED.modes.normal!.children, "<F20>": { kind: "branch" as const, children } } };
    return { ...DEFAULT_KEYMAP_COMPILED, modes: { ...DEFAULT_KEYMAP_COMPILED.modes, normal } } as CompiledKeymap;
  };
  const default_table = full_table();
  const other_lists = WHICH_KEY_LIST_MODES.filter((name) => name !== "addon_popup");
  let saw_popup_go = false;
  for (let groups = 1; groups <= 100; groups++) {
    const table = full_table(grown(groups));
    const popup_kept = table.modes?.addon_popup !== undefined || table.keymap_modes?.addon_popup !== undefined;
    const lost_other = Object.keys(table.panels).length < Object.keys(default_table.panels).length + 1 + groups || !other_lists.every((name) => table.keymap_modes?.[name] !== undefined) || table.modes?.surface === undefined || table.modes?.sidebar === undefined;
    if (!popup_kept) saw_popup_go = true;
    assert.ok(!(popup_kept && lost_other), `${groups} groups lost a panel, a panel set or a list while the popup's stayed`);
  }
  assert.ok(saw_popup_go, "the keymaps did not reach the cap");
});

test("with no panel left to drop, the lists go one by one and the root list stays", (t) => {
  const warn = t.mock.method(console, "warn", () => undefined);
  // Wide labels: a list of 80 rows comes to about 17 KB, and the byte cap holds three and a half of them.
  const wide = "\u6f22".repeat(60);
  const tree_children = Object.fromEntries(Array.from({ length: 80 }, (_, index) => [`k${index}`, { ...DEFAULT_KEYMAP_COMPILED.modes.normal!.children["J"]!, label: wide }]));
  const modes = { ...DEFAULT_KEYMAP_COMPILED.modes, normal: { kind: "branch" as const, children: tree_children }, item: { kind: "branch" as const, children: tree_children }, item_visual: { kind: "branch" as const, children: tree_children }, caret: { kind: "branch" as const, children: tree_children } };
  const keymap = { ...DEFAULT_KEYMAP_COMPILED, modes } as CompiledKeymap;
  const keys = Object.keys(tree_children).map((key) => ({ keys: [key], op: "down" as const }));
  const mode_rows = { sidebar_keys: [], chrome_hint_keys: [], tab_range_keys: [], item_keys: { item: keys, item_visual: keys }, caret_keys: { caret: keys.map(({ keys: tokens }) => ({ keys: tokens, op: "line_down" as const })) } };
  const table = which_key_table_of_keymap(keymap, scope_tree_of(keymap, LOCKED, real_check), find_command, { links: true, filters: true, states: true, texts: true, frames: true, visuals: true, media: true, inspects: true, grabs: true, media_modes: true, grab_moves: true, items: true }, { mode_rows, max_panels: MAX_WHICH_KEY_PANELS, limits: ALL_LIMITS })!;
  assert.equal(table.root!.rows.length, 80);
  assert.deepEqual(Object.keys(table.keymap_modes!), ["item", "item_visual"], "caret went, item and item_visual stayed");
  assert.ok(warn.mock.calls.some((call) => /the caret list$/.test(String(call.arguments[0]))), String(warn.mock.calls[0]?.arguments[0]));
});

test("the state's table follows the which_key_root of each new hello, and back", async () => {
  const { module, config, state, data, timers } = setup({ hello: hello_with("visual") });
  config.keymap = with_first_keys(40);
  const say = async (hello: Record<string, unknown>) => {
    data.set(BROWSER_MODULE_HELLO_STORAGE_KEY, hello);
    config.now += HELLO_MIN_INTERVAL_MS + 1;
    module.read_hello();
    timers.splice(0).forEach((run) => run());
    for (let turn = 0; turn < 4; turn++) await module.tab_changed("0", undefined);
    const table = state()!.which_key!;
    return [Object.keys(table.keymap_modes!).includes("visual_line"), table.root!.rows.length];
  };
  await module.sync();
  // Without `item_mode` and the other features the caret modes sit inside the first eight names.
  assert.deepEqual(await say(hello_with("visual")), [true, 80]);
  assert.deepEqual(await say({ ...hello_with("visual"), m: 16, r: 96 }), [true, 80], "m and r are not read");
  assert.deepEqual(await say(hello_with("visual", "whichkey")), [true, 96]);
  assert.deepEqual(await say(hello_with("visual")), [true, 80], "a module that went back");
  assert.deepEqual(await say(hello_with("visual", "whichkey")), [true, 96]);
  config.on = false;
  await module.sync();
  assert.equal(state(), undefined);
  config.on = true;
  data.delete(BROWSER_MODULE_HELLO_STORAGE_KEY);
  await module.sync();
  const { keymap_modes, root } = state()!.which_key!;
  assert.deepEqual([Object.keys(keymap_modes!), root!.rows.length], [["sidebar", "range", "devtools_rows", "surface", "addon_popup"], 80], "the setting off and on forgets the limits");
});
