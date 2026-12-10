import assert from "node:assert/strict";
import { test } from "node:test";
import "../../src/background/command_modules.ts";
import { compile_config } from "../../src/background/compile.ts";
import { DEFAULT_SITE_ROWS } from "../../src/background/default_site_rows.ts";
import { keymap_mode_rows_of } from "../../src/background/browser_module_keymap_modes.ts";
import { MODULE_KEYMAP_MODES } from "../../src/shared/keys/compiler.ts";
import { create_browser_module, which_key_table_of_keymap } from "../../src/background/browser_module.ts";
import { KEYMAP_MODE_NAMES, BROWSER_MODULE_HELLO_STORAGE_KEY, BROWSER_MODULE_STATE_STORAGE_KEY, HELLO_MIN_INTERVAL_MS, MAX_WHICH_KEY_BYTES, MAX_WHICH_KEY_MODE_PANELS, json_bytes } from "../../src/shared/browser_module_protocol.ts";
import type { KeymapModes, ModuleState } from "../../src/shared/browser_module_protocol.ts";
import { locked_page_command_ids, scope_tree_of } from "../../src/shared/browser_module_scope.ts";
import { empty_config } from "../../src/shared/config/config_load.ts";
import { DEFAULT_KEYMAP } from "../../src/shared/keys/default_keymap.ts";
import { registry } from "../../src/shared/registry/builtin.ts";
import { check_args } from "../../src/shared/registry/check_args.ts";
import type { CompiledKeymap } from "../../src/shared/prefix_tree.ts";
import { hello_with } from "../support/module_hello.ts";
import type { ModulePart } from "../../src/shared/browser_module_levels.ts";

const find_command = (id: string) => registry.get(id);
const real_check = (id: string, args: Record<string, unknown> | undefined) => {
  const command = registry.get(id);
  const checked = command && check_args(command, args);
  return checked?.ok ? checked.args : undefined;
};
const compiled = (keymap: Record<string, unknown> = {}): CompiledKeymap =>
  compile_config({ config: { ...empty_config(), keymap: keymap as never }, default_keymap: DEFAULT_KEYMAP, default_site_rows: DEFAULT_SITE_ROWS, get_command: find_command, enum_sources: {} }).compiled;
const pairs = (modes: KeymapModes | undefined, mode: keyof KeymapModes = "popup") => (modes?.[mode] ?? []).map((row) => `${row.keys.join(" ")}=${row.op}`);

const DEFAULT_POPUP = ["<Enter>=activate", "<Escape>=close", "?=which_key", "G=last", "g g=first", "h=left", "j=down", "k=up", "l=right"];
const DEFAULT_DEVTOOLS = ["/=search_focus", ":=cmdline", ";=hints", "?=which_key", "G=last", "J=tab_next", "K=tab_prev", "N=search_prev", "f=hints", "g T=tool_prev", "g g=first", "g t=tool_next", "h=collapse", "j=down", "k=up", "l=expand", "n=search_next", "v=visual"];

test("the default keymap gives the popup mode a row for each of its keys", () => {
  assert.deepEqual(pairs(keymap_mode_rows_of(compiled(), real_check, ["popup"])), DEFAULT_POPUP);
});

test("a remap follows, a chord and a long sequence are rows, and a leaf the module cannot run is left out", () => {
  const rows = pairs(keymap_mode_rows_of(compiled({ popup: { j: "", n: { id: "popup.move", args: { direction: "down" } }, "<C-p>": { id: "popup.move", args: { direction: "up" } }, abc: { id: "popup.close" }, x: { id: "tab.next" }, q: [{ id: "popup.close" }, { id: "popup.activate" }] } }), real_check, ["popup"]));
  assert.ok(rows.includes("n=down") && rows.includes("<C-p>=up") && rows.includes("a b c=close"), rows.join(" "));
  assert.ok(!rows.some((row) => row.startsWith("j=") || row.startsWith("x=") || row.startsWith("q=")), rows.join(" "));
});

