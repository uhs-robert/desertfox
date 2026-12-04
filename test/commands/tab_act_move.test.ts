import assert from "node:assert/strict";
import { test } from "node:test";
import { create_last_tab } from "../../src/background/last_tab.ts";
import { make_tab_act_handler } from "../../src/commands/tab_act.ts";
import type { TabActDeps, WindowTab } from "../../src/commands/tab_act.ts";
import { RuntimeRefusal } from "../../src/shared/command.ts";
import { check_args } from "../../src/shared/registry/check_args.ts";
import { registry } from "../../src/shared/registry/builtin.ts";
import "../../src/background/command_modules.ts";
import type { CommandContext } from "../../src/shared/command.ts";

const line_ctx = { tab_id: 51, window_id: 5, from_open_line: true } as CommandContext;
const refused = (pattern: RegExp) => (error: unknown) => error instanceof RuntimeRefusal && pattern.test(error.message);

type Spec = { id: number; window_id?: number; pinned?: boolean; hidden?: boolean; split_id?: number; incognito?: boolean };

// A strip per window that applies each move the way the `move` dep promises: the given tabs, with each split view's partner, end side by side with the first at `index`.
function simulate(specs: Spec[]) {
  const tabs: WindowTab[] = specs.map((spec) => ({ id: spec.id, window_id: spec.window_id ?? 5, index: 0, active: false, pinned: spec.pinned ?? false, muted: false, hidden: spec.hidden ?? false, group_id: -1, split_id: spec.split_id ?? -1, url: `https://t${spec.id}.test/`, title: "", cookie_store_id: "firefox-default", incognito: spec.incognito ?? false }));
  const windows = new Map<number, WindowTab[]>();
  for (const tab of tabs) windows.set(tab.window_id, [...(windows.get(tab.window_id) ?? []), tab]);
  const strip = (window_id: number) => windows.get(window_id) ?? [];
  const renumber = () => windows.forEach((list) => list.forEach((tab, at) => (tab.index = at)));
  renumber();
  const calls: string[] = [];
  const deps = {
    tabs_by_id: async (ids: number[]) => ids.flatMap((id) => tabs.filter((tab) => tab.id === id)).map((tab) => ({ ...tab })),
    window_tabs: async (window_id: number) => strip(window_id).map((tab) => ({ ...tab })),
    selected_tabs: async () => [],
    move: async (ids: number[], index: number, window_id?: number) => {
      calls.push(`move ${ids.join(",")} to ${index}${window_id === undefined ? "" : ` in ${window_id}`}`);
      const moving = ids.flatMap((id) => {
        const tab = tabs.find((one) => one.id === id)!;
        return tab.split_id === -1 ? [tab] : tabs.filter((one) => one.split_id === tab.split_id).toSorted((a, b) => a.index - b.index);
      });
      const target = window_id ?? moving[0]!.window_id;
      // Firefox reads a pair's tab sent to its partner's place as a swap of the two.
      if (moving.length === 2 && moving[0]!.window_id === target && index === moving[0]!.index + 1) {
        strip(target).splice(moving[0]!.index, 2, moving[1]!, moving[0]!);
        renumber();
        return;
      }
      for (const [id, list] of windows) windows.set(id, list.filter((tab) => !moving.includes(tab)));
      for (const tab of moving) tab.window_id = target;
      strip(target).splice(index, 0, ...moving);
      if (!windows.has(target)) windows.set(target, moving);
      renumber();
    },
    before_close: create_last_tab({ tabs_of: async (window_id) => strip(window_id), show_another: async () => false, close_ended: async () => undefined }).before_close,
  } as unknown as TabActDeps;
  const order = (window_id = 5) => strip(window_id).map((tab) => tab.id);
  return { run: make_tab_act_handler(deps), calls, order };
}

const strip_of = (count: number, window_id = 5): Spec[] => Array.from({ length: count }, (_, at) => ({ id: window_id * 10 + at + 1, window_id }));
const named = (ids: number[]) => ids.join(" ");

test("marked tabs drop after the destination in their strip order, and the rest keep theirs", async () => {
  const { run, order } = simulate(strip_of(6));
  await run(line_ctx, { action: "move", tabs: named([52, 51]), to: "54", side: "after" });
  assert.deepEqual(order(), [53, 54, 51, 52, 55, 56]);
});

test("marked tabs drop before the destination", async () => {
  const { run, order } = simulate(strip_of(6));
  await run(line_ctx, { action: "move", tabs: named([55, 56]), to: "52", side: "before" });
  assert.deepEqual(order(), [51, 55, 56, 52, 53, 54]);
});

test("the place counts hidden tabs, which sit between the destination and the next shown tab", async () => {
  const { run, order, calls } = simulate([{ id: 51 }, { id: 52 }, { id: 53, hidden: true }, { id: 54, hidden: true }, { id: 55 }, { id: 56 }]);
  await run(line_ctx, { action: "move", tabs: "51", to: "52", side: "after" });
  assert.deepEqual(order(), [52, 51, 53, 54, 55, 56]);
  await run(line_ctx, { action: "move", tabs: "56", to: "55", side: "before" });
  assert.deepEqual(order(), [52, 51, 53, 54, 56, 55]);
  assert.equal(calls.length, 2);
});

test("an unpinned tab never lands among the pinned tabs, and a pinned tab never lands after the unpinned ones", async () => {
  const { run, order } = simulate([{ id: 51, pinned: true }, { id: 52, pinned: true }, { id: 53 }, { id: 54 }, { id: 55 }]);
  await run(line_ctx, { action: "move", tabs: "55", to: "51", side: "before" });
  assert.deepEqual(order(), [51, 52, 55, 53, 54]);
  await run(line_ctx, { action: "move", tabs: "51", to: "54", side: "after" });
  assert.deepEqual(order(), [52, 51, 55, 53, 54]);
});

