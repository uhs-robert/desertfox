import assert from "node:assert/strict";
import { test } from "node:test";
import { counts_as_visible, is_switch_stop } from "../src/shared/tab_visible.ts";

const tab = (overrides: Partial<{ active: boolean; hidden: boolean; group_id: number }> = {}) => ({ active: false, hidden: false, group_id: -1, ...overrides });

test("counts_as_visible keeps its meaning: a collapsed group's tab still counts, a hidden tab does not, the active tab always does", () => {
  assert.equal(counts_as_visible(tab({ group_id: 7 })), true);
  assert.equal(counts_as_visible(tab({ hidden: true })), false);
  assert.equal(counts_as_visible(tab({ hidden: true, active: true })), true);
});

test("a tab of a collapsed group is no switch stop unless it is the active tab", () => {
  const collapsed = new Set([7]);
  assert.equal(is_switch_stop(tab({ group_id: 7 }), collapsed), false);
  assert.equal(is_switch_stop(tab({ group_id: 7, active: true }), collapsed), true);
  assert.equal(is_switch_stop(tab({ group_id: 8 }), collapsed), true);
  assert.equal(is_switch_stop(tab(), collapsed), true);
});

test("a hidden tab is no switch stop, and a tab with no group field counts as ungrouped", () => {
  const collapsed = new Set([7]);
  assert.equal(is_switch_stop(tab({ hidden: true }), collapsed), false);
  assert.equal(is_switch_stop({ active: false, hidden: false }, collapsed), true);
});
