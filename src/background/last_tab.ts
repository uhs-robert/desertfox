// The rule for a close of every tab a window shows. A command, row key or host verb that closes tabs the user or a script named runs its remove inside `before_close`. Behavior: `docs/design/interfaces_tabs.md`, "Last shown tab".

import { closes_every_shown_tab, counts_as_visible } from "../shared/tab_visible.ts";
import { browser_workspaces } from "./workspace_browser.ts";

// What the close does to its window. `closes_window`: every shown tab closes and the window has no other workspace.
export type CloseOutcome = "stays" | "ends_workspace" | "closes_window";

export type LastTabDeps = {
  tabs_of: (window_id: number) => Promise<readonly { id: number; active: boolean; hidden: boolean; pinned: boolean }[]>;
  // Shows the workspace used last. False when the window has no other workspace.
  show_another: (window_id: number, closing: readonly number[]) => Promise<boolean>;
};

export function create_last_tab(deps: LastTabDeps) {
  // Closes that have not ended yet. Two closes at once each see the other's tab still open, and together they would take the window.
  const under_way = new Set<{ window_id: number; tab_ids: readonly number[] }>();
  const closing_in = (window_id: number): number[] => [...new Set([...under_way].filter((each) => each.window_id === window_id).flatMap((each) => each.tab_ids))];

  async function outcome_of(window_id: number): Promise<CloseOutcome> {
    const tabs = await deps.tabs_of(window_id);
    // Read after the tabs, so a close that began during the read counts.
    const closing = closing_in(window_id);
    const shown = tabs.filter(counts_as_visible);
    // Pinned tabs belong to every workspace, so one that stays keeps the window but not the workspace.
    const own = shown.filter((tab) => !tab.pinned);
    const closes_own = own.length > 0 && own.every((tab) => closing.includes(tab.id));
    const closes_all = shown.length > 0 && closes_every_shown_tab(tabs, closing);
    if (!closes_own && !closes_all) return "stays";
    if (tabs.some((tab) => !counts_as_visible(tab)) && (await deps.show_another(window_id, closing))) return "ends_workspace";
    return closes_all ? "closes_window" : "stays";
  }

  return {
    // Shows another workspace when the close takes every shown tab, then runs `close`. A failed switch throws and nothing closes.
    // No lock: `close` can wait for as long as a page asks whether to leave.
    before_close: async <T>(window_id: number, tab_ids: readonly number[], close: (outcome: CloseOutcome) => Promise<T>): Promise<T> => {
      const entry = { window_id, tab_ids };
      under_way.add(entry);
      try {
        return await close(await outcome_of(window_id));
      } finally {
        under_way.delete(entry);
      }
    },
  };
}

export type BeforeClose = ReturnType<typeof create_last_tab>["before_close"];

export const browser_last_tab = create_last_tab({
  tabs_of: async (window_id) => (await browser.tabs.query({ windowId: window_id })).map((tab) => ({ id: tab.id!, active: tab.active, hidden: tab.hidden ?? false, pinned: tab.pinned })),
  show_another: (window_id, closing) => browser_workspaces.show_another(window_id, closing),
});
