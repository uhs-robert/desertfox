import { RuntimeRefusal } from "../shared/command.ts";
import type { CommandContext } from "../shared/command.ts";
import { define } from "../shared/registry/builtin.ts";
import { LIST_FORMATS } from "../shared/copy/link_list.ts";
import type { ListFormat } from "../shared/copy/link_list.ts";
import { listed_tabs } from "../shared/completion/tab_rows.ts";
import { browser_group_deps, browser_tab_action_deps, clamp_to_own_side, close_tabs, group_lost_notice, group_tabs, move_tabs, reopen_tabs_in_container, set_muted, set_pinned, ungroup_tabs } from "../background/tab_actions.ts";
import type { GroupDeps, TabActionDeps } from "../background/tab_actions.ts";
import { find_group, groups_with_shown_tab } from "../shared/group_name.ts";
import type { NamedGroup } from "../shared/group_name.ts";
import { add_many_bookmarks, remove_many_bookmarks } from "./bookmark.ts";
import { browser_copy_tabs_deps, copy_listed_tabs } from "./copy_tabs.ts";
import type { CopyTabsDeps } from "./copy_tabs.ts";
import { find_container_store_id, resolve_container_store_id } from "./open_target.ts";
import type { FindContainerStoreId } from "./open_target.ts";
import { nearest_tab, report_loaded } from "./tab.ts";
import { browser_discard_deps, set_unloaded } from "../background/tab_discard.ts";
import type { DiscardDeps } from "../background/tab_discard.ts";
import { refused_as } from "../shared/swallow.ts";
import { show_toast_on_tab } from "../background/browser_deps.ts";
import type { ToastKind } from "../shared/messages/index.ts";
import { browser_last_tab } from "../background/last_tab.ts";
import type { BeforeClose } from "../background/last_tab.ts";
import { attach_target_id, move_tabs_to_new_window, move_tabs_to_window } from "./window.ts";
import { send_tabs_to_workspace } from "./workspace.ts";
import { NEW_NAME_PATTERN } from "../background/session_store.ts";
import { closes_every_shown_tab, counts_as_visible } from "../shared/tab_visible.ts";

// The most tabs `close` takes at once. A bigger range is refused until a way to confirm exists.
export const CLOSE_LIMIT = 10;

export type ActTab = { id: number; index: number; active: boolean; pinned: boolean; muted: boolean; hidden: boolean; group_id: number; split_id: number; url: string; title: string; cookie_store_id: string | undefined; incognito: boolean };

export type WindowTab = ActTab & { window_id: number };

export type TabActDeps = Pick<TabActionDeps, "set_muted" | "set_pinned" | "move" | "remove" | "open_tab" | "join_group"> & {
  find_container_store_id: FindContainerStoreId;
  // The tabs of these ids, in the order given. An id with no tab is left out.
  tabs_by_id: (tab_ids: number[]) => Promise<WindowTab[]>;
  // The tabs Firefox shows as selected in the window, in strip order. A window with no selection answers the active tab.
  selected_tabs: (window_id: number) => Promise<ActTab[]>;
  window_tabs: (window_id: number) => Promise<ActTab[]>;
  collapsed_group_ids: (window_id: number) => Promise<ReadonlySet<number>>;
  activate: (tab_id: number) => Promise<void>;
  reload: (tab_id: number, bypass_cache: boolean) => Promise<void>;
  // Opens the copy at `index` in the background, so the active tab stays.
  duplicate: (tab_id: number, index: number) => Promise<void>;
  group: GroupDeps;
  groups_in_window: (window_id: number) => Promise<NamedGroup[]>;
  discard: DiscardDeps;
  toast: (ctx: CommandContext, kind: ToastKind, message: string) => Promise<void>;
  copy: (ctx: CommandContext, tab_ids: number[], format: ListFormat) => Promise<void>;
  // The window that `window` names, or with an empty text the window used last. Refuses this window and one of the other privacy.
  window_target: (ctx: CommandContext, window: string) => Promise<number>;
  move_to_window: (tab_ids: number[], window_id: number) => Promise<void>;
  // The first tab makes the window, and the rest follow in the given order.
  move_to_new_window: (tab_ids: number[]) => Promise<void>;
  // An empty `folder` is Firefox's default folder.
  bookmark: (ctx: CommandContext, tabs: ActTab[], folder: string) => Promise<void>;
  unbookmark: (ctx: CommandContext, tabs: ActTab[]) => Promise<void>;
  before_close: BeforeClose;
  send_to_workspace: (ctx: CommandContext, tab_ids: number[], name: string, options: { follow: boolean; starts: boolean; whole_group?: true; left_out?: string }) => Promise<void>;
};

export const TAB_ACTIONS = ["duplicate", "close", "pin", "mute", "reload", "copy", "group", "ungroup", "attach", "detach", "bookmark", "unbookmark", "unload", "load", "reopen", "workspace", "workspace_new", "group_workspace", "move"] as const;

