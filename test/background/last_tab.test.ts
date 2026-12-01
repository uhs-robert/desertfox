import assert from "node:assert/strict";
import { test } from "node:test";
import { browser_last_tab, create_last_tab } from "../../src/background/last_tab.ts";
import { browser_workspace_deps, browser_workspaces } from "../../src/background/workspace_browser.ts";
import type { CloseOutcome } from "../../src/background/last_tab.ts";
import { held_close } from "../support/held_close.ts";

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
    close_ended: async () => undefined,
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
  const { close, asked } = make({ 1: [tab(1, { active: true }), hidden(2)], 2: [tab(5, { active: true, pinned: true }), hidden(6)] });
  assert.deepEqual([await close(1, [2]), await close(9, [4]), await close(2, [6])], ["stays", "stays", "stays"], "the last window shows only a pinned tab");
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
  const open_prompt = held_close();
  const waiting = before_close(2, [1], open_prompt.run);
  await later_turns();
  assert.equal(await close(1, [2]), "stays");
  assert.deepEqual(asked, []);
  open_prompt.resolve();
  await waiting;
});

test("a close that never settles holds no other close of its window, and counts in it", async () => {
  const { before_close, close, windows, asked } = make({ 1: [tab(1, { active: true }), tab(2), tab(3), hidden(4)] });
  void before_close(1, [1], held_close().run);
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

test("a close of ids under way drops them and closes the rest, and with none left runs nothing", async () => {
  const { before_close } = make({ 1: [tab(1, { active: true }), tab(2), tab(3), hidden(4)] });
  const other = held_close();
  const waiting = before_close(1, [1], other.run);
  const seen: number[][] = [];
  const close = (ids: number[], window_id = 1) => before_close(window_id, ids, async (_outcome, fresh_ids) => (seen.push(fresh_ids), "closed"));
  assert.deepEqual([await close([1]), await close([1, 2])], [undefined, "closed"]);
  assert.equal(await close([1], 2), undefined, "a tab that moved to another window while its close waits");
  assert.deepEqual(seen, [[2]]);
  other.reject(new Error("the remove failed"));
  await assert.rejects(waiting);
  assert.equal(await close([1]), "closed", "the failed close let the tab go");
  assert.deepEqual(seen, [[2], [1]]);
});

test("a repeat of a close under way leaves it counted", async () => {
  const { before_close, close } = make({ 1: [tab(1, { active: true }), tab(2), hidden(3)] });
  void before_close(1, [1], held_close().run);
  await before_close(1, [1], async () => undefined);
  assert.equal(await close(1, [2]), "ends_workspace");
});

test("the end of a close is told once with the ids it closed, when they are free again, and its failure never reaches the caller", async () => {
  const ended: string[] = [];
  const last_tab = create_last_tab({
    tabs_of: async () => [tab(1, { active: true }), tab(2)],
    show_another: async () => true,
    close_ended: async (tab_ids) => {
      ended.push(`${tab_ids.join(",")} closing ${tab_ids.some(last_tab.is_closing)}`);
      throw new Error("the window is gone");
    },
  });
  assert.equal(await last_tab.before_close(1, [1, 2], async () => "closed"), "closed");
  await assert.rejects(last_tab.before_close(1, [1], () => Promise.reject(new Error("Invalid tab ID"))), /Invalid tab ID/);
  const other = held_close();
  const waiting = last_tab.before_close(1, [1], other.run);
  await last_tab.before_close(1, [1, 2], async () => undefined);
  await last_tab.before_close(1, [1], async () => undefined);
  assert.deepEqual(ended, ["1,2 closing false", "1 closing false", "2 closing false"], "the repeat of 1 ended nothing");
  other.resolve();
  await waiting;
});

test("the browser's workspaces read the browser's closes, and hear when one ends", async (t) => {
  const globals = globalThis as { browser?: unknown };
  const saved = { browser: globals.browser, close_ended: browser_workspaces.close_ended };
  t.after(() => {
    globals.browser = saved.browser;
    browser_workspaces.close_ended = saved.close_ended;
  });
  globals.browser = { tabs: { query: async () => [tab(1, { active: true }), tab(2)] } };
  const ended: (readonly number[])[] = [];
  browser_workspaces.close_ended = async (tab_ids) => void ended.push(tab_ids);
  const held = held_close();
  const closing = browser_last_tab.before_close(1, [1], held.run);
  assert.deepEqual([browser_workspace_deps.is_closing(1), browser_workspace_deps.is_closing(2)], [true, false]);
  held.resolve();
  await closing;
  assert.equal(browser_workspace_deps.is_closing(1), false);
  assert.deepEqual(ended, [[1]]);
});

// The read answers with the tabs of before the other close ended, as a reply that Firefox wrote first does.
test("a close that ends during the read of the tabs still counts", async () => {
  const tabs = [tab(1, { active: true }), tab(2), hidden(3)];
  const reads: (() => void)[] = [];
  const asked: string[] = [];
  const { before_close } = create_last_tab({
    tabs_of: () => new Promise((resolve) => reads.push(() => resolve(structuredClone(tabs)))),
    show_another: async (_window_id, closing) => (asked.push(closing.toSorted().join(",")), true),
    close_ended: async () => undefined,
  });
  const other = held_close();
  const first = before_close(1, [2], other.run);
  reads.shift()!();
  await later_turns();
  const second = before_close(1, [1], async (outcome) => outcome);
  other.resolve();
  await first;
  reads.shift()!();
  assert.equal(await second, "ends_workspace");
  assert.deepEqual(asked, ["1,2"]);
});

test("a close of a hidden tab that begins during the read of the tabs counts, so its workspace is not the one shown next", async () => {
  const tabs = [tab(1, { active: true }), hidden(2), hidden(3)];
  let answer_first_read = () => {};
  const first_read = new Promise<void>((resolve) => (answer_first_read = resolve));
  let reads = 0;
  const asked: string[] = [];
  const { before_close } = create_last_tab({
    tabs_of: async () => {
      reads += 1;
      if (reads === 1) await first_read;
      return tabs;
    },
    show_another: async (_window_id, closing) => (asked.push(closing.toSorted().join(",")), true),
    close_ended: async () => undefined,
  });
  const last_shown = before_close(1, [1], async (outcome) => outcome);
  const other = held_close();
  const waiting = before_close(1, [3], other.run);
  answer_first_read();
  assert.equal(await last_shown, "ends_workspace");
  assert.deepEqual(asked, ["1,3", "1,3"], "the close of 3 asks too, as tab 1 is closing");
  other.resolve();
  await waiting;
});
