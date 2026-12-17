import { shared_previous_tabs } from "./previous_tab.ts";
import { ignore_refusal } from "../shared/swallow.ts";
import { counts_as_visible, is_switch_stop } from "../shared/tab_visible.ts";

// The one place that unloads and loads tabs. Nothing else calls `tabs.discard`. Callers choose the ids: the tab
// commands, the command line row key and, later, a sidebar selection. This file owns the rules.

// `hidden` is optional so a caller with no workspaces need not fill it. Activating a hidden tab shows it in the wrong workspace.
// Optional fields from `pinned` on: only an unload with `left_in_window` reads them.
export type DiscardTab = { id: number; window_id: number; index: number; active: boolean; audible: boolean; discarded: boolean; hidden?: boolean; pinned?: boolean; sharing?: boolean; in_split?: boolean; loading?: boolean; group_id?: number };

export type DiscardDeps = {
  read_tab: (tab_id: number) => Promise<DiscardTab | undefined>;
  // In tab bar order.
  tabs_in_window: (window_id: number) => Promise<DiscardTab[]>;
  alternate_of: (window_id: number) => Promise<number | undefined>;
  // The ids of the collapsed tab groups of the window. Read only when a tab of the window is in a group.
  collapsed_group_ids: (window_id: number) => Promise<ReadonlySet<number>>;
  activate: (tab_id: number) => Promise<void>;
  // Firefox never rejects: on the active tab and on privileged pages it does nothing, so callers re-read `discarded`.
  discard: (tab_id: number) => Promise<void>;
  // Loads without activating, and keeps scroll and form data. `tabs.update` with a url would reset both.
  reload: (tab_id: number) => Promise<void>;
};

export type Skip = { id: number; reason: string };

export type SetUnloadedResult = { changed: number[]; skipped: Skip[] };

export type SetUnloadedOptions = {
  // This tab may be unloaded though it is active: focus moves to another loaded tab first. Any other active tab is skipped.
  leave_active?: number;
  // The tab is one of a workspace this window left, and nobody asked for the unload: it must still be hidden there with nothing the user would lose.
  left_in_window?: number;
  // The ids are a selection of the user's: the focus moves to none of them, a skipped one included, and a tab that shares the screen, the camera or the microphone is skipped, since unloading it ends the share.
  selection?: boolean;
};

const STILL_LOADING = "still loading";
const NO_LOADED_TAB = "no other loaded tab to switch to";

// The alternate tab when it is loaded and visible, else the first such tab after the current one, else the first such tab before it.
// A tab of a collapsed tab group is a poor target, as for a close, so it counts only when no other loaded tab is left.
function tab_to_switch_to(tabs: readonly DiscardTab[], current: DiscardTab, alternate_id: number | undefined, leaving: ReadonlySet<number>, collapsed: ReadonlySet<number>): number | undefined {
  const usable = (tab: DiscardTab) => !tab.discarded && counts_as_visible({ active: tab.active, hidden: tab.hidden === true }) && !leaving.has(tab.id) && tab.id !== current.id;
  const alternate = tabs.find((tab) => tab.id === alternate_id);
  const pick = (accepts: (tab: DiscardTab) => boolean) => {
    if (alternate && accepts(alternate)) return alternate.id;
    return (tabs.find((tab) => tab.index > current.index && accepts(tab)) ?? tabs.findLast((tab) => tab.index < current.index && accepts(tab)))?.id;
  };
  return pick((tab) => usable(tab) && is_switch_stop({ active: false, hidden: tab.hidden === true, group_id: tab.group_id ?? -1 }, collapsed)) ?? pick(usable);
}

export async function set_unloaded(deps: DiscardDeps, tab_ids: readonly number[], unloaded: boolean, options: SetUnloadedOptions = {}): Promise<SetUnloadedResult> {
  const skipped: Skip[] = [];
  const eligible: DiscardTab[] = [];
  for (const id of tab_ids) {
    const tab = await deps.read_tab(id);
    const reason = tab ? (unloaded ? unload_refusal(tab, options) : load_refusal(tab)) : "closed";
    if (reason || !tab) skipped.push({ id, reason: reason ?? "closed" });
    else eligible.push(tab);
  }
  const changed: number[] = [];
  if (!unloaded) {
    for (const tab of eligible) {
      await deps.reload(tab.id);
      if ((await deps.read_tab(tab.id))?.discarded === false) changed.push(tab.id);
      else skipped.push({ id: tab.id, reason: "still unloaded" });
    }
    return { changed, skipped };
  }
  const leaving_tab = eligible.find((tab) => tab.active);
  let switched = false;
  if (leaving_tab) {
    const leaving = new Set(options.selection ? tab_ids : eligible.map((tab) => tab.id));
    const window_tabs = await deps.tabs_in_window(leaving_tab.window_id);
    const collapsed = window_tabs.some((tab) => (tab.group_id ?? -1) !== -1) ? await deps.collapsed_group_ids(leaving_tab.window_id) : new Set<number>();
    const destination = tab_to_switch_to(window_tabs, leaving_tab, await deps.alternate_of(leaving_tab.window_id), leaving, collapsed);
    if (destination === undefined) {
      skipped.push({ id: leaving_tab.id, reason: NO_LOADED_TAB });
      eligible.splice(eligible.indexOf(leaving_tab), 1);
    } else {
      await deps.activate(destination);
      switched = true;
    }
  }
  for (const tab of eligible) {
    await deps.discard(tab.id);
    // Firefox answers nothing when it declines, so the tab itself says whether it unloaded.
    if ((await deps.read_tab(tab.id))?.discarded) changed.push(tab.id);
    else {
      skipped.push({ id: tab.id, reason: "Firefox cannot unload this page" });
      // The user keeps the tab they were on.
      if (tab === leaving_tab && switched) await deps.activate(tab.id);
    }
  }
  return { changed, skipped };
}

