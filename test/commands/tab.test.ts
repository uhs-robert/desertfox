import assert from "node:assert/strict";
import { test } from "node:test";
import {
  focus_index_after_close,
  goto_target_index,
  make_tab_handlers,
  pick_tab,
  next_audible_index,
  side_tab_ids,
  wrap_index,
  type TabDeps,
  type TabInfo,
} from "../../src/commands/tab.ts";
import { create_last_tab } from "../../src/background/last_tab.ts";
import { apply_count } from "../../src/background/count.ts";
import { held_close } from "../support/held_close.ts";
import { create_model_client } from "../../src/shared/completion/model_client.ts";
import { listed_tabs } from "../../src/shared/completion/tab_rows.ts";
import type { TabRow } from "../../src/shared/messages/ports.ts";
import { check_args } from "../../src/shared/registry/check_args.ts";
import { registry } from "../../src/shared/registry/builtin.ts";
import type { ListedTab } from "../../src/shared/completion/tab_rows.ts";
import type { CommandContext } from "../../src/shared/command.ts";

function make_tabs(count: number, overrides: Partial<TabInfo>[] = []): TabInfo[] {
  return Array.from({ length: count }, (_, index) => ({
    id: 100 + index,
    index,
    pinned: false,
    hidden: false,
    split_id: -1,
    // Every fixture tab counts as active unless a test says otherwise, so the focus rules apply to whichever tab a test closes.
    active: true,
    audible: false,
    muted: false,
    url: `https://site${index}.test/`,
    cookie_store_id: "firefox-default",
    ...overrides[index],
  }));
}

function make_fake(tabs: TabInfo[], containers: Record<string, string> = {}, has_other_workspace = true, collapsed_groups: number[] = []) {
  const log: string[] = [];
  // The tab ids of each close that `u` reopens whole.
  const batches: number[][] = [];
  const last_tab = create_last_tab({ tabs_of: async () => tabs, show_another: async (id, closing) => (log.push(`show another in ${id} for ${closing.join(",")}`), has_other_workspace), close_ended: async () => undefined });
  const deps: TabDeps = {
    tabs_in_window: async () => tabs,
    activate: async (id) => void log.push(`activate ${id}`),
    set_pinned: async (id, pinned) => void log.push(`pin ${id} ${pinned}`),
    set_muted: async (id, muted) => void log.push(`mute ${id} ${muted}`),
    move: async (id, index) => void log.push(`move ${id} ${index}`),
    duplicate: async (id) => void log.push(`dup ${id}`),
    remove: async (ids) => void log.push(`remove ${ids.join(",")}`),
    detach_to_new_window: async (id) => void log.push(`detach ${id}`),
    open_tab: async (open) => (log.push(`open ${open.url} ${open.index} ${open.cookie_store_id} ${open.pinned}`), 900),
    join_group: async (id, group) => void log.push(`join ${id} ${group}`),
    restore_last_close: async () => {
      log.push("restore last close");
      return true;
    },
    restore_tabs: async (count) => (log.push(`restore ${count} tabs`), count),
    // Closes every shown tab of the window, as a redo of a `u` that reopened all of them does.
    redo_close: async (count, close_in_window) => (log.push(`redo ${count}`), await close_in_window(1, tabs.filter((tab) => !tab.hidden).map((tab) => tab.id)), 1),
    record_batch: async (ids, close) => (batches.push([...ids]), close()),
    find_container_store_id: async (name) => containers[name],
    listed_tabs: async () => [],
    focus_window: async (id) => void log.push(`focus ${id}`),
    tab_place: async () => undefined,
    collapsed_group_ids: async () => collapsed_groups,
    last_used_tab_of: async () => undefined,
    discard: {} as TabDeps["discard"],
    toast: async () => {},
    ...last_tab,
  };
  return { handlers: make_tab_handlers(deps), log, deps, batches };
}

const ctx_at = (tab_id: number): CommandContext => ({ tab_id, window_id: 1, frame_id: 0, mode: "normal" });

test("wrap_index wraps both ways", () => {
  assert.equal(wrap_index(-1, 4), 3);
  assert.equal(wrap_index(4, 4), 0);
});

test("goto_target_index counts from 1, negatives from the end, and clamps", () => {
  assert.equal(goto_target_index(1, 5), 0);
  assert.equal(goto_target_index(5, 5), 4);
  assert.equal(goto_target_index(9, 5), 4);
  assert.equal(goto_target_index(-1, 5), 4);
  assert.equal(goto_target_index(-2, 5), 3);
  assert.equal(goto_target_index(-9, 5), 0);
});

test("tab.goto with index 0 goes to the next tab, wrapping", async () => {
  const { handlers, log } = make_fake(make_tabs(3));
  await handlers.goto(ctx_at(102), { index: 0 });
  assert.deepEqual(log, ["activate 100"]);
});

test("tab.goto with an index picks that tab", async () => {
  const { handlers, log } = make_fake(make_tabs(4));
  await handlers.goto(ctx_at(100), { index: -1 });
  assert.deepEqual(log, ["activate 103"]);
});

test("next and prev wrap", async () => {
  const { handlers, log } = make_fake(make_tabs(3));
  await handlers.next(ctx_at(102));
  await handlers.prev(ctx_at(100));
  assert.deepEqual(log, ["activate 100", "activate 102"]);
});

test("next and prev step over a hidden neighbour", async () => {
  const { handlers, log } = make_fake(make_tabs(4, [{}, {}, { hidden: true, active: false }]));
  await handlers.next(ctx_at(101));
  await handlers.prev(ctx_at(103));
  assert.deepEqual(log, ["activate 103", "activate 101"]);
});

test("next and prev wrap past hidden tabs at the ends", async () => {
  const { handlers, log } = make_fake(make_tabs(4, [{ hidden: true, active: false }, {}, {}, { hidden: true, active: false }]));
  await handlers.next(ctx_at(102));
  await handlers.prev(ctx_at(101));
  assert.deepEqual(log, ["activate 101", "activate 102"]);
});

test("tab.goto counts visible tabs only", async () => {
  const { handlers, log } = make_fake(make_tabs(5, [{ hidden: true, active: false }, {}, { hidden: true, active: false }, {}, { hidden: true, active: false }]));
  await handlers.goto(ctx_at(101), { index: 1 });
  await handlers.goto(ctx_at(101), { index: 2 });
  await handlers.goto(ctx_at(101), { index: -1 });
  await handlers.goto(ctx_at(101), { index: 0 });
  assert.deepEqual(log, ["activate 101", "activate 103", "activate 103", "activate 103"]);
});

test("the active tab stays in the list when it is flagged hidden", async () => {
  const { handlers, log } = make_fake(make_tabs(3, [{ hidden: true, active: false }, { hidden: true }, { hidden: true, active: false }]));
  await handlers.next(ctx_at(101));
  assert.deepEqual(log, ["activate 101"]);
});

test("next, prev and goto with only the active tab visible activate that tab", async () => {
  const { handlers, log } = make_fake(make_tabs(3, [{ hidden: true, active: false }, {}, { hidden: true, active: false }]));
  await handlers.next(ctx_at(101));
  await handlers.prev(ctx_at(101));
  await handlers.goto(ctx_at(101), { index: -1 });
  assert.deepEqual(log, ["activate 101", "activate 101", "activate 101"]);
});

test("tab.close moves focus to a visible neighbour, never a hidden one", async () => {
  const { handlers, log } = make_fake(make_tabs(4, [{ active: false }, {}, { hidden: true, active: false }, { active: false }]));
  await handlers.close(ctx_at(101), { side: "none" });
  assert.deepEqual(log, ["activate 103", "remove 101"]);
});

test("tab.close --side site focuses a visible tab and leaves hidden tabs of the site open", async () => {
  const same = "https://same.test/";
  const { handlers, log } = make_fake(make_tabs(5, [{ url: same, active: false }, { url: same }, { url: same, hidden: true, active: false }, { hidden: true, active: false }, { active: false }]));
  await handlers.close(ctx_at(101), { side: "site" });
  assert.deepEqual(log, ["activate 104", "remove 100,101"]);
});

test("tab.close all_before and all_after leave hidden tabs open", async () => {
  const { handlers, log } = make_fake(make_tabs(5, [{ active: false }, { hidden: true, active: false }, {}, { hidden: true, active: false }, { active: false }]));
  await handlers.close(ctx_at(102), { side: "all_before" });
  await handlers.close(ctx_at(102), { side: "all_after" });
  assert.deepEqual(log, ["remove 100", "remove 104"]);
});

test("tab.close on the last shown tab shows another workspace first, so the window stays open", async () => {
  const { handlers, log } = make_fake(make_tabs(3, [{ hidden: true, active: false }, {}, { hidden: true, active: false }]));
  await handlers.close(ctx_at(101), { side: "none" });
  assert.deepEqual(log, ["show another in 1 for 101", "remove 101"]);
});