export type TabAction = "duplicate" | "close" | "pin" | "mute" | "reload" | "copy" | "group" | "ungroup" | "attach" | "detach" | "bookmark" | "unbookmark" | "unload" | "load" | "reopen" | "workspace" | "workspace_new" | "group_workspace" | "move";

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

// These act on one window's tabs, so ids from several windows are refused for them. Close and unload run once per window instead.
const ONE_WINDOW_ACTIONS: readonly TabAction[] = ["group", "attach", "detach", "workspace", "workspace_new", "group_workspace"];
const PER_WINDOW_ACTIONS: readonly TabAction[] = ["close", "unload", "load", "reopen"];

type TabActArgs = { action: TabAction; format?: ListFormat; hard?: boolean; force?: boolean; container?: string; workspace?: string; follow?: boolean; group?: string; window?: string; folder?: string; tabs?: string; to?: string; side?: "before" | "after"; outside?: boolean };

const close_limit_refusal = (count: number) => new RuntimeRefusal(`Refused to close ${count} tabs, the limit is ${CLOSE_LIMIT}. Press X, or add --force`);

// One `tabs.move` call: a single tab, or a split view, which goes by one of its tabs because Firefox moves the pair whole. A call with several tabs is never made: Firefox shifts the first tab left for each later tab that came from before the place, so only one tab at a time lands where `index` says.
type MoveChunk = { tabs: ActTab[]; representative: number; pinned: boolean };

function move_chunks(tabs: ActTab[]): MoveChunk[] {
  const chunks: MoveChunk[] = [];
  for (const tab of tabs) {
    const last = chunks.at(-1);
    if (tab.split_id !== -1 && last?.tabs[0]!.split_id === tab.split_id) last.tabs.push(tab);
    else chunks.push({ tabs: [tab], representative: tab.id, pinned: tab.pinned });
  }
  return chunks;
}

