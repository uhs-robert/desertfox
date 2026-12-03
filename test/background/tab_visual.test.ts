import assert from "node:assert/strict";
import { test } from "node:test";
import { make_tab_visual_handler, moved_cursor, range_between, visible_order } from "../../src/background/tab_visual.ts";
import type { RangeRecord, TabVisualDeps, VisualTab } from "../../src/background/tab_visual.ts";
import { RuntimeRefusal } from "../../src/shared/command.ts";

const tab = (id: number, over: Partial<VisualTab> = {}): VisualTab => ({ id, index: id - 1, active: false, highlighted: false, hidden: false, group_id: -1, ...over });

// The fake keeps Firefox's rule that the active tab is always selected. The log holds one entry per tab added (+) or taken out (-).
function make(tabs: VisualTab[], collapsed: number[] = [], record?: RangeRecord) {
  const log: string[] = [];
  let stored = record;
  const deps: TabVisualDeps = {
    tabs_in_window: async () => tabs.map((one) => ({ ...one, highlighted: one.highlighted || one.active })),
    collapsed_group_ids: async () => new Set(collapsed),
    set_highlighted: async (id, on) => {
      log.push(`${on ? "+" : "-"}${id}`);
      tabs.find((one) => one.id === id)!.highlighted = on;
    },
    read_record: async () => stored,
    write_record: async (_window, next) => void (stored = next),
    remove_record: async () => void (stored = undefined),
  };
  const selected = () => tabs.filter((one) => one.highlighted || one.active).map((one) => one.id);
  return { handler: make_tab_visual_handler(deps), log, record: () => stored, selected };
}

const five = (active = 3) => [1, 2, 3, 4, 5].map((id) => tab(id, { active: id === active }));
const run = (handler: ReturnType<typeof make>["handler"], action: "start" | "start_selected" | "down" | "up" | "first" | "last" | "end" | "keep", count = 1) => handler.run(1, { action, count });

test("the visible order skips hidden tabs and tabs of a collapsed group, but keeps the active tab", () => {
  const tabs = [tab(1), tab(2, { hidden: true }), tab(3, { group_id: 9 }), tab(4, { group_id: 9, active: true }), tab(5)];
  assert.deepEqual(visible_order(tabs, new Set([9])).map((one) => one.id), [1, 4, 5]);
  assert.deepEqual(visible_order(tabs, new Set()).map((one) => one.id), [1, 3, 4, 5]);
});

test("the order follows the index, not the order of the answer", () => {
  assert.deepEqual(visible_order([tab(3), tab(1), tab(2)], new Set()).map((one) => one.id), [1, 2, 3]);
});

test("moves clamp at the ends, and a lost cursor restarts from the anchor", () => {
  const order = five();
  assert.equal(moved_cursor(order, { anchor: 3, cursor: 3 }, "down", 9), 5);
  assert.equal(moved_cursor(order, { anchor: 3, cursor: 2 }, "up", 9), 1);
  assert.equal(moved_cursor(order, { anchor: 3, cursor: 3 }, "first", 1), 1);
  assert.equal(moved_cursor(order, { anchor: 3, cursor: 3 }, "last", 1), 5);
  assert.equal(moved_cursor(order, { anchor: 3, cursor: 99 }, "down", 1), 4);
});

test("start needs two visible tabs and records the active tab as both ends", async () => {
  const lone = make([tab(1, { active: true }), tab(2, { hidden: true })]);
  await assert.rejects(run(lone.handler, "start"), (error) => error instanceof RuntimeRefusal && /Only one tab/.test(error.message));
  const two = make(five());
  await run(two.handler, "start");
  assert.deepEqual(two.record(), { anchor: 3, cursor: 3 });
  assert.deepEqual(two.log, []);
});

test("j and k grow the range, cross the anchor to shrink one side and grow the other, and never touch the active tab", async () => {
  const { handler, log, selected } = make(five());
  const after: number[][] = [];
  await run(handler, "start");
  for (const [action, count] of [["down", 1], ["down", 1], ["up", 3], ["first", 1], ["last", 1]] as const) {
    await run(handler, action, count);
    after.push(selected());
  }
  assert.deepEqual(after, [[3, 4], [3, 4, 5], [2, 3], [1, 2, 3], [3, 4, 5]]);
  assert.ok(!log.some((entry) => entry.endsWith("3")), `the active tab was touched: ${log}`);
});

