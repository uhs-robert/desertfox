import { RuntimeRefusal } from "../shared/command.ts";
import type { CommandContext } from "../shared/command.ts";
import type { Outcome } from "../shared/messages/content.ts";
import type { ToastKind } from "../shared/messages/tab.ts";
import type { ListedTab } from "../shared/completion/tab_rows.ts";
import { show_toast_on_tab } from "../background/browser_deps.ts";
import { browser_tab_action_deps, clamp_to_own_side, group_lost_notice, move_tabs, reopen_in_container, set_muted, set_pinned } from "../background/tab_actions.ts";
import type { TabActionDeps } from "../background/tab_actions.ts";
import { browser_discard_deps, describe_result, set_unloaded } from "../background/tab_discard.ts";
import type { DiscardDeps, SetUnloadedResult } from "../background/tab_discard.ts";
import { browser_complete_items_deps, read_tabs } from "../background/complete_items.ts";
import { get_config } from "../background/config_main.ts";
import { counts_as_visible, is_switch_stop } from "../shared/tab_visible.ts";
import { shared_last_used_tabs } from "../background/last_used_tab.ts";
import { ignore_refusal } from "../shared/swallow.ts";
import { browser_last_tab } from "../background/last_tab.ts";
import type { BeforeClose } from "../background/last_tab.ts";
import { record_close_batch, shared_close_batches } from "../background/close_batches.ts";
import type { RecordBatch } from "../background/close_batches.ts";
import { best_match } from "../shared/score.ts";
import { site_key } from "../shared/site_key.ts";
import { define } from "../shared/registry/builtin.ts";
import type { FindContainerStoreId } from "./open_target.ts";
import { find_container_store_id, require_tab_id, resolve_container_store_id } from "./open_target.ts";

export type TabInfo = {
  id: number;
  index: number;
  pinned: boolean;
  // Hidden by an extension. Firefox's own tab switch steps over these.
  hidden: boolean;
  // -1 for a tab in no split view.
  split_id: number;
  active: boolean;
  audible: boolean;
  muted: boolean;
  url: string | undefined;
  cookie_store_id: string | undefined;
  // -1 or left out for a tab in no tab group.
  group_id?: number;
};

export type TabDeps = TabActionDeps & {
  tabs_in_window: (window_id: number) => Promise<TabInfo[]>;
  activate: (tab_id: number) => Promise<void>;
  duplicate: (tab_id: number) => Promise<void>;
  detach_to_new_window: (tab_id: number) => Promise<void>;
  // The newest close whole: every tab of a close that took several at once, else one tab. False when the closed-tab list is empty.
  restore_last_close: () => Promise<boolean>;
  // The newest closed tabs, one at a time. Answers how many reopened.
  restore_tabs: (count: number) => Promise<number>;
  // Closes again what the newest `u` reopened, or that many of the newest reopened tabs, through `close_in_window`. Answers how many closed.
  redo_close: (count: number, close_in_window: (window_id: number, tab_ids: number[]) => Promise<unknown>) => Promise<number>;
  record_batch: RecordBatch;
  // Undefined when no container has the name.
  find_container_store_id: FindContainerStoreId;
  // The tabs the line lists, the same list the completion shows: the line's window, or every window, and only tabs of the line's privacy.
  listed_tabs: (ctx: CommandContext) => Promise<ListedTab[]>;
  focus_window: (window_id: number) => Promise<void>;
  // Undefined when the tab is gone.
  tab_place: (tab_id: number) => Promise<{ window_id: number; incognito: boolean } | undefined>;
  // The ids of the tab groups of the window that are collapsed.
  collapsed_group_ids: (window_id: number) => Promise<number[]>;
  // The tab used before the current one in any window of this privacy.
  last_used_tab_of: (incognito: boolean) => Promise<number | undefined>;
  // What `tab.unload` and `tab.load` act through.
  discard: DiscardDeps;
  toast: (ctx: CommandContext, kind: ToastKind, message: string) => Promise<void>;
  before_close: BeforeClose;
  is_closing: (tab_id: number) => boolean;
};

type UnloadSide = "none" | "all_before" | "all_after" | "site";

type CloseSide = "none" | "all_before" | "all_after" | "focus_previous" | "site" | "others";

type Position = { tabs: TabInfo[]; current: TabInfo };

// The toast goes to the tab that is active now: the command's own tab may have just unloaded, and a discarded tab shows nothing.
export async function report_loaded(deps: { discard: Pick<DiscardDeps, "tabs_in_window">; toast: TabDeps["toast"] }, ctx: CommandContext, window_id: number, verb: "unloaded" | "loaded", result: SetUnloadedResult): Promise<void> {
  const message = describe_result(verb, result);
  if (result.changed.length === 0) throw new RuntimeRefusal(message);
  const active = (await deps.discard.tabs_in_window(window_id)).find((tab) => tab.active);
  await deps.toast(active ? { ...ctx, tab_id: active.id, frame_id: 0 } : ctx, result.skipped.length === 0 ? "success" : "warning", message);
}

