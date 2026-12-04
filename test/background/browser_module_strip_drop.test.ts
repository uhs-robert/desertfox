import assert from "node:assert/strict";
import { test } from "node:test";
import "../../src/background/command_modules.ts";
import { create_tab_range_run } from "../../src/background/browser_module_run.ts";
import { compile_config } from "../../src/background/compile.ts";
import { DEFAULT_SITE_ROWS } from "../../src/background/default_site_rows.ts";
import type { RouteRequest } from "../../src/background/router.ts";
import type { DropPlan } from "../../src/background/strip_drop.ts";
import { empty_config } from "../../src/shared/config/config_load.ts";
import { DEFAULT_KEYMAP } from "../../src/shared/keys/default_keymap.ts";
import { registry } from "../../src/shared/registry/builtin.ts";
import { check_args } from "../../src/shared/registry/check_args.ts";

const DEFAULT = compile_config({ config: empty_config(), default_keymap: DEFAULT_KEYMAP, default_site_rows: DEFAULT_SITE_ROWS, get_command: (id) => registry.get(id), enum_sources: {} }).compiled;

function setup(plan: DropPlan & { tab_id: number } | Error) {
  const runs: RouteRequest[] = [];
  const notes: [number, string][] = [];
  const asked: unknown[] = [];
  const handlers = create_tab_range_run({
    read_keymap: async () => DEFAULT,
    run: async (request) => (runs.push(request), { ok: true }),
    range_anchor: async () => undefined,
    open_line: async () => assert.fail("no line is asked for"),
    plan_drop: async (focus_tab_id) => {
      asked.push(focus_tab_id);
      if (plan instanceof Error) throw plan;
      return plan;
    },
    show_note: async (tab_id, message) => void notes.push([tab_id, message]),
  });
  return { runs, notes, asked, drop: (focus_tab_id?: number) => handlers["tab_range.start"]({ keys: "M", ...(focus_tab_id !== undefined && { focus_tab_id }) }) };
}

test("M runs the tab.act move at the planned tab and side, with args the one validator accepts, and the range is over", async () => {
  const { runs, asked, drop } = setup({ kind: "move", to: 42, side: "before", tab_id: 7 });
  assert.equal(await drop(9), "off");
  assert.deepEqual(asked, [9]);
  assert.equal(runs.length, 1);
  const [invocation] = runs[0]!.invocations;
  assert.equal(invocation!.id, "tab.act");
  assert.deepEqual(invocation!.args, { action: "move", to: "42", side: "before" });
  assert.equal(check_args(registry.get("tab.act")!, invocation!.args).ok, true);
  assert.equal(runs[0]!.sender_tab_id, undefined, "the move runs in the window the active tab shows, never on a tab the module names");
});

test("M with no marks shows the note on the active tab and runs nothing", async () => {
  const { runs, notes, drop } = setup({ kind: "note", text: "mark tabs first", tab_id: 7 });
  assert.equal(await drop(9), "off");
  assert.deepEqual(notes, [[7, "mark tabs first"]]);
  assert.deepEqual(runs, []);
});

test("a refused plan, such as a bad id or a repeat inside the rate gap, rejects the start and runs nothing", async () => {
  const { runs, drop } = setup(new Error("The drop came too soon after the one before"));
  await assert.rejects(drop(9), /too soon/);
  assert.deepEqual(runs, []);
});

test("a sidebar.drop leaf is no key of the range tree, so the range's own key row never runs it", async () => {
  const handlers = create_tab_range_run({ read_keymap: async () => DEFAULT, run: async () => assert.fail("nothing runs"), range_anchor: async () => 7, open_line: async () => undefined });
  await assert.rejects(handlers["tab_range.key"]({ keys: "M" }), /is not a key of the tab range/);
});

test("a start of another sidebar row than v and M never runs", async () => {
  const runs: RouteRequest[] = [];
  const handlers = create_tab_range_run({ read_keymap: async () => DEFAULT, run: async (request) => (runs.push(request), { ok: true }), range_anchor: async () => undefined, open_line: async () => undefined });
  for (const keys of ["J", "d", "x"]) await assert.rejects(handlers["tab_range.start"]({ keys }), /is not a key of the tab range/, keys);
  assert.deepEqual(runs, []);
});
