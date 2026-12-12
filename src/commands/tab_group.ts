import { RuntimeRefusal } from "../shared/command.ts";
import type { CommandContext, ParamDef } from "../shared/command.ts";
import { define } from "../shared/registry/builtin.ts";
import { find_group, groups_with_shown_tab } from "../shared/group_name.ts";
import { browser_group_deps, group_tabs, set_group, ungroup_tabs } from "../background/tab_actions.ts";
import type { GroupDeps, GroupTabInfo } from "../background/tab_actions.ts";
import { require_tab_id } from "./open_target.ts";
import { nearest_tab } from "./tab.ts";
import { closes_every_shown_tab, counts_as_visible } from "../shared/tab_visible.ts";
import { browser_last_tab } from "../background/last_tab.ts";
import type { BeforeClose } from "../background/last_tab.ts";
import { record_close_batch } from "../background/close_batches.ts";
import type { RecordBatch } from "../background/close_batches.ts";
import { NEW_NAME_PATTERN } from "../background/session_store.ts";
import { send_tabs_to_workspace } from "./workspace.ts";

export type GroupInfo = { id: number; title: string; collapsed: boolean };

// `hidden`: another workspace's tab.
export type GroupedTab = { id: number; index: number; group_id: number; active: boolean; hidden: boolean; pinned: boolean };

export type TabGroupDeps = GroupDeps & {
  groups_in_window: (window_id: number) => Promise<GroupInfo[]>;
  tabs_in_window: (window_id: number) => Promise<GroupedTab[]>;
  activate: (tab_id: number) => Promise<void>;
  remove: (tab_ids: number[]) => Promise<void>;
  before_close: BeforeClose;
  record_batch: RecordBatch;
  send_to_workspace: (ctx: CommandContext, tab_ids: number[], name: string, options: { follow: boolean; whole_group: true }) => Promise<void>;
};

// The colors Firefox offers for a tab group, as `tabGroups.Color` lists them.
export const GROUP_COLORS = ["blue", "cyan", "grey", "green", "orange", "pink", "purple", "red", "yellow"] as const;

// The first tab of each group, in strip order.
export function group_stops(tabs: GroupedTab[]): GroupedTab[] {
  const seen = new Set<number>();
  return [...tabs]
    .sort((a, b) => a.index - b.index)
    .filter((tab) => tab.group_id !== -1 && !seen.has(tab.group_id) && seen.add(tab.group_id));
}

// A group's place is the order of its first tab. A tab in no group sits between the groups before and after it, so `next` from it
// lands on the first group after it and `prev` on the last group before it.
export function pick_group_stop(stops: GroupedTab[], current: GroupedTab, steps: number): GroupedTab | undefined {
  if (stops.length === 0) return undefined;
  const own_rank = stops.findIndex((stop) => stop.group_id === current.group_id);
  const before = stops.filter((stop) => stop.index < current.index).length;
  const target = own_rank >= 0 ? own_rank + steps : steps > 0 ? before + steps - 1 : before + steps;
  return stops[((target % stops.length) + stops.length) % stops.length];
}