export function make_tab_handlers(deps: TabDeps) {
  async function position_of(ctx: CommandContext): Promise<Position> {
    if (ctx.window_id === undefined) throw new RuntimeRefusal("No window");
    require_tab_id(ctx);
    const tabs = await deps.tabs_in_window(ctx.window_id);
    const current = tabs.find((tab) => tab.id === ctx.tab_id);
    if (!current) throw new RuntimeRefusal("the active tab is gone");
    return { tabs, current };
  }

  // The tabs a place number counts, collapsed groups included.
  async function visible_position_of(ctx: CommandContext): Promise<{ visible: TabInfo[] }> {
    const { tabs } = await position_of(ctx);
    return { visible: tabs.filter(counts_as_visible) };
  }

  // The ids of the collapsed tab groups, read only when some tab of the window is in a group.
  async function collapsed_groups_of(window_id: number, tabs: readonly TabInfo[]): Promise<ReadonlySet<number>> {
    if (tabs.every((tab) => (tab.group_id ?? -1) === -1)) return new Set();
    return new Set(await deps.collapsed_group_ids(window_id));
  }

  // The tabs that count as stops for a close. The closing tab stands in for the active tab, as the key may come from a tab that is no longer active.
  const stops_for = (tabs: readonly TabInfo[], collapsed: ReadonlySet<number>, current_id: number): TabInfo[] =>
    tabs.filter((tab) => is_switch_stop({ ...tab, active: tab.id === current_id }, collapsed));

  // The tabs a close may hand the focus to: the shown tabs outside collapsed groups (the closing tab stays so its place holds) first, then all shown tabs,
  // so a close whose only fitting tabs sit in collapsed groups keeps its old choice.
  async function focus_pools(window_id: number, tabs: readonly TabInfo[], current_id: number): Promise<{ open: TabInfo[]; shown: TabInfo[] }> {
    const shown = tabs.filter(counts_as_visible);
    return { open: stops_for(shown, await collapsed_groups_of(window_id, tabs), current_id), shown };
  }

  // The pool for a close that picks by place: the open tabs, or all shown tabs when no open tab is left outside the closing ones.
  async function place_pool(window_id: number, tabs: readonly TabInfo[], current_id: number, closing: readonly number[]): Promise<TabInfo[]> {
    const { open, shown } = await focus_pools(window_id, tabs, current_id);
    return open.some((tab) => !closing.includes(tab.id)) ? open : shown;
  }

  // The nearest tab that `fits` outside collapsed groups, else among all shown tabs.
  async function nearest_focus(window_id: number, tabs: readonly TabInfo[], current_id: number, index: number, fits: (tab: TabInfo) => boolean): Promise<TabInfo | undefined> {
    const { open, shown } = await focus_pools(window_id, tabs, current_id);
    return nearest_tab(open, index, fits) ?? nearest_tab(shown, index, fits);
  }

  // The focus leaves the closing tabs for the nearest shown tab first, as `dd` moves it, so Firefox does not pick its own tab.
  async function focus_outside(window_id: number, closing: readonly number[]): Promise<void> {
    const tabs = await deps.tabs_in_window(window_id);
    const active = tabs.find((tab) => tab.active);
    if (!active || !closing.includes(active.id)) return;
    const outside = await nearest_focus(window_id, tabs, active.id, active.index, (tab) => !closing.includes(tab.id));
    if (outside) await deps.activate(outside.id);
  }

  // `steps` single presses of the tab switch, as one step. A tab that leaves the stops once the focus moves (hidden, or in a collapsed group) is not counted again when the walk wraps past it.
  async function switch_by(ctx: CommandContext, steps: number): Promise<void> {
    const { tabs, current } = await position_of(ctx);
    const collapsed = await collapsed_groups_of(ctx.window_id!, tabs);
    const target = switch_target(tabs, current, collapsed, steps);
    await deps.activate((target ?? current).id);
  }

  async function activate_at(tabs: TabInfo[], index: number): Promise<void> {
    const target = tabs[index];
    if (target) await deps.activate(target.id);
  }

  // A whole number is a place in this window and counts from the end when negative. Other text names a tab, which takes the place of the picked tab, so the tabs between shift like a drag. No text means the offset decides.
  // The place counts the tabs the strip shows, as `tab.goto` does, and maps back to the tab's real index.
  async function move_target(ctx: CommandContext, tabs: TabInfo[], args: { tab: string }): Promise<number | undefined> {
    const text = args.tab.trim();
    if (text === "") return undefined;
    if (WHOLE_NUMBER.test(text)) {
      const visible = tabs.filter(counts_as_visible);
      return visible[goto_target_index(Number(text), visible.length)]?.index;
    }
    const picked = pick_tab(await deps.listed_tabs(ctx), text, ctx.window_id);
    if (picked.window_id !== ctx.window_id) throw new RuntimeRefusal("the picked tab is in another window");
    const index = tabs.find((tab) => tab.id === picked.id)?.index;
    if (index === undefined) throw new RuntimeRefusal("the picked tab is gone");
    return index;
  }

  // Firefox moves a split view as one unit, so the place is where the pair starts. A move onto the partner's place swaps the two tabs instead,
  // and `tab.split_swap` is the key for that, so one step right jumps the tab after the pair over it.
  async function move_split_pair(tabs: TabInfo[], current: TabInfo, target: number | undefined, offset: number, first_place: number): Promise<boolean> {
    const pair = tabs.filter((tab) => tab.split_id === current.split_id);
    const start = Math.min(...pair.map((tab) => tab.index));
    const place = Math.min(Math.max(target ?? start + offset, first_place), tabs.length - pair.length);
    if (place === start) return false;
    const step_over = place === start + 1 ? tabs.find((tab) => tab.index === start + pair.length) : undefined;
    if (step_over) await move_tabs(deps, [step_over.id], start);
    else await move_tabs(deps, [pair.find((tab) => tab.index === start)!.id], place);
    return true;
  }

  // One move as the line says it. False when the tab already sat at its place, so a stepping count stops there.
  async function move_once(ctx: CommandContext, args: { tab: string; offset: number }, { tabs, current }: Position): Promise<boolean> {
    const target = await move_target(ctx, tabs, args);
    const wanted = target ?? clamp_index(current.index + args.offset, tabs.length);
    // Firefox ignores a move across the pinned boundary, so land at the nearest place on the tab's own side.
    const pinned_count = tabs.filter((tab) => tab.pinned).length;
    if (current.split_id !== -1) return move_split_pair(tabs, current, target, args.offset, current.pinned ? 0 : pinned_count);
    const place = clamp_to_own_side(wanted, { pinned: current.pinned, pinned_count, total: tabs.length });
    await move_tabs(deps, [current.id], place);
    return place !== current.index;
  }

  // One move of the whole offset equals the same count of single moves for a tab in no split view whose way crosses no other split view, no tab group edge and no collapsed group.
  // Firefox moves those as a unit, so a single move onto them can land differently from the one jump.
  async function jump_is_exact(ctx: CommandContext, { tabs, current }: Position, total_offset: number): Promise<boolean> {
    if (current.split_id !== -1) return false;
    const pinned_count = tabs.filter((tab) => tab.pinned).length;
    const place = clamp_to_own_side(clamp_index(current.index + total_offset, tabs.length), { pinned: current.pinned, pinned_count, total: tabs.length });
    const low = Math.min(current.index, place);
    const high = Math.max(current.index, place);
    const way = tabs.filter((tab) => tab.index >= low && tab.index <= high && tab.id !== current.id);
    const group_id = current.group_id ?? -1;
    if (way.some((tab) => tab.split_id !== -1 || (tab.group_id ?? -1) !== group_id)) return false;
    if (group_id === -1 || ctx.window_id === undefined) return true;
    return !(await deps.collapsed_group_ids(ctx.window_id)).includes(group_id);
  }

  // The subject is the tab named by `tab`, else the line's own tab. A side acts on the neighbors and leaves the subject, except `site`, which acts on the subject too. A count adds neighbors after the subject. Neighbors skip pinned tabs, the subject never does.
  async function change_loaded(ctx: CommandContext, args: { tab: string; side: UnloadSide; count?: number }, unloaded: boolean): Promise<void> {
    const named = args.tab.trim() === "" ? undefined : pick_tab(await deps.listed_tabs(ctx), args.tab, ctx.window_id);
    const window_id = named?.window_id ?? ctx.window_id;
    if (window_id === undefined) throw new RuntimeRefusal("No window");
    const tabs = await deps.tabs_in_window(window_id);
    const subject = tabs.find((tab) => tab.id === (named?.id ?? require_tab_id(ctx)));
    if (!subject) throw new RuntimeRefusal("the tab is gone");
    const unpinned = tabs.filter((tab) => !tab.pinned);
    // The site is read in the line's window, though a named subject may sit in another one.
    const line_window_id = ctx.window_id ?? window_id;
    const site_pool = line_window_id === window_id ? tabs : await deps.tabs_in_window(line_window_id);
    const ids = (
      args.side === "none"
        ? [subject, ...unpinned.filter((tab) => tab.index > subject.index && tab.index < subject.index + (args.count ?? 1))]
        : args.side === "site"
          ? [subject, ...site_tabs(site_pool, subject).filter((tab) => tab.id !== subject.id)]
          : unpinned.filter((tab) => (args.side === "all_before" ? tab.index < subject.index : tab.index > subject.index))
    ).map((tab) => tab.id);
    const result = await set_unloaded(deps.discard, ids, unloaded, ctx.tab_id === undefined ? {} : { leave_active: ctx.tab_id });
    await report_loaded(deps, ctx, window_id, unloaded ? "unloaded" : "loaded", result);
  }

  return {
    next: async (ctx: CommandContext) => {
      await switch_by(ctx, ctx.count ?? 1);
    },
    prev: async (ctx: CommandContext) => {
      await switch_by(ctx, -(ctx.count ?? 1));
    },
    goto: async (ctx: CommandContext, args: { index: number }) => {
      if (args.index === NEXT_TAB_INDEX) return switch_by(ctx, 1);
      const { visible } = await visible_position_of(ctx);
      await activate_at(visible, goto_target_index(args.index, visible.length));
    },
    move: async (ctx: CommandContext, args: { tab: string; offset: number }) => {
      const count = ctx.count ?? 1;
      const first = await position_of(ctx);
      if (count === 1 || args.tab.trim() !== "" || !(await jump_is_exact(ctx, first, args.offset * count))) {
        // A place or a tab name ignores the count: its repeats would find the tab already there. A stepping move reads the tabs again before each step.
        let position: Position | undefined = first;
        // A tab reaches an end of the strip in at most as many steps as there are tabs, so more steps could only repeat a move that Firefox did not make.
        for (let step = 0; step < (args.tab.trim() === "" ? Math.min(count, first.tabs.length) : 1); step++) {
          if (!(await move_once(ctx, args, position ?? (await position_of(ctx))))) break;
          position = undefined;
        }
        return;
      }
      await move_once(ctx, { tab: "", offset: args.offset * count }, first);
    },
    duplicate: async (ctx: CommandContext) => {
      const { current } = await position_of(ctx);
      await deps.duplicate(current.id);
    },
    detach: async (ctx: CommandContext) => {
      const { tabs, current } = await position_of(ctx);
      if (tabs.length === 1) throw new RuntimeRefusal("this is the only tab in its window");
      await deps.detach_to_new_window(current.id);
    },
    alternate: async (ctx: CommandContext) => {
      const { tabs, current } = await position_of(ctx);
      const previous_id = await deps.discard.alternate_of(ctx.window_id!);
      const target = tabs.find((tab) => tab.id === previous_id && tab.id !== current.id);
      if (!target) throw new RuntimeRefusal("no previous tab");
      await deps.activate(target.id);
    },
    alternate_any_window: async (ctx: CommandContext) => {
      const current = await deps.tab_place(require_tab_id(ctx));
      if (!current) throw new RuntimeRefusal("the active tab is gone");
      const previous_id = await deps.last_used_tab_of(current.incognito);
      const target = previous_id === undefined || previous_id === ctx.tab_id ? undefined : await deps.tab_place(previous_id);
      if (previous_id === undefined || !target || target.incognito !== current.incognito) throw new RuntimeRefusal("no previous tab");
      await deps.activate(previous_id);
      if (target.window_id !== ctx.window_id) await deps.focus_window(target.window_id);
    },
    goto_audible: async (ctx: CommandContext) => {
      const { tabs, current } = await position_of(ctx);
      const target = next_audible_index(tabs, current.index);
      if (target === undefined) throw new RuntimeRefusal("no tab is playing sound");
      await activate_at(tabs, target);
    },
    pin: async (ctx: CommandContext) => {
      const { current } = await position_of(ctx);
      await set_pinned(deps, [current.id], !current.pinned);
    },
    mute: async (ctx: CommandContext) => {
      const { current } = await position_of(ctx);
      await set_muted(deps, [current.id], !current.muted);
    },
    // A close never activates or closes a hidden tab, as Firefox's own tab menu skips them.
    close: async (ctx: CommandContext, args: { side: CloseSide; count?: number }): Promise<Outcome | undefined> => {
      const { tabs, current } = await position_of(ctx);
      const visible = tabs.filter(counts_as_visible);
      // A close of the shown workspace's last tabs ends that workspace and keeps the window, as tmux does when a session's last window
      // closes. With no other workspace the window closes, as Firefox does.
      // The close that ends the workspace also ends a count, so `5dd` never closes tabs of the workspace shown next.
      // Focus moves to `focus_id` first, so Firefox does not pick the tab it would choose after the close. A tab that is no longer active (the key came from it before a tab switch) leaves focus where it is.
      const close_tabs = async (tab_ids: number[], focus_id?: number): Promise<Outcome | undefined> => {
        // A repeat of a close under way does nothing, so it must not move the focus either.
        if (tab_ids.every(deps.is_closing)) return undefined;
        if (focus_id !== undefined && current.active) await deps.activate(focus_id);
        return deps.before_close(ctx.window_id!, tab_ids, async (outcome, fresh_ids) => {
          await deps.record_batch(fresh_ids, () => deps.remove(fresh_ids));
          return outcome === "ends_workspace" ? { ok: true, cancelled: true } : undefined;
        });
      };
      if (args.side === "site") {
        const closing = site_tabs(visible, current).map((tab) => tab.id);
        // A pinned tab of the site stays open but must not take focus: the focus leaves the site.
        const site = site_key(current.url ?? "").key;
        const outside = await nearest_focus(ctx.window_id!, tabs, current.id, current.index, (tab) => site_key(tab.url ?? "").key !== site);
        return close_tabs(closing, outside?.id);
      }
      if (args.side === "others") {
        // Pinned tabs and the split partner stay open, and so does every hidden tab (`visible` leaves them out). Tabs of other tab groups close.
        return close_tabs(visible.filter((tab) => !tab.pinned && tab.id !== current.id && (current.split_id === -1 || tab.split_id !== current.split_id)).map((tab) => tab.id));
      }
      if (args.side === "all_before" || args.side === "all_after") {
        return close_tabs(side_tab_ids(visible, current.index, args.side === "all_before" ? "before" : "after"));
      }
      if ((args.side === "none" || args.side === "focus_previous") && (args.count ?? 1) > 1) {
        // One call for the whole count, so the close is one batch. The run goes toward the focus side (right, or left for focus_previous).
        // A split partner counts as the next tab, as the repeat of the close did. Near the end of the strip the run takes tabs from the other side.
        const step = args.side === "focus_previous" ? -1 : 1;
        const count = args.count!;
        const partner = current.split_id === -1 ? undefined : tabs.find((tab) => tab.split_id === current.split_id && tab.id !== current.id);
        const closing = [current, ...(partner ? [partner] : [])].slice(0, count);
        const low = Math.min(...closing.map((tab) => tab.index));
        const high = Math.max(...closing.map((tab) => tab.index));
        const below = visible.filter((tab) => tab.index < low).reverse();
        const above = visible.filter((tab) => tab.index > high);
        const ahead = step === 1 ? above : below;
        // The fill from the other side leaves pinned tabs open, as the close of a side does.
        const behind = (step === 1 ? below : above).filter((tab) => !tab.pinned);
        closing.push(...ahead.slice(0, count - closing.length));
        closing.push(...behind.slice(0, count - closing.length));
        const closing_ids = closing.map((tab) => tab.id);
        const kept = (await place_pool(ctx.window_id!, tabs, current.id, closing_ids)).filter((tab) => !closing.includes(tab));
        const focus = step === 1 ? (kept.find((tab) => tab.index > high) ?? kept[kept.length - 1]) : (kept.findLast((tab) => tab.index < low) ?? kept[0]);
        return close_tabs(closing.sort((a, b) => a.index - b.index).map((tab) => tab.id), focus?.id);
      }
      // The other pane takes the focus, as Firefox does for a pair whose tab closes.
      const partner = current.split_id === -1 ? undefined : tabs.find((tab) => tab.split_id === current.split_id && tab.id !== current.id);
      if (partner) return close_tabs([current.id], partner.id);
      const pool = await place_pool(ctx.window_id!, tabs, current.id, [current.id]);
      const neighbor_index = focus_index_after_close(pool.indexOf(current), pool.length, args.side === "focus_previous" ? "previous" : "next");
      return close_tabs([current.id], neighbor_index === undefined ? undefined : pool[neighbor_index]?.id);
    },
    // A count reopens single tabs, so `3u` after a batch close reopens three of its tabs. A private window records no batch, so `u` there reopens one tab.
    undo_close: async (ctx: CommandContext, args: { count: number }) => {
      const from_private = ctx.tab_id !== undefined && (await deps.tab_place(ctx.tab_id))?.incognito === true;
      const restored = args.count === 0 && !from_private ? await deps.restore_last_close() : (await deps.restore_tabs(Math.max(args.count, 1))) > 0;
      if (!restored) throw new RuntimeRefusal("no closed tab to restore");
    },
    // A private window keeps no redo, as it records no batch.
    redo_close: async (ctx: CommandContext, args: { count: number }) => {
      if (ctx.tab_id !== undefined && (await deps.tab_place(ctx.tab_id))?.incognito === true) throw new RuntimeRefusal("a private window keeps no redo");
      const closed = await deps.redo_close(args.count, (window_id, tab_ids) =>
        deps.before_close(window_id, tab_ids, async (outcome, fresh_ids) => {
          if (outcome !== "ends_workspace") await focus_outside(window_id, tab_ids);
          await deps.remove(fresh_ids);
        }),
      );
      if (closed === 0) throw new RuntimeRefusal("nothing to redo");
    },
    switch: async (ctx: CommandContext, args: { tab: string }) => {
      const picked = pick_tab(await deps.listed_tabs(ctx), args.tab, ctx.window_id);
      await deps.activate(picked.id);
      if (picked.window_id !== ctx.window_id) await deps.focus_window(picked.window_id);
    },
    unload: (ctx: CommandContext, args: { tab: string; side: UnloadSide; count?: number }) => change_loaded(ctx, args, true),
    load: (ctx: CommandContext, args: { tab: string; side: UnloadSide; count?: number }) => change_loaded(ctx, args, false),
    reopen_in_container: async (ctx: CommandContext, args: { container: string }) => {
      const { current } = await position_of(ctx);
      if (current.url === undefined || ctx.window_id === undefined) throw new RuntimeRefusal("this tab has no address to reopen");
      const cookie_store_id = await resolve_container_store_id(args.container, deps.find_container_store_id);
      // The tab already has this container: reopening would only open a twin and close the original.
      if (current.cookie_store_id === cookie_store_id) return;
      const { group_lost } = await reopen_in_container(deps, ctx.window_id, [current], cookie_store_id);
      if (group_lost.length > 0) throw new RuntimeRefusal(group_lost_notice(group_lost.length));
    },
  };
}