test("tab.close with side=site that takes every shown tab shows another workspace first, and a close that leaves a shown tab does not", async () => {
  const same = "https://same.test/";
  const { handlers, log } = make_fake(make_tabs(3, [{ url: same, active: false }, { url: same }, { hidden: true, active: false }]));
  await handlers.close(ctx_at(101), { side: "site" });
  assert.deepEqual(log, ["show another in 1 for 100,101", "remove 100,101"]);
  const kept = make_fake(make_tabs(3, [{ active: false }, {}, { hidden: true, active: false }]));
  await kept.handlers.close(ctx_at(101), { side: "none" });
  assert.deepEqual(kept.log, ["activate 100", "remove 101"]);
});

test("a close that ends the workspace answers cancelled, which ends a count, and another close does not", async () => {
  const last = make_fake(make_tabs(2, [{ hidden: true, active: false }]));
  assert.deepEqual(await last.handlers.close(ctx_at(101), { side: "none", count: 5 }), { ok: true, cancelled: true });
  const kept = make_fake(make_tabs(2));
  assert.equal(await kept.handlers.close(ctx_at(100), { side: "none" }), undefined);
  // Only another add-on's hidden tab: no workspace took over, so Firefox closes the window.
  const alone = make_fake(make_tabs(2, [{ hidden: true, active: false }]), {}, false);
  assert.equal(await alone.handlers.close(ctx_at(101), { side: "none" }), undefined);
});

test("closing the last unpinned shown tab ends the workspace and a count, although a pinned tab stays shown", async () => {
  const { handlers, log } = make_fake(make_tabs(3, [{ pinned: true, active: false }, {}, { hidden: true, active: false }]));
  assert.deepEqual(await handlers.close(ctx_at(101), { side: "none", count: 3 }), { ok: true, cancelled: true });
  assert.deepEqual(log, ["activate 100", "show another in 1 for 101", "remove 101"]);
});

test("tab.close with a count closes this tab and the next ones in one call that records one batch", async () => {
  const { handlers, log, batches } = make_fake(make_tabs(6, [{ active: false }, {}, { active: false }, { active: false }, { active: false }, { active: false }]));
  await handlers.close(ctx_at(101), { side: "none", count: 3 });
  assert.deepEqual(log, ["activate 104", "remove 101,102,103"]);
  assert.deepEqual(batches, [[101, 102, 103]]);
});

test("tab.close with a count near the end of the strip takes tabs to the left until the count closes", async () => {
  const { handlers, log, batches } = make_fake(make_tabs(5, [{ active: false }, { active: false }, { active: false }, {}, { active: false }]));
  await handlers.close(ctx_at(103), { side: "none", count: 4 });
  assert.deepEqual(log, ["activate 100", "remove 101,102,103,104"]);
  assert.deepEqual(batches, [[101, 102, 103, 104]]);
});

test("tab.close with the site side ignores a count", async () => {
  const same = "https://same.test/";
  const { handlers, log } = make_fake(make_tabs(4, [{ url: same, active: false }, { url: same }, { active: false }, { active: false }]));
  await handlers.close(ctx_at(101), { side: "site", count: 3 });
  assert.deepEqual(log, ["activate 102", "remove 100,101"]);
});

test("a count prefix on tab.close passes the argument check for every side, as a key press sends it", () => {
  const close = registry.get("tab.close")!;
  for (const side of ["none", "focus_previous", "all_before", "all_after", "others", "site"]) {
    const counted = apply_count(close, { id: "tab.close", args: { side }, count: 3 });
    const checked = check_args(close, counted.args);
    assert.equal(checked.ok, true, `side ${side}`);
  }
});

test("tab.close with a count and focus_previous closes this tab and the ones before it in one batch and focuses the one before the run", async () => {
  const { handlers, log, batches } = make_fake(make_tabs(6, [{ active: false }, { active: false }, { active: false }, {}, { active: false }, { active: false }]));
  await handlers.close(ctx_at(103), { side: "focus_previous", count: 3 });
  assert.deepEqual(log, ["activate 100", "remove 101,102,103"]);
  assert.deepEqual(batches, [[101, 102, 103]]);
});

test("tab.close with a count and focus_previous near the start takes tabs to the right and focuses the first one kept", async () => {
  const { handlers, log } = make_fake(make_tabs(5, [{ active: false }, {}, { active: false }, { active: false }, { active: false }]));
  await handlers.close(ctx_at(101), { side: "focus_previous", count: 3 });
  assert.deepEqual(log, ["activate 103", "remove 100,101,102"]);
});

test("tab.close with a count that runs out to the left leaves pinned tabs open and focuses the tab before the run", async () => {
  const { handlers, log } = make_fake(make_tabs(5, [{ pinned: true, active: false }, { active: false }, { active: false }, {}, { active: false }]));
  await handlers.close(ctx_at(103), { side: "none", count: 5 });
  assert.deepEqual(log, ["activate 100", "remove 101,102,103,104"]);
});

test("tab.close with a count on a split pair closes the partner as the next tab, then the tabs after the pair", async () => {
  const pair = { split_id: 7 };
  const first = make_fake(make_tabs(5, [{ active: false }, { ...pair }, { ...pair, active: false }, { active: false }, { active: false }]));
  await first.handlers.close(ctx_at(101), { side: "none", count: 3 });
  assert.deepEqual(first.log, ["activate 104", "remove 101,102,103"]);
  const second = make_fake(make_tabs(5, [{ active: false }, { ...pair, active: false }, { ...pair }, { active: false }, { active: false }]));
  await second.handlers.close(ctx_at(102), { side: "none", count: 3 });
  assert.deepEqual(second.log, ["activate 104", "remove 101,102,103"]);
});

test("tab.close of a tab whose close is under way does nothing and leaves the focus, and the tab closes again once that close ended", async () => {
  const { handlers, log, deps } = make_fake(make_tabs(3));
  const other = held_close();
  const waiting = deps.before_close(1, [101], other.run);
  assert.equal(await handlers.close(ctx_at(101), { side: "none" }), undefined);
  assert.deepEqual(log, []);
  await handlers.close(ctx_at(102), { side: "all_before" });
  assert.deepEqual(log, ["remove 100"], "the rest closes");
  other.resolve();
  await waiting;
  await handlers.close(ctx_at(101), { side: "none" });
  assert.deepEqual(log, ["remove 100", "activate 102", "remove 101"]);
});

test("tab.close of the only tab, with no hidden tab, shows nothing and closes", async () => {
  const { handlers, log } = make_fake(make_tabs(1));
  await handlers.close(ctx_at(100), { side: "none" });
  assert.deepEqual(log, ["remove 100"]);
});

const move_args = (over: Partial<{ tab: string; offset: number }> = {}) => ({ tab: "", offset: 0, ...over });

test("tab.move --offset clamps at both ends", async () => {
  const { handlers, log } = make_fake(make_tabs(4));
  await handlers.move(ctx_at(102), move_args({ offset: 5 }));
  await handlers.move(ctx_at(101), move_args({ offset: -5 }));
  await handlers.move(ctx_at(101), move_args({ offset: 1 }));
  assert.deepEqual(log, ["move 102 3", "move 101 0", "move 101 2"]);
});

test("tab.move with a place number takes that place, negative counts from the end, out of range clamps", async () => {
  const { handlers, log } = make_fake(make_tabs(4));
  await handlers.move(ctx_at(100), move_args({ tab: "3" }));
  await handlers.move(ctx_at(100), move_args({ tab: "-1" }));
  await handlers.move(ctx_at(103), move_args({ tab: "-2" }));
  await handlers.move(ctx_at(100), move_args({ tab: "9" }));
  await handlers.move(ctx_at(103), move_args({ tab: "-9" }));
  assert.deepEqual(log, ["move 100 2", "move 100 3", "move 103 2", "move 100 3", "move 103 0"]);
});

// Six tabs by default, the second and third split: Firefox moves the pair as one unit, so these moves never touch one tab of it.
const split_strip = (count = 6, start = 1) => make_tabs(count, Array.from({ length: count }, (_, index) => (index === start || index === start + 1 ? { split_id: 7 } : {})));

test("tab.move of a split tab moves the pair by its first tab, whichever tab the key came from", async () => {
  const { handlers, log } = make_fake(split_strip());
  await handlers.move(ctx_at(102), move_args({ offset: -1 }));
  await handlers.move(ctx_at(101), move_args({ tab: "4" }));
  assert.deepEqual(log, ["move 101 0", "move 101 3"]);
});

test("tab.move one step right of a split tab moves the tab after the pair over it, because a move onto the partner swaps", async () => {
  const { handlers, log } = make_fake(split_strip());
  await handlers.move(ctx_at(101), move_args({ offset: 1 }));
  assert.deepEqual(log, ["move 103 1"]);
});

test("tab.move one step left of the tab after a pair aims at the pair's second place, which Firefox reads as in front of the pair", async () => {
  const { handlers, log } = make_fake(split_strip());
  await handlers.move(ctx_at(103), move_args({ offset: -1 }));
  assert.deepEqual(log, ["move 103 2"]);
});

