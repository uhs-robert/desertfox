import { key_paths } from "../shared/bound_keys.ts";
import type { CommandContext, CommandMeta } from "../shared/command.ts";
import type { CompiledKeymap } from "../shared/prefix_tree.ts";
import { define, registry } from "../shared/registry/builtin.ts";
import { stored_keymap } from "../background/keymap_source.ts";
import { show_toast_on_tab } from "../background/browser_deps.ts";
import { NEW_NAME_PATTERN, normalize_session_name } from "../background/session_store.ts";
import { browser_workspaces } from "../background/workspace_browser.ts";

// A workspace name follows the session name rule, so a name picked from a list later runs again as typed.
const NEW_NAME = { name: "name", type: "string", rest: true, main: true, pattern: NEW_NAME_PATTERN } as const;

// The key is the one bound to the slot the old tabs' workspace holds. Without a key the typed command says the same.
export const first_workspace_notice = (first: string, slot_key: string | undefined) => `Your other tabs are in workspace ${first}. ${slot_key ?? `:workspace.switch ${first}`} shows them`;

export const slot_key = (compiled: CompiledKeymap | undefined, commands: CommandMeta[], slot: number): string | undefined => key_paths(compiled, commands, { mode: "normal", id: "workspace.slot", args: { slot } })[0]?.join("");

async function key_of_workspace(window_id: number, name: string): Promise<string | undefined> {
  const num = (await browser_workspaces.rows(window_id)).find((row) => row.here && row.name === name)?.num;
  return num === undefined ? undefined : slot_key(await stored_keymap(browser.storage.local), registry.list(), num);
}

// A window's first workspace hides its tabs at once, so a user who never asked for workspaces needs to hear where they went.
// The asking tab is hidden by then, so the toast goes to the tab the window shows now, and falls back to the bar or a notification.
// Numbers are global and follow the workspaces, so the old tabs can hold any number.
async function tell_where_tabs_went(window_id: number | undefined, first: string | undefined): Promise<void> {
  if (first === undefined || window_id === undefined) return;
  const [shown] = await browser.tabs.query({ windowId: window_id, active: true });
  await show_toast_on_tab({ tab_id: shown?.id, frame_id: 0 }, "workspace", first_workspace_notice(first, await key_of_workspace(window_id, first)), "info");
}

const tab_count = (count: number) => `${count} ${count === 1 ? "tab" : "tabs"}`;

type SendResult = Awaited<ReturnType<typeof browser_workspaces.send>>;

// Undefined for a plain send in one window. Tabs sent to another window leave this one, so that send always says where they are. A skipped tab is nothing the user asked for, and a mistyped name starts a workspace.
// The key back goes with it only when the window followed, because then those tabs are out of view.
export function send_notice({ name, started, sent, pinned, already_there, first, stayed, other_window }: SendResult, first_key: string | undefined, left_out = ""): string | undefined {
  const skipped = [pinned > 0 ? `${pinned} pinned` : "", already_there > 0 ? `${already_there} already there` : "", left_out].filter(Boolean).join(" and ");
  if (other_window) return `Sent ${other_window.tried > sent ? `${sent} of ${tab_count(other_window.tried)}` : tab_count(sent)} to ${name} in another window${skipped && `, skipped ${skipped}`}`;
  if (!started && skipped === "") return undefined;
  const others = first === undefined ? "" : stayed ? `. Your other tabs are in workspace ${first}` : `. ${first_workspace_notice(first, first_key)}`;
  return `Sent ${tab_count(sent)} to ${started ? "new workspace" : "workspace"} ${name}${skipped && `, skipped ${skipped}`}${others}`;
}