// Every command acts on the line's own tab and that tab's group. Selected tabs are not passed to commands, so there is no many-tab form yet.
export function make_tab_group_handlers(deps: TabGroupDeps) {
  async function group_and_tab_of_current(ctx: CommandContext): Promise<{ group: GroupInfo; groups: GroupInfo[]; info: GroupTabInfo }> {
    const [info] = await deps.tab_infos([require_tab_id(ctx)]);
    if (!info) throw new RuntimeRefusal("the active tab is gone");
    const groups = await deps.groups_in_window(info.window_id);
    const group = groups.find((candidate) => candidate.id === info.group_id);
    if (!group) throw new RuntimeRefusal("the tab is in no group");
    return { group, groups, info };
  }

  // A hidden member is another workspace's tab, which no command here takes along.
  const shown_members = async (group: GroupInfo, window_id: number): Promise<{ tabs: GroupedTab[]; members: GroupedTab[] }> => {
    const tabs = await deps.tabs_in_window(window_id);
    return { tabs, members: tabs.filter((tab) => tab.group_id === group.id && counts_as_visible(tab)) };
  };

  const group_of_current = async (ctx: CommandContext): Promise<GroupInfo> => (await group_and_tab_of_current(ctx)).group;

  const collapse_to = async (ctx: CommandContext, collapsed: (group: GroupInfo) => boolean) => {
    const group = await group_of_current(ctx);
    await set_group(deps, group.id, { collapsed: collapsed(group) });
  };

  // Collapsed target: expand it first, so focus lands on a tab the strip shows. Firefox leaves the active tab of a collapsed group visible
  // but the rest hidden, and a collapsed group with focus inside reads as a bug.
  async function go_to_group(ctx: CommandContext, direction: 1 | -1, count: number): Promise<void> {
    const [info] = await deps.tab_infos([require_tab_id(ctx)]);
    if (!info) throw new RuntimeRefusal("the active tab is gone");
    const window_tabs = await deps.tabs_in_window(info.window_id);
    const current = window_tabs.find((tab) => tab.id === info.id);
    if (!current) throw new RuntimeRefusal("the active tab is gone");
    const target = pick_group_stop(group_stops(window_tabs), current, direction * count);
    if (!target) throw new RuntimeRefusal("this window has no tab groups");
    const group = (await deps.groups_in_window(info.window_id)).find((candidate) => candidate.id === target.group_id);
    if (group?.collapsed) await set_group(deps, group.id, { collapsed: false });
    await deps.activate(target.id);
  }

  // The group a typed title names among the groups with a tab this workspace shows, or the tab's own group for an empty text.
  async function named_group(ctx: CommandContext, text: string): Promise<{ group: GroupInfo; groups: GroupInfo[]; info: GroupTabInfo }> {
    if (text === "") return group_and_tab_of_current(ctx);
    const [info] = await deps.tab_infos([require_tab_id(ctx)]);
    if (!info) throw new RuntimeRefusal("the active tab is gone");
    const groups = await deps.groups_in_window(info.window_id);
    const joinable = groups_with_shown_tab(groups, await deps.tabs_in_window(info.window_id));
    const match = find_group(joinable, text);
    if (match.kind === "ambiguous") throw new RuntimeRefusal(`several groups are titled "${text}", name one with its id, for example "${text} #${match.ids[0]}"`);
    if (match.kind === "none") throw new RuntimeRefusal(`no group "${text}" in this workspace`);
    return { group: joinable.find((group) => group.id === match.id)!, groups, info };
  }

  // The group a command acts on. The validator fills an omitted optional string with "", so a blank `id` or `group` means omitted. A group id wins over a title, and neither needs the line's tab to sit in the group. An id reads the window from the group itself, so the line's tab may be gone: a list that closes several groups closes the one holding the line's tab first, and the next call still runs.
  async function chosen_group(ctx: CommandContext, args: { group: string; id: string }): Promise<{ group: GroupInfo; groups: GroupInfo[]; info: Pick<GroupTabInfo, "id" | "window_id">; chosen: boolean }> {
    const id = args.id.trim();
    if (id === "") return { ...(await named_group(ctx, args.group.trim())), chosen: args.group.trim() !== "" };
    const window_id = await deps.group_window(Number(id));
    if (window_id === undefined || (ctx.window_id !== undefined && window_id !== ctx.window_id)) throw new RuntimeRefusal(`no group ${id} in this window`);
    const groups = await deps.groups_in_window(window_id);
    const group = groups.find((candidate) => String(candidate.id) === id);
    if (!group) throw new RuntimeRefusal(`no group ${id} in this window`);
    return { group, groups, info: { id: ctx.tab_id ?? -1, window_id }, chosen: true };
  }

  return {
    add: async (ctx: CommandContext, args: { group: string }) => {
      const tab_id = require_tab_id(ctx);
      const text = args.group.trim();
      if (text === "") {
        await group_tabs(deps, [tab_id]);
        return;
      }
      const [info] = await deps.tab_infos([tab_id]);
      if (!info) throw new RuntimeRefusal("the active tab is gone");
      const joinable = groups_with_shown_tab(await deps.groups_in_window(info.window_id), await deps.tabs_in_window(info.window_id));
      const match = find_group(joinable, text);
      if (match.kind === "ambiguous") throw new RuntimeRefusal(`several groups are titled "${text}", name one with its id, for example "${text} #${match.ids[0]}"`);
      if (match.kind === "found") {
        if (info.group_id !== match.id) await group_tabs(deps, [tab_id], { group_id: match.id });
        return;
      }
      await group_tabs(deps, [tab_id], { title: text });
    },
    remove: async (ctx: CommandContext) => {
      await group_of_current(ctx);
      await ungroup_tabs(deps, [require_tab_id(ctx)]);
    },
    close: async (ctx: CommandContext, args: { group: string; id: string }) => {
      const { group, groups, info, chosen } = await chosen_group(ctx, args);
      const { tabs, members } = await shown_members(group, info.window_id);
      // A group chosen by name or id may not hold the line's tab, and focus then moves from the group's first shown tab.
      const current = members.find((tab) => tab.id === info.id) ?? (chosen ? members[0] : undefined);
      if (!current) throw new RuntimeRefusal(chosen ? "the group has no shown tab" : "the tab left its group");
      const member_ids = members.map((tab) => tab.id);
      // A group of every shown tab ends the shown workspace, and the window shows the one used last. Firefox would close the window.
      await deps.before_close(info.window_id, member_ids, async (outcome, fresh_ids) => {
        // The outcome counts other closes under way too, and a group that leaves a shown tab is never refused for those.
        if (outcome === "closes_window" && closes_every_shown_tab(tabs, member_ids)) throw new RuntimeRefusal("the group holds every shown tab in the window, use Wc to close the window");
        // Focus moves first, as in tab.close, so Firefox does not pick its own tab after the close. Only an active tab in the group needs it.
        // A tab in a collapsed group is a poor target (see go_to_group), so it counts only when no other tab is outside.
        const collapsed_ids = new Set(groups.filter((candidate) => candidate.collapsed).map((candidate) => candidate.id));
        const outside_group = (tab: GroupedTab) => tab.group_id !== group.id && !tab.hidden;
        const outside = nearest_tab(tabs, current.index, (tab) => outside_group(tab) && !collapsed_ids.has(tab.group_id)) ?? nearest_tab(tabs, current.index, outside_group);
        if (outcome !== "ends_workspace" && outside && members.some((tab) => tab.active)) await deps.activate(outside.id);
        await deps.record_batch(fresh_ids, () => deps.remove(fresh_ids));
      });
    },
    // The kept group always holds a shown tab, so the window never closes and the outcome is always "stays".
    close_others: async (ctx: CommandContext, args: { group: string }) => {
      const { group, info } = await named_group(ctx, args.group.trim());
      const { tabs, members } = await shown_members(group, info.window_id);
      if (members.length === 0) throw new RuntimeRefusal("the group has no shown tab");
      const closing_ids = tabs.filter((tab) => counts_as_visible(tab) && !tab.pinned && tab.group_id !== group.id).map((tab) => tab.id);
      await deps.before_close(info.window_id, closing_ids, async (_outcome, fresh_ids) => {
        // Focus moves into the kept group first, as in tab.close, so Firefox does not pick its own tab after the close.
        const active = tabs.find((tab) => tab.active);
        if (active && closing_ids.includes(active.id)) {
          if (group.collapsed) await set_group(deps, group.id, { collapsed: false });
          await deps.activate(nearest_tab(members, active.index, () => true)!.id);
        }
        await deps.record_batch(fresh_ids, () => deps.remove(fresh_ids));
      });
    },
    send: async (ctx: CommandContext, args: { workspace: string; follow: boolean }) => {
      const { group, info } = await group_and_tab_of_current(ctx);
      const { members } = await shown_members(group, info.window_id);
      if (!members.some((tab) => tab.id === info.id)) throw new RuntimeRefusal("the tab left its group");
      await deps.send_to_workspace({ ...ctx, window_id: info.window_id }, members.map((tab) => tab.id), args.workspace, { follow: args.follow, whole_group: true });
    },
    name: async (ctx: CommandContext, args: { title: string; group: string; id: string }) => {
      const { group } = await chosen_group(ctx, args);
      await set_group(deps, group.id, { title: args.title.trim() });
    },
    collapse: (ctx: CommandContext) => collapse_to(ctx, () => true),
    expand: (ctx: CommandContext) => collapse_to(ctx, () => false),
    toggle: (ctx: CommandContext) => collapse_to(ctx, (group) => !group.collapsed),
    color: async (ctx: CommandContext, args: { color: (typeof GROUP_COLORS)[number] }) => {
      const group = await group_of_current(ctx);
      await set_group(deps, group.id, { color: args.color });
    },
    next: (ctx: CommandContext, args: { count: number }) => go_to_group(ctx, 1, args.count),
    prev: (ctx: CommandContext, args: { count: number }) => go_to_group(ctx, -1, args.count),
  };
}

