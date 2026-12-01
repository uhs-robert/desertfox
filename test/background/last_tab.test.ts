import assert from "node:assert/strict";
import { test } from "node:test";
import { create_last_tab } from "../../src/background/last_tab.ts";
import type { CloseOutcome } from "../../src/background/last_tab.ts";

type FakeTab = { id: number; active: boolean; hidden: boolean; pinned: boolean };
const tab = (id: number, extra: Partial<FakeTab> = {}): FakeTab => ({ id, active: false, hidden: false, pinned: false, ...extra });
const hidden = (id: number) => tab(id, { hidden: true });
const pinned = (id: number) => tab(id, { pinned: true });

// `show_another` hides the closing tabs and shows the rest, as a switch does, unless `has_other` is false.
function make(windows: Record<number, FakeTab[]>, { has_other = true, switch_fails = new Set<number>() } = {}) {
  const asked: string[] = [];
  const last_tab = create_last_tab({
    tabs_of: async (window_id) => structuredClone(windows[window_id] ?? []),
    show_another: async (window_id, closing) => {
      asked.push(`${window_id}: ${closing.join(",")}`);
      if (switch_fails.has(window_id)) throw new Error("the switch failed");
      if (!has_other) return false;
      for (const each of windows[window_id]!) each.hidden = each.active = false;
      for (const each of windows[window_id]!) each.hidden = closing.includes(each.id);
      return true;
    },
  });
  // Removes the tabs as Firefox does, which closes the window with its last shown tab.
  const remove = (window_id: number, ids: number[]) => async (outcome: CloseOutcome) => {
    const left = windows[window_id]?.filter((each) => !ids.includes(each.id)) ?? [];
    if (left.every((each) => each.hidden)) delete windows[window_id];
    else windows[window_id] = left;
    return outcome;
  };
  const close = (window_id: number, ids: number[]) => last_tab.before_close(window_id, ids, remove(window_id, ids));
  return { ...last_tab, asked, windows, close };
}

// A close that Firefox holds, as it does while a page asks whether to leave.
function held() {
  let settle!: { resolve: () => void; reject: (error: Error) => void };
  const promise = new Promise<void>((resolve, reject) => (settle = { resolve, reject }));
  return { run: () => promise, ...settle };
}

const later_turns = () => new Promise<void>((resolve) => setImmediate(resolve));

test("a close that leaves a shown tab stays, and asks for no other workspace", async () => {
  const { close, asked } = make({ 1: [tab(1, { active: true }), tab(2), hidden(3)] });
  assert.equal(await close(1, [1]), "stays");
  assert.deepEqual(asked, []);
});

test("a close of every shown tab ends the workspace when the window has another one, else it closes the window", async () => {
  const ends = make({ 1: [tab(1, { active: true }), tab(2), hidden(3)] });
  assert.equal(await ends.close(1, [1, 2]), "ends_workspace");
  assert.deepEqual([ends.asked, ends.windows[1]!.map((each) => each.id)], [["1: 1,2"], [3]]);
  // Only another add-on's hidden tab.
  const alone = make({ 1: [tab(1, { active: true }), hidden(2)] }, { has_other: false });
  assert.equal(await alone.close(1, [1]), "closes_window");
});

test("a window that hides no tab is not asked for another workspace", async () => {
  const { close, asked } = make({ 1: [tab(1, { active: true }), tab(2)] });
  assert.equal(await close(1, [1, 2]), "closes_window");
  assert.deepEqual(asked, []);
});

test("a close of every unpinned shown tab ends the workspace beside a pinned tab, and stays with no other workspace", async () => {
  const strip = () => ({ 1: [pinned(1), tab(2, { active: true }), hidden(3)] });
  assert.equal(await make(strip()).close(1, [2]), "ends_workspace");
  assert.equal(await make(strip(), { has_other: false }).close(1, [2]), "stays");
  assert.equal(await make({ 1: [pinned(1), tab(2, { active: true })] }).close(1, [2]), "stays");
});

test("a close of a hidden tab or of a window that is gone stays", async () => {
  const { close, asked } = make({ 1: [tab(1, { active: true }), hidden(2)] });
  assert.deepEqual([await close(1, [2]), await close(9, [4])], ["stays", "stays"]);
  assert.deepEqual(asked, []);
});

test("a show_another that throws runs no close and reaches the caller", async () => {
  const { before_close } = make({ 1: [tab(1, { active: true }), hidden(2)] }, { switch_fails: new Set([1]) });
  let closed = false;
  await assert.rejects(before_close(1, [1], async () => void (closed = true)), /the switch failed/);
  assert.equal(closed, false);
});

test("two overlapping closes of a two-tab workspace end it and keep the window", async () => {
  for (const [first, second] of [[1, 2], [2, 1]] as const) {
    const { close, windows } = make({ 1: [tab(1, { active: true }), tab(2), hidden(3)] });
    await Promise.all([close(1, [first]), close(1, [second])]);
    assert.deepEqual(windows[1]?.map((each) => each.id), [3], `${first} first`);
  }
});

test("a close counts another one under way in its own window only", async () => {
  const { before_close, close, asked } = make({ 1: [tab(1, { active: true }), tab(2), hidden(3)], 2: [tab(1, { active: true }), tab(5), hidden(6)] });
  const open_prompt = held();
  const waiting = before_close(2, [1], open_prompt.run);
  await later_turns();
  assert.equal(await close(1, [2]), "stays");
  assert.deepEqual(asked, []);
  open_prompt.resolve();
  await waiting;
});

test("a close that never settles holds no other close of its window, and counts in it", async () => {
  const { before_close, close, windows, asked } = make({ 1: [tab(1, { active: true }), tab(2), tab(3), hidden(4)] });
  void before_close(1, [1], held().run);
  await later_turns();
  assert.equal(await close(1, [2]), "stays");
  assert.equal(await close(1, [3]), "ends_workspace");
  assert.deepEqual(asked, ["1: 1,3"]);
  assert.deepEqual(windows[1]!.map((each) => each.id), [1, 4]);
});

// With an id left behind, the second close below finds tab 1 closing and ends the workspace that tab 1 still shows.
test("the ids drop after a close that fails, after one the caller refuses and after a failed switch", async () => {
  const strip = () => [tab(1, { active: true }), tab(2), hidden(3)];
  const failing: [string, (made: ReturnType<typeof make>) => Promise<unknown>][] = [
    ["a failed remove", ({ before_close }) => before_close(1, [1], () => Promise.reject(new Error("Invalid tab ID")))],
    ["a refusal", ({ before_close }) => before_close(1, [1], () => { throw new Error("refused"); })],
    ["a close that kept its tab", ({ before_close }) => before_close(1, [1], async () => undefined)],
  ];
  for (const [what, fail] of failing) {
    const made = make({ 1: strip() });
    await fail(made).catch(() => undefined);
    assert.equal(await made.close(1, [2]), "stays", what);
  }
  const switch_fails = new Set([1]);
  const made = make({ 1: strip() }, { switch_fails });
  await assert.rejects(made.close(1, [1, 2]));
  switch_fails.clear();
  assert.equal(await made.close(1, [2]), "stays", "a failed switch");
});

test("a close that ends drops its own ids only, when two closes name the same tab", async () => {
  const { before_close, close } = make({ 1: [tab(1, { active: true }), tab(2), hidden(3)] });
  void before_close(1, [1], held().run);
  await later_turns();
  await before_close(1, [1], async () => undefined);
  assert.equal(await close(1, [2]), "ends_workspace");
});
