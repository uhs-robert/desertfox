// The browser side of workspaces: the Firefox calls behind `WorkspaceDeps`, one turn queue per window, the reconcile and the commands' steps.
// The plans are pure, in `workspaces.ts`. Behavior: `docs/design/interfaces_tabs.md`, "Workspaces".

import { RuntimeRefusal } from "../shared/command.ts";
import { WORKSPACE_MOVING_STORAGE_KEY, WORKSPACE_SEEN_STORAGE_KEY, WORKSPACES_STORAGE_KEY } from "../shared/config/storage_keys.ts";
import { ignore_refusal, refused_as, warn_and_go } from "../shared/swallow.ts";
import { rank } from "../shared/score.ts";
import { listed_favicon } from "../shared/completion/tab_rows.ts";
import type { SessionItem } from "../shared/messages/content.ts";
import { session_age } from "./session_store.ts";
import type { SessionStorage } from "./session_store.ts";
import { browser_last_tab } from "./last_tab.ts";
import { create_write_queue } from "./store_turns.ts";
import { record_close_batch } from "./close_batches.ts";
import type { RecordBatch } from "./close_batches.ts";
import { browser_discard_deps, unload_left_tab } from "./tab_discard.ts";
import { read_recent_window_ids } from "./window_focus.ts";
import { normalize_session_name } from "./session_store.ts";
import { ACTIVE_WORKSPACE_WINDOW_VALUE, append_numbered, find_by_name, is_unload_candidate, is_unload_due, LEFT_WORKSPACES_WINDOW_VALUE, leaving_groups, number_as_name, pair_refusal, plan_close, plan_close_others, plan_move, plan_reconcile, plan_send, plan_send_move, plan_switch, plan_unload, PREVIOUS_WORKSPACE_WINDOW_VALUE, previous_target, read_left_times, read_registry, registry_value, reorder_numbers, SMALLEST_SENT_GROUP, tabs_left_behind, UNLOAD_PASS_DONE, with_ids, with_numbers, WORKSPACE_TAB_VALUE, workspaces_in } from "./workspaces.ts";
import type { DueWorkspace, LeftTimes, MoveStep, ReconcileOptions, ReorderPlan, SendPlan, TabPlaces, WorkspaceEntry, WorkspaceRow, WorkspaceTab } from "./workspaces.ts";

export type WorkspaceDeps = {
  // Undefined for a window that is gone.
  window_of: (window_id: number) => Promise<{ incognito: boolean } | undefined>;
  normal_window_ids: () => Promise<number[]>;
  tabs_of: (window_id: number) => Promise<Omit<WorkspaceTab, "workspace" | "closing">[]>;
  is_closing: (tab_id: number) => boolean;
  read_tag: (tab_id: number) => Promise<string | undefined>;
  write_tag: (tab_id: number, workspace: string) => Promise<void>;
  remove_tag: (tab_id: number) => Promise<void>;
  read_active: (window_id: number) => Promise<string | undefined>;
  write_active: (window_id: number, workspace: string) => Promise<void>;
  // The workspace the window showed before the shown one. Undefined when it has none.
  read_previous: (window_id: number) => Promise<string | undefined>;
  write_previous: (window_id: number, workspace: string) => Promise<void>;
  read_left: (window_id: number) => Promise<LeftTimes>;
  write_left: (window_id: number, left: LeftTimes) => Promise<void>;
  // Reads the tab again and unloads it if it is still a hidden tab of the window with nothing to lose. Firefox answers when the page has
  // saved its state, with no time limit, so a hung page holds the call.
  unload: (tab_id: number, window_id: number) => Promise<"loading" | undefined>;
  now: () => number;
  // What the tabs of a window say that the tab list does not. By tab id, for the tabs the window holds.
  tab_facts: (window_id: number) => Promise<Map<number, TabFacts>>;
  // Tab group id to title, for the groups of a window.
  group_titles: (window_id: number) => Promise<Map<number, string>>;
  hide: (tab_ids: number[]) => Promise<void>;
  show: (tab_ids: number[]) => Promise<void>;
  activate: (tab_id: number) => Promise<void>;
  create_tab: (window_id: number, options?: { active: boolean }) => Promise<number>;
  remove: (tab_ids: number[]) => Promise<void>;
  record_batch: RecordBatch;
  // A move into another window shows the tab and keeps its id and values. Both name the window, because a group call without one
  // acts on the focused window.
  move_group: (group_id: number, window_id: number) => Promise<void>;
  move_tab: (tab_id: number, window_id: number) => Promise<void>;
  // Undefined for a tab that is gone.
  window_of_tab: (tab_id: number) => Promise<number | undefined>;
  // Window ids, the one focused last first.
  recent_window_ids: () => Promise<number[]>;
  places_of: (window_id: number) => Promise<TabPlaces>;
  // Firefox keeps the strip order of the tabs of one call only, and refuses the whole call when a tab is gone.
  ungroup: (tab_ids: number[]) => Promise<void>;
  // Takes a tab that is not active out of Firefox's selection.
  deselect: (tab_id: number) => Promise<void>;
  new_id: () => string;
  local: SessionStorage;
  session: SessionStorage;
};

// The ids each window held at its last reconcile, in `storage.session`, so a tab close can tell which workspace lost its last tab.
type SeenIds = Record<string, string[]>;

// Tab id to the workspace the tab has once it is in window `to`, for the tabs a move sent whose attach has not run yet
// (`WORKSPACE_MOVING_STORAGE_KEY`). `move` tells two moves of one tab apart. An older build wrote no `move`, and one before it the
// workspace id alone.
type MovingTabs = Record<string, string | { workspace: string; to: number; move?: string }>;

// An entry of an older build names no window, so it counts for the one asked about.
const moved_into = (entry: MovingTabs[string], window_id: number | undefined) => (typeof entry === "string" ? { workspace: entry, to: window_id } : entry);

const same_entry = (a: MovingTabs[string] | undefined, b: MovingTabs[string] | undefined) =>
  typeof a === "object" && typeof b === "object" ? a.workspace === b.workspace && a.to === b.to && a.move === b.move : a === b;

// `favicon` is the tab's data: icon when it has a listable one.
type TabFacts = { audible: boolean; title: string; favicon?: string };

// The window that holds a workspace, and whether it shows it.
type Place = { window_id: number; shown: boolean };

export const NO_WORKSPACES = "This window has no workspaces. Start one with :workspace.new";

const TITLE_COLUMNS = 40;
const GROUPS_NAMED = 2;
// Counts letters, not code units, so a cut never splits a surrogate pair.
const cut = (text: string, columns: number) => {
  const letters = [...text];
  return letters.length > columns ? `${letters.slice(0, columns - 1).join("")}…` : text;
};

// A picker row: the sound icon, the last tab's favicon and the number lead the line as in a tab row. The tag keeps the number for a typed number to match. The description holds where the workspace is when this window does not hold it (first, so a narrow line keeps it), then what it holds.
export function picker_item(row: WorkspaceRow, now: number): SessionItem {
  const { groups, last_title, last_used } = row.detail ?? { groups: [], last_title: undefined, last_used: undefined };
  const named = groups.slice(0, GROUPS_NAMED).join(", ");
  const parts = [
    ...(row.muted ? ["shown in another window"] : row.here ? [] : ["in another window"]),
    `${row.count} ${row.count === 1 ? "tab" : "tabs"}`,
    ...(row.sound ? ["sound"] : []),
    ...(groups.length > 0 ? [`groups ${named}${groups.length > GROUPS_NAMED ? ` +${groups.length - GROUPS_NAMED}` : ""}`] : []),
    ...(last_title ? [`last "${cut(last_title, TITLE_COLUMNS)}"`] : []),
    ...(last_used === undefined ? [] : [session_age(last_used, now)]),
  ];
  return { name: row.name, description: parts.join(", "), tag: `#${row.num}`, lead: { num: row.num, ...(row.current && { current: true as const }), ...(row.sound && { sound: true as const }), ...(row.detail?.last_favicon && { favicon: row.detail.last_favicon }) }, ...(row.muted && { muted: true as const }) };
}

// What the wake does with one window that shows no workspace. `target` is undefined for a window with hidden tabs and no active tab of
// a workspace: its own tabs take a workspace first, as in a wake after a close. `splits` are workspaces the window holds that a window
// with more of their tabs keeps, so its tabs move to a new workspace. `strays` are its shown tabs of a workspace that a window with a
// value already shows or hides with more tabs (a closed tab reopened), which join the shown workspace. `workspaces` are all it keeps or splits.
type WakePlan = { window_id: number; tabs: WorkspaceTab[]; target: string | undefined; splits: string[]; strays: Set<number>; workspaces: string[] };

// Every window's plan from one read, so no plan depends on the order of the windows. A window that already shows a workspace keeps it,
// as recovery never rewrites a window that works. Among windows with no value, the one with most tabs keeps it, then the lower window id.
// A tag counts as a stray only when a window that already showed the workspace holds more of its tabs. Windows with a value are never changed.
export function plan_wakes(reads: readonly { window_id: number; shown: string | undefined; tabs: WorkspaceTab[] }[]): WakePlan[] {
  const windows = reads.map((read) => {
    const counts = new Map<string, number>();
    for (const tab of read.tabs) if (!tab.pinned && !tab.closing && tab.workspace !== undefined) counts.set(tab.workspace, (counts.get(tab.workspace) ?? 0) + 1);
    return { ...read, counts };
  });
  const keeper_of = (workspace: string) =>
    windows
      .filter(({ counts, shown }) => counts.has(workspace) || shown === workspace)
      .toSorted((a, b) => Number(b.shown !== undefined) - Number(a.shown !== undefined) || (b.counts.get(workspace) ?? 0) - (a.counts.get(workspace) ?? 0) || a.window_id - b.window_id)[0]!;
  return windows.flatMap(({ window_id, shown, tabs, counts }) => {
    if (shown !== undefined) return [];
    const has_hidden = (workspace: string) => tabs.some((tab) => tab.hidden && !tab.pinned && !tab.closing && tab.workspace === workspace);
    // Only shown tabs are strays: a hidden tab of a workspace is a move's arrival, which recovers through the wake or the split.
    const fate = (workspace: string) => {
      const keeper = keeper_of(workspace);
      if (keeper.window_id === window_id) return "keep";
      return keeper.shown !== undefined && (keeper.counts.get(workspace) ?? 0) > counts.get(workspace)! && !has_hidden(workspace) ? "stray" : "split";
    };
    const own = [...counts.keys()].filter((workspace) => fate(workspace) !== "stray");
    if (own.length === 0) return [];
    const newest = (workspace: string) => Math.max(...tabs.filter((tab) => tab.workspace === workspace).map((tab) => tab.last_accessed));
    const ranked = own.toSorted((a, b) => counts.get(b)! - counts.get(a)! || newest(b) - newest(a) || a.localeCompare(b));
    const active = tabs.find((tab) => tab.active && !tab.pinned && !tab.closing)?.workspace;
    const hidden_own = tabs.some((tab) => tab.hidden && !tab.pinned && !tab.closing && tab.workspace !== undefined && own.includes(tab.workspace));
    const target = active !== undefined && own.includes(active) ? active : hidden_own ? undefined : ranked[0]!;
    const strays = tabs.filter((tab) => !tab.hidden && !tab.pinned && !tab.closing && tab.workspace !== undefined && !own.includes(tab.workspace)).map((tab) => tab.id);
    return [{ window_id, tabs, target, splits: own.filter((workspace) => fate(workspace) === "split"), strays: new Set(target === undefined ? [] : strays), workspaces: own }];
  });
}