export function make_tab_act_handler(deps: TabActDeps) {
  // A range of every shown tab ends the shown workspace, and the window shows the one used last. Firefox would close the window.
  async function close(window_id: number, tabs: ActTab[], force: boolean): Promise<void> {
    if (!force && tabs.length > CLOSE_LIMIT) throw close_limit_refusal(tabs.length);
    const ids = tabs.map((tab) => tab.id);
    await deps.before_close(window_id, ids, async (outcome, fresh_ids) => {
      // The outcome counts other closes under way too, and a range that leaves a shown tab is never refused for those.
      if (outcome === "closes_window" && closes_every_shown_tab(await deps.window_tabs(window_id), ids)) throw new RuntimeRefusal("The range holds every shown tab in the window, use Wc to close the window");
      if (outcome !== "ends_workspace") await focus_outside(window_id, tabs);
      await close_tabs(deps, fresh_ids);
    });
  }

  // Firefox picks its own tab after a close unless the focus left first. A tab of a collapsed group is a poor target, so it counts only when no other tab is outside, and a hidden tab never takes the focus.
  async function focus_outside(window_id: number, tabs: ActTab[]): Promise<void> {
    const active = tabs.find((tab) => tab.active);
    if (!active) return;
    const all = await deps.window_tabs(window_id);
    const inside = new Set(tabs.map((tab) => tab.id));
    const collapsed = await deps.collapsed_group_ids(window_id);
    const outside = (tab: ActTab) => !inside.has(tab.id) && !tab.hidden;
    const target = nearest_tab(all, active.index, (tab) => outside(tab) && !collapsed.has(tab.group_id)) ?? nearest_tab(all, active.index, outside);
    if (target) await deps.activate(target.id);
  }

  // Each tab opens in place and its old tab closes, in strip order, so the range keeps its order. The active tab stays the active one. A tab already in the container stays, and a tab Firefox refuses to open (an about: page) stays while the rest go on.
  async function reopen(window_id: number, tabs: ActTab[], container: string, force: boolean): Promise<void> {
    if (tabs.some((tab) => tab.incognito)) throw new RuntimeRefusal("A private window has no containers");
    if (!force && tabs.length > CLOSE_LIMIT) throw new RuntimeRefusal(`Refused to reopen ${tabs.length} tabs, the limit is ${CLOSE_LIMIT}. Add --force`);
    const store_id = await resolve_container_store_id(container, deps.find_container_store_id);
    const { group_lost } = await reopen_tabs_in_container(deps, tabs.map((tab) => ({ ...tab, window_id })), store_id, new Set(tabs.filter((tab) => tab.active).map((tab) => tab.id)));
    if (group_lost.length > 0) throw new RuntimeRefusal(group_lost_notice(group_lost.length));
  }

  // A tab of another workspace can still be selected, and it is none of the tabs the user sees.
  async function send(ctx: CommandContext, tabs: ActTab[], name: string, options: { follow: boolean; starts: boolean }): Promise<void> {
    const visible = tabs.filter(counts_as_visible);
    if (visible.length === 0) throw new RuntimeRefusal("No tabs selected");
    await deps.send_to_workspace(ctx, visible.map((tab) => tab.id), name, options);
  }

  // The active tab may unload too: the focus moves to another loaded tab first, and a range with no such tab outside it keeps the active tab loaded.
  // A tab that shares the screen, the camera or the microphone is skipped here. `tab.unload` on one tab still unloads it.
  // Tabs named by id (`explicit`) never move the focus: the active tab of a window is skipped, which keeps the line's own tab where it is.
  async function change_loaded(ctx: CommandContext, window_id: number, tabs: ActTab[], unloaded: boolean, explicit: boolean): Promise<void> {
    const active = tabs.find((tab) => tab.active);
    const options = { selection: true, ...(!explicit && active && { leave_active: active.id }) };
    const result = await set_unloaded(deps.discard, tabs.map((tab) => tab.id), unloaded, options);
    await report_loaded(deps, ctx, window_id, unloaded ? "unloaded" : "loaded", result);
  }

  // Each copy opens right after its tab, from the last tab back, so the indexes of the tabs before it still hold. A tab of another workspace that is still selected gets no copy in this one.
  async function duplicate(tabs: ActTab[]): Promise<void> {
    const visible = tabs.filter(counts_as_visible);
    if (visible.length === 0) throw new RuntimeRefusal("No tabs selected");
    for (const tab of visible.toReversed()) await deps.duplicate(tab.id, tab.index + 1);
  }

  // A tab in no group is left out. Pinned tabs hold no group, so they are left out too.
  async function ungroup(tabs: ActTab[]): Promise<void> {
    const grouped = tabs.filter((tab) => tab.group_id !== -1);
    if (grouped.length === 0) throw new RuntimeRefusal("No selected tab is in a group");
    await ungroup_tabs(deps.group, grouped.map((tab) => tab.id));
  }

  // The text joins a group of this workspace, as `tabgroup.add` does, or names a new one. An empty text makes a new untitled group.
  async function group_into(window_id: number, ids: number[], text: string): Promise<void> {
    if (text.trim() === "") return void (await group_tabs(deps.group, ids, {}));
    const joinable = groups_with_shown_tab(await deps.groups_in_window(window_id), await deps.window_tabs(window_id));
    const match = find_group(joinable, text);
    if (match.kind === "ambiguous") throw new RuntimeRefusal(`Several groups are titled "${text.trim()}", name one with its id, for example "${text.trim()} #${match.ids[0]}"`);
    await group_tabs(deps.group, ids, match.kind === "found" ? { group_id: match.id } : { title: text.trim() });
  }

  // Every shown tab of each group that holds a selected tab goes, so each group moves whole. A selected tab in no group stays, and so does a group with a tab in another workspace,
  // because the send keeps only a group that goes whole. The send's notice counts both.
  async function send_groups(ctx: CommandContext, window_id: number, tabs: ActTab[], name: string, follow: boolean): Promise<void> {
    const visible = tabs.filter(counts_as_visible);
    const touched = new Set(visible.map((tab) => tab.group_id).filter((id) => id !== -1));
    if (touched.size === 0) throw new RuntimeRefusal("No selected tab is in a group");
    const window_tabs = await deps.window_tabs(window_id);
    const spans_workspaces = (group_id: number) => window_tabs.some((tab) => tab.group_id === group_id && !counts_as_visible(tab));
    const whole = new Set([...touched].filter((group_id) => !spans_workspaces(group_id)));
    const spanning = touched.size - whole.size;
    if (whole.size === 0) throw new RuntimeRefusal(`The selected ${plural(spanning, "group has", "groups have")} tabs in another workspace`);
    const loose = visible.filter((tab) => tab.group_id === -1).length;
    const left_out = [loose > 0 ? `${plural(loose, "tab", "tabs")} in no group` : "", spanning > 0 ? `${plural(spanning, "group", "groups")} with tabs in another workspace` : ""].filter(Boolean).join(" and ");
    const members = window_tabs.filter((tab) => whole.has(tab.group_id));
    await deps.send_to_workspace(ctx, members.map((tab) => tab.id), name, { follow, starts: false, whole_group: true, ...(left_out && { left_out }) });
  }

  // A move of every shown tab would make Firefox close the window with the tabs it hides, so it runs by the last shown tab rule of a close: the window shows the workspace used last first.
  // With no other workspace, a move that leaves a hidden tab behind is refused. One that takes every tab of the window closes it, as Firefox does.
  // Firefox moves a split view's pair whole, so the partner of a selected tab leaves too, and the rule counts it.
  async function move_out(window_id: number, tabs: ActTab[], move: (ids: number[]) => Promise<void>, { keeps_a_tab }: { keeps_a_tab: boolean }): Promise<void> {
    const visible = tabs.filter(counts_as_visible);
    if (visible.length === 0) throw new RuntimeRefusal("No tabs selected");
    const moving = visible.map((tab) => tab.id);
    const window_tabs = await deps.window_tabs(window_id);
    const split_ids = new Set(visible.map((tab) => tab.split_id).filter((id) => id !== -1));
    const leaving = window_tabs.filter((tab) => moving.includes(tab.id) || (split_ids.has(tab.split_id) && counts_as_visible(tab))).map((tab) => tab.id);
    if (keeps_a_tab && leaving.length === window_tabs.length) throw new RuntimeRefusal("The selection holds every tab in the window");
    await deps.before_close(window_id, leaving, async (outcome, fresh_ids) => {
      if (outcome === "closes_window" && (await deps.window_tabs(window_id)).some((tab) => !leaving.includes(tab.id))) throw new RuntimeRefusal("The selection holds every shown tab in the window, and the window has no other workspace to show");
      const fresh_moving = moving.filter((id) => fresh_ids.includes(id));
      if (fresh_moving.length > 0) await move(fresh_moving);
    });
  }

  // Drops the tabs beside the destination tab, in their strip order, from any window of the destination's privacy. The place is a real index of the destination window, where hidden tabs and tabs of other workspaces count, as in `tab.move`.
  // Firefox moves a split view as one unit, so a tab's partner comes along, and the drop never lands between a pair. A tab that is the destination, or the partner of it, is refused.
  async function move(tabs: ActTab[], to: string, side: "before" | "after", outside = false): Promise<void> {
    const [destination] = await deps.tabs_by_id([Number(to)]);
    if (!destination) throw new RuntimeRefusal("The destination tab is gone");
    const sources = await deps.tabs_by_id(tabs.map((tab) => tab.id));
    if (sources.some((tab) => tab.incognito !== destination.incognito)) throw new RuntimeRefusal("Refused: the tabs and the destination differ in privacy");
    const source_windows = [...new Set(sources.map((tab) => tab.window_id))].toSorted((a, b) => a - b);
    const groups: ActTab[][] = [];
    for (const source_window of source_windows) {
      const whole = await with_split_partners(source_window, sources.filter((tab) => tab.window_id === source_window));
      if (whole.some((tab) => tab.id === destination.id)) throw new RuntimeRefusal("The destination tab is one of the moving tabs, or shares a split view with one");
      groups.push(whole);
    }
    let anchor = { id: destination.id, side };
    // Each chunk lands from the live tab list, so a place never goes stale after the chunk before it.
    async function place(chunk: MoveChunk): Promise<void> {
      const ids = chunk.tabs.map((tab) => tab.id);
      const live = await deps.window_tabs(destination!.window_id);
      const rest = live.filter((tab) => !ids.includes(tab.id));
      const anchor_tab = rest.find((tab) => tab.id === anchor.id);
      if (!anchor_tab) throw new RuntimeRefusal("The destination tab is gone");
      const unit = anchor_tab.split_id === -1 ? [anchor_tab] : rest.filter((tab) => tab.split_id === anchor_tab.split_id);
      const wanted = anchor.side === "before" ? rest.indexOf(unit[0]!) : rest.indexOf(unit.at(-1)!) + 1;
      const pinned_count = rest.filter((tab) => tab.pinned).length + (chunk.pinned ? ids.length : 0);
      const index = clamp_to_own_side(wanted, { pinned: chunk.pinned, pinned_count, total: rest.length + ids.length, count: ids.length });
      const start = Math.min(...live.filter((tab) => ids.includes(tab.id)).map((tab) => tab.index));
      // A pair moved one place right would land on its partner's place, which Firefox takes as a swap. The tab after the pair steps over it instead, as `tab.move` does.
      const step_over = ids.length > 1 && index === start + 1 ? live.find((tab) => tab.index === start + ids.length) : undefined;
      if (step_over) await move_tabs(deps, [step_over.id], start, destination!.window_id);
      else await move_tabs(deps, [chunk.representative], index, destination!.window_id);
      // The chunks after it keep the source order by following it. A pinned chunk the boundary pulled away from an unpinned destination is left out, so the chunks after it still land beside the destination.
      // An unpinned chunk beside a pinned destination is pulled to the first unpinned place on either side, so the next one must follow it.
      if ((anchor.side === "after" && chunk.pinned === destination!.pinned) || (!chunk.pinned && destination!.pinned)) anchor = { id: ids.at(-1)!, side: "after" };
    }
    async function drop(group: ActTab[]): Promise<void> {
      for (const chunk of move_chunks(group)) await place(chunk);
    }
    for (const [at, group] of groups.entries()) {
      const source_window = source_windows[at]!;
      if (source_window === destination.window_id) await drop(group);
      else await move_out(source_window, group, (fresh_ids) => drop(group.filter((tab) => fresh_ids.includes(tab.id))), { keeps_a_tab: false });
    }
    if (outside && destination.group_id !== -1) await leave_destination_group(destination, groups.flat(), side);
  }

  // Firefox lets a tab dropped at the edge of a group join it, and a moved member of the group stays in it. With `outside` every moved tab that sits in the group goes out, the last first on the after side. The moved tabs sit side by side at the edge of the members that stay, so each leaves from the edge and keeps its place.
  async function leave_destination_group(destination: WindowTab, moved: ActTab[], side: "before" | "after"): Promise<void> {
    const ids = new Set(moved.map((tab) => tab.id));
    const joined = (await deps.window_tabs(destination.window_id)).filter((tab) => ids.has(tab.id) && tab.group_id === destination.group_id);
    for (const tab of side === "after" ? joined.toReversed() : joined) await ungroup_tabs(deps.group, [tab.id]);
  }

  async function with_split_partners(window_id: number, tabs: ActTab[]): Promise<ActTab[]> {
    if (tabs.every((tab) => tab.split_id === -1)) return tabs.toSorted(by_index);
    const wanted = new Set(tabs.map((tab) => tab.split_id).filter((id) => id !== -1));
    const ids = new Set(tabs.map((tab) => tab.id));
    const partners = (await deps.window_tabs(window_id)).filter((tab) => wanted.has(tab.split_id) && !ids.has(tab.id));
    return [...tabs, ...partners].toSorted(by_index);
  }

  async function act(ctx: CommandContext, window_id: number, tabs: ActTab[], args: TabActArgs, explicit = false): Promise<void> {
    const ids = tabs.map((tab) => tab.id);
    switch (args.action) {
      case "duplicate":
        return duplicate(tabs);
      case "close":
        return close(window_id, tabs, args.force ?? false);
      // Any tab off turns the whole range on, else it turns the whole range off, as the tab list does.
      // Firefox puts a tab it pins after the pinned tabs and a tab it unpins before the other tabs, so pinning in strip order and unpinning in reverse, one tab at a time, keeps the order.
      case "pin": {
        const pinned = tabs.some((tab) => !tab.pinned);
        for (const id of pinned ? ids : ids.toReversed()) await set_pinned(deps, [id], pinned);
        return;
      }
      case "mute":
        return set_muted(deps, ids, tabs.some((tab) => !tab.muted));
      case "reload":
        await Promise.all(ids.map((id) => deps.reload(id, args.hard ?? false)));
        return;
      case "copy":
        return deps.copy(ctx, ids, args.format ?? "markdown");
      case "group":
        return group_into(window_id, ids, args.group ?? "");
      case "ungroup":
        return ungroup(tabs);
      case "attach": {
        const target = await deps.window_target(ctx, args.window ?? "");
        return move_out(window_id, tabs, (moving) => deps.move_to_window(moving, target), { keeps_a_tab: false });
      }
      case "detach":
        return move_out(window_id, tabs, deps.move_to_new_window, { keeps_a_tab: true });
      case "bookmark":
        return deps.bookmark(ctx, tabs, args.folder ?? "");
      case "unbookmark":
        return deps.unbookmark(ctx, tabs);
      case "unload":
      case "load":
        return change_loaded(ctx, window_id, tabs, args.action === "unload", explicit);
      case "reopen":
        return reopen(window_id, tabs, args.container!, args.force ?? false);
      case "workspace":
        return send(ctx, tabs, args.workspace!, { follow: args.follow ?? false, starts: false });
      case "workspace_new":
        return send(ctx, tabs, args.workspace ?? "", { follow: args.follow ?? false, starts: true });
      case "group_workspace":
        return send_groups(ctx, window_id, tabs, args.workspace!, args.follow ?? false);
      case "move":
        return move(tabs, args.to!, args.side ?? "after", args.outside ?? false);
    }
  }

  // Runs every window and then reports the refusals together, so a window that refuses does not keep the others from acting.
  async function in_each_window(windows: ReadonlyMap<number, WindowTab[]>, run: (window_id: number, tabs: WindowTab[]) => Promise<void>): Promise<void> {
    const refusals: string[] = [];
    for (const [window_id, tabs] of windows) {
      try {
        await run(window_id, tabs);
      } catch (error) {
        if (!(error instanceof RuntimeRefusal)) throw error;
        refusals.push(error.message);
      }
    }
    if (refusals.length > 0) throw new RuntimeRefusal(refusals.join(". "));
  }

  // The tabs the command line named by id. Only a line that redeemed its ticket may name them, and only tabs of the line's own privacy.
  // The line's own tab stays out of reopen and unload, and the refusal at the end says so.
  async function act_on_ids(ctx: CommandContext, args: TabActArgs): Promise<void> {
    if (ctx.from_open_line !== true) throw new RuntimeRefusal("Tab ids come only from an open command line");
    if (ctx.tab_id === undefined) throw new RuntimeRefusal("No tab");
    const wanted = [...new Set(args.tabs!.split(" ").map(Number))];
    const [line_tab] = await deps.tabs_by_id([ctx.tab_id]);
    if (!line_tab) throw new RuntimeRefusal("The tab of this line is gone");
    const found = await deps.tabs_by_id(wanted);
    if (found.some((tab) => tab.incognito !== line_tab.incognito)) throw new RuntimeRefusal("Refused: the tabs and this line differ in privacy");
    if (found.length === 0) throw new RuntimeRefusal("No tabs selected");
    const leaves_line_tab = args.action === "reopen" || args.action === "unload";
    const targets = leaves_line_tab ? found.filter((tab) => tab.id !== line_tab.id) : found;
    if (targets.length === 0) throw new RuntimeRefusal("Only the tab of this line is selected, and it stays");
    const windows = new Map<number, WindowTab[]>();
    for (const tab of targets.toSorted((a, b) => a.window_id - b.window_id || a.index - b.index)) windows.set(tab.window_id, [...(windows.get(tab.window_id) ?? []), tab]);
    if (windows.size > 1 && ONE_WINDOW_ACTIONS.includes(args.action)) throw new RuntimeRefusal(`The tabs are in ${windows.size} windows, and this action works on one window`);
    if (args.action === "close" && !(args.force ?? false) && targets.length > CLOSE_LIMIT) throw close_limit_refusal(targets.length);
    if (PER_WINDOW_ACTIONS.includes(args.action)) await in_each_window(windows, (window_id, tabs) => act({ ...ctx, window_id }, window_id, tabs, args, true));
    else {
      // A one-window action reads its window from the context, and the tabs can sit in a window other than the line's.
      const [first_window] = windows.keys();
      await act(ONE_WINDOW_ACTIONS.includes(args.action) ? { ...ctx, window_id: first_window } : ctx, first_window!, [...windows.values()].flat(), args, true);
    }
    if (targets.length < found.length) throw new RuntimeRefusal("The tab of this line was left out");
  }

  // One tab is a range of one: the keys and the typed command act on the tab itself.
  return async (ctx: CommandContext, args: TabActArgs): Promise<void> => {
    if (ctx.window_id === undefined) throw new RuntimeRefusal("No window");
    if (args.tabs) return act_on_ids(ctx, args);
    const tabs = await deps.selected_tabs(ctx.window_id);
    if (tabs.length === 0) throw new RuntimeRefusal("No tabs selected");
    return act(ctx, ctx.window_id, tabs, args);
  };
}