// The steps of every send of tabs to a workspace. The toast goes to the tab the window shows now, because the asking tab can be hidden by then.
// `left_out` names what the caller kept back from the send, for the notice.
export async function send_tabs_to_workspace(ctx: CommandContext, tab_ids: number[], name: string, { left_out, ...options }: NonNullable<Parameters<typeof browser_workspaces.send>[3]> & { left_out?: string }): Promise<void> {
  const result = await browser_workspaces.send(ctx.window_id, tab_ids, normalize_session_name(name), options);
  const notice = send_notice(result, result.first === undefined || ctx.window_id === undefined ? undefined : await key_of_workspace(ctx.window_id, result.first), left_out);
  if (notice === undefined || ctx.window_id === undefined) return;
  const [shown] = await browser.tabs.query({ windowId: ctx.window_id, active: true });
  await show_toast_on_tab({ tab_id: shown?.id, frame_id: 0 }, "workspace", notice, "info");
}

// For a command that acts on the shown workspace unless told which one. List mode names the row's workspace here.
const WORKSPACE_PARAM = { name: "workspace", type: "string", optional: true, description: "Act on the workspace of this name, not the shown one." } as const;

define("workspace.new", {
  label: "New workspace",
  intent:
    "Start a workspace in this window and switch to it. It opens in a new tab, and the other tabs hide until you switch back. The first one in a window also puts the open tabs in a workspace of their own, named with the next free number. Pinned tabs show in every workspace. With no name the workspace gets the next free number. Needs the tabHide permission, and private windows have no workspaces.",
  params: [{ ...NEW_NAME, optional: true, description: "Name the new workspace." }],
  bridge: false,
  runs_in: "background",
  run: async (ctx, args) => tell_where_tabs_went(ctx.window_id, (await browser_workspaces.create(ctx.window_id, normalize_session_name(args.name))).first),
});

define("workspace.switch", {
  label: "Switch workspace",
  intent: "Show the named workspace. The tabs of the others hide, and focus goes to the tab you used last there. A workspace that another window hides moves here first. A workspace that another window shows is refused: it stays there and no window gets the focus.",
  params: [{ name: "name", type: "string", rest: true, main: true, values: { from: "workspaces" }, description: "Switch to the workspace of this name." }],
  bridge: false,
  runs_in: "background",
  run: async (ctx, args) => tell_where_tabs_went(ctx.window_id, (await browser_workspaces.bring(ctx.window_id, normalize_session_name(args.name)))?.first),
});

define("workspace.move", {
  label: "Move workspace here",
  intent: "Bring a workspace another window hides here and show it. It has no default key, because workspace.open does this too. Its tabs keep their history, and a tab group moves whole when all its tabs belong to the workspace. A workspace that another window shows is refused and not moved. Private windows have no workspaces.",
  params: [{ name: "name", type: "string", rest: true, main: true, values: { from: "workspaces" }, description: "Move the workspace of this name." }],
  bridge: false,
  runs_in: "background",
  run: async (ctx, args) => tell_where_tabs_went(ctx.window_id, (await browser_workspaces.bring(ctx.window_id, normalize_session_name(args.name)))?.first),
});

define("workspace.slot", {
  label: "Switch to workspace by number",
  intent:
    "Show the workspace that holds this number. Numbers are the same in every window and stay with the workspace while it has an open tab, so closing one leaves a gap. A workspace that another window hides moves here first. One that another window shows is refused and no window gets the focus. The `slot` argument is the number.",
  params: [{ name: "slot", type: "int", min: 1, description: "Switch to the workspace with this number." }],
  bridge: false,
  runs_in: "background",
  run: async (ctx, args) => tell_where_tabs_went(ctx.window_id, (await browser_workspaces.go_to_number(ctx.window_id, args.slot))?.first),
});

define("workspace.last", {
  label: "Switch to the previous workspace",
  intent: "Show the workspace this window showed before. A second run goes back again. When the previous one has ended or left this window, it shows the workspace of this window used last. It refuses when the window has no other workspace.",
  params: [],
  bridge: false,
  runs_in: "background",
  run: async (ctx) => void (await browser_workspaces.last(ctx.window_id)),
});

