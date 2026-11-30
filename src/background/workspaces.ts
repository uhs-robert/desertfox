// Workspaces: several sets of tabs in one window, one set shown at a time. Pure: the name registry, the reconcile plan and the switch plan.
// The browser calls, the events and the per-window turns are in `workspace_browser.ts`. Behavior: `docs/design/interfaces_tabs.md`, "Workspaces".

import { RuntimeRefusal } from "../shared/command.ts";
import { counts_as_visible } from "./tab_visual.ts";

// The `sessions` values. A tab holds only its workspace id and the window holds the id it shows, so a rename touches no tab.
export const WORKSPACE_TAB_VALUE = "workspace";
export const ACTIVE_WORKSPACE_WINDOW_VALUE = "workspace_active";

export type WorkspaceEntry = { id: string; name: string };

// The array keeps creation order, which slot keys follow.
export type StoredWorkspaces = { v: 1; workspaces: WorkspaceEntry[] };

const is_entry = (value: unknown): value is WorkspaceEntry => {
  const entry = value as Partial<WorkspaceEntry> | null;
  return typeof entry?.id === "string" && typeof entry.name === "string";
};

export function read_registry(stored: unknown): WorkspaceEntry[] {
  if (stored === undefined || stored === null) return [];
  const value = stored as Partial<StoredWorkspaces>;
  // A newer version may hold a shape this code cannot keep. Refusing keeps a later write from destroying it.
  if (value.v !== 1 || !Array.isArray(value.workspaces)) throw new RuntimeRefusal("The saved workspace names have a format this version cannot read");
  return value.workspaces.filter(is_entry);
}

export const registry_value = (entries: readonly WorkspaceEntry[]): StoredWorkspaces => ({ v: 1, workspaces: [...entries] });

const same_name = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export const find_by_name = (entries: readonly WorkspaceEntry[], name: string): WorkspaceEntry | undefined => entries.find((entry) => same_name(entry.name, name));

// The smallest whole number no workspace is called, so unnamed workspaces read 1, 2, 3.
export function default_name(entries: readonly WorkspaceEntry[]): string {
  for (let number = 1; ; number += 1) if (!find_by_name(entries, String(number))) return String(number);
}

// An id found on a tab with no entry (the registry was lost, or a reopened window brought back a pruned workspace) gets a default name.
export function with_ids(entries: readonly WorkspaceEntry[], ids: Iterable<string>): WorkspaceEntry[] {
  const result = [...entries];
  for (const id of ids) if (!result.some((entry) => entry.id === id)) result.push({ id, name: default_name(result) });
  return result;
}

// `workspace` is the tab value as read now. Undefined while Firefox has not restored it yet, or for a tab no workspace holds.
// `group_id` is -1 for a tab in no tab group.
export type WorkspaceTab = { id: number; active: boolean; pinned: boolean; hidden: boolean; discarded: boolean; last_accessed: number; group_id: number; workspace: string | undefined };

export const workspaces_in = (tabs: readonly WorkspaceTab[]): Set<string> => new Set(tabs.flatMap((tab) => (tab.workspace === undefined ? [] : [tab.workspace])));

// Pinned tabs belong to every workspace, because Firefox cannot hide them. A hidden untagged tab is never taken: another add-on hid it,
// or Firefox has not restored its value yet. A discarded untagged tab is a restored tab whose value can still arrive, so only a
// deliberate switch takes it.
const takes_tag = (tab: WorkspaceTab, tag_discarded: boolean) => tab.workspace === undefined && !tab.pinned && counts_as_visible(tab) && (tag_discarded || !tab.discarded);

const last_used = (tabs: readonly WorkspaceTab[]): WorkspaceTab | undefined => tabs.reduce<WorkspaceTab | undefined>((best, tab) => (best === undefined || tab.last_accessed > best.last_accessed ? tab : best), undefined);

export type ReconcilePlan = {
  active: string;
  // Untagged tabs that join `active`.
  tag: number[];
  // Pinned tabs that still carry an id. A pinned tab belongs to every workspace, so after an unpin it joins the one shown.
  untag: number[];
  show: number[];
  hide: number[];
  // Set when the active workspace has no tab left: the tab to activate first, after which the plan runs again.
  activate?: number;
};

export type ReconcileOptions = { tag_discarded?: boolean };

