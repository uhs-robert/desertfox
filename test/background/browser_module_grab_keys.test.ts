import assert from "node:assert/strict";
import { test } from "node:test";
import "../../src/background/command_modules.ts";
import { compile_config } from "../../src/background/compile.ts";
import { DEFAULT_SITE_ROWS } from "../../src/background/default_site_rows.ts";
import { grab_rows_of } from "../../src/background/browser_module_grab_keys.ts";
import { create_browser_module } from "../../src/background/browser_module.ts";
import { BROWSER_MODULE_HELLO_STORAGE_KEY, BROWSER_MODULE_STATE_STORAGE_KEY, HELLO_FEATURE_BITS, HELLO_MIN_INTERVAL_MS, grab_keys_of, validate_module_state } from "../../src/shared/browser_module_protocol.ts";
import type { GrabKeyRow, ModuleState } from "../../src/shared/browser_module_protocol.ts";
import { locked_page_command_ids } from "../../src/shared/browser_module_scope.ts";
import { empty_config } from "../../src/shared/config/config_load.ts";
import { DEFAULT_KEYMAP } from "../../src/shared/keys/default_keymap.ts";
import { registry } from "../../src/shared/registry/builtin.ts";
import { check_args } from "../../src/shared/registry/check_args.ts";
import type { CompiledKeymap } from "../../src/shared/prefix_tree.ts";

const find_command = (id: string) => registry.get(id);
const real_check = (id: string, args: Record<string, unknown> | undefined) => {
  const command = registry.get(id);
  const checked = command && check_args(command, args);
  return checked?.ok ? checked.args : undefined;
};
const compiled = (keymap: Record<string, unknown> = {}): CompiledKeymap =>
  compile_config({ config: { ...empty_config(), keymap: keymap as never }, default_keymap: DEFAULT_KEYMAP, default_site_rows: DEFAULT_SITE_ROWS, get_command: find_command, enum_sources: {} }).compiled;
const pairs = (rows: GrabKeyRow[] | undefined) => (rows ?? []).map((row) => `${row.key}=${row.op}`);

// The module's fixed table, so a default keymap and an older extension run the same keys, and the two keys of the key list, which an older extension does not send.
const DEFAULT_ROWS = ["<A-?>=which_key", "<C-[>=cancel", "<Enter>=drop", "?=which_key", "[=finer", "]=coarser", "h=left", "j=down", "k=up", "l=right"];

test("the default keymap gives the module's fixed grab keys and the key list, with Escape left to the module", () => {
  assert.deepEqual(pairs(grab_rows_of(compiled(), real_check)), DEFAULT_ROWS);
});

test("a remap in the grab section follows, and an unbound key takes no row", () => {
  const keymap = compiled({ grab: { h: "", w: { id: "grab.move", args: { direction: "up" } }, "<C-m>": { id: "grab.drop" }, q: { id: "grab.cancel" }, "<Escape>": { id: "grab.drop" } } });
  const rows = pairs(grab_rows_of(keymap, real_check));
  assert.ok(rows.includes("w=up") && rows.includes("<C-m>=drop") && rows.includes("q=cancel"), rows.join(" "));
  assert.ok(!rows.some((row) => row.startsWith("h=") || row.startsWith("<Escape>=")), rows.join(" "));
});

test("grab_keys_of keeps a good table, skips an op it does not know and refuses a bad one whole", () => {
  const rows = [{ key: "w", op: "up" }, { key: "<C-m>", op: "drop" }];
  assert.deepEqual(grab_keys_of([...rows, { key: "f", op: "fling" }]), rows);
  for (const bad of ["w", [{ key: "<Escape>", op: "drop" }], [{ key: "w", op: "up" }, { key: "w", op: "down" }], [{ key: "a b", op: "up" }], [{ key: "w" }], Array.from({ length: 33 }, (_, index) => ({ key: `<F${index}>`, op: "up" }))]) {
    assert.equal(grab_keys_of(bad), undefined, JSON.stringify(bad).slice(0, 60));
  }
  const state = validate_module_state({ v: 1, enabled: true, keys: [], tabs: {}, grab_keys: rows });
  assert.ok(state.ok);
  assert.deepEqual(state.value.grab_keys, rows);
});

test("the table goes only to a module whose hello says hint_grab_move", async () => {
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
  const say_hello = async (bits: number[]) => {
    data.set(BROWSER_MODULE_HELLO_STORAGE_KEY, { v: 1, module_version: "1", mode_keys: true, b: bits.reduce((sum, bit) => sum + 2 ** bit, 0).toString(16) });
    now += HELLO_MIN_INTERVAL_MS + 1;
    module.read_hello();
    timers.splice(0).forEach((run) => run());
    for (let turn = 0; turn < 4; turn++) await module.tab_changed("0", undefined);
  };
  await module.sync();
  assert.equal(state().grab_keys, undefined, "no hello yet");
  await say_hello([HELLO_FEATURE_BITS.hint_grab]);
  assert.equal(state().grab_keys, undefined, "a module with `;gg` only");
  await say_hello([HELLO_FEATURE_BITS.hint_grab, HELLO_FEATURE_BITS.hint_grab_move]);
  assert.deepEqual(pairs(state().grab_keys), DEFAULT_ROWS);
});
