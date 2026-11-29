// The which-key rows of the workspace slot keys: they read the window's workspace names.

import assert from "node:assert/strict";
import { test } from "node:test";
import "../../src/background/command_modules.ts";
import { compile_config } from "../../src/background/compile.ts";
import { list_keys } from "../../src/background/list_keys.ts";
import { empty_config } from "../../src/shared/config/config_load.ts";
import { DEFAULT_KEYMAP } from "../../src/shared/keys/default_keymap.ts";
import { COMPILED_KEYMAP_STORAGE_KEY } from "../../src/shared/prefix_tree.ts";
import { registry } from "../../src/shared/registry/builtin.ts";

const slot_keys = { ",w1": { id: "workspace.slot", args: { slot: 1 } }, ",w2": { id: "workspace.slot", args: { slot: 2 } }, ",w3": { id: "workspace.slot", args: { slot: 3 } }, ",wn": { id: "workspace.new" } };
const compiled = compile_config({ config: { ...empty_config(), keymap: { normal: slot_keys } as never }, default_keymap: DEFAULT_KEYMAP, get_command: (id) => registry.get(id), enum_sources: {} }).compiled;
const storage = { get: async () => ({ [COMPILED_KEYMAP_STORAGE_KEY]: compiled }) } as never;
const ask = (workspaces?: () => Promise<{ slot: number; name: string }[]>) => list_keys(storage, (id) => registry.get(id), { mode: "normal", prefix: [",", "w"] }, workspaces ? { workspaces } : {});
const rows_of = (panel: Awaited<ReturnType<typeof ask>>) => panel.rows.map((row) => [row.keys, row.command]);

test("slot rows show the workspace names and drop slots with no workspace", async () => {
  const rows = rows_of(await ask(async () => [{ slot: 1, name: "mail" }, { slot: 2, name: "work" }]));
  assert.deepEqual(rows.filter(([keys]) => keys !== "n"), [["1", "mail"], ["2", "work"]]);
  assert.equal(rows.some(([keys]) => keys === "n"), true, "other rows stay");
});

test("a window with no workspaces keeps the command labels", async () => {
  const rows = rows_of(await ask(async () => []));
  assert.deepEqual(rows.filter(([keys]) => keys !== "n").map(([keys]) => keys), ["1", "2", "3"]);
  assert.notEqual(rows.find(([keys]) => keys === "1")?.[1], "mail");
});

test("a failed name read leaves the plain rows", async () => {
  const rows = rows_of(await ask(async () => Promise.reject(new Error("gone"))));
  assert.equal(rows.length, 4);
});