const WHOLE_NUMBER = /^-?\d+$/;
const NUMBER_PICK = /^(\d+)(?:\s+(.*))?$/s;

// `3 GitHub` is what a completion pick puts in the line: the tab at place 3 of the tab bar, then its title. The number
// wins over the title, because the title may have changed since the pick. Other text is a fuzzy match on title and
// address, and an equal tie is refused. With several windows listed the same number exists once per window, so the
// title then picks one, else the line's own window.
export function pick_tab(tabs: readonly ListedTab[], text: string, current_window_id: number | undefined): ListedTab {
  const typed = text.trim();
  const numbered = NUMBER_PICK.exec(typed);
  const at_place = numbered ? tabs.filter((tab) => tab.number === Number(numbered[1])) : [];
  if (at_place.length === 1) return at_place[0] as ListedTab;
  if (at_place.length > 1) {
    const title = numbered?.[2]?.trim();
    const by_title = at_place.filter((tab) => tab.title === title);
    const own = at_place.filter((tab) => tab.window_id === current_window_id);
    const chosen = by_title.length === 1 ? by_title : own;
    if (chosen.length === 1) return chosen[0] as ListedTab;
    throw new RuntimeRefusal(`tab ${numbered?.[1]} exists in several windows: ${at_place.map((tab) => `"${tab.title}"`).join(" and ")}`);
  }
  if (numbered && numbered[2] === undefined) throw new RuntimeRefusal(`no tab at place ${numbered[1]}`);
  const match = best_match(typed, tabs, (tab) => ({ name: tab.title, description: tab.url }));
  if (match.found === "none") throw new RuntimeRefusal(`no tab matches "${typed}"`);
  if (match.found === "tie") throw new RuntimeRefusal(`"${typed}" matches "${match.first.number} ${match.first.title}" and "${match.second.number} ${match.second.title}" equally, use a number`);
  return match.item;
}

