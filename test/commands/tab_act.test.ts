import assert from "node:assert/strict";
import { test } from "node:test";
import type { DiscardTab } from "../../src/background/tab_discard.ts";
import { create_last_tab } from "../../src/background/last_tab.ts";
import { held_close } from "../support/held_close.ts";
import { CLOSE_LIMIT, make_tab_act_handler } from "../../src/commands/tab_act.ts";
import type { ActTab, TabActDeps, WindowTab } from "../../src/commands/tab_act.ts";
import { RuntimeRefusal } from "../../src/shared/command.ts";
import type { CommandContext } from "../../src/shared/command.ts";
import { check_args } from "../../src/shared/registry/check_args.ts";
import { parse_command_line } from "../../src/shared/registry/command_line.ts";
import { registry } from "../../src/shared/registry/builtin.ts";
import { print_command, prompt_text } from "../../src/shared/registry/print_command.ts";
import "../../src/background/command_modules.ts";

const ctx = { tab_id: 3, window_id: 5 } as CommandContext;
const tab = (id: number, over: Partial<ActTab> = {}): ActTab => ({ id, index: id - 1, active: false, pinned: false, muted: false, hidden: false, group_id: -1, split_id: -1, url: `https://t${id}.test/`, title: `T${id}`, cookie_store_id: "firefox-default", incognito: false, ...over });

// `loaded` is how Firefox sees the tabs: ids in `discarded` start unloaded, ids in `audible` or `sharing` carry that flag, and ids in `firefox_declines` stay loaded when discarded.
type Loaded = { discarded?: number[]; audible?: number[]; sharing?: number[]; firefox_declines?: number[] };

// `other_windows` are tabs of windows besides window 5, which `tabs_by_id` can name.
function make(window_tabs: ActTab[], selected_ids: number[], collapsed: number[] = [], containers: Record<string, string> = { work: "store-work" }, has_other_workspace = false, loaded: Loaded = {}, other_windows: WindowTab[] = []) {
  const in_window = (window_id: number): ActTab[] => (window_id === 5 ? window_tabs : other_windows.filter((one) => one.window_id === window_id));
  const named: WindowTab[] = [...window_tabs.map((one) => ({ ...one, window_id: 5 })), ...other_windows];
  const log: string[] = [];
  const toasts: string[] = [];
  const discarded = new Set(loaded.discarded ?? []);
  let active_id = window_tabs.find((one) => one.active)?.id;
  const discard_tab = (id: number): DiscardTab => ({ id, window_id: named.find((one) => one.id === id)?.window_id ?? 5, index: id - 1, active: id === active_id || other_windows.some((one) => one.id === id && one.active), audible: (loaded.audible ?? []).includes(id), discarded: discarded.has(id), sharing: (loaded.sharing ?? []).includes(id) });
  const refused_urls = new Set<string>();
  const join_refused = { value: false };
  const groups: { id: number; title: string }[] = [];
  const deps: TabActDeps = {
    selected_tabs: async () => window_tabs.filter((one) => selected_ids.includes(one.id)),
    tabs_by_id: async (ids) => ids.flatMap((id) => named.filter((one) => one.id === id)),
    window_tabs: async (window_id) => in_window(window_id),
    collapsed_group_ids: async () => new Set(collapsed),
    activate: async (id) => void log.push(`activate ${id}`),
    reload: async (id, bypass_cache) => void log.push(`reload ${id}${bypass_cache ? " hard" : ""}`),
    duplicate: async (id, index) => void log.push(`duplicate ${id} at ${index}`),
    set_muted: async (ids, muted) => void log.push(`mute ${ids.join(",")} ${muted}`),
    set_pinned: async (ids, pinned) => void log.push(`pin ${ids.join(",")} ${pinned}`),
    move: async (ids, index) => void log.push(`move ${ids.join(",")} to ${index}`),
    remove: async (ids) => void log.push(`remove ${ids.join(",")}`),
    open_tab: async ({ url, index, pinned, cookie_store_id, active = true }) => {
      if (refused_urls.has(url)) throw new Error("Illegal URL");
      log.push(`open ${url} at ${index} in ${cookie_store_id}${pinned ? " pinned" : ""}${active ? " active" : ""}`);
      return 900;
    },
    join_group: async (id, group) => {
      if (join_refused.value) throw new Error("Invalid tab ID");
      log.push(`join ${id} ${group}`);
    },
    find_container_store_id: async (name) => containers[name],
    group: {
      tab_infos: async (ids) => ids.map((id) => ({ id, window_id: 5, pinned: window_tabs.find((one) => one.id === id)!.pinned, group_id: -1 })),
      group_window: async () => 5,
      group: async (ids, group_id) => (log.push(`group ${ids.join(",")}${group_id === undefined ? "" : ` into ${group_id}`}`), group_id ?? 50),
      ungroup: async (ids) => void log.push(`ungroup ${ids.join(",")}`),
      update_group: async (group_id, props) => void log.push(`update ${group_id} ${JSON.stringify(props)}`),
    },
    discard: {
      read_tab: async (id) => (named.some((one) => one.id === id) ? discard_tab(id) : undefined),
      tabs_in_window: async () => window_tabs.map((one) => discard_tab(one.id)),
      alternate_of: async () => undefined,
      activate: async (id) => {
        log.push(`activate ${id}`);
        active_id = id;
      },
      discard: async (id) => {
        log.push(`discard ${id}`);
        if (!(loaded.firefox_declines ?? []).includes(id)) discarded.add(id);
      },
      reload: async (id) => {
        log.push(`load ${id}`);
        discarded.delete(id);
      },
    },
    toast: async (toast_ctx, kind, message) => void toasts.push(`${kind} on ${toast_ctx.tab_id}: ${message}`),
    unbookmark: async (_ctx, tabs) => void log.push(`unbookmark ${tabs.map((one) => one.id).join(",")}`),
    copy: async (_ctx, ids, format) => void log.push(`copy ${ids.join(",")} ${format}`),
    window_target: async (_ctx, text) => {
      if (text.trim() === "9") throw new RuntimeRefusal("No window 9");
      return text.trim() === "" ? 70 : 70 + Number.parseInt(text, 10);
    },
    move_to_window: async (ids, window_id) => void log.push(`attach ${ids.join(",")} to ${window_id}`),
    move_to_new_window: async (ids) => void log.push(`detach ${ids.join(",")}`),
    groups_in_window: async () => groups,
    send_to_workspace: async (send_ctx, ids, name, { follow, starts, whole_group, left_out }) => void log.push(`send ${ids.join(",")}${send_ctx.window_id === 5 ? "" : ` from window ${send_ctx.window_id}`} to ${starts ? "new " : ""}${name}${follow ? " and follow" : ""}${whole_group ? " as whole groups" : ""}${left_out ? `, left out ${left_out}` : ""}`),
    bookmark: async (_ctx, tabs, folder) => void log.push(`bookmark ${tabs.map((one) => one.id).join(",")}${folder === "" ? "" : ` in ${folder}`}`),
    before_close: create_last_tab({ tabs_of: async (window_id) => in_window(window_id), show_another: async (id, closing) => (log.push(`show another in ${id} for ${closing.join(",")}`), has_other_workspace), close_ended: async () => undefined }).before_close,
  };
  return { run: make_tab_act_handler(deps), log, toasts, refused_urls, join_refused, deps, groups };
}