define("workspace.shift", {
  label: "Move workspace",
  intent:
    "Swap numbers with the nearest workspace with an open tab. The workspace this window shows takes its neighbor's number, and the neighbor takes its number. A count moves further and carries the ones it passes, as a count of `tab.move` does for tabs. A workspace named by its number takes the new number as its name. It changes numbers only: no tab moves and no window gets the focus.",
  params: [
    { name: "direction", type: "enum", values: ["earlier", "later"], value_labels: { earlier: "to an earlier number", later: "to a later number" }, description: { earlier: "Take the number of the workspace before this one.", later: "Take the number of the workspace after this one." } },
    { name: "steps", type: "int", default: 1, min: 1, description: "Move this many workspaces." },
  ],
  bridge: false,
  runs_in: "background",
  count: { param: "steps" },
  run: async (ctx, args) => void (await show_toast_on_tab(ctx, "workspace", await browser_workspaces.reorder(ctx.window_id, { kind: "shift", direction: args.direction, steps: args.steps }), "success")),
});

define("workspace.number", {
  label: "Give the workspace a number",
  intent: "Number the shown workspace or the --workspace one. A workspace that holds it takes this workspace's number instead. A free number leaves a gap. A workspace named by its number takes the new number as its name. It changes numbers only.",
  params: [{ name: "number", type: "int", min: 1, max: 99, description: "Take this number." }, WORKSPACE_PARAM],
  bridge: false,
  runs_in: "background",
  modes: ["normal", "list_workspace"],
  run: async (ctx, args) => void (await show_toast_on_tab(ctx, "workspace", await browser_workspaces.reorder(ctx.window_id, { kind: "set", number: args.number }, args.workspace), "success")),
});

define("workspace.rename", {
  label: "Rename workspace",
  intent: "Rename the shown workspace or the --workspace one. Names are unique across windows, ignoring case.",
  params: [{ ...NEW_NAME, description: "Give the workspace this name." }, WORKSPACE_PARAM],
  bridge: false,
  runs_in: "background",
  modes: ["normal", "list_workspace"],
  run: async (ctx, args) => {
    const name = normalize_session_name(args.name);
    const old_name = await browser_workspaces.rename(ctx.window_id, name, args.workspace);
    await show_toast_on_tab(ctx, "workspace", `Workspace ${old_name} is now ${name}`, "success");
  },
});

define("workspace.open", {
  label: "Open workspace",
  intent: "Show the best matching workspace, by name or number. An exact name wins, then the top row of the ww list. Text that matches no workspace starts one of that name, and workspace.new starts one whose name only partly matches another. A workspace of another window moves here, or is refused when that window shows it, as with workspace.switch.",
  params: [{ ...NEW_NAME, values: { from: "workspaces" }, description: "Switch to the best match, or start one of this name." }],
  bridge: false,
  runs_in: "background",
  run: async (ctx, args) => tell_where_tabs_went(ctx.window_id, (await browser_workspaces.open(ctx.window_id, normalize_session_name(args.name)))?.first),
});

define("workspace.close", {
  label: "Close workspace",
  intent: "Close every tab of a workspace. With no name it closes the shown one. The window shows the workspace you used last first. Pinned tabs stay. The only workspace of a window cannot close.",
  params: [{ name: "name", type: "string", rest: true, main: true, optional: true, values: { from: "here_workspaces" }, description: "Close the workspace of this name." }],
  bridge: false,
  runs_in: "background",
  // A replay after the close would close the next workspace the window shows.
  repeatable: false,
  modes: ["normal", "list_workspace"],
  run: async (ctx, args) => void (await browser_workspaces.close(ctx.window_id, normalize_session_name(args.name ?? ""))),
});

define("workspace.close_others", {
  label: "Close other workspaces",
  intent:
    "Close every other workspace in this window. Their tabs close as one batch, so one u reopens them all. With no name it keeps the shown one. A kept workspace that the window hides shows first. Pinned tabs and the workspaces of other windows stay. It refuses when the window has no other workspace.",
  params: [{ name: "name", type: "string", rest: true, main: true, optional: true, values: { from: "here_workspaces" }, description: "Keep the workspace of this name." }],
  bridge: false,
  runs_in: "background",
  run: async (ctx, args) => void (await browser_workspaces.close_others(ctx.window_id, normalize_session_name(args.name ?? ""))),
});
