// Workspaces: several sets of tabs in one window, one set shown at a time. Pure: the name registry, the reconcile plan and the switch plan.
// The browser calls, the events and the per-window turns are in `workspace_browser.ts`. Behavior: `docs/design/interfaces_tabs.md`, "Workspaces".

import { RuntimeRefusal } from "../shared/command.ts";
import { counts_as_visible } from "./tab_visual.ts";

// The `sessions` values. A tab holds only its workspace id and the window holds the id it shows, so a rename touches no tab.
export const WORKSPACE_TAB_VALUE = "workspace";
export const ACTIVE_WORKSPACE_WINDOW_VALUE = "workspace_active";
// The workspace the window showed before the one it shows now, for `workspace.last`.
export const PREVIOUS_WORKSPACE_WINDOW_VALUE = "workspace_previous";
export const LEFT_WORKSPACES_WINDOW_VALUE = "workspace_left_at";

// `num` is the workspace's number across all windows. It is optional so a registry written before numbers, or by a build that does not
// know them, still reads: the next reconcile numbers the entries that lack one.
export type WorkspaceEntry = { id: string; name: string; num?: number };

// The array keeps creation order, which numbers are given in.
export type StoredWorkspaces = { v: 1; workspaces: WorkspaceEntry[] };

const is_entry = (value: unknown): value is WorkspaceEntry => {
  const entry = value as Partial<WorkspaceEntry> | null;
  return typeof entry?.id === "string" && typeof entry.name === "string";
};

const is_number = (num: unknown): num is number => typeof num === "number" && Number.isInteger(num) && num >= 1;

const without_num = ({ num: _num, ...rest }: WorkspaceEntry): WorkspaceEntry => rest;

export function read_registry(stored: unknown): WorkspaceEntry[] {
  if (stored === undefined || stored === null) return [];
  const value = stored as Partial<StoredWorkspaces>;
  // A newer version may hold a shape this code cannot keep. Refusing keeps a later write from destroying it.
  if (value.v !== 1 || !Array.isArray(value.workspaces)) throw new RuntimeRefusal("The saved workspace names have a format this version cannot read");
  // A number that is not a whole number of 1 or more is dropped. A number two entries hold stays: only `with_numbers` knows which of them is live.
  return value.workspaces.filter(is_entry).map((entry) => (entry.num === undefined || is_number(entry.num) ? entry : without_num(entry)));
}

export const registry_value = (entries: readonly WorkspaceEntry[]): StoredWorkspaces => ({ v: 1, workspaces: [...entries] });

const same_name = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export const find_by_name = (entries: readonly WorkspaceEntry[], name: string): WorkspaceEntry | undefined => entries.find((entry) => same_name(entry.name, name));

// The smallest whole number no workspace is called, so unnamed workspaces read 1, 2, 3.
export function default_name(entries: readonly WorkspaceEntry[]): string {
  for (let number = 1; ; number += 1) if (!find_by_name(entries, String(number))) return String(number);
}

// The lowest number no live workspace holds. A workspace that has no open tab holds none.
export function free_number(entries: readonly WorkspaceEntry[], live: ReadonlySet<string>): number {
  const held = new Set(entries.flatMap((entry) => (live.has(entry.id) && entry.num !== undefined ? [entry.num] : [])));
  let number = 1;
  while (held.has(number)) number += 1;
  return number;
}

// Adds an entry that takes the lowest free number. The dead entry that held that number loses it: a workspace with no open tab gives its
// number up at once. `name_for` gets the number, so an unnamed workspace can be called by it.
export function append_numbered(entries: readonly WorkspaceEntry[], live: ReadonlySet<string>, id: string, name_for: (num: number) => string): WorkspaceEntry[] {
  const num = free_number(entries, live);
  return [...entries.map((entry) => (entry.num === num && !live.has(entry.id) ? without_num(entry) : entry)), { id, name: name_for(num), num }];
}