test("closing the active second pane gives the focus to the other pane even when a tab follows the pair", async () => {
  const { handlers, log } = make_fake(split_strip());
  await handlers.close(ctx_at(102), { side: "none" });
  await handlers.close(ctx_at(101), { side: "focus_previous" });
  assert.deepEqual(log, ["activate 101", "remove 102", "activate 102", "remove 101"]);
});

test("tab.move of a split tab stops with the whole pair inside the strip and does nothing at its own place", async () => {
  const { handlers, log } = make_fake(split_strip());
  await handlers.move(ctx_at(101), move_args({ offset: 9 }));
  await handlers.move(ctx_at(101), move_args({ offset: 0 }));
  await handlers.move(ctx_at(102), move_args({ offset: -9 }));
  assert.deepEqual(log, ["move 101 4", "move 101 0"]);
  const at_end = make_fake(split_strip(6, 4));
  await at_end.handlers.move(ctx_at(104), move_args({ offset: 1 }));
  assert.deepEqual(at_end.log, []);
});

test("tab.move with a tab name takes the picked tab's place", async () => {
  const { handlers, log, deps } = make_fake(make_tabs(4));
  deps.listed_tabs = async () => [listed(100, 1, "Mail"), listed(101, 2, "GitHub"), listed(103, 4, "Docs")];
  await handlers.move(ctx_at(100), move_args({ tab: "github" }));
  await handlers.move(ctx_at(103), move_args({ tab: "2 GitHub" }));
  await handlers.move(ctx_at(102), move_args({ tab: "docs" }));
  assert.deepEqual(log, ["move 100 1", "move 103 1", "move 102 3"]);
});

test("tab.move keeps each tab on its own side of the pinned boundary", async () => {
  const { handlers, log, deps } = make_fake(make_tabs(5, [{ pinned: true }, { pinned: true }]));
  deps.listed_tabs = async () => [listed(100, 1, "Pinned")];
  await handlers.move(ctx_at(103), move_args({ tab: "1" }));
  await handlers.move(ctx_at(103), move_args({ tab: "pinned" }));
  await handlers.move(ctx_at(103), move_args({ offset: -9 }));
  await handlers.move(ctx_at(100), move_args({ tab: "-1" }));
  await handlers.move(ctx_at(100), move_args({ offset: 9 }));
  assert.deepEqual(log, ["move 103 2", "move 103 2", "move 103 2", "move 100 1", "move 100 1"]);
});

test("tab.move onto the current tab keeps its place", async () => {
  const { handlers, log, deps } = make_fake(make_tabs(3));
  deps.listed_tabs = async () => [listed(101, 2, "GitHub")];
  await handlers.move(ctx_at(101), move_args({ tab: "github" }));
  assert.deepEqual(log, ["move 101 1"]);
});

test("tab.move refuses a picked tab in another window", async () => {
  const { handlers, log, deps } = make_fake(make_tabs(3));
  deps.listed_tabs = async () => [{ ...listed(200, 1, "Elsewhere"), window_id: 2 }];
  await assert.rejects(handlers.move(ctx_at(100), move_args({ tab: "elsewhere" })), /another window/);
  assert.deepEqual(log, []);
});

test("tab.move with a tab and an offset uses the tab", async () => {
  const { handlers, log } = make_fake(make_tabs(4));
  await handlers.move(ctx_at(100), move_args({ tab: "4", offset: 1 }));
  assert.deepEqual(log, ["move 100 3"]);
});

test("focus after close follows the direction and falls back at the edges", () => {
  assert.equal(focus_index_after_close(2, 5, "next"), 3);
  assert.equal(focus_index_after_close(2, 5, "previous"), 1);
  assert.equal(focus_index_after_close(0, 5, "previous"), 1);
  assert.equal(focus_index_after_close(4, 5, "next"), 3);
  assert.equal(focus_index_after_close(0, 1, "previous"), undefined);
});

test("tab.close side=focus_previous activates the previous tab, then closes", async () => {
  const { handlers, log } = make_fake(make_tabs(3));
  await handlers.close(ctx_at(101), { side: "focus_previous" });
  assert.deepEqual(log, ["activate 100", "remove 101"]);
});

test("tab.close on a tab that is no longer active removes it without moving focus", async () => {
  const { handlers, log } = make_fake(make_tabs(3, [{}, { active: false }]));
  await handlers.close(ctx_at(101), { side: "focus_previous" });
  await handlers.close(ctx_at(101), { side: "site" });
  assert.deepEqual(log, ["remove 101", "remove 101"]);
});

test("tab.close on the last tab closes without activating", async () => {
  const { handlers, log } = make_fake(make_tabs(1));
  await handlers.close(ctx_at(100), { side: "none" });
  assert.deepEqual(log, ["remove 100"]);
});

test("tab.close with all_before or all_after keeps this tab and closes the unpinned ones on that side", async () => {
  const { handlers, log, batches } = make_fake(make_tabs(5, [{ pinned: true }]));
  await handlers.close(ctx_at(102), { side: "all_before" });
  await handlers.close(ctx_at(102), { side: "all_after" });
  assert.deepEqual(log, ["remove 101", "remove 103,104"]);
  assert.deepEqual(batches, [[101], [103, 104]], "each side close is one batch for u");
});

test("tab.close others keeps this tab, pinned, hidden and split-partner tabs, and records one batch", async () => {
  const { handlers, log, batches } = make_fake(make_tabs(7, [{ pinned: true, active: false }, {}, {}, { hidden: true, active: false }, { split_id: 7, active: false }, { split_id: 7 }, {}]));
  await handlers.close(ctx_at(105), { side: "others" });
  assert.deepEqual(log, ["remove 101,102,106"]);
  assert.deepEqual(batches, [[101, 102, 106]], "one batch for u");
});

test("tab.close others closes tabs of other tab groups too", async () => {
  const { handlers, log } = make_fake(make_tabs(3, [{ group_id: 5 }, {}, { group_id: 6 }]));
  await handlers.close(ctx_at(101), { side: "others" });
  assert.deepEqual(log, ["remove 100,102"]);
});

test("tab.close others on a lone tab closes nothing", async () => {
  const { handlers, log, batches } = make_fake(make_tabs(1));
  await handlers.close(ctx_at(100), { side: "others" });
  assert.deepEqual(log, []);
  assert.deepEqual(batches, []);
});

test("tab.undo_close reopens the last close whole, and a count reopens that many single tabs", async () => {
  const { handlers, log, deps } = make_fake(make_tabs(2));
  await handlers.undo_close(ctx_at(100), { count: 0 });
  await handlers.undo_close(ctx_at(100), { count: 3 });
  assert.deepEqual(log, ["restore last close", "restore 3 tabs"]);
  deps.tab_place = async () => ({ window_id: 1, incognito: true });
  await handlers.undo_close(ctx_at(100), { count: 0 });
  assert.deepEqual(log.at(-1), "restore 1 tabs", "a private window reopens one tab, as it records no batch");
});

test("tab.redo_close passes its count and closes through the last shown tab rule", async () => {
  const { handlers, log, deps } = make_fake(make_tabs(3, [{}, {}, { hidden: true, active: false }]));
  await handlers.redo_close(ctx_at(100), { count: 0 });
  assert.deepEqual(log, ["redo 0", "show another in 1 for 100,101", "remove 100,101"], "a redo of every shown tab shows another workspace first");
  await handlers.redo_close(ctx_at(100), { count: 3 });
  assert.equal(log.at(-3), "redo 3");
  deps.redo_close = async () => 0;
  await assert.rejects(handlers.redo_close(ctx_at(100), { count: 0 }), /nothing to redo/);
  deps.tab_place = async () => ({ window_id: 1, incognito: true });
  await assert.rejects(handlers.redo_close(ctx_at(100), { count: 0 }), /private window keeps no redo/);
  assert.equal(registry.get("tab.redo_close")?.repeatable, false, "a replay could close tabs an older u reopened");
});

test("tab.redo_close moves the focus off the active tab it closes, as dd does", async () => {
  const { handlers, log, deps } = make_fake(make_tabs(3, [{ active: false }, { active: true }, { active: false }]));
  deps.redo_close = async (_count, close_in_window) => (await close_in_window(1, [101]), 1);
  await handlers.redo_close(ctx_at(100), { count: 0 });
  assert.deepEqual(log, ["activate 102", "remove 101"]);
});

test("side_tab_ids skips pinned tabs and the current tab", () => {
  const tabs = make_tabs(5, [{ pinned: true }]);
  assert.deepEqual(side_tab_ids(tabs, 2, "before"), [101]);
  assert.deepEqual(side_tab_ids(tabs, 2, "after"), [103, 104]);
});

test("next_audible_index wraps, and is undefined when nothing plays", () => {
  const tabs = make_tabs(4, [{ audible: true }]);
  assert.equal(next_audible_index(tabs, 2), 0);
  assert.equal(next_audible_index(make_tabs(3), 1), undefined);
});

test("tab.detach refuses for the only tab", async () => {
  const { handlers } = make_fake(make_tabs(1));
  await assert.rejects(handlers.detach(ctx_at(100)), /only tab/);
});

