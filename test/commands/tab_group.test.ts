import assert from "node:assert/strict";
import { test } from "node:test";
import { create_last_tab } from "../../src/background/last_tab.ts";
import { held_close } from "../support/held_close.ts";
import { GROUP_COLORS, group_stops, make_tab_group_handlers, pick_group_stop } from "../../src/commands/tab_group.ts";
import type { GroupInfo, GroupedTab, TabGroupDeps } from "../../src/commands/tab_group.ts";
import type { GroupTabInfo } from "../../src/background/tab_actions.ts";
import { RuntimeRefusal } from "../../src/shared/command.ts";
import { check_args } from "../../src/shared/registry/check_args.ts";
import { registry } from "../../src/shared/registry/builtin.ts";
import type { CommandContext } from "../../src/shared/command.ts";

// A strip tab is pinned when `make` gets its id in `pinned_ids`.
type StripTab = Omit<GroupedTab, "pinned">;

function make(tab: GroupTabInfo, groups: GroupInfo[], window_tabs: StripTab[] = [], has_other_workspace = false, pinned_ids: readonly number[] = []) {
  const log: string[] = [];
  // The tab ids of each close that `u` reopens whole.
  const batches: number[][] = [];
  const deps: TabGroupDeps = {
    tab_infos: async () => [tab],
    group_window: async (id) => (groups.some((group) => group.id === id) ? tab.window_id : undefined),
    group: async (ids, group_id) => {
      log.push(`group ${ids.join(",")} ${group_id ?? "new"}`);
      return group_id ?? 50;
    },
    ungroup: async (ids) => void log.push(`ungroup ${ids.join(",")}`),
    update_group: async (id, props) => void log.push(`update ${id} ${JSON.stringify(props)}`),
    groups_in_window: async () => groups,
    tabs_in_window: async () => window_tabs.map((one) => ({ ...one, pinned: pinned_ids.includes(one.id) })),
    activate: async (id) => void log.push(`activate ${id}`),
    remove: async (ids) => void log.push(`remove ${ids.join(",")}`),
    send_to_workspace: async (to, ids, name, { follow, whole_group }) => void log.push(`send ${ids.join(",")} of ${to.window_id} to ${name}${whole_group ? " as a group" : ""}${follow ? " and follow" : ""}`),
    record_batch: async (ids, close) => (batches.push([...ids]), close()),
    before_close: create_last_tab({ tabs_of: async () => window_tabs.map((one) => ({ ...one, pinned: pinned_ids.includes(one.id) })), show_another: async (id, closing) => (log.push(`show another in ${id} for ${closing.join(",")}`), has_other_workspace), close_ended: async () => undefined }).before_close,
  };
  return { handlers: make_tab_group_handlers(deps), log, deps, batches };
}
const ctx = { tab_id: 1, window_id: 5 } as CommandContext;
const tab = (extra: Partial<GroupTabInfo> = {}): GroupTabInfo => ({ id: 1, window_id: 5, pinned: false, group_id: -1, ...extra });
const NO_GROUP = { group: "", id: "" };
const refused = (pattern: RegExp) => (error: unknown) => error instanceof RuntimeRefusal && pattern.test(error.message);

test("add with no name starts an untitled group, with a new title starts a titled one", async () => {
  const { handlers, log } = make(tab(), []);
  await handlers.add(ctx, { group: "" });
  await handlers.add(ctx, { group: " Reading " });
  assert.deepEqual(log, ["group 1 new", "group 1 new", 'update 50 {"title":"Reading"}']);
});

test("add joins the group of that title or label, and does nothing for the group the tab is in", async () => {
  const groups = [{ id: 7, title: "Work", collapsed: false }, { id: 8, title: "Play", collapsed: false }, { id: 9, title: "Play", collapsed: false }];
  const one = make(tab(), groups, members_of(groups));
  await one.handlers.add(ctx, { group: "Work" });
  await one.handlers.add(ctx, { group: "Play #9" });
  assert.deepEqual(one.log, ["group 1 7", "group 1 9"]);
  const inside = make(tab({ group_id: 7 }), groups, members_of(groups));
  await inside.handlers.add(ctx, { group: "Work" });
  assert.deepEqual(inside.log, []);
});