const strip = (count: number, active_id = 3) => Array.from({ length: count }, (_, at) => tab(at + 1, { active: at + 1 === active_id }));
const refused = (pattern: RegExp) => (error: unknown) => error instanceof RuntimeRefusal && pattern.test(error.message);

test("pin turns every tab on in strip order when any is off, else every tab off in reverse order", async () => {
  const mixed = make(strip(5).map((one) => (one.id === 2 ? { ...one, pinned: true } : one)), [2, 3, 4]);
  await mixed.run(ctx, { action: "pin" });
  const all_pinned = make(strip(5).map((one) => ({ ...one, pinned: true })), [2, 3, 4]);
  await all_pinned.run(ctx, { action: "pin" });
  assert.deepEqual([...mixed.log, ...all_pinned.log], ["pin 2 true", "pin 3 true", "pin 4 true", "pin 4 false", "pin 3 false", "pin 2 false"]);
});

test("mute follows the same any-off rule", async () => {
  const mixed = make(strip(4).map((one) => (one.id === 1 ? { ...one, muted: true } : one)), [1, 2]);
  await mixed.run(ctx, { action: "mute" });
  assert.deepEqual(mixed.log, ["mute 1,2 true"]);
});

test("reload, copy, attach, bookmark and unbookmark take every selected tab, copy in the format asked for", async () => {
  const { run, log } = make(strip(4), [2, 3, 4]);
  for (const action of ["reload", "attach", "bookmark", "unbookmark"] as const) await run(ctx, { action });
  await run(ctx, { action: "copy" });
  await run(ctx, { action: "copy", format: "org" });
  assert.deepEqual(log, ["reload 2", "reload 3", "reload 4", "attach 2,3,4 to 70", "bookmark 2,3,4", "unbookmark 2,3,4", "copy 2,3,4 markdown", "copy 2,3,4 org"]);
});

test("reload with hard skips the cache for every tab", async () => {
  const { run, log } = make(strip(4), [2, 3]);
  await run(ctx, { action: "reload", hard: true });
  assert.deepEqual(log, ["reload 2 hard", "reload 3 hard"]);
});

test("group makes one group of the selection and refuses a pinned tab", async () => {
  const { run, log } = make(strip(4), [2, 3]);
  await run(ctx, { action: "group" });
  assert.deepEqual(log, ["group 2,3"]);
  const pinned = make(strip(4).map((one) => (one.id === 2 ? { ...one, pinned: true } : one)), [2, 3]);
  await assert.rejects(pinned.run(ctx, { action: "group" }), refused(/pinned/));
});

test("ungroup takes only the grouped tabs out of their groups and refuses a selection with none", async () => {
  const tabs = strip(5).map((one) => (one.id === 2 || one.id === 4 ? { ...one, group_id: 7 } : one));
  const { run, log } = make(tabs, [2, 3, 4]);
  await run(ctx, { action: "ungroup" });
  assert.deepEqual(log, ["ungroup 2,4"]);
  const loose = make(tabs, [1, 3]);
  await assert.rejects(loose.run(ctx, { action: "ungroup" }), refused(/in a group/));
  assert.deepEqual(loose.log, []);
  const pinned = make(tabs.map((one) => (one.id === 1 ? { ...one, pinned: true } : one)), [1, 2]);
  await pinned.run(ctx, { action: "ungroup" });
  assert.deepEqual(pinned.log, ["ungroup 2"], "a pinned tab holds no group and is skipped");
});

test("unload unloads each selected tab, skips an audible one and one already unloaded, and says so", async () => {
  const { run, log, toasts } = make(strip(6, 1), [2, 3, 4, 5], [], undefined, false, { audible: [3], discarded: [4] });
  await run(ctx, { action: "unload" });
  assert.deepEqual(log, ["discard 2", "discard 5"]);
  assert.deepEqual(toasts, ["warning on 1: unloaded 2 tabs, skipped 2 (audible, already unloaded)"]);
  const clean = make(strip(4, 1), [2, 3]);
  await clean.run(ctx, { action: "unload" });
  assert.deepEqual(clean.toasts, ["success on 1: unloaded 2 tabs"]);
});

test("unload of the active tab moves the focus to the next loaded tab outside the selection first", async () => {
  const { run, log, toasts } = make(strip(5, 3), [2, 3], [], undefined, false, { discarded: [4] });
  await run(ctx, { action: "unload" });
  assert.deepEqual(log, ["activate 5", "discard 2", "discard 3"]);
  assert.deepEqual(toasts, ["success on 5: unloaded 2 tabs"], "the toast goes to the tab that is active now, not the line's own tab 3");
  const stuck = make(strip(3, 2), [2, 3], [], undefined, false, { discarded: [1] });
  await stuck.run(ctx, { action: "unload" });
  assert.deepEqual(stuck.log, ["discard 3"], "the active tab stays loaded when no other loaded tab is left");
  assert.deepEqual(stuck.toasts, ["warning on 2: unloaded 1 tab, skipped 1 (no other loaded tab to switch to)"]);
  const alone = make(strip(3, 2), [2], [], undefined, false, { discarded: [1, 3] });
  await assert.rejects(alone.run(ctx, { action: "unload" }), refused(/no other loaded tab/));
});