// The name an unnamed workspace gets: its own number when no entry in `held` has that name, else the smallest free number.
export const number_as_name = (num: number, held: readonly WorkspaceEntry[]): string => (find_by_name(held, String(num)) ? default_name(held) : String(num));

// An id found on a tab with no entry (the registry was lost, or a reopened window brought back a pruned workspace) gets a number and an unnamed workspace's name.
// The name must differ from the names of the `named` workspaces, those with a tab in any window. An entry outside `named` that holds the name drops, as at a new workspace.
export function with_ids(entries: readonly WorkspaceEntry[], ids: Iterable<string>, { live, named }: { live: ReadonlySet<string>; named: ReadonlySet<string> }): WorkspaceEntry[] {
  let result = [...entries];
  const live_now = new Set(live);
  const named_now = new Set(named);
  for (const id of ids) {
    if (result.some((entry) => entry.id === id)) continue;
    live_now.add(id);
    named_now.add(id);
    const held = result.filter((entry) => named_now.has(entry.id));
    const added = append_numbered(result, live_now, id, (num) => number_as_name(num, held));
    const name = added.at(-1)!.name;
    result = added.filter((entry, at) => at === added.length - 1 || named_now.has(entry.id) || !same_name(entry.name, name));
  }
  return result;
}

// Gives every live entry that lacks a number the lowest free one, in array order, and repairs a number two entries hold: the live holder
// keeps it, else the earlier one. A dead entry loses its number only when a live entry takes it, so a workspace whose tabs return keeps
// its number when nobody took it. Entries that do not change keep their identity, so a caller can compare for a write.
export function with_numbers(entries: readonly WorkspaceEntry[], live: ReadonlySet<string>): WorkspaceEntry[] {
  const keeper = new Map<number, number>();
  entries.forEach((entry, at) => {
    if (entry.num === undefined) return;
    const kept = keeper.get(entry.num);
    if (kept === undefined || (live.has(entry.id) && !live.has(entries[kept]!.id))) keeper.set(entry.num, at);
  });
  let result = entries.map((entry, at) => (entry.num !== undefined && keeper.get(entry.num) !== at ? without_num(entry) : entry));
  for (const entry of result) {
    if (!live.has(entry.id) || entry.num !== undefined) continue;
    const num = free_number(result, live);
    result = result.map((each) => (each === entry ? { ...each, num } : each.num === num && !live.has(each.id) ? without_num(each) : each));
  }
  return result;
}

// `workspace` is the tab value as read now. Undefined while Firefox has not restored it yet, or for a tab no workspace holds.
// `group_id` is -1 for a tab in no tab group. A close of a `closing` tab is under way. Firefox shows and selects the tab
// while its page asks whether to leave, so it belongs to its workspace until it is gone, but no plan follows it, hides it or counts on it.
export type WorkspaceTab = { id: number; active: boolean; pinned: boolean; hidden: boolean; discarded: boolean; last_accessed: number; group_id: number; workspace: string | undefined; closing: boolean };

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
export function plan_reconcile(window_active: string, all_tabs: readonly WorkspaceTab[], options: ReconcileOptions = {}): ReconcilePlan {
  const tabs = all_tabs.filter((tab) => !tab.closing);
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
  // The target has only closing tabs, so the window cannot show it. `activate` is then one of them.
  closing: boolean;
};

