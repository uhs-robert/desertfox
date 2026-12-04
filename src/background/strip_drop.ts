// The extension's end of M in the browser module's vertical tab strip (`sidebar.drop`, hello feature `strip_drop`). The module names the focused tab. The selection and the order come from here, since the module is foreign input.
// The move itself is the `move` action of `tab.act`: this file only picks its destination and side by the rule of the command line's tab list (src/cmdline/session.ts, `drop_at_cursor`).

import { RuntimeRefusal } from "../shared/command.ts";

export type StripTab = { id: number; hidden: boolean; highlighted: boolean; split_id: number };

export type DropPlan = { kind: "move"; to: number; side: "before" | "after" } | { kind: "note"; text: string };

export const NO_MARKS_NOTE = "mark tabs with Space first, then move to where they go";
export const ALL_MARKED_NOTE = "every tab is marked, nothing to move";

// `tabs` are the tabs of the active window in strip order, the selected ones highlighted. The active tab is always selected, so it alone is no mark.
// Marks above the focused tab land after it, marks below land before it, and the topmost mark decides when both sit around it. A focused tab that is marked too has no place to land beside: the block takes its place among the tabs that stay, before the next one that stays, else after the last one before it.
// A split view moves whole, so the partner of a marked tab is no place to land beside.
export function plan_drop(tabs: readonly StripTab[], focus_id: number): DropPlan {
  const at = tabs.findIndex((tab) => tab.id === focus_id);
  if (at < 0) throw new RuntimeRefusal("The focused tab is not in this window");
  const marked = tabs.filter((tab) => tab.highlighted);
  if (marked.length < 2) return { kind: "note", text: NO_MARKS_NOTE };
  if (!tabs[at]!.highlighted) {
    const topmost = tabs.findIndex((tab) => tab.highlighted);
    return { kind: "move", to: focus_id, side: topmost > at ? "before" : "after" };
  }
  const moving_splits = new Set(marked.map((tab) => tab.split_id).filter((id) => id !== -1));
  const stays = (tab: StripTab) => !tab.highlighted && !tab.hidden && !moving_splits.has(tab.split_id);
  const next = tabs.findIndex((tab, index) => index > at && stays(tab));
  if (next >= 0) return { kind: "move", to: tabs[next]!.id, side: "before" };
  const previous = tabs.findLastIndex((tab, index) => index < at && stays(tab));
  if (previous >= 0) return { kind: "move", to: tabs[previous]!.id, side: "after" };
  return { kind: "note", text: ALL_MARKED_NOTE };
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
  return async (focus_tab_id: unknown): Promise<DropPlan & { tab_id: number }> => {
    if (typeof focus_tab_id !== "number" || !Number.isInteger(focus_tab_id)) throw new RuntimeRefusal("The drop needs the focused tab");
    const now = deps.now();
    if (now - last_at < DROP_MIN_GAP_MS) throw new RuntimeRefusal("The drop came too soon after the one before");
    last_at = now;
    const window = await deps.active_window();
    if (!window) throw new RuntimeRefusal("No active tab");
    return { ...plan_drop(window.tabs, focus_tab_id), tab_id: window.active_tab_id };
  };
}

export const browser_strip_drop_deps: Omit<StripDropDeps, "now"> = {
  active_window: async () => {
    const [active] = await browser.tabs.query({ active: true, lastFocusedWindow: true });
    if (active?.id === undefined) return undefined;
    const tabs = await browser.tabs.query({ windowId: active.windowId });
    return { active_tab_id: active.id, tabs: tabs.toSorted((a, b) => a.index - b.index).map((tab) => ({ id: tab.id!, hidden: !!tab.hidden, highlighted: tab.highlighted, split_id: tab.splitViewId ?? -1 })) };
  },
};