// The invariant: the active tab's workspace is the window's active workspace. Whatever activated a hidden tab (a click in the
// hidden tabs menu, a notification, another add-on), the window follows that tab. Pinned tabs keep the window's workspace.
export function plan_reconcile(window_active: string, tabs: readonly WorkspaceTab[], options: ReconcileOptions = {}): ReconcilePlan {
  const current = tabs.find((tab) => tab.active);
  const active = current && !current.pinned && current.workspace !== undefined ? current.workspace : window_active;
  const tag = tabs.filter((tab) => takes_tag(tab, options.tag_discarded === true)).map((tab) => tab.id);
  const own = (tab: WorkspaceTab) => tab.workspace === active || tag.includes(tab.id);
  // A workspace ends when its last tab closes. With only pinned tabs in view, the window moves to the workspace used last.
  if (!tabs.some((tab) => !tab.pinned && own(tab))) {
    const next = last_used(tabs.filter((tab) => !tab.pinned && tab.workspace !== undefined));
    if (next) return { active, tag: [], untag: [], show: [], hide: [], activate: next.id };
  }
  return {
    active,
    tag,
    untag: tabs.filter((tab) => tab.pinned && tab.workspace !== undefined).map((tab) => tab.id),
    show: tabs.filter((tab) => tab.hidden && tab.workspace === active).map((tab) => tab.id),
    // Firefox refuses to hide the active tab without an error, so it stays out of the list.
    hide: tabs.filter((tab) => !tab.hidden && !tab.pinned && !tab.active && tab.workspace !== undefined && tab.workspace !== active).map((tab) => tab.id),
  };
}

export type SwitchPlan = {
  // The tabs the workspace being left takes before it goes: tabs opened since the last reconcile.
  tag_left: number[];
  // The target's last used tab. Undefined when the target has no tab yet, so the switch opens one.
  activate: number | undefined;
};

export function plan_switch(target: string, tabs: readonly WorkspaceTab[]): SwitchPlan {
  return {
    tag_left: tabs.filter((tab) => takes_tag(tab, true)).map((tab) => tab.id),
    activate: last_used(tabs.filter((tab) => !tab.pinned && tab.workspace === target))?.id,
  };
}

export type ClosePlan = {
  // Every tab of the workspace. Pinned tabs belong to all workspaces and stay.
  close: number[];
  // The workspace to show first, because closing the shown workspace would leave Firefox to pick a tab. Undefined when the target is not shown.
  show_first: string | undefined;
};

// The workspace to leave for is the one whose tab was used last, as a switch would pick. Undefined `show_first` for a target that is not
// the window's shown workspace, and for the only workspace, which the command refuses.
export function plan_close(target: string, window_active: string, tabs: readonly WorkspaceTab[]): ClosePlan | undefined {
  const others = tabs.filter((tab) => !tab.pinned && tab.workspace !== undefined && tab.workspace !== target);
  if (others.length === 0) return undefined;
  return { close: tabs.filter((tab) => !tab.pinned && tab.workspace === target).map((tab) => tab.id), show_first: target === window_active ? last_used(others)?.workspace : undefined };
}

// One step of a move between windows, in strip order so the tabs keep their order. A group moves whole only when every tab of it
// moves. The moving tabs of a group that also holds other tabs go loose, because the other tabs must stay.
export type MoveStep = { group: number } | { tab: number };

export function plan_move(workspace_ids: ReadonlySet<string>, tabs: readonly WorkspaceTab[]): MoveStep[] {
  const moves = (tab: WorkspaceTab) => !tab.pinned && tab.workspace !== undefined && workspace_ids.has(tab.workspace);
  const whole = new Set(tabs.filter((tab) => tab.group_id !== -1 && moves(tab)).map((tab) => tab.group_id).filter((group) => tabs.every((tab) => tab.group_id !== group || moves(tab))));
  const steps: MoveStep[] = [];
  const moved_groups = new Set<number>();
  for (const tab of tabs.filter(moves)) {
    if (!whole.has(tab.group_id)) steps.push({ tab: tab.id });
    else if (!moved_groups.has(tab.group_id)) {
      moved_groups.add(tab.group_id);
      steps.push({ group: tab.group_id });
    }
  }
  return steps;
}

// What a send needs of a tab's group and split view, by tab id. -1 is none, as in Firefox. A tab in neither can have no entry.
export type TabPlaces = ReadonlyMap<number, { group_id: number; collapsed: boolean; split_id: number }>;

const place_id = (places: TabPlaces, tab: WorkspaceTab, kind: "group_id" | "split_id") => places.get(tab.id)?.[kind] ?? -1;

