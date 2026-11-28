import assert from "node:assert/strict";
import { test } from "node:test";
import "../src/background/command_modules.ts";
import { compile_config } from "../src/background/compile.ts";
import { DEFAULT_SITE_ROWS } from "../src/background/default_site_rows.ts";
import { locked_page_command_ids, resolve_run, scope_tree_of } from "../src/shared/browser_module_scope.ts";
import { empty_config } from "../src/shared/config/config_load.ts";
import type { KeymapConfig } from "../src/shared/keymap.ts";
import { DEFAULT_KEYMAP } from "../src/shared/keys/default_keymap.ts";
import { keymap_while_recording } from "../src/shared/macro_stop_key.ts";
import type { CompiledKeymap } from "../src/shared/prefix_tree.ts";
import { registry } from "../src/shared/registry/builtin.ts";
import { check_args } from "../src/shared/registry/check_args.ts";

const allowed = locked_page_command_ids(registry.list());
const real_check = (id: string, args: Record<string, unknown> | undefined) => {
  const command = registry.get(id);
  const checked = command && check_args(command, args);
  return checked?.ok ? checked.args : undefined;
};
const compiled = (keymap: KeymapConfig = {}): CompiledKeymap => compile_config({ config: { ...empty_config(), keymap }, default_keymap: DEFAULT_KEYMAP, default_site_rows: DEFAULT_SITE_ROWS, get_command: (id) => registry.get(id), enum_sources: {} }).compiled;

test("while a macro records, q is the stop leaf in the locked-page tree and every other key is unchanged", () => {
  const idle = scope_tree_of(compiled(), allowed, real_check);
  const recording = scope_tree_of(keymap_while_recording(compiled(), true), allowed, real_check);
  assert.deepEqual(idle.children["q"], { children: { "": "forward" } });
  assert.equal(recording.children["q"], "forward");
  const { q: _idle, ...idle_rest } = idle.children;
  const { q: _recording, ...recording_rest } = recording.children;
  assert.deepEqual(recording_rest, idle_rest);
});

test("a rebound record key is the stop key, and the old q is a plain key again", () => {
  const keymap = compiled({ normal: { q: null, Q: { id: "macro.record" } } as never });
  const tree = scope_tree_of(keymap_while_recording(keymap, true), allowed, real_check);
  assert.equal(tree.children["Q"], "forward");
  assert.equal(tree.children["q"], undefined);
});

test("the run check matches q as the stop key while recording, and as a register prefix otherwise", () => {
  const stop = resolve_run(keymap_while_recording(compiled(), true), "q", 0, allowed);
  assert.ok(stop.ok);
  assert.equal(stop.ok && stop.leaf.steps[0]!.invocation.id, "macro.stop");
  assert.equal(resolve_run(compiled(), "q", 0, allowed).ok, false, "idle, q waits for a register");
  const start = resolve_run(compiled(), "q a", 0, allowed);
  assert.equal(start.ok && start.leaf.steps[0]!.invocation.id, "macro.record");
  assert.equal(resolve_run(keymap_while_recording(compiled(), true), "q a", 0, allowed).ok, false, "recording, q a is no key");
});

test("not recording, or no usable keymap, gives the keymap back", () => {
  const keymap = compiled();
  assert.equal(keymap_while_recording(keymap, false), keymap);
  assert.equal(keymap_while_recording(undefined, true), undefined);
});