// `tab.goto` fills `index` with this when the user gives neither an index nor a count.
export const NEXT_TAB_INDEX = 0;

// The tab that `steps` presses of Firefox's tab switch reach (negative for the way back), or undefined when no stop is left to move to.
// A current tab that is no stop for another tab (hidden, or in a collapsed group) drops out after the first press, so the walk counts from the gap where it sat.
export function switch_target(tabs: readonly TabInfo[], current: TabInfo, collapsed: ReadonlySet<number>, steps: number): TabInfo | undefined {
  const stays = is_switch_stop({ ...current, active: false }, collapsed);
  const stops = tabs.filter((tab) => (tab.id === current.id ? stays : is_switch_stop({ ...tab, active: false }, collapsed)));
  if (stays) return stops[wrap_index(stops.indexOf(current) + steps, stops.length)];
  if (stops.length === 0) return undefined;
  const before = stops.filter((tab) => tab.index < current.index).length;
  return stops[wrap_index(steps > 0 ? before + steps - 1 : before + steps, stops.length)];
}

export function wrap_index(index: number, length: number): number {
  return ((index % length) + length) % length;
}

export function clamp_index(index: number, length: number): number {
  return Math.min(Math.max(index, 0), length - 1);
}

// 1 is the first tab and -1 the last. Out of range clamps to the nearest end.
export function goto_target_index(index: number, length: number): number {
  return clamp_index(index > 0 ? index - 1 : length + index, length);
}