const to_act_tab = (tab: browser.tabs.Tab): ActTab => ({
  id: tab.id!,
  index: tab.index,
  active: tab.active,
  pinned: tab.pinned,
  muted: !!tab.mutedInfo?.muted,
  hidden: !!tab.hidden,
  group_id: tab.groupId ?? -1,
  split_id: tab.splitViewId ?? -1,
  url: tab.url ?? "",
  title: tab.title ?? "",
  cookie_store_id: tab.cookieStoreId,
  incognito: tab.incognito,
});

const by_index = (a: ActTab, b: ActTab) => a.index - b.index;

// The `copy.tabs` body over the selected tabs, into the unnamed register.
export const copy_selected_tabs =
  (copy_deps: CopyTabsDeps, get_tab: (tab_id: number) => Promise<browser.tabs.Tab>): TabActDeps["copy"] =>
  async (ctx, tab_ids, format) => {
    const is_private = await copy_deps.is_private(ctx);
    const tabs = await Promise.all(tab_ids.map(get_tab));
    const listed = listed_tabs(tabs, { window_id: ctx.window_id!, incognito: is_private });
    await copy_listed_tabs(copy_deps, ctx, listed, format, "", is_private);
  };

const browser_tab_act_deps: TabActDeps = {
  ...browser_tab_action_deps,
  find_container_store_id,
  tabs_by_id: async (tab_ids) => (await Promise.all(tab_ids.map((id) => refused_as(browser.tabs.get(id), undefined)))).flatMap((tab) => (tab?.id === undefined ? [] : [{ ...to_act_tab(tab), window_id: tab.windowId! }])),
  selected_tabs: async (window_id) => {
    const selected = (await browser.tabs.query({ windowId: window_id, highlighted: true })).map(to_act_tab);
    return (selected.length > 0 ? selected : (await browser.tabs.query({ windowId: window_id, active: true })).map(to_act_tab)).toSorted(by_index);
  },
  window_tabs: async (window_id) => (await browser.tabs.query({ windowId: window_id })).map(to_act_tab).toSorted(by_index),
  collapsed_group_ids: async (window_id) => new Set((await browser.tabGroups.query({ windowId: window_id, collapsed: true })).map((group) => group.id)),
  activate: async (tab_id) => void (await browser.tabs.update(tab_id, { active: true })),
  reload: (tab_id, bypass_cache) => browser.tabs.reload(tab_id, { bypassCache: bypass_cache }),
  duplicate: async (tab_id, index) => void (await browser.tabs.duplicate(tab_id, { active: false, index })),
  group: browser_group_deps,
  groups_in_window: async (window_id) => (await browser.tabGroups.query({ windowId: window_id })).map((group) => ({ id: group.id, title: group.title ?? "" })),
  discard: browser_discard_deps,
  toast: (ctx, kind, message) => show_toast_on_tab(ctx, "tab.act", message, kind),
  copy: copy_selected_tabs(browser_copy_tabs_deps, (id) => browser.tabs.get(id)),
  window_target: attach_target_id,
  move_to_window: move_tabs_to_window,
  move_to_new_window: move_tabs_to_new_window,
  bookmark: (ctx, tabs, folder) => add_many_bookmarks(ctx, tabs, folder),
  unbookmark: (ctx, tabs) => remove_many_bookmarks(ctx, tabs),
  before_close: browser_last_tab.before_close,
  send_to_workspace: send_tabs_to_workspace,
};