// The tabs that keep the shown workspace alive once `leaving` go. Pinned tabs show everywhere, so they keep none. A dormant window has no
// shown workspace yet, and every visible tab counts: one that kept an old id from a window it closed in is still a tab the user sees.
export const tabs_left_behind = (leaving: ReadonlySet<number>, shown: string | undefined, tabs: readonly WorkspaceTab[]): WorkspaceTab[] =>
  tabs.filter((tab) => !leaving.has(tab.id) && !tab.pinned && (shown === undefined ? counts_as_visible(tab) : takes_tag(tab, true) || tab.workspace === shown));

export type SendPlan = {
  send: number[];
  // One tab of a split view goes without its partner. Firefox hides and shows the two together, so the partner would hide with it.
  parts_split: boolean;
  // The untagged tabs that stay take the shown workspace first, so a window that follows the send does not take them along.
  tag_left: number[];
  // The tab to activate before the tabs go. Undefined when the active tab is already where the window ends up.
  activate: number | undefined;
  stays: boolean;
};

// `tabs` is in strip order. `shown` is undefined for a window the send starts with the target as its only workspace. `refused` are tabs Firefox did not activate, so a plan made again picks another.
export function plan_send(asked: ReadonlySet<number>, target: string, shown: string | undefined, tabs: readonly WorkspaceTab[], places: TabPlaces, { follow = false, refused = new Set<number>() as ReadonlySet<number> } = {}): SendPlan {
  const workspace_of = (tab: WorkspaceTab) => tab.workspace ?? (takes_tag(tab, true) ? shown : undefined);
  const sent = tabs.filter((tab) => asked.has(tab.id) && !tab.pinned && workspace_of(tab) !== target);
  const send = new Set(sent.map((tab) => tab.id));
  const split_of = (tab: WorkspaceTab) => place_id(places, tab, "split_id");
  const ends_elsewhere = (tab: WorkspaceTab) => !send.has(tab.id) && workspace_of(tab) !== target;
  const left = tabs_left_behind(send, shown, tabs);
  const can_activate = (tab: WorkspaceTab) => !refused.has(tab.id);
  const stays = !follow && left.some(can_activate);
  const active_at = tabs.findIndex((tab) => tab.active);
  const active_goes = active_at >= 0 && send.has(tabs[active_at]!.id);
  // The rule of `tab.act close`: the nearest tab, the one after on a tie, and a tab of a collapsed group only when no other is left.
  const nearest_outside = (): WorkspaceTab | undefined => {
    const outside = tabs.flatMap((tab, at) => (can_activate(tab) && (left.includes(tab) || (tab.pinned && !tab.hidden)) ? [{ tab, distance: Math.abs(at - active_at), after: at > active_at }] : []));
    const open = outside.filter(({ tab }) => !places.get(tab.id)?.collapsed);
    return (open.length > 0 ? open : outside).toSorted((a, b) => a.distance - b.distance || Number(b.after) - Number(a.after))[0]?.tab;
  };
  const next_active = stays ? (active_goes ? nearest_outside() : undefined) : active_goes ? undefined : last_used(sent.filter(can_activate));
  return {
    send: [...send],
    parts_split: sent.some((tab) => split_of(tab) !== -1 && tabs.some((other) => split_of(other) === split_of(tab) && ends_elsewhere(other))),
    tag_left: left.filter((tab) => tab.workspace === undefined).map((tab) => tab.id),
    activate: next_active?.id,
    stays,
  };
}

// The sent tabs that leave their group, in strip order. Only a group of two or more that was asked for whole goes along, so no group is in two workspaces.
export function leaving_groups(sent: ReadonlySet<number>, asked: ReadonlySet<number>, tabs: readonly WorkspaceTab[], places: TabPlaces): number[] {
  const group_of = (tab: WorkspaceTab) => place_id(places, tab, "group_id");
  const goes_whole = (group_id: number) => {
    const members = tabs.filter((tab) => group_of(tab) === group_id);
    return members.length > 1 && members.every((tab) => asked.has(tab.id));
  };
  return tabs.filter((tab) => sent.has(tab.id) && group_of(tab) !== -1 && !goes_whole(group_of(tab))).map((tab) => tab.id);
}

export type WorkspaceSlot = { slot: number; name: string };

// Slot 1 is the oldest workspace of the window, in creation order, so a slot key keeps its workspace as others come and go.
export function slots_of(entries: readonly WorkspaceEntry[], in_window: ReadonlySet<string>): WorkspaceSlot[] {
  return entries.filter((entry) => in_window.has(entry.id)).map((entry, at) => ({ slot: at + 1, name: entry.name }));
}