test("unpinned tabs dropped beside a pinned tab keep their source order, whichever side", async () => {
  const after = simulate([{ id: 51, pinned: true }, { id: 52 }, { id: 53 }, { id: 54 }, { id: 55 }]);
  await after.run(line_ctx, { action: "move", tabs: named([54, 55]), to: "51", side: "after" });
  assert.deepEqual(after.order(), [51, 54, 55, 52, 53]);
  const before = simulate([{ id: 51, pinned: true }, { id: 52 }, { id: 53 }, { id: 54 }, { id: 55 }]);
  await before.run(line_ctx, { action: "move", tabs: named([54, 55]), to: "51", side: "before" });
  assert.deepEqual(before.order(), [51, 54, 55, 52, 53]);
});

test("a mixed selection puts the pinned tabs among the pinned and the others after them", async () => {
  const { run, order } = simulate([{ id: 51, pinned: true }, { id: 54, pinned: true }, { id: 52 }, { id: 53 }, { id: 55 }]);
  await run(line_ctx, { action: "move", tabs: named([54, 53]), to: "55", side: "after" });
  assert.deepEqual(order(), [51, 54, 52, 55, 53]);
});

test("a split view moves whole by one of its tabs, and a drop beside one of its tabs lands outside the pair", async () => {
  const { run, order, calls } = simulate([{ id: 51 }, { id: 52, split_id: 7 }, { id: 53, split_id: 7 }, { id: 54 }, { id: 55 }]);
  await run(line_ctx, { action: "move", tabs: "52", to: "55", side: "after" });
  assert.deepEqual(order(), [51, 54, 55, 52, 53]);
  assert.deepEqual(calls, ["move 52 to 3 in 5"]);
  await run(line_ctx, { action: "move", tabs: "51", to: "53", side: "before" });
  assert.deepEqual(order(), [54, 55, 51, 52, 53]);
  await run(line_ctx, { action: "move", tabs: "54", to: "53", side: "after" });
  assert.deepEqual(order(), [55, 51, 52, 53, 54]);
});

test("a split view dropped one place right steps the tab after it over, so the pair is not swapped", async () => {
  const { run, order, calls } = simulate([{ id: 51 }, { id: 52, split_id: 7 }, { id: 53, split_id: 7 }, { id: 54 }, { id: 55 }]);
  await run(line_ctx, { action: "move", tabs: "52", to: "54", side: "after" });
  assert.deepEqual(order(), [51, 54, 52, 53, 55]);
  assert.deepEqual(calls, ["move 54 to 1 in 5"]);
});

test("each tab lands by its own call, so tabs that sit before the place do not shift one another", async () => {
  const { run, order, calls } = simulate(strip_of(6));
  await run(line_ctx, { action: "move", tabs: named([52, 53]), to: "55", side: "after" });
  assert.deepEqual(order(), [51, 54, 55, 52, 53, 56]);
  assert.equal(calls.length, 2);
});

test("the destination may not be a moved tab or share a split view with one", async () => {
  const { run, calls } = simulate([{ id: 51 }, { id: 52, split_id: 7 }, { id: 53, split_id: 7 }]);
  await assert.rejects(run(line_ctx, { action: "move", tabs: "52", to: "53", side: "after" }), refused(/destination tab is one of the moving tabs/));
  await assert.rejects(run(line_ctx, { action: "move", tabs: "51 52", to: "51", side: "after" }), refused(/destination tab is one of the moving tabs/));
  assert.deepEqual(calls, []);
});

test("tabs from another window move into the destination's window, in the order their windows and strips give", async () => {
  const { run, order, calls } = simulate([...strip_of(4), ...strip_of(3, 6)]);
  await run(line_ctx, { action: "move", tabs: named([62, 63, 52]), to: "53", side: "after" });
  assert.deepEqual(order(), [51, 53, 52, 62, 63, 54]);
  assert.deepEqual(order(6), [61]);
  assert.ok(calls.every((call) => call.endsWith("in 5")));
});

test("a drop that takes the last tab of another window empties that window, as attach does", async () => {
  const { run, order, calls } = simulate([...strip_of(3), { id: 61, window_id: 6 }]);
  await run(line_ctx, { action: "move", tabs: "61", to: "52", side: "after" });
  assert.deepEqual(order(), [51, 52, 61, 53]);
  assert.equal(calls.length, 1);
});

test("tabs and a destination of another privacy are refused", async () => {
  const { run, calls } = simulate([{ id: 51 }, { id: 52 }, { id: 61, window_id: 6, incognito: true }]);
  await assert.rejects(run(line_ctx, { action: "move", tabs: "51", to: "61", side: "after" }), refused(/differ in privacy/));
  assert.deepEqual(calls, []);
});

test("a destination that is gone is refused", async () => {
  const { run } = simulate(strip_of(3));
  await assert.rejects(run(line_ctx, { action: "move", tabs: "51", to: "99", side: "after" }), refused(/destination tab is gone/));
});

test("the schema takes move only with a destination id, and side only for move", () => {
  const command = registry.get("tab.act")!;
  assert.equal(check_args(command, { action: "move", to: "12" }).ok, true);
  assert.equal(check_args(command, { action: "move", to: "12", side: "before", tabs: "3 4" }).ok, true);
  assert.equal(check_args(command, { action: "move" }).ok, false, "the destination is required");
  assert.equal(check_args(command, { action: "move", to: "x" }).ok, false);
  assert.equal(check_args(command, { action: "close", side: "before" }).ok, false);
});
