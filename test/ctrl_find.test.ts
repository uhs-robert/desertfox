import assert from "node:assert/strict";
import { test } from "node:test";
import "../src/background/command_modules.ts";
import { compile_config } from "../src/background/compile.ts";
import { empty_config } from "../src/shared/config/config_load.ts";
import { DEFAULT_KEYMAP } from "../src/shared/keys/default_keymap.ts";
import { registry } from "../src/shared/registry/builtin.ts";
import { resolve_mode_parents } from "../src/shared/keys/mode_parents.ts";
import type { TreeBranch, TreeLeaf } from "../src/shared/prefix_tree.ts";
import { binding_rows } from "../src/background/keymap_message.ts";
import { shipped_keymap_for } from "../src/background/ctrl_find.ts";

const compiled = (settings: Record<string, unknown> = {}, keymap: Record<string, unknown> = {}) =>
  compile_config({ config: { ...empty_config(), settings: settings as never, keymap: keymap as never }, default_keymap: DEFAULT_KEYMAP, get_command: (id) => registry.get(id), enum_sources: {} });
// Item and list_tab take their parent's keys at match time, so the lookup resolves the parents first.
const id_at = (result: ReturnType<typeof compiled>, mode: string, key: string) => ((resolve_mode_parents(result.compiled.modes, result.compiled.mode_parents)[mode as "normal"] as TreeBranch).children[key] as TreeLeaf | undefined)?.steps[0]?.invocation.id;

test("ctrl_find is on by default: Ctrl-F opens find and Ctrl-G finds the next match", () => {
  const result = compiled();
  assert.equal(id_at(result, "normal", "<C-f>"), "find.open");
  assert.equal(id_at(result, "normal", "<C-g>"), "find.next");
  assert.equal(id_at(result, "normal", "<CS-g>"), "find.prev");
  assert.equal(id_at(result, "item", "<C-f>"), "find.open");
  assert.equal(id_at(result, "item", "<CS-g>"), "find.prev");
});

test("ctrl_find off leaves both keys unbound in every mode", () => {
  const result = compiled({ ctrl_find: false });
  assert.deepEqual(result.warnings, []);
  for (const mode of ["normal", "item"]) for (const key of ["<C-f>", "<C-g>", "<CS-g>"]) assert.equal(id_at(result, mode, key), undefined, `${mode} ${key}`);
  assert.equal(id_at(result, "normal", "<C-d>"), "scroll.pages");
});

test("ctrl_find off keeps a key the user binds", () => {
  assert.equal(id_at(compiled({ ctrl_find: false }, { normal: { "<C-f>": { id: "scroll.pages", args: { fraction: 1 } } } }), "normal", "<C-f>"), "scroll.pages");
});

test("Ctrl-B and Ctrl-F no longer scroll, and the line has no Ctrl-N or Ctrl-P", () => {
  assert.equal(id_at(compiled(), "normal", "<C-b>"), undefined);
  assert.equal(id_at(compiled(), "cmdline", "<C-n>"), undefined);
  assert.equal(id_at(compiled(), "cmdline", "<C-p>"), undefined);
  for (const mode of ["cmdline", "list", "list_tab"]) assert.equal(id_at(compiled(), mode, "<C-c>"), "cmdline.close", mode);
});

test("the key editor rows follow the setting", () => {
  const rows = (settings: { ctrl_find?: boolean }) => binding_rows(shipped_keymap_for(DEFAULT_KEYMAP, settings), {}, {}, registry, { search_engines: [] }).filter((row) => row.mode === "normal" && row.keys === "<C-g>");
  assert.equal(rows({}).length, 1);
  assert.equal(rows({ ctrl_find: false }).length, 0);
});
