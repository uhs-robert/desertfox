// The live workspace rows of the module's which-key panel: the slot marks on the table and the `workspaces.read` handler.

import assert from "node:assert/strict";
import { test } from "node:test";
import "../../src/background/command_modules.ts";
import { which_key_table_of_keymap } from "../../src/background/browser_module.ts";
import { create_workspaces_read } from "../../src/background/browser_module_workspaces.ts";
import type { WorkspacesReadDeps } from "../../src/background/browser_module_workspaces.ts";
import { compile_config } from "../../src/background/compile.ts";
import { DEFAULT_SITE_ROWS } from "../../src/background/default_site_rows.ts";
import type { WorkspaceRow } from "../../src/background/workspaces.ts";
import { MAX_WHICH_KEY_LABEL_CHARS, MAX_WORKSPACE_SLOT, MODULE_TO_EXTENSION_KINDS, which_key_table_of } from "../../src/shared/browser_module_protocol.ts";
import type { WorkspaceSlotRow } from "../../src/shared/browser_module_protocol.ts";
import { locked_page_command_ids, scope_tree_of } from "../../src/shared/browser_module_scope.ts";
import { empty_config } from "../../src/shared/config/config_load.ts";
import { DEFAULT_KEYMAP } from "../../src/shared/keys/default_keymap.ts";
import { registry } from "../../src/shared/registry/builtin.ts";
import { check_args } from "../../src/shared/registry/check_args.ts";

const real_check = (id: string, args: Record<string, unknown> | undefined) => {
  const command = registry.get(id);
  const checked = command && check_args(command, args);
  return checked?.ok ? checked.args : undefined;
};
const table_for = (normal: Record<string, unknown> = {}) => {
  const keymap = compile_config({ config: { ...empty_config(), keymap: { normal } as never }, default_keymap: DEFAULT_KEYMAP, default_site_rows: DEFAULT_SITE_ROWS, get_command: (id) => registry.get(id), enum_sources: {} }).compiled;
  return which_key_table_of_keymap(keymap, scope_tree_of(keymap, locked_page_command_ids(registry.list()), real_check), (id) => registry.get(id), {})!;
};
const slots_of = (table: ReturnType<typeof table_for>, path: string) => Object.fromEntries(table.panels[path]!.rows.flatMap((row) => (row.slot === undefined ? [] : [[row.keys, row.slot]])));

test("the table marks each workspace.slot row with its number, and a rebound slot key carries its mark", () => {
  const table = table_for({ ",z4": { id: "workspace.slot", args: { slot: 4 } }, ",zq": { id: "workspace.slot", args: { slot: MAX_WORKSPACE_SLOT + 1 } }, ",zn": { id: "workspace.new" } });
  assert.deepEqual(slots_of(table, "w"), { 1: 1, 2: 2, 3: 3, 4: 4, 5: 5, 6: 6, 7: 7, 8: 8, 9: 9 });
  assert.deepEqual(slots_of(table, ", z"), { 4: 4 }, "a slot past the cap stays a plain row");
  assert.equal(slots_of(table, "g")["g"], undefined);
  assert.ok(which_key_table_of(table), "the protocol's own reader takes the marked table");
});

const row = (num: number, name: string, extra: Partial<WorkspaceRow> = {}): WorkspaceRow => ({ id: `id${num}`, num, name, count: 1, sound: false, here: true, current: false, muted: false, ...extra });
const make = (patch: Partial<WorkspacesReadDeps> = {}) => {
  const asked: number[] = [];
  let now = 0;
  const read = create_workspaces_read({
    tab_of: async (tab_id) => (tab_id === 7 ? { windowId: 3, incognito: false } : tab_id === 8 ? { windowId: 4, incognito: true } : undefined),
    rows: async (window_id) => {
      asked.push(window_id);
      return [row(1, "mail", { current: true, count: 2 }), row(2, "docs", { here: false, muted: true, sound: true }), row(40, "far")];
    },
    now: () => now,
    ...patch,
  });
  return { read, asked, at: (ms: number) => void (now = ms) };
};
const parsed = (text: string | void) => JSON.parse(text as string) as WorkspaceSlotRow[];

test("the reply holds the page panel's text and marks for the tab's own window, up to the slot cap", async () => {
  const { read, asked } = make();
  assert.deepEqual(parsed(await read({ tab_id: 7 })), [
    { slot: 1, text: "mail (2) (current)", current: true },
    { slot: 2, text: "docs (1, sound) shown in another window", muted: true },
  ]);
  assert.deepEqual(asked, [3], "the window comes from the tab, never from the request");
});

test("a private tab gets no rows and its window is never read, and a gone tab is refused", async () => {
  const { read, asked } = make();
  assert.equal(await read({ tab_id: 8 }), "[]");
  await assert.rejects(read({ tab_id: 9 }), /the tab is gone/);
  assert.deepEqual(asked, []);
});

test("a name is cleaned of control and format characters and cut to the label limit, so the module's check takes it", async () => {
  const { read } = make({ rows: async () => [row(1, `a\u202e\u0007${"x".repeat(80)}`)] });
  const [first] = parsed(await read({ tab_id: 7 }));
  assert.equal(first!.text.length, MAX_WHICH_KEY_LABEL_CHARS);
  assert.doesNotMatch(first!.text, /[\p{Cc}\p{Cf}]/u);
});

test("the asks are capped per second, and the cap frees once the second passed", async () => {
  const { read, at } = make();
  for (let index = 0; index < 10; index++) await read({ tab_id: 7 });
  await assert.rejects(read({ tab_id: 7 }), /too many asks/);
  at(1000);
  assert.ok(await read({ tab_id: 7 }));
});

test("a reply of every slot at the longest text with the worst escapes fits the kind's cap", async () => {
  const worst = `"\\${"\u{1F600}".repeat(29)}`;
  const { read } = make({ rows: async () => Array.from({ length: MAX_WORKSPACE_SLOT + 5 }, (_, index) => row(index + 1, worst, { current: index === 0, muted: index > 0, sound: true, count: 9999 })) });
  const value = await read({ tab_id: 7 });
  assert.equal(parsed(value).length, MAX_WORKSPACE_SLOT);
  const reply = JSON.stringify({ v: 1, reply_to: "x".repeat(40), ok: true, value });
  assert.ok(new TextEncoder().encode(reply).length <= MODULE_TO_EXTENSION_KINDS["workspaces.read"]!.max_bytes!, String(reply.length));
});
