import assert from "node:assert/strict";
import { test } from "node:test";
import "../../src/background/command_modules.ts";
import { compile_config } from "../../src/background/compile.ts";
import { DEFAULT_SITE_ROWS } from "../../src/background/default_site_rows.ts";
import { item_rows_of } from "../../src/background/browser_module_item_keys.ts";
import { create_browser_module, which_key_table_of_keymap } from "../../src/background/browser_module.ts";
import { BROWSER_MODULE_HELLO_STORAGE_KEY, BROWSER_MODULE_STATE_STORAGE_KEY, HELLO_MIN_INTERVAL_MS, item_keys_of, MAX_KEY_ROWS } from "../../src/shared/browser_module_protocol.ts";
import type { ItemKeys, ModuleState } from "../../src/shared/browser_module_protocol.ts";
import { locked_page_command_ids, page_hint_action_of, scope_tree_of } from "../../src/shared/browser_module_scope.ts";
import type { HintFeatures } from "../../src/shared/browser_module_scope.ts";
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
const pairs = (keys: ItemKeys | undefined, mode: keyof ItemKeys) => (keys?.[mode] ?? []).map((row) => `${row.keys.join(" ")}=${row.op}`);

const DEFAULT_ITEM = ["<C-Enter>=open_background", "<C-[>=escape", "<Enter>=open", "<S-Tab>=focus_prev", "<Space>=toggle", "<Tab>=focus_next", "G=last", "V=visual", "g g=first", "h=left", "j=down", "k=up", "l=right", "v=visual", "z b=align_bottom", "z t=align_top", "z z=align_center", "{=prev_section", "}=next_section"];
const DEFAULT_ITEM_VISUAL = ["<C-Enter>=open_background", "<C-[>=escape", "<Enter>=open_range", "<Space>=toggle_range", "G=last", "V=end_visual", "g g=first", "h=left", "j=down", "k=up", "l=right", "o=other_end", "v=end_visual", "{=prev_section", "}=next_section"];

test("the default keymap gives item mode a row for each of its own keys, the tree arms by their fallback, and I, ? and the tree keys run in normal mode", () => {
  const keys = item_rows_of(compiled(), real_check);
  assert.deepEqual(pairs(keys, "item"), DEFAULT_ITEM);
  assert.deepEqual(pairs(keys, "item_visual"), DEFAULT_ITEM_VISUAL);
  for (const key of ["I", "?", "z a", "<Escape>"]) assert.ok(!pairs(keys, "item").some((row) => row.startsWith(`${key}=`)), key);
  assert.deepEqual(item_keys_of(keys), keys);
});

test("a module with item_keys_2 gets a none row for each tree key, and an older one gets none so the key runs in normal mode", () => {
  const keys = item_rows_of(compiled(), real_check, true);
  assert.deepEqual(pairs(keys, "item"), [...DEFAULT_ITEM, "z a=none", "z c=none", "z o=none"].sort((a, b) => (a.split("=")[0]! < b.split("=")[0]! ? -1 : 1)));
  assert.deepEqual(pairs(keys, "item_visual"), DEFAULT_ITEM_VISUAL);
  assert.deepEqual(pairs(item_rows_of(compiled(), real_check, false), "item"), DEFAULT_ITEM);
});

test("a remap follows, a key bound to a command the module cannot run here takes a none row, and a site's own item selector is none too", () => {
  const keys = item_rows_of(compiled({ item: { j: "", n: { id: "page.item", args: { direction: "down" } }, x: { id: "tab.next" }, s: { id: "page.item", args: { direction: "down", selector: ".row" } } } }), real_check);
  const rows = pairs(keys, "item");
  assert.ok(rows.includes("n=down") && rows.includes("x=none") && rows.includes("s=none"), rows.join(" "));
  assert.ok(!rows.some((row) => row.startsWith("j=")), "an unbound key kept its row");
});

test("the item tables check each row again: a row with an unknown op is none, an Escape row and a table over the cap or with a row that begins another are dropped", () => {
  assert.deepEqual(item_keys_of({ item: [{ keys: ["j"], op: "fly" }, { keys: ["<Escape>"], op: "escape" }] }), { item: [{ keys: ["j"], op: "none" }] });
  assert.equal(item_keys_of({ item: [{ keys: ["g"], op: "down" }, { keys: ["g", "g"], op: "first" }] }), undefined);
  assert.equal(item_keys_of({ item: Array.from({ length: MAX_KEY_ROWS + 1 }, (_, index) => ({ keys: [`F${index}`], op: "down" })) }), undefined);
  assert.equal(item_keys_of({ item: [{ keys: ["a", "b", "c"], op: "down" }] }), undefined);
  assert.deepEqual(item_keys_of({ item: [{ keys: ["j"], op: "down" }], item_visual: "junk" }), { item: [{ keys: ["j"], op: "down" }] });
});

test("I maps to the item pick on the lists only for a module with item_mode, and a remapped I with other args stays refused", () => {
  const keymap = compiled();
  const flags = (items: boolean): HintFeatures => ({ links: true, filters: true, states: true, texts: true, frames: true, visuals: true, media: true, inspects: true, grabs: true, media_modes: true, grab_moves: true, items });
  assert.deepEqual(page_hint_action_of(keymap, "I", flags(true)), { ok: true, action: "item", filter: "lists" });
  assert.equal(page_hint_action_of(keymap, "I", flags(false)).ok, false);
  const site = compiled({ normal: { I: [{ id: "hint.run", args: { filter: "lists", items: ".row" } }, { id: "page.item", args: { direction: "current" } }] } });
  assert.equal(page_hint_action_of(site, "I", flags(true)).ok, false, "a site's own item selector mapped");
  const first = compiled({ normal: { I: [{ id: "hint.run", args: { filter: "lists" } }, { id: "page.item", args: { direction: "first" } }] } });
  assert.equal(page_hint_action_of(first, "I", flags(true)).ok, false, "another landing mapped");
  const tree = scope_tree_of(keymap, new Set(locked_page_command_ids(registry.list())), real_check);
  const listed = (items: boolean) => (which_key_table_of_keymap(keymap, tree, find_command, { links: true, filters: true, states: true, texts: true, frames: true, visuals: true, media: true, inspects: true, grabs: true, media_modes: true, grab_moves: true, items })?.root?.rows ?? []).some((row) => row.keys === "I");
  assert.equal(listed(true), true, "the which-key panel left I out");
  assert.equal(listed(false), false);
});

test("the item tables go only to a module whose hello says item_mode", async () => {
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
  assert.equal(state().item_keys, undefined, "no hello yet");
  await say_hello(["visual"]);
  assert.equal(state().item_keys, undefined, "a module without the item part");
  await say_hello(["visual", "item"]);
  assert.deepEqual(pairs(state().item_keys, "item"), [...DEFAULT_ITEM, "z a=none", "z c=none", "z o=none"].sort((a, b) => (a.split("=")[0]! < b.split("=")[0]! ? -1 : 1)), "item_keys_2 comes with the part");
});