export function create_workspaces(deps: WorkspaceDeps) {
  const window_turns = new Map<number, { run: ReturnType<typeof create_write_queue>; unfinished: number }>();
  // The registry and the seen ids are global, so every window's turn writes them through this one queue.
  const registry_turn = create_write_queue();

  function in_window<T>(window_id: number, job: () => Promise<T>): Promise<T> {
    const turn = window_turns.get(window_id) ?? { run: create_write_queue(), unfinished: 0 };
    window_turns.set(window_id, turn);
    turn.unfinished += 1;
    return turn.run(async () => {
      try {
        return await job();
      } finally {
        turn.unfinished -= 1;
      }
    });
  }

  const is_idle = (window_id: number) => (window_turns.get(window_id)?.unfinished ?? 0) === 0;

  const read_entries = async () => read_registry(await deps.local.get(WORKSPACES_STORAGE_KEY));
  const write_entries = (entries: readonly WorkspaceEntry[]) => deps.local.set(WORKSPACES_STORAGE_KEY, registry_value(entries));

  async function tagged_tabs(window_id: number): Promise<WorkspaceTab[]> {
    const tabs = await deps.tabs_of(window_id);
    return Promise.all(tabs.map(async (tab) => ({ ...tab, workspace: await ignore_refusal(deps.read_tag(tab.id)), closing: deps.is_closing(tab.id) })));
  }

  // One tab at a time: a tab that closed meanwhile makes Firefox refuse a whole batch, and nothing would close. One batch, so `u` reopens all.
  const remove_as_batch = (tab_ids: readonly number[]) =>
    deps.record_batch(tab_ids, async () => {
      for (const id of tab_ids) await ignore_refusal(deps.remove([id]));
    });

  // An unloaded tab with no readable value may still get its workspace from session restore, so a workspace close never takes it.
  const unreadable_ids = (tabs: readonly WorkspaceTab[]) => new Set(tabs.filter((tab) => !tab.pinned && tab.workspace === undefined && tab.discarded).map((tab) => tab.id));
  const tab_count = (count: number) => `${count} ${count === 1 ? "tab" : "tabs"}`;

  // Read again just before the write: session restore can fill a tab's value after the first read, and that value wins.
  // Returns false when a value arrived, so the caller plans again with it.
  async function tag_if_untagged(tab_id: number, workspace: string): Promise<boolean> {
    if ((await ignore_refusal(deps.read_tag(tab_id))) !== undefined) return false;
    await ignore_refusal(deps.write_tag(tab_id, workspace));
    return true;
  }

  // The ids a `create` has written to the registry but not yet given a tab, so no other window's name check takes their names.
  const creating = new Set<string>();
  // The workspaces a recovery gives its windows, for the length of the recovery: a window with no value yet shows none of them, so without
  // this their numbers look free. And per window the workspaces the plan keeps there, which a first-workspace start must not take for strays.
  const recovering = new Set<string>();
  const planned_owned = new Map<number, ReadonlySet<string>>();

  // The workspaces a window holds: the one it shows, also with only pinned tabs in view, and those of its tagged tabs. Every check of whether
  // a workspace is open reads this, so they all agree. A dormant window is no workspace's home (a tagged tab there is a closed tab reopened),
  // so it holds none unless the caller counts its tabs.
  async function held_by(window_id: number, { dormant_too = false } = {}): Promise<{ shown: string | undefined; ids: Set<string> } | undefined> {
    const shown = await deps.read_active(window_id);
    if (shown === undefined && !dormant_too) return undefined;
    const ids = workspaces_in(await tagged_tabs(window_id));
    if (shown !== undefined) ids.add(shown);
    return { shown, ids };
  }

  async function held_in_windows({ dormant_too, skip_window }: { dormant_too: boolean; skip_window?: number | undefined }): Promise<Set<string>> {
    const window_ids = (await deps.normal_window_ids()).filter((window_id) => window_id !== skip_window);
    const held = await Promise.all(window_ids.map((window_id) => held_by(window_id, { dormant_too })));
    return new Set(held.flatMap((each) => [...(each?.ids ?? [])]));
  }

  const held_anywhere = (skip_window?: number) => held_in_windows({ dormant_too: true, skip_window });

  // The workspaces that keep their names. A tab in any window keeps one.
  const live_ids = async (skip_window?: number): Promise<Set<string>> => new Set([...creating, ...(await held_anywhere(skip_window))]);

  const hidden_tab_workspaces = async (window_id: number) => workspaces_in((await tagged_tabs(window_id)).filter((tab) => tab.hidden));

  // The workspaces that keep their numbers. A dormant window counts only as `starting_window`, the one about to start workspaces, and only
  // by its hidden tabs: their workspaces are open from then on, while a shown tab can still join the window's first workspace.
  const numbered_live = async (starting_window?: number): Promise<Set<string>> =>
    new Set([...creating, ...recovering, ...(await held_in_windows({ dormant_too: false })), ...(starting_window === undefined ? [] : await hidden_tab_workspaces(starting_window))]);

  const read_moving = async () => ((await deps.session.get(WORKSPACE_MOVING_STORAGE_KEY)) ?? {}) as MovingTabs;
  const change_moving = (change: (moving: MovingTabs) => MovingTabs) => registry_turn(async () => deps.session.set(WORKSPACE_MOVING_STORAGE_KEY, change(await read_moving())));
  // Keeps the entry of a new move that has replaced the one to drop: the attach of the new move has yet to read it.
  const without_entries = (dropped: MovingTabs) => (moving: MovingTabs) => Object.fromEntries(Object.entries(moving).filter(([tab_id, entry]) => !same_entry(entry, dropped[tab_id])));

  // Gives each id on a tab an entry, and ends the workspaces that lost their last tab in this window and have none in another.
  // A window that closes ends nothing: reopening it brings its hidden tabs back.
  const settle_registry = (window_id: number, present: Set<string>) =>
    registry_turn(async () => {
      const seen = ((await deps.session.get(WORKSPACE_SEEN_STORAGE_KEY)) ?? {}) as SeenIds;
      const before = seen[window_id] ?? [];
      const gone = before.filter((id) => !present.has(id));
      if (gone.length > 0 || before.length !== present.size) await deps.session.set(WORKSPACE_SEEN_STORAGE_KEY, { ...seen, [window_id]: [...present] });
      const entries = await read_entries();
      const elsewhere = gone.length === 0 ? new Set<string>() : await live_ids(window_id);
      // The other windows are read only when an entry needs a number or two hold one, so a normal reconcile reads and writes nothing more.
      const held = entries.flatMap((entry) => (entry.num === undefined ? [] : [entry.num]));
      const needs_numbers = [...present].some((id) => !entries.some((entry) => entry.id === id)) || entries.some((entry) => entry.num === undefined && present.has(entry.id)) || new Set(held).size !== held.length;
      const live = needs_numbers ? new Set([...(await numbered_live()), ...present]) : new Set<string>();
      const kept = entries.filter((entry) => !gone.includes(entry.id) || elsewhere.has(entry.id));
      const numbered = needs_numbers ? with_ids(with_numbers(kept, live), present, { live, named: new Set([...(await live_ids()), ...present]) }) : kept;
      if (numbered.length !== entries.length || numbered.some((entry, at) => entry !== entries[at])) await write_entries(numbered);
    });

  // False when only pinned or unloaded tabs are left for the window to stay on, which makes it show the workspace that moves in.
  // With a tab of another workspace selected, the window follows that tab instead.
  async function stays_on_own_tab(window_id: number, first_id: string): Promise<boolean> {
    return (await tagged_tabs(window_id)).some((tab) => !tab.pinned && (tab.workspace === first_id || (tab.active && tab.workspace !== undefined)));
  }

  // A dormant window's start: its untagged visible tabs join `first_id`, which the window then shows. A command also takes discarded
  // tabs. A wake does not, because a restored tab's value can still arrive (the rule `plan_reconcile` keeps).
  async function fill_first_workspace(window_id: number, first_id: string, { tag_discarded }: { tag_discarded: boolean }): Promise<void> {
    const tabs = await tagged_tabs(window_id);
    const discarded = new Set(tabs.filter((tab) => tab.discarded).map((tab) => tab.id));
    for (const tab_id of plan_switch(first_id, tabs).tag_left) if (tag_discarded || !discarded.has(tab_id)) await tag_if_untagged(tab_id, first_id);
    // A dormant window has no seen record, so the reconcile's stray check skips it. Its reopened tabs settle here.
    await settle_strays(window_id, first_id, tabs.filter((tab) => !tab.hidden && !tab.pinned && tab.workspace !== undefined));
    // Before the active value is written: when Firefox refuses the tab, the window stays dormant and the next start tries again.
    if (!tag_discarded && !(await stays_on_own_tab(window_id, first_id))) await tag_if_untagged(await deps.create_tab(window_id, { active: false }).catch(wake_later(window_id)), first_id);
    await deps.write_active(window_id, first_id);
  }

  // The windows the next reconcile may wake: only a window close or a recovery plan (at a start or after a close) sets them, because only the
  // browser module's close move brings another workspace's tabs into a dormant window, and reading every tab's value on each event there would cost every user.
  // It lives only in memory on purpose: it is set and used within one recovery's handling (a refused new tab keeps it for the next reconcile), and losing it leaves the window dormant until the next close or start.
  const wake_wanted = new Set<number>();
  // Only for a refused new tab. After a tab opened, its own event would run the next wake, which opens another, without end.
  const wake_later = (window_id: number) => (refusal: unknown): never => {
    wake_wanted.add(window_id);
    throw refusal;
  };

  // A dormant window starts workspaces as its first `create` would, with the default name, which it then shows.
  async function start_first_workspace(window_id: number, options: { tag_discarded: boolean }): Promise<WorkspaceEntry> {
    const first = await registry_turn(async () => {
      const live = await live_ids();
      const numbered = await numbered_live(window_id);
      const entries = with_numbers(await read_entries(), numbered);
      const held = entries.filter((each) => live.has(each.id));
      const id = deps.new_id();
      const added = append_numbered(entries, new Set([...numbered, id]), id, (num) => number_as_name(num, held));
      const entry = added[added.length - 1]!;
      await write_entries(added.filter((each) => each === entry || live.has(each.id) || !find_by_name([entry], each.name)));
      creating.add(entry.id);
      return entry;
    });
    try {
      await fill_first_workspace(window_id, first.id, options);
    } finally {
      creating.delete(first.id);
    }
    return first;
  }

  // Undefined when the dormant window holds no hidden tab of a workspace. A shown tagged tab alone never wakes it: a closed tab reopened there brings its value back.
  async function wake_if_holding(window_id: number): Promise<string | undefined> {
    if ((await hidden_tab_workspaces(window_id)).size === 0) return undefined;
    return (await start_first_workspace(window_id, { tag_discarded: false })).id;
  }

  // A shown tab with the id of a workspace this window did not hold at its last reconcile and another window holds joins the shown
  // workspace, as a dragged-in tab does. That is a closed tab of another window reopened here. Followed instead, it would make the
  // window show a workspace that another window shows or hides. The tabs of a move to this window are the exception, because they are meant to arrive.
  // Returns true when it found a stray, so the caller reads the window again.
  async function take_strays(window_id: number, window_active: string, tabs: readonly WorkspaceTab[]): Promise<boolean> {
    const strangers = tabs.filter((tab) => !tab.hidden && !tab.pinned && tab.workspace !== undefined && tab.workspace !== window_active);
    if (strangers.length === 0) return false;
    const seen_here = (((await deps.session.get(WORKSPACE_SEEN_STORAGE_KEY)) ?? {}) as SeenIds)[window_id];
    // No record yet: this background has not reconciled the window, or Firefox cleared `storage.session` (an update or a restart).
    // A shown tab of another workspace then is as likely a move cut short as a reopened tab, and keeping its tag loses nothing.
    if (seen_here === undefined) return false;
    const held = new Set(seen_here);
    return settle_strays(window_id, window_active, strangers.filter((tab) => !held.has(tab.workspace!)));
  }

  async function settle_strays(window_id: number, workspace: string, candidates: readonly WorkspaceTab[]): Promise<boolean> {
    const moving = await read_moving();
    const moves_here = (entry: MovingTabs[string] | undefined) => entry !== undefined && moved_into(entry, window_id).to === window_id;
    const owned = planned_owned.get(window_id);
    const new_here = candidates.filter((tab) => !moves_here(moving[tab.id]) && !owned?.has(tab.workspace!));
    if (new_here.length === 0) return false;
    // Not `live_ids`: a workspace this window is creating right now counts as held there, and its own tabs are no strays.
    const elsewhere = await held_anywhere(window_id);
    const strays = new_here.filter((tab) => elsewhere.has(tab.workspace!));
    for (const tab of strays) {
      // The user can drag the tab to another window during the scan, and the attach there decides its workspace.
      const is_unchanged = (await ignore_refusal(deps.read_tag(tab.id))) === tab.workspace;
      if (is_unchanged && (await deps.window_of_tab(tab.id)) === window_id) await ignore_refusal(deps.write_tag(tab.id, workspace));
    }
    // A stray left alone counts too: its old place or value in `candidates` is out of date.
    return strays.length > 0;
  }

  async function reconcile_now(window_id: number, options: ReconcileOptions = {}): Promise<void> {
    const may_wake = wake_wanted.delete(window_id);
    const window = await deps.window_of(window_id);
    if (!window || window.incognito) return;
    const window_active = (await deps.read_active(window_id)) ?? (may_wake ? await wake_if_holding(window_id) : undefined);
    if (window_active === undefined) return;
    let tabs = await tagged_tabs(window_id);
    if (await take_strays(window_id, window_active, tabs)) tabs = await tagged_tabs(window_id);
    let plan = plan_reconcile(window_active, tabs, options);
    if (plan.activate !== undefined) {
      await ignore_refusal(deps.activate(plan.activate));
      tabs = await tagged_tabs(window_id);
      plan = plan_reconcile(window_active, tabs, options);
    }
    let tagged_all = true;
    for (const tab_id of plan.tag) tagged_all = (await tag_if_untagged(tab_id, plan.active)) && tagged_all;
    if (!tagged_all) {
      tabs = await tagged_tabs(window_id);
      plan = plan_reconcile(window_active, tabs, options);
    }
    for (const tab_id of plan.untag) await ignore_refusal(deps.remove_tag(tab_id));
    if (plan.active !== window_active) await set_active(window_id, window_active, plan.active);
    if (plan.show.length > 0) await ignore_refusal(deps.show(plan.show));
    // A tab the user activated after the read is skipped by Firefox without an error. Its onActivated turn runs next and heals it.
    if (plan.hide.length > 0) await ignore_refusal(deps.hide(plan.hide));
    await settle_registry(window_id, new Set([...workspaces_in(tabs), plan.active]));
  }

  // A new entry for the tabs split off workspace `base_id`, named by the first "<name> <n>" from 2 up that no workspace with an open tab holds.
  async function register_split(window_id: number, base_id: string): Promise<WorkspaceEntry> {
    return registry_turn(async () => {
      const live = await live_ids();
      const numbered = await numbered_live(window_id);
      const entries = with_numbers(await read_entries(), numbered);
      const base = entries.find((each) => each.id === base_id)?.name ?? "workspace";
      const is_free = (name: string) => {
        const holder = find_by_name(entries, name);
        return holder === undefined || !live.has(holder.id);
      };
      let suffix = 2;
      while (!is_free(`${base} ${suffix}`)) suffix += 1;
      const id = deps.new_id();
      const added = append_numbered(entries, new Set([...numbered, id]), id, () => `${base} ${suffix}`);
      const entry = added[added.length - 1]!;
      await write_entries(added.filter((each) => each === entry || live.has(each.id) || !find_by_name([entry], each.name)));
      creating.add(entry.id);
      return entry;
    });
  }

  // A window with tagged tabs and no workspace value has lost the value (a swapped session file, a profile tool, a close while the
  // background was down). `plan_wakes` decides every window from one read of all of them, so the order of the windows changes nothing.
  // The trap is the restore order: Firefox restores a window's values with its tabs' values, so a tab that reads its tag proves the
  // window value is back too, and a window whose tags have not arrived stays dormant.
  // Returns the windows whose plan it carried out, so the caller reconciles the others, a planned window that another pass woke first included.
  async function wake_lost_markers(): Promise<Set<number>> {
    // A window that closes during the read has no plan, as in `rows_now`.
    const reads = (
      await Promise.all(
        (await deps.normal_window_ids()).map((window_id) =>
          (async () => ({ window_id, shown: await deps.read_active(window_id), tabs: await tagged_tabs(window_id) }))().catch(warn_and_go("workspace wake read", undefined)),
        ),
      )
    ).flatMap((read) => (read ? [read] : []));
    // In window id order, so the numbers of `<name> 2` and `<name> 3` do not depend on the order Firefox lists the windows.
    const plans = plan_wakes(reads).toSorted((a, b) => a.window_id - b.window_id);
    const handled = new Set<number>();
    const reserved = plans.flatMap((plan) => plan.workspaces).filter((id) => !recovering.has(id));
    for (const id of reserved) recovering.add(id);
    try {
      for (const plan of plans) {
        await in_window(plan.window_id, async () => {
          // Another pass set the value first: the fallback reconciles the window. A wake that fails before the value is written leaves the window dormant until the next close or start, as before this change.
          if ((await deps.read_active(plan.window_id)) !== undefined) return;
          handled.add(plan.window_id);
          const renamed = new Map<string, string>();
          try {
            for (const workspace of plan.splits) renamed.set(workspace, (await register_split(plan.window_id, workspace)).id);
            planned_owned.set(plan.window_id, new Set([...plan.workspaces.filter((id) => !plan.splits.includes(id)), ...renamed.values()]));
            const shown = plan.target === undefined ? undefined : (renamed.get(plan.target) ?? plan.target);
            for (const tab of plan.tabs) {
              const to = (tab.workspace === undefined ? undefined : renamed.get(tab.workspace)) ?? (plan.strays.has(tab.id) ? shown : undefined);
              if (to === undefined) continue;
              // A stray stays one only while another window holds its workspace, which can close after the scan. The next reconcile settles it then.
              if (plan.strays.has(tab.id) && !(await held_anywhere(plan.window_id)).has(tab.workspace!)) continue;
              // Read again, as `settle_strays` does: the user can drag the tab away or a value can arrive after the scan.
              const is_unchanged = (await ignore_refusal(deps.read_tag(tab.id))) === tab.workspace;
              if (is_unchanged && (await deps.window_of_tab(tab.id)) === plan.window_id) await ignore_refusal(deps.write_tag(tab.id, to));
            }
            if (shown === undefined) wake_wanted.add(plan.window_id);
            else await deps.write_active(plan.window_id, shown);
            await reconcile_now(plan.window_id);
          } finally {
            planned_owned.delete(plan.window_id);
            for (const id of renamed.values()) creating.delete(id);
          }
        }).catch(warn_and_go("workspace wake of a lost marker"));
      }
    } finally {
      for (const id of reserved) recovering.delete(id);
    }
    return handled;
  }

  // Every window is planned before any is woken, at a start and after a close alike, so a close's wake cannot give two windows one workspace.
  async function recover_and_reconcile_all(): Promise<void> {
    const planned = await wake_lost_markers().catch(warn_and_go("workspace wake of lost markers", new Set<number>()));
    await Promise.all((await deps.normal_window_ids()).filter((window_id) => !planned.has(window_id)).map(reconcile));
  }

  async function ready_window(window_id: number | undefined): Promise<number> {
    if (window_id === undefined) throw new RuntimeRefusal("No window to act on");
    const window = await deps.window_of(window_id);
    if (!window) throw new RuntimeRefusal("The window is gone");
    if (window.incognito) throw new RuntimeRefusal("Workspaces are not available in private windows");
    return window_id;
  }

  async function active_of(window_id: number): Promise<string> {
    const active = await deps.read_active(window_id);
    if (active === undefined) throw new RuntimeRefusal(NO_WORKSPACES);
    return active;
  }

  // The workspace a rename or a number acts on: the one named, else the one the window shows.
  // The validator fills an omitted optional string with "", so that counts as omitted too.
  // A named one needs no shown workspace, so a window that shows none can still act on it.
  async function target_of(window_id: number, text: string | undefined): Promise<string> {
    const name = normalize_session_name(text ?? "");
    if (name === "") return active_of(window_id);
    const entry = find_by_name(await read_entries(), name);
    if (!entry) throw new RuntimeRefusal(`No workspace named "${name}"`);
    return entry.id;
  }

  // A name held only by a workspace with no open tab is free: the old entry drops, and a window reopened later names that workspace again.
  async function free_name(entries: WorkspaceEntry[], name: string, live: Set<string>, own_id?: string): Promise<WorkspaceEntry[]> {
    const holder = find_by_name(entries, name);
    if (!holder || holder.id === own_id) return entries;
    if (live.has(holder.id)) throw new RuntimeRefusal(`A workspace named "${holder.name}" exists`);
    return entries.filter((entry) => entry !== holder);
  }

  // Every change of the shown workspace goes through here, so `workspace.last` knows where the window came from. The previous workspace is
  // written first: a crash between the two writes leaves it equal to the shown one, which counts as none. A window's first workspace has no
  // old value and writes the active value alone. The time of the leave is last: a crash before it leaves none, and the next unload check sets it.
  async function set_active(window_id: number, from: string, to: string): Promise<void> {
    if (from !== to) await deps.write_previous(window_id, from);
    await deps.write_active(window_id, to);
    const { [to]: _shown, ...left } = await deps.read_left(window_id);
    await ignore_refusal(deps.write_left(window_id, from === to ? left : { ...left, [from]: deps.now() }));
  }

  // Drops the times, so the next unload check starts the workspaces anew.
  async function restart_clocks(window_id: number, workspace_ids: ReadonlySet<string>): Promise<void> {
    const left = await deps.read_left(window_id);
    const kept = Object.entries(left).filter(([id]) => !workspace_ids.has(id));
    if (kept.length < Object.keys(left).length) await ignore_refusal(deps.write_left(window_id, Object.fromEntries(kept)));
  }

  // The windows with an unload pass under way. It lives only in memory on purpose: a pass that a background restart cut short is done
  // again by the next check, because only a finished pass is stored.
  const unloading = new Set<number>();

  // The plan and the mark run in the window's turn, and the unloads outside it, so a hung page never blocks the workspace keys.
  async function unload_left_in(window_id: number, read_minutes: () => Promise<number>): Promise<void> {
    const due = await in_window(window_id, async (): Promise<DueWorkspace[]> => {
      const shown = await deps.read_active(window_id);
      if (shown === undefined || !(await deps.tabs_of(window_id)).some(is_unload_candidate)) return [];
      const left_before = await deps.read_left(window_id);
      const plan = plan_unload(shown, await tagged_tabs(window_id), left_before, deps.now(), await read_minutes());
      const ids = Object.keys(plan.left);
      if (ids.length !== Object.keys(left_before).length || ids.some((id) => plan.left[id] !== left_before[id])) await deps.write_left(window_id, plan.left);
      return plan.due;
    });
    for (const { workspace, left_at, tab_ids } of due) {
      if (!(await unload_workspace(window_id, { workspace, left_at, tab_ids }, read_minutes))) continue;
      await in_window(window_id, async () => {
        const left = await deps.read_left(window_id);
        // Another time means the window left the workspace again meanwhile, and that leave has a pass of its own.
        if (left[workspace] === left_at) await deps.write_left(window_id, { ...left, [workspace]: UNLOAD_PASS_DONE });
      });
    }
  }

  // False when the workspace needs another pass: a tab still loads, or the window showed it, a send reached it or the setting changed meanwhile.
  async function unload_workspace(window_id: number, { workspace, left_at, tab_ids }: DueWorkspace, read_minutes: () => Promise<number>): Promise<boolean> {
    let all_tried = true;
    for (const tab_id of tab_ids) {
      if (!is_unload_due(left_at, deps.now(), await read_minutes())) return false;
      if ((await deps.read_left(window_id))[workspace] !== left_at) return false;
      // Sent to another workspace of this window that is hidden too.
      if ((await ignore_refusal(deps.read_tag(tab_id))) !== workspace) continue;
      if ((await deps.unload(tab_id, window_id)) === "loading") all_tried = false;
    }
    return all_tried;
  }

  // The order keeps a crash safe: up to the window value write the active tab still names the left workspace, so the next reconcile
  // undoes the switch, and after the activation it names the target, so the next reconcile finishes it.
  async function switch_now(window_id: number, target: string): Promise<void> {
    await leave_for(window_id, target);
    await reconcile_now(window_id, { tag_discarded: true });
  }

  // A switch without the reconcile that hides the workspace left. `leaving` are tabs about to go to another window, so none is activated.
  async function leave_for(window_id: number, target: string, leaving: ReadonlySet<number> = new Set()): Promise<void> {
    const left = await active_of(window_id);
    const plan = plan_switch(target, (await tagged_tabs(window_id)).filter((tab) => !leaving.has(tab.id)));
    for (const tab_id of plan.tag_left) await tag_if_untagged(tab_id, left);
    const activate_tab = async () => plan.activate !== undefined && (await accepted(deps.activate(plan.activate)));
    // The user gets to the page that asks whether to leave, and the window keeps its workspace, which must stay shown for a Leave.
    if (plan.closing) return void (await activate_tab());
    await set_active(window_id, left, target);
    if (!(await activate_tab())) await tag_if_untagged(await deps.create_tab(window_id), target);
  }

  // At most one reconcile waits per window: a reconcile reads everything fresh, so a burst of events (a held tab key) needs only one.
  const waiting_reconcile = new Map<number, Promise<void>>();
  function reconcile(window_id: number): Promise<void> {
    const waiting = waiting_reconcile.get(window_id);
    if (waiting) return waiting;
    const queued = in_window(window_id, () => {
      waiting_reconcile.delete(window_id);
      return reconcile_now(window_id);
    }).catch(warn_and_go("workspace reconcile"));
    waiting_reconcile.set(window_id, queued);
    return queued;
  }

  // The window's first workspace is named when this call starts it, so the command can say where the old tabs went.
  type Created = { name: string; first: string | undefined };

  // `started` is true when the send started the target, and `first` names the workspace the tabs that stay took when the send started the window's first one.
  // `other_window` is set for a send to another window, with how many tabs it tried to move there.
  type Sent = { name: string; started: boolean; sent: number; pinned: number; already_there: number; first: string | undefined; stayed: boolean; other_window?: { tried: number } };

  // Registers the new workspace, and the window's first one when it has none. The ids count as live until the caller drops them from `creating`.
  // The order matters: read what is live, take the lowest free number (the dead entry that held it loses it), name an unnamed workspace by
  // its number when that name is free, and only then drop the dead entries that hold the name.
  const register_new = (window_id: number, name: string, { with_first }: { with_first: boolean }) =>
    registry_turn(async () => {
      const live = await live_ids();
      const numbered = await numbered_live(window_id);
      let entries = with_numbers(await read_entries(), numbered);
      if (name !== "") entries = await free_name(entries, name, live);
      // Default numbers count only names a workspace with an open tab holds, and the asked name is held back from the open tabs.
      const held = entries.filter((entry) => live.has(entry.id));
      const added: WorkspaceEntry[] = [];
      const add = (name_for: (num: number) => string) => {
        const id = deps.new_id();
        entries = append_numbered(entries, new Set([...numbered, id]), id, name_for);
        numbered.add(id);
        const entry = entries[entries.length - 1]!;
        added.push(entry);
        return entry;
      };
      const first = with_first ? add((num) => number_as_name(num, name === "" ? held : [...held, { id: "", name }])) : undefined;
      const next = add((num) => (name === "" ? number_as_name(num, first ? [...held, first] : held) : name));
      const kept = entries.filter((entry) => added.includes(entry) || live.has(entry.id) || !find_by_name(added, entry.name));
      await write_entries(kept);
      for (const entry of added) creating.add(entry.id);
      return { first, next };
    });

  // The steps of `create`, `switch_to`, `open`, `close` and `send` run inside the window's turn. `open` chooses between two of them, so the choice and the step share one turn.
  async function create_now(window_id: number, name: string): Promise<Created> {
    const { first, next } = await register_new(window_id, name, { with_first: (await deps.read_active(window_id)) === undefined });
    try {
      if (first) await fill_first_workspace(window_id, first.id, { tag_discarded: true });
      await switch_now(window_id, next.id);
    } finally {
      creating.delete(next.id);
      if (first) creating.delete(first.id);
    }
    return { name: next.name, first: first?.name };
  }

  // By id, so a rename or a swap of numbers while the call waits for its turn cannot show another workspace.
  async function switch_to_now(window_id: number, workspace_id: string): Promise<void> {
    const active = await active_of(window_id);
    const entry = (await read_entries()).find((each) => each.id === workspace_id);
    if (!entry) throw new RuntimeRefusal("The workspace has ended");
    if (entry.id === active) return;
    if (!workspaces_in(await tagged_tabs(window_id)).has(entry.id)) throw new RuntimeRefusal(`Workspace "${entry.name}" is not in this window`);
    await switch_now(window_id, entry.id);
  }

  const accepted = async (call: Promise<void>) => (await ignore_refusal(call.then(() => true))) === true;

  // A tab outside the move can have joined the group since the plan. The group then stays with it, and the tabs of the move go loose.
  // A tab of the plan that left the group goes loose too, unless the user pinned it. Returns the tabs that Firefox took.
  async function move_planned_group({ group, tabs, smallest }: Extract<MoveStep, { group: number }>, planned: ReadonlyMap<number, string>, from: number, to: number): Promise<number[]> {
    const here = await refused_as(deps.tabs_of(from), []);
    const members = here.filter((tab) => tab.group_id === group);
    // A group with no tab here has gone to another window, from where Firefox still takes it.
    const is_large_enough = members.length === 0 || members.length >= smallest;
    const goes_whole = is_large_enough && members.every((tab) => planned.has(tab.id));
    const taken = goes_whole && (await accepted(deps.move_group(group, to))) ? members.map((tab) => tab.id) : [];
    const loose = here.filter((tab) => planned.has(tab.id) && !tab.pinned && (tab.group_id === group ? !goes_whole : tabs.includes(tab.id)));
    for (const tab of loose) if (await accepted(deps.move_tab(tab.id, to))) taken.push(tab.id);
    return taken;
  }

  // Moves the tabs to the window and gives each that arrives its workspace there. Runs inside the turns of both windows. The tabs arrive
  // shown, and the caller hides or shows them in the same turn. Returns how many arrived.
  // No tag is written before the move: a tab Firefox refused would sit in the old window with a workspace of the other one.
  async function carry(workspace_by_tab: ReadonlyMap<number, string>, steps: readonly MoveStep[], from: number, to: number): Promise<number> {
    // Stored before the first move, so the attach events and a background that restarts mid-move give the tabs their workspace.
    const move = deps.new_id();
    const entries: MovingTabs = Object.fromEntries([...workspace_by_tab].map(([tab_id, workspace]) => [tab_id, { workspace, to, move }]));
    await change_moving((moving) => ({ ...moving, ...entries }));
    // One call per tab, pair or group: a tab that closed meanwhile makes Firefox refuse a whole batch.
    // A tab with a step of its own can join a planned group and go with it. Its own step is skipped then, because it takes
    // the tab out of the group, or back from a window the user dragged it to.
    const gone_with_group = new Set<number>();
    for (const step of steps) {
      if ("group" in step) for (const tab_id of await move_planned_group(step, workspace_by_tab, from, to)) gone_with_group.add(tab_id);
      else if ("tab" in step) {
        if (!gone_with_group.has(step.tab)) await ignore_refusal(deps.move_tab(step.tab, to));
      } else for (const tab_id of step.pair) if (!gone_with_group.has(tab_id) && (await deps.window_of_tab(tab_id)) !== to) await ignore_refusal(deps.move_tab(tab_id, to));
    }
    const in_target = new Set((await refused_as(deps.tabs_of(to), [])).map((tab) => tab.id));
    let arrived = 0;
    for (const [tab_id, workspace] of workspace_by_tab) {
      if (!in_target.has(tab_id)) continue;
      // Firefox keeps the values on a move, but can drop the one of an unloaded tab.
      const differs = (await ignore_refusal(deps.read_tag(tab_id))) !== workspace;
      // A tab that closed meanwhile did not arrive. One the user dragged on takes its workspace from the attach of the window it is in.
      if ((await deps.window_of_tab(tab_id)) !== to) continue;
      arrived += 1;
      if (differs) await ignore_refusal(deps.write_tag(tab_id, workspace));
    }
    // The source's time would otherwise wait there for the workspace to come back.
    if (arrived > 0) for (const window_id of [from, to]) await restart_clocks(window_id, new Set(workspace_by_tab.values()));
    // A tab that stayed gets no attach event to take its entry.
    const stayed = Object.fromEntries(Object.entries(entries).filter(([tab_id]) => !in_target.has(Number(tab_id))));
    if (Object.keys(stayed).length > 0) await change_moving(without_entries(stayed));
    return arrived;
  }

  // Sends the tabs of the workspaces from one window to the other, groups whole where they can, as `carry`.
  async function move_workspaces(workspace_ids: ReadonlySet<string>, from: number, to: number): Promise<number> {
    const tabs = await tagged_tabs(from);
    const carried = tabs.filter((tab) => !tab.pinned && tab.workspace !== undefined && workspace_ids.has(tab.workspace));
    if (carried.length === 0) return 0;
    return carry(new Map(carried.map((tab) => [tab.id, tab.workspace!])), plan_move(workspace_ids, tabs), from, to);
  }

  // Both windows' turns, taken in id order, so two moves between the same windows in opposite directions cannot wait on each other.
  function in_windows<T>(window_ids: readonly number[], job: () => Promise<T>): Promise<T> {
    const [first, ...rest] = [...new Set(window_ids)].sort((a, b) => a - b);
    if (first === undefined) return job();
    return in_window(first, () => in_windows(rest, job));
  }

  // The window to check first is the caller's, so a workspace with tabs in two windows (a move cut short) stays where it is shown.
  async function locate(workspace_id: string, first_window: number): Promise<Place | undefined> {
    const window_ids = await deps.normal_window_ids();
    for (const window_id of [first_window, ...window_ids.filter((id) => id !== first_window)]) {
      if (!window_ids.includes(window_id)) continue;
      const held = await held_by(window_id);
      if (held?.ids.has(workspace_id)) return { window_id, shown: held.shown === workspace_id };
    }
    return undefined;
  }

  // The workspaces of the window other than the one it shows, by its tabs. Empty for a dormant window.
  async function hidden_workspaces(window_id: number): Promise<Set<string>> {
    const active = await deps.read_active(window_id);
    if (active === undefined) return new Set();
    return new Set([...workspaces_in(await tagged_tabs(window_id))].filter((id) => id !== active));
  }

  async function bring_now(window_id: number, entry: WorkspaceEntry, from: number): Promise<Created | undefined> {
    // A tab the user selected meanwhile may show the workspace. The reconcile makes the window follow it before the place is read.
    await reconcile_now(from);
    // Checked again inside the turns: since it was found, the workspace can have moved, ended, or been shown by its window.
    const place = await locate(entry.id, from);
    if (place?.window_id !== from) throw new RuntimeRefusal(`Workspace "${entry.name}" moved meanwhile`);
    if (place.shown) throw new RuntimeRefusal(`Workspace ${entry.name} is shown in another window`);
    const first = (await deps.read_active(window_id)) === undefined ? await start_first_workspace(window_id, { tag_discarded: true }) : undefined;
    if ((await move_workspaces(new Set([entry.id]), from, window_id)) === 0) throw new RuntimeRefusal(`Firefox moved no tab of "${entry.name}"`);
    await switch_now(window_id, entry.id);
    return { name: entry.name, first: first?.name };
  }

  // Shows the workspace wherever it is: a workspace of this window shows, and one another window hides moves here. One another window
  // shows is refused: a focus call would do nothing on some desktops, and a refusal tells the user the same on all of them. Undefined when nothing moved.
  async function bring_entry(window_id: number, entry: WorkspaceEntry): Promise<Created | undefined> {
    const place = await locate(entry.id, window_id);
    if (!place) throw new RuntimeRefusal(`Workspace "${entry.name}" has no open tab`);
    if (place.window_id === window_id) return void (await in_window(window_id, () => switch_to_now(window_id, entry.id)));
    // `bring_now` refuses a shown one: before its reconcile, the window can still record a workspace the user has left.
    return in_windows([place.window_id, window_id], () => bring_now(window_id, entry, place.window_id));
  }

  async function entry_named(name: string): Promise<WorkspaceEntry> {
    const entry = find_by_name(await read_entries(), name);
    if (!entry) throw new RuntimeRefusal(`No workspace named "${name}"`);
    return entry;
  }

  const bring = async (window_id: number, name: string) => bring_entry(window_id, await entry_named(name));

  async function other_window(window_id: number): Promise<number | undefined> {
    const others = (await deps.normal_window_ids()).filter((id) => id !== window_id);
    return (await deps.recent_window_ids()).find((id) => others.includes(id)) ?? others[0];
  }

  // The workspace of this window a send asks for, or undefined for a name a send starts. One that another window holds is `send_away_now`'s.
  async function send_target(name: string, shown: string | undefined, tabs: WorkspaceTab[]): Promise<WorkspaceEntry | undefined> {
    const entry = find_by_name(await read_entries(), name);
    if (!entry || (entry.id !== shown && !workspaces_in(tabs).has(entry.id))) return undefined;
    if (shown === undefined) throw new RuntimeRefusal(NO_WORKSPACES);
    return entry;
  }

  // `starts`: always start a workspace, with the next free number as its name when `name` is empty, and refuse a name another one holds. `whole_group`: the tabs are a tab group, which stays one when it holds a single tab.
  type SendOptions = { follow: boolean; starts: boolean; whole_group: boolean };

  const smallest_group = (whole_group: boolean) => (whole_group ? 1 : SMALLEST_SENT_GROUP);

  function whole_splits(plan: SendPlan): SendPlan {
    if (plan.parts_split) throw new RuntimeRefusal("A tab of a split view cannot be sent without the other one. Select both tabs, or end the split view first");
    return plan;
  }

  function tabs_to_send(asked: ReadonlySet<number>, tabs: readonly WorkspaceTab[]): { found: WorkspaceTab[]; pinned: number } {
    const found = tabs.filter((tab) => asked.has(tab.id));
    const pinned = found.filter((tab) => tab.pinned).length;
    if (found.length === 0) throw new RuntimeRefusal("The tabs are not in this window any more");
    if (pinned === found.length) throw new RuntimeRefusal("Pinned tabs show in every workspace, so they cannot be sent to one");
    return { found, pinned };
  }

  // Activating the tab to show comes before any tag, as Firefox cannot hide the active tab. A crash after it has sent nothing, and a crash
  // between two tags leaves every tab in one workspace or the other, which the next reconcile shows and hides.
  // Each id is read again here, inside the turn: a switch that ran first may have hidden the tabs, and a tab may be gone or pinned.
  async function send_now(window_id: number, tab_ids: readonly number[], name: string, { follow, starts, whole_group }: SendOptions): Promise<Sent> {
    const asked = new Set(tab_ids);
    const tabs = await tagged_tabs(window_id);
    const { found, pinned } = tabs_to_send(asked, tabs);
    const shown_before = await deps.read_active(window_id);
    const known = starts ? undefined : await send_target(name, shown_before, tabs);
    const { send: movable } = whole_splits(plan_send(asked, known?.id ?? "", shown_before, tabs, await deps.places_of(window_id)));
    if (known && movable.length === 0) throw new RuntimeRefusal(found.length - pinned === 1 ? `The tab is already in workspace "${known.name}"` : `The tabs are already in workspace "${known.name}"`);
    // A dormant window that sends everything needs no first workspace: none of its tabs stays to be in it.
    const starts_first = shown_before === undefined && tabs_left_behind(new Set(found.map((tab) => tab.id)), undefined, tabs).length > 0;
    const { first, next: target } = known ? { first: undefined, next: known } : await register_new(window_id, name, { with_first: starts_first });
    // The target also counts as live when it is known: its last tab can close before the first tag arrives.
    creating.add(target.id);
    try {
      const shown = shown_before ?? first?.id;
      if (first) {
        await fill_first_workspace(window_id, first.id, { tag_discarded: true });
        // A visible tab with an old id stays in view, so it joins the workspace the window shows.
        // That ends the old workspace when no other tab holds it. Its name stays in the registry, free for the next workspace that asks.
        for (const tab of tabs_left_behind(asked, undefined, tabs)) if (tab.workspace !== undefined) await ignore_refusal(deps.write_tag(tab.id, first.id));
      } else if (shown === undefined) await deps.write_active(window_id, target.id);
      const refused = new Set<number>();
      const plan_now = async () => whole_splits(plan_send(asked, target.id, shown, await tagged_tabs(window_id), await deps.places_of(window_id), { follow, refused }));
      let plan = await plan_now();
      while (plan.activate !== undefined && !(await ignore_refusal(deps.activate(plan.activate).then(() => true)))) {
        refused.add(plan.activate);
        plan = await plan_now();
      }
      for (const tab_id of plan.tag_left) await tag_if_untagged(tab_id, shown ?? target.id);
      // A tab dragged to another window just before its write takes the target's id there, after that window's `attached` gave it its own.
      // Accepted: the gap is one call long, and this turn must not wait for the other window's queue, which can wait for this one.
      for (const tab_id of plan.send) await ignore_refusal(deps.write_tag(tab_id, target.id));
      await restart_clocks(window_id, new Set([target.id]));
      const asked_to_send = new Set(plan.send);
      const leaving_now = async () => leaving_groups(asked_to_send, asked, await tagged_tabs(window_id), await deps.places_of(window_id), smallest_group(whole_group));
      // Read after the tags, because a tab can join or leave a group during the send. A refused call is made again without the tab that closed.
      for (let leaving = await leaving_now(); leaving.length > 0; ) {
        await ignore_refusal(deps.ungroup(leaving));
        const still = await leaving_now();
        if (still.length >= leaving.length) break;
        leaving = still;
      }
      const sent = (await tagged_tabs(window_id)).filter((tab) => asked_to_send.has(tab.id) && tab.workspace === target.id).length;
      // A selected tab stays selected when Firefox hides it, and the next `tab.act` would act on a tab nobody sees. The activation clears the selection itself.
      if (plan.stays && plan.activate === undefined) for (const tab_id of plan.send) await ignore_refusal(deps.deselect(tab_id));
      await reconcile_now(window_id, { tag_discarded: true });
      if (sent === 0) throw new RuntimeRefusal("The tabs closed or left the window before they were sent");
      return { name: target.name, started: !known, sent, pinned, already_there: found.length - pinned - movable.length, first: first?.name, stayed: plan.stays };
    } finally {
      creating.delete(target.id);
      if (first) creating.delete(first.id);
    }
  }

  // Sends the tabs to a workspace that the window `to` hides, inside the turns of both windows, and the target hides them in the same turn.
  // The window stays on its workspace, or shows the one used last when every tab of it goes. A dormant window stays dormant.
  async function send_away_now(window_id: number, to: number, target: WorkspaceEntry, tab_ids: readonly number[], whole_group: boolean): Promise<Sent> {
    // A tab the user selected meanwhile may show another workspace. The reconcile makes each window follow it before anything is read.
    for (const each of [window_id, to]) await reconcile_now(each);
    const place = await locate(target.id, window_id);
    if (place?.window_id !== to) throw new RuntimeRefusal(`Workspace "${target.name}" moved meanwhile`);
    if (place.shown) throw new RuntimeRefusal(`Workspace ${target.name} is shown in another window`);
    const asked = new Set(tab_ids);
    const { pinned } = tabs_to_send(asked, await tagged_tabs(window_id));
    const shown = await deps.read_active(window_id);
    const refused = new Set<number>();
    const plan_now = async () => {
      const tabs = await tagged_tabs(window_id);
      const places = await deps.places_of(window_id);
      const refusal = pair_refusal(asked, tabs, places, await tagged_tabs(to));
      if (refusal !== undefined) throw new RuntimeRefusal(refusal);
      // No target, so no tab is skipped as already there: a dormant window's tab can keep the target's id.
      const plan = whole_splits(plan_send(asked, "", shown, tabs, places, { refused }));
      const staying = tabs.filter((tab) => !plan.send.includes(tab.id));
      const show_next = plan.stays || shown === undefined ? undefined : plan_close(shown, shown, staying)?.show_first;
      if (!plan.stays && show_next === undefined) {
        throw new RuntimeRefusal(staying.some((tab) => tab.pinned) ? "Only pinned tabs would stay. Close or move them first" : "The window would close with no tab left. Use tab.act attach to move the tabs to another window, or window.close");
      }
      return { ...plan, show_next };
    };
    // Its last tab can close before the first tab arrives.
    creating.add(target.id);
    try {
      let plan = await plan_now();
      while (plan.stays && plan.activate !== undefined && !(await ignore_refusal(deps.activate(plan.activate).then(() => true)))) {
        refused.add(plan.activate);
        plan = await plan_now();
      }
      const send = new Set(plan.send);
      // The sent tabs stay in view until they move, so no pair is hidden on the way: a move of a hidden pair was not measured.
      if (plan.show_next !== undefined) await leave_for(window_id, plan.show_next, send);
      // Read again, because a tab can join or leave a group while another one activates.
      const tabs = await tagged_tabs(window_id);
      const carried = tabs.filter((tab) => send.has(tab.id) && !tab.pinned);
      const sent = await carry(new Map(carried.map((tab) => [tab.id, target.id])), plan_send_move(send, tabs, await deps.places_of(window_id), smallest_group(whole_group)), window_id, to);
      await reconcile_now(to);
      await reconcile_now(window_id);
      if (sent === 0) throw new RuntimeRefusal(`Firefox moved no tab to "${target.name}"`);
      return { name: target.name, started: false, sent, pinned, already_there: 0, first: undefined, stayed: plan.stays, other_window: { tried: send.size } };
    } finally {
      creating.delete(target.id);
    }
  }

  // Every live workspace of every window, by number, as the asker's window sees it. No turn and no cache: a list that is a moment old is
  // harmless, and the `w` panel must not wait behind a switch. The windows are read at once. A private asker (undefined) gets nothing.
  async function rows_now(asker_window: number | undefined, { detail = false } = {}): Promise<WorkspaceRow[]> {
    if (asker_window === undefined) return [];
    const reads = await Promise.all(
      (await deps.normal_window_ids()).map((window_id) =>
        // A window that closes during the read refuses a call and has no rows then. Anything else is our own bug, so it logs.
        (async () => {
          const shown = await deps.read_active(window_id);
          if (shown === undefined) return undefined;
          const [tabs, facts, groups] = await Promise.all([tagged_tabs(window_id), refused_as(deps.tab_facts(window_id), new Map<number, TabFacts>()), detail ? refused_as(deps.group_titles(window_id), new Map<number, string>()) : new Map<number, string>()]);
          return { window_id, shown, tabs: tabs.filter((tab) => tab.workspace !== undefined && !tab.pinned), facts, groups };
        })().catch(warn_and_go("workspace rows", undefined)),
      ),
    );
    const windows = reads.flatMap((read) => (read ? [read] : []));
    const group_titles = new Map(windows.flatMap(({ groups }) => [...groups]));
    const listed = new Set(windows.flatMap(({ shown, tabs }) => [shown, ...tabs.map((tab) => tab.workspace!)]));
    // Numbers that are missing or doubled are read as `settle_registry` will write them, so the panel and the keys agree before that write.
    const entries = with_numbers(await read_entries(), new Set([...creating, ...listed]));
    return entries
      .filter((entry) => listed.has(entry.id) && entry.num !== undefined)
      .map((entry) => {
        const tabs = windows.flatMap(({ tabs: of_window, facts }) => of_window.filter((tab) => tab.workspace === entry.id).map((tab) => ({ tab, audible: facts.get(tab.id)?.audible === true, title: facts.get(tab.id)?.title, favicon: facts.get(tab.id)?.favicon })));
        const here = windows.some(({ window_id, shown, tabs: of_window }) => window_id === asker_window && (shown === entry.id || of_window.some((tab) => tab.workspace === entry.id)));
        const current = windows.some(({ window_id, shown }) => window_id === asker_window && shown === entry.id);
        const shown_elsewhere = windows.some(({ window_id, shown }) => window_id !== asker_window && shown === entry.id);
        const row = { id: entry.id, num: entry.num!, name: entry.name, count: tabs.length, sound: tabs.some(({ audible }) => audible), here, current, muted: !here && shown_elsewhere };
        if (!detail) return row;
        const last = tabs.reduce<(typeof tabs)[number] | undefined>((best, each) => (best === undefined || each.tab.last_accessed > best.tab.last_accessed ? each : best), undefined);
        const group_ids = [...new Set(tabs.map(({ tab }) => tab.group_id).filter((group_id) => group_id !== -1))];
        const groups = group_ids.flatMap((group_id) => group_titles.get(group_id) || []);
        return { ...row, detail: { groups, last_title: last?.title, last_used: last && last.tab.last_accessed > 0 ? last.tab.last_accessed : undefined, ...(last?.favicon ? { last_favicon: last.favicon } : {}) } };
      })
      .toSorted((a, b) => a.num - b.num);
  }

  const commands = {
    reconcile,

    reconcile_all: recover_and_reconcile_all,

    // `read_minutes` is read again before each tab, so a pass stops when the user turns the unload off.
    unload_left: async (read_minutes: () => Promise<number>): Promise<void> => {
      if ((await read_minutes()) === 0) return;
      const window_ids = (await deps.normal_window_ids()).filter((window_id) => !unloading.has(window_id));
      await Promise.all(
        window_ids.map(async (window_id) => {
          unloading.add(window_id);
          await unload_left_in(window_id, read_minutes).catch(warn_and_go("workspace unload"));
          unloading.delete(window_id);
        }),
      );
    },

    // After a window close: the browser module's move can have brought hidden workspace tabs into a dormant window.
    reconcile_after_close: recover_and_reconcile_all,

    // A tab the user dragged in joins the window's shown workspace, or none in a window with no workspaces. Its old id means nothing here.
    // A tab a workspace move sent takes the workspace of its entry, in the window of its entry only. The move's own turn reconciled the
    // window already, so the attaches of a move share one waiting reconcile. Its entry goes only after that reconcile, which would
    // otherwise take the tab for a stray.
    attached: async (tab_id: number, window_id: number) => {
      const carried = await in_window(window_id, async () => {
        const window = await deps.window_of(window_id);
        if (!window || window.incognito) return undefined;
        const entry = (await read_moving())[tab_id];
        const active = await deps.read_active(window_id);
        // This turn can start long after the event, and the tab can be in another window by then, whose attach decides.
        const is_here = (await deps.window_of_tab(tab_id)) === window_id;
        if (entry !== undefined) {
          const { workspace, to } = moved_into(entry, window_id);
          if (to === window_id && is_here) {
            await ignore_refusal(deps.write_tag(tab_id, workspace));
            return entry;
          }
          // An entry for another window is that move's.
          if (to === window_id) await change_moving(without_entries({ [tab_id]: entry }));
        }
        if (!is_here) return undefined;
        await ignore_refusal(active === undefined ? deps.remove_tag(tab_id) : deps.write_tag(tab_id, active));
        await reconcile_now(window_id);
        return undefined;
      }).catch(warn_and_go("workspace attach", undefined));
      if (carried === undefined) return;
      await reconcile(window_id);
      await change_moving(without_entries({ [tab_id]: carried })).catch(warn_and_go("workspace attach"));
    },

    // At the start: a move that a background restart cut short left entries whose attach events went to the old background. A tab that
    // arrived gets its workspace, and the reconcile after this leaves it out of its stray check. A tab that did not arrive keeps its own
    // and loses its entry. Returns the entries of the tabs that arrived.
    restore_moves: () =>
      registry_turn(async () => {
        const moving = await read_moving();
        const arrived: MovingTabs = {};
        const stayed: MovingTabs = {};
        for (const [tab_id, entry] of Object.entries(moving).map(([id, each]) => [Number(id), each] as const)) {
          const window_id = await deps.window_of_tab(tab_id);
          const { workspace, to } = moved_into(entry, window_id);
          if (window_id !== to) {
            stayed[tab_id] = entry;
            continue;
          }
          arrived[tab_id] = entry;
          await ignore_refusal(deps.write_tag(tab_id, workspace));
        }
        // Not `change_moving`, which would wait for this very turn.
        if (Object.keys(stayed).length > 0) await deps.session.set(WORKSPACE_MOVING_STORAGE_KEY, without_entries(stayed)(await read_moving()));
        return arrived;
      }).catch(warn_and_go("workspace restore_moves", {} as MovingTabs)),

    // Drops only the entries `restore_moves` found: a command can start a move while the start still reconciles, and its attach
    // events have yet to read their entries.
    finish_moves: (found: MovingTabs) => (Object.keys(found).length === 0 ? Promise.resolve() : change_moving(without_entries(found)).catch(warn_and_go("workspace finish_moves"))),

    window_removed: (window_id: number) => {
      window_turns.delete(window_id);
      waiting_reconcile.delete(window_id);
      return registry_turn(async () => {
        const seen = ((await deps.session.get(WORKSPACE_SEEN_STORAGE_KEY)) ?? {}) as SeenIds;
        if (!(window_id in seen)) return;
        delete seen[window_id];
        await deps.session.set(WORKSPACE_SEEN_STORAGE_KEY, seen);
      }).catch(warn_and_go("workspace window_removed"));
    },

    // The first new in a window puts its tabs in a workspace of their own before it opens the new one.
    create: async (ctx_window_id: number | undefined, name: string): Promise<Created> => {
      const window_id = await ready_window(ctx_window_id);
      return in_window(window_id, () => create_now(window_id, name));
    },

    switch_to: async (ctx_window_id: number | undefined, name: string): Promise<void> => {
      const window_id = await ready_window(ctx_window_id);
      await in_window(window_id, async () => {
        await active_of(window_id);
        await switch_to_now(window_id, (await entry_named(name)).id);
      });
    },

    // The number is resolved to a workspace before the call waits for its turn, so a swap of numbers meanwhile cannot change the target.
    go_to_number: async (ctx_window_id: number | undefined, num: number): Promise<Created | undefined> => {
      const window_id = await ready_window(ctx_window_id);
      const row = (await rows_now(window_id)).find((candidate) => candidate.num === num);
      if (!row) throw new RuntimeRefusal(`No workspace with number ${num}`);
      const entry = (await read_entries()).find((candidate) => candidate.id === row.id);
      if (!entry) throw new RuntimeRefusal(`No workspace with number ${num}`);
      return bring_entry(window_id, entry);
    },

    // Shows the workspace the window showed before this one, or the one it used last. A switch by any key writes the previous one.
    last: async (ctx_window_id: number | undefined): Promise<void> => {
      const window_id = await ready_window(ctx_window_id);
      await in_window(window_id, async () => {
        const shown = await active_of(window_id);
        const target = previous_target(await deps.read_previous(window_id), shown, await read_entries(), await tagged_tabs(window_id));
        if ("refusal" in target) throw new RuntimeRefusal(target.refusal);
        await switch_now(window_id, target.id);
      });
    },

    // Changes numbers only: no tab moves and no window gets the focus, so a partner another window shows or hides is fine. One write.
    reorder: async (ctx_window_id: number | undefined, plan: ReorderPlan, target_name?: string): Promise<string> => {
      const window_id = await ready_window(ctx_window_id);
      return in_window(window_id, async () => {
        const target = await target_of(window_id, target_name);
        return registry_turn(async () => {
          const live = new Set([...(await numbered_live()), target]);
          // The target keeps its name even when no window holds it, so its numeric name follows its number and no other workspace takes it.
          const named = new Set([...(await live_ids()), target]);
          const entries = with_ids(with_numbers(await read_entries(), live), [target], { live, named });
          const result = reorder_numbers(entries, { live, named }, target, plan);
          if (result.refused) throw new RuntimeRefusal(result.text);
          if (result.entries) await write_entries(result.entries);
          return result.text;
        });
      });
    },

    bring: async (ctx_window_id: number | undefined, name: string): Promise<Created | undefined> => bring(await ready_window(ctx_window_id), name),

    // Before a close takes every shown tab, which makes Firefox close the window: the window shows the workspace used last, as `close`
    // does, so only the shown workspace ends. False when the window has no other workspace, and the window then closes.
    // A switch that ran since the close read its tabs can have shown another workspace already. Its tabs then keep the window open.
    show_another: async (window_id: number, closing: readonly number[]): Promise<boolean> => {
      const window = await deps.window_of(window_id);
      if (!window || window.incognito) return false;
      return in_window(window_id, async () => {
        const active = await deps.read_active(window_id);
        if (active === undefined) return false;
        const staying = (await tagged_tabs(window_id)).filter((tab) => !closing.includes(tab.id));
        if (staying.some((tab) => !tab.pinned && !tab.hidden)) return true;
        const next = plan_close(active, active, staying)?.show_first;
        if (next === undefined) return false;
        await switch_now(window_id, next);
        return true;
      });
    },

    // After a close: the window of a tab that its page kept open shows that tab's workspace again when the tab is selected. A tab can be in another window by now.
    close_ended: async (tab_ids: readonly number[]): Promise<void> => {
      const window_ids = await Promise.all(tab_ids.map((tab_id) => deps.window_of_tab(tab_id)));
      await Promise.all([...new Set(window_ids)].flatMap((window_id) => (window_id === undefined ? [] : [reconcile(window_id)])));
    },

    // Before DesertFox closes a window: its hidden workspaces go to `to`, or to the window focused last, which hides them again in the same turn.
    // The browser module's own move on close then finds nothing left to move. A dormant target starts workspaces first, as a wake does.
    move_out: async (window_id: number, to?: number): Promise<void> => {
      const window = await deps.window_of(window_id);
      // Checked before the turns too, so a window with no hidden workspace never waits behind the target's queue.
      if (!window || window.incognito || (await hidden_workspaces(window_id)).size === 0) return;
      const target = to ?? (await other_window(window_id));
      if (target === undefined) return;
      await in_windows([window_id, target], async () => {
        // A tab the user selected meanwhile may show another workspace. The reconcile makes the window follow it before the move picks.
        await reconcile_now(window_id);
        const leaving = await hidden_workspaces(window_id);
        if (leaving.size === 0) return;
        if ((await deps.read_active(target)) === undefined) await start_first_workspace(target, { tag_discarded: false });
        await move_workspaces(leaving, window_id, target);
        await reconcile_now(target);
      });
    },

    // The picker rows: every workspace by number. A muted row is one `bring` refuses.
    listing: async (window_id: number | undefined): Promise<SessionItem[]> => (await rows_now(window_id, { detail: true })).map((row) => picker_item(row, Date.now())),

    // The rows of this window only, for a command that acts on the workspaces here (`workspace.close`).
    here_listing: async (window_id: number | undefined): Promise<SessionItem[]> => (await rows_now(window_id, { detail: true })).filter((row) => row.here).map((row) => picker_item(row, Date.now())),

    // Where a send can go: the rows of this window except the shown one, then those another window hides, then those another window shows, muted.
    send_listing: async (window_id: number | undefined): Promise<SessionItem[]> => {
      const shown = window_id === undefined ? undefined : await deps.read_active(window_id);
      const place_in_list = (row: WorkspaceRow) => (row.here ? 0 : row.muted ? 2 : 1);
      const rows = (await rows_now(window_id, { detail: true })).filter((row) => row.id !== shown);
      return rows.toSorted((a, b) => place_in_list(a) - place_in_list(b) || a.num - b.num).map((row) => picker_item(row, Date.now()));
    },

    // The workspaces of every window by number, with what the `w` panel and the number keys read.
    rows: rows_now,

    // Closes the tabs of the named workspace, or of the shown one. The window shows another workspace first, so Firefox does not pick a
    // tab to activate. The registry entry ends with the last tab, as with any workspace.
    close: async (ctx_window_id: number | undefined, name: string): Promise<string> => {
      const window_id = await ready_window(ctx_window_id);
      return in_window(window_id, async () => {
        const active = await active_of(window_id);
        const entries = await read_entries();
        const entry = name === "" ? entries.find((candidate) => candidate.id === active) : find_by_name(entries, name);
        if (!entry) throw new RuntimeRefusal(`No workspace named "${name}"`);
        const tabs = await tagged_tabs(window_id);
        if (!workspaces_in(tabs).has(entry.id) && entry.id !== active) throw new RuntimeRefusal(`Workspace "${entry.name}" is not in this window`);
        const plan = plan_close(entry.id, active, tabs);
        if (!plan) throw new RuntimeRefusal(`"${entry.name}" is the only workspace in this window`);
        if (plan.show_first !== undefined) await switch_now(window_id, plan.show_first);
        // The switch tagged the tabs opened since the last reconcile with the workspace it left, so the tabs to close are read again.
        const unreadable = unreadable_ids(tabs);
        const closes = (tab: WorkspaceTab) => !tab.pinned && tab.workspace === entry.id && !unreadable.has(tab.id);
        // A tab whose close is under way is left out, because a second remove of it would close the page without its answer.
        await remove_as_batch((await tagged_tabs(window_id)).filter((tab) => !tab.closing && closes(tab)).map((tab) => tab.id));
        const after = await tagged_tabs(window_id);
        const left = after.filter(closes);
        if (left.length > 0) throw new RuntimeRefusal(`${tab_count(left.length)} of "${entry.name}" stayed open`);
        // Only the shown workspace's close tags the skipped tabs with it, so only then did they belong to it.
        const skipped = plan.show_first === undefined ? [] : after.filter((tab) => unreadable.has(tab.id));
        if (skipped.length > 0) throw new RuntimeRefusal(`${skipped.length} unloaded ${skipped.length === 1 ? "tab" : "tabs"} stayed in "${entry.name}"`);
        return entry.name;
      });
    },

    // Closes the tabs of every other workspace of this window as one batch, so one `u` reopens them all, and not one batch per workspace.
    // With no name it keeps the shown one. A kept workspace that the window hides shows first. Workspaces of other windows stay.
    close_others: async (ctx_window_id: number | undefined, name: string): Promise<string> => {
      const window_id = await ready_window(ctx_window_id);
      return in_window(window_id, async () => {
        const active = await active_of(window_id);
        const entries = await read_entries();
        const keep = name === "" ? entries.find((candidate) => candidate.id === active) : find_by_name(entries, name);
        if (!keep) throw new RuntimeRefusal(`No workspace named "${name}"`);
        const tabs = await tagged_tabs(window_id);
        if (!workspaces_in(tabs).has(keep.id) && keep.id !== active) throw new RuntimeRefusal(`Workspace "${keep.name}" is not in this window`);
        const plan = plan_close_others(keep.id, active, tabs);
        if (!plan) throw new RuntimeRefusal(`"${keep.name}" is the only workspace in this window`);
        if (plan.show_first !== undefined) await switch_now(window_id, plan.show_first);
        const unreadable = unreadable_ids(tabs);
        const closes = (tab: WorkspaceTab) => !tab.pinned && tab.workspace !== undefined && tab.workspace !== keep.id && !unreadable.has(tab.id);
        await remove_as_batch((await tagged_tabs(window_id)).filter((tab) => !tab.closing && closes(tab)).map((tab) => tab.id));
        const after = await tagged_tabs(window_id);
        const left = after.filter(closes);
        if (left.length > 0) throw new RuntimeRefusal(`${tab_count(left.length)} of other workspaces stayed open`);
        // The switch tagged the skipped tabs with the workspace it left, so only then did they belong to a workspace that closed.
        const skipped = plan.show_first === undefined ? [] : after.filter((tab) => unreadable.has(tab.id));
        if (skipped.length > 0) throw new RuntimeRefusal(`${skipped.length} unloaded ${skipped.length === 1 ? "tab" : "tabs"} stayed open`);
        return keep.name;
      });
    },

    rename: async (ctx_window_id: number | undefined, name: string, target_name?: string): Promise<string> => {
      const window_id = await ready_window(ctx_window_id);
      return in_window(window_id, async () => {
        const target = await target_of(window_id, target_name);
        return registry_turn(async () => {
          const live = new Set([...(await numbered_live()), target]);
          const named = await live_ids();
          const entries = await free_name(with_ids(with_numbers(await read_entries(), live), [target], { live, named }), name, named, target);
          const old_name = entries.find((entry) => entry.id === target)?.name ?? "";
          await write_entries(entries.map((entry) => (entry.id === target ? { ...entry, name } : entry)));
          return old_name;
        });
      });
    },
  };

  return {
    ...commands,

    // Moves tabs of the window into the named workspace, also one that another window hides, and a new one when no workspace has the name. The window stays on its workspace unless `follow` is set or the send takes its last tab.
    send: async (ctx_window_id: number | undefined, tab_ids: readonly number[], name: string, options: Partial<SendOptions> = {}): Promise<Sent> => {
      const { follow = false, starts = false, whole_group = false } = options;
      const window_id = await ready_window(ctx_window_id);
      // Located inside this window's turn, so a send inside this window runs in the order it was asked for. A send to another window keeps
      // that order too when it can take the other turn from here: after a lower id, as `in_windows` does, or when nothing holds or waits for
      // it, so there is no wait to deadlock on. Else it leaves this turn and takes both in id order, and a command of this window asked for
      // meanwhile runs first.
      const in_turn = await in_window(window_id, async () => {
        const entry = starts ? undefined : find_by_name(await read_entries(), name);
        const place = entry && (await locate(entry.id, window_id));
        if (!place || place.window_id === window_id) return { sent: await send_now(window_id, tab_ids, name, { follow, starts, whole_group }) };
        // `send_away_now` refuses a shown one, after its reconcile.
        if (follow) throw new RuntimeRefusal(`Workspace "${entry.name}" is in another window, and follow shows a workspace of this window only`);
        const to = place.window_id;
        const send_away = () => send_away_now(window_id, to, entry, tab_ids, whole_group);
        if (window_id < to || is_idle(to)) return { sent: await in_window(to, send_away) };
        return { to, send_away };
      });
      return "sent" in in_turn ? in_turn.sent : in_windows([window_id, in_turn.to], in_turn.send_away);
    },

    // The picker's rule, the same as the tab picker's: the top row of the `ww` list for the typed text (a name or a number) is shown, and text that matches nothing starts a workspace of that name.
    open: async (ctx_window_id: number | undefined, typed: string): Promise<Created | undefined> => {
      const window_id = await ready_window(ctx_window_id);
      const rows = await rows_now(window_id);
      // An exact name wins before any ranking: after a number swap another workspace can hold the number that equals this name.
      // `rank` is the `ww` list's own order, so Enter opens the row shown first, also on an equal score.
      const top = find_by_name(rows, typed) ?? rank(typed, rows.map((row) => ({ name: row.name, also_named: [String(row.num)], row })))[0]?.row;
      const name = top ? top.name : typed;
      const entry = find_by_name(await read_entries(), name);
      const place = entry && (await locate(entry.id, window_id));
      if (place && place.window_id !== window_id) return bring(window_id, name);
      return in_window(window_id, async () => {
        const here = entry && (await held_by(window_id, { dormant_too: true }))?.ids.has(entry.id);
        if (entry && here) return void (await switch_to_now(window_id, entry.id));
        return create_now(window_id, name);
      });
    },
  };
}