test("the devtools mode has no feature, so its rows go out whatever the hello says, one for each default key", () => {
  assert.deepEqual(pairs(keymap_mode_rows_of(compiled(), real_check, []), "devtools"), DEFAULT_DEVTOOLS);
  assert.deepEqual(pairs(keymap_mode_rows_of(compiled(), real_check, ["popup"]), "devtools"), DEFAULT_DEVTOOLS);
  assert.ok(json_bytes(keymap_mode_rows_of(compiled(), real_check, []))! < 1024);
});

test("a devtools remap follows, a leaf with more than its op is left out, and a key that DevTools keeps is skipped with a warning", () => {
  const devtools = { J: "", q: { id: "tab.next" }, ga: { id: "devtools.move", args: { direction: "last" } }, a: { id: "cmdline.open", args: { text: "open " } }, b: { id: "tab.next", count: 3 }, c: { id: "popup.close" }, "<C-n>": { id: "devtools.move", args: { direction: "down" } }, "z<A-x>": { id: "devtools.hints" }, "<S-Tab>": { id: "devtools.hints" }, "<ArrowDown>": { id: "devtools.hints" }, "g<Enter>": { id: "devtools.hints" } };
  const { compiled: keymap, warnings } = compile_config({ config: { ...empty_config(), keymap: { devtools } as never }, default_keymap: DEFAULT_KEYMAP, default_site_rows: DEFAULT_SITE_ROWS, get_command: find_command, enum_sources: {} });
  const rows = pairs(keymap_mode_rows_of(keymap, real_check, []), "devtools");
  assert.deepEqual(rows.filter((row) => !DEFAULT_DEVTOOLS.includes(row)), ["<S-Tab>=hints", "g a=last", "q=tab_next"]);
  assert.ok(!rows.includes("J=tab_next"));
  const chord_warnings = warnings.filter((warning) => warning.includes("Ctrl, Alt or Meta"));
  assert.deepEqual(chord_warnings.map((warning) => /"([^"]*)"/.exec(warning)![1]), ["<C-n>", "z<A-x>"]);
  assert.deepEqual(warnings.filter((warning) => warning.includes("no Enter, Escape, arrow, Home or End key")).map((warning) => /"([^"]*)"/.exec(warning)![1]).sort(), ["<ArrowDown>", "g<Enter>"]);
});

const DEFAULT_DEVTOOLS_KEYS = ["j", "k", "h", "l", "gg", "G", "f", ";", "v", "/", "n", "N", "gt", "gT", "J", "K", ":", "?"];
const devtools_table = (keymap: CompiledKeymap, with_rows = true) => {
  const tree = scope_tree_of(keymap, new Set(locked_page_command_ids(registry.list())), real_check);
  const keymap_modes = with_rows ? keymap_mode_rows_of(keymap, real_check, []) : undefined;
  return which_key_table_of_keymap(keymap, tree, find_command, { links: true, filters: true, states: true, texts: true }, { mode_rows: { sidebar_keys: [], chrome_hint_keys: [], tab_range_keys: [], ...(keymap_modes && { keymap_modes }) } });
};

test("the devtools rows add a list under a name of their own and leave the pushed list as it was", () => {
  const keymap = compiled();
  const with_rows = devtools_table(keymap)!;
  const without_rows = devtools_table(keymap, false)!;
  assert.deepEqual(with_rows.keymap_modes?.devtools, without_rows.keymap_modes?.devtools, "an older module draws the same list");
  assert.deepEqual(with_rows.modes, without_rows.modes);
  const own = with_rows.keymap_modes?.devtools_rows;
  assert.deepEqual(own?.root?.rows.map((row) => row.keys).sort(), ["/", ":", ";", "?", "G", "J", "K", "N", "f", "g", "h", "j", "k", "l", "n", "v"].sort());
  assert.deepEqual(own?.panels["g"]?.rows.map((row) => `${row.keys} ${row.command}`), ["g First row", "t Next tool", "T Previous tool"]);
  assert.deepEqual(own?.panels["g"]?.title, ["+Go"]);
  assert.equal(without_rows.keymap_modes?.devtools_rows, undefined);
});

test("a devtools remap shows in the list of the rows, and a key bound off the rows does not", () => {
  const keymap = compiled({ devtools: { gx: { id: "devtools.move", args: { direction: "last" } }, "<C-n>": { id: "devtools.move", args: { direction: "down" } }, gt: null } });
  const own = devtools_table(keymap)!.keymap_modes?.devtools_rows;
  assert.deepEqual(own?.panels["g"]?.rows.map((row) => row.keys), ["g", "T", "x"]);
  assert.ok(!own?.root?.rows.some((row) => row.keys === "<C-n>"));
});

