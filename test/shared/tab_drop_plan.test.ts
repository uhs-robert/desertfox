import assert from "node:assert/strict";
import { test } from "node:test";
import { plan_drop_place } from "../../src/shared/tab_drop_plan.ts";
import type { DropRow } from "../../src/shared/tab_drop_plan.ts";

// Rows "a" to "e". `marked` and `hidden` name rows, `split` maps a row name to the key of its split view.
const rows = (marked: string[], { hidden = [], split = {} }: { hidden?: string[]; split?: Record<string, number> } = {}): DropRow[] =>
  [..."abcde"].map((name) => ({ ref: name, marked: marked.includes(name), hidden: hidden.includes(name), ...(split[name] !== undefined && { split_key: split[name] }) }));
const at_of = (name: string) => "abcde".indexOf(name);

test("marks above land after the row, marks below land before it, and the topmost mark decides", () => {
  assert.deepEqual(plan_drop_place(rows(["a", "b"]), at_of("d")), { index: 3, side: "after" });
  assert.deepEqual(plan_drop_place(rows(["d", "e"]), at_of("b")), { index: 1, side: "before" });
  assert.deepEqual(plan_drop_place(rows(["a", "e"]), at_of("c")), { index: 2, side: "after" });
});

test("a marked row gathers the block before the next row that stays, else after the last one before it", () => {
  assert.deepEqual(plan_drop_place(rows(["a", "b", "c"]), at_of("b")), { index: 3, side: "before" });
  assert.deepEqual(plan_drop_place(rows(["c", "d", "e"]), at_of("d")), { index: 1, side: "after" });
  assert.equal(plan_drop_place(rows(["a", "b", "c", "d", "e"]), at_of("c")), undefined);
});

test("a hidden row and a row with no ref never stay", () => {
  assert.deepEqual(plan_drop_place(rows(["a", "b"], { hidden: ["c"] }), at_of("a")), { index: 3, side: "before" });
  const gaps = rows(["a", "b"]).map((row) => (row.ref === "c" ? { ...row, ref: undefined } : row));
  assert.deepEqual(plan_drop_place(gaps, at_of("a")), { index: 3, side: "before" });
});

test("the partner of a marked split view moves with it, so it is no place to land, focused or not", () => {
  assert.deepEqual(plan_drop_place(rows(["a", "b"], { split: { b: 7, c: 7 } }), at_of("a")), { index: 3, side: "before" });
  // The focused row is an unmarked partner of a marked row: the block takes its place among the rows that stay.
  assert.deepEqual(plan_drop_place(rows(["a", "d"], { split: { b: 7, a: 7 } }), at_of("b")), { index: 2, side: "before" });
});