export const browser_tab_group_deps: TabGroupDeps = {
  ...browser_group_deps,
  tabs_in_window: async (window_id) => (await browser.tabs.query({ windowId: window_id })).map((tab) => ({ id: tab.id!, index: tab.index, group_id: tab.groupId ?? -1, active: tab.active, hidden: tab.hidden ?? false, pinned: tab.pinned })),
  activate: async (tab_id) => void (await browser.tabs.update(tab_id, { active: true })),
  remove: (tab_ids) => browser.tabs.remove(tab_ids),
  before_close: browser_last_tab.before_close,
  record_batch: record_close_batch,
  send_to_workspace: send_tabs_to_workspace,
  groups_in_window: async (window_id) => (await browser.tabGroups.query({ windowId: window_id })).map((group) => ({ id: group.id, title: group.title ?? "", collapsed: group.collapsed })),
};

const handlers = make_tab_group_handlers(browser_tab_group_deps);

const GROUP_ID_PARAM = { name: "id", type: "string", optional: true, pattern: "^\\d+$", description: "Act on the group with this id." } as const satisfies ParamDef;

define("tabgroup.add", {
  label: "Add tab to group",
  intent: "Put the tab in a tab group. Name an existing group of this workspace to join it, or a new title to start a group with that title. A group that has no tab in this workspace is not listed, and its name starts a new group. A window without workspaces lists all its groups. With no name it starts an untitled group. Pinned tabs cannot join a group. When several groups share a title, name one with its id suffix, as the completion shows.",
  params: [{ name: "group", type: "string", rest: true, main: true, optional: true, values: { from: "groups" }, description: "Join a group here, or start one with this title." }],
  bridge: false,
  runs_in: "background",
  run: (ctx, args) => handlers.add(ctx, args),
});