export function plan_switch(target: string, tabs: readonly WorkspaceTab[]): SwitchPlan {
  const own = tabs.filter((tab) => !tab.pinned && tab.workspace === target);
  const staying = own.filter((tab) => !tab.closing);
  return {
    tag_left: tabs.filter((tab) => takes_tag(tab, true)).map((tab) => tab.id),
    activate: last_used(staying.length > 0 ? staying : own)?.id,
    closing: own.length > 0 && staying.length === 0,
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
  const others = tabs.filter((tab) => !tab.closing && !tab.pinned && tab.workspace !== undefined && tab.workspace !== target);
  if (others.length === 0) return undefined;
  return { close: tabs.filter((tab) => !tab.pinned && tab.workspace === target).map((tab) => tab.id), show_first: target === window_active ? last_used(others)?.workspace : undefined };
}

// Closing every workspace of the window but `keep`. The window shows `keep` first when it shows another one, also when the shown one
// holds only pinned tabs and nothing closes. Undefined when `keep` is shown and no other workspace has a tab here, which the command refuses.
export function plan_close_others(keep: string, window_active: string, tabs: readonly WorkspaceTab[]): ClosePlan | undefined {
  const close = tabs.filter((tab) => !tab.closing && !tab.pinned && tab.workspace !== undefined && tab.workspace !== keep).map((tab) => tab.id);
  if (keep !== window_active) return { close, show_first: keep };
  return close.length === 0 ? undefined : { close, show_first: undefined };
}

// One step of a move between windows, in strip order so the tabs keep their order. A group moves whole only when every tab of it
// moves. The moving tabs of a group that also holds other tabs go loose, because the other tabs must stay.
// `tabs` are the group's tabs at the plan, as one can leave the group before its step runs. A group of fewer than `smallest` goes loose. `pair` is a split view, which Firefox moves whole when either tab moves.
export type MoveStep = { group: number; tabs: number[]; smallest: number } | { tab: number } | { pair: [number, number] };

function steps_of_groups(tabs: readonly WorkspaceTab[], moves: (tab: WorkspaceTab) => boolean, smallest_whole_group: number): MoveStep[] {
  const members_of = (group_id: number) => tabs.filter((tab) => tab.group_id === group_id);
  const goes_whole = (group_id: number) => {
    const members = members_of(group_id);
    return members.length >= smallest_whole_group && members.every(moves);
  };
  const steps: MoveStep[] = [];
  const moved_groups = new Set<number>();
  for (const tab of tabs.filter(moves)) {
    if (tab.group_id === -1 || !goes_whole(tab.group_id)) steps.push({ tab: tab.id });
    else if (!moved_groups.has(tab.group_id)) {
      moved_groups.add(tab.group_id);
      steps.push({ group: tab.group_id, tabs: members_of(tab.group_id).map((member) => member.id), smallest: smallest_whole_group });
    }
  }
  return steps;
}

export const plan_move = (workspace_ids: ReadonlySet<string>, tabs: readonly WorkspaceTab[]): MoveStep[] =>
  steps_of_groups(tabs, (tab) => !tab.pinned && tab.workspace !== undefined && workspace_ids.has(tab.workspace), 1);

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
  const can_hold_window = (tab: WorkspaceTab) => can_activate(tab) && !tab.closing;
  const stays = !follow && left.some(can_hold_window);
  const active_at = tabs.findIndex((tab) => tab.active);
  const active_goes = active_at >= 0 && send.has(tabs[active_at]!.id);
  // The rule of `tab.act close`: the nearest tab, the one after on a tie, and a tab of a collapsed group only when no other is left.
  const nearest_outside = (): WorkspaceTab | undefined => {
    const outside = tabs.flatMap((tab, at) => (can_hold_window(tab) && (left.includes(tab) || (tab.pinned && !tab.hidden)) ? [{ tab, distance: Math.abs(at - active_at), after: at > active_at }] : []));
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

// The fewest tabs a group needs to go along with a send of all its tabs. A send of one tab takes it out of its group, also when it is alone there, and a send of the group itself keeps it.
export const SMALLEST_SENT_GROUP = 2;

// The sent tabs that leave their group, in strip order. Only a group that was asked for whole goes along, so no group is in two workspaces.
export function leaving_groups(sent: ReadonlySet<number>, asked: ReadonlySet<number>, tabs: readonly WorkspaceTab[], places: TabPlaces, smallest_group = SMALLEST_SENT_GROUP): number[] {
  const group_of = (tab: WorkspaceTab) => place_id(places, tab, "group_id");
  const goes_whole = (group_id: number) => {
    const members = tabs.filter((tab) => group_of(tab) === group_id);
    return members.length >= smallest_group && members.every((tab) => asked.has(tab.id));
  };
  return tabs.filter((tab) => sent.has(tab.id) && group_of(tab) !== -1 && !goes_whole(group_of(tab))).map((tab) => tab.id);
}

// The moves of a send to another window, for the tabs `plan_send` sends. The groups that go whole are those of `leaving_groups`.
export function plan_send_move(send: ReadonlySet<number>, tabs: readonly WorkspaceTab[], places: TabPlaces, smallest_group = SMALLEST_SENT_GROUP): MoveStep[] {
  const pair_of = (tab_id: number): WorkspaceTab[] => {
    const split_id = places.get(tab_id)?.split_id ?? -1;
    return split_id === -1 ? [] : tabs.filter((tab) => send.has(tab.id) && place_id(places, tab, "split_id") === split_id);
  };
  return steps_of_groups(tabs, (tab) => send.has(tab.id) && !tab.pinned, smallest_group).flatMap((step): MoveStep[] => {
    if (!("tab" in step)) return [step];
    const [first, second] = pair_of(step.tab);
    if (!first || !second) return [step];
    return first.id === step.tab ? [{ pair: [first.id, second.id] }] : [];
  });
}

// Why a split view among the asked tabs cannot go to another window. Only a loose, loaded and shown pair at the end of the strip was measured
// (docs/firefox-behavior.md, "Split view"), so every other case is refused. A pair that would be parted is `parts_split`'s to refuse.
export function pair_refusal(asked: ReadonlySet<number>, tabs: readonly WorkspaceTab[], places: TabPlaces, target_tabs: readonly WorkspaceTab[]): string | undefined {
  const split_of = (tab: WorkspaceTab) => place_id(places, tab, "split_id");
  const asked_splits = new Set(tabs.filter((tab) => asked.has(tab.id)).map(split_of));
  const paired = (tab: WorkspaceTab | undefined) => tab !== undefined && split_of(tab) !== -1 && asked_splits.has(split_of(tab));
  const members = tabs.filter(paired);
  if (members.length === 0) return undefined;
  if (members.some((tab) => tab.pinned)) return "A split view with a pinned tab cannot go to another window. Unpin the tab or end the split view first";
  if (members.some((tab) => tab.hidden)) return "A split view with a hidden tab cannot go to another window. End the split view first";
  if (members.some((tab) => tab.discarded)) return "A split view with an unloaded tab cannot go to another window. Load the tab first";
  const grouped = (tab: WorkspaceTab | undefined) => tab !== undefined && tab.group_id !== -1;
  const beside_group_here = tabs.some((tab, at) => paired(tab) && [tabs[at - 1], tab, tabs[at + 1]].some(grouped));
  const steps = plan_send_move(asked, tabs, places);
  const beside_group_there = steps.some((step, at) => {
    const before = steps[at - 1];
    if ("pair" in step) return before ? "group" in before : grouped(target_tabs.at(-1));
    return "group" in step && before !== undefined && "pair" in before;
  });
  if (beside_group_here || beside_group_there) return "A split view in a tab group or next to one, here or where it would arrive, cannot go to another window. Ungroup the tabs or end the split view first";
  return undefined;
}

// When the window left each workspace it hides, in milliseconds since 1970, or `UNLOAD_PASS_DONE`.
export type LeftTimes = Record<string, number>;

// A workspace is unloaded once per leave, so a page that refuses is not asked again each minute.
export const UNLOAD_PASS_DONE = 0;

export function read_left_times(value: unknown): LeftTimes {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, number] => typeof entry[1] === "number" && Number.isFinite(entry[1]) && entry[1] >= 0));
}