const handler = make_tab_act_handler(browser_tab_act_deps);

define("tab.act", {
  label: "Act on the selected tabs",
  intent: `Act on the selected tabs. They are the tab range of the focused vertical tab strip, or a selection made with the mouse. With one tab selected it acts on that tab. Duplicate opens a copy of each tab right after it, in the background. Firefox does not pin a copy. Close takes at most ${CLOSE_LIMIT} tabs unless force is on, and moves the focus to the nearest tab outside first. Pin and mute turn every tab on when any is off, else every tab off. Reload reloads each tab, and with hard it skips the cache. Unload and load unload or load each tab, as tab.unload does, except that unload also skips a tab that shares the screen, the camera or the microphone. An audible tab is skipped too, and the active tab unloads after the focus moves to another loaded tab, or stays loaded and is counted as skipped when no other loaded tab is outside the selection. Copy writes the web tabs as a list. Group puts the tabs in a group and refuses a pinned tab. Name a group of this workspace to join it, or a new title to start a group with that title. With no name it starts an untitled group. Ungroup takes each grouped tab out of its group and skips a tab with no group. Attach moves the tabs to the named window, or with no window to the one used last, as tab.attach does. Detach moves the tabs to a new window in their order, and refuses a selection of every tab in the window. Attach and detach take a tab out of its group. When they take every shown tab, the window shows the workspace used last first, and with no other workspace they refuse when a hidden tab would stay behind. Bookmark files each web tab that has no bookmark in the named folder, or with no folder in the default one. A managed folder is refused. Unbookmark removes the bookmarks of each address the tabs hold, once, and skips an address that is no web page, has none or has only managed ones. Reopen opens each tab again in the named container, in the same place, and closes the old tab. A tab already in that container stays, and so does a tab Firefox refuses to open. Reopen takes at most ${CLOSE_LIMIT} tabs unless force is on. A private window is refused. Workspace sends the tabs to the named workspace, or starts one of that name. The window stays on its workspace unless follow is on or no tab is left there. A workspace that another window hides takes the tabs there. Follow is refused for it, and the window shows the workspace used last when no tab is left. Pinned tabs show in every workspace and are skipped, and a tab leaves its group unless the whole group of two or more goes. One tab of a split view is refused. A workspace that another window shows, the workspace the tabs are in and a private window are refused. Workspace new sends the tabs to a new workspace by the same rules. With no name it gets the next free number, and a name another workspace holds is refused. Group workspace sends every shown tab of each group that holds a selected tab to the named workspace by the same rules, and each group stays a group. A selected tab in no group stays, and the toast counts it. With tabs set, the tabs are those ids and no others, and only the open command line may name them. The ids must be of the command line's own privacy. Group, attach, detach and the workspace actions refuse ids from several windows. Close and unload act on each window in turn. Reopen and unload leave out the tab of the command line, and say so. Unload never moves the focus there, and skips the active tab of a window. Move puts the tabs beside the tab of the id in to, before it or after it by side, in their strip order, and takes tabs from other windows into its window. Hidden tabs and tabs of other workspaces count for the place. A pinned tab lands among the pinned tabs and an unpinned one after them. A split view moves whole and is never cut by the drop. A tab dropped inside a group joins it, and with outside on, any moved tab that ends in the group of the destination goes out of it again. The destination may not be one of the tabs.`,
  params: [
    {
      name: "action",
      type: "enum",
      values: TAB_ACTIONS,
      value_labels: { duplicate: "to duplicate", close: "to close", pin: "to toggle the pin", mute: "to toggle the mute", reload: "to reload", copy: "to copy as a list", group: "to put in a group", ungroup: "to take out of the group", attach: "to move to another window", detach: "to move to a new window", bookmark: "to bookmark", unbookmark: "to remove the bookmarks", unload: "to unload", load: "to load", reopen: "to reopen in a container", workspace: "to send to a workspace", workspace_new: "to send to a new workspace", group_workspace: "to send their groups to a workspace", move: "to move beside a tab" },
      description: { duplicate: "Open a copy of each tab.", close: "Close the tabs.", pin: "Pin the tabs, or unpin them when all are pinned.", mute: "Mute the tabs, or unmute them when all are muted.", reload: "Reload the tabs.", copy: "Copy the web tabs as a list.", group: "Put the tabs in a group.", ungroup: "Take the tabs out of their groups.", attach: "Move the tabs to another window.", detach: "Move the tabs to a new window.", bookmark: "Bookmark the web tabs.", unbookmark: "Remove the bookmarks of the tabs' pages.", unload: "Unload the tabs.", load: "Load the unloaded tabs.", reopen: "Reopen the tabs in a container.", workspace: "Send the tabs to a workspace.", workspace_new: "Send the tabs to a new workspace.", group_workspace: "Send the groups of the tabs to a workspace.", move: "Move the tabs beside another tab." },
    },
    {
      name: "format",
      type: "enum",
      values: LIST_FORMATS,
      default: "markdown",
      when: { action: ["copy"] },
      short: { plain: "u", org: "o", title: "t" },
      value_labels: { plain: "as plain addresses", org: "as an Org list", title: "as page titles" },
      description: { plain: "Copy the addresses, one per line.", org: "Copy an Org list.", title: "Copy the titles, one per line." },
    },
    // The one arm never holds under this param's own `when`, which is how a conditional param is required: reopen has no container to fall back on.
    { name: "container", type: "string", short: "c", values: { from: "containers" }, default: [{ value: "default", when: { action: ["close"] } }], when: { action: ["reopen"] }, description: "Reopen in this container, or in none for default." },
    { name: "hard", type: "bool", default: false, when: { action: ["reload"] }, description: "Skip the cache." },
    { name: "group", type: "string", default: "", values: { from: "groups" }, when: { action: ["group"] }, description: "Join a group here, or start one with this title." },
    { name: "window", type: "string", default: "", values: { from: "windows" }, pattern: "^\\s*$|^\\s*\\d+(\\s|$)", when: { action: ["attach"] }, description: "Move to the window of this number." },
    { name: "folder", type: "string", default: "", values: { from: "folders" }, when: { action: ["bookmark"] }, description: "File the bookmarks in this folder." },
    { name: "force", type: "bool", default: false, when: { action: ["close", "reopen"] }, description: `Act on more than ${CLOSE_LIMIT} tabs.` },
    // Required for `workspace`, by the same arm as `container`. A command takes one free text, so the name of a new workspace is this param too.
    {
      name: "workspace",
      type: "string",
      rest: true,
      main: true,
      pattern_arms: [
        { pattern: NEW_NAME_PATTERN, when: { action: ["workspace", "group_workspace"] } },
        { pattern: `^\\s*$|${NEW_NAME_PATTERN}`, when: { action: ["workspace_new"] } },
      ],
      values: { from: "send_workspaces" },
      default: [
        { value: "1", when: { action: ["close"] } },
        { value: "", when: { action: ["workspace_new"] } },
      ],
      when: { action: ["workspace", "workspace_new", "group_workspace"] },
      description: "Send to, or start, the workspace of this name.",
    },
    // Required for `move` by the same arm trick as `container`.
    { name: "to", type: "string", pattern: "^\\d+$", default: [{ value: "0", when: { action: ["close"] } }], when: { action: ["move"] }, description: "Move beside the tab of this id." },
    { name: "side", type: "enum", values: ["after", "before"], default: "after", when: { action: ["move"] }, short: { before: "b" }, value_labels: { before: "before that tab" }, description: { before: "Land before that tab, not after it." } },
    { name: "outside", type: "bool", default: false, when: { action: ["move"] }, description: "Land outside the group of that tab, not in it." },
    { name: "follow", type: "bool", default: false, when: { action: ["workspace", "workspace_new", "group_workspace"] }, description: "Show that workspace too." },
    // The command line names the tabs it lists. The pattern caps the count at 5000. `when` holds for every action and leaves the param absent unless given: an optional param would fill "" into every key's args and change the keys' trees.
    { name: "tabs", type: "string", pattern: "^\\d+( \\d+){0,4999}$", when: { action: TAB_ACTIONS }, description: "Act on these tab ids." },
  ],
  bridge: false,
  runs_in: "background",
  repeatable: false,
  modes: ["normal", "tab_visual", "list_tab"],
  run: (ctx, args) => handler(ctx, args),
});

