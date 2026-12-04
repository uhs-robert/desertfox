import assert from "node:assert/strict";
import { test } from "node:test";
import { make_tab_act_handler } from "../../src/commands/tab_act.ts";
import type { TabActDeps, WindowTab } from "../../src/commands/tab_act.ts";
import { check_args } from "../../src/shared/registry/check_args.ts";
import { registry } from "../../src/shared/registry/builtin.ts";
import "../../src/background/command_modules.ts";
import type { CommandContext } from "../../src/shared/command.ts";

const ctx = { tab_id: 1, window_id: 5, from_open_line: true } as CommandContext;

// Tabs 1 to 5 with 3 and 4 in group 9. A tab landing at either edge of the group joins it, as Firefox does for a tab moved there.
function setup() {
  const tabs: WindowTab[] = [1, 2, 3, 4, 5].map((id, index) => ({ id, window_id: 5, index, active: false, pinned: false, muted: false, hidden: false, group_id: id === 3 || id === 4 ? 9 : -1, split_id: -1, url: "", title: "", cookie_store_id: undefined, incognito: false }));
  const renumber = () => tabs.forEach((tab, at) => (tab.index = at));
  const ungrouped: number[] = [];
  const deps = {
    tabs_by_id: async (ids: number[]) => ids.flatMap((id) => tabs.filter((tab) => tab.id === id)).map((tab) => ({ ...tab })),
    window_tabs: async () => tabs.map((tab) => ({ ...tab })),
    selected_tabs: async () => [],
    move: async (ids: number[], index: number) => {
      const [tab] = tabs.splice(tabs.findIndex((one) => one.id === ids[0]), 1);
      tabs.splice(index, 0, tab!);
      const members = tabs.flatMap((one, at) => (one.group_id === 9 && one !== tab ? [at] : []));
      if (members.length > 0 && index >= members[0]! - 1 && index <= members.at(-1)! + 1) tab!.group_id = 9;
      renumber();
    },
    group: { ungroup: async (ids: number[]) => ids.forEach((id) => (ungrouped.push(id), (tabs.find((tab) => tab.id === id)!.group_id = -1))) },
    before_close: async () => undefined,
  } as unknown as TabActDeps;
  const layout = () => tabs.map((tab) => `${tab.id}${tab.group_id === -1 ? "" : "@"}`);
  return { run: make_tab_act_handler(deps), layout, ungrouped };
}

test("a drop after a group with outside on takes the tabs that joined out again, the last first", async () => {
  const { run, layout, ungrouped } = setup();
  await run(ctx, { action: "move", tabs: "1 2", to: "4", side: "after", outside: true });
  assert.deepEqual(layout(), ["3@", "4@", "1", "2", "5"]);
  assert.deepEqual(ungrouped, [2, 1]);
});

test("a drop before a group with outside on takes them out first to last", async () => {
  const { run, layout, ungrouped } = setup();
  await run(ctx, { action: "move", tabs: "1 5", to: "3", side: "before", outside: true });
  assert.deepEqual(layout(), ["2", "1", "5", "3@", "4@"]);
  assert.deepEqual(ungrouped, [1, 5]);
});

test("a moved member of the group goes out with the tabs that joined, so the group keeps its staying members whole", async () => {
  const { run, layout, ungrouped } = setup();
  await run(ctx, { action: "move", tabs: "1 4", to: "3", side: "after", outside: true });
  assert.deepEqual(layout(), ["2", "3@", "1", "4", "5"]);
  assert.deepEqual(ungrouped, [4, 1]);
});

test("without outside the tabs keep the group they joined", async () => {
  const { run, layout, ungrouped } = setup();
  await run(ctx, { action: "move", tabs: "1 2", to: "4", side: "after" });
  assert.deepEqual(layout(), ["3@", "4@", "1@", "2@", "5"]);
  assert.deepEqual(ungrouped, []);
});

test("outside is a bool of move only", () => {
  const command = registry.get("tab.act")!;
  assert.equal(check_args(command, { action: "move", to: "4", outside: true }).ok, true);
  assert.equal(check_args(command, { action: "close", outside: true }).ok, false);
});