// Wall clock time, so a computer that slept counts the time it slept. 0 minutes is off.
export const is_unload_due = (left_at: number | undefined, now: number, minutes: number): boolean => left_at !== undefined && left_at !== UNLOAD_PASS_DONE && minutes > 0 && now - left_at >= minutes * 60_000;

// A pinned tab is in no workspace and the tabs of the shown one are in use, so neither unloads.
export const is_unload_candidate = (tab: Pick<WorkspaceTab, "hidden" | "pinned" | "discarded">): boolean => tab.hidden && !tab.pinned && !tab.discarded;

export type DueWorkspace = { workspace: string; left_at: number; tab_ids: number[] };

// `left` is the window's value as it must read from now on. A hidden workspace with no time, or with one the clock was set back from, starts now.
export function plan_unload(shown: string, tabs: readonly WorkspaceTab[], left_before: Readonly<LeftTimes>, now: number, minutes: number): { left: LeftTimes; due: DueWorkspace[] } {
  const hidden_ids = [...workspaces_in(tabs.filter((tab) => !tab.pinned))].filter((id) => id !== shown);
  const left = Object.fromEntries(hidden_ids.map((id) => [id, Math.min(left_before[id] ?? now, now)]));
  const due = hidden_ids
    .filter((id) => is_unload_due(left[id], now, minutes))
    .map((id) => ({ workspace: id, left_at: left[id]!, tab_ids: tabs.filter((tab) => tab.workspace === id && is_unload_candidate(tab)).map((tab) => tab.id) }))
    .filter(({ tab_ids }) => tab_ids.length > 0);
  return { left, due };
}