test("a devtools mode over the panel limit loses its deepest panels with a warning, so the module keeps the table", (t) => {
  const warn = t.mock.method(console, "warn", () => undefined);
  const groups = Object.fromEntries(Array.from({ length: MAX_WHICH_KEY_MODE_PANELS + 4 }, (_, index) => [`<F${index + 1}>j`, { id: "devtools.move", args: { direction: "down" } }]));
  const table = devtools_table(compiled({ devtools: groups }))!;
  assert.ok(table.keymap_modes?.devtools_rows);
  assert.ok(Object.keys(table.keymap_modes.devtools_rows.panels).length <= MAX_WHICH_KEY_MODE_PANELS);
  assert.ok(warn.mock.calls.some((call) => /devtools which-key panels are over the limit/.test(String(call.arguments[0]))));
});

test("with every devtools key unbound the rows list still goes out, with no root, so no key that does not run is listed", () => {
  const keymap = compiled({ devtools: Object.fromEntries(DEFAULT_DEVTOOLS_KEYS.map((key) => [key, null])) });
  const own = devtools_table(keymap)!.keymap_modes?.devtools_rows;
  assert.deepEqual(own, { panels: {} });
});

test("no popup rows without the mode's feature, and no rows without a keymap", () => {
  assert.equal(keymap_mode_rows_of(compiled(), real_check, [])?.popup, undefined);
  assert.equal(keymap_mode_rows_of(undefined, real_check, ["popup"]), undefined);
});

test("the which-key table carries the popup root list and its g panel, and stays under the byte cap", () => {
  const keymap = compiled();
  const tree = scope_tree_of(keymap, new Set(locked_page_command_ids(registry.list())), real_check);
  const keymap_modes = keymap_mode_rows_of(keymap, real_check, ["popup"]);
  const table = which_key_table_of_keymap(keymap, tree, find_command, { links: true, filters: true, states: true, texts: true }, { mode_rows: { sidebar_keys: [], chrome_hint_keys: [], tab_range_keys: [], ...(keymap_modes && { keymap_modes }) } });
  const popup = table?.keymap_modes?.popup;
  assert.ok(popup?.root?.rows.some((row) => row.keys === "j" && row.command === "Next item"), JSON.stringify(popup?.root));
  assert.deepEqual(popup?.panels["g"]?.rows.map((row) => row.keys), ["g"]);
  assert.ok((json_bytes(table) ?? Infinity) <= MAX_WHICH_KEY_BYTES);
  const without = which_key_table_of_keymap(keymap, tree, find_command, { links: true, filters: true, states: true, texts: true }, { mode_rows: { sidebar_keys: [], chrome_hint_keys: [], tab_range_keys: [] } });
  assert.equal(without?.keymap_modes, undefined);
});

test("the popup rows and panels go only to a module whose hello says popup_keymap, and the devtools rows go out with no hello", async () => {
  const data = new Map<string, unknown>();
  let now = 10_000;
  const timers: (() => void)[] = [];
  const keymap = compiled();
  const module = create_browser_module({
    session: {
      get: async (key: string | string[]) => Object.fromEntries([key].flat().filter((name) => data.has(name)).map((name) => [name, data.get(name)])),
      set: async (items: Record<string, unknown>) => void Object.entries(items).forEach(([key, value]) => data.set(key, structuredClone(value))),
      remove: async (keys: string | string[]) => void [keys].flat().forEach((key) => data.delete(key)),
    } as never,
    is_on: async () => true,
    read_disabled: async () => false,
    read_keymap: async () => keymap,
    read_tab_records: async () => ({}),
    check_args: real_check,
    locked_commands: locked_page_command_ids(registry.list()),
    find_command,
    handlers: {},
    now: () => now,
    later: (run) => void timers.push(run),
  });
  const state = () => data.get(BROWSER_MODULE_STATE_STORAGE_KEY) as ModuleState;
  const say_hello = async (parts: ModulePart[]) => {
    data.set(BROWSER_MODULE_HELLO_STORAGE_KEY, hello_with("commands", ...parts));
    now += HELLO_MIN_INTERVAL_MS + 1;
    module.read_hello();
    timers.splice(0).forEach((run) => run());
    for (let turn = 0; turn < 4; turn++) await module.tab_changed("0", undefined);
  };
  await module.sync();
  assert.equal(state().keymap_modes?.popup, undefined, "no hello yet");
  assert.deepEqual(pairs(state().keymap_modes, "devtools"), DEFAULT_DEVTOOLS, "no hello yet");
  await say_hello(["visual"]);
  assert.equal(state().keymap_modes?.popup, undefined, "a module without the popup-walk part");
  assert.equal(state().which_key?.keymap_modes?.popup, undefined, "a module without the popup-walk part got panels");
  await say_hello(["visual", "popup-walk"]);
  assert.deepEqual(pairs(state().keymap_modes), DEFAULT_POPUP);
  assert.ok(state().which_key?.keymap_modes?.popup?.root);
});