export type Workspaces = ReturnType<typeof create_workspaces>;

type WorkspaceEvents = {
  tabs: {
    onActivated: { addListener: (listener: (info: { tabId: number; windowId: number }) => void) => void };
    onCreated: { addListener: (listener: (tab: { windowId?: number | undefined }) => void) => void };
    onAttached: { addListener: (listener: (tab_id: number, info: { newWindowId: number }) => void) => void };
    onDetached: { addListener: (listener: (tab_id: number, info: { oldWindowId: number }) => void) => void };
    onRemoved: { addListener: (listener: (tab_id: number, info: { windowId: number; isWindowClosing: boolean }) => void) => void };
  };
  windows: {
    onCreated: { addListener: (listener: (window: { id?: number | undefined }) => void) => void };
    onRemoved: { addListener: (listener: (window_id: number) => void) => void };
  };
};

// No `tabs.onUpdated` listener: activating a hidden tab sends `hidden: false` before `onActivated`, and only the activation says
// which workspace the window moves to. Events from before the background loaded are gone, so the start reconciles every window.
export function wire_workspace_events(events: WorkspaceEvents, workspaces: Workspaces): Promise<void> {
  const reconcile = (window_id: number | undefined) => void (window_id !== undefined && workspaces.reconcile(window_id));
  events.tabs.onActivated.addListener(({ windowId }) => reconcile(windowId));
  events.tabs.onCreated.addListener((tab) => reconcile(tab.windowId));
  events.tabs.onAttached.addListener((tab_id, { newWindowId }) => void workspaces.attached(tab_id, newWindowId));
  events.tabs.onDetached.addListener((_tab_id, { oldWindowId }) => reconcile(oldWindowId));
  events.tabs.onRemoved.addListener((_tab_id, { windowId, isWindowClosing }) => reconcile(isWindowClosing ? undefined : windowId));
  events.windows.onCreated.addListener((window) => reconcile(window.id));
  // The browser module moves a closing window's hidden tabs into another window, where they arrive under new ids with no event this
  // code hears. The reconcile of every window after the close picks them up, and wakes a dormant window that received them.
  events.windows.onRemoved.addListener((window_id) => void workspaces.window_removed(window_id).then(workspaces.reconcile_after_close).catch(warn_and_go("workspace reconcile after a window close")));
  return workspaces.restore_moves().then((found) => workspaces.reconcile_all().then(() => workspaces.finish_moves(found)));
}

