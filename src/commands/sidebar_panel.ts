import { browser_module_call, module_is_matched, NEEDS_MODULE, NEEDS_NEWER_MODULE, read_module_hello } from "../background/browser_module_call.ts";
import { RuntimeRefusal } from "../shared/command.ts";
import type { ModuleArgs } from "../shared/browser_module_protocol.ts";
import { ADDON_ID_PATTERN, has_hello_feature, MAX_ADDON_ID_CHARS, SIDEBAR_PANELS } from "../shared/browser_module_protocol.ts";
import { define } from "../shared/registry/builtin.ts";

// What a module from before these kinds answers: its message check, or its core when the pane feature is older.
const OLDER_MODULE_ERRORS: ReadonlySet<string> = new Set(["the kind is not on the allow list", "no handler for this kind"]);

async function panel_call(kind: string, args: ModuleArgs = {}): Promise<void> {
  const result = await browser_module_call.call(kind, args);
  if (!result.ok) throw new RuntimeRefusal(OLDER_MODULE_ERRORS.has(result.error) ? NEEDS_NEWER_MODULE : result.error);
}

const BUILT_IN_PANELS: readonly string[] = SIDEBAR_PANELS;

// The words of the five built-in panels, then an add-on id. The id forms are the ones Mozilla allows.
const PANEL_PATTERN = `^(?=.{1,${MAX_ADDON_ID_CHARS}}$)(${SIDEBAR_PANELS.join("|")}|${ADDON_ID_PATTERN.slice(1, -1)})$`;

// An add-on id goes only to a module that says it opens add-on panels. The older module would refuse the kind too, but the hello says so first and names the fix.
async function toggle_addon_panel(addon: string): Promise<void> {
  if (!(await module_is_matched())) throw new RuntimeRefusal(NEEDS_MODULE);
  if (!has_hello_feature(await read_module_hello(), "addon_panels")) throw new RuntimeRefusal(NEEDS_NEWER_MODULE);
  await panel_call("sidebar_panel.toggle_addon", { addon });
}

define("sidebar_panel.toggle", {
  label: "Sidebar panel",
  intent:
    "Open a sidebar panel or focus a shown one. A built-in panel closes with the focus in it, and an add-on panel closes whatever has the focus. The panel is bookmarks, history, synced_tabs, open_tabs or ai_chat, or the id of an add-on that has a sidebar panel, such as {446900e4-71c2-419f-a6a7-df9c091e268b} or name@domain. Complete the line to pick an add-on by its name. Needs the browser module.",
  params: [
    {
      name: "panel",
      type: "string",
      main: true,
      rest: true,
      values: { from: "addon_panels" },
      pattern: PANEL_PATTERN,
      description: "Open this panel word or add-on id, picked from the list.",
    },
  ],
  bridge: false,
  runs_in: "background",
  run: (_ctx, args) => {
    const panel = args.panel as string;
    return BUILT_IN_PANELS.includes(panel) ? panel_call("sidebar_panel.toggle", { panel }) : toggle_addon_panel(panel);
  },
});

define("sidebar_panel.close", {
  label: "Close sidebar panel",
  intent: "Close the sidebar panel that is open. Needs the browser module.",
  bridge: false,
  runs_in: "background",
  run: () => panel_call("sidebar_panel.close"),
});