export type WorkspaceSlot = { num: number; name: string };

// A workspace as a number key, the `w` panel and the pickers read it. `here`: this window holds a tab of it or shows it. `current`: this window shows it. `muted`: another
// window shows it and this one holds none of its tabs, so nothing here can switch to it. `detail` is read for the pickers only: the `w` panel
// draws in the page and never gets a title.
export type WorkspaceRow = WorkspaceSlot & { id: string; count: number; sound: boolean; here: boolean; current: boolean; muted: boolean; detail?: WorkspaceDetail };

// `groups` are the titles of the tab groups the workspace's tabs sit in, in strip order. `last_title`, `last_used` and `last_favicon` are those of its most recently used tab.
export type WorkspaceDetail = { groups: string[]; last_title: string | undefined; last_used: number | undefined; last_favicon?: string };

export type ReorderPlan = { kind: "shift"; direction: "earlier" | "later"; steps: number } | { kind: "set"; number: number };

// `entries` undefined: nothing to write, and `text` says why. `refused`: the key could not act at all.
export type Reordered = { entries: WorkspaceEntry[] | undefined; text: string; refused: boolean };

// A workspace whose name is its number is unnamed, so it takes its new number as its name. A name no longer one of the old numbers is the user's.
// A user name that equals the number cannot be told from an unnamed one, so it follows too. Every proposal is checked against the names the
// entries end with, because a carry can put a name on two entries: a proposal another entry ends up holding is dropped, until nothing changes.
// `entries` are the ones that hold their names, so the name of a workspace with no open tab stops nobody.
function followed_names(entries: readonly WorkspaceEntry[], renumbered: ReadonlyMap<string, number>): Map<string, string> {
  const proposals = new Map<string, string>();
  for (const entry of entries) {
    const num = renumbered.get(entry.id);
    if (num !== undefined && entry.num !== undefined && entry.name === String(entry.num)) proposals.set(entry.id, String(num));
  }
  const final_name = (entry: WorkspaceEntry) => proposals.get(entry.id) ?? entry.name;
  for (let dropped = true; dropped; ) {
    dropped = false;
    for (const [id, name] of proposals) {
      if (!entries.some((other) => other.id !== id && same_name(final_name(other), name))) continue;
      proposals.delete(id);
      dropped = true;
    }
  }
  return proposals;
}