export const browser_workspace_deps: WorkspaceDeps = {
  window_of: async (window_id) => {
    const window = await ignore_refusal(browser.windows.get(window_id));
    return window && { incognito: window.incognito };
  },
  normal_window_ids: async () => (await browser.windows.getAll({ windowTypes: ["normal"] })).filter((window) => !window.incognito).map((window) => window.id!),
  tabs_of: async (window_id) =>
    (await browser.tabs.query({ windowId: window_id })).map((tab) => ({
      id: tab.id!,
      active: tab.active,
      pinned: tab.pinned,
      hidden: tab.hidden ?? false,
      discarded: tab.discarded ?? false,
      last_accessed: tab.lastAccessed ?? 0,
      group_id: tab.groupId ?? -1,
    })),
  is_closing: (tab_id) => browser_last_tab.is_closing(tab_id),
  read_tag: async (tab_id) => {
    const value: unknown = await browser.sessions.getTabValue(tab_id, WORKSPACE_TAB_VALUE);
    return typeof value === "string" ? value : undefined;
  },
  write_tag: (tab_id, workspace) => browser.sessions.setTabValue(tab_id, WORKSPACE_TAB_VALUE, workspace),
  remove_tag: (tab_id) => browser.sessions.removeTabValue(tab_id, WORKSPACE_TAB_VALUE),
  read_active: async (window_id) => {
    const value: unknown = await ignore_refusal(browser.sessions.getWindowValue(window_id, ACTIVE_WORKSPACE_WINDOW_VALUE));
    return typeof value === "string" ? value : undefined;
  },
  write_active: (window_id, workspace) => browser.sessions.setWindowValue(window_id, ACTIVE_WORKSPACE_WINDOW_VALUE, workspace),
  read_previous: async (window_id) => {
    const value: unknown = await ignore_refusal(browser.sessions.getWindowValue(window_id, PREVIOUS_WORKSPACE_WINDOW_VALUE));
    return typeof value === "string" ? value : undefined;
  },
  write_previous: (window_id, workspace) => browser.sessions.setWindowValue(window_id, PREVIOUS_WORKSPACE_WINDOW_VALUE, workspace),
  read_left: async (window_id) => read_left_times(await ignore_refusal(browser.sessions.getWindowValue(window_id, LEFT_WORKSPACES_WINDOW_VALUE))),
  write_left: (window_id, left) => browser.sessions.setWindowValue(window_id, LEFT_WORKSPACES_WINDOW_VALUE, left),
  unload: (tab_id, window_id) => unload_left_tab(browser_discard_deps, tab_id, window_id),
  now: () => Date.now(),
  // A private tab never gives its title, even if one reaches a normal window's query.
  tab_facts: async (window_id) =>
    new Map(
      (await browser.tabs.query({ windowId: window_id }))
        .filter((tab) => !tab.incognito)
        .map((tab) => {
          const favicon = listed_favicon(tab.favIconUrl);
          return [tab.id!, { audible: tab.audible ?? false, title: tab.title ?? "", ...(favicon && { favicon }) }];
        }),
    ),
  group_titles: async (window_id) => new Map((await browser.tabGroups.query({ windowId: window_id })).map((group) => [group.id, group.title ?? ""])),
  hide: async (tab_ids) => void (await browser.tabs.hide(tab_ids)),
  show: (tab_ids) => browser.tabs.show(tab_ids),
  activate: async (tab_id) => void (await browser.tabs.update(tab_id, { active: true })),
  create_tab: async (window_id, { active } = { active: true }) => (await browser.tabs.create({ windowId: window_id, active })).id!,
  remove: (tab_ids) => browser.tabs.remove(tab_ids),
  record_batch: record_close_batch,
  move_group: async (group_id, window_id) => void (await browser.tabGroups.move(group_id, { windowId: window_id, index: -1 })),
  move_tab: async (tab_id, window_id) => void (await browser.tabs.move(tab_id, { windowId: window_id, index: -1 })),
  window_of_tab: async (tab_id) => (await ignore_refusal(browser.tabs.get(tab_id)))?.windowId,
  recent_window_ids: () => read_recent_window_ids(browser.storage.session),
  places_of: async (window_id) => {
    const [tabs, collapsed] = await Promise.all([browser.tabs.query({ windowId: window_id }), browser.tabGroups.query({ windowId: window_id, collapsed: true })]);
    const collapsed_ids = new Set(collapsed.map((group) => group.id));
    return new Map(tabs.map(({ id, groupId: group_id = -1, splitViewId: split_id = -1 }) => [id!, { group_id, collapsed: collapsed_ids.has(group_id), split_id }]));
  },
  ungroup: (tab_ids) => browser.tabs.ungroup(tab_ids),
  deselect: async (tab_id) => void (await browser.tabs.update(tab_id, { highlighted: false })),
  new_id: () => crypto.randomUUID(),
  local: { get: async (key) => (await browser.storage.local.get(key))[key], set: (key, value) => browser.storage.local.set({ [key]: value }) },
  session: { get: async (key) => (await browser.storage.session.get(key))[key], set: (key, value) => browser.storage.session.set({ [key]: value }) },
};

export const browser_workspaces = create_workspaces(browser_workspace_deps);