test("a popup mode with 17 prefixes keeps 16 panels, and the other lists and the panel sets stay", (t) => {
  t.mock.method(console, "warn", () => undefined);
  const prefixes = Object.fromEntries(Array.from({ length: MAX_WHICH_KEY_MODE_PANELS }, (_, index) => [`<F${index + 1}>j`, { id: "popup.move", args: { direction: "down" } }]));
  // With the default `g` these are 17 prefixes.
  const keymap = compiled({ popup: prefixes });
  const tree = scope_tree_of(keymap, new Set(locked_page_command_ids(registry.list())), real_check);
  const keymap_modes = keymap_mode_rows_of(keymap, real_check, ["popup"])!;
  assert.equal(new Set(keymap_modes.popup!.filter((row) => row.keys.length > 1).map((row) => row.keys[0])).size, MAX_WHICH_KEY_MODE_PANELS + 1);
  const table = which_key_table_of_keymap(keymap, tree, find_command, { links: true, filters: true, states: true, texts: true }, { mode_rows: { sidebar_keys: [{ keys: ["g", "g"], id: "sidebar.first" }], chrome_hint_keys: [], tab_range_keys: [], keymap_modes } })!;
  assert.equal(Object.keys(table.keymap_modes?.popup?.panels ?? {}).length, MAX_WHICH_KEY_MODE_PANELS);
  assert.ok(table.keymap_modes?.popup?.root && table.keymap_modes.sidebar?.root && table.modes?.sidebar);
});

test("the popup g panel and root list leave out the hint.browser bindings, which run only in hint places", () => {
  const keymap = compiled();
  const tree = scope_tree_of(keymap, new Set(locked_page_command_ids(registry.list())), real_check);
  const keymap_modes = keymap_mode_rows_of(keymap, real_check, ["popup"]);
  const popup = which_key_table_of_keymap(keymap, tree, find_command, { links: true, filters: true, states: true, texts: true }, { mode_rows: { sidebar_keys: [], chrome_hint_keys: [[";", "C"]], tab_range_keys: [], ...(keymap_modes && { keymap_modes }) } })?.keymap_modes?.popup;
  assert.deepEqual(popup?.panels["g"]?.rows.map((row) => row.keys), ["g"]);
  assert.ok(!popup?.root?.rows.some((row) => row.keys.startsWith(";C")), JSON.stringify(popup?.root));
});

test("a popup mode with every key unbound publishes an empty table, and a keymap that compiles no popup table publishes none", () => {
  const unbound = compiled({ popup: Object.fromEntries(Object.keys(DEFAULT_KEYMAP.popup ?? {}).map((key) => [key, ""])) });
  assert.deepEqual(keymap_mode_rows_of(unbound, real_check, ["popup"])?.popup, [], "the empty table was dropped, so the walk would fall back to its fixed keys");
  assert.deepEqual([...MODULE_KEYMAP_MODES], [...KEYMAP_MODE_NAMES], "the compiler's copy of the module keymap modes drifted");
  const without_popup = { ...compiled(), modes: { ...compiled().modes, popup: undefined } } as unknown as CompiledKeymap;
  assert.equal(keymap_mode_rows_of(without_popup, real_check, ["popup"])?.popup, undefined);
});