export function focus_index_after_close(closing_index: number, length: number, focus: "next" | "previous"): number | undefined {
  if (length === 1) return undefined;
  const preferred = focus === "previous" ? closing_index - 1 : closing_index + 1;
  return preferred >= 0 && preferred < length ? preferred : focus === "previous" ? closing_index + 1 : closing_index - 1;
}

// Every tab of the window with the subject's site key, in tab bar order. Pinned tabs stay, the subject never does.
export function site_tabs(tabs: TabInfo[], subject: TabInfo): TabInfo[] {
  const key = site_key(subject.url ?? "").key;
  return tabs.filter((tab) => tab.id === subject.id || (!tab.pinned && site_key(tab.url ?? "").key === key));
}

// The tab nearest to `index` among those `eligible` accepts. A tie goes to the tab after.
export function nearest_tab<T extends { index: number }>(tabs: T[], index: number, eligible: (tab: T) => boolean): T | undefined {
  return tabs
    .filter(eligible)
    .reduce<T | undefined>((best, tab) => {
      const distance = Math.abs(tab.index - index);
      const best_distance = best && Math.abs(best.index - index);
      return best_distance === undefined || distance < best_distance || (distance === best_distance && tab.index > index) ? tab : best;
    }, undefined);
}

// Pinned tabs stay, as in the Firefox "close tabs to the right/left" items.
export function side_tab_ids(tabs: TabInfo[], current_index: number, side: "before" | "after"): number[] {
  return tabs
    .filter((tab) => !tab.pinned && (side === "before" ? tab.index < current_index : tab.index > current_index))
    .map((tab) => tab.id);
}