test("unload of the active tab never moves the focus to a selected tab it skipped", async () => {
  const audible = make(strip(5, 2), [2, 3], [], undefined, false, { audible: [3] });
  await audible.run(ctx, { action: "unload" });
  assert.deepEqual(audible.log, ["activate 4", "discard 2"]);
  const sharing = make(strip(5, 2), [2, 3], [], undefined, false, { sharing: [3] });
  await sharing.run(ctx, { action: "unload" });
  assert.deepEqual(sharing.log, ["activate 4", "discard 2"]);
});

test("unload takes a pinned tab, skips a tab that shares the screen, the camera or the microphone, and counts it", async () => {
  const tabs = strip(5, 1).map((one) => (one.id === 2 ? { ...one, pinned: true } : one));
  const { run, log, toasts } = make(tabs, [2, 3, 4], [], undefined, false, { sharing: [3] });
  await run(ctx, { action: "unload" });
  assert.deepEqual(log, ["discard 2", "discard 4"]);
  assert.deepEqual(toasts, ["warning on 1: unloaded 2 tabs, skipped 1 (sharing)"]);
  const only_sharing = make(strip(3, 1), [2, 3], [], undefined, false, { sharing: [2, 3] });
  await assert.rejects(only_sharing.run(ctx, { action: "unload" }), refused(/unloaded 0 tabs, skipped 2 \(sharing x2\)/));
  assert.deepEqual(only_sharing.log, []);
  const active_sharing = make(strip(4, 2), [2, 3], [], undefined, false, { sharing: [2] });
  await active_sharing.run(ctx, { action: "unload" });
  assert.deepEqual(active_sharing.log, ["discard 3"], "a sharing active tab stays, with no focus move");
  const declined = make(strip(3, 1), [2, 3], [], undefined, false, { firefox_declines: [2, 3] });
  await assert.rejects(declined.run(ctx, { action: "unload" }), refused(/unloaded 0 tabs, skipped 2/));
});

test("load takes a sharing tab, since only an unloaded tab loads", async () => {
  const { run, log } = make(strip(3, 1), [2, 3], [], undefined, false, { discarded: [2, 3], sharing: [2] });
  await run(ctx, { action: "load" });
  assert.deepEqual(log, ["load 2", "load 3"]);
});

test("a private window takes unload, load, ungroup and reload, and refuses only a reopen in a container", async () => {
  const tabs = strip(4, 1).map((one) => ({ ...one, incognito: true, group_id: one.id === 2 ? 7 : -1 }));
  const { run, log } = make(tabs, [2, 3], [], undefined, false, { discarded: [3] });
  await run(ctx, { action: "unload" });
  await run(ctx, { action: "load" });
  await run(ctx, { action: "ungroup" });
  await run(ctx, { action: "reload", hard: true });
  assert.deepEqual(log, ["discard 2", "load 2", "load 3", "ungroup 2", "reload 2 hard", "reload 3 hard"]);
  await assert.rejects(run(ctx, { action: "reopen", container: "work" }), refused(/private window/));
});

test("load reloads the unloaded tabs of the selection without touching a loaded one, and refuses when none was unloaded", async () => {
  const { run, log, toasts } = make(strip(5, 1), [2, 3, 4], [], undefined, false, { discarded: [2, 4] });
  await run(ctx, { action: "load" });
  assert.deepEqual(log, ["load 2", "load 4"]);
  assert.deepEqual(toasts, ["warning on 1: loaded 2 tabs, skipped 1 (already loaded)"]);
  const loaded = make(strip(4, 1), [2, 3]);
  await assert.rejects(loaded.run(ctx, { action: "load" }), refused(/loaded 0 tabs, skipped 2 \(already loaded x2\)/));
});

test("one selected tab is acted on as a range of one", async () => {
  const { run, log } = make(strip(4), [3]);
  await run(ctx, { action: "mute" });
  assert.deepEqual(log, ["mute 3 true"]);
});

test("no selected tab refuses", async () => {
  await assert.rejects(make(strip(3), []).run(ctx, { action: "pin" }), refused(/No tabs selected/));
});

test("duplicate copies each shown tab right after it, from the last tab back, and never switches tabs", async () => {
  const tabs = strip(6, 2).map((one) => (one.id === 4 ? { ...one, hidden: true } : one.id === 3 ? { ...one, pinned: true } : one));
  const { run, log } = make(tabs, [2, 3, 4, 5]);
  await run(ctx, { action: "duplicate" });
  assert.deepEqual(log, ["duplicate 5 at 5", "duplicate 3 at 3", "duplicate 2 at 2"]);
  const only_hidden = make(strip(3, 1).map((one) => (one.id === 2 ? { ...one, hidden: true } : one)), [2]);
  await assert.rejects(only_hidden.run(ctx, { action: "duplicate" }), refused(/No tabs selected/));
});

test("close moves the focus to the nearest tab outside the range, then closes the range", async () => {
  const { run, log } = make(strip(6), [3, 4, 5]);
  await run(ctx, { action: "close" });
  assert.deepEqual(log, ["activate 2", "remove 3", "remove 4", "remove 5"]);
});

test("the focus skips a hidden tab and a tab of a collapsed group when another tab is outside", async () => {
  const tabs = strip(6).map((one) => (one.id === 2 ? { ...one, hidden: true } : one.id === 6 ? { ...one, group_id: 9 } : one));
  const { run, log } = make(tabs, [3, 4], [9]);
  await run(ctx, { action: "close" });
  assert.deepEqual(log.slice(0, 1), ["activate 5"]);
  const only_collapsed = make(tabs.map((one) => (one.id === 5 ? { ...one, group_id: 9 } : one)).filter((one) => one.id !== 1), [3, 4], [9]);
  await only_collapsed.run(ctx, { action: "close" });
  assert.deepEqual(only_collapsed.log.slice(0, 1), ["activate 5"], "a collapsed tab over a hidden one");
});

test("close takes the limit and refuses one tab more, naming the count and X", async () => {
  const at_limit = make(strip(CLOSE_LIMIT + 5), Array.from({ length: CLOSE_LIMIT }, (_, at) => at + 1), []);
  await at_limit.run({ ...ctx, tab_id: 1 }, { action: "close" });
  assert.equal(at_limit.log.length, CLOSE_LIMIT + 1);
  const over = make(strip(CLOSE_LIMIT + 5), Array.from({ length: CLOSE_LIMIT + 1 }, (_, at) => at + 1));
  await assert.rejects(over.run(ctx, { action: "close" }), refused(new RegExp(`${CLOSE_LIMIT + 1} tabs.*Press X`)));
  assert.deepEqual(over.log, []);
  const forced = make(strip(CLOSE_LIMIT + 5), Array.from({ length: CLOSE_LIMIT + 1 }, (_, at) => at + 1));
  await forced.run(ctx, { action: "close", force: true });
  assert.equal(forced.log.length, CLOSE_LIMIT + 2);
});

