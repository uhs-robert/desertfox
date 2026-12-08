// The module's `tab_close.ask` for `d` in the sidebar on the last shown or the last unpinned tab of a window that hides others. Behavior: `docs/design/browser_module.md`, `sidebar.close_item`.

import type { ModuleArgs } from "../shared/browser_module_protocol.ts";
import { RuntimeRefusal } from "../shared/command.ts";
import { ignore_refusal, warn_and_go } from "../shared/swallow.ts";
import { browser_last_tab } from "./last_tab.ts";
import { clear_close_redo } from "./close_batches.ts";
import type { BeforeClose } from "./last_tab.ts";

export type TabCloseDeps = {
  read_tab: (tab_id: number) => Promise<{ window_id: number | undefined; incognito: boolean } | undefined>;
  before_close: BeforeClose;
  remove: (tab_id: number) => Promise<void>;
};

export function create_tab_close_handlers(deps: TabCloseDeps) {
  return {
    // The answer is ok once the remove has started, not once it ended: a page that asks whether to leave holds the remove for as long as the user takes.
    "tab_close.ask": async ({ tab_id }: ModuleArgs): Promise<void> => {
      if (typeof tab_id !== "number" || !Number.isSafeInteger(tab_id) || tab_id < 0) throw new RuntimeRefusal("No tab to close");
      const tab = await deps.read_tab(tab_id);
      if (tab?.window_id === undefined) return;
      if (tab.incognito) throw new RuntimeRefusal("Workspaces are off in private windows");
      const { window_id } = tab;
      await new Promise<void>((answer, refuse) => {
        const close = async (): Promise<void> => {
          const removed = deps.remove(tab_id);
          answer();
          // The tab can go while the workspace switches, and the module has its answer by now.
          await removed.catch(warn_and_go("browser_module_close.remove"));
        };
        // An id whose close is under way runs no `close`.
        deps.before_close(window_id, [tab_id], close).then(() => answer(), refuse);
      });
    },
  };
}

export const browser_tab_close_handlers = create_tab_close_handlers({
  read_tab: async (tab_id) => {
    const tab = await ignore_refusal(browser.tabs.get(tab_id));
    return tab && { window_id: tab.windowId, incognito: tab.incognito };
  },
  before_close: browser_last_tab.before_close,
  remove: (tab_id) => {
    void clear_close_redo();
    return browser.tabs.remove(tab_id);
  },
});