function unload_refusal(tab: DiscardTab, options: SetUnloadedOptions): string | undefined {
  if (tab.discarded) return "already unloaded";
  // Before every reason that can end while the tab loads, because only this one asks for another try.
  if (tab.loading && options.left_in_window !== undefined) return STILL_LOADING;
  if (tab.audible) return "audible";
  if (tab.sharing && options.selection) return "sharing";
  if (tab.active && tab.id !== options.leave_active) return "active in its window";
  return options.left_in_window === undefined ? undefined : left_tab_refusal(tab, options.left_in_window);
}

function left_tab_refusal(tab: DiscardTab, window_id: number): string | undefined {
  if (tab.window_id !== window_id) return "in another window";
  if (!tab.hidden) return "shown";
  if (tab.pinned) return "pinned";
  if (tab.sharing) return "sharing";
  if (tab.in_split) return "in a split view";
  return undefined;
}

// Unloads a tab of a workspace the window left, unless something keeps it loaded. "loading" asks for another try later.
export async function unload_left_tab(deps: DiscardDeps, tab_id: number, window_id: number): Promise<"loading" | undefined> {
  const { skipped } = await set_unloaded(deps, [tab_id], true, { left_in_window: window_id });
  return skipped[0]?.reason === STILL_LOADING ? "loading" : undefined;
}

const load_refusal = (tab: DiscardTab) => (tab.discarded ? undefined : "already loaded");

// "unloaded 3 tabs, skipped 1 (audible)". Equal reasons merge into one count.
export function describe_result(verb: "unloaded" | "loaded", result: SetUnloadedResult): string {
  const plural = (count: number) => `${count} ${count === 1 ? "tab" : "tabs"}`;
  const head = `${verb} ${plural(result.changed.length)}`;
  if (result.skipped.length === 0) return head;
  const counts = new Map<string, number>();
  for (const { reason } of result.skipped) counts.set(reason, (counts.get(reason) ?? 0) + 1);
  const reasons = [...counts].map(([reason, count]) => (count === 1 ? reason : `${reason} x${count}`)).join(", ");
  return `${head}, skipped ${result.skipped.length} (${reasons})`;
}

function to_discard_tab(tab: browser.tabs.Tab): DiscardTab {
  const { screen, camera, microphone } = tab.sharingState ?? {};
  return {
    id: tab.id ?? -1,
    window_id: tab.windowId ?? -1,
    index: tab.index,
    active: tab.active,
    audible: tab.audible ?? false,
    discarded: tab.discarded ?? false,
    hidden: tab.hidden ?? false,
    pinned: tab.pinned,
    sharing: Boolean(screen || camera || microphone),
    in_split: (tab.splitViewId ?? -1) !== -1,
    loading: tab.status === "loading",
    group_id: tab.groupId ?? -1,
  };
}

export const browser_discard_deps: DiscardDeps = {
  read_tab: async (tab_id) => {
    const tab = await ignore_refusal(browser.tabs.get(tab_id));
    return tab && to_discard_tab(tab);
  },
  tabs_in_window: async (window_id) => (await browser.tabs.query({ windowId: window_id })).map(to_discard_tab).sort((a, b) => a.index - b.index),
  alternate_of: (window_id) => shared_previous_tabs().previous_of(window_id),
  collapsed_group_ids: async (window_id) => new Set((await browser.tabGroups.query({ windowId: window_id, collapsed: true })).map((group) => group.id)),
  activate: async (tab_id) => void (await browser.tabs.update(tab_id, { active: true })),
  discard: async (tab_id) => void (await browser.tabs.discard(tab_id)),
  reload: (tab_id) => browser.tabs.reload(tab_id),
};