test("close refuses a range of every shown tab when the window has no other workspace, hidden tabs of another add-on or not", async () => {
  const { run, log } = make(strip(3), [1, 2, 3]);
  await assert.rejects(run(ctx, { action: "close" }), refused(/every shown tab/));
  const with_hidden = make([...strip(3), tab(4, { hidden: true })], [1, 2, 3]);
  await assert.rejects(with_hidden.run(ctx, { action: "close", force: true }), refused(/every shown tab/));
  assert.deepEqual([log, with_hidden.log], [[], ["show another in 5 for 1,2,3"]]);
});

test("close of every shown tab shows another workspace first and closes only the range, with and without force", async () => {
  for (const force of [false, true]) {
    const { run, log } = make([...strip(3), tab(4, { hidden: true })], [1, 2, 3], [], {}, true);
    await run(ctx, { action: "close", force });
    assert.deepEqual(log, ["show another in 5 for 1,2,3", "remove 1", "remove 2", "remove 3"]);
  }
});

test("close of every unpinned shown tab ends the workspace beside a pinned tab, and moves the focus to the pinned tab with no other workspace", async () => {
  const tabs = [tab(1, { pinned: true }), tab(2, { active: true }), tab(3), tab(4, { hidden: true })];
  const ends = make(tabs, [2, 3], [], {}, true);
  await ends.run(ctx, { action: "close" });
  assert.deepEqual(ends.log, ["show another in 5 for 2,3", "remove 2", "remove 3"]);
  const stays = make(tabs, [2, 3]);
  await stays.run(ctx, { action: "close" });
  assert.deepEqual(stays.log, ["show another in 5 for 2,3", "activate 1", "remove 2", "remove 3"]);
});

test("close drops a tab whose close is under way and closes the rest, and the tab closes again once that close ended", async () => {
  const { run, log, deps } = make(strip(4), [2, 3]);
  const other = held_close();
  const waiting = deps.before_close(5, [2], other.run);
  await run(ctx, { action: "close" });
  assert.deepEqual(log, ["activate 4", "remove 3"]);
  other.reject(new Error("the remove failed"));
  await assert.rejects(waiting);
  await run(ctx, { action: "close" });
  assert.deepEqual(log.slice(2), ["activate 4", "remove 2", "remove 3"]);
  const all = make(strip(4), [2, 3]);
  void all.deps.before_close(5, [2, 3], held_close().run);
  await all.run(ctx, { action: "close" });
  assert.deepEqual(all.log, []);
});

test("close of a range that leaves a shown tab is not refused because that tab's close waits", async () => {
  const { run, log, deps } = make(strip(2, 1), [1]);
  void deps.before_close(5, [2], held_close().run);
  await run(ctx, { action: "close" });
  assert.deepEqual(log, ["activate 2", "remove 1"]);
  const whole = make(strip(2, 1), [1, 2]);
  void whole.deps.before_close(5, [2], held_close().run);
  await assert.rejects(whole.run(ctx, { action: "close" }), refused(/every shown tab/), "its own ids are every shown tab");
});

test("the schema takes each action and a format only with copy", () => {
  const command = registry.get("tab.act")!;
  for (const action of ["close", "pin", "mute", "reload", "copy", "group", "ungroup", "attach", "bookmark", "unbookmark", "unload", "load"]) assert.equal(check_args(command, { action }).ok, true, action);
  assert.equal(check_args(command, { action: "reload", hard: true }).ok, true);
  assert.equal(check_args(command, { action: "unload", hard: true }).ok, false);
  assert.equal(check_args(command, { action: "copy", format: "org" }).ok, true);
  assert.equal(check_args(command, { action: "pin", format: "org" }).ok, false);
  assert.equal(check_args(command, { action: "close", force: true }).ok, true);
  assert.equal(check_args(command, { action: "pin", force: true }).ok, false);
});

test("reopen opens each selected tab again in place, in strip order, and closes the old one, keeping the active tab active", async () => {
  const tabs = strip(5, 3).map((one) => (one.id === 2 ? { ...one, pinned: true } : one));
  const { run, log } = make(tabs, [4, 2, 3]);
  await run(ctx, { action: "reopen", container: "work" });
  assert.deepEqual(log, [
    "open https://t2.test/ at 1 in store-work pinned",
    "remove 2",
    "open https://t3.test/ at 2 in store-work active",
    "remove 3",
    "open https://t4.test/ at 3 in store-work",
    "remove 4",
  ]);
});

test("reopen puts each tab back in its group before the old tab closes, for a whole group and its first and last members", async () => {
  const tabs = strip(6).map((one) => (one.id <= 3 ? { ...one, group_id: 7 } : one.id === 4 ? { ...one, group_id: 8 } : one));
  const { run, log } = make(tabs, [1, 2, 3, 4]);
  await run(ctx, { action: "reopen", container: "work" });
  assert.deepEqual(log.filter((line) => line.startsWith("join") || line.startsWith("remove")), ["join 900 7", "remove 1", "join 900 7", "remove 2", "join 900 7", "remove 3", "join 900 8", "remove 4"]);
});

test("reopen finishes when a group rejoin fails and then says the group was not kept", async () => {
  const tabs = strip(3).map((one) => ({ ...one, group_id: 7 }));
  const { run, log, join_refused } = make(tabs, [1, 2]);
  join_refused.value = true;
  await assert.rejects(run(ctx, { action: "reopen", container: "work" }), refused(/2 reopened tabs did not keep the tab group/));
  assert.deepEqual(log.filter((line) => line.startsWith("remove")), ["remove 1", "remove 2"]);
});

test("reopen leaves a tab that is already in the container", async () => {
  const tabs = strip(4).map((one) => (one.id === 2 ? { ...one, cookie_store_id: "store-work" } : one));
  const { run, log } = make(tabs, [1, 2, 3]);
  await run(ctx, { action: "reopen", container: "work" });
  assert.deepEqual(log.filter((line) => line.startsWith("remove")), ["remove 1", "remove 3"]);
});

