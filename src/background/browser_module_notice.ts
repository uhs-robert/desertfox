// The one notice that the browser module is older than this build needs, once per profile and needed level. Behavior: docs/design/browser_module.md, "Files".

import { NEEDED_MODULE_LEVEL } from "../shared/browser_module_levels.ts";
import type { ModuleStatus } from "../shared/browser_module_protocol.ts";
import type { ToastKind } from "../shared/messages/tab.ts";
import { keep_chain } from "../shared/swallow.ts";

export const MODULE_NOTICE_ID = "browser_module.update";
export const MODULE_NOTICE_TEXT = "The browser module is older than DesertFox needs, so some features stay off. Run :browser_module.update, then restart Firefox.";

// `wanted` is the needed level of the last notice.
export type ModuleNoticeMemory = { wanted?: unknown };
export type ModuleNoticeDeps = {
  load: () => Promise<ModuleNoticeMemory | undefined>;
  save: (memory: { wanted: number }) => Promise<void>;
  // The active tab of the last focused window, or undefined with no window.
  active_tab: () => Promise<number | undefined>;
  // Without a tab, or with a tab that shows no toast, the toast falls back to a desktop notification.
  show_toast: (tab_id: number | undefined, id: string, text: string, kind: ToastKind) => Promise<void>;
};

export function create_module_notice(deps: ModuleNoticeDeps): { status_changed: (status: ModuleStatus | undefined) => Promise<void> } {
  // Two hellos in a row run two checks, and two checks that both read before either writes show two notices.
  let tail: Promise<void> = Promise.resolve();
  const check = async (status: ModuleStatus | undefined): Promise<void> => {
    if (status?.result !== "matched" || (status.level ?? 0) >= NEEDED_MODULE_LEVEL) return;
    const wanted = (await deps.load())?.wanted;
    if (typeof wanted === "number" && wanted >= NEEDED_MODULE_LEVEL) return;
    // Written before the toast: a lost toast is not repeated, and the settings line says the same.
    await deps.save({ wanted: NEEDED_MODULE_LEVEL });
    await deps.show_toast(await deps.active_tab(), MODULE_NOTICE_ID, MODULE_NOTICE_TEXT, "warning");
  };
  return {
    status_changed: (status) => {
      const run = tail.then(() => check(status));
      tail = keep_chain(run);
      return run;
    },
  };
}