test("pin and mute toggle from the current state", async () => {
  const { handlers, log } = make_fake(make_tabs(2, [{ pinned: true }, { muted: false }]));
  await handlers.pin(ctx_at(100));
  await handlers.mute(ctx_at(101));
  assert.deepEqual(log, ["pin 100 false", "mute 101 true"]);
});

test("reopen_in_container opens at the same index, then closes the old tab", async () => {
  const { handlers, log } = make_fake(make_tabs(3), { Family: "container-1" });
  await handlers.reopen_in_container(ctx_at(101), { container: "Family" });
  assert.deepEqual(log, ["open https://site1.test/ 1 container-1 false", "remove 101"]);
});

test("reopen_in_container skips a tab already in the container, with no notice", async () => {
  const { handlers, log } = make_fake(make_tabs(2, [{}, { cookie_store_id: "container-1" }]), { Family: "container-1" });
  await handlers.reopen_in_container(ctx_at(101), { container: "Family" });
  assert.deepEqual(log, []);
});

test("reopen_in_container rejoins the group of its tab before the old tab closes", async () => {
  const { handlers, log } = make_fake(make_tabs(3, [{}, { group_id: 5 }]), { Family: "container-1" });
  await handlers.reopen_in_container(ctx_at(101), { container: "Family" });
  assert.deepEqual(log, ["open https://site1.test/ 1 container-1 false", "join 900 5", "remove 101"]);
});

test("reopen_in_container default means no container", async () => {
  const { handlers, log } = make_fake(make_tabs(2, [{ cookie_store_id: "container-1" }]));
  await handlers.reopen_in_container(ctx_at(100), { container: "default" });
  assert.equal(log[0], "open https://site0.test/ 0 firefox-default false");
});

test("reopen_in_container refuses an unknown container and keeps the tab", async () => {
  const { handlers, log } = make_fake(make_tabs(2));
  await assert.rejects(handlers.reopen_in_container(ctx_at(100), { container: "Nope" }), /Nope/);
  assert.deepEqual(log, []);
});

test("a missing active tab refuses", async () => {
  const { handlers } = make_fake(make_tabs(2));
  await assert.rejects(handlers.next({ tab_id: undefined, window_id: 1, frame_id: 0, mode: "normal" }), /No tab/);
});

const listed = (id: number, number: number, title: string, window_id = 1, url = `https://t${id}.test/`): ListedTab => ({ id, number, title, url, window_id });
const LISTED = [listed(11, 1, "Mail"), listed(12, 2, "GitHub"), listed(13, 3, "GitHub Gist"), listed(14, 4, "Docs")];

test("pick_tab takes the tab at the number in the tab bar", () => {
  assert.equal(pick_tab(LISTED, "3 GitHub Gist", 1).id, 13);
  assert.equal(pick_tab(LISTED, "3", 1).id, 13);
});

test("the number wins when the title changed since the pick", () => {
  assert.equal(pick_tab(LISTED, "4 GitHub", 1).id, 14);
});

test("a number with no tab there falls back to the text", () => {
  assert.equal(pick_tab([listed(1, 1, "2024 plans")], "2024 plans", 1).id, 1);
});

test("a bare number with no tab at that place is refused, not matched against titles and addresses", () => {
  const five = [1, 2, 3, 4, 5].map((number) => listed(number, number, `Page 9 of ${number}`, 1, `https://site9.test/${number}`));
  assert.throws(() => pick_tab(five, "9", 1), /no tab at place 9/);
});

test("pick_tab takes the best match on title and address", () => {
  assert.equal(pick_tab(LISTED, "mail", 1).id, 11);
  assert.equal(pick_tab(LISTED, "t14", 1).id, 14);
});

test("an equal tie is refused with both tabs named, and a number settles it", () => {
  const twins = [listed(1, 1, "News"), listed(2, 5, "News")];
  assert.throws(() => pick_tab(twins, "news", 1), /"1 News" and "5 News" equally, use a number/);
  assert.equal(pick_tab(twins, "5 News", 1).id, 2);
});

test("no match is an error", () => {
  assert.throws(() => pick_tab(LISTED, "zzzz", 1), /no tab matches "zzzz"/);
});

test("with several windows listed the title picks among tabs at one number, else the line's window", () => {
  const windows = [listed(1, 2, "Home", 1), listed(2, 2, "Work", 2), listed(3, 2, "Plans", 3)];
  assert.equal(pick_tab(windows, "2 Work", 1).id, 2);
  assert.equal(pick_tab(windows, "2 gone", 1).id, 1);
  assert.throws(() => pick_tab(windows, "2 gone", 9), /tab 2 exists in several windows: "Home" and "Work" and "Plans"/);
});

test("tab.switch activates the picked tab, and focuses its window only when it is another one", async () => {
  const { handlers, log, set_listed } = make_switch_fake();
  await handlers.switch(ctx_at(11), { tab: "2 GitHub" });
  assert.deepEqual(log, ["activate 12"]);
  log.length = 0;
  set_listed([listed(21, 1, "Elsewhere", 2)]);
  await handlers.switch(ctx_at(11), { tab: "elsewhere" });
  assert.deepEqual(log, ["activate 21", "focus 2"]);
});

test("tab.switch with a tie changes nothing", async () => {
  const { handlers, log, set_listed } = make_switch_fake();
  set_listed([listed(1, 1, "News"), listed(2, 2, "News")]);
  await assert.rejects(handlers.switch(ctx_at(1), { tab: "news" }), /equally/);
  assert.deepEqual(log, []);
});

function make_switch_fake() {
  let tabs = LISTED;
  const fake = make_fake([]);
  const deps: TabDeps = { ...fake.deps, listed_tabs: async () => tabs };
  return { handlers: make_tab_handlers(deps), log: fake.log, set_listed: (next: ListedTab[]) => void (tabs = next) };
}

// The unload and load commands over a fake `set_unloaded`: the log shows which ids reach it and with what option.
function make_unload(tabs: TabInfo[], listed_tabs: ListedTab[] = []) {
  const { deps, log } = make_fake(tabs);
  const toast_tabs: (number | undefined)[] = [];
  const states = new Map(tabs.map((tab) => [tab.id, { discarded: false, active: tab.id === 100 }]));
  deps.listed_tabs = async () => listed_tabs;
  deps.toast = async (ctx, kind, message) => void (log.push(`toast ${kind} ${message}`), toast_tabs.push(ctx.tab_id));
  deps.discard = {
    read_tab: async (id) => {
      const tab = tabs.find((candidate) => candidate.id === id);
      return tab && { id, window_id: 1, index: tab.index, audible: tab.audible, ...states.get(id)! };
    },
    tabs_in_window: async () => tabs.map((tab) => ({ id: tab.id, window_id: 1, index: tab.index, audible: tab.audible, ...states.get(tab.id)! })),
    alternate_of: async () => undefined,
    collapsed_group_ids: async () => new Set<number>(),
    activate: async (id) => {
      log.push(`activate ${id}`);
      for (const [other, state] of states) state.active = other === id;
    },
    discard: async (id) => {
      log.push(`discard ${id}`);
      if (!states.get(id)!.active) states.get(id)!.discarded = true;
    },
    reload: async (id) => {
      log.push(`reload ${id}`);
      states.get(id)!.discarded = false;
    },
  };
  return { handlers: make_tab_handlers(deps), log, states, toast_tabs, deps };
}
const unload_args = (over: Partial<{ tab: string; side: "none" | "all_before" | "all_after" | "site"; count: number }> = {}) => ({ tab: "", side: "none" as const, count: 1, ...over });

test("tab.unload on the current tab switches to a loaded tab first, then discards, and reports", async () => {
  const { handlers, log } = make_unload(make_tabs(3));
  await handlers.unload(ctx_at(100), unload_args());
  assert.deepEqual(log, ["activate 101", "discard 100", "toast success unloaded 1 tab"]);
});

test("tab.unload by number or title unloads that tab and leaves focus alone", async () => {
  const listed_tabs = [listed(100, 1, "Mail"), listed(101, 2, "GitHub"), listed(102, 3, "Docs")];
  const { handlers, log } = make_unload(make_tabs(3), listed_tabs);
  await handlers.unload(ctx_at(100), unload_args({ tab: "3" }));
  await handlers.unload(ctx_at(100), unload_args({ tab: "github" }));
  assert.deepEqual(log, ["discard 102", "toast success unloaded 1 tab", "discard 101", "toast success unloaded 1 tab"]);
});

test("tab.unload refuses a tied title and refuses when nothing changed", async () => {
  const twins = [listed(100, 1, "News"), listed(101, 2, "News")];
  const { handlers } = make_unload(make_tabs(2), twins);
  await assert.rejects(handlers.unload(ctx_at(100), unload_args({ tab: "news" })), /equally/);
  const { handlers: audible } = make_unload(make_tabs(2, [{}, { audible: true }]), [listed(101, 2, "Music")]);
  await assert.rejects(audible.unload(ctx_at(100), unload_args({ tab: "2" })), /skipped 1 \(audible\)/);
});

