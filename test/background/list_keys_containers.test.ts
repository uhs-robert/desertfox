// The which-key row of the container the asking tab is in reads as the current item.

import assert from "node:assert/strict";
import { test } from "node:test";
import "../../src/background/command_modules.ts";
import { compile_config } from "../../src/background/compile.ts";
import { list_keys } from "../../src/background/list_keys.ts";
import { empty_config } from "../../src/shared/config/config_load.ts";
import { DEFAULT_KEYMAP } from "../../src/shared/keys/default_keymap.ts";
import { COMPILED_KEYMAP_STORAGE_KEY } from "../../src/shared/prefix_tree.ts";
import { registry } from "../../src/shared/registry/builtin.ts";

const container_keys = { w: "Work", h: "default" };
const compiled = compile_config({ config: { ...empty_config(), keymap: { container_keys } as never }, default_keymap: DEFAULT_KEYMAP, get_command: (id) => registry.get(id), enum_sources: { containers: ["Work"] } }).compiled;
const storage = { get: async () => ({ [COMPILED_KEYMAP_STORAGE_KEY]: compiled }) } as never;
const reopen_prefix = [...Object.entries(compiled.modes.normal!.children)].flatMap(([token, node]) => (node.kind === "branch" && Object.values(node.children).some((child) => child.kind === "leaf" && child.steps[0]?.invocation.id === "tab.reopen_in_container") ? [token] : []));
const ask = (current_container?: () => Promise<string | undefined>, prefix: string[] = reopen_prefix) => list_keys(storage, (id) => registry.get(id), { mode: "normal", prefix }, current_container ? { current_container } : {});
const current_keys = (panel: Awaited<ReturnType<typeof ask>>) => panel.rows.filter((row) => row.current).map((row) => row.keys);

test("the container keys include the reopen group the test reads", () => {
  assert.equal(reopen_prefix.length, 1);
});

test("the row of the asking tab's container is current", async () => {
  assert.deepEqual(current_keys(await ask(async () => "Work")), ["w"]);
  assert.deepEqual(current_keys(await ask(async () => "default")), ["h"]);
});

test("no container, an unknown name or a failed read marks nothing", async () => {
  assert.deepEqual(current_keys(await ask(async () => undefined)), []);
  assert.deepEqual(current_keys(await ask(async () => "Other")), []);
  assert.deepEqual(current_keys(await ask(() => Promise.reject(new Error("gone")))), []);
  assert.deepEqual(current_keys(await ask()), []);
});

test("a panel with no container keys is left as it is", async () => {
  assert.deepEqual(current_keys(await ask(async () => "Work", [])), []);
});