define("tabgroup.remove", {
  label: "Remove tab from group",
  intent: "Take the tab out of its tab group. The tab stays where it is.",
  bridge: false,
  runs_in: "background",
  run: (ctx) => handlers.remove(ctx),
});

define("tabgroup.close", {
  label: "Close tab group",
  intent: "Close the tab group and every shown tab in it. The group is the one that holds the tab, or the named one, or the one with the given id. Focus first moves to the nearest tab outside the group. When the group holds every shown tab, the window shows the workspace used last first, and the command refuses when there is none.",
  params: [{ name: "group", type: "string", rest: true, main: true, optional: true, values: { from: "groups" }, description: "Close the group of this title." }, GROUP_ID_PARAM],
  bridge: false,
  runs_in: "background",
  modes: ["normal", "list_group"],
  run: (ctx, args) => handlers.close(ctx, args),
});

define("tabgroup.close_others", {
  label: "Close other tab groups",
  intent: "Close every tab outside the tab group. The group is the one that holds the tab, or the named one. Every other shown tab of the window closes, also tabs in no group and in collapsed groups. Pinned tabs and the tabs of other workspaces stay. When the active tab closes, focus first moves into the kept group. A tab in no group refuses with no name.",
  params: [{ name: "group", type: "string", rest: true, main: true, optional: true, values: { from: "groups" }, description: "Keep the group of this title." }],
  bridge: false,
  runs_in: "background",
  run: (ctx, args) => handlers.close_others(ctx, args),
});

