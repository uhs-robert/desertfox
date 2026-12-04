import assert from "node:assert/strict";
import { test } from "node:test";
import { ALL_MARKED_NOTE, create_strip_drop, DROP_MIN_GAP_MS, NO_MARKS_NOTE, plan_drop } from "../../src/background/strip_drop.ts";
import type { StripTab } from "../../src/background/strip_drop.ts";

// "a b c d e" in strip order, with the names in `marked` selected. `split` pairs a tab name with a split view id.
function strip(marked: string[], split: Record<string, number> = {}, hidden: string[] = [], group: Record<string, number> = {}): StripTab[] {
  return [...("abcde")].map((name, index) => ({ id: index + 1, hidden: hidden.includes(name), highlighted: marked.includes(name), split_id: split[name] ?? -1, group_id: group[name] ?? -1 }));
}
const id_of = (name: string) => "abcde".indexOf(name) + 1;

test("marks above the focused tab land after it, marks below land before it, and the topmost mark decides when both sit around it", () => {
  assert.deepEqual(plan_drop(strip(["a", "b"]), id_of("d")), { kind: "move", to: id_of("d"), side: "after" });
  assert.deepEqual(plan_drop(strip(["d", "e"]), id_of("b")), { kind: "move", to: id_of("b"), side: "before" });
  assert.deepEqual(plan_drop(strip(["a", "e"]), id_of("c")), { kind: "move", to: id_of("c"), side: "after" });
});

test("the active tab alone is no mark, so M with no marks gives the note", () => {
  assert.deepEqual(plan_drop(strip(["a"]), id_of("c")), { kind: "note", text: NO_MARKS_NOTE });
  assert.deepEqual(plan_drop(strip([]), id_of("c")), { kind: "note", text: NO_MARKS_NOTE });
});

test("a focused tab that is marked gathers the block before the next tab that stays, else after the last one before it", () => {
  assert.deepEqual(plan_drop(strip(["a", "b", "c"]), id_of("b")), { kind: "move", to: id_of("d"), side: "before" });
  assert.deepEqual(plan_drop(strip(["c", "d", "e"]), id_of("d")), { kind: "move", to: id_of("b"), side: "after" });
  assert.deepEqual(plan_drop(strip(["a", "b", "c", "d", "e"]), id_of("c")), { kind: "note", text: ALL_MARKED_NOTE });
});

test("the gather skips a hidden tab and the partner of a marked split view", () => {
  assert.deepEqual(plan_drop(strip(["a", "b"], {}, ["c"]), id_of("a")), { kind: "move", to: id_of("d"), side: "before" });
  assert.deepEqual(plan_drop(strip(["a", "b"], { b: 7, c: 7 }), id_of("a")), { kind: "move", to: id_of("d"), side: "before" });
});

test("a focused tab that is an unmarked partner of a moving split view gathers the block, and never becomes the destination", () => {
  assert.deepEqual(plan_drop(strip(["a", "d"], { a: 7, b: 7 }), id_of("b")), { kind: "move", to: id_of("c"), side: "before" });
});

test("a group label drops after the group when the topmost mark is above it, else before it, and says the drop is outside", () => {
  const group = { c: 9, d: 9 };
  assert.deepEqual(plan_drop(strip(["a", "e"], {}, [], group), id_of("c"), true), { kind: "move", to: id_of("d"), side: "after", outside: true });
  assert.deepEqual(plan_drop(strip(["e", "d"], {}, [], group), id_of("c"), true), { kind: "move", to: id_of("c"), side: "before", outside: true });
  assert.deepEqual(plan_drop(strip(["a"], {}, [], group), id_of("c"), true), { kind: "note", text: NO_MARKS_NOTE });
  assert.throws(() => plan_drop(strip(["a", "b"]), id_of("c"), true), /in no group/);
});

test("a group label drop never aims at a moving edge member: the active tab at the edge steps the destination inward", () => {
  const group = { b: 9, c: 9, d: 9 };
  // d is the last member and moving (the active tab is always selected), a is marked above the group.
  assert.deepEqual(plan_drop(strip(["a", "d"], {}, [], group), id_of("b"), true), { kind: "move", to: id_of("c"), side: "after", outside: true });
  // The topmost mark is inside the group and b, its first member, moves.
  assert.deepEqual(plan_drop(strip(["b", "e"], {}, [], group), id_of("c"), true), { kind: "move", to: id_of("c"), side: "before", outside: true });
  // A split partner of a moving member moves with it.
  assert.deepEqual(plan_drop(strip(["a", "d"], { c: 7, d: 7 }, [], group), id_of("b"), true), { kind: "move", to: id_of("b"), side: "after", outside: true });
  assert.deepEqual(plan_drop(strip(["b", "c", "d"], {}, [], group), id_of("b"), true), { kind: "note", text: ALL_MARKED_NOTE });
});

test("a focused tab that is no tab of the window is refused", () => {
  assert.throws(() => plan_drop(strip(["a", "b"]), 99), /not in this window/);
});

test("the drop reads the window again for each key, takes only a whole number and refuses a repeat inside the gap", async () => {
  let reads = 0;
  let now = 1000;
  const drop = create_strip_drop({
    active_window: async () => (reads++, { active_tab_id: 1, tabs: strip(["a", "b"]) }),
    now: () => now,
  });
  for (const bad of [undefined, "3", 1.5, null, {}]) await assert.rejects(drop(bad), /needs the focused tab/);
  assert.equal(reads, 0, "a bad id read the window");
  assert.deepEqual(await drop(3), { kind: "move", to: 3, side: "after", tab_id: 1 });
  now += DROP_MIN_GAP_MS - 1;
  await assert.rejects(drop(3), /too soon/);
  now += 1;
  assert.deepEqual(await drop(4), { kind: "move", to: 4, side: "after", tab_id: 1 });
  assert.equal(reads, 2);
});

test("with no active tab the drop is refused", async () => {
  const drop = create_strip_drop({ active_window: async () => undefined, now: () => 0 });
  await assert.rejects(drop(1), /No active tab/);
});