test("reopen skips a tab Firefox refuses to open, keeps it, and goes on with the rest in order", async () => {
  const { run, log, refused_urls } = make(strip(5), [1, 2, 3, 4, 5]);
  refused_urls.add("https://t3.test/");
  await run(ctx, { action: "reopen", container: "work" });
  assert.deepEqual(log.filter((line) => line.startsWith("remove")), ["remove 1", "remove 2", "remove 4", "remove 5"]);
  assert.ok(!log.includes("remove 3"));
});

test("reopen takes at most the close limit unless force is on", async () => {
  const many = strip(CLOSE_LIMIT + 1);
  const ids = many.map((one) => one.id);
  const refused_run = make(many, ids);
  await assert.rejects(refused_run.run(ctx, { action: "reopen", container: "work" }), refused(/limit is 10/));
  assert.deepEqual(refused_run.log, []);
  const forced = make(many, ids);
  await forced.run(ctx, { action: "reopen", container: "work", force: true });
  assert.equal(forced.log.filter((line) => line.startsWith("remove")).length, CLOSE_LIMIT + 1);
  const exact = make(many, ids.slice(0, CLOSE_LIMIT));
  await exact.run(ctx, { action: "reopen", container: "work" });
  assert.equal(exact.log.filter((line) => line.startsWith("remove")).length, CLOSE_LIMIT);
});

test("workspace sends the visible selected tabs by name, and follow goes with it", async () => {
  const { run, log } = make(strip(4).map((one) => (one.id === 2 ? { ...one, hidden: true } : one)), [2, 3, 4]);
  await run(ctx, { action: "workspace", workspace: "mail" });
  await run(ctx, { action: "workspace", workspace: "mail", follow: true });
  assert.deepEqual(log, ["send 3,4 to mail", "send 3,4 to mail and follow"]);
  await assert.rejects(make(strip(4).map((one) => (one.id === 2 ? { ...one, hidden: true } : one)), [2]).run(ctx, { action: "workspace", workspace: "mail" }), refused(/No tabs selected/));
});

test("workspace_new sends the visible selected tabs to a new workspace, with no name too", async () => {
  const { run, log } = make(strip(4).map((one) => (one.id === 2 ? { ...one, hidden: true } : one)), [2, 3, 4]);
  await run(ctx, { action: "workspace_new", workspace: "" });
  await run(ctx, { action: "workspace_new", workspace: "read later", follow: true });
  assert.deepEqual(log, ["send 3,4 to new ", "send 3,4 to new read later and follow"]);
  const command = registry.get("tab.act")!;
  const typed = (line: string) => {
    const parsed = parse_command_line(registry, line);
    const checked = parsed.kind === "invocation" ? check_args(command, parsed.invocation.args ?? {}) : undefined;
    return checked?.ok ? checked.args["workspace"] : undefined;
  };
  assert.deepEqual([typed("tab.act --workspace-new"), typed("tab.act --workspace-new read later"), typed("tab.act --workspace-new -- -x"), typed("tab.act --workspace")], ["", "read later", undefined, undefined]);
});

test("the prompts of wm and wn open with the name left to type", () => {
  for (const [action, text] of [["workspace", "tab.act --workspace "], ["workspace_new", "tab.act --workspace-new "]]) assert.equal(print_command(registry.get("tab.act")!, { action }, { open_param: "workspace" }), text);
});

test("the typed workspace action takes a name of several words, needs one, and takes no flag of the other actions", () => {
  const command = registry.get("tab.act")!;
  assert.deepEqual(parse_command_line(registry, "tab.act --workspace --follow read later"), { kind: "invocation", invocation: { id: "tab.act", args: { action: "workspace", follow: true, workspace: "read later" } } });
  assert.equal(check_args(command, { action: "workspace" }).ok, false);
  assert.equal(check_args(command, { action: "workspace", workspace: " -x" }).ok, false);
  assert.equal(check_args(command, { action: "workspace", workspace: "mail", follow: true }).ok, true);
  assert.equal(check_args(command, { action: "workspace_new", workspace: "mail", follow: true }).ok, true);
  assert.equal(check_args(command, { action: "workspace", workspace: "mail", force: true }).ok, false);
  assert.equal(check_args(command, { action: "pin", workspace: "mail" }).ok, false);
  assert.equal(check_args(command, { action: "pin", follow: true }).ok, false);
});

test("reopen with the container default moves tabs to the container-less store", async () => {
  const tabs = strip(2).map((one) => ({ ...one, cookie_store_id: "store-work" }));
  const { run, log } = make(tabs, [1]);
  await run(ctx, { action: "reopen", container: "default" });
  assert.deepEqual(log, ["open https://t1.test/ at 0 in firefox-default", "remove 1"]);
});

test("reopen refuses an unknown container and a private window, and the schema needs the container", async () => {
  await assert.rejects(make(strip(2), [1]).run(ctx, { action: "reopen", container: "nope" }), RuntimeRefusal);
  const private_tabs = strip(2).map((one) => ({ ...one, incognito: true }));
  await assert.rejects(make(private_tabs, [1]).run(ctx, { action: "reopen", container: "work" }), refused(/private window/));
  const command = registry.get("tab.act")!;
  assert.equal(check_args(command, { action: "reopen" }).ok, false);
  assert.equal(check_args(command, { action: "reopen", container: "work" }).ok, true);
  assert.equal(check_args(command, { action: "reopen", container: "work", force: true }).ok, true);
  assert.equal(check_args(command, { action: "pin", container: "work" }).ok, false);
});

test("group with a name joins the group of this workspace that holds it, starts one of a new name, and with none starts an untitled one", async () => {
  const tabs = [...strip(4), tab(5, { group_id: 40 }), tab(6, { group_id: 41, hidden: true })];
  const each = async (text: string) => {
    const made = make(tabs, [2, 3]);
    made.groups.push({ id: 40, title: "Work" }, { id: 41, title: "Away" });
    await made.run(ctx, { action: "group", group: text });
    return made.log;
  };
  // Away has no shown tab here, so its name starts a new group, as tabgroup.add does.
  assert.deepEqual(await Promise.all(["Work", " Work ", " Fresh ", "Away", ""].map(each)), [["group 2,3 into 40"], ["group 2,3 into 40"], ["group 2,3", 'update 50 {"title":"Fresh"}'], ["group 2,3", 'update 50 {"title":"Away"}'], ["group 2,3"]]);
});