// The next audible tab after the current one, wrapping. The current tab itself when it is the only one. Undefined when none is audible.
export function next_audible_index(tabs: TabInfo[], current_index: number): number | undefined {
  for (let step = 1; step <= tabs.length; step++) {
    const candidate = tabs[wrap_index(current_index + step, tabs.length)];
    if (candidate?.audible) return candidate.index;
  }
  return undefined;
}

function to_tab_info(tab: browser.tabs.Tab): TabInfo {
  return {
    id: tab.id ?? -1,
    index: tab.index,
    pinned: tab.pinned,
    hidden: tab.hidden ?? false,
    split_id: tab.splitViewId ?? -1,
    active: tab.active,
    audible: tab.audible ?? false,
    muted: tab.mutedInfo?.muted ?? false,
    url: tab.url,
    cookie_store_id: tab.cookieStoreId,
    group_id: tab.groupId ?? -1,
  };
}

export const browser_tab_deps: TabDeps = {
  tabs_in_window: async (window_id) => (await browser.tabs.query({ windowId: window_id })).map(to_tab_info).sort((a, b) => a.index - b.index),
  activate: async (tab_id) => void (await browser.tabs.update(tab_id, { active: true })),
  ...browser_tab_action_deps,
  duplicate: async (tab_id) => void (await browser.tabs.duplicate(tab_id)),
  detach_to_new_window: async (tab_id) => void (await browser.windows.create({ tabId: tab_id })),
  restore_last_close: () => shared_close_batches().restore_last_close(),
  restore_tabs: (count) => shared_close_batches().restore_tabs(count),
  redo_close: (count, close_in_window) => shared_close_batches().redo_close(count, close_in_window),
  record_batch: record_close_batch,
  find_container_store_id,
  listed_tabs: async (ctx) => {
    const tab = await browser.tabs.get(require_tab_id(ctx));
    if (tab.windowId === undefined) throw new RuntimeRefusal("No window");
    const settings = (await get_config()).settings;
    return read_tabs(browser_complete_items_deps.query_tabs, { window_id: tab.windowId, incognito: tab.incognito }, settings.completion_all_windows === true);
  },
  focus_window: async (window_id) => void (await browser.windows.update(window_id, { focused: true })),
  tab_place: async (tab_id) => {
    const tab = await ignore_refusal(browser.tabs.get(tab_id));
    return tab?.windowId === undefined ? undefined : { window_id: tab.windowId, incognito: tab.incognito };
  },
  collapsed_group_ids: async (window_id) => (await browser.tabGroups.query({ windowId: window_id, collapsed: true })).map((group) => group.id),
  last_used_tab_of: (incognito) => shared_last_used_tabs().previous_of(incognito),
  discard: browser_discard_deps,
  toast: (ctx, kind, message) => show_toast_on_tab(ctx, "tab.unload", message, kind),
  before_close: browser_last_tab.before_close,
  is_closing: browser_last_tab.is_closing,
};