const shown = (id: number, group_id: number): StripTab => ({ id, index: id, group_id, active: false, hidden: false });
const hidden = (id: number, group_id: number): StripTab => ({ ...shown(id, group_id), hidden: true });
const members_of = (groups: GroupInfo[]) => groups.map((group) => shown(group.id + 100, group.id));

test("add starts a new group for a name that only a group of another workspace has", async () => {
  const groups = [{ id: 7, title: "Work", collapsed: false }, { id: 8, title: "Play", collapsed: false }];
  const { handlers, log } = make(tab(), groups, [shown(2, 8), hidden(3, 7)]);
  await handlers.add(ctx, { group: "Work" });
  await handlers.add(ctx, { group: "Work #7" });
  await handlers.add(ctx, { group: "Play" });
  assert.deepEqual(log, ["group 1 new", 'update 50 {"title":"Work"}', "group 1 new", 'update 50 {"title":"Work #7"}', "group 1 8"]);
});

test("add joins a group that spans workspaces, and a twin in another workspace does not make its title ambiguous", async () => {
  const groups = [{ id: 7, title: "Work", collapsed: false }, { id: 8, title: "Work", collapsed: false }, { id: 9, title: "Span", collapsed: false }];
  const { handlers, log } = make(tab(), groups, [shown(2, 8), hidden(3, 7), shown(4, 9), hidden(5, 9)]);
  await handlers.add(ctx, { group: "Work" });
  await handlers.add(ctx, { group: "Span" });
  assert.deepEqual(log, ["group 1 8", "group 1 9"]);
});

