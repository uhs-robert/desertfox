import { RuntimeRefusal } from "../shared/command.ts";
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
  params: [{ name: "name", type: "string", rest: true, main: true, values: { from: "workspaces" }, description: "Switch to the workspace of this name." }],
  bridge: false,
  runs_in: "background",
  run: (ctx, args) => browser_workspaces.switch_to(ctx.window_id, normalize_session_name(args.name)),
});

define("workspace.slot", {
  label: "Switch to workspace by slot",
  intent: "Show the workspace in this slot of the window. Slot 1 is the oldest workspace, and a slot keeps its workspace as others come and go.",
  params: [{ name: "slot", type: "int", min: 1, description: "Switch to this slot, counted from 1." }],
  bridge: false,
  runs_in: "background",
  run: async (ctx, args) => {
    const found = (await browser_workspaces.slots(ctx.window_id)).find((candidate) => candidate.slot === args.slot);
    if (!found) throw new RuntimeRefusal(`No workspace in slot ${args.slot}`);
    await browser_workspaces.switch_to(ctx.window_id, found.name);
  },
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

define("workspace.open", {
  label: "Open workspace",
  intent: "Show a workspace by name, or start one with that name. The key prompt lists the workspaces as you type.",
  params: [{ ...NEW_NAME, values: { from: "workspaces" }, description: "Switch to, or start, the workspace of this name." }],
  bridge: false,
  runs_in: "background",
  run: async (ctx, args) => {
    const name = normalize_session_name(args.name);
    const held = (await browser_workspaces.slots(ctx.window_id)).some((slot) => slot.name.toLowerCase() === name.toLowerCase());
    if (held) return browser_workspaces.switch_to(ctx.window_id, name);
    await browser_workspaces.create(ctx.window_id, name);
  },
});

define("workspace.close", {
  label: "Close workspace",
  intent: "Close every tab of a workspace. With no name it closes the shown one. The window shows the workspace you used last first. Pinned tabs stay. Typing the command is the confirmation. The only workspace of a window cannot close.",
  params: [{ name: "name", type: "string", rest: true, main: true, optional: true, values: { from: "workspaces" }, description: "Close the workspace of this name." }],
  bridge: false,
  runs_in: "background",
  run: async (ctx, args) => void (await browser_workspaces.close(ctx.window_id, normalize_session_name(args.name ?? ""))),
});