test("tab.unload with all_after skips pinned and audible tabs and keeps the subject", async () => {
  const { handlers, log } = make_unload(make_tabs(5, [{}, {}, {}, { pinned: true }, { audible: true }]));
  await handlers.unload(ctx_at(100), unload_args({ side: "all_after" }));
  assert.deepEqual(log, ["discard 101", "discard 102", "toast warning unloaded 2 tabs, skipped 1 (audible)"]);
});

test("tab.unload with all_before from a later tab skips pinned tabs and switches off the current tab when it is in range", async () => {
  const { handlers, log } = make_unload(make_tabs(4, [{}, { pinned: true }, {}, {}]), [listed(103, 4, "Last")]);
  await handlers.unload(ctx_at(100), unload_args({ tab: "4", side: "all_before" }));
  assert.deepEqual(log, ["activate 101", "discard 100", "discard 102", "toast success unloaded 2 tabs"]);
});

test("tab.unload with count 3 unloads the subject and the two after it, skipping a pinned neighbor", async () => {
  const { handlers, log } = make_unload(make_tabs(5, [{}, { pinned: true }, {}, {}, {}]), [listed(100, 1, "A")]);
  await handlers.unload(ctx_at(100), unload_args({ tab: "1", count: 3 }));
  assert.deepEqual(log, ["activate 101", "discard 100", "discard 102", "toast success unloaded 2 tabs"]);
});

test("a named pinned tab unloads", async () => {
  const { handlers, log } = make_unload(make_tabs(3, [{}, { pinned: true }]), [listed(101, 2, "Pinned")]);
  await handlers.unload(ctx_at(100), unload_args({ tab: "2" }));
  assert.deepEqual(log, ["discard 101", "toast success unloaded 1 tab"]);
});

test("a partial result shows as a warning with the reasons", async () => {
  const { handlers, log } = make_unload(make_tabs(4, [{}, {}, { audible: true }, {}]));
  await handlers.unload(ctx_at(100), unload_args({ side: "all_after" }));
  assert.equal(log.at(-1), "toast warning unloaded 2 tabs, skipped 1 (audible)");
});

test("tab.load loads the named tab in place, and on a loaded current tab it refuses", async () => {
  const { handlers, log, states } = make_unload(make_tabs(3), [listed(102, 3, "Docs")]);
  states.get(102)!.discarded = true;
  await handlers.load(ctx_at(100), unload_args({ tab: "3" }));
  assert.deepEqual(log, ["reload 102", "toast success loaded 1 tab"]);
  await assert.rejects(handlers.load(ctx_at(100), unload_args()), /already loaded/);
});

test("tab.load with a side loads the unpinned unloaded tabs on that side and reports the loaded ones as skipped", async () => {
  const { handlers, log, states } = make_unload(make_tabs(4, [{}, {}, {}, { pinned: true }]));
  states.get(101)!.discarded = true;
  states.get(103)!.discarded = true;
  await handlers.load(ctx_at(100), unload_args({ side: "all_after" }));
  assert.deepEqual(log, ["reload 101", "toast warning loaded 1 tab, skipped 1 (already loaded)"]);
});

test("the result toast goes to the tab that is active after the switch, not the unloaded one", async () => {
  const { handlers, toast_tabs } = make_unload(make_tabs(3));
  await handlers.unload(ctx_at(100), unload_args());
  assert.deepEqual(toast_tabs, [101]);
});

test("the schema refuses a count below 1 before any handler runs", () => {
  for (const id of ["tab.unload", "tab.load"]) {
    for (const count of [0, -2]) {
      const result = check_args(registry.get(id)!, { count }, {});
      assert.deepEqual(result, { ok: false, error: `count expects a whole number, 1 or more, got ${count}` });
    }
    assert.equal(check_args(registry.get(id)!, { count: 1 }, {}).ok, true);
  }
});

// Tabs 0 and 1 are on github.com (one with www), 2 is pinned on github.com, 3 is docs.github.com, 4 is elsewhere.
const SITE_TABS = () =>
  make_tabs(5, [
    { url: "https://github.com/a" },
    { url: "https://www.github.com/b" },
    { url: "https://github.com/c", pinned: true },
    { url: "https://docs.github.com/" },
    { url: "https://example.org/" },
  ]);

test("tab.close with site focuses the nearest tab outside the site, then closes the unpinned tabs of the site", async () => {
  const { handlers, log } = make_fake(SITE_TABS());
  await handlers.close(ctx_at(101), { side: "site" });
  assert.deepEqual(log, ["activate 103", "remove 100,101"]);
});

test("tab.close with site on a pinned tab still closes that tab and keeps its pinned neighbors", async () => {
  const { handlers, log } = make_fake(SITE_TABS());
  await handlers.close(ctx_at(102), { side: "site" });
  assert.deepEqual(log, ["activate 103", "remove 100,101,102"]);
});

test("tab.close with site on a lone tab behaves like closing one tab", async () => {
  const { handlers, log } = make_fake(SITE_TABS());
  await handlers.close(ctx_at(104), { side: "site" });
  assert.deepEqual(log, ["activate 103", "remove 104"]);
});

test("tab.unload with site unloads the tab and the unpinned tabs of its site, skipping audible ones", async () => {
  const tabs = SITE_TABS();
  tabs[1] = { ...tabs[1]!, audible: true };
  const { handlers, log } = make_unload(tabs);
  await handlers.unload(ctx_at(100), unload_args({ side: "site" }));
  assert.deepEqual(log, ["activate 101", "discard 100", "toast warning unloaded 1 tab, skipped 1 (audible)"]);
});

test("tab.load with site loads every unloaded tab of the site", async () => {
  const { handlers, log, states } = make_unload(SITE_TABS());
  states.get(100)!.discarded = true;
  states.get(101)!.discarded = true;
  await handlers.load(ctx_at(100), unload_args({ side: "site" }));
  assert.deepEqual(log, ["reload 100", "reload 101", "toast success loaded 2 tabs"]);
});

test("a count is invalid with side=site for tab.unload and tab.load, and site is a valid side everywhere", () => {
  for (const id of ["tab.unload", "tab.load"]) {
    assert.equal(check_args(registry.get(id)!, { side: "site", count: 2 }, {}).ok, false);
    assert.equal(check_args(registry.get(id)!, { side: "site" }, {}).ok, true);
  }
  assert.equal(check_args(registry.get("tab.close")!, { side: "site" }, {}).ok, true);
});

test("tab.unload with site and a named tab in another window selects the site in the line's window", async () => {
  const line_tabs = SITE_TABS();
  const other_tab: TabInfo = { ...make_tabs(1)[0]!, id: 200, url: "https://github.com/z" };
  const listed_tabs = [{ ...listed(200, 9, "Other"), window_id: 2 }];
  const { handlers, log, deps } = make_unload(line_tabs, listed_tabs);
  deps.tabs_in_window = async (window_id) => (window_id === 2 ? [other_tab] : line_tabs);
  const read_tab = deps.discard.read_tab;
  deps.discard.read_tab = async (id) => (id === 200 ? { id, window_id: 2, index: 0, active: false, audible: false, discarded: false } : read_tab(id));
  const discard = deps.discard.discard;
  deps.discard.discard = async (id) => (id === 200 ? void log.push("discard 200") : discard(id));
  await handlers.unload(ctx_at(100), unload_args({ tab: "9", side: "site" }));
  assert.deepEqual(log.filter((entry) => entry.startsWith("discard")).sort(), ["discard 100", "discard 101", "discard 200"].sort());
});

test("tab.alternate activates the previous tab of the window", async () => {
  const { handlers, log, deps } = make_fake(make_tabs(3));
  deps.discard = { alternate_of: async (window_id: number) => (window_id === 1 ? 101 : undefined) } as unknown as TabDeps["discard"];
  await handlers.alternate(ctx_at(102));
  assert.deepEqual(log, ["activate 101"]);
});

test("tab.alternate refuses with no previous tab, or one that is gone or current", async () => {
  for (const previous of [undefined, 999, 102]) {
    const { handlers, log, deps } = make_fake(make_tabs(3));
    deps.discard = { alternate_of: async () => previous } as unknown as TabDeps["discard"];
    await assert.rejects(handlers.alternate(ctx_at(102)), /no previous tab/);
    assert.deepEqual(log, []);
  }
});

// Tab 102 in window 1 is current. 201 is in window 2, 301 in private window 3.
const PLACES: Record<number, { window_id: number; incognito: boolean }> = { 102: { window_id: 1, incognito: false }, 101: { window_id: 1, incognito: false }, 201: { window_id: 2, incognito: false }, 301: { window_id: 3, incognito: true } };

function make_any_window(previous: number | undefined) {
  const fake = make_fake(make_tabs(3));
  fake.deps.tab_place = async (id) => PLACES[id];
  fake.deps.last_used_tab_of = async (incognito) => (incognito ? undefined : previous);
  return fake;
}

test("tab.alternate_any_window activates the previous tab and focuses its window", async () => {
  const { handlers, log } = make_any_window(201);
  await handlers.alternate_any_window(ctx_at(102));
  assert.deepEqual(log, ["activate 201", "focus 2"]);
});