// The new numbers in one result, for `workspace.shift` and `workspace.number`. `entries` is as `with_numbers` left it. Only live
// workspaces are partners and the numbers of the others stay, so gaps stay. A number only a dead entry held is free: the dead entry loses it.
// `named` are the workspaces that keep their names, so an entry outside it that holds a name a workspace takes here drops, as at a new workspace.
export function reorder_numbers(entries: readonly WorkspaceEntry[], { live, named }: { live: ReadonlySet<string>; named: ReadonlySet<string> }, current_id: string, plan: ReorderPlan): Reordered {
  const current = entries.find((entry) => entry.id === current_id);
  const refuse = (text: string): Reordered => ({ entries: undefined, text, refused: true });
  if (current?.num === undefined) return refuse("This workspace has no number yet");
  const renumbered = new Map<string, number>();
  const losing = new Set<string>();
  if (plan.kind === "shift") {
    const line = entries.filter((entry) => live.has(entry.id) && entry.num !== undefined).toSorted((a, b) => a.num! - b.num!);
    const at = line.findIndex((entry) => entry.id === current_id);
    const way = plan.direction === "later" ? 1 : -1;
    const room = way > 0 ? line.length - 1 - at : at;
    if (room === 0) return refuse(`${current.name} is already the ${way > 0 ? "last" : "first"}`);
    const steps = Math.min(plan.steps, room);
    // Each workspace passed takes the number of the one before it on the way back, and the mover takes the last one's number.
    for (let step = 1; step <= steps; step += 1) renumbered.set(line[at + way * step]!.id, line[at + way * (step - 1)]!.num!);
    renumbered.set(current_id, line[at + way * steps]!.num!);
  } else {
    if (current.num === plan.number) return { entries: undefined, text: `${current.name} is already number ${plan.number}`, refused: false };
    renumbered.set(current_id, plan.number);
    const holder = entries.find((entry) => entry.id !== current_id && entry.num === plan.number && live.has(entry.id));
    if (holder) renumbered.set(holder.id, current.num);
    else for (const entry of entries) if (entry.num === plan.number && entry.id !== current_id) losing.add(entry.id);
  }
  const names = followed_names(entries.filter((entry) => named.has(entry.id)), renumbered);
  const taken = [...names.values()];
  const kept = entries.filter((entry) => named.has(entry.id) || !taken.some((name) => same_name(entry.name, name)));
  const result = kept.map((entry) => {
    const num = renumbered.get(entry.id);
    if (num !== undefined) return { ...entry, num, name: names.get(entry.id) ?? entry.name };
    return losing.has(entry.id) ? without_num(entry) : entry;
  });
  const said = result.filter((entry) => renumbered.has(entry.id)).toSorted((a, b) => Number(b.id === current_id) - Number(a.id === current_id));
  const text = said.map((entry, at) => (at === 0 ? `Workspace ${entry.name} is now number ${entry.num}` : `${entry.name} is number ${entry.num}`)).join(", ");
  return { entries: result, text, refused: false };
}

export type PreviousTarget = { id: string } | { refusal: string };

// The workspace `workspace.last` shows: the stored previous one when it still has a tab in this window and is not the shown one, else the
// workspace of this window used last (the rule a close follows). `tabs` are this window's, so no other window is read.
export function previous_target(previous_id: string | undefined, shown_id: string, entries: readonly WorkspaceEntry[], tabs: readonly WorkspaceTab[]): PreviousTarget {
  if (previous_id !== undefined && previous_id !== shown_id && entries.some((entry) => entry.id === previous_id) && workspaces_in(tabs).has(previous_id)) return { id: previous_id };
  const fallback = plan_close(shown_id, shown_id, tabs)?.show_first;
  return fallback === undefined ? { refusal: "This window has no other workspace" } : { id: fallback };
}