test("add refuses an ambiguous bare title and names the id form", async () => {
  const groups = [{ id: 8, title: "Play", collapsed: false }, { id: 9, title: "Play", collapsed: false }];
  const { handlers, log } = make(tab(), groups, members_of(groups));
  await assert.rejects(handlers.add(ctx, { group: "Play" }), refused(/several groups.*Play #8/));
  assert.deepEqual(log, []);
});

test("add refuses a pinned tab", async () => {
  const { handlers } = make(tab({ pinned: true }), []);
  await assert.rejects(handlers.add(ctx, { group: "" }), refused(/pinned/));
});

test("remove, name, collapse, expand and toggle act on the group of the tab", async () => {
  const { handlers, log } = make(tab({ group_id: 7 }), [{ id: 7, title: "Work", collapsed: false }]);
  await handlers.remove(ctx);
  await handlers.name(ctx, { ...NO_GROUP, title: " New " });
  await handlers.collapse(ctx);
  await handlers.expand(ctx);
  await handlers.toggle(ctx);
  assert.deepEqual(log, ["ungroup 1", 'update 7 {"title":"New"}', 'update 7 {"collapsed":true}', 'update 7 {"collapsed":false}', 'update 7 {"collapsed":true}']);
});

test("toggle expands a collapsed group", async () => {
  const { handlers, log } = make(tab({ group_id: 7 }), [{ id: 7, title: "", collapsed: true }]);
  await handlers.toggle(ctx);
  assert.deepEqual(log, ['update 7 {"collapsed":false}']);
});

test("a tab in no group refuses remove, name, collapse, expand and toggle", async () => {
  const { handlers, log } = make(tab(), [{ id: 7, title: "Work", collapsed: false }]);
  for (const run of [() => handlers.remove(ctx), () => handlers.name(ctx, { ...NO_GROUP, title: "x" }), () => handlers.collapse(ctx), () => handlers.expand(ctx), () => handlers.toggle(ctx)]) {
    await assert.rejects(run(), refused(/no group/));
  }
  assert.deepEqual(log, []);
});

test("the schema accepts a bare call and a free-text name for each command", () => {
  for (const id of ["tabgroup.add", "tabgroup.name", "tabgroup.close_others"]) {
    const command = registry.get(id)!;
    assert.equal(check_args(command, {}, { search_engines: [], containers: [] }).ok, true, id);
    assert.equal(check_args(command, { [command.params![0]!.name]: "Some title" }, { search_engines: [], containers: [] }).ok, true, id);
  }
  for (const id of ["tabgroup.remove", "tabgroup.close", "tabgroup.collapse", "tabgroup.expand", "tabgroup.toggle"]) assert.equal(check_args(registry.get(id)!, {}, { search_engines: [], containers: [] }).ok, true, id);
});

test("color sets the color of the group of the tab, and a tab in no group refuses", async () => {
  const inside = make(tab({ group_id: 7 }), [{ id: 7, title: "Work", collapsed: false }]);
  await inside.handlers.color(ctx, { color: "red" });
  assert.deepEqual(inside.log, ['update 7 {"color":"red"}']);
  await assert.rejects(make(tab(), []).handlers.color(ctx, { color: "red" }), refused(/no group/));
});

test("the color param holds the Firefox colors, and the validator rejects another", () => {
  const command = registry.get("tabgroup.color")!;
  const sources = { search_engines: [], containers: [] };
  for (const color of GROUP_COLORS) assert.equal(check_args(command, { color }, sources).ok, true, color);
  assert.equal(check_args(command, { color: "mauve" }, sources).ok, false);
  assert.equal(check_args(command, {}, sources).ok, false);
});

// Strip: a(1) a(2) loose(3) b(4) b(5) loose(6) c(7)
const strip: GroupedTab[] = ([
  { id: 1, index: 0, group_id: 10, active: false, hidden: false }, { id: 2, index: 1, group_id: 10, active: false, hidden: false }, { id: 3, index: 2, group_id: -1, active: false, hidden: false },
  { id: 4, index: 3, group_id: 20, active: false, hidden: false }, { id: 5, index: 4, group_id: 20, active: false, hidden: false }, { id: 6, index: 5, group_id: -1, active: false, hidden: false }, { id: 7, index: 6, group_id: 30, active: false, hidden: false },
] satisfies StripTab[]).map((one) => ({ ...one, pinned: false }));
const stops = group_stops(strip);
const picked = (current: number, steps: number) => pick_group_stop(stops, strip[current - 1]!, steps)?.id;

test("pick_group_stop moves between groups, wraps, and starts from a tab in no group", () => {
  assert.equal(picked(2, 1), 4);
  assert.equal(picked(5, 2), 1);
  assert.equal(picked(1, -1), 7);
  assert.equal(picked(3, 1), 4);
  assert.equal(picked(3, -1), 1);
  assert.equal(picked(6, 1), 7);
  assert.equal(picked(6, -2), 1);
  assert.equal(pick_group_stop([], strip[0]!, 1), undefined);
});

test("next and prev focus the first tab of the target group, and expand a collapsed one", async () => {
  const groups = [{ id: 10, title: "", collapsed: false }, { id: 20, title: "", collapsed: true }, { id: 30, title: "", collapsed: false }];
  const next = make(tab({ id: 1, group_id: 10 }), groups, strip);
  await next.handlers.next(ctx, { count: 1 });
  assert.deepEqual(next.log, ['update 20 {"collapsed":false}', "activate 4"]);
  const prev = make(tab({ id: 1, group_id: 10 }), groups, strip);
  await prev.handlers.prev(ctx, { count: 1 });
  assert.deepEqual(prev.log, ["activate 7"]);
});

test("next with a count skips groups, and a window with no group refuses", async () => {
  const groups = [{ id: 10, title: "", collapsed: false }, { id: 20, title: "", collapsed: false }, { id: 30, title: "", collapsed: false }];
  const { handlers, log } = make(tab({ group_id: 10 }), groups, strip);
  await handlers.next(ctx, { count: 2 });
  assert.deepEqual(log, ["activate 7"]);
  const none = make(tab(), [], [{ id: 1, index: 0, group_id: -1, active: false, hidden: false }]);
  await assert.rejects(none.handlers.next(ctx, { count: 1 }), refused(/no tab groups/));
  await assert.rejects(none.handlers.prev(ctx, { count: 1 }), refused(/no tab groups/));
});

test("group_stops lists the first tab of each group in strip order, whatever the input order", () => {
  assert.deepEqual(group_stops([...strip].reverse()).map((t) => t.id), [1, 4, 7]);
});

const open_groups = [{ id: 10, title: "", collapsed: false }, { id: 20, title: "", collapsed: false }, { id: 30, title: "", collapsed: false }];

test("next and prev from an ungrouped tab take the group after and the group before it", async () => {
  const next = make(tab({ id: 3 }), open_groups, strip);
  await next.handlers.next(ctx, { count: 1 });
  assert.deepEqual(next.log, ["activate 4"]);
  const prev = make(tab({ id: 3 }), open_groups, strip);
  await prev.handlers.prev(ctx, { count: 1 });
  assert.deepEqual(prev.log, ["activate 1"]);
});

test("a pinned tab sits before the groups, so next takes the first group and prev the last", async () => {
  const pinned_strip: StripTab[] = [{ id: 9, index: 0, group_id: -1, active: false, hidden: false }, ...strip.map((t) => ({ ...t, index: t.index + 1 }))];
  const next = make(tab({ id: 9, pinned: true }), open_groups, pinned_strip);
  await next.handlers.next(ctx, { count: 1 });
  const prev = make(tab({ id: 9, pinned: true }), open_groups, pinned_strip);
  await prev.handlers.prev(ctx, { count: 1 });
  assert.deepEqual([next.log, prev.log], [["activate 1"], ["activate 7"]]);
});

test("a count above the group count wraps around", async () => {
  const next = make(tab({ id: 1, group_id: 10 }), open_groups, strip);
  await next.handlers.next(ctx, { count: 4 });
  const prev = make(tab({ id: 1, group_id: 10 }), open_groups, strip);
  await prev.handlers.prev(ctx, { count: 4 });
  assert.deepEqual([next.log, prev.log], [["activate 4"], ["activate 7"]]);
});

test("with one collapsed group that holds the tab, next expands it and focuses its first tab", async () => {
  const only = [{ id: 1, index: 0, group_id: 10, active: false, hidden: false }, { id: 2, index: 1, group_id: 10, active: false, hidden: false }];
  const { handlers, log } = make(tab({ id: 2, group_id: 10 }), [{ id: 10, title: "", collapsed: true }], only);
  await handlers.next(ctx, { count: 1 });
  assert.deepEqual(log, ['update 10 {"collapsed":false}', "activate 1"]);
});

test("close refuses a tab in no group and a group that holds every tab of the window", async () => {
  await assert.rejects(make(tab(), []).handlers.close(ctx, NO_GROUP), refused(/no group/));
  const whole = [{ id: 1, index: 0, group_id: 10, active: true, hidden: false }, { id: 2, index: 1, group_id: 10, active: false, hidden: false }];
  const { handlers, log } = make(tab({ group_id: 10 }), [{ id: 10, title: "", collapsed: false }], whole);
  await assert.rejects(handlers.close(ctx, NO_GROUP), refused(/every shown tab in the window/));
  assert.deepEqual(log, []);
  const with_hidden = make(tab({ group_id: 10 }), [{ id: 10, title: "", collapsed: false }], [...whole, { id: 3, index: 2, group_id: -1, active: false, hidden: true }]);
  await assert.rejects(with_hidden.handlers.close(ctx, NO_GROUP), refused(/every shown tab in the window/));
  assert.deepEqual(with_hidden.log, ["show another in 5 for 1,2"]);
});

test("close of a group of every unpinned shown tab ends the workspace beside a pinned tab, and the focus stays with the workspace shown next", async () => {
  const window_tabs = [{ id: 9, index: 0, group_id: -1, active: false, hidden: false }, { id: 1, index: 1, group_id: 10, active: true, hidden: false }, { id: 8, index: 2, group_id: -1, active: false, hidden: true }];
  const { handlers, log } = make(tab({ group_id: 10 }), [{ id: 10, title: "", collapsed: false }], window_tabs, true, [9]);
  await handlers.close(ctx, NO_GROUP);
  assert.deepEqual(log, ["show another in 5 for 1", "remove 1"]);
});

test("close of a group of every shown tab shows another workspace first, and never takes a hidden tab", async () => {
  const window_tabs = [
    { id: 8, index: 0, group_id: -1, active: false, hidden: true }, { id: 1, index: 1, group_id: 10, active: true, hidden: false },
    { id: 2, index: 2, group_id: 10, active: false, hidden: false }, { id: 3, index: 3, group_id: 10, active: false, hidden: true },
  ];
  const { handlers, log } = make(tab({ group_id: 10 }), [{ id: 10, title: "", collapsed: false }], window_tabs, true);
  await handlers.close(ctx, NO_GROUP);
  assert.deepEqual(log, ["show another in 5 for 1,2", "remove 1,2"]);
});

test("close moves focus to the nearest tab outside the group, then closes every tab of the group", async () => {
  const window_tabs = [
    { id: 8, index: 0, group_id: -1, active: false, hidden: false }, { id: 1, index: 1, group_id: 10, active: true, hidden: false }, { id: 2, index: 2, group_id: 10, active: false, hidden: false },
    { id: 3, index: 3, group_id: 20, active: false, hidden: false }, { id: 9, index: 4, group_id: -1, active: false, hidden: false },
  ];
  const { handlers, log, batches } = make(tab({ group_id: 10 }), [{ id: 10, title: "", collapsed: false }], window_tabs);
  await handlers.close(ctx, NO_GROUP);
  assert.deepEqual(log, ["activate 8", "remove 1,2"]);
  assert.deepEqual(batches, [[1, 2]], "one batch for u");
});

test("close drops a member whose close is under way and closes the rest, and it closes again once that close ended", async () => {
  const window_tabs = [{ id: 8, index: 0, group_id: -1, active: true, hidden: false }, { id: 1, index: 1, group_id: 10, active: false, hidden: false }, { id: 2, index: 2, group_id: 10, active: false, hidden: false }];
  const { handlers, log, deps } = make(tab({ group_id: 10 }), [{ id: 10, title: "", collapsed: false }], window_tabs);
  const other = held_close();
  const waiting = deps.before_close(5, [2], other.run);
  await handlers.close(ctx, NO_GROUP);
  assert.deepEqual(log, ["remove 1"]);
  other.resolve();
  await waiting;
  await handlers.close(ctx, NO_GROUP);
  assert.deepEqual(log, ["remove 1", "remove 1,2"]);
});

test("close of a group that leaves a shown tab is not refused because that tab's close waits", async () => {
  const window_tabs = [{ id: 8, index: 0, group_id: -1, active: false, hidden: false }, { id: 1, index: 1, group_id: 10, active: true, hidden: false }];
  const { handlers, log, deps } = make(tab({ group_id: 10 }), [{ id: 10, title: "", collapsed: false }], window_tabs);
  void deps.before_close(5, [8], held_close().run);
  await handlers.close(ctx, NO_GROUP);
  assert.deepEqual(log, ["activate 8", "remove 1"]);
});

test("close leaves focus alone when no tab of the group is active", async () => {
  const window_tabs = [{ id: 8, index: 0, group_id: -1, active: true, hidden: false }, { id: 1, index: 1, group_id: 10, active: false, hidden: false }];
  const { handlers, log } = make(tab({ group_id: 10 }), [{ id: 10, title: "", collapsed: false }], window_tabs);
  await handlers.close(ctx, NO_GROUP);
  assert.deepEqual(log, ["remove 1"]);
});

test("close from a tab that is not active still moves focus when another member is active, to the nearest outside tab after the group", async () => {
  const window_tabs = [
    { id: 1, index: 0, group_id: 10, active: false, hidden: false }, { id: 2, index: 1, group_id: 10, active: true, hidden: false }, { id: 9, index: 2, group_id: -1, active: false, hidden: false },
  ];
  const { handlers, log } = make(tab({ id: 1, group_id: 10 }), [{ id: 10, title: "", collapsed: false }], window_tabs);
  await handlers.close({ tab_id: 1, window_id: 5 } as CommandContext, NO_GROUP);
  assert.deepEqual(log, ["activate 9", "remove 1,2"]);
});

test("close prefers an outside tab that is not in a collapsed group, and falls back to one that is", async () => {
  const window_tabs = [
    { id: 1, index: 0, group_id: 10, active: true, hidden: false }, { id: 3, index: 1, group_id: 20, active: false, hidden: false }, { id: 9, index: 2, group_id: -1, active: false, hidden: false },
  ];
  const groups = [{ id: 10, title: "", collapsed: false }, { id: 20, title: "", collapsed: true }];
  const prefer = make(tab({ group_id: 10 }), groups, window_tabs);
  await prefer.handlers.close(ctx, NO_GROUP);
  assert.deepEqual(prefer.log, ["activate 9", "remove 1"]);
  const only_collapsed = make(tab({ group_id: 10 }), groups, window_tabs.slice(0, 2));
  await only_collapsed.handlers.close(ctx, NO_GROUP);
  assert.deepEqual(only_collapsed.log, ["activate 3", "remove 1"]);
});

test("close refuses when the tab left its group between the queries", async () => {
  const { handlers, log } = make(tab({ group_id: 10 }), [{ id: 10, title: "", collapsed: false }], [{ id: 1, index: 0, group_id: -1, active: true, hidden: false }, { id: 2, index: 1, group_id: -1, active: false, hidden: false }]);
  await assert.rejects(handlers.close(ctx, NO_GROUP), refused(/left its group/));
  assert.deepEqual(log, []);
});

test("workspace sends the shown tabs of the group as a group, and refuses a tab that is in none or left it", async () => {
  const groups = [{ id: 7, title: "Work", collapsed: false }];
  const two = make(tab({ group_id: 7 }), groups, [shown(1, 7), shown(2, 7), hidden(3, 7), shown(4, -1)]);
  await two.handlers.send(ctx, { workspace: "mail", follow: false });
  await two.handlers.send(ctx, { workspace: "mail", follow: true });
  assert.deepEqual(two.log, ["send 1,2 of 5 to mail as a group", "send 1,2 of 5 to mail as a group and follow"]);
  const alone = make(tab({ group_id: 7 }), groups, [shown(1, 7), shown(4, -1)]);
  await alone.handlers.send(ctx, { workspace: "mail", follow: false });
  assert.deepEqual(alone.log, ["send 1 of 5 to mail as a group"]);
  const moved = make(tab({ group_id: 7, window_id: 6 }), groups, [shown(1, 7)]);
  await moved.handlers.send(ctx, { workspace: "mail", follow: false });
  assert.deepEqual(moved.log, ["send 1 of 6 to mail as a group"], "the tab's own window counts");
  await assert.rejects(make(tab(), groups).handlers.send(ctx, { workspace: "mail", follow: false }), refused(/in no group/));
  await assert.rejects(make(tab({ group_id: 7 }), groups, [shown(1, -1), shown(2, 7)]).handlers.send(ctx, { workspace: "mail", follow: false }), refused(/left its group/));
});

// Strip: pinned(9) work(1, active) work(2) loose(3) play(4, collapsed) play(5) hidden play(6) hidden loose(8)
const keep_groups = [{ id: 7, title: "Work", collapsed: false }, { id: 8, title: "Play", collapsed: true }];
const keep_strip = (active = 1): StripTab[] =>
  [[9, -1], [1, 7], [2, 7], [3, -1], [4, 8], [5, 8], [6, 8, true], [8, -1, true]].map(([id, group_id, is_hidden], index) => ({ id: id as number, index, group_id: group_id as number, active: id === active, hidden: !!is_hidden }));

test("close_others keeps the tab's group and closes every other shown tab as one batch, ungrouped and collapsed ones too", async () => {
  const { handlers, log, batches } = make(tab({ group_id: 7 }), keep_groups, keep_strip(), false, [9]);
  await handlers.close_others(ctx, { group: "" });
  assert.deepEqual(log, ["remove 3,4,5"], "the pinned tab and the hidden tabs of other workspaces stay, and focus stays");
  assert.deepEqual(batches, [[3, 4, 5]]);
});

test("close_others with a title keeps that group: focus moves into it first and a collapsed one expands", async () => {
  const { handlers, log, batches } = make(tab({ group_id: 7 }), keep_groups, keep_strip(), false, [9]);
  await handlers.close_others(ctx, { group: "Play" });
  assert.deepEqual(log, ['update 8 {"collapsed":false}', "activate 4", "remove 1,2,3"]);
  assert.deepEqual(batches, [[1, 2, 3]]);
});

test("close_others refuses a tab in no group, an unknown title and an ambiguous one, and closes nothing", async () => {
  const loose = make(tab(), keep_groups, keep_strip(3));
  await assert.rejects(loose.handlers.close_others(ctx, { group: "" }), refused(/no group/));
  await assert.rejects(loose.handlers.close_others(ctx, { group: "Nope" }), refused(/no group "Nope"/));
  const twins = [{ id: 7, title: "Work", collapsed: false }, { id: 8, title: "Work", collapsed: false }];
  const ambiguous = make(tab({ group_id: 7 }), twins, keep_strip());
  await assert.rejects(ambiguous.handlers.close_others(ctx, { group: "Work" }), refused(/several groups/));
  assert.deepEqual([loose.log, ambiguous.log], [[], []]);
});

test("close_others leaves out a tab whose close is under way, and with nothing else to close it records no batch", async () => {
  const { handlers, log, deps, batches } = make(tab({ group_id: 7 }), keep_groups, keep_strip(), false, [9]);
  const other = held_close();
  const waiting = deps.before_close(5, [3], other.run);
  await handlers.close_others(ctx, { group: "" });
  assert.deepEqual(log, ["remove 4,5"]);
  other.resolve();
  await waiting;
  const alone = make(tab({ group_id: 7 }), keep_groups, keep_strip().filter((one) => one.group_id === 7 || one.hidden || one.id === 9), false, [9]);
  await alone.handlers.close_others(ctx, { group: "" });
  assert.deepEqual([alone.log, alone.batches], [[], []]);
  assert.deepEqual(batches, [[4, 5]]);
});

// The line's tab (1) sits in group 10 and is active. Group 20 holds tabs 3 and 4, group 30 only a hidden tab.
const two_groups = () => {
  const window_tabs = [
    { id: 8, index: 0, group_id: -1, active: false, hidden: false }, { id: 1, index: 1, group_id: 10, active: true, hidden: false },
    { id: 3, index: 2, group_id: 20, active: false, hidden: false }, { id: 4, index: 3, group_id: 20, active: false, hidden: false },
    { id: 5, index: 4, group_id: 30, active: false, hidden: true },
  ];
  const groups = [{ id: 10, title: "Mine", collapsed: false }, { id: 20, title: "Other", collapsed: false }, { id: 30, title: "Away", collapsed: false }];
  return make(tab({ group_id: 10 }), groups, window_tabs);
};

test("close with an id or a title closes that group though the line's tab sits in another", async () => {
  const by_id = two_groups();
  await by_id.handlers.close(ctx, { group: "", id: "20" });
  assert.deepEqual(by_id.log, ["remove 3,4"]);
  const by_name = two_groups();
  await by_name.handlers.close(ctx, { group: "Other", id: "" });
  assert.deepEqual(by_name.log, ["remove 3,4"]);
  const both = two_groups();
  await both.handlers.close(ctx, { group: "Mine", id: " 20 " });
  assert.deepEqual(both.log, ["remove 3,4"], "the id wins");
});

test("close with a blank id and a blank group acts on the group of the line's tab", async () => {
  const { handlers, log } = two_groups();
  await handlers.close(ctx, { group: "  ", id: "  " });
  assert.deepEqual(log, ["activate 3", "remove 1"]);
});

test("close refuses an unknown id, a title no shown tab holds and a group with no shown tab, and still refuses a tab that left its group", async () => {
  const { handlers, log } = two_groups();
  await assert.rejects(handlers.close(ctx, { group: "", id: "99" }), refused(/no group 99/));
  await assert.rejects(handlers.close(ctx, { group: "Away", id: "" }), refused(/no group "Away"/));
  await assert.rejects(handlers.close(ctx, { group: "", id: "30" }), refused(/no shown tab/));
  assert.deepEqual(log, []);
  const left = make(tab({ group_id: 10 }), [{ id: 10, title: "", collapsed: false }], [{ id: 1, index: 0, group_id: -1, active: true, hidden: false }, { id: 2, index: 1, group_id: -1, active: false, hidden: false }]);
  await assert.rejects(left.handlers.close(ctx, NO_GROUP), refused(/left its group/));
});

test("name with an id or a group names that group, and with neither names the line's tab's group", async () => {
  const by_id = two_groups();
  await by_id.handlers.name(ctx, { title: " Fresh ", group: "", id: "20" });
  const by_name = two_groups();
  await by_name.handlers.name(ctx, { title: "Fresh", group: "Other", id: "" });
  const neither = two_groups();
  await neither.handlers.name(ctx, { title: "Fresh", group: " ", id: " " });
  assert.deepEqual([by_id.log, by_name.log, neither.log], [['update 20 {"title":"Fresh"}'], ['update 20 {"title":"Fresh"}'], ['update 10 {"title":"Fresh"}']]);
  await assert.rejects(by_id.handlers.name(ctx, { title: "x", group: "", id: "99" }), refused(/no group 99/));
});

test("the schema takes the group and id of close and name, omitted, blank or set, and rejects an id that is not digits", () => {
  const sources = { search_engines: [], containers: [] };
  for (const id of ["tabgroup.close", "tabgroup.name"]) {
    const command = registry.get(id)!;
    for (const args of [{}, { id: "" }, { id: "12" }, { group: "Work" }, { group: "Work", id: "" }]) assert.equal(check_args(command, args, sources).ok, true, `${id} ${JSON.stringify(args)}`);
    assert.equal(check_args(command, { id: "x1" }, sources).ok, false, id);
  }
  assert.equal(check_args(registry.get("tabgroup.close")!, { group: "Work" }, sources).ok, true);
});

test("close by id runs after the line's own group closed, and reads the window from the group", async () => {
  const window_tabs = [
    { id: 8, index: 0, group_id: -1, active: false, hidden: false }, { id: 1, index: 1, group_id: 10, active: true, hidden: false },
    { id: 3, index: 2, group_id: 20, active: false, hidden: false },
  ];
  const groups = [{ id: 10, title: "Mine", collapsed: false }, { id: 20, title: "Other", collapsed: false }];
  const { handlers, deps, log } = make(tab({ group_id: 10 }), groups, window_tabs);
  // The line's group closes first, as when it sits first in the marks. The tab is gone for the next call.
  await handlers.close(ctx, { group: "", id: "10" });
  deps.tab_infos = async () => [];
  await handlers.close(ctx, { group: "", id: "20" });
  assert.deepEqual(log, ["activate 3", "remove 1", "remove 3"]);
});
