import assert from "node:assert/strict";
import { test } from "node:test";
import { line_list_modes } from "../../src/background/cmdline_service.ts";
import "../../src/background/command_modules.ts";
import { compile_config } from "../../src/background/compile.ts";
import type { CompiledKeymap } from "../../src/shared/prefix_tree.ts";
import { empty_config } from "../../src/shared/config/config_load.ts";
import { DEFAULT_KEYMAP } from "../../src/shared/keys/default_keymap.ts";
import { registry } from "../../src/shared/registry/builtin.ts";
import { list_mode_rows } from "../../src/shared/whichkey/rows.ts";

const find_command = (id: string) => registry.get(id) as never;

function rows_for(keymap: Record<string, unknown> = {}) {
  const { compiled } = compile_config({ config: { ...empty_config(), keymap: keymap as never }, default_keymap: DEFAULT_KEYMAP, get_command: (id) => registry.get(id), enum_sources: { search_engines: ["site"], containers: [] } });
  const modes = line_list_modes(compiled as CompiledKeymap);
  return list_mode_rows(modes.list_tab!, modes.list, find_command);
}

test("the kind's own keys come first, then a divider, then the shared keys", () => {
  const rows = rows_for();
  const divider = rows.findIndex((row) => row.divider);
  assert.deepEqual(rows.slice(0, divider).map((row) => row.keys), ["c", "d", "m", "M", "p", "r", "R", "u", "U", "x", "X", "b", "y", "g", "W", "w"]);
  assert.ok(rows.slice(0, divider).filter((row) => !row.more).every((row) => row.command !== ""), "every verb row, the prompt verbs too, carries its label");
  assert.ok(divider > 0 && rows.slice(divider + 1).length > 0);
  assert.equal(rows.filter((row) => row.divider).length, 1);
  assert.equal(rows[divider]!.keys, "");
});

test("keys that run the same steps under one label share a row", () => {
  const shared = rows_for().filter((row) => !row.divider).map((row) => row.keys);
  assert.ok(shared.includes("j  <ArrowDown>"), shared.join("|"));
  assert.ok(shared.includes("k  <ArrowUp>"));
  assert.ok(shared.some((keys) => keys.includes("<Escape>") && keys.includes("<C-[>")));
  assert.equal(shared.filter((keys) => keys.split("  ").includes("j")).length, 1);
});

test("a key that a user rebinds in the row kind counts as the kind's own", () => {
  const rows = rows_for({ list_tab: { j: { id: "list.move", args: { to: "last" } } } });
  const divider = rows.findIndex((row) => row.divider);
  assert.ok(rows.slice(0, divider).some((row) => row.keys === "j"));
  assert.ok(!rows.slice(divider).some((row) => row.keys.split("  ").includes("j")));
});

test("a rebound key shows its own label, and an unbound key shows no row", () => {
  const rows = rows_for({ list: { "?": null, K: { id: "list.keys" } } });
  const all = rows.flatMap((row) => row.keys.split("  "));
  assert.ok(all.includes("K"));
  assert.ok(!all.includes("?"));
});

test("with only one group there is no divider", () => {
  const keymap = { kind: "branch" as const, children: { x: { kind: "leaf" as const, steps: [{ invocation: { id: "tab.act" }, runs_in: "content" as const, count_rule: "ignore" as const }] } } };
  assert.deepEqual(list_mode_rows(keymap, undefined, find_command).map((row) => row.divider), [undefined]);
  assert.deepEqual(list_mode_rows(keymap, keymap, find_command).map((row) => row.divider), [undefined]);
});

test("a group of keys shows as one row", () => {
  const rows = rows_for().filter((row) => !row.divider);
  assert.deepEqual(rows.filter((row) => row.more).map((row) => row.keys), ["b", "y", "g", "W", "w"]);
  assert.equal(rows.filter((row) => row.keys === "g").length, 1, "the g verbs and the shared gg are one group");
});