define("tabgroup.workspace", {
  label: "Send the tab group to a workspace",
  intent: "Send the tab group to the named workspace, or start one. The group is the one that holds the tab. It stays a group, also when it holds one tab. The other rules are those of tab.act workspace.",
  params: [
    { name: "workspace", type: "string", rest: true, main: true, pattern: NEW_NAME_PATTERN, values: { from: "send_workspaces" }, description: "Send to, or start, the workspace of this name." },
    { name: "follow", type: "bool", default: false, description: "Show that workspace too." },
  ],
  bridge: false,
  runs_in: "background",
  // A replay would send the group of the tab the window shows next.
  repeatable: false,
  run: (ctx, args) => handlers.send(ctx, args),
});

define("tabgroup.name", {
  label: "Name tab group",
  intent: "Set the title of a tab group. The group is the one that holds the tab, or the named one, or the one with the given id. An empty title clears it.",
  params: [
    { name: "title", type: "string", rest: true, main: true, optional: true, description: "Set this title." },
    { name: "group", type: "string", optional: true, values: { from: "groups" }, description: "Name the group of this title, not the tab's own." },
    GROUP_ID_PARAM,
  ],
  bridge: false,
  runs_in: "background",
  modes: ["normal", "list_group"],
  run: (ctx, args) => handlers.name(ctx, args),
});

define("tabgroup.collapse", {
  label: "Collapse tab group",
  intent: "Collapse the tab group that holds the tab.",
  bridge: false,
  runs_in: "background",
  run: (ctx) => handlers.collapse(ctx),
});

define("tabgroup.expand", {
  label: "Expand tab group",
  intent: "Expand the tab group that holds the tab.",
  bridge: false,
  runs_in: "background",
  run: (ctx) => handlers.expand(ctx),
});

define("tabgroup.toggle", {
  label: "Toggle tab group",
  intent: "Collapse the tab group, or expand it when collapsed.",
  bridge: false,
  runs_in: "background",
  run: (ctx) => handlers.toggle(ctx),
});

define("tabgroup.color", {
  label: "Color tab group",
  intent: "Set the color of the tab group that holds the tab.",
  params: [{ name: "color", type: "enum", values: [...GROUP_COLORS], description: Object.fromEntries(GROUP_COLORS.map((color) => [color, `Set the color to ${color}.`])) }],
  bridge: false,
  runs_in: "background",
  run: (ctx, args) => handlers.color(ctx, args),
});

const group_count_param = { name: "count", type: "int", min: 1, default: 1, description: "Move over this many groups." } as const;

define("tabgroup.next", {
  label: "Next tab group",
  intent: "Switch to the next tab group. It goes to its first tab and wraps from the last group to the first. A collapsed target group expands. A count prefix moves over that many groups.",
  params: [group_count_param],
  bridge: false,
  runs_in: "background",
  count: { param: "count" },
  run: (ctx, args) => handlers.next(ctx, args),
});

define("tabgroup.prev", {
  label: "Previous tab group",
  intent: "Switch to the previous tab group. It goes to its first tab and wraps from the first group to the last. A collapsed target group expands. A count prefix moves over that many groups.",
  params: [group_count_param],
  bridge: false,
  runs_in: "background",
  count: { param: "count" },
  run: (ctx, args) => handlers.prev(ctx, args),
});