test("tab.alternate_any_window leaves focus alone when the previous tab is in this window", async () => {
  const { handlers, log } = make_any_window(101);
  await handlers.alternate_any_window(ctx_at(102));
  assert.deepEqual(log, ["activate 101"]);
});

test("tab.alternate_any_window refuses with no previous tab, a closed one, the current one, or one of the other privacy", async () => {
  for (const previous of [undefined, 999, 102, 301]) {
    const { handlers, log } = make_any_window(previous);
    await assert.rejects(handlers.alternate_any_window(ctx_at(102)), /no previous tab/);
    assert.deepEqual(log, []);
  }
});

test("tab.move N counts the tabs the strip shows and lands on the real index of that place", async () => {
  const tabs = make_tabs(5, [{ active: false }, { active: false, hidden: true }, { active: false, hidden: true }, { active: false }, { active: false }]);
  const { handlers, log } = make_fake(tabs);
  await handlers.move(ctx_at(104), move_args({ tab: "2" }));
  await handlers.move(ctx_at(100), move_args({ tab: "-1" }));
  assert.deepEqual(log, ["move 104 3", "move 100 4"]);
});

// The window [A1, B1 hidden, A2, A3]: the line's list (the tab model) and the background's list (`listed_tabs`) number the same, and a pick resolves to the tab it names.
test("a pick from the line's tab list resolves to its tab when a hidden tab sits before it", () => {
  const titles = ["A1", "B1", "A2", "A3"];
  const row = (index: number, hidden: boolean): TabRow => ({ id: 100 + index, window_id: 1, index, title: titles[index]!, url: `https://t${index}.test/`, favicon_url: "", site: "", pinned: false, muted: false, audible: false, discarded: false, active: index === 0, previous: false, window_number: 1, container: "", container_name: "", container_color: "", container_icon: "", group_id: -1, split_id: -1, hidden });
  const rows = titles.map((_, index) => row(index, index === 1));
  const client = create_model_client({ line_window_id: 1, all_windows: false, request_resync: () => {}, on_change: () => {} });
  client.receive({ type: "snapshot", rev: 0, tabs: rows, groups: [] });
  const line_items = client.items()!;
  assert.deepEqual(line_items.map((item) => `${item.number} ${item.title}`), ["1 A1", "2 A2", "3 A3"]);
  const background_items = listed_tabs(rows.map((r) => ({ id: r.id, index: r.index, windowId: 1, title: r.title, url: r.url, incognito: false, active: r.active, hidden: r.hidden })), { window_id: 1, incognito: false });
  assert.deepEqual(background_items.map((item) => `${item.number} ${item.title}`), ["1 A1", "2 A2", "3 A3"]);
  for (const item of line_items) assert.equal(pick_tab(background_items, `${item.number} ${item.title}`, 1).id, item.id);
});

// A counted tab key goes to its target in one activation. The router runs a `counts_itself` command once and hands it the count in the context.
const counted_ctx = (id: string, ctx: CommandContext, count: number): CommandContext => {
  const command = registry.get(id)!;
  assert.equal(command.counts_itself, true, `${id} takes the whole count`);
  assert.equal(apply_count(command, { id, count }).times, count);
  return { ...ctx, count };
};

test("tab.next and tab.prev with a count activate only the target tab", async () => {
  const { handlers, log } = make_fake(make_tabs(6));
  await handlers.next(counted_ctx("tab.next", ctx_at(100), 3));
  await handlers.prev(counted_ctx("tab.prev", ctx_at(105), 3));
  assert.deepEqual(log, ["activate 103", "activate 102"]);
});

test("a count wraps past the end and equals that many single steps, however large", async () => {
  const strip = make_tabs(5);
  for (const count of [1, 4, 5, 7, 12, 999999]) {
    for (const from of [100, 103]) {
      const counted = make_fake(strip);
      await counted.handlers.next({ ...ctx_at(from), count });
      await counted.handlers.prev({ ...ctx_at(from), count });
      let next_at = from - 100;
      let prev_at = from - 100;
      for (let step = 0; step < Math.min(count, 5 * 3); step++) {
        next_at = wrap_index(next_at + 1, 5);
        prev_at = wrap_index(prev_at - 1, 5);
      }
      // A count over 15 repeats whole turns of the 5 tabs, so the 15 single steps end where the full count does.
      const full_turns = (count - Math.min(count, 15)) % 5;
      assert.deepEqual(counted.log, [`activate ${100 + wrap_index(next_at + full_turns, 5)}`, `activate ${100 + wrap_index(prev_at - full_turns, 5)}`], `count ${count} from ${from}`);
    }
  }
});

test("a counted next and prev skip hidden tabs and stop at pinned ones", async () => {
  const hidden = { hidden: true, active: false };
  const { handlers, log } = make_fake(make_tabs(7, [{ pinned: true, active: false }, {}, hidden, {}, hidden, {}, {}]));
  await handlers.next({ ...ctx_at(101), count: 3 });
  await handlers.next({ ...ctx_at(101), count: 5 });
  await handlers.prev({ ...ctx_at(101), count: 1 });
  await handlers.prev({ ...ctx_at(103), count: 2 });
  assert.deepEqual(log, ["activate 106", "activate 101", "activate 100", "activate 100"]);
});

test("a count of 1 or none is one step as before", async () => {
  const { handlers, log } = make_fake(make_tabs(3));
  await handlers.next(ctx_at(100));
  await handlers.next({ ...ctx_at(100), count: 1 });
  assert.deepEqual(log, ["activate 101", "activate 101"]);
});

// A strip that records its moves and applies them, so a stepping count can be told from a jump by what it reads and writes.
function move_world(tabs: TabInfo[], collapsed_groups: number[] = []) {
  const { deps, log } = make_fake(tabs, {}, true, collapsed_groups);
  let strip = [...tabs];
  let reads = 0;
  const reindex = () => (strip = strip.map((tab, index) => ({ ...tab, index })));
  const world: TabDeps = {
    ...deps,
    tabs_in_window: async () => (reads++, strip),
    move: async (ids, index) => {
      const id = ids[0]!;
      log.push(`move ${id} ${index}`);
      const from = strip.findIndex((tab) => tab.id === id);
      const [moved] = strip.splice(from, 1);
      strip.splice(index, 0, moved!);
      reindex();
    },
  };
  return { handlers: make_tab_handlers(world), deps: world, log, order: () => strip.map((tab) => tab.id), reads: () => reads };
}

test("tab.move with a count and an offset makes one move to the clamped target", async () => {
  const { handlers, log, order } = move_world(make_tabs(8));
  await handlers.move(counted_ctx("tab.move", ctx_at(101), 3), move_args({ offset: 2 }));
  assert.deepEqual(log, ["move 101 7"]);
  assert.deepEqual(order(), [100, 102, 103, 104, 105, 106, 107, 101]);
  const left = move_world(make_tabs(8));
  await left.handlers.move({ ...ctx_at(105), count: 4 }, move_args({ offset: -1 }));
  assert.deepEqual(left.log, ["move 105 1"]);
});

test("a counted tab.move equals that many single moves and clamps at the ends and the pinned edge", async () => {
  const strips = [make_tabs(8), make_tabs(8, [{ pinned: true }, { pinned: true }])];
  for (const strip of strips) {
    for (const offset of [1, -1, 2, -3]) {
      for (const count of [1, 2, 3, 9, 999999]) {
        for (const from of [100, 101, 103, 107]) {
          const counted = move_world(strip.map((tab) => ({ ...tab })));
          await counted.handlers.move({ ...ctx_at(from), count }, move_args({ offset }));
          const single = move_world(strip.map((tab) => ({ ...tab })));
          for (let step = 0; step < Math.min(count, 20); step++) await single.handlers.move(ctx_at(from), move_args({ offset }));
          assert.deepEqual(counted.order(), single.order(), `offset ${offset} count ${count} from ${from}`);
          assert.ok(counted.log.length <= 1, "one move");
        }
      }
    }
  }
});

test("a counted tab.move with a place number moves once", async () => {
  const { handlers, log } = move_world(make_tabs(6));
  await handlers.move({ ...ctx_at(100), count: 3 }, move_args({ tab: "4", offset: 1 }));
  assert.deepEqual(log, ["move 100 3"]);
});

// Each case keeps stepping: one move per offset, with the tabs read again before each.
const stepping_cases: [string, TabInfo[], number, number, number][] = [
  ["the tab sits in a split view", split_strip(6, 0), 100, 1, 2],
  ["another split view lies on the way", make_tabs(6, [{}, {}, { split_id: 9 }, { split_id: 9 }, {}, {}]), 100, 1, 3],
  ["a tab group edge lies on the way", make_tabs(6, [{}, {}, { group_id: 4 }, { group_id: 4 }, {}, {}]), 100, 1, 3],
  ["the tab leaves its own group", make_tabs(6, [{ group_id: 4 }, { group_id: 4 }, {}, {}, {}, {}]), 100, 1, 3],
  ["another split view lies on the way left", make_tabs(6, [{}, {}, { split_id: 9 }, { split_id: 9 }, {}, {}]), 105, -1, 4],
];