test("group refuses a title two groups share, and a pinned tab refuses the whole selection", async () => {
  const twice = make([...strip(3), tab(4, { group_id: 40 }), tab(5, { group_id: 41 })], [2, 3]);
  twice.groups.push({ id: 40, title: "Work" }, { id: 41, title: "Work" });
  await assert.rejects(twice.run(ctx, { action: "group", group: "Work" }), refused(/Several groups are titled "Work", name one with its id, for example "Work #40"/));
  const pinned = make(strip(4).map((one) => (one.id === 2 ? { ...one, pinned: true } : one)), [2, 3]);
  pinned.groups.push({ id: 40, title: "Work" });
  await assert.rejects(pinned.run(ctx, { action: "group", group: "Fresh" }), refused(/pinned tab cannot join a group/));
  assert.deepEqual([twice.log, pinned.log], [[], []]);
});

test("group_workspace sends every shown tab of each group that holds a selected tab as whole groups, and counts the selected tabs in no group", async () => {
  const tabs = [tab(1, { group_id: 40, active: true }), tab(2, { group_id: 40 }), tab(3, { group_id: 40, hidden: true }), tab(4), tab(5, { group_id: 41 }), tab(6, { group_id: 41 }), tab(7), tab(8, { group_id: 42 })];
  const { run, log } = make(tabs, [2, 4, 6, 7]);
  await run(ctx, { action: "group_workspace", workspace: "mail", follow: true });
  assert.deepEqual(log, ["send 5,6 to mail and follow as whole groups, left out 2 tabs in no group and 1 group with tabs in another workspace"]);
  const all_grouped = make(tabs, [5, 8]);
  await all_grouped.run(ctx, { action: "group_workspace", workspace: "mail" });
  assert.deepEqual(all_grouped.log, ["send 5,6,8 to mail as whole groups"]);
});

test("group_workspace refuses when every selected group has a tab in another workspace, and a selected tab of another workspace counts for no group", async () => {
  const tabs = [tab(1, { group_id: 40, active: true }), tab(2, { group_id: 40, hidden: true }), tab(3), tab(4, { group_id: 41, hidden: true }), tab(5, { group_id: 41, hidden: true })];
  const spanning = make(tabs, [1, 3]);
  await assert.rejects(spanning.run(ctx, { action: "group_workspace", workspace: "mail" }), refused(/^The selected 1 group has tabs in another workspace$/));
  const only_hidden = make(tabs, [3, 4]);
  await assert.rejects(only_hidden.run(ctx, { action: "group_workspace", workspace: "mail" }), refused(/No selected tab is in a group/));
  assert.deepEqual([spanning.log, only_hidden.log], [[], []]);
});

test("group_workspace refuses a selection with no tab in a group and sends nothing", async () => {
  const { run, log } = make([...strip(3), tab(4, { group_id: 40 })], [1, 2]);
  await assert.rejects(run(ctx, { action: "group_workspace", workspace: "mail" }), refused(/No selected tab is in a group/));
  assert.deepEqual(log, []);
});

test("attach moves the selection to the named window or the one used last, and refuses an unknown window before anything moves", async () => {
  const { run, log } = make(strip(5), [2, 3]);
  await run(ctx, { action: "attach", window: "2 Mail" });
  await run(ctx, { action: "attach", window: "" });
  await assert.rejects(run(ctx, { action: "attach", window: "9" }), refused(/No window 9/));
  assert.deepEqual(log, ["attach 2,3 to 72", "attach 2,3 to 70"]);
  const every_shown = make([...strip(3), tab(4, { hidden: true })], [1, 2, 3], [], {}, true);
  await assert.rejects(every_shown.run(ctx, { action: "attach", window: "9" }), refused(/No window 9/));
  assert.deepEqual(every_shown.log, [], "no workspace switched for a refused window");
});

test("detach moves the selection to a new window in strip order, and refuses a selection of every tab in the window", async () => {
  const tabs = [tab(1, { pinned: true }), ...strip(5).slice(1)];
  const { run, log } = make(tabs, [1, 3, 4]);
  await run(ctx, { action: "detach" });
  assert.deepEqual(log, ["detach 1,3,4"]);
  const every = make(strip(3), [1, 2, 3]);
  await assert.rejects(every.run(ctx, { action: "detach" }), refused(/holds every tab in the window/));
  assert.deepEqual(every.log, []);
});

test("a move of every shown tab shows another workspace first, refuses with no other workspace while a hidden tab stays, and attach of every tab of the window goes", async () => {
  for (const action of ["attach", "detach"] as const) {
    const shown_other = make([...strip(3), tab(4, { hidden: true })], [1, 2, 3], [], {}, true);
    await shown_other.run(ctx, { action });
    const no_other = make([...strip(3), tab(4, { hidden: true })], [1, 2, 3]);
    await assert.rejects(no_other.run(ctx, { action }), refused(/holds every shown tab in the window/));
    const beside_pinned = make([tab(1, { pinned: true }), tab(2, { active: true }), tab(3), tab(4, { hidden: true })], [2, 3]);
    await beside_pinned.run(ctx, { action });
    const moved = action === "attach" ? "attach 1,2,3 to 70" : "detach 1,2,3";
    assert.deepEqual([shown_other.log, no_other.log, beside_pinned.log], [["show another in 5 for 1,2,3", moved], ["show another in 5 for 1,2,3"], ["show another in 5 for 2,3", action === "attach" ? "attach 2,3 to 70" : "detach 2,3"]], action);
  }
  const whole_window = make(strip(3), [1, 2, 3]);
  await whole_window.run(ctx, { action: "attach", window: "" });
  assert.deepEqual(whole_window.log, ["attach 1,2,3 to 70"]);
});

test("attach and detach move no selected tab of another workspace, and a tab whose close is under way stays out of the move", async () => {
  const tabs = [...strip(4), tab(5, { hidden: true })];
  for (const action of ["attach", "detach"] as const) {
    const { run, log } = make(tabs, [2, 5]);
    await run(ctx, { action });
    assert.deepEqual(log, [action === "attach" ? "attach 2 to 70" : "detach 2"], action);
  }
  const { run, log, deps } = make(strip(4), [2, 3]);
  let end_close = () => {};
  const closing = deps.before_close(5, [2], () => new Promise<void>((resolve) => (end_close = resolve)));
  await run(ctx, { action: "attach" });
  end_close();
  await closing;
  assert.deepEqual(log, ["attach 3 to 70"]);
});

