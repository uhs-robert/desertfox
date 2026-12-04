import assert from "node:assert/strict";
import { test } from "node:test";
import "../../src/background/command_modules.ts";
import { compile_config } from "../../src/background/compile.ts";
import { DEFAULT_SITE_ROWS } from "../../src/background/default_site_rows.ts";
import { create_browser_module, tab_range_rows_of } from "../../src/background/browser_module.ts";
import { BROWSER_MODULE_HELLO_STORAGE_KEY, BROWSER_MODULE_STATE_STORAGE_KEY, HELLO_MIN_INTERVAL_MS, MAX_KEY_ROWS, MAX_TAB_RANGE_ROWS } from "../../src/shared/browser_module_protocol.ts";
import type { ModuleState } from "../../src/shared/browser_module_protocol.ts";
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

function setup(keymap: CompiledKeymap = compiled()) {
  const data = new Map<string, unknown>();
  let now = 10_000;
  let on = true;
  const timers: (() => void)[] = [];
  const module = create_browser_module({
    session: {
      get: async (key: string | string[]) => Object.fromEntries([key].flat().filter((name) => data.has(name)).map((name) => [name, data.get(name)])),
      set: async (items: Record<string, unknown>) => void Object.entries(items).forEach(([key, value]) => data.set(key, structuredClone(value))),
      remove: async (keys: string | string[]) => void [keys].flat().forEach((key) => data.delete(key)),
    } as never,
    is_on: async () => on,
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
  const say_hello = async (hello: Record<string, unknown>) => {
    data.set(BROWSER_MODULE_HELLO_STORAGE_KEY, { v: 1, module_version: "1", ...hello });
    now += HELLO_MIN_INTERVAL_MS + 1;
    module.read_hello();
    timers.splice(0).forEach((run) => run());
    for (let turn = 0; turn < 4; turn++) await module.tab_changed("0", undefined);
  };
  return { module, state, say_hello, switch_on: (value: boolean) => void (on = value) };
}

// 62 single-key container names: more than the base rows leave room for under either cap.
const container_keys = Object.fromEntries([..."abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"].map((key) => [key, `Box${key}`]));

test("the range rows fill 32 under the old cap and 64 under the level 3 cap, container rows last", () => {
  const keymap = compiled({ container_keys });
  assert.equal(tab_range_rows_of(keymap, real_check, MAX_KEY_ROWS).length, MAX_KEY_ROWS);
  assert.equal(tab_range_rows_of(keymap, real_check, MAX_TAB_RANGE_ROWS).length, MAX_TAB_RANGE_ROWS);
  assert.equal(tab_range_rows_of(keymap, real_check).length, MAX_KEY_ROWS, "the default limit is the old cap");
});

test("the state holds 32 range rows until a hello says strip_range_rows, then 64, and 32 again when the hello drops back", async () => {
  const { state, say_hello } = setup(compiled({ container_keys }));
  await say_hello({});
  assert.equal(state().tab_range_keys?.length, MAX_KEY_ROWS, "a hello without a level");
  await say_hello({ level: 2 });
  assert.equal(state().tab_range_keys?.length, MAX_KEY_ROWS, "level 2");
  await say_hello({ level: 3 });
  assert.equal(state().tab_range_keys?.length, MAX_TAB_RANGE_ROWS, "level 3 writes the table again");
  await say_hello({ level: 3, off: ["sidebar"] });
  assert.equal(state().tab_range_keys?.length, MAX_KEY_ROWS, "level 3 with the sidebar part off");
  await say_hello({ level: 3 });
  assert.equal(state().tab_range_keys?.length, MAX_TAB_RANGE_ROWS);
  await say_hello({});
  assert.equal(state().tab_range_keys?.length, MAX_KEY_ROWS, "a module that went back to an older file");
});

test("switching the module off forgets the level, so a hello without one gets the old cap when it comes back", async () => {
  const { module, state, say_hello, switch_on } = setup(compiled({ container_keys }));
  await say_hello({ level: 3 });
  assert.equal(state().tab_range_keys?.length, MAX_TAB_RANGE_ROWS);
  switch_on(false);
  await module.sync();
  switch_on(true);
  await module.sync();
  assert.equal(state().tab_range_keys?.length, MAX_KEY_ROWS, "no hello yet after the reset");
});

// The same hello gate for the M row of the strip (`strip_drop`, level 6): an older module keeps M as the normal key.
test("the state carries the M row of the strip only for a hello of level 6 with the sidebar part on, and drops it when the hello falls back", async () => {
  const { state, say_hello } = setup();
  const m_rows = () => (state().sidebar_keys ?? []).filter((row) => row.keys.join(" ") === "M").map((row) => row.id);
  await say_hello({});
  assert.deepEqual(m_rows(), [], "a hello without a level");
  await say_hello({ level: 5 });
  assert.deepEqual(m_rows(), [], "level 5");
  await say_hello({ level: 6 });
  assert.deepEqual(m_rows(), ["sidebar.drop"], "level 6");
  await say_hello({ level: 6, off: ["sidebar"] });
  assert.deepEqual(m_rows(), [], "level 6 with the sidebar part off");
  await say_hello({ level: 6 });
  assert.deepEqual(m_rows(), ["sidebar.drop"]);
  await say_hello({ level: 5 });
  assert.deepEqual(m_rows(), [], "a module that went back to an older file");
});