for (const [name, strip, from, offset, count] of stepping_cases) {
  test(`a counted tab.move keeps stepping when ${name}`, async () => {
    const counted = move_world(strip.map((tab) => ({ ...tab })));
    await counted.handlers.move({ ...ctx_at(from), count }, move_args({ offset }));
    const single = move_world(strip.map((tab) => ({ ...tab })));
    for (let step = 0; step < count; step++) await single.handlers.move(ctx_at(from), move_args({ offset }));
    assert.deepEqual(counted.order(), single.order());
    assert.deepEqual(counted.log, single.log, "the same moves as that many single moves");
    assert.ok(counted.log.length > 1, "more than one move");
    assert.equal(counted.reads(), count, "the tabs are read once per step, the first read also serving the choice");
  });
}

test("a counted tab.move steps when its own tab group is collapsed and jumps when it is open", async () => {
  const strip = make_tabs(6, [{ group_id: 4 }, { group_id: 4 }, { group_id: 4 }, {}, {}, {}]);
  const collapsed = move_world(strip.map((tab) => ({ ...tab })), [4]);
  await collapsed.handlers.move({ ...ctx_at(100), count: 2 }, move_args({ offset: 1 }));
  assert.equal(collapsed.log.length, 2, "steps while the group is collapsed");
  const open = move_world(strip.map((tab) => ({ ...tab })), []);
  await open.handlers.move({ ...ctx_at(100), count: 2 }, move_args({ offset: 1 }));
  assert.equal(open.log.length, 1, "jumps inside an expanded group");
});

test("a stepping tab.move stops at the first step that moves nothing", async () => {
  const { handlers, log, reads } = move_world(split_strip(6, 4));
  await handlers.move({ ...ctx_at(104), count: 999999 }, move_args({ offset: 1 }));
  assert.deepEqual(log, []);
  assert.ok(reads() <= 3, `read ${reads()} times`);
});

test("a huge count in a stepping tab.move does at most one read and one move per tab, even when Firefox moves nothing", async () => {
  const strip = make_tabs(6, [{}, {}, { group_id: 4 }, { group_id: 4 }, {}, {}]);
  const world = move_world(strip);
  // A move that Firefox leaves undone at a group edge: the log counts it and the strip stays.
  const inert = make_tab_handlers({ ...world.deps, move: async (ids, index) => void world.log.push(`move ${ids[0]} ${index}`) });
  await inert.move({ ...ctx_at(100), count: 999999 }, move_args({ offset: 1 }));
  assert.ok(world.log.length <= strip.length, `${world.log.length} moves`);
  assert.ok(world.reads() <= strip.length, `${world.reads()} reads`);
});

test("a counted tab.move with a hidden tab on the way equals that many single moves, and jumps once", async () => {
  const hidden = { hidden: true, active: false };
  for (const [offset, count, from] of [[1, 3, 100], [2, 2, 100], [-1, 3, 105], [1, 9, 101]] as const) {
    const strip = make_tabs(6, [{}, {}, hidden, {}, hidden, {}]);
    const counted = move_world(strip.map((tab) => ({ ...tab })));
    await counted.handlers.move({ ...ctx_at(from), count }, move_args({ offset }));
    const single = move_world(strip.map((tab) => ({ ...tab })));
    for (let step = 0; step < count; step++) await single.handlers.move(ctx_at(from), move_args({ offset }));
    assert.deepEqual(counted.order(), single.order(), `offset ${offset} count ${count} from ${from}`);
    assert.equal(counted.log.length, 1, "one move");
  }
});

// The layouts of the key pieces (test/key/collapsed_layouts.mjs and the probe of the investigation), each with the tab that Firefox's own switch (`advanceSelectedTab`) reached after 1 to 9 presses, read from a real Firefox.
// A layout is tokens in strip order after a first plain tab: x plain, p pinned, h hidden, @ the current tab, [ ... ]c a collapsed group, [ ... ]o an open one. ^x and mx are plain members.
const FIREFOX_SWITCH_ROWS: [string, string, number[], number[]][] = [
  ["A plain collapsed group ahead", "x @ x [ x x x ]c x x", [3,7,8,0,1,2,3,7,8], [1,0,8,7,3,2,1,0,8]],
  ["B group with a remembered selected member", "x @ x [ x ^x x ]c x", [3,7,0,1,2,3,7,0,1], [1,0,7,3,2,1,0,7,3]],
  ["C group with a multi-selected member", "x @ x [ x mx x ]c x", [3,7,0,1,2,3,7,0,1], [1,0,7,3,2,1,0,7,3]],
  ["D pinned tabs and wrap", "p p x @ x [ x x ]c x", [5,8,0,1,2,3,4,5,8], [3,2,1,0,8,5,4,3,2]],
  ["E hidden tabs and a group", "x h @ x h [ x x ]c x", [4,8,0,1,3,4,8,0,1], [1,0,8,4,3,1,0,8,4]],
  ["F current inside a collapsed group", "x [ x @ x ]c x x", [5,6,0,1,5,6,0,1,5], [1,0,6,5,1,0,6,5,1]],
  ["G every other tab collapsed", "@ [ x x ]c [ x x ]c", [0,1,0,1,0,1,0,1,0], [0,1,0,1,0,1,0,1,0]],
  ["H current in a collapsed group, all others collapsed", "[ x @ ]c [ x x ]c", [0,0,0,0,0,0,0,0,0], [0,0,0,0,0,0,0,0,0]],
  ["I adjacent collapsed groups at both ends", "[ x x ]c x @ x [ x x ]c [ x ]c", [5,0,3,4,5,0,3,4,5], [3,0,5,4,3,0,5,4,3]],
  ["J open group beside collapsed", "x @ [ x x ]o [ x x ]c x", [3,4,7,0,1,2,3,4,7], [1,0,7,4,3,2,1,0,7]],
  ["K pinned only plus group", "p @ [ x x ]c", [0,1,2,0,1,2,0,1,2], [1,0,2,1,0,2,1,0,2]],
  ["L just before a group", "x @ [ x x ]c x", [5,0,1,2,5,0,1,2,5], [1,0,5,2,1,0,5,2,1]],
  ["M just after a group", "x [ x x ]c @ x", [5,0,1,4,5,0,1,4,5], [1,0,5,4,1,0,5,4,1]],
  ["N before a group whose member was selected", "x @ [ x ^x ]c x x", [5,6,0,1,2,5,6,0,1], [1,0,6,5,2,1,0,6,5]],
  ["O group between the tab and a counted target", "x @ [ x x ]c x x x", [5,6,7,0,1,2,5,6,7], [1,0,7,6,5,2,1,0,7]],
  ["P group first, current last", "[ x x ]c x x @", [0,3,4,5,0,3,4,5,0], [4,3,0,5,4,3,0,5,4]],
  ["Q only hidden others plus a group", "@ h [ x x ]c", [0,1,0,1,0,1,0,1,0], [0,1,0,1,0,1,0,1,0]],
];

function layout_of(spec: string) {
  const tabs: TabInfo[] = [];
  const collapsed: number[] = [];
  let group: number | undefined;
  let next_group = 50;
  let current = -1;
  for (const token of `x ${spec}`.split(/\s+/)) {
    if (token === "[") {
      group = next_group++;
      continue;
    }
    if (token.startsWith("]")) {
      if (token === "]c") collapsed.push(group!);
      group = undefined;
      continue;
    }
    const flags = token.replace(/^[\^m@]/, "");
    if (token === "@") current = tabs.length;
    tabs.push(...make_tabs(1, [{ id: 100 + tabs.length, index: tabs.length, url: `https://site${tabs.length}.test/`, active: token === "@", pinned: flags === "p", hidden: flags === "h", group_id: group ?? -1 }]));
  }
  return { tabs, collapsed, current_id: 100 + current };
}

function with_group_reads(tabs: TabInfo[], collapsed: number[]) {
  const fake = make_fake(tabs, {}, true, collapsed);
  const reads: string[] = [];
  const handlers = make_tab_handlers({ ...fake.deps, collapsed_group_ids: async () => (reads.push("read"), collapsed) });
  return { ...fake, handlers, reads };
}

for (const [name, spec, forward, backward] of FIREFOX_SWITCH_ROWS) {
  test(`J and K with a count of 1 to 9 land where that many Firefox presses land: ${name}`, async () => {
    const { tabs, collapsed, current_id } = layout_of(spec);
    for (const [key, landings] of [["next", forward], ["prev", backward]] as const) {
      for (const count of [1, 2, 3, 4, 5, 6, 7, 8, 9]) {
        const { handlers, log } = with_group_reads(tabs, collapsed);
        await handlers[key]({ ...ctx_at(current_id), count });
        assert.deepEqual(log, [`activate ${100 + landings[count - 1]!}`], `${key} ${count} of "${spec}"`);
      }
    }
  });
}