test("a move changes only the tabs that enter or leave the range", async () => {
  const { handler, log } = make(five());
  await run(handler, "start");
  await run(handler, "down", 2);
  log.length = 0;
  await run(handler, "up");
  assert.deepEqual(log, ["-5"]);
});

test("a count moves that many tabs", async () => {
  const { handler, record, selected } = make(five(1));
  await run(handler, "start");
  await run(handler, "down", 3);
  assert.deepEqual(selected(), [1, 2, 3, 4]);
  assert.deepEqual(record(), { anchor: 1, cursor: 4 });
});

test("a collapsed group is stepped over", async () => {
  const tabs = [tab(1, { active: true }), tab(2, { group_id: 9 }), tab(3, { group_id: 9 }), tab(4)];
  const { handler, selected } = make(tabs, [9]);
  await run(handler, "start");
  await run(handler, "down");
  assert.deepEqual(selected(), [1, 4]);
});

test("start clears a mouse selection to the active tab", async () => {
  const tabs = five().map((one) => (one.id === 1 || one.id === 5 ? { ...one, highlighted: true } : one));
  const { handler, selected, record } = make(tabs);
  await run(handler, "start");
  assert.deepEqual(selected(), [3]);
  assert.deepEqual(record(), { anchor: 3, cursor: 3 });
});

test("a move with no record does nothing, as a late key or a typed command in normal mode", async () => {
  const { handler, log, record } = make(five());
  await run(handler, "down");
  assert.deepEqual(log, []);
  assert.equal(record(), undefined);
});

test("a move after a tab switch does nothing", async () => {
  const { handler, log, record } = make(five(4), [], { anchor: 1, cursor: 2 });
  await run(handler, "down");
  assert.deepEqual(log, []);
  assert.deepEqual(record(), { anchor: 1, cursor: 2 });
});

test("end clears the selection to the active tab and drops the record", async () => {
  const { handler, record, selected } = make(five());
  await run(handler, "start");
  await run(handler, "down");
  await run(handler, "end");
  assert.deepEqual(selected(), [3]);
  assert.equal(record(), undefined);
});

test("end after a tab switch takes the old range out and leaves the new active tab", async () => {
  const tabs = five(4).map((one) => (one.id === 3 ? { ...one, highlighted: true } : one));
  const { handler, log, record, selected } = make(tabs, [], { anchor: 3, cursor: 5 });
  await run(handler, "end");
  assert.deepEqual(log, ["-3"]);
  assert.deepEqual(selected(), [4]);
  assert.equal(record(), undefined);
});

test("end with no record leaves a mouse selection alone", async () => {
  const tabs = five().map((one) => (one.id === 4 ? { ...one, highlighted: true } : one));
  const { handler, log, selected } = make(tabs);
  await run(handler, "end");
  assert.deepEqual(log, []);
  assert.deepEqual(selected(), [3, 4]);
});

test("an end from another tab leaves the range alone, and the range's own tab ends it", async () => {
  const { handler, record, selected } = make(five(), [], { anchor: 3, cursor: 4 });
  const tabs_before = selected();
  await handler.run(1, { action: "end" }, { tab_id: 1 });
  assert.deepEqual(record(), { anchor: 3, cursor: 4 });
  assert.deepEqual(selected(), tabs_before);
  await handler.run(1, { action: "end" }, { tab_id: 3 });
  assert.equal(record(), undefined);
});

test("an end from any tab ends a range whose anchor tab is gone", async () => {
  const { handler, record } = make(five(), [], { anchor: 99, cursor: 4 });
  await handler.run(1, { action: "end" }, { tab_id: 1 });
  assert.equal(record(), undefined);
});

test("forgetting a window drops its record", async () => {
  const { handler, record } = make(five(), [], { anchor: 3, cursor: 4 });
  await handler.forget_window(1);
  assert.equal(record(), undefined);
});

test("a plain start still drops a selection and a plain range keeps no selected tabs, as before the selected tabs", async () => {
  const { handler, record, selected } = make(five().map((one) => ({ ...one, highlighted: one.id === 1 || one.id === 5 })));
  await run(handler, "start");
  assert.deepEqual([record(), selected()], [{ anchor: 3, cursor: 3 }, [3]]);
  await run(handler, "down");
  await run(handler, "up", 2);
  assert.deepEqual([selected(), record()], [[2, 3], { anchor: 3, cursor: 2 }]);
});