const handlers = make_tab_handlers(browser_tab_deps);

const subject_param = { name: "tab", type: "string", rest: true, main: true, optional: true, values: { from: "tabs" } } as const;

const side_param = (verb: "Unload" | "Load") =>
  ({
    name: "side",
    type: "enum",
    values: ["none", "all_before", "all_after", "site"],
    default: "none",
    short: { all_before: "B", all_after: "A", site: "S" },
    value_labels: { all_before: "for all before it", all_after: "for all after it", site: "for its whole site" },
    description: {
      all_before: `${verb} every unpinned tab before the tab.`,
      all_after: `${verb} every unpinned tab after the tab.`,
      site: `${verb} the tab and the unpinned tabs of its site.`,
    },
  }) as const;

const count_param = { name: "count", type: "int", min: 1, default: 1, when: { side: ["none"] }, description: "Act on this many tabs, the tab and the ones after it." } as const;

define("tab.next", {
  label: "Next tab",
  intent: "Switch to the next tab, as Firefox does. It skips hidden tabs and the tabs of a collapsed tab group, except the tab you are on. It wraps from the last tab to the first. A count prefix repeats it.",
  bridge: true,
  runs_in: "background",
  count: "repeat",
  counts_itself: true,
  modes: ["normal", "item", "devtools"],
  run: (ctx) => handlers.next(ctx),
});

define("tab.prev", {
  label: "Previous tab",
  intent: "Switch to the previous tab, as Firefox does. It skips hidden tabs and the tabs of a collapsed tab group, except the tab you are on. It wraps from the first tab to the last. A count prefix repeats it.",
  bridge: true,
  runs_in: "background",
  count: "repeat",
  counts_itself: true,
  modes: ["normal", "item", "devtools"],
  run: (ctx) => handlers.prev(ctx),
});

define("tab.undo_close", {
  label: "Reopen the last close",
  intent: "Reopen the last closed tab. When the last close took several tabs at once (a range, all before or after, a site, a group or a workspace), it reopens all of them. A count prefix reopens that many single tabs.",
  params: [{ name: "count", type: "int", min: 0, default: 0, description: "Reopen this many single tabs. 0 reopens the last close." }],
  bridge: false,
  runs_in: "background",
  count: { param: "count" },
  run: (ctx, args) => handlers.undo_close(ctx, args),
});

define("tab.redo_close", {
  name: "redo",
  label: "Close again what u reopened",
  intent: "Close again the tabs the last u reopened, as one step. A tab that closed, moved to another window or went to another address since stays. A count prefix closes that many of the tabs u reopened last.",
  params: [{ name: "count", type: "int", min: 0, default: 0, description: "Close this many reopened tabs. 0 takes the last u whole." }],
  bridge: false,
  runs_in: "background",
  count: { param: "count" },
  // A replay after the stack runs out would close tabs that an older u reopened.
  repeatable: false,
  run: (ctx, args) => handlers.redo_close(ctx, args),
});

define("tab.move", {
  label: "Move tab",
  intent: "Move the tab to a place in the strip. Name a place number, where 1 is first and -1 last, or a tab, whose place it takes. --offset moves it along the strip, positive later and negative earlier. With both, the place wins. A move stops at the edge of the pinned tabs, so a pinned tab stays pinned-side and an unpinned tab stays after them. A count prefix repeats it.",
  params: [
    { name: "tab", type: "string", rest: true, main: true, optional: true, values: { from: "tabs" }, description: "Take this place number, or the place of this tab." },
    { name: "offset", type: "int", default: 0, description: "Move this many places, positive later and negative earlier." },
  ],
  bridge: false,
  runs_in: "background",
  count: "repeat",
  counts_itself: true,
  run: (ctx, args) => handlers.move(ctx, args),
});

define("tab.duplicate", {
  label: "Duplicate tab",
  intent: "Open a copy of the tab next to it.",
  bridge: false,
  runs_in: "background",
  run: (ctx) => handlers.duplicate(ctx),
});

define("tab.detach", {
  label: "Detach tab",
  intent: "Move the tab into a new window.",
  bridge: false,
  runs_in: "background",
  run: (ctx) => handlers.detach(ctx),
});

