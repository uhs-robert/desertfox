// The which-key rows of the workspace number keys: they read every window's workspaces.

import assert from "node:assert/strict";
import { test } from "node:test";
import "../../src/background/command_modules.ts";
import { compile_config } from "../../src/background/compile.ts";
import { list_keys } from "../../src/background/list_keys.ts";
import type { WorkspaceRow } from "../../src/background/workspaces.ts";
import { empty_config } from "../../src/shared/config/config_load.ts";
import { DEFAULT_KEYMAP } from "../../src/shared/keys/default_keymap.ts";
import { COMPILED_KEYMAP_STORAGE_KEY } from "../../src/shared/prefix_tree.ts";
import { registry } from "../../src/shared/registry/builtin.ts";

const slot_keys = { ",w1": { id: "workspace.slot", args: { slot: 1 } }, ",w2": { id: "workspace.slot", args: { slot: 2 } }, ",w3": { id: "workspace.slot", args: { slot: 3 } }, ",wn": { id: "workspace.new" }, ",ww": { id: "workspace.open", prompt: { param: "name" } } };
const compiled = compile_config({ config: { ...empty_config(), keymap: { normal: slot_keys } as never }, default_keymap: DEFAULT_KEYMAP, get_command: (id) => registry.get(id), enum_sources: {} }).compiled;
const storage = { get: async () => ({ [COMPILED_KEYMAP_STORAGE_KEY]: compiled }) } as never;
const row = (num: number, name: string, extra: Partial<WorkspaceRow> = {}): WorkspaceRow => ({ id: `id${num}`, num, name, count: 1, sound: false, here: true, current: false, muted: false, ...extra });
const ask = (workspaces?: () => Promise<WorkspaceRow[]>) => list_keys(storage, (id) => registry.get(id), { mode: "normal", prefix: [",", "w"] }, workspaces ? { workspaces } : {});
const rows_of = (panel: Awaited<ReturnType<typeof ask>>) => panel.rows.map((each) => [each.keys, each.command]);
const number_rows = (rows: string[][]) => rows.filter(([keys]) => ["1", "2", "3"].includes(keys!));

test("number rows show the workspace name, tab count and sound, and drop numbers with no workspace", async () => {
  const rows = rows_of(await ask(async () => [row(1, "mail", { count: 7, sound: true }), row(2, "work", { count: 1 })]));
  assert.deepEqual(number_rows(rows), [["1", "mail (7, sound)"], ["2", "work (1)"]]);
  assert.equal(rows.some(([keys]) => keys === "n"), true, "other rows stay");
});

test("a workspace another window shows is a muted row with the reason in words", async () => {
  const panel = await ask(async () => [row(1, "mail"), row(2, "docs", { here: false, muted: true, count: 3 })]);
  assert.deepEqual(number_rows(rows_of(panel)), [["1", "mail (1)"], ["2", "docs (3) shown in another window"]]);
  assert.deepEqual(panel.rows.filter((each) => each.muted).map((each) => each.keys), ["2"]);
});

test("the workspace this window shows says current and is a current row, not a muted one", async () => {
  const panel = await ask(async () => [row(1, "mail", { current: true, count: 2 }), row(2, "docs")]);
  assert.deepEqual(number_rows(rows_of(panel)), [["1", "mail (2) (current)"], ["2", "docs (1)"]]);
  assert.deepEqual(panel.rows.filter((each) => each.current).map((each) => each.keys), ["1"]);
  assert.equal(panel.rows.some((each) => each.muted), false);
});

test("a workspace in another window that this window may switch to is not muted", async () => {
  const panel = await ask(async () => [row(1, "mail", { here: false })]);
  assert.equal(panel.rows.some((each) => each.muted), false);
});

test("numbers beyond the number keys are counted on the ww row", async () => {
  const rows = rows_of(await ask(async () => [row(1, "a"), row(5, "e"), row(7, "g")]));
  assert.equal(rows.find(([keys]) => keys === "w")?.[1], "Open workspace (and 2 more by name)");
  const none = rows_of(await ask(async () => [row(1, "a")]));
  assert.equal(none.find(([keys]) => keys === "w")?.[1], "Open workspace");
});

test("a window with no workspaces keeps the command labels", async () => {
  const rows = rows_of(await ask(async () => []));
  assert.deepEqual(number_rows(rows).map(([keys]) => keys), ["1", "2", "3"]);
  assert.notEqual(rows.find(([keys]) => keys === "1")?.[1], "mail");
});

test("a failed name read leaves the plain rows", async () => {
  const rows = rows_of(await ask(async () => Promise.reject(new Error("gone"))));
  assert.equal(rows.length, 5);
});