test("start_selected keeps the selected tabs, and every move keeps them with the range", async () => {
  const { handler, record, selected } = make(five().map((one) => ({ ...one, highlighted: one.id === 1 || one.id === 5 })));
  await run(handler, "start_selected");
  assert.deepEqual([record(), selected()], [{ anchor: 3, cursor: 3, selected: [1, 5] }, [1, 3, 5]]);
  await run(handler, "down");
  assert.deepEqual(selected(), [1, 3, 4, 5]);
  await run(handler, "up", 2);
  assert.deepEqual(selected(), [1, 2, 3, 5]);
  await run(handler, "first");
  assert.deepEqual(selected(), [1, 2, 3, 5]);
  await run(handler, "end", 1);
  assert.deepEqual(selected(), [3]);
});

test("start_selected with no selected tabs is a plain start, and moves typed faster than the replies run in order", async () => {
  const plain = make(five());
  await run(plain.handler, "start_selected");
  assert.deepEqual(plain.record(), { anchor: 3, cursor: 3 });
  const { handler, selected } = make(five().map((one) => ({ ...one, highlighted: one.id === 1 })));
  await Promise.all([run(handler, "start_selected"), run(handler, "down"), run(handler, "down"), run(handler, "up")]);
  assert.deepEqual(selected(), [1, 3, 4]);
});

const ended = (error: unknown) => error instanceof RuntimeRefusal && /The tab range has ended/.test(error.message);

test("keep ends the range and leaves its tabs and the earlier selection selected, so the ends and moves that come late change nothing", async () => {
  const tabs = five().map((one) => (one.id === 1 ? { ...one, highlighted: true } : one));
  const { handler, record, selected, log } = make(tabs);
  await run(handler, "start_selected");
  await run(handler, "down");
  await run(handler, "keep");
  assert.equal(record(), undefined);
  log.length = 0;
  // The mode's exit, a focus move out of the strip and a late motion.
  await handler.run(1, { action: "end" }, { tab_id: 3 });
  await run(handler, "end");
  await run(handler, "down");
  assert.deepEqual([log, selected()], [[], [1, 3, 4]]);
});

test("keep waits for the move typed before it", async () => {
  const { handler, record, selected } = make(five());
  await Promise.all([run(handler, "start"), run(handler, "down", 2), run(handler, "keep")]);
  assert.deepEqual([record(), selected()], [undefined, [3, 4, 5]]);
});

test("keep refuses with no range, after another route ended it, and twice, and touches no tab", async () => {
  const { handler, log, selected } = make(five());
  await assert.rejects(run(handler, "keep"), ended);
  await run(handler, "start");
  await run(handler, "down");
  await run(handler, "end");
  log.length = 0;
  await assert.rejects(run(handler, "keep"), ended);
  await run(handler, "start");
  await run(handler, "keep");
  await assert.rejects(run(handler, "keep"), ended);
  assert.deepEqual([log, selected()], [[], [3]]);
});

test("a late keep of another tab, or of a range whose anchor is not the active tab, leaves the range alone", async () => {
  const other = make(five(), [], { anchor: 3, cursor: 4 });
  await assert.rejects(other.handler.run(1, { action: "keep" }, { tab_id: 1 }), ended);
  assert.deepEqual(other.record(), { anchor: 3, cursor: 4 });
  const stale = make(five(4), [], { anchor: 3, cursor: 5 });
  await assert.rejects(run(stale.handler, "keep"), ended);
  assert.deepEqual(stale.record(), { anchor: 3, cursor: 5 });
});

test("a new range after a keep starts from the kept selection in the strip and from the active tab alone after a plain start", async () => {
  const tabs = five().map((one) => (one.id === 4 ? { ...one, highlighted: true } : one));
  const kept = make(tabs);
  await run(kept.handler, "start_selected");
  assert.deepEqual(kept.record(), { anchor: 3, cursor: 3, selected: [4] });
  await run(kept.handler, "keep");
  await run(kept.handler, "start");
  assert.deepEqual([kept.record(), kept.selected()], [{ anchor: 3, cursor: 3 }, [3]]);
});