test("gT, ]t and gt without a count take the same step as J, and gt with a number counts the tabs of a collapsed group", async () => {
  const { tabs, collapsed, current_id } = layout_of("x @ [ x x ]c x");
  const { handlers, log } = with_group_reads(tabs, collapsed);
  await handlers.goto(ctx_at(current_id), { index: 0 });
  await handlers.goto(ctx_at(current_id), { index: 4 });
  await handlers.goto(ctx_at(current_id), { index: -1 });
  assert.deepEqual(log, ["activate 105", "activate 103", "activate 105"]);
});

test("a window with no tab group reads no group, and a window with one reads it once per key", async () => {
  const plain = with_group_reads(make_tabs(3, [{ active: false }, {}, { active: false }]), []);
  await plain.handlers.next(ctx_at(101));
  await plain.handlers.prev(ctx_at(101));
  assert.deepEqual(plain.reads, []);
  const { tabs, collapsed, current_id } = layout_of("x @ [ x x ]c x");
  const grouped = with_group_reads(tabs, collapsed);
  await grouped.handlers.next(ctx_at(current_id));
  assert.deepEqual(grouped.reads, ["read"]);
});

test("a tab in an open group is a stop, and so is the current tab inside a collapsed group", async () => {
  const open = layout_of("x @ [ x x ]o x");
  const first = with_group_reads(open.tabs, open.collapsed);
  await first.handlers.next(ctx_at(open.current_id));
  assert.deepEqual(first.log, ["activate 103"]);
  const inside = layout_of("x [ x @ x ]c x");
  const second = with_group_reads(inside.tabs, inside.collapsed);
  await second.handlers.next({ ...ctx_at(inside.current_id), count: 1 });
  await second.handlers.prev({ ...ctx_at(inside.current_id), count: 1 });
  assert.deepEqual(second.log, ["activate 105", "activate 101"]);
});

test("with no other stop J and K stay on the current tab", async () => {
  for (const spec of ["@ [ x x ]c [ x x ]c", "[ x @ ]c [ x x ]c"]) {
    const layout = layout_of(spec);
    const tabs = layout.tabs.map((tab) => (tab.index === 0 ? { ...tab, hidden: true } : tab));
    const { handlers, log } = with_group_reads(tabs, layout.collapsed);
    await handlers.next({ ...ctx_at(layout.current_id), count: 3 });
    await handlers.prev(ctx_at(layout.current_id));
    assert.deepEqual(log, [`activate ${layout.current_id}`, `activate ${layout.current_id}`], spec);
  }
});

test("a count past the start from inside a collapsed group equals that many presses", async () => {
  // Tabs 0 and 1 are stops, 2 to 4 the group with the current tab at 3, 5 and 6 stops. Presses forward from 3 land on 5, 6, 0, 1, 5 and backward on 1, 0, 6, 5, 1.
  const { tabs, collapsed, current_id } = layout_of("x [ x @ x ]c x x");
  const { handlers, log } = with_group_reads(tabs, collapsed);
  await handlers.next({ ...ctx_at(current_id), count: 5 });
  await handlers.prev({ ...ctx_at(current_id), count: 5 });
  assert.deepEqual(log, ["activate 105", "activate 101"]);
});

test("a current tab that is hidden drops out of a counted walk the same way", async () => {
  const tabs = make_tabs(5, [{ active: false }, { active: false }, { hidden: true }, { active: false }, { active: false }]);
  const { handlers, log } = with_group_reads(tabs, []);
  await handlers.next({ ...ctx_at(102), count: 5 });
  await handlers.prev({ ...ctx_at(102), count: 4 });
  // Presses from 2 land on 3, 4, 0, 1, 3 forward and on 1, 0, 4, 3 backward.
  assert.deepEqual(log, ["activate 103", "activate 103"]);
});

test("a pinned tab is a stop, also in a window with a collapsed group", async () => {
  const { tabs, collapsed, current_id } = layout_of("p @ [ x x ]c x");
  const { handlers, log } = with_group_reads(tabs, collapsed);
  await handlers.prev({ ...ctx_at(current_id), count: 2 });
  assert.deepEqual(log, ["activate 100"]);
});

test("tab.close takes the tab past a collapsed group, the one before it for focus_previous", async () => {
  const after = layout_of("x @ [ x x ]c x");
  const first = with_group_reads(after.tabs, after.collapsed);
  await first.handlers.close(ctx_at(after.current_id), { side: "none" });
  assert.deepEqual(first.log, ["activate 105", "remove 102"]);
  const before = layout_of("x [ x x ]c @ x");
  const second = with_group_reads(before.tabs, before.collapsed);
  await second.handlers.close(ctx_at(before.current_id), { side: "focus_previous" });
  assert.deepEqual(second.log, ["activate 101", "remove 104"]);
});

test("tab.close at the end takes the tab before it, past a collapsed group", async () => {
  const { tabs, collapsed, current_id } = layout_of("x x [ x x ]c @");
  const { handlers, log } = with_group_reads(tabs, collapsed);
  await handlers.close(ctx_at(current_id), { side: "none" });
  assert.deepEqual(log, ["activate 102", "remove 105"]);
});

test("tab.close of a tab in a collapsed group leaves the group for the stop past it", async () => {
  const { tabs, collapsed, current_id } = layout_of("x [ x @ x ]c x");
  const { handlers, log } = with_group_reads(tabs, collapsed);
  await handlers.close(ctx_at(current_id), { side: "none" });
  assert.deepEqual(log, ["activate 105", "remove 103"]);
});

test("tab.close keeps today's choice when every other shown tab is in a collapsed group", async () => {
  const layout = layout_of("@ [ x x ]c");
  const tabs = layout.tabs.map((tab) => (tab.index === 0 ? { ...tab, hidden: true } : tab));
  const { handlers, log } = with_group_reads(tabs, layout.collapsed);
  await handlers.close(ctx_at(layout.current_id), { side: "none" });
  assert.deepEqual(log, ["activate 102", "remove 101"]);
});

test("a counted tab.close focuses the first kept tab outside collapsed groups, in both directions", async () => {
  const forward = layout_of("x @ x [ x x ]c x");
  const first = with_group_reads(forward.tabs, forward.collapsed);
  await first.handlers.close(ctx_at(forward.current_id), { side: "none", count: 2 });
  assert.deepEqual(first.log, ["activate 106", "remove 102,103"]);
  const backward = layout_of("x [ x x ]c x @ x");
  const second = with_group_reads(backward.tabs, backward.collapsed);
  await second.handlers.close(ctx_at(backward.current_id), { side: "focus_previous", count: 2 });
  assert.deepEqual(second.log, ["activate 101", "remove 104,105"]);
});

test("a counted tab.close that leaves only collapsed tabs keeps the focus rule of before", async () => {
  const layout = layout_of("@ x [ x x ]c");
  const tabs = layout.tabs.map((tab) => (tab.index === 0 ? { ...tab, hidden: true } : tab));
  const { handlers, log } = with_group_reads(tabs, layout.collapsed);
  await handlers.close(ctx_at(layout.current_id), { side: "none", count: 2 });
  assert.deepEqual(log, ["activate 103", "remove 101,102"]);
});

test("tab.close --side site focuses the nearest tab outside the site and outside collapsed groups", async () => {
  // The tab before the current tab and the group tab after it are equally near, and the tie goes after.
  const { tabs, collapsed, current_id } = layout_of("x @ [ x x ]c x");
  const { handlers, log } = with_group_reads(tabs, collapsed);
  await handlers.close(ctx_at(current_id), { side: "site" });
  assert.deepEqual(log, ["activate 101", "remove 102"]);
});

test("the redo of a close moves the focus outside collapsed groups too", async () => {
  const { tabs, collapsed, current_id } = layout_of("x @ [ x x ]c x");
  const fake = make_fake(tabs, {}, true, collapsed);
  const deps: TabDeps = { ...fake.deps, redo_close: async (_count, close_in_window) => (await close_in_window(1, [current_id]), 1) };
  await make_tab_handlers(deps).redo_close(ctx_at(current_id), { count: 1 });
  assert.deepEqual(fake.log.filter((entry) => entry.startsWith("activate")), ["activate 101"]);
});

test("a close reads no group when no tab has one", async () => {
  const plain = with_group_reads(make_tabs(3, [{ active: false }, {}, { active: false }]), []);
  await plain.handlers.close(ctx_at(101), { side: "none" });
  assert.deepEqual(plain.reads, []);
});

test("tab.close --side site keeps the nearest other-site tab as the focus when a pinned tab of the site stays and every other-site tab is in a collapsed group", async () => {
  const same = "https://same.test/";
  const layout = layout_of("@ [ x x ]c x");
  const tabs = layout.tabs.map((tab) => (tab.index === 0 ? { ...tab, hidden: true } : tab.index === 1 ? { ...tab, url: same } : tab.index === 4 ? { ...tab, url: same, pinned: true } : tab));
  // Tabs: 0 hidden, 1 current on the site, 2 and 3 other sites in a collapsed group, 4 pinned on the site.
  const { handlers, log } = with_group_reads(tabs, layout.collapsed);
  await handlers.close(ctx_at(layout.current_id), { side: "site" });
  assert.deepEqual(log, ["activate 102", "remove 101"]);
});
