// The extension's end of M in the browser module's vertical tab strip (`sidebar.drop`, hello feature `strip_drop`). The module names the focused tab. The selection and the order come from here, since the module is foreign input.
// The move itself is the `move` action of `tab.act`: this file only picks its destination and side.

import { RuntimeRefusal } from "../shared/command.ts";
import { plan_drop_place } from "../shared/tab_drop_plan.ts";

export type StripTab = { id: number; hidden: boolean; highlighted: boolean; split_id: number; group_id: number };

// `outside` says the drop is beside a whole group, so tabs that join the group at its edge are taken out again.
// `ids` are the tabs the plan read as selected, in strip order, so the move acts on them and not on a selection that changed since.
export type DropPlan = { kind: "move"; to: number; side: "before" | "after"; outside?: true; ids: number[] } | { kind: "note"; text: string };

export const NO_MARKS_NOTE = "mark tabs with Space first, then move to where they go";
export const ALL_MARKED_NOTE = "every tab is marked, nothing to move";

// `tabs` are the tabs of the active window in strip order, the selected ones highlighted. The active tab is always selected, so it alone is no mark.
// The side and gather rule is the tab list's (`plan_drop_place`).
// With `label` the focused row is a group label: `focus_id` is any tab of that group, and the drop lands before the group when the topmost mark sits at or below its first tab, else after it.
export function plan_drop(tabs: readonly StripTab[], focus_id: number, label = false): DropPlan {
  const at = tabs.findIndex((tab) => tab.id === focus_id);
  if (at < 0) throw new RuntimeRefusal("The focused tab is not in this window");
  const ids = tabs.filter((tab) => tab.highlighted).map((tab) => tab.id);
  if (ids.length < 2) return { kind: "note", text: NO_MARKS_NOTE };
  if (label) {
    const group_id = tabs[at]!.group_id;
    if (group_id === -1) throw new RuntimeRefusal("The focused tab is in no group");
    const members = tabs.flatMap((tab, index) => (tab.group_id === group_id ? [index] : []));
    const above = tabs.findIndex((tab) => tab.highlighted) < members[0]!;
    // The destination may not be a moving tab, and the active tab always moves, so the edge steps inward to the nearest member that stays.
    const moving_splits = new Set(tabs.filter((tab) => tab.highlighted && tab.split_id !== -1).map((tab) => tab.split_id));
    const stays = (index: number) => !tabs[index]!.highlighted && !moving_splits.has(tabs[index]!.split_id);
    const edge = (above ? members.toReversed() : members).find(stays);
    if (edge === undefined) return { kind: "note", text: ALL_MARKED_NOTE };
    return { kind: "move", to: tabs[edge]!.id, side: above ? "after" : "before", outside: true, ids };
  }
  const place = plan_drop_place(tabs.map((tab) => ({ ref: String(tab.id), marked: tab.highlighted, hidden: tab.hidden, ...(tab.split_id !== -1 && { split_key: tab.split_id }) })), at);
  return place ? { kind: "move", to: tabs[place.index]!.id, side: place.side, ids } : { kind: "note", text: ALL_MARKED_NOTE };
}

// A drop is a real reorder of the user's tabs, so a held M must not repeat it faster than a person presses it.
export const DROP_MIN_GAP_MS = 200;

export type StripDropDeps = {
  // The active tab and the tabs of its window in strip order, or nothing with no active tab.
  active_window: () => Promise<{ active_tab_id: number; tabs: StripTab[] } | undefined>;
  now: () => number;
};

// Reads the window and plans the drop for the focused tab id the module sent. The id is a destination only once it is found among the active window's tabs.
export function create_strip_drop(deps: StripDropDeps) {
  let last_at = -Infinity;
  return async (focus_tab_id: unknown, label = false): Promise<DropPlan & { tab_id: number }> => {
    if (typeof focus_tab_id !== "number" || !Number.isInteger(focus_tab_id)) throw new RuntimeRefusal("The drop needs the focused tab");
    const now = deps.now();
    if (now - last_at < DROP_MIN_GAP_MS) throw new RuntimeRefusal("The drop came too soon after the one before");
    last_at = now;
    const window = await deps.active_window();
    if (!window) throw new RuntimeRefusal("No active tab");
    return { ...plan_drop(window.tabs, focus_tab_id, label), tab_id: window.active_tab_id };
  };
}

export const browser_strip_drop_deps: Omit<StripDropDeps, "now"> = {
  active_window: async () => {
    const [active] = await browser.tabs.query({ active: true, lastFocusedWindow: true });
    if (active?.id === undefined) return undefined;
    const tabs = await browser.tabs.query({ windowId: active.windowId });
    return { active_tab_id: active.id, tabs: tabs.toSorted((a, b) => a.index - b.index).map((tab) => ({ id: tab.id!, hidden: !!tab.hidden, highlighted: tab.highlighted, split_id: tab.splitViewId ?? -1, group_id: tab.groupId ?? -1 })) };
  },
};
