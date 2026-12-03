import { browser_module_call } from "../background/browser_module_call.ts";
import { RuntimeRefusal } from "../shared/command.ts";
import type { ModuleArgs } from "../shared/browser_module_protocol.ts";
import { SIDEBAR_PANELS } from "../shared/browser_module_protocol.ts";
import { define } from "../shared/registry/builtin.ts";

// What a module from before these kinds answers: its message check, or its core when the pane feature is older.
const OLDER_MODULE_ERRORS: ReadonlySet<string> = new Set(["the kind is not on the allow list", "no handler for this kind"]);

async function panel_call(kind: string, args: ModuleArgs = {}): Promise<void> {
  const result = await browser_module_call.call(kind, args);
  if (!result.ok) throw new RuntimeRefusal(OLDER_MODULE_ERRORS.has(result.error) ? "Needs a newer browser module. Run :browser_module.update, then restart Firefox" : result.error);
}

define("sidebar_panel.toggle", {
  label: "Sidebar panel",
  intent: "Open a sidebar panel or focus a shown one. With the focus in it, close it. Needs the browser module.",
  params: [
    {
      name: "panel",
      type: "enum",
      values: SIDEBAR_PANELS,
      value_labels: { synced_tabs: "synced tabs", open_tabs: "open tabs", ai_chat: "AI chat" },
      description: { bookmarks: "Open or focus the bookmarks panel.", history: "Open or focus the history panel.", synced_tabs: "Open or focus the tabs of your other devices.", open_tabs: "Open or focus the open tabs panel, if Firefox has it on.", ai_chat: "Open or focus the AI chatbot panel, if Firefox has it on." },
    },
  ],
  bridge: false,
  runs_in: "background",
  run: (_ctx, args) => panel_call("sidebar_panel.toggle", { panel: args.panel }),
});

define("sidebar_panel.close", {
  label: "Close sidebar panel",
  intent: "Close the sidebar panel that is open. Needs the browser module.",
  bridge: false,
  runs_in: "background",
  run: () => panel_call("sidebar_panel.close"),
});