test("a selected tab of a split view brings its partner into the last shown tab rule, as Firefox moves the pair whole", async () => {
  const pair = (id: number, over: Partial<ActTab> = {}) => tab(id, { split_id: 7, ...over });
  for (const action of ["attach", "detach"] as const) {
    const moved = action === "attach" ? "attach 1 to 70" : "detach 1";
    const no_other = make([pair(1, { active: true }), pair(2), tab(3, { hidden: true })], [1]);
    await assert.rejects(no_other.run(ctx, { action }), refused(/holds every shown tab in the window/));
    const other = make([pair(1, { active: true }), pair(2), tab(3, { hidden: true })], [1], [], {}, true);
    await other.run(ctx, { action });
    assert.deepEqual([no_other.log, other.log], [["show another in 5 for 1,2"], ["show another in 5 for 1,2", moved]], action);
  }
  const whole_window = make([pair(1, { active: true }), pair(2)], [1]);
  await assert.rejects(whole_window.run(ctx, { action: "detach" }), refused(/holds every tab in the window/));
});

test("bookmark passes the folder it was given, and an empty one for the default folder", async () => {
  const { run, log } = make(strip(4), [2, 3]);
  await run(ctx, { action: "bookmark", folder: "Toolbar/Dev" });
  await run(ctx, { action: "bookmark" });
  assert.deepEqual(log, ["bookmark 2,3 in Toolbar/Dev", "bookmark 2,3"]);
});

test("the prompted params open as flags after the action, in a double quote, and a window pick reads back whole", () => {
  const command = registry.get("tab.act")!;
  assert.deepEqual(
    ([["group", "group"], ["attach", "window"], ["bookmark", "folder"], ["group_workspace", "workspace"]] as const).map(([action, param]) => prompt_text(command, { action }, param)),
    ['tab.act --group --group="', 'tab.act --attach --window="', 'tab.act --bookmark --folder="', "tab.act --group-workspace "],
  );
  const parsed = parse_command_line({ find: () => command }, 'tab.act --attach --window="2 Mail"');
  assert.equal(parsed.kind === "invocation" && parsed.invocation.args?.["window"], "2 Mail");
  assert.equal(check_args(command, { action: "attach", window: "x" }).ok, false);
  assert.equal(check_args(command, { action: "group_workspace" }).ok, false, "the workspace is required");
});

// The command line names tabs by id. Tab 3 is the line's own and the active tab of window 5. Window 6 holds tabs 11 and 12, and window 7 holds tab 21.
const line_ctx = { ...ctx, from_open_line: true } as CommandContext;
const elsewhere = (id: number, window_id: number, over: Partial<ActTab> = {}): WindowTab => ({ ...tab(id, { index: id % 10, ...over }), window_id });
const OTHER_WINDOWS = [elsewhere(11, 6), elsewhere(12, 6, { active: true }), elsewhere(21, 7, { active: true })];
const named_make = (loaded: Loaded = {}, others: WindowTab[] = OTHER_WINDOWS, has_other_workspace = false) => make(strip(6), [1], [], { work: "store-work" }, has_other_workspace, loaded, others);

test("tabs acts on exactly those ids and not on the window's selection, gone ids skipped, and the order of the ids does not matter", async () => {
  const { run, log } = named_make();
  await run(line_ctx, { action: "pin", tabs: "5 99 2" });
  await run(line_ctx, { action: "mute", tabs: "4" });
  assert.deepEqual(log, ["pin 2 true", "pin 5 true", "mute 4 true"]);
  await assert.rejects(run(line_ctx, { action: "pin", tabs: "98 99" }), refused(/No tabs selected/));
});

test("tabs is refused unless the background marked the request as from an open line, and nothing runs", async () => {
  const { run, log } = named_make();
  await assert.rejects(run(ctx, { action: "close", tabs: "1 2" }), refused(/open command line/));
  await assert.rejects(run({ ...ctx, from_line: true } as CommandContext, { action: "close", tabs: "1 2" }), refused(/open command line/));
  await assert.rejects(run({ ...line_ctx, tab_id: undefined }, { action: "close", tabs: "1 2" }), RuntimeRefusal);
  await assert.rejects(run({ ...line_ctx, tab_id: 99 }, { action: "close", tabs: "1 2" }), refused(/tab of this line is gone/));
  assert.deepEqual(log, []);
});

test("one id of the other privacy refuses the whole call, and a private line acts on private tabs", async () => {
  const private_tab = elsewhere(31, 8, { incognito: true });
  const { run, log } = named_make({}, [...OTHER_WINDOWS, private_tab]);
  await assert.rejects(run(line_ctx, { action: "mute", tabs: "1 31" }), refused(/differ in privacy/));
  await assert.rejects(run({ ...line_ctx, tab_id: 31, window_id: 8 }, { action: "mute", tabs: "31 1" }), refused(/differ in privacy/));
  assert.deepEqual(log, []);
  const private_line = make(strip(2).map((one) => ({ ...one, incognito: true })), [], [], {}, false, {}, [private_tab]);
  await private_line.run({ ...line_ctx, tab_id: 1 }, { action: "mute", tabs: "1 31" });
  assert.deepEqual(private_line.log, ["mute 1,31 true"]);
});

test("reopen and unload leave out the line's own tab and say so after they ran, and a call with only that tab refuses", async () => {
  const reopened = named_make();
  await assert.rejects(reopened.run(line_ctx, { action: "reopen", container: "work", tabs: "2 3 4" }), refused(/line was left out/));
  assert.deepEqual(reopened.log, ["open https://t2.test/ at 1 in store-work", "remove 2", "open https://t4.test/ at 3 in store-work", "remove 4"]);
  const unloaded = named_make();
  await assert.rejects(unloaded.run(line_ctx, { action: "unload", tabs: "1 3" }), refused(/line was left out/));
  assert.deepEqual(unloaded.log, ["discard 1"], "the line's tab stays loaded and the focus stays on it");
  for (const action of ["reopen", "unload"] as const) {
    const only = named_make();
    await assert.rejects(only.run(line_ctx, { action, container: "work", tabs: "3" }), refused(/only the tab of this line/i));
    assert.deepEqual(only.log, []);
  }
  const loaded = named_make({ discarded: [2, 3] });
  await loaded.run(line_ctx, { action: "load", tabs: "3 2" });
  assert.deepEqual(loaded.log, ["load 2", "load 3"], "load takes the line's tab like any other");
});

