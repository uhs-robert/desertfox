import { define } from "../shared/registry/builtin.ts";
import { show_toast_on_tab } from "../background/browser_deps.ts";
import { NEW_NAME_PATTERN, normalize_session_name } from "../background/session_store.ts";
import { browser_workspaces } from "../background/workspace_browser.ts";

// A workspace name follows the session name rule, so a name picked from a list later runs again as typed.
const NEW_NAME = { name: "name", type: "string", rest: true, main: true, pattern: NEW_NAME_PATTERN } as const;

define("workspace.new", {
  label: "New workspace",
  intent:
    "Start a workspace in this window and switch to it. It opens in a new tab, and the other tabs hide until you switch back. The first one in a window also puts the open tabs in a workspace of their own, named with the next free number. Pinned tabs show in every workspace. With no name the workspace gets the next free number. Needs the tabHide permission, and private windows have no workspaces.",
  params: [{ ...NEW_NAME, optional: true, description: "Name the new workspace." }],
  bridge: false,
  runs_in: "background",
  // No toast: the asking tab is hidden by then, and the new tab is the answer.
  run: async (ctx, args) => void (await browser_workspaces.create(ctx.window_id, normalize_session_name(args.name))),
});

define("workspace.switch", {
  label: "Switch workspace",
  intent: "Show the named workspace of this window. The tabs of the others hide, and focus goes to the tab you used last there.",
  params: [{ name: "name", type: "string", rest: true, main: true, description: "Switch to the workspace of this name." }],
  bridge: false,
  runs_in: "background",
  run: (ctx, args) => browser_workspaces.switch_to(ctx.window_id, normalize_session_name(args.name)),
});

define("workspace.rename", {
  label: "Rename workspace",
  intent: "Give the workspace this window shows a new name. Names are unique across windows, ignoring case.",
  params: [{ ...NEW_NAME, description: "Give the workspace this name." }],
  bridge: false,
  runs_in: "background",
  run: async (ctx, args) => {
    const name = normalize_session_name(args.name);
    const old_name = await browser_workspaces.rename(ctx.window_id, name);
    await show_toast_on_tab(ctx, "workspace", `Workspace ${old_name} is now ${name}`, "success");
  },
});