define("tab.goto", {
  label: "Go to tab",
  intent: "Switch to a tab by its position. Index 1 is the first tab and -1 the last, and a collapsed tab group counts its tabs. Index 0 means the next tab, found as `tab.next` finds it.",
  params: [{ name: "index", type: "int", default: NEXT_TAB_INDEX }],
  bridge: true,
  runs_in: "background",
  count: { param: "index" },
  modes: ["normal", "item"],
  run: (ctx, args) => handlers.goto(ctx, args),
});

define("tab.alternate", {
  label: "Last used tab",
  intent: "Switch to the previous tab. It ignores a count.",
  bridge: true,
  runs_in: "background",
  run: (ctx) => handlers.alternate(ctx),
});

define("tab.alternate_any_window", {
  label: "Last used tab, any window",
  intent: "Switch to the last used tab in any window. Its window takes the focus. A private window switches only among private tabs. It ignores a count.",
  bridge: true,
  runs_in: "background",
  run: (ctx) => handlers.alternate_any_window(ctx),
});

define("tab.goto_audible", {
  label: "Go to audible tab",
  intent: "Switch to the next tab in this window that is playing sound.",
  bridge: true,
  runs_in: "background",
  run: (ctx) => handlers.goto_audible(ctx),
});

define("tab.pin", {
  label: "Toggle pin",
  intent: "Pin the tab, or unpin it when it is pinned.",
  bridge: false,
  runs_in: "background",
  modes: ["normal", "item"],
  run: (ctx) => handlers.pin(ctx),
});

define("tab.mute", {
  label: "Toggle mute",
  intent: "Mute the tab, or unmute it when it is muted.",
  bridge: true,
  runs_in: "background",
  modes: ["normal", "item"],
  run: (ctx) => handlers.mute(ctx),
});

define("tab.close", {
  label: "Close tab",
  intent: "Close the tab, or the tabs around it. Without all_before or all_after, it focuses the next tab, or the previous tab with focus_previous, skipping the tabs of a collapsed tab group unless every other shown tab is in one. With all_before or all_after, it keeps this tab and closes every unpinned tab before or after it. With site, it closes this tab and the unpinned tabs of its site in the window, after moving focus to the nearest tab outside the site. With others, it keeps this tab and its split partner and closes every other unpinned tab in the window, in any tab group. A count prefix closes that many tabs in one step, this tab and the ones after it (before it with focus_previous), then the other side when too few remain. A split partner counts as the next tab. The other sides ignore a count.",
  params: [
    {
      name: "side",
      type: "enum",
      values: ["none", "all_before", "all_after", "focus_previous", "site", "others"],
      default: "none",
      short: { all_before: "B", all_after: "A", focus_previous: "P", site: "S", others: "O" },
      value_labels: { all_before: "for all before it", all_after: "for all after it", focus_previous: "and focus previous", site: "for its whole site", others: "for all others" },
      description: {
        all_before: "Close every unpinned tab before this one.",
        all_after: "Close every unpinned tab after this one.",
        focus_previous: "Focus the previous tab instead of the next.",
        site: "Close this tab and the unpinned tabs of its site.",
        others: "Close every other unpinned tab, keeping its split partner.",
      },
    },
    { name: "count", type: "int", min: 1, default: 1, description: "Close this many tabs from this one on." },
  ],
  bridge: false,
  runs_in: "background",
  count: { param: "count" },
  repeat_limit: 20,
  run: (ctx, args) => handlers.close(ctx, args),
});

define("tab.reopen_in_container", {
  label: "Reopen in container",
  intent: "Reopen the page in a container. It opens in the same place and closes the old tab. The container default means none.",
  params: [{ name: "container", type: "string", rest: true, main: true, values: { from: "containers" } }],
  bridge: false,
  runs_in: "background",
  run: (ctx, args) => handlers.reopen_in_container(ctx, args),
});

define("tab.switch", {
  name: "tab",
  label: "Switch tab",
  intent: "Switch to an open tab by number, title or address. The number is its place in the tab bar. In the list a filled triangle marks the current tab and a return arrow the last tab.",
  params: [{ name: "tab", type: "string", rest: true, main: true, values: { from: "tabs" } }],
  bridge: false,
  runs_in: "background",
  run: (ctx, args) => handlers.switch(ctx, args),
});

define("tab.unload", {
  label: "Unload tab",
  intent: "Unload the tab to free its memory. It stays in the tab bar and loads again when opened. Audible tabs stay loaded. Without a tab it unloads this one and switches to a loaded tab first, outside collapsed tab groups when it can. With all_before or all_after it keeps the tab and unloads the unpinned tabs on that side. With site it unloads the tab and the unpinned tabs of its site in the window. A count prefix unloads that many tabs from the tab on. A count prefix over 20 is refused.",
  params: [subject_param, side_param("Unload"), count_param],
  bridge: false,
  runs_in: "background",
  count: { param: "count" },
  repeat_limit: 20,
  run: (ctx, args) => handlers.unload(ctx, args),
});

define("tab.load", {
  label: "Load tab",
  intent: "Load an unloaded tab in place, without switching to it. Without a tab it acts on this one. With all_before or all_after it keeps the tab and loads the unpinned tabs on that side. With site it loads the tab and the unpinned tabs of its site in the window. A count prefix loads that many tabs from the tab on.",
  params: [subject_param, side_param("Load"), count_param],
  bridge: false,
  runs_in: "background",
  count: { param: "count" },
  run: (ctx, args) => handlers.load(ctx, args),
});