test("unload by id skips a tab that shares the screen, the camera or the microphone", async () => {
  const { run, log, toasts } = named_make({ sharing: [2] });
  await run(line_ctx, { action: "unload", tabs: "1 2" });
  assert.deepEqual(log, ["discard 1"]);
  assert.match(toasts[0]!, /skipped 1 \(sharing\)/);
});

test("unload and close by id move the focus only when they take the line's own tab", async () => {
  const unload_other_window = named_make();
  await assert.rejects(unload_other_window.run(line_ctx, { action: "unload", tabs: "11 12 21" }), refused(/skipped 1 \(active in its window\)/));
  assert.deepEqual(unload_other_window.log, ["discard 11"], "the active tab of another window stays loaded, so the focus never moves there");
  assert.match(unload_other_window.toasts[0]!, /unloaded 1 tab, skipped 1/);
  const close_others = named_make();
  await close_others.run(line_ctx, { action: "close", tabs: "1 2 5" });
  assert.deepEqual(close_others.log.filter((line) => line.startsWith("activate")), [], "the line's tab is active and outside the range");
  assert.deepEqual(close_others.log.filter((line) => line.startsWith("remove")), ["remove 1", "remove 2", "remove 5"]);
  const close_own = named_make();
  await close_own.run(line_ctx, { action: "close", tabs: "2 3" });
  assert.deepEqual(close_own.log.filter((line) => line.startsWith("activate") || line.startsWith("remove")), ["activate 4", "remove 2", "remove 3"], "closing the line's tab ends the line as a key does");
});

// Windows 6 and 7 each show their named tabs and hide one more tab, so closing the shown ones ends the workspace there.
const with_hidden = [elsewhere(11, 6, { index: 0 }), elsewhere(12, 6, { index: 1 }), elsewhere(13, 6, { index: 2, hidden: true }), elsewhere(21, 7, { index: 0 }), elsewhere(22, 7, { index: 1, hidden: true })];

test("close by id applies the last shown tab rule in each window", async () => {
  const windows = named_make({}, with_hidden, true);
  await windows.run(line_ctx, { action: "close", tabs: "1 11 12 21" });
  assert.deepEqual(windows.log.filter((line) => line.startsWith("show")), ["show another in 6 for 11,12", "show another in 7 for 21"]);
  assert.deepEqual(windows.log.filter((line) => line.startsWith("remove")), ["remove 1", "remove 11", "remove 12", "remove 21"]);
});

test("a window that cannot show another workspace refuses its close, and the other windows still close", async () => {
  const windows = named_make({}, with_hidden, false);
  await assert.rejects(windows.run(line_ctx, { action: "close", tabs: "1 11 12 21" }), refused(/every shown tab in the window.*every shown tab in the window/));
  assert.deepEqual(windows.log.filter((line) => line.startsWith("remove")), ["remove 1"]);
});

test("close by id keeps the limit of 10 over all windows, and force lifts it", async () => {
  const many = Array.from({ length: 12 }, (_, at) => elsewhere(40 + at, 6, { index: at }));
  const { run, log } = named_make({}, [...many, elsewhere(60, 6, { index: 12, hidden: true })], true);
  const ids = many.map((one) => one.id).join(" ");
  await assert.rejects(run(line_ctx, { action: "close", tabs: ids }), refused(/limit is 10/));
  assert.deepEqual(log, []);
  await run(line_ctx, { action: "close", tabs: ids, force: true });
  assert.ok((log as string[]).some((line) => line.startsWith("remove")));
});

test("group, attach, detach and the workspace actions refuse ids from several windows with one note, and one window is fine", async () => {
  const { run, log } = named_make();
  for (const args of [{ action: "group", group: "" }, { action: "attach", window: "" }, { action: "detach" }, { action: "workspace", workspace: "mail" }, { action: "workspace_new", workspace: "" }, { action: "group_workspace", workspace: "mail" }] as const) {
    await assert.rejects(run(line_ctx, { ...args, tabs: "1 11" }), refused(/in 2 windows/));
  }
  assert.deepEqual(log, []);
  await run(line_ctx, { action: "group", group: "", tabs: "1 2" });
  assert.deepEqual(log, ["group 1,2"]);
});

test("a one-window action on the tabs of another window runs in that window, not the line's", async () => {
  const { run, log } = named_make();
  await run(line_ctx, { action: "workspace", workspace: "mail", tabs: "11" });
  assert.deepEqual(log, ["send 11 from window 6 to mail"]);
});

test("pin, mute, reload and copy by id take every window at once, so the toggle follows all the tabs", async () => {
  const { run, log } = named_make({}, [elsewhere(11, 6, { pinned: true }), elsewhere(12, 6, { pinned: true })]);
  await run(line_ctx, { action: "pin", tabs: "11 12 1" });
  await run(line_ctx, { action: "copy", tabs: "1 11", format: "plain" });
  assert.deepEqual(log, ["pin 1 true", "pin 11 true", "pin 12 true", "copy 1,11 plain"]);
});

test("the schema takes tabs for list mode and caps the count, and the other rows of the command are unchanged", () => {
  const command = registry.get("tab.act")!;
  assert.ok(command.modes?.includes("list_tab"));
  assert.equal(check_args(command, { action: "pin", tabs: "1 2 3" }).ok, true);
  assert.equal(check_args(command, { action: "pin" }).ok, true);
  assert.equal(check_args(command, { action: "pin", tabs: "" }).ok, false, "an empty text is not a list of ids, and absent keeps the selection");
  for (const bad of ["1,2", "a", "1  2", " 1", "1 ", "-1"]) assert.equal(check_args(command, { action: "pin", tabs: bad }).ok, false, bad);
  const count = (length: number) => Array.from({ length }, (_, at) => at + 1).join(" ");
  assert.equal(check_args(command, { action: "pin", tabs: count(5000) }).ok, true);
  assert.equal(check_args(command, { action: "pin", tabs: count(5001) }).ok, false);
});
