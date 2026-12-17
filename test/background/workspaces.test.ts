import assert from "node:assert/strict";
import { test } from "node:test";
import { default_name, leaving_groups, pair_refusal, plan_close, plan_close_others, plan_move, plan_reconcile, plan_send, plan_send_move, plan_switch, plan_unload, read_left_times, read_registry, reorder_numbers, with_ids, with_numbers } from "../../src/background/workspaces.ts";
import type { LeftTimes, WorkspaceEntry, WorkspaceTab } from "../../src/background/workspaces.ts";
import { listed_favicon } from "../../src/shared/completion/tab_rows.ts";
import { browser_workspace_deps, create_workspaces, NO_WORKSPACES, picker_item, wire_workspace_events } from "../../src/background/workspace_browser.ts";
import type { WorkspaceDeps } from "../../src/background/workspace_browser.ts";
import { create_last_tab } from "../../src/background/last_tab.ts";
import { unload_left_tab } from "../../src/background/tab_discard.ts";
import type { DiscardDeps } from "../../src/background/tab_discard.ts";
import { WORKSPACES_STORAGE_KEY } from "../../src/shared/config/storage_keys.ts";

type FakeTab = { id: number; window_id: number; active: boolean; pinned: boolean; hidden: boolean; discarded: boolean; last_accessed: number; group_id: number; audible?: boolean; title?: string; favicon?: string; split_id?: number | undefined; sharing?: boolean; loading?: boolean; highlighted?: boolean; value?: string | undefined; reads_before_restore?: number };
type Listener = (...args: never[]) => void;

// A small Firefox with the measured behavior of 161 (docs/firefox-behavior.md, "Workspaces"): `tabs.hide` skips the active and pinned
// tabs without an error, activating a hidden tab shows it and sends `onUpdated hidden:false` before `onActivated`, and a restored tab's
// value reads undefined until session restore fills it (`reads_before_restore`). Every call yields first, as an IPC call does.
function fake_firefox(tabs: Partial<FakeTab>[], { windows = [{ id: 1, incognito: false }] as { id: number; incognito: boolean; value?: string }[], registry = undefined as WorkspaceEntry[] | undefined } = {}) {
  const yield_now = () => new Promise<void>((resolve) => setImmediate(resolve));
  let clock = 100;
  const state: FakeTab[] = tabs.map((tab, at) => ({ id: at + 1, window_id: 1, active: at === 0, pinned: false, hidden: false, discarded: false, last_accessed: at, group_id: -1, ...tab }));
  const previous_values = new Map<number, string>();
  const left_values = new Map<number, LeftTimes>();
  const window_values = new Map<number, string>(windows.flatMap((window) => (window.value ? [[window.id, window.value] as [number, string]] : [])));
  const local = new Map<string, unknown>();
  if (registry) local.set(WORKSPACES_STORAGE_KEY, { v: 1, workspaces: registry });
  const session = new Map<string, unknown>();
  const listeners = new Map<string, Listener[]>();
  const on = (name: string) => ({ addListener: (listener: Listener) => listeners.set(name, [...(listeners.get(name) ?? []), listener]) });
  const emit = (name: string, ...args: unknown[]) => {
    for (const listener of listeners.get(name) ?? []) (listener as (...rest: unknown[]) => void)(...args);
  };
  const tab = (id: number) => state.find((candidate) => candidate.id === id);
  const log: string[] = [];
  let next_id = 100;
  let ids = 0;
  const fake = {
    state,
    log,
    window_values,
    previous_values,
    left_values,
    local,
    now: 1_000_000_000,
    left_writes: 0,
    tag_reads: 0,
    // Every tab Firefox was asked to unload. It answers when `before_discard` lets it, and keeps the tabs in `refused_discards` loaded.
    discards: [] as number[],
    refused_discards: new Set<number>(),
    before_discard: undefined as ((id: number) => void | Promise<void>) | undefined,
    // Runs before the unload reads the tab, after the pass checked the workspace.
    before_unload: undefined as ((id: number) => void | Promise<void>) | undefined,
    before_left_write: undefined as (() => void) | undefined,
    session,
    reads: 0,
    // How many times the registry was written through the deps, and what each write held. A reconcile heals a wrong number, so a race test
    // reads every write and not the end state.
    registry_writes: 0,
    registry_log: [] as WorkspaceEntry[][],
    batches: [] as number[][],
    // Runs after the nth registry read of a test that sets it, in the gap before the code acts on what it read.
    after_registry_read: undefined as (() => void) | undefined,
    before_hide: undefined as (() => void) | undefined,
    before_remove: undefined as (() => void) | undefined,
    // Runs before every move call and may hold it, as a slow IPC call would.
    before_move: undefined as (() => Promise<void> | void) | undefined,
    recent: [] as number[],
    // Turns that window_of_tab answers late, as a slow IPC call would.
    window_of_tab_turns: 0,
    windows,
    // A move into another window: the tab goes to the end of that window's strip, shown and not active, with its value, then Firefox sends
    // onDetached and onAttached. A window left with no tab stays in the fake: no case moves a window's last tab.
    attach(id: number, window_id: number) {
      const moved = tab(id)!;
      const from = moved.window_id;
      state.splice(state.indexOf(moved), 1);
      state.push({ ...moved, window_id, hidden: false, active: false });
      emit("tabs.onDetached", id, { oldWindowId: from });
      emit("tabs.onAttached", id, { newWindowId: window_id });
      if (moved.active) {
        const next = state.find((other) => other.window_id === from && !other.hidden) ?? state.find((other) => other.window_id === from);
        if (next) fake.activate(next.id);
      }
    },
    before_tag: undefined as ((id: number) => void | Promise<void>) | undefined,
    before_activate: undefined as ((id: number) => void) | undefined,
    before_ungroup: undefined as (() => void) | undefined,
    collapsed_groups: new Set<number>(),
    group_titles: new Map<number, string>(),
    // Runs before a window's facts and group titles are read, so a test can close a window or tab mid-read.
    before_facts: undefined as ((window_id: number) => void | Promise<void>) | undefined,
    refused_removes: new Set<number>(),
    is_closing: (_id: number): boolean => false,
    events: {
      tabs: { onActivated: on("tabs.onActivated"), onCreated: on("tabs.onCreated"), onAttached: on("tabs.onAttached"), onDetached: on("tabs.onDetached"), onRemoved: on("tabs.onRemoved"), onUpdated: on("tabs.onUpdated") },
      windows: { onCreated: on("windows.onCreated"), onRemoved: on("windows.onRemoved") },
    },
    listener_count: (name: string) => (listeners.get(name) ?? []).length,
    // What Firefox does when anything selects a tab: show it, then select it, in that order of events.
    activate(id: number) {
      const target = tab(id)!;
      if (target.hidden) {
        target.hidden = false;
        emit("tabs.onUpdated", id, { hidden: false });
      }
      for (const other of state) if (other.window_id === target.window_id) other.active = other.highlighted = other.id === id;
      target.last_accessed = clock += 1;
      target.discarded = false;
      emit("tabs.onActivated", { tabId: id, windowId: target.window_id });
    },
    // Firefox picks a visible neighbor for a closed active tab, and a hidden one only when no visible tab is left.
    remove(id: number) {
      const gone = tab(id)!;
      state.splice(state.indexOf(gone), 1);
      emit("tabs.onRemoved", id, { windowId: gone.window_id, isWindowClosing: false });
      if (!gone.active) return;
      const left = state.filter((other) => other.window_id === gone.window_id);
      const next = left.find((other) => !other.hidden) ?? left[0];
      if (next) fake.activate(next.id);
    },
    // A window close sends every tab's onRemoved with isWindowClosing, then the window's onRemoved a little later, while the window still answers.
    // `move_hidden_to` acts as the browser module does on SSWindowClosing: the window's hidden tabs reach that window under new ids, with
    // their values, after Firefox already sent their onRemoved and with no onCreated or onAttached. `arrive_shown` lists the old ids whose hide failed there.
    async close_window(window_id: number, { move_hidden_to = undefined as number | undefined, arrive_shown = [] as number[] } = {}) {
      if (move_hidden_to !== undefined) {
        for (const moved of state.filter((other) => other.window_id === window_id && other.hidden)) {
          state.push({ ...moved, id: (next_id += 1), window_id: move_hidden_to, active: false, hidden: !arrive_shown.includes(moved.id) });
        }
      }
      for (const gone of state.filter((other) => other.window_id === window_id)) {
        state.splice(state.indexOf(gone), 1);
        emit("tabs.onRemoved", gone.id, { windowId: window_id, isWindowClosing: true });
      }
      for (let turn = 0; turn < 50; turn += 1) await yield_now();
      windows.splice(windows.findIndex((window) => window.id === window_id), 1);
      emit("windows.onRemoved", window_id);
    },
    open(extra: Partial<FakeTab> = {}): number {
      const id = (next_id += 1);
      state.push({ id, window_id: 1, active: false, pinned: false, hidden: false, discarded: false, last_accessed: (clock += 1), group_id: -1, ...extra });
      emit("tabs.onCreated", { id, windowId: extra.window_id ?? 1 });
      return id;
    },
    visible: (window_id = 1) => state.filter((other) => other.window_id === window_id && !other.hidden).map((other) => other.id),
    value_of: (id: number) => tab(id)?.value,
  };
  const unused = () => Promise.reject(new Error("The unload pass never calls this"));
  const discard_deps: DiscardDeps = {
    collapsed_group_ids: unused as never,
    read_tab: async (id) => {
      await yield_now();
      const read = tab(id);
      return read && { id, window_id: read.window_id, index: state.indexOf(read), active: read.active, audible: read.audible === true, discarded: read.discarded, hidden: read.hidden, pinned: read.pinned, sharing: read.sharing === true, in_split: (read.split_id ?? -1) !== -1, loading: read.loading === true };
    },
    discard: async (id) => {
      await yield_now();
      fake.discards.push(id);
      await fake.before_discard?.(id);
      const target = tab(id);
      if (target && !target.active && !fake.refused_discards.has(id)) target.discarded = true;
    },
    tabs_in_window: unused,
    alternate_of: unused,
    activate: unused,
    reload: unused,
  };
  const deps: WorkspaceDeps = {
    window_of: async (window_id) => (await yield_now(), windows.find((window) => window.id === window_id)),
    normal_window_ids: async () => (await yield_now(), windows.filter((window) => !window.incognito).map((window) => window.id)),
    tabs_of: async (window_id) =>
      (await yield_now(), (fake.reads += 1), state.filter((other) => other.window_id === window_id).map(({ id, active, pinned, hidden, discarded, last_accessed, group_id }) => ({ id, active, pinned, hidden, discarded, last_accessed, group_id }))),
    is_closing: (id) => fake.is_closing(id),
    read_tag: async (id) => {
      await yield_now();
      fake.tag_reads += 1;
      const target = tab(id);
      if (!target) throw new Error("Invalid tab ID");
      if (target.reads_before_restore) {
        target.reads_before_restore -= 1;
        return undefined;
      }
      return target.value;
    },
    write_tag: async (id, workspace) => {
      await yield_now();
      await fake.before_tag?.(id);
      if (!tab(id)) throw new Error("Invalid tab ID");
      log.push(`tag ${id} ${workspace}`);
      tab(id)!.value = workspace;
    },
    remove_tag: async (id) => void (await yield_now(), (tab(id)!.value = undefined)),
    read_active: async (window_id) => (await yield_now(), window_values.get(window_id)),
    write_active: async (window_id, workspace) => void (await yield_now(), log.push(`window ${workspace}`), window_values.set(window_id, workspace)),
    read_previous: async (window_id) => (await yield_now(), previous_values.get(window_id)),
    write_previous: async (window_id, workspace) => void (await yield_now(), log.push(`previous ${workspace}`), previous_values.set(window_id, workspace)),
    read_left: async (window_id) => (await yield_now(), structuredClone(left_values.get(window_id) ?? {})),
    write_left: async (window_id, left) => {
      await yield_now();
      fake.before_left_write?.();
      if (!windows.some((window) => window.id === window_id)) throw new Error("Invalid window ID");
      fake.left_writes += 1;
      left_values.set(window_id, structuredClone(left));
    },
    unload: async (tab_id, window_id) => {
      await fake.before_unload?.(tab_id);
      return unload_left_tab(discard_deps, tab_id, window_id);
    },
    now: () => fake.now,
    tab_facts: async (window_id) => {
      await yield_now();
      await fake.before_facts?.(window_id);
      if (!windows.some((window) => window.id === window_id)) throw new Error("Invalid window ID");
      return new Map(state.filter((other) => other.window_id === window_id).map((other) => [other.id, { audible: other.audible === true, title: other.title ?? "", ...(listed_favicon(other.favicon) && { favicon: listed_favicon(other.favicon)! }) }]));
    },
    group_titles: async (window_id) => {
      await yield_now();
      if (!windows.some((window) => window.id === window_id)) throw new Error("Invalid window ID");
      return new Map(state.filter((other) => other.window_id === window_id && fake.group_titles.has(other.group_id)).map((other) => [other.group_id, fake.group_titles.get(other.group_id)!]));
    },
    hide: async (tab_ids) => {
      await yield_now();
      fake.before_hide?.();
      fake.before_hide = undefined;
      for (const id of tab_ids) {
        const target = tab(id);
        if (target && !target.active && !target.pinned) target.hidden = true;
      }
    },
    show: async (tab_ids) => {
      await yield_now();
      for (const id of tab_ids) tab(id)!.hidden = false;
    },
    activate: async (id) => {
      await yield_now();
      fake.before_activate?.(id);
      if (!tab(id)) throw new Error("Invalid tab ID");
      log.push(`activate ${tab(id)!.value}`);
      fake.activate(id);
    },
    create_tab: async (window_id, { active } = { active: true }) => {
      await yield_now();
      const id = fake.open({ window_id });
      if (active) fake.activate(id);
      return id;
    },
    remove: async (ids) => {
      await yield_now();
      fake.before_remove?.();
      fake.before_remove = undefined;
      // Firefox refuses the whole batch when one id names no tab.
      if (ids.some((id) => !tab(id) || fake.refused_removes.has(id))) throw new Error("Invalid tab ID");
      for (const id of ids) fake.remove(id);
    },
    record_batch: async (ids, close) => (fake.batches.push([...ids]), close()),
    move_group: async (group_id, window_id) => {
      await yield_now();
      await fake.before_move?.();
      const members = state.filter((other) => other.group_id === group_id);
      if (members.length === 0 || !windows.some((window) => window.id === window_id)) throw new Error("Invalid group ID");
      log.push(`move group ${group_id} to ${window_id}`);
      for (const member of members) fake.attach(member.id, window_id);
    },
    move_tab: async (id, window_id) => {
      await yield_now();
      await fake.before_move?.();
      if (!tab(id) || !windows.some((window) => window.id === window_id)) throw new Error("Invalid tab ID");
      log.push(`move tab ${id} to ${window_id}`);
      // One tab of a split view takes the other along, in strip order.
      const { split_id = -1 } = tab(id)!;
      const moved = split_id === -1 ? [tab(id)!] : state.filter((other) => other.split_id === split_id);
      for (const each of moved) {
        each.group_id = -1;
        fake.attach(each.id, window_id);
      }
    },
    window_of_tab: async (id) => {
      await yield_now();
      for (let turn = 0; turn < fake.window_of_tab_turns; turn += 1) await yield_now();
      return tab(id)?.window_id;
    },
    recent_window_ids: async () => (await yield_now(), fake.recent),
    places_of: async (window_id) => {
      await yield_now();
      return new Map(state.filter((other) => other.window_id === window_id).map(({ id, group_id, split_id = -1 }) => [id, { group_id, collapsed: fake.collapsed_groups.has(group_id), split_id }]));
    },
    // `state` is in strip order. The tabs of a group leave in strip order to before the group when they start at its front, else to after it. One gone tab refuses the call.
    ungroup: async (ids) => {
      await yield_now();
      fake.before_ungroup?.();
      fake.before_ungroup = undefined;
      if (ids.some((id) => !tab(id))) throw new Error("Invalid tab ID");
      for (const group_id of new Set(ids.map((id) => tab(id)!.group_id))) {
        if (group_id === -1) continue;
        const members = state.filter((other) => other.group_id === group_id);
        const leaving = members.filter((other) => ids.includes(other.id));
        const before = leaving.includes(members[0]!);
        const at = state.indexOf(members[0]!);
        const stay = members.filter((other) => !leaving.includes(other));
        state.splice(at, members.length, ...(before ? [...leaving, ...stay] : [...stay, ...leaving]));
        for (const other of leaving) other.group_id = -1;
      }
    },
    deselect: async (id) => {
      await yield_now();
      if (!tab(id)) throw new Error("Invalid tab ID");
      tab(id)!.highlighted = false;
    },
    new_id: () => `w${(ids += 1)}`,
    local: {
      get: async (key) => {
        await yield_now();
        const value = structuredClone(local.get(key));
        if (key === WORKSPACES_STORAGE_KEY) fake.after_registry_read?.();
        return value;
      },
      set: async (key, value) => {
        await yield_now();
        if (key === WORKSPACES_STORAGE_KEY) {
          fake.registry_writes += 1;
          fake.registry_log.push(read_registry(structuredClone(value)));
        }
        local.set(key, structuredClone(value));
      },
    },
    session: { get: async (key) => (await yield_now(), structuredClone(session.get(key))), set: async (key, value) => void (await yield_now(), session.set(key, structuredClone(value))) },
  };
  return { fake, deps };
}

async function started(tabs: Partial<FakeTab>[], options?: Parameters<typeof fake_firefox>[1], { listening = true } = {}) {
  const { fake, deps } = fake_firefox(tabs, options);
  const workspaces = create_workspaces(deps);
  if (listening) await wire_workspace_events(fake.events, workspaces);
  // A reconcile queues behind every turn the events started, so awaiting one waits for them all.
  const settled = async () => {
    for (let round = 0; round < 3; round += 1) await workspaces.reconcile(1);
  };
  const names = () => read_registry(fake.local.get(WORKSPACES_STORAGE_KEY)).map((entry) => entry.name);
  const id_of = (name: string) => read_registry(fake.local.get(WORKSPACES_STORAGE_KEY)).find((entry) => entry.name === name)?.id;
  return { fake, deps, workspaces, settled, names, id_of };
}

// The invariant every turn ends on: the active tab's workspace is the window's, and only its tabs and the pinned ones show.
function assert_invariant(fake: ReturnType<typeof fake_firefox>["fake"], window_id = 1) {
  const active = fake.window_values.get(window_id);
  const current = fake.state.find((tab) => tab.window_id === window_id && tab.active)!;
  if (!current.pinned) assert.equal(current.value, active, "the active tab is in the window's workspace");
  for (const tab of fake.state.filter((other) => other.window_id === window_id && other.value !== undefined && !other.pinned)) assert.equal(tab.hidden, tab.value !== active, `tab ${tab.id} hidden state`);
}

const plain = (id: number, extra: Partial<WorkspaceTab> = {}): WorkspaceTab => ({ id, active: false, pinned: false, hidden: false, discarded: false, last_accessed: id, group_id: -1, workspace: "a", closing: false, ...extra });

test("the plan follows the active tab, tags only visible loaded untagged tabs and never hides the active or pinned tab", () => {
  const plan = plan_reconcile("a", [
    plain(1, { workspace: "b", active: true, hidden: false }),
    plain(2, { workspace: "b", hidden: true }),
    plain(3),
    plain(4, { pinned: true, workspace: undefined }),
    plain(5, { workspace: undefined }),
    plain(6, { workspace: undefined, hidden: true }),
    plain(7, { workspace: undefined, discarded: true }),
  ]);
  assert.deepEqual(plan, { active: "b", tag: [5], untag: [], show: [2], hide: [3] });
  assert.deepEqual(plan_reconcile("a", [plain(7, { workspace: undefined, discarded: true, active: true })], { tag_discarded: true }).tag, [7]);
});

test("a workspace with no tab left hands the window to the workspace used last", () => {
  const plan = plan_reconcile("a", [plain(1, { pinned: true, active: true, workspace: undefined }), plain(2, { workspace: "b", hidden: true, last_accessed: 5 }), plain(3, { workspace: "c", hidden: true, last_accessed: 9 })]);
  assert.equal(plan.activate, 3);
});

test("names default to the next free number, and the registry refuses a format it cannot keep", () => {
  assert.equal(default_name([{ id: "x", name: "1" }, { id: "y", name: "3" }]), "2");
  assert.deepEqual(with_ids([{ id: "x", name: "1", num: 1 }], ["x", "z"], { live: new Set(["x"]), named: new Set(["x"]) }), [{ id: "x", name: "1", num: 1 }, { id: "z", name: "2", num: 2 }]);
  assert.deepEqual(read_registry(undefined), []);
  assert.throws(() => read_registry({ v: 2, workspaces: [] }), /format this version cannot read/);
  assert.deepEqual(read_registry({ v: 1, workspaces: [{ id: "x", name: "1" }, { id: 3 }] }), [{ id: "x", name: "1" }]);
});

test("an id found on a tab takes the number as its name and drops the dead entry that holds that name", () => {
  const entries = [{ id: "a", name: "1", num: 1 }, { id: "dead", name: "2", num: 2 }];
  const live = new Set(["a"]);
  assert.deepEqual(with_ids(entries, ["back"], { live, named: live }), [{ id: "a", name: "1", num: 1 }, { id: "back", name: "2", num: 2 }]);
  // A name a live workspace holds is not free: the new one takes the smallest free number as its name.
  assert.deepEqual(with_ids([{ id: "a", name: "1", num: 1 }, { id: "b", name: "2", num: 3 }], ["back"], { live: new Set(["a", "b"]), named: new Set(["a", "b"]) }).at(-1), { id: "back", name: "3", num: 2 });
});

test("a window stays dormant until its first new: events tag nothing and switch refuses", async () => {
  const { fake, workspaces, settled } = await started([{}, {}]);
  fake.open();
  fake.activate(2);
  await settled();
  assert.deepEqual(fake.log, []);
  await assert.rejects(workspaces.switch_to(1, "1"), new RegExp(NO_WORKSPACES.slice(0, 30)));
  await assert.rejects(workspaces.rename(1, "x"), /no workspaces/);
});

test("the first new puts the open tabs in workspace 1, opens a tab for the new one and hides the rest", async () => {
  const { fake, workspaces, settled, names, id_of } = await started([{}, {}, { pinned: true }, { hidden: true }]);
  assert.equal((await workspaces.create(1, "")).name, "2");
  await settled();
  assert.deepEqual(names(), ["1", "2"]);
  const fresh = fake.state.find((tab) => tab.active)!;
  assert.equal(fresh.value, id_of("2"));
  assert.equal(fake.value_of(1), id_of("1"));
  assert.equal(fake.value_of(2), id_of("1"));
  assert.equal(fake.value_of(3), undefined, "a pinned tab belongs to every workspace");
  assert.equal(fake.value_of(4), undefined, "a tab another add-on hid is never taken");
  assert.deepEqual(fake.visible(), [3, fresh.id]);
  assert_invariant(fake);
});

test("switch goes to the tab used last in the target, and a tab opened meanwhile joins the shown workspace", async () => {
  const { fake, workspaces, settled, id_of } = await started([{}, {}]);
  fake.activate(2);
  await workspaces.create(1, "mail");
  const opened = fake.open();
  await settled();
  assert.equal(fake.value_of(opened), id_of("mail"));
  await workspaces.switch_to(1, "1");
  await settled();
  assert.equal(fake.state.find((tab) => tab.active)!.id, 2);
  assert.deepEqual(fake.visible(), [1, 2]);
  assert_invariant(fake);
  await assert.rejects(workspaces.switch_to(1, "nope"), /No workspace named "nope"/);
});

test("in a private window the commands refuse", async () => {
  const { workspaces } = await started([{}], { windows: [{ id: 1, incognito: false }, { id: 2, incognito: true }] });
  await assert.rejects(workspaces.create(2, ""), /not available in private windows/);
});

test("a tab attached to a private window keeps its value", async () => {
  const { fake, workspaces } = await started([{}], { windows: [{ id: 1, incognito: false }, { id: 2, incognito: true }] });
  const moved = fake.open({ window_id: 2, value: "other" });
  await workspaces.attached(moved, 2);
  assert.equal(fake.value_of(moved), "other");
});

test("a restored tab whose value is not readable yet is never tagged, and its value wins once it arrives", async () => {
  const { fake, workspaces, settled, id_of } = await started([{}]);
  await workspaces.create(1, "two");
  await settled();
  const restored = fake.open({ discarded: true, reads_before_restore: 99 });
  const restored_hidden = fake.open({ hidden: true, reads_before_restore: 99 });
  await settled();
  assert.ok(!fake.log.some((line) => line.startsWith(`tag ${restored} `) || line.startsWith(`tag ${restored_hidden} `)), "a restoring tab was tagged");
  // Session restore fills the value after the first read of a turn: the read just before the write sees it, so nothing is written.
  const late = fake.open({ reads_before_restore: 1, value: id_of("1") });
  await settled();
  assert.equal(fake.value_of(late), id_of("1"));
  assert.ok(!fake.log.includes(`tag ${late} ${id_of("two")}`), "the restored value was overwritten");
  assert.equal(fake.state.find((tab) => tab.id === late)!.hidden, true);
});

test("a tab the user activates while a switch hides it stays shown, and its activation turn moves the window to its workspace", async () => {
  const { fake, workspaces, settled, id_of } = await started([{}, {}]);
  await workspaces.create(1, "two");
  await settled();
  const two_tab = fake.state.find((tab) => tab.active)!.id;
  fake.before_hide = () => fake.activate(two_tab);
  await workspaces.switch_to(1, "1");
  await settled();
  assert.equal(fake.window_values.get(1), id_of("two"));
  assert.deepEqual(fake.visible(), [two_tab]);
  assert_invariant(fake);
});

test("activating a hidden tab acts on onActivated, not on the hidden:false update before it", async () => {
  const { fake, workspaces, settled, id_of } = await started([{}, {}]);
  await workspaces.create(1, "two");
  await settled();
  assert.equal(fake.listener_count("tabs.onUpdated"), 0);
  fake.activate(2);
  await settled();
  assert.equal(fake.window_values.get(1), id_of("1"));
  assert.deepEqual(fake.visible(), [1, 2]);
  assert_invariant(fake);
});

test("the start heals a switch cut short before the activation by undoing it, and one cut short after by finishing it", async () => {
  // Written state of a crash after the window value write: the active tab still names the left workspace.
  const before = await started([{ value: "w1", active: true }, { value: "w2", hidden: true }], { windows: [{ id: 1, incognito: false, value: "w2" }] });
  await before.settled();
  assert.equal(before.fake.window_values.get(1), "w1");
  assert.deepEqual(before.fake.visible(), [1]);
  // After the activation: the target's tab is active but the left workspace still shows.
  const after = await started([{ value: "w1", active: false }, { value: "w2", active: true }, { value: "w1" }], { windows: [{ id: 1, incognito: false, value: "w2" }] });
  await after.settled();
  assert.deepEqual(after.fake.visible(), [2]);
  assert_invariant(after.fake);
  assert.deepEqual(after.names(), ["1", "2"], "ids found on tabs get names");
});

test("switches in one window run one at a time, so the last asked wins and one workspace shows", async () => {
  const { fake, workspaces, settled } = await started([{}]);
  await workspaces.create(1, "b");
  await workspaces.create(1, "c");
  await settled();
  fake.log.length = 0;
  await Promise.all([workspaces.switch_to(1, "1"), workspaces.switch_to(1, "b"), workspaces.switch_to(1, "c"), workspaces.switch_to(1, "1")]);
  await settled();
  // Each switch writes its window value and activates its own tab before the next switch writes.
  const steps = fake.log.filter((line) => line.startsWith("window ") || line.startsWith("activate "));
  for (let at = 0; at < steps.length; at += 2) assert.equal(steps[at + 1], steps[at]!.replace("window", "activate"), `turns interleaved: ${steps.join(", ")}`);
  assert.deepEqual(fake.visible(), [1]);
  assert_invariant(fake);
});

test("closing a workspace's last tab ends it and the window moves on, while closing a window ends nothing", async () => {
  const { fake, workspaces, settled, names } = await started([{}, { pinned: true }]);
  await workspaces.create(1, "two");
  await settled();
  const two_tab = fake.state.find((tab) => tab.active)!.id;
  fake.remove(two_tab);
  await settled();
  assert.deepEqual(names(), ["1"]);
  assert.equal(fake.state.find((tab) => tab.active)!.id, 1);
  assert_invariant(fake);
  await workspaces.create(1, "three");
  await settled();
  await workspaces.window_removed(1);
  assert.deepEqual(names(), ["1", "three"]);
});

test("rename refuses a name a live workspace holds and takes one only a closed workspace held", async () => {
  const { fake, workspaces, settled, names } = await started([{}]);
  await workspaces.create(1, "two");
  await settled();
  await assert.rejects(workspaces.rename(1, "1"), /A workspace named "1" exists/);
  fake.local.set(WORKSPACES_STORAGE_KEY, { v: 1, workspaces: [...read_registry(fake.local.get(WORKSPACES_STORAGE_KEY)), { id: "gone", name: "old" }] });
  assert.equal(await workspaces.rename(1, "old"), "two");
  assert.deepEqual(names(), ["1", "old"]);
});

test("rename and reorder act on the workspace they are told to, and refuse an unknown name", async () => {
  const { fake, workspaces, settled, names } = await started([{}]);
  await workspaces.create(1, "two");
  await settled();
  assert.equal(await workspaces.rename(1, "first", "1"), "1", "the shown workspace is two, and the call renamed workspace 1");
  assert.deepEqual(names(), ["first", "two"]);
  await assert.rejects(workspaces.rename(1, "x", "nope"), /No workspace named "nope"/);
  const before = registry_of(fake).map((entry) => [entry.name, entry.num]);
  await workspaces.reorder(1, { kind: "set", number: 7 }, "first");
  const after = Object.fromEntries(registry_of(fake).map((entry) => [entry.name, entry.num]));
  assert.equal(after.first, 7, `took the number from ${JSON.stringify(before)}`);
  await assert.rejects(workspaces.reorder(1, { kind: "set", number: 7 }, "nope"), /No workspace named "nope"/);
});

// The validator fills an omitted optional string with "", so that is what a plain `workspace.rename Office` carries.
test("an empty or padded workspace target acts on the shown workspace or the named one", async () => {
  const { fake, workspaces, settled, names } = await started([{}]);
  await workspaces.create(1, "two");
  await settled();
  assert.equal(await workspaces.rename(1, "second", ""), "two");
  assert.deepEqual(names(), ["1", "second"]);
  await workspaces.reorder(1, { kind: "set", number: 9 }, "");
  assert.equal(registry_of(fake).find((entry) => entry.name === "second")!.num, 9);
  assert.equal(await workspaces.rename(1, "first", "  1 "), "1");
  assert.deepEqual(names(), ["first", "second"]);
});

test("a named target needs no shown workspace, and an omitted one still does", async () => {
  const registry = [{ id: "a", name: "a", num: 1 }];
  const { fake, workspaces } = await started([{ window_id: 2, value: "a" }, {}], { windows: [{ id: 1, incognito: false }, { id: 2, incognito: false, value: "a" }], registry });
  await assert.rejects(workspaces.rename(1, "x"), /no workspaces/);
  await assert.rejects(workspaces.reorder(1, { kind: "set", number: 4 }), /no workspaces/);
  assert.equal(await workspaces.rename(1, "b", "a"), "a");
  await workspaces.reorder(1, { kind: "set", number: 4 }, "b");
  assert.deepEqual(numbers_of(fake), [["b", 4]]);
});

test("a number for a target that no window holds keeps its numeric name in step and drops no other workspace", async () => {
  const registry = [{ id: "a", name: "a", num: 1 }, { id: "b", name: "2", num: 2 }, { id: "t", name: "3", num: 3 }];
  const { fake, workspaces } = await started([{ value: "a" }, { value: "b", hidden: true }], { windows: [{ id: 1, incognito: false, value: "a" }], registry });
  await workspaces.reorder(1, { kind: "set", number: 2 }, "3");
  assert.deepEqual(registry_of(fake).map((entry) => [entry.id, entry.name, entry.num]), [["a", "a", 1], ["b", "3", 3], ["t", "2", 2]]);
});

test("a tab dragged in from another window joins the shown workspace", async () => {
  const { fake, workspaces, settled, id_of } = await started([{}], { windows: [{ id: 1, incognito: false }, { id: 2, incognito: false }] });
  await workspaces.create(1, "two");
  await settled();
  const dragged = fake.open({ window_id: 2, value: "other" });
  fake.state.find((tab) => tab.id === dragged)!.window_id = 1;
  await workspaces.attached(dragged, 1);
  await settled();
  assert.equal(fake.value_of(dragged), id_of("two"));
  assert.equal(fake.state.find((tab) => tab.id === dragged)!.hidden, false);
});

test("a burst of activations queues one reconcile per window, not one per event", async () => {
  const { fake, workspaces, settled } = await started([{}, {}, {}]);
  await workspaces.create(1, "two");
  await settled();
  await workspaces.switch_to(1, "1");
  await settled();
  const reads_before = fake.reads;
  for (let press = 0; press < 40; press += 1) fake.activate(press % 2 === 0 ? 2 : 3);
  await settled();
  assert.ok(fake.reads - reads_before <= 6, `${fake.reads - reads_before} tab reads for 40 activations`);
  assert_invariant(fake);
});

test("a pinned tab loses its workspace, so after an unpin it joins the workspace shown", async () => {
  const { fake, workspaces, settled, id_of } = await started([{}, {}]);
  await workspaces.create(1, "two");
  await settled();
  await workspaces.switch_to(1, "1");
  await settled();
  const pinned = fake.state.find((tab) => tab.id === 2)!;
  pinned.pinned = true;
  await settled();
  assert.equal(pinned.value, undefined);
  await workspaces.switch_to(1, "two");
  pinned.pinned = false;
  fake.activate(fake.state.find((tab) => tab.active)!.id);
  await settled();
  assert.equal(pinned.value, id_of("two"));
  assert.equal(pinned.hidden, false);
});

test("a tab whose restored value arrives during the reconcile is hidden in that same reconcile", async () => {
  const { fake, workspaces, settled, id_of } = await started([{}]);
  await workspaces.create(1, "two");
  await settled();
  const late = fake.open({ reads_before_restore: 1, value: id_of("1") });
  // The onCreated reconcile is waiting, so this call joins it and only one reconcile runs.
  await workspaces.reconcile(1);
  assert.equal(fake.state.find((tab) => tab.id === late)!.hidden, true);
});

test("default numbers skip only names an open tab holds, so a new window's first workspace is 1 again", async () => {
  const { fake, workspaces, settled, names } = await started([{}]);
  fake.local.set(WORKSPACES_STORAGE_KEY, { v: 1, workspaces: [{ id: "closed1", name: "1" }, { id: "closed2", name: "2" }, { id: "closed3", name: "keep" }] });
  await workspaces.create(1, "");
  await settled();
  assert.deepEqual(names(), ["keep", "1", "2"]);
});

test("closing a window keeps its workspace names", async () => {
  const { fake, workspaces, settled, names } = await started([{}], { windows: [{ id: 1, incognito: false }, { id: 2, incognito: false }] });
  await workspaces.create(1, "two");
  await settled();
  await fake.close_window(1);
  await settled();
  assert.deepEqual(names(), ["1", "two"]);
});

test("a workspace whose last tab here closes keeps its name while another window holds it", async () => {
  const { fake, workspaces, settled, names, id_of } = await started([{}], { windows: [{ id: 1, incognito: false }, { id: 2, incognito: false }] });
  await workspaces.create(1, "two");
  await settled();
  fake.open({ window_id: 2, value: id_of("two") });
  fake.remove(fake.state.find((tab) => tab.window_id === 1 && tab.active)!.id);
  await settled();
  assert.deepEqual(names(), ["1", "two"]);
});

test("two windows that ask for one new name at once get one workspace of that name", async () => {
  const { workspaces, settled, names } = await started([{}, { window_id: 2 }], { windows: [{ id: 1, incognito: false }, { id: 2, incognito: false }] });
  const results = await Promise.allSettled([workspaces.create(1, "x"), workspaces.create(2, "x")]);
  await settled();
  assert.deepEqual(results.map((result) => result.status).sort(), ["fulfilled", "rejected"]);
  assert.equal(names().filter((name) => name === "x").length, 1);
});

test("an activation during an event reconcile's hide gets a reconcile of its own", async () => {
  const { fake, workspaces, settled, id_of } = await started([{}, {}]);
  await workspaces.create(1, "two");
  await settled();
  const two_tab = fake.state.find((tab) => tab.active)!.id;
  await workspaces.switch_to(1, "1");
  await settled();
  // A tab of "two" shows, so the next event reconcile hides it, and the user activates it while that hide runs.
  fake.state.find((tab) => tab.id === two_tab)!.hidden = false;
  fake.before_hide = () => fake.activate(two_tab);
  fake.open();
  // No settled(): its own reconciles would heal what a lost activation turn leaves.
  for (let turn = 0; turn < 400; turn += 1) await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(fake.window_values.get(1), id_of("two"));
  assert_invariant(fake);
});

const numbers = async (workspaces: ReturnType<typeof create_workspaces>, window_id: number) => (await workspaces.rows(window_id)).map((row) => [row.num, row.name]);

test("numbers stay with their workspaces, and a close leaves a gap", async () => {
  const { workspaces, settled } = await started([{}]);
  await workspaces.create(1, "b");
  await workspaces.create(1, "a");
  await settled();
  assert.deepEqual(await numbers(workspaces, 1), [[1, "1"], [2, "b"], [3, "a"]]);
  await workspaces.close(1, "1");
  await settled();
  assert.deepEqual(await numbers(workspaces, 1), [[2, "b"], [3, "a"]]);
});

test("a window with no workspaces lists none, and a private asker gets nothing", async () => {
  const { workspaces } = await started([{}]);
  assert.deepEqual(await workspaces.rows(1), []);
  assert.deepEqual(await workspaces.rows(undefined), []);
});

test("close ends the shown workspace: the window shows the one used last first, and its tabs close", async () => {
  const { fake, workspaces, settled, id_of } = await started([{}, {}]);
  await workspaces.create(1, "two");
  await settled();
  const two_tab = fake.state.find((tab) => tab.active)!.id;
  assert.equal(await workspaces.close(1, ""), "two");
  await settled();
  assert.equal(fake.state.some((tab) => tab.id === two_tab), false);
  assert.deepEqual(fake.batches, [[two_tab]], "the close is one batch for u");
  assert.equal(fake.window_values.get(1), id_of("1"));
  assert.deepEqual(fake.state.filter((tab) => tab.hidden), []);
  assert.equal(id_of("two"), undefined);
});

test("close by name takes a hidden workspace and leaves the shown one", async () => {
  const { fake, workspaces, settled, id_of } = await started([{}, {}]);
  await workspaces.create(1, "two");
  await settled();
  const shown = fake.window_values.get(1);
  await workspaces.close(1, "1");
  await settled();
  assert.equal(fake.window_values.get(1), shown);
  assert.equal(id_of("1"), undefined);
  assert_invariant(fake);
});

test("close keeps pinned tabs and refuses the only workspace", async () => {
  const { fake, workspaces, settled } = await started([{ pinned: true }, {}]);
  await workspaces.create(1, "two");
  await settled();
  await workspaces.close(1, "two");
  await settled();
  assert.equal(fake.state.some((tab) => tab.pinned), true);
  await assert.rejects(workspaces.close(1, ""), /only workspace/);
  await assert.rejects(workspaces.close(1, "nope"), /No workspace named/);
});

test("close_others keeps the shown workspace and closes every other one of the window as one batch, beside pinned tabs and other windows", async () => {
  const { fake, workspaces, names, id_of } = await two_windows();
  await workspaces.create(1, "own");
  await workspaces.create(1, "kept");
  const pinned = fake.open({ window_id: 2, pinned: true });
  await settle_all(workspaces);
  const other_ids = fake.state.filter((tab) => tab.window_id === 2 && !tab.pinned && tab.value !== id_of("docs")).map((tab) => tab.id);
  assert.equal(other_ids.length, 5, "the four mail tabs and the one of workspace 1");
  const window_1 = fake.state.filter((tab) => tab.window_id === 1).map((tab) => tab.id);
  assert.equal(await workspaces.close_others(2, ""), "docs");
  await settle_all(workspaces);
  assert.deepEqual(fake.batches.map((batch) => batch.toSorted()), [other_ids.toSorted()], "one batch, so one u reopens every workspace");
  assert.deepEqual(fake.state.filter((tab) => tab.window_id === 2).map((tab) => tab.value ?? "pinned").toSorted(), [id_of("docs"), "pinned"].toSorted());
  assert.ok(fake.state.some((tab) => tab.id === pinned));
  assert.deepEqual(fake.state.filter((tab) => tab.window_id === 1).map((tab) => tab.id), window_1, "another window keeps its workspaces");
  assert.deepEqual(names().sort(), ["4", "docs", "kept", "own"], "4 holds the old tabs of window 1");
  assert_invariant(fake, 2);
});

test("close_others with a name shows that workspace first, then closes the shown one with the rest", async () => {
  const { fake, workspaces, id_of } = await two_windows();
  const mail_tabs = fake.state.filter((tab) => tab.value === id_of("mail")).map((tab) => tab.id);
  assert.equal(await workspaces.close_others(2, "mail"), "mail");
  await settle_all(workspaces);
  assert.equal(fake.window_values.get(2), id_of("mail"));
  assert.deepEqual(fake.state.filter((tab) => tab.window_id === 2).map((tab) => tab.id).toSorted(), mail_tabs.toSorted());
  assert.equal(fake.batches.length, 1);
  assert_invariant(fake, 2);
});

test("close_others refuses the only workspace, an unknown name and a workspace another window holds, and closes nothing", async () => {
  const { fake, workspaces } = await two_windows();
  const before = fake.state.length;
  await assert.rejects(workspaces.close_others(2, "nope"), /No workspace named "nope"/);
  await workspaces.create(1, "own");
  await settle_all(workspaces);
  await assert.rejects(workspaces.close_others(2, "own"), /Workspace "own" is not in this window/);
  const alone = await started([{}, {}]);
  await alone.workspaces.create(1, "two");
  await alone.workspaces.close(1, "1");
  await alone.settled();
  await assert.rejects(alone.workspaces.close_others(1, ""), /"two" is the only workspace in this window/);
  assert.equal(fake.state.length, before + 1, "only the tab that own started");
  assert.deepEqual(alone.fake.batches.length, 1, "only the close before");
});

test("close_others leaves a lazy untagged tab of the shown workspace it closes, and says so, and reports a tab that stayed open", async () => {
  const { fake, workspaces, settled, id_of } = await started([{}, {}]);
  await workspaces.create(1, "two");
  await settled();
  const lazy = fake.open({ discarded: true });
  await assert.rejects(workspaces.close_others(1, "1"), /1 unloaded tab stayed open/);
  await settled();
  assert.ok(fake.state.some((tab) => tab.id === lazy));
  assert.equal(fake.window_values.get(1), id_of("1"));
  await workspaces.create(1, "three");
  await settled();
  const stuck = fake.state.find((tab) => tab.active)!.id;
  fake.refused_removes.add(stuck);
  await assert.rejects(workspaces.close_others(1, "1"), /1 tab of other workspaces stayed open/);
});

test("plan_close shows another workspace first only for the shown one", () => {
  const tab = (id: number, workspace: string, last_accessed: number): WorkspaceTab => ({ id, active: false, pinned: false, hidden: false, discarded: false, last_accessed, group_id: -1, workspace, closing: false });
  const tabs = [tab(1, "a", 5), tab(2, "b", 9), tab(3, "c", 7)];
  assert.deepEqual(plan_close("a", "a", tabs), { close: [1], show_first: "b" });
  assert.deepEqual(plan_close("c", "a", tabs), { close: [3], show_first: undefined });
  assert.equal(plan_close("a", "a", [tab(1, "a", 1)]), undefined);
});

test("plan_close_others takes every other workspace's tabs but pinned and closing ones, and shows a hidden kept one first", () => {
  const tab = (id: number, workspace: string | undefined, extra: Partial<WorkspaceTab> = {}): WorkspaceTab => ({ id, active: false, pinned: false, hidden: false, discarded: false, last_accessed: id, group_id: -1, workspace, closing: false, ...extra });
  const tabs = [tab(1, "a"), tab(2, "b"), tab(3, "c"), tab(4, "b", { closing: true }), tab(5, undefined, { pinned: true }), tab(6, undefined)];
  assert.deepEqual(plan_close_others("a", "a", tabs), { close: [2, 3], show_first: undefined });
  assert.deepEqual(plan_close_others("c", "a", tabs), { close: [1, 2], show_first: "c" });
  assert.equal(plan_close_others("a", "a", [tab(1, "a"), tab(2, "b", { closing: true })]), undefined);
  assert.deepEqual(plan_close_others("b", "a", [tab(1, undefined, { pinned: true }), tab(2, "b")]), { close: [], show_first: "b" }, "a shown workspace of pinned tabs only still lets b show");
});

test("open takes the earlier row of two equal matches of the same length", async () => {
  const { fake, workspaces, settled, id_of } = await started([{}]);
  await workspaces.create(1, "ab1");
  await workspaces.create(1, "ab2");
  await settled();
  await workspaces.open(1, "ab");
  await settled();
  assert.equal(fake.window_values.get(1), id_of("ab1"));
});

test("open switches to the best match, and creates only when nothing matches", async () => {
  const { fake, workspaces, settled, names, id_of } = await started([{}, {}]);
  await workspaces.create(1, "Work Day");
  await settled();
  await workspaces.open(1, "1");
  await settled();
  assert.equal(fake.window_values.get(1), id_of("1"));
  await workspaces.open(1, "work day");
  await settled();
  assert.equal(fake.window_values.get(1), id_of("Work Day"));
  assert.deepEqual(names(), ["1", "Work Day"]);
  await workspaces.open(1, "wor");
  await settled();
  assert.deepEqual(names(), ["1", "Work Day"]);
  assert.equal(fake.window_values.get(1), id_of("Work Day"));
  await workspaces.open(1, "fresh");
  await settled();
  assert.deepEqual(names(), ["1", "Work Day", "fresh"]);
  await workspaces.create(1, "Work Night");
  await settled();
  await workspaces.open(1, "work");
  await settled();
  assert.equal(fake.window_values.get(1), id_of("Work Day"), "an equal score opens the row the list shows first, the shorter name");
  await workspaces.create(1, "wor");
  await settled();
  assert.deepEqual(names(), ["1", "Work Day", "fresh", "Work Night", "wor"]);
  await workspaces.open(1, "Work Day");
  await settled();
  await workspaces.open(1, "wor");
  await settled();
  assert.equal(fake.window_values.get(1), id_of("wor"), "an exact name wins over longer names it starts");
  await workspaces.open(1, "2");
  await settled();
  assert.equal(fake.window_values.get(1), id_of("Work Day"), "a typed number picks the workspace that holds it");
  assert_invariant(fake);
});

test("open takes the exact name even when another workspace holds that name as its number", async () => {
  const { fake, workspaces, settled, id_of } = await started([{}]);
  await workspaces.create(1, "2");
  await settled();
  const [one, two] = registry_of(fake);
  fake.local.set(WORKSPACES_STORAGE_KEY, { v: 1, workspaces: [{ ...one, name: "1", num: 2 }, { ...two, name: "2", num: 1 }] });
  assert.deepEqual((await workspaces.rows(1)).map((row) => [row.num, row.name]), [[1, "2"], [2, "1"]]);
  await workspaces.open(1, "2");
  await settled();
  assert.equal(fake.window_values.get(1), id_of("2"));
  await workspaces.open(1, "1");
  await settled();
  assert.equal(fake.window_values.get(1), id_of("1"));
});

test("a window close whose hidden workspace the module moved leaves it alive and hidden in a target that has workspaces, whose own workspace stays", async () => {
  const { fake, workspaces, settled, names, id_of } = await started([{}, { window_id: 2 }], { windows: [{ id: 1, incognito: false }, { id: 2, incognito: false }] });
  await workspaces.create(1, "two");
  await workspaces.create(2, "b");
  await settled();
  const one = id_of("1")!;
  const hidden_one = fake.state.filter((tab) => tab.window_id === 1 && tab.hidden).map((tab) => tab.id);
  assert.equal(hidden_one.length, 1);
  await fake.close_window(1, { move_hidden_to: 2, arrive_shown: hidden_one });
  // No reconcile of window 2 by hand: only the events may start one.
  for (let turn = 0; turn < 400; turn += 1) await new Promise<void>((resolve) => setImmediate(resolve));
  const moved = fake.state.filter((tab) => tab.window_id === 2 && tab.value === one);
  assert.equal(moved.length, 1);
  assert.equal(moved[0]!.hidden, true, "a moved tab that arrived shown is hidden again");
  assert.deepEqual(names(), ["1", "two", "3", "b"]);
  assert.ok(((fake.session.get("desertfox_workspace_seen") ?? {}) as Record<string, string[]>)["2"]!.includes(one), "window 2 holds workspace 1 in the seen set");
  assert.equal(fake.window_values.get(2), id_of("b"));
  assert_invariant(fake, 2);
});

test("a dormant window that receives a closed window's hidden workspace wakes: its own tabs become a workspace, and the moved one can be switched to", async () => {
  const { fake, workspaces, settled, names, id_of } = await started([{}, { window_id: 2, active: true }], { windows: [{ id: 1, incognito: false }, { id: 2, incognito: false }] });
  await workspaces.create(1, "two");
  await settled();
  const one = id_of("1")!;
  await fake.close_window(1, { move_hidden_to: 2 });
  for (let turn = 0; turn < 400; turn += 1) await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(names(), ["1", "two", "2"]);
  assert.equal(fake.window_values.get(2), id_of("2"));
  const own = fake.state.find((tab) => tab.id === 2)!;
  assert.equal(own.value, id_of("2"));
  const moved = fake.state.filter((tab) => tab.window_id === 2 && tab.value === one);
  assert.equal(moved.length, 1, "the moved tab keeps its workspace");
  assert.equal(moved[0]!.hidden, true);
  assert_invariant(fake, 2);
  await workspaces.switch_to(2, "1");
  for (let turn = 0; turn < 400; turn += 1) await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(fake.window_values.get(2), one);
  assert.equal(moved[0]!.hidden, false);
  assert.equal(own.hidden, true);
});

test("a private window that holds hidden tagged tabs stays dormant and keeps their values", async () => {
  const { fake, workspaces, names } = await started([{ window_id: 2 }, { window_id: 2, hidden: true, value: "moved" }], { windows: [{ id: 1, incognito: false }, { id: 2, incognito: true }] });
  await workspaces.reconcile_after_close();
  await workspaces.reconcile(2);
  assert.equal(fake.window_values.get(2), undefined);
  assert.equal(fake.value_of(1), undefined);
  assert.equal(fake.value_of(2), "moved");
  assert.deepEqual(names(), []);
});

test("a dormant window whose hidden tabs carry no workspace stays dormant", async () => {
  const { fake, workspaces, names } = await started([{}, { hidden: true }]);
  await workspaces.reconcile_after_close();
  assert.equal(fake.window_values.get(1), undefined);
  assert.equal(fake.value_of(1), undefined);
  assert.deepEqual(names(), []);
});

test("a dormant window wakes only after a window close, never on its own tab events", async () => {
  const { fake, workspaces, names } = await started([{}, { hidden: true }]);
  // The tag arrives after the start, so no start wake sees it.
  fake.state[1]!.value = "moved";
  fake.open();
  fake.activate(1);
  await workspaces.reconcile(1);
  assert.equal(fake.window_values.get(1), undefined);
  assert.deepEqual(names(), []);
  await workspaces.reconcile_after_close();
  assert.notEqual(fake.window_values.get(1), undefined);
  // The moved id had no entry here, so it gets the next number.
  assert.deepEqual(names(), ["1", "2"]);
});

test("a dormant window whose moved tabs all arrived shown wakes on the workspace they carry, which nothing else holds, and keeps them shown", async () => {
  const { fake, workspaces, settled, id_of } = await started([{}, { window_id: 2, active: true }], { windows: [{ id: 1, incognito: false }, { id: 2, incognito: false }] });
  await workspaces.create(1, "two");
  await settled();
  const one = id_of("1")!;
  const hidden_one = fake.state.filter((tab) => tab.window_id === 1 && tab.hidden).map((tab) => tab.id);
  await fake.close_window(1, { move_hidden_to: 2, arrive_shown: hidden_one });
  for (let turn = 0; turn < 400; turn += 1) await new Promise<void>((resolve) => setImmediate(resolve));
  const moved = fake.state.filter((tab) => tab.window_id === 2 && tab.value === one);
  assert.equal(moved.length, 2, "the moved tab and the window's own");
  assert.equal(moved.find((tab) => tab.id !== 2)!.hidden, false);
  assert.equal(fake.window_values.get(2), one);
  assert.equal(fake.value_of(2), one, "the window's own tab joins it");
  assert.equal(id_of("2"), undefined);
  assert_invariant(fake, 2);
});

test("a wake leaves a discarded untagged tab untagged, for its restored value", async () => {
  const { fake, workspaces } = await started([{}, { discarded: true }, { hidden: true, value: "moved" }]);
  await workspaces.reconcile_after_close();
  const woken = fake.window_values.get(1)!;
  assert.equal(fake.value_of(1), woken);
  assert.equal(fake.value_of(2), undefined);
  assert.equal(fake.value_of(3), "moved");
});

test("the first workspace of a window reports the name its old tabs took, and a later one does not", async () => {
  const { workspaces } = await started([{}]);
  assert.deepEqual(await workspaces.create(1, "mail"), { name: "mail", first: "1" });
  assert.deepEqual(await workspaces.create(1, "news"), { name: "news", first: undefined });
});

test("close takes a tab opened since the last reconcile and leaves a lazy untagged tab, whose workspace session restore may still give", async () => {
  const { fake, workspaces, settled, id_of } = await started([{}, {}]);
  await workspaces.create(1, "two");
  await settled();
  const lazy = fake.open({ discarded: true });
  const fresh = fake.open();
  assert.equal(fake.value_of(lazy), undefined);
  // The tab that opened since the last reconcile closes, and the lazy one stays, so the close says so instead of reporting success.
  await assert.rejects(workspaces.close(1, ""), /1 unloaded tab stayed in "two"/);
  await settled();
  assert.equal(fake.state.some((tab) => tab.id === fresh), false);
  assert.equal(fake.state.some((tab) => tab.id === lazy), true);
  assert_invariant(fake);
});

test("close goes on when a tab of the workspace closes while it runs, as Firefox refuses a removal of a tab that is gone", async () => {
  const { fake, workspaces, settled } = await started([{}, {}]);
  await workspaces.create(1, "two");
  await settled();
  const shown = fake.window_values.get(1);
  const extra = fake.open();
  await settled();
  const mine = fake.state.filter((tab) => tab.value === shown).map((tab) => tab.id);
  assert.equal(mine.length, 2);
  fake.before_remove = () => fake.remove(extra);
  await workspaces.close(1, "");
  await settled();
  assert.deepEqual(fake.state.filter((tab) => mine.includes(tab.id)), []);
});

test("close reports a refusal when a tab of the workspace stays open", async () => {
  const { fake, workspaces, settled } = await started([{}, {}]);
  await workspaces.create(1, "two");
  await settled();
  const stuck = fake.open();
  await settled();
  fake.refused_removes.add(stuck);
  await assert.rejects(workspaces.close(1, ""), /1 tab of "two" stayed open/);
});

// Two windows: window 2 shows docs and hides mail and 1. Two tabs of mail share a tab group, and its other two are loose (one opened by the create). Window 1 is dormant.
async function two_windows() {
  const started_with = await started([{}, { window_id: 2, active: true }], { windows: [{ id: 1, incognito: false }, { id: 2, incognito: false }] });
  const { fake, workspaces } = started_with;
  await workspaces.create(2, "mail");
  const mail_tabs = [fake.open({ window_id: 2, group_id: 9 }), fake.open({ window_id: 2, group_id: 9 }), fake.open({ window_id: 2 })];
  await workspaces.create(2, "docs");
  await settle_all(workspaces);
  return { ...started_with, mail_tabs };
}

const settle_all = async (workspaces: ReturnType<typeof create_workspaces>) => {
  for (let round = 0; round < 3; round += 1) await Promise.all([workspaces.reconcile(1), workspaces.reconcile(2)]);
};

const moving_entries = (fake: ReturnType<typeof fake_firefox>["fake"]) => Object.keys((fake.session.get("desertfox_workspace_moving") ?? {}) as object);

test("plan_move moves a group whole when every tab of it moves, and the moving tabs of a shared group go loose, in strip order", () => {
  const tabs = [plain(1, { workspace: "m", group_id: 4 }), plain(2, { workspace: "m", group_id: 4 }), plain(3, { workspace: "m" }), plain(4, { workspace: "m", group_id: 5 }), plain(5, { workspace: "d", group_id: 5 }), plain(6, { workspace: "m", pinned: true })];
  assert.deepEqual(plan_move(new Set(["m"]), tabs), [{ group: 4, tabs: [1, 2], smallest: 1 }, { tab: 3 }, { tab: 4 }]);
});

test("move brings a workspace another window hides: the group moves whole, the tabs keep their workspace, and this window shows it", async () => {
  const { fake, workspaces, names, id_of, mail_tabs } = await two_windows();
  const mail = id_of("mail")!;
  const created = await workspaces.bring(1, "mail");
  await settle_all(workspaces);
  assert.equal(created?.first, "4", "the dormant window's own tabs took a workspace of their own first, named by its number");
  assert.deepEqual((await workspaces.rows(1)).filter((row) => row.here).map((row) => [row.num, row.name]), [[2, "mail"], [4, "4"]], "numbers follow the workspaces, so the old tabs hold the next free one");
  assert.ok(fake.log.includes("move group 9 to 1") && fake.log.includes(`move tab ${mail_tabs[2]} to 1`));
  for (const id of mail_tabs) assert.deepEqual([fake.state.find((tab) => tab.id === id)!.window_id, fake.value_of(id)], [1, mail]);
  assert.equal(fake.window_values.get(1), mail);
  assert.equal(fake.value_of(1), id_of("4"));
  assert.equal(fake.state.find((tab) => tab.id === 1)!.hidden, true);
  assert.equal(fake.window_values.get(2), id_of("docs"));
  assert.deepEqual(names().sort(), ["1", "4", "docs", "mail"]);
  assert.deepEqual(moving_entries(fake), [], "every attach took its entry");
  assert_invariant(fake, 1);
  assert_invariant(fake, 2);
});

test("move and switch of a workspace another window shows are refused and make no focus call, and the picker moves a hidden one", async () => {
  const { fake, workspaces, id_of, mail_tabs } = await two_windows();
  await assert.rejects(workspaces.bring(1, "docs"), /Workspace docs is shown in another window/);
  await assert.rejects(workspaces.open(1, "DOCS"), /Workspace docs is shown in another window/);
  await assert.rejects(workspaces.open(1, "doc"), /Workspace docs is shown in another window/);
  assert.deepEqual(fake.log.filter((line) => line.startsWith("focus") || line.startsWith("move")), []);
  await workspaces.open(1, "mail");
  await settle_all(workspaces);
  assert.equal(fake.state.find((tab) => tab.id === mail_tabs[0])!.window_id, 1);
  assert.equal(fake.window_values.get(1), id_of("mail"));
  await assert.rejects(workspaces.bring(1, "nope"), /No workspace named "nope"/);
});

test("the listing is every workspace by number, saying which one is shown in another window", async () => {
  const { workspaces } = await two_windows();
  const rows = async () => (await workspaces.listing(1)).map((row) => `${row.tag} ${row.name}: ${/^(shown in|in) another window/.exec(row.description)?.[0] ?? ""}${row.muted ? " (muted)" : ""}`);
  assert.deepEqual(await rows(), ["#1 1: in another window", "#2 mail: in another window", "#3 docs: shown in another window (muted)"]);
  await workspaces.bring(1, "mail");
  assert.deepEqual(await rows(), ["#1 1: in another window", "#2 mail: ", "#3 docs: shown in another window (muted)", "#4 4: "]);
});

test("move_out before a close sends the hidden workspaces to the window focused last, which hides them again in the same turn and keeps its own", async () => {
  const { fake, workspaces, id_of, mail_tabs } = await two_windows();
  await workspaces.create(1, "own");
  await settle_all(workspaces);
  fake.recent = [1, 2];
  await workspaces.move_out(2);
  // No settle: the hide belongs to the move's own turn, so the tabs are never left shown.
  const moved = fake.state.filter((tab) => tab.window_id === 1 && (tab.value === id_of("mail") || tab.value === id_of("1")));
  assert.equal(moved.length, 5, "the four mail tabs and the one of workspace 1");
  assert.ok(moved.every((tab) => tab.hidden));
  assert.equal(fake.window_values.get(1), id_of("own"));
  await settle_all(workspaces);
  assert.ok(mail_tabs.every((id) => fake.value_of(id) === id_of("mail")), "the attach events kept the moved tabs' workspace");
  assert.deepEqual(moving_entries(fake), []);
  assert.equal(fake.state.filter((tab) => tab.window_id === 2).length, 1, "only the shown workspace stays to close");
  assert_invariant(fake, 1);
});

test("move_out to a named window sends the hidden workspaces there, not to the window focused last, which may be closing too", async () => {
  const windows = [1, 2, 3].map((id) => ({ id, incognito: false }));
  const { fake, workspaces, id_of } = await started([{}, { window_id: 2, active: true }, { window_id: 3, active: true }], { windows });
  await workspaces.create(3, "shown");
  await settle_all(workspaces);
  const hidden_tab = fake.state.find((tab) => tab.window_id === 3 && tab.hidden)!.id;
  fake.recent = [2, 1];
  await workspaces.move_out(3, 1);
  assert.equal(fake.state.find((tab) => tab.id === hidden_tab)!.window_id, 1);
  assert.equal(fake.value_of(hidden_tab), id_of("1"), "it keeps its workspace");
  assert.equal(fake.state.filter((tab) => tab.window_id === 2).length, 1, "the window focused last got nothing");
});

test("move_out into a dormant window wakes it once, and the module's close move after it finds nothing left", async () => {
  const { fake, workspaces, names, id_of, mail_tabs } = await two_windows();
  await workspaces.move_out(2);
  assert.equal(fake.window_values.get(1), id_of("4"), "the dormant window's own tabs became workspace 4");
  for (const id of mail_tabs) assert.deepEqual([fake.state.find((tab) => tab.id === id)!.window_id, fake.state.find((tab) => tab.id === id)!.hidden], [1, true]);
  const before = fake.state.length;
  await fake.close_window(2, { move_hidden_to: 1 });
  for (let turn = 0; turn < 400; turn += 1) await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(fake.state.length, before - 1, "the module moved nothing more: only the docs tab closed");
  assert.deepEqual(names().sort(), ["1", "4", "docs", "mail"]);
  assert.equal(fake.window_values.get(1), id_of("4"), "no second wake");
  assert_invariant(fake, 1);
});

test("move_out from a window with no workspaces, from a private window or with no other window moves nothing", async () => {
  const { fake, workspaces } = await started([{}, { window_id: 3, active: true }], { windows: [{ id: 1, incognito: false }, { id: 3, incognito: true }] });
  await workspaces.move_out(1);
  await workspaces.move_out(3);
  await workspaces.create(1, "x");
  await workspaces.move_out(1);
  assert.ok(!fake.log.some((line) => line.startsWith("move")));
  await assert.rejects(workspaces.bring(3, "x"), /not available in private windows/);
});

test("a move survives a background restart: the new background keeps the moved tabs in their workspace and drops the entries", async () => {
  const { fake, deps } = fake_firefox([{}, { window_id: 2, active: true }], { windows: [{ id: 1, incognito: false }, { id: 2, incognito: false }] });
  const old_background = create_workspaces(deps);
  await old_background.create(1, "own");
  await old_background.create(2, "mail");
  const mail_tabs = [fake.open({ window_id: 2 }), fake.open({ window_id: 2 })];
  await old_background.create(2, "docs");
  for (const window_id of [1, 2]) await old_background.reconcile(window_id);
  const mail = read_registry(fake.local.get(WORKSPACES_STORAGE_KEY)).find((entry) => entry.name === "mail")!.id;
  // The old background dies after the first tab moved: its move never goes on, and the attach event went to it.
  let moves = 0;
  fake.before_move = () => (moves++ === 0 ? undefined : new Promise<void>(() => {}));
  void old_background.bring(1, "mail");
  for (let turn = 0; turn < 200 && moves < 2; turn += 1) await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(moving_entries(fake).length, 3, "the two opened mail tabs and the one the create opened");
  fake.before_move = undefined;
  const new_background = create_workspaces(deps);
  await wire_workspace_events(fake.events, new_background);
  for (let round = 0; round < 3; round += 1) for (const window_id of [1, 2]) await new_background.reconcile(window_id);
  const in_mail = fake.state.filter((tab) => tab.value === mail);
  assert.equal(in_mail.length, 3, "no tab joined another workspace");
  assert.ok(mail_tabs.every((id) => fake.value_of(id) === mail));
  assert.deepEqual(
    in_mail.map((tab) => [tab.window_id, tab.hidden]),
    [
      [2, true],
      [2, true],
      [1, true],
    ],
    "the moved tab hides in window 1, the others stay hidden in window 2",
  );
  assert.deepEqual(moving_entries(fake), []);
  assert_invariant(fake, 1);
  assert_invariant(fake, 2);
  // The workspace now has a tab in each window. A move from window 1 shows the half that is there.
  await new_background.bring(1, "mail");
  assert.equal(fake.window_values.get(1), mail);
});

test("a move that runs while the start still reconciles keeps its tabs' workspace, although the start then drops the entries it found", async () => {
  const { fake, deps } = fake_firefox([{}, { window_id: 2, active: true }, { window_id: 3, active: true }], { windows: [1, 2, 3].map((id) => ({ id, incognito: false })) });
  const old_background = create_workspaces(deps);
  await old_background.create(1, "own");
  await old_background.create(2, "mail");
  const mail_tabs = [fake.open({ window_id: 2 }), fake.open({ window_id: 2 })];
  await old_background.create(2, "docs");
  for (const window_id of [1, 2, 3]) await old_background.reconcile(window_id);
  const mail = read_registry(fake.local.get(WORKSPACES_STORAGE_KEY)).find((entry) => entry.name === "mail")!.id;
  // An entry of a move the old background never finished, for a tab that is gone.
  fake.session.set("desertfox_workspace_moving", { 999: mail });
  const held_gate = () => {
    let open = () => {};
    const closed = new Promise<void>((resolve) => (open = resolve));
    return { closed, open };
  };
  const [start_gate, move_gate] = [held_gate(), held_gate()];
  const window_of = deps.window_of;
  deps.window_of = async (window_id) => {
    if (window_id === 3) await start_gate.closed;
    return window_of(window_id);
  };
  fake.before_move = () => move_gate.closed;
  const new_background = create_workspaces(deps);
  const start = wire_workspace_events(fake.events, new_background);
  await pass_turns(200);
  fake.recent = [1];
  const move = new_background.move_out(2);
  await pass_turns(200);
  assert.ok(moving_entries(fake).length > 1, "the move stored its entries while the start waits on window 3");
  start_gate.open();
  await start;
  assert.ok(!moving_entries(fake).includes("999"), "the start dropped the entry it found");
  move_gate.open();
  await move;
  await settle_all(new_background);
  for (const id of mail_tabs) assert.deepEqual([fake.state.find((tab) => tab.id === id)!.window_id, fake.value_of(id)], [1, mail]);
  assert.deepEqual(moving_entries(fake), []);
  assert_invariant(fake, 1);
});

test("a move racing reconciles in both windows ends with both windows whole", async () => {
  const { fake, workspaces, id_of, mail_tabs } = await two_windows();
  let fired = false;
  fake.before_move = () => {
    if (fired) return;
    fired = true;
    // Mid-move: a tab opens in the target, and the user selects the shown tab of the source again, which queues a reconcile each.
    fake.open({ window_id: 1 });
    fake.activate(fake.state.find((tab) => tab.window_id === 2 && tab.active)!.id);
  };
  await workspaces.bring(1, "mail");
  await settle_all(workspaces);
  assert.ok(mail_tabs.every((id) => fake.state.find((tab) => tab.id === id)!.window_id === 1 && fake.value_of(id) === id_of("mail")));
  assert.equal(fake.window_values.get(2), id_of("docs"));
  assert_invariant(fake, 1);
  assert_invariant(fake, 2);
});

async function within_2s<T>(work: Promise<T>, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(what)), 2000)))]);
  } finally {
    clearTimeout(timer);
  }
}

const pass_turns = async (count: number) => {
  for (let turn = 0; turn < count; turn += 1) await new Promise<void>((resolve) => setImmediate(resolve));
};

// The gate holds one window's turn while both moves queue up. Source turn first deadlocks behind window 1's gate, and own turn first
// behind window 2's, so either order but a common one fails.
for (const gated_window of [1, 2]) {
  test(`two moves in opposite directions at once both finish, because both take the window turns in one order (window ${gated_window} busy)`, async () => {
    const { fake, deps, workspaces, id_of } = await two_windows();
    await workspaces.create(1, "own");
    await workspaces.create(1, "shown_here");
    await settle_all(workspaces);
    let open_gate = () => {};
    const gate = new Promise<void>((resolve) => (open_gate = resolve));
    const tabs_of = deps.tabs_of;
    let gated = false;
    deps.tabs_of = async (window_id) => {
      if (window_id === gated_window && !gated) {
        gated = true;
        await gate;
      }
      return tabs_of(window_id);
    };
    const held = workspaces.reconcile(gated_window);
    await pass_turns(20);
    assert.ok(gated);
    const first = workspaces.bring(2, "own");
    await pass_turns(100);
    const second = workspaces.bring(1, "mail");
    await pass_turns(100);
    open_gate();
    await within_2s(Promise.all([held, first, second]), "the moves wait on each other");
    await settle_all(workspaces);
    assert.equal(fake.window_values.get(1), id_of("mail"));
    assert.equal(fake.window_values.get(2), id_of("own"));
    assert_invariant(fake, 1);
    assert_invariant(fake, 2);
  });
}

test("a source window that closes mid-move loses no tab: the module moves the rest, the moved ones stay in the workspace", async () => {
  const { fake, workspaces, id_of } = await two_windows();
  const mail = id_of("mail")!;
  const mail_count = fake.state.filter((tab) => tab.value === mail).length;
  let closing: Promise<void> | undefined;
  fake.before_move = () => {
    if (closing || !fake.state.some((tab) => tab.window_id === 1 && tab.value === mail)) return;
    closing = fake.close_window(2, { move_hidden_to: 1 });
  };
  await workspaces.bring(1, "mail");
  await closing;
  for (let turn = 0; turn < 400; turn += 1) await new Promise<void>((resolve) => setImmediate(resolve));
  await workspaces.reconcile(1);
  const in_mail = fake.state.filter((tab) => tab.value === mail);
  assert.equal(in_mail.length, mail_count, `every mail tab is open: ${JSON.stringify(fake.state)}`);
  assert.ok(in_mail.every((tab) => tab.window_id === 1));
  assert.deepEqual(moving_entries(fake), []);
  assert_invariant(fake, 1);
});

test("show_another leaves the shown workspace for the one used last, so closing its tabs ends it and keeps the window", async () => {
  const { fake, workspaces, settled, names, id_of } = await started([{}, { pinned: true }]);
  await workspaces.create(1, "mail");
  await workspaces.create(1, "docs");
  await workspaces.switch_to(1, "mail");
  await settled();
  const closing = fake.state.filter((tab) => tab.value === id_of("mail")).map((tab) => tab.id);
  assert.equal(await workspaces.show_another(1, closing), true);
  for (const id of closing) fake.remove(id);
  await settled();
  assert.deepEqual(names(), ["1", "docs"]);
  assert.equal(fake.window_values.get(1), id_of("docs"), "docs was used last");
  assert_invariant(fake);
});

test("show_another leaves the shown workspace although a pinned tab stays in view, before any tab closes", async () => {
  const { fake, workspaces, settled, id_of } = await started([{ pinned: true }, {}]);
  await workspaces.create(1, "docs");
  await workspaces.create(1, "mail");
  await settled();
  const closing = fake.state.filter((tab) => tab.value === id_of("mail")).map((tab) => tab.id);
  assert.equal(await workspaces.show_another(1, closing), true);
  assert.equal(fake.window_values.get(1), id_of("docs"));
  assert.ok(closing.every((id) => fake.state.find((tab) => tab.id === id)!.hidden));
});

test("show_another is false in a window with one workspace, in a dormant window and in a private one", async () => {
  const { fake, workspaces } = await started([{}, { window_id: 2, active: true }, { hidden: true }], { windows: [{ id: 1, incognito: false }, { id: 2, incognito: true }] });
  assert.equal(await workspaces.show_another(1, [1]), false);
  assert.equal(await workspaces.show_another(2, [2]), false);
  await workspaces.create(1, "mail");
  fake.remove(1);
  await workspaces.reconcile(1);
  const mail_tabs = fake.state.filter((tab) => tab.window_id === 1 && !tab.hidden).map((tab) => tab.id);
  assert.equal(await workspaces.show_another(1, mail_tabs), false, "only mail is left");
});

// A close reads its tabs before a running switch has shown another workspace. A second switch then shows the tabs about to close again.
test("show_another overlapping a switch leaves a shown tab beside the ones that close, whatever the gap", async () => {
  for (const switch_first of [true, false]) {
    for (let gap = 0; gap <= 60; gap += 1) {
      const { fake, workspaces, settled, id_of } = await started([{}]);
      await workspaces.create(1, "docs");
      await workspaces.create(1, "mail");
      fake.open({ value: id_of("docs")! });
      fake.open({ value: id_of("docs")!, hidden: true });
      await settled();
      const closing = fake.state.filter((tab) => tab.value === id_of("mail")).map((tab) => tab.id);
      const calls = [() => workspaces.switch_to(1, "docs"), () => workspaces.show_another(1, closing)];
      const [first, second] = switch_first ? calls : calls.reverse();
      const running = first!();
      await pass_turns(gap);
      await Promise.all([running, second!()]);
      assert.ok(fake.state.some((tab) => !tab.hidden && !closing.includes(tab.id)), `switch first ${switch_first}, gap ${gap}: the close would take the window`);
      for (const id of closing) fake.remove(id);
      await settled();
      assert.equal(fake.window_values.get(1), id_of("docs"), `switch first ${switch_first}, gap ${gap}`);
      assert_invariant(fake);
    }
  }
});

type Answer = "stay" | "leave" | "fail";

// Closes with the last-tab rule over the fake. `took_window` says whether Firefox would have closed a window: the removed tab was its last shown one.
// Firefox shows and selects an `asking` tab and holds its remove until `answer`, whose "fail" is a remove that Firefox refuses.
// With `nested` an answered remove goes on only when every newer question is answered, as in Firefox.
function closing_with_the_rule({ fake, deps, workspaces }: Pick<Awaited<ReturnType<typeof started>>, "fake" | "deps" | "workspaces">, asking: readonly number[] = [], { nested = false } = {}) {
  const state = { took_window: false };
  const questions: Promise<Answer>[] = [];
  const answers = new Map<number, (answer: Answer) => void>();
  const last_tab = create_last_tab({ tabs_of: (window_id) => deps.tabs_of(window_id), show_another: (window_id, closing) => workspaces.show_another(window_id, closing), close_ended: (tab_ids) => workspaces.close_ended(tab_ids) });
  fake.is_closing = last_tab.is_closing;
  const remove = async (id: number) => {
    if (asking.includes(id)) {
      fake.activate(id);
      const question = new Promise<Answer>((resolve) => answers.set(id, resolve));
      const at = questions.push(question);
      const answer = await question;
      if (nested) await Promise.all(questions.slice(at));
      if (answer === "fail") throw new Error("Invalid tab ID");
      if (answer === "stay") return;
    }
    const gone = fake.state.find((tab) => tab.id === id);
    if (!gone) return;
    state.took_window ||= fake.state.every((tab) => tab.id === id || tab.window_id !== gone.window_id || tab.hidden);
    fake.remove(id);
  };
  const close = (tab_ids: number[], window_id = 1) =>
    last_tab.before_close(window_id, tab_ids, async (outcome, fresh_ids) => {
      await pass_turns(1);
      await Promise.all(fresh_ids.map(remove));
      return outcome;
    });
  const asked = async (id: number) => {
    for (let turn = 0; turn < 2000 && !answers.has(id); turn += 1) await pass_turns(1);
    assert.ok(answers.has(id), `tab ${id} never asked`);
  };
  // As the user answers, on the tab itself.
  const answer = async (id: number, choice: Answer, { selected = true } = {}) => {
    await asked(id);
    if (selected && !fake.state.some((tab) => tab.id === id && tab.active)) fake.activate(id);
    answers.get(id)!(choice);
    answers.delete(id);
  };
  return { state, close, asked, answer };
}

// Workspace 1 (tab 1), docs (one tab) and mail (one tab, shown). Tab 1 was used last of the two others. `mail` is the one tab of mail, which asks whether to leave.
async function asking_mail() {
  const run = await started([{}]);
  await run.workspaces.create(1, "docs");
  await run.workspaces.switch_to(1, "1");
  await run.workspaces.create(1, "mail");
  await run.settled();
  const [docs, mail] = [run.id_of("docs")!, run.id_of("mail")!];
  const tab_of = (workspace: string) => run.fake.state.find((tab) => tab.value === workspace)!.id;
  const mail_tab = tab_of(mail);
  return { ...run, docs, mail, docs_tab: tab_of(docs), mail_tab, ...closing_with_the_rule(run, [mail_tab]) };
}

const ended_mail = ({ fake, names, state }: Awaited<ReturnType<typeof asking_mail>>, what: string) => {
  assert.equal(state.took_window, false, what);
  assert.deepEqual(names(), ["1", "docs"], what);
  assert_invariant(fake);
};

const kept_mail = ({ fake, names, mail, mail_tab }: Awaited<ReturnType<typeof asking_mail>>, what: string) => {
  assert.equal(fake.window_values.get(1), mail, what);
  assert.deepEqual([names(), fake.visible()], [["1", "docs", "mail"], [mail_tab]], what);
  assert_invariant(fake);
};

test("a tab that asks whether to leave does not bring its workspace back, Leave keeps the window and Stay shows the workspace again", async () => {
  for (const choice of ["leave", "stay"] as const) {
    const run = await asking_mail();
    const closing = run.close([run.mail_tab]);
    await run.asked(run.mail_tab);
    await run.settled();
    assert.notEqual(run.fake.window_values.get(1), run.mail, "the window stays on the workspace it showed");
    assert.deepEqual(run.fake.visible(), [1, run.mail_tab], "the tab that asks is never hidden");
    assert.deepEqual(run.names(), ["1", "docs", "mail"], "mail keeps its name while its tab is open");
    await run.answer(run.mail_tab, choice);
    assert.equal(await closing, "ends_workspace");
    // Read before any other reconcile: the close itself shows the workspace again.
    if (choice === "stay") kept_mail(run, "stay");
    await run.settled();
    if (choice === "stay") kept_mail(run, "stay, settled");
    else ended_mail(run, "leave");
  }
});

test("a close of a hidden tab that asks whether to leave leaves the shown workspace shown", async () => {
  for (const choice of ["leave", "stay"] as const) {
    const run = await asking_mail();
    await run.workspaces.switch_to(1, "docs");
    const closing = run.close([run.mail_tab]);
    await run.asked(run.mail_tab);
    await run.settled();
    assert.deepEqual([run.fake.window_values.get(1), run.fake.visible()], [run.docs, [run.docs_tab, run.mail_tab]]);
    await run.answer(run.mail_tab, choice);
    assert.equal(await closing, "stays");
    await run.settled();
    if (choice === "stay") kept_mail(run, "stay");
    else ended_mail(run, "leave");
  }
});

test("a switch that overlaps a close whose tab asks leaves another workspace shown until the answer, whatever the gap", async () => {
  for (const to of ["docs", "1", "mail"]) {
    for (const choice of ["leave", "stay"] as const) {
      for (let gap = 0; gap <= 60; gap += 1) {
        const run = await asking_mail();
        const what = `to ${to}, ${choice}, gap ${gap}`;
        const closing = run.close([run.mail_tab]);
        await pass_turns(gap);
        await run.workspaces.switch_to(1, to);
        await run.asked(run.mail_tab);
        await run.settled();
        assert.notEqual(run.fake.window_values.get(1), run.mail, what);
        assert.ok(run.fake.state.some((tab) => !tab.hidden && tab.id !== run.mail_tab), `${what}: Leave would close the window`);
        await run.answer(run.mail_tab, choice);
        await closing;
        await run.settled();
        if (choice === "stay") kept_mail(run, what);
        else ended_mail(run, what);
      }
    }
  }
});

test("a switch that overlaps the answer Stay ends on one workspace, whatever the gap", async () => {
  for (let gap = 0; gap <= 60; gap += 1) {
    const run = await asking_mail();
    const closing = run.close([run.mail_tab]);
    await run.answer(run.mail_tab, "stay");
    await pass_turns(gap);
    await Promise.all([run.workspaces.switch_to(1, "docs"), closing]);
    await run.settled();
    assert.equal(run.fake.window_values.get(1), run.docs, `gap ${gap}`);
    assert.equal(run.fake.value_of(run.mail_tab), run.mail);
    assert_invariant(run.fake);
  }
});

test("Stay after the user left for a third workspace keeps that one shown and hides the kept tab", async () => {
  const run = await asking_mail();
  const closing = run.close([run.mail_tab]);
  await run.asked(run.mail_tab);
  await run.workspaces.switch_to(1, "docs");
  await run.answer(run.mail_tab, "stay", { selected: false });
  await closing;
  assert.deepEqual([run.fake.window_values.get(1), run.fake.visible()], [run.docs, [run.docs_tab]]);
  assert_invariant(run.fake);
});

test("a switch to the workspace whose only tab asks selects that tab and leaves the window's workspace, as wl does", async () => {
  for (const how of ["switch", "last"] as const) {
    const run = await asking_mail();
    const closing = run.close([run.mail_tab]);
    await run.asked(run.mail_tab);
    await run.settled();
    run.fake.activate(1);
    await run.settled();
    run.fake.log.length = 0;
    if (how === "switch") await run.workspaces.switch_to(1, "mail");
    else await run.workspaces.last(1);
    await run.settled();
    assert.deepEqual(run.fake.log, [`activate ${run.mail}`], `${how}: no write, and the window does not go back`);
    assert.ok(run.fake.state.find((tab) => tab.id === run.mail_tab)!.active);
    await run.answer(run.mail_tab, "leave");
    await closing;
    await run.settled();
    ended_mail(run, how);
  }
});

test("a close that fails while its tab asks, or whose switch fails, lets the tab go", async () => {
  for (let gap = 0; gap <= 30; gap += 1) {
    const run = await asking_mail();
    const closing = run.close([run.mail_tab]);
    const refused = assert.rejects(closing, /Invalid tab ID/);
    await run.asked(run.mail_tab);
    await pass_turns(gap);
    await run.answer(run.mail_tab, "fail");
    await refused;
    kept_mail(run, `gap ${gap}`);
  }
  const run = await asking_mail();
  run.deps.write_active = () => Promise.reject(new Error("Invalid window ID"));
  await assert.rejects(run.close([run.mail_tab]), /Invalid window ID/);
  assert.equal(run.fake.is_closing(run.mail_tab), false);
});

test("a workspace.close leaves out the tab that asks and never shows its workspace", async () => {
  const run = await asking_mail();
  const closing = run.close([run.mail_tab]);
  await run.asked(run.mail_tab);
  await run.settled();
  await assert.rejects(run.workspaces.close(1, "mail"), /1 tab of "mail" stayed open/);
  run.fake.activate(1);
  await run.settled();
  // Mail was used last, but its only tab is closing.
  assert.equal(await run.workspaces.close(1, ""), "1");
  await run.settled();
  assert.deepEqual([run.fake.window_values.get(1), run.fake.visible()], [run.docs, [run.docs_tab, run.mail_tab]]);
  await assert.rejects(run.workspaces.close(1, ""), /"docs" is the only workspace/);
  await run.answer(run.mail_tab, "leave");
  await closing;
  await run.settled();
  assert.deepEqual([run.names(), run.state.took_window], [["docs"], false]);
});

test("a switch to a workspace with another tab shows that tab and not the one that asks", async () => {
  const run = await asking_mail();
  const second = run.fake.open({ value: run.mail });
  await run.settled();
  run.fake.activate(run.mail_tab);
  const closing = run.close([run.mail_tab]);
  await run.asked(run.mail_tab);
  await run.workspaces.switch_to(1, "docs");
  await run.workspaces.switch_to(1, "mail");
  assert.ok(run.fake.state.find((tab) => tab.id === second)!.active);
  assert.equal(run.fake.window_values.get(1), run.mail);
  await run.answer(run.mail_tab, "leave");
  await closing;
  await run.settled();
  assert_invariant(run.fake);
});

test("two tabs of two workspaces that ask, answered in any order, never take the window while a third workspace is open", async () => {
  for (const first of ["mail", "docs"] as const) {
    for (const mail_choice of ["leave", "stay"] as const) {
      for (const docs_choice of ["leave", "stay"] as const) {
        const run = await asking_mail();
        const both = closing_with_the_rule(run, [run.mail_tab, run.docs_tab]);
        const closing_mail = both.close([run.mail_tab]);
        await both.asked(run.mail_tab);
        await run.workspaces.switch_to(1, "docs");
        const closing_docs = both.close([run.docs_tab]);
        await both.asked(run.docs_tab);
        await run.settled();
        const what = `${first} first, mail ${mail_choice}, docs ${docs_choice}`;
        assert.equal(run.fake.window_values.get(1), run.fake.value_of(1), what);
        const answers = [async () => (await both.answer(run.mail_tab, mail_choice), await closing_mail), async () => (await both.answer(run.docs_tab, docs_choice), await closing_docs)];
        for (const each of first === "mail" ? answers : answers.reverse()) await each();
        await run.settled();
        assert.equal(both.state.took_window, false, what);
        assert.deepEqual(run.names(), ["1", ...(docs_choice === "stay" ? ["docs"] : []), ...(mail_choice === "stay" ? ["mail"] : [])], what);
        assert_invariant(run.fake);
      }
    }
  }
});

test("a tab kept by the older of two questions is followed only when the newer one is answered", async () => {
  for (const newer_selected of [true, false]) {
    for (const docs_choice of ["leave", "stay"] as const) {
      const run = await asking_mail();
      const both = closing_with_the_rule(run, [run.mail_tab, run.docs_tab], { nested: true });
      const closing_mail = both.close([run.mail_tab]);
      await both.asked(run.mail_tab);
      await run.workspaces.switch_to(1, "docs");
      const closing_docs = both.close([run.docs_tab]);
      await both.asked(run.docs_tab);
      await both.answer(run.mail_tab, "stay");
      await run.settled();
      const what = `docs ${docs_choice}, newer selected ${newer_selected}`;
      assert.equal(run.fake.window_values.get(1), run.fake.value_of(1), `${what}: the older one is not followed yet`);
      await both.answer(run.docs_tab, docs_choice, { selected: newer_selected });
      await Promise.all([closing_mail, closing_docs]);
      await run.settled();
      const shown = !newer_selected ? run.mail : docs_choice === "stay" ? run.docs : run.fake.value_of(1);
      assert.equal(run.fake.window_values.get(1), shown, what);
      assert.deepEqual([run.names().includes("mail"), both.state.took_window], [true, false], what);
      assert_invariant(run.fake);
    }
  }
});

test("a batch whose second tab stays shows its workspace again, by the end of the close", async () => {
  const run = await asking_mail();
  const plain_tab = run.fake.open({ value: run.mail });
  await run.settled();
  const closing = run.close([plain_tab, run.mail_tab]);
  await run.answer(run.mail_tab, "stay");
  assert.equal(await closing, "ends_workspace");
  kept_mail(run, "stay");
});

test("a send beside a tab that asks does not count on it, so the window goes along and the answer says so", async () => {
  for (const choice of ["leave", "stay"] as const) {
    const run = await asking_mail();
    const sent_tab = run.fake.open({ value: run.mail });
    await run.settled();
    const closing = run.close([run.mail_tab]);
    await run.asked(run.mail_tab);
    const sent = await run.workspaces.send(1, [sent_tab], "docs");
    assert.deepEqual([sent.stayed, run.fake.window_values.get(1)], [false, run.docs]);
    assert.ok(run.fake.state.find((tab) => tab.id === sent_tab)!.active);
    await run.answer(run.mail_tab, choice);
    await closing;
    await run.settled();
    if (choice === "leave") ended_mail(run, "leave");
    else kept_mail(run, "stay");
  }
});

test("a send to another window beside a tab that asks shows the workspace used last, and refuses with no other", async () => {
  for (const has_other of [true, false]) {
    const run = await two_windows();
    const { fake, workspaces, id_of } = run;
    if (has_other) await workspaces.create(1, "news");
    else await workspaces.send(1, [1], "news", { starts: true });
    await settle_all(workspaces);
    const news = id_of("news")!;
    const asking = fake.state.find((tab) => tab.value === news)!.id;
    const sent_tab = fake.open({ window_id: 1, value: news });
    await settle_all(workspaces);
    const { state, close, asked, answer } = closing_with_the_rule(run, [asking]);
    const closing = close([asking]);
    await asked(asking);
    const sending = workspaces.send(1, [sent_tab], "mail");
    if (has_other) {
      assert.equal((await sending).stayed, false);
      assert.equal(fake.window_values.get(1), fake.value_of(1));
    } else await assert.rejects(sending, /The window would close with no tab left/);
    await answer(asking, "leave");
    await closing;
    await settle_all(workspaces);
    assert.equal(state.took_window, false);
    assert_invariant(fake, 1);
    assert_invariant(fake, 2);
  }
});

test("a tab that asks in one window changes nothing in another, and both windows keep their rule, whatever the gap", async () => {
  for (const choice of ["leave", "stay"] as const) {
    for (let gap = 0; gap <= 40; gap += 2) {
      const run = await two_windows();
      const { fake, workspaces, id_of } = run;
      await workspaces.create(1, "news");
      await settle_all(workspaces);
      const news_tab = fake.state.find((tab) => tab.value === id_of("news"))!.id;
      const docs_tab = fake.state.find((tab) => tab.value === id_of("docs"))!.id;
      const { state, close, answer, asked } = closing_with_the_rule(run, [news_tab, docs_tab]);
      const here = close([news_tab], 1);
      await pass_turns(gap);
      const there = close([docs_tab], 2);
      await Promise.all([asked(news_tab), asked(docs_tab)]);
      await settle_all(workspaces);
      const what = `${choice}, gap ${gap}`;
      assert.notEqual(fake.window_values.get(1), id_of("news"), what);
      assert.notEqual(fake.window_values.get(2), id_of("docs"), what);
      await answer(news_tab, choice);
      await here;
      assert.equal(fake.window_values.get(1) === id_of("news"), choice === "stay", what);
      assert.notEqual(fake.window_values.get(2), id_of("docs"), `${what}: the other tab still asks`);
      await answer(docs_tab, "leave");
      await there;
      await settle_all(workspaces);
      assert.equal(state.took_window, false, what);
      assert_invariant(fake, 1);
      assert_invariant(fake, 2);
    }
  }
});

test("a tab that asks and goes to another window joins the workspace shown there, whatever the gap", async () => {
  for (const choice of ["leave", "stay"] as const) {
    for (let gap = 0; gap <= 40; gap += 2) {
      const run = await two_windows();
      const { fake, workspaces, id_of } = run;
      await workspaces.create(1, "news");
      await settle_all(workspaces);
      const news_tab = fake.state.find((tab) => tab.value === id_of("news"))!.id;
      const { state, close, answer, asked } = closing_with_the_rule(run, [news_tab]);
      const closing = close([news_tab], 1);
      await asked(news_tab);
      await pass_turns(gap);
      fake.attach(news_tab, 2);
      fake.activate(news_tab);
      await pass_turns(gap);
      await answer(news_tab, choice);
      await closing;
      await settle_all(workspaces);
      const what = `${choice}, gap ${gap}`;
      assert.equal(state.took_window, false, what);
      assert.equal(fake.state.find((tab) => tab.id === news_tab)?.window_id, choice === "stay" ? 2 : undefined, what);
      assert_invariant(fake, 1);
      assert_invariant(fake, 2);
    }
  }
});

test("a kept tab that went to another window is settled there by the end of its close", async () => {
  const run = await two_windows();
  const { fake, workspaces, id_of } = run;
  await workspaces.create(1, "news");
  await settle_all(workspaces);
  const news_tab = fake.state.find((tab) => tab.value === id_of("news"))!.id;
  const { close, answer, asked } = closing_with_the_rule(run, [news_tab]);
  const closing = close([news_tab], 1);
  await asked(news_tab);
  fake.attach(news_tab, 2);
  await settle_all(workspaces);
  // Not the selected tab there, and with the id of a workspace that window hides.
  fake.state.find((tab) => tab.id === news_tab)!.value = id_of("mail")!;
  await answer(news_tab, "stay", { selected: false });
  await closing;
  assert_invariant(fake, 2);
});

test("a pin or a send of a tab that asks takes effect, and Stay ends on one workspace", async () => {
  const pinned = await asking_mail();
  const closing = pinned.close([pinned.mail_tab]);
  await pinned.asked(pinned.mail_tab);
  pinned.fake.state.find((tab) => tab.id === pinned.mail_tab)!.pinned = true;
  await pinned.settled();
  await pinned.answer(pinned.mail_tab, "stay");
  await closing;
  assert.equal(pinned.fake.value_of(pinned.mail_tab), undefined, "a pinned tab is in no workspace");
  assert_invariant(pinned.fake);

  const sent = await asking_mail();
  const other = sent.close([sent.mail_tab]);
  await sent.asked(sent.mail_tab);
  await sent.workspaces.send(1, [sent.mail_tab], "docs");
  await sent.settled();
  assert.ok(!sent.fake.state.find((tab) => tab.id === sent.mail_tab)!.hidden, "it still asks");
  await sent.answer(sent.mail_tab, "stay");
  await other;
  assert.deepEqual([sent.fake.window_values.get(1), sent.fake.visible()], [sent.docs, [sent.docs_tab, sent.mail_tab]]);
  assert_invariant(sent.fake);
});

test("a private window is never switched, with a tab that asks or without", async () => {
  const run = await started([{ value: "a" }, { value: "b", hidden: true }], { windows: [{ id: 1, incognito: true, value: "b" }] });
  const { state, close, answer, asked } = closing_with_the_rule(run, [1]);
  const closing = close([1]);
  await asked(1);
  await run.settled();
  await answer(1, "stay");
  await closing;
  await run.settled();
  assert.deepEqual([run.fake.window_values.get(1), run.fake.visible(), run.fake.log], ["b", [1], []]);
  const again = close([1]);
  await answer(1, "leave");
  assert.equal(await again, "closes_window");
  assert.equal(state.took_window, true);
});

test("no plan counts on a closing tab, follows it or hides it", () => {
  const asking = plain(1, { active: true, closing: true, last_accessed: 99 });
  const hidden_b = plain(2, { workspace: "b", hidden: true });
  assert.deepEqual(plan_reconcile("b", [asking, plain(2, { workspace: "b" })]), { active: "b", tag: [], untag: [], show: [], hide: [] });
  assert.equal(plan_reconcile("a", [asking, hidden_b]).activate, 2, "its workspace has no tab to show");
  assert.equal(plan_close("b", "b", [asking, hidden_b]), undefined);
  assert.equal(plan_close("b", "b", [asking, hidden_b, plain(3, { workspace: "c" })])?.show_first, "c");
  assert.deepEqual(plan_switch("a", [asking, plain(4)]), { tag_left: [], activate: 4, closing: false });
  assert.deepEqual(plan_switch("a", [asking, hidden_b]), { tag_left: [], activate: 1, closing: true });
  const sent = plan_send(new Set([4]), "b", "a", [plain(5), { ...asking, active: false }, plain(4, { active: true }), hidden_b], new Map());
  assert.deepEqual([sent.stays, sent.activate], [true, 5], "not the nearer tab, which is closing");
  assert.deepEqual(plan_switch("new", [asking]), { tag_left: [], activate: undefined, closing: false });
});

test("two overlapping closes of a workspace's two tabs end it and never take the window, whatever the gap", async () => {
  for (const active_first of [true, false]) {
    for (let gap = 0; gap <= 60; gap += 1) {
      const run = await started([{}]);
      await run.workspaces.create(1, "mail");
      run.fake.open({ value: run.id_of("mail")! });
      await run.settled();
      const mail = run.fake.state.filter((tab) => tab.value === run.id_of("mail")).map((tab) => tab.id);
      assert.equal(mail.length, 2);
      const { state, close } = closing_with_the_rule(run);
      const [first, second] = active_first ? mail : mail.toReversed();
      const running = close([first!]);
      await pass_turns(gap);
      await Promise.all([running, close([second!])]);
      await run.settled();
      const what = `active first ${active_first}, gap ${gap}`;
      assert.equal(state.took_window, false, what);
      assert.deepEqual([run.names(), run.fake.visible()], [["1"], [1]], what);
      assert_invariant(run.fake);
    }
  }
});

test("a close of every shown tab that overlaps a switch never takes the window, whatever the gap", async () => {
  for (const switch_first of [true, false]) {
    for (let gap = 0; gap <= 60; gap += 1) {
      const run = await started([{}]);
      await run.workspaces.create(1, "docs");
      await run.workspaces.create(1, "mail");
      await run.settled();
      const mail = run.fake.state.filter((tab) => tab.value === run.id_of("mail")).map((tab) => tab.id);
      const { state, close } = closing_with_the_rule(run);
      const calls: (() => Promise<unknown>)[] = [() => run.workspaces.switch_to(1, "1"), () => close(mail)];
      const [first, second] = switch_first ? calls : calls.reverse();
      const running = first!();
      await pass_turns(gap);
      await Promise.all([running, second!()]);
      await run.settled();
      const what = `switch first ${switch_first}, gap ${gap}`;
      assert.equal(state.took_window, false, what);
      assert.ok(!run.names().includes("mail") && run.fake.visible().length > 0, what);
      assert_invariant(run.fake);
    }
  }
});

test("a private window closes with its last shown tab, hidden tabs or not", async () => {
  const run = await started([{}, { hidden: true }], { windows: [{ id: 1, incognito: true }] });
  const { state, close } = closing_with_the_rule(run);
  assert.equal(await close([1]), "closes_window");
  assert.equal(state.took_window, true);
  assert.deepEqual(run.fake.log, []);
});

test("a tab of another window's workspace reopened in a dormant window joins its first workspace, on new, move and a close elsewhere alike", async () => {
  const starts: [string, (workspaces: ReturnType<typeof create_workspaces>) => Promise<unknown>][] = [
    ["new", (workspaces) => workspaces.create(1, "fresh")],
    ["wm", (workspaces) => workspaces.bring(1, "mail")],
    ["Wc elsewhere", (workspaces) => workspaces.move_out(2)],
  ];
  for (const [what, start] of starts) {
    const { fake, workspaces, id_of } = await two_windows();
    const reopened = fake.open({ window_id: 1, value: id_of("docs")! });
    fake.activate(reopened);
    await settle_all(workspaces);
    await start(workspaces);
    await settle_all(workspaces);
    assert.equal(fake.value_of(reopened), fake.value_of(1), `${what}: the reopened tab joined the old tabs`);
    assert.ok(!(await workspaces.rows(1)).some((row) => row.here && row.name === "docs"), what);
    await assert.rejects(workspaces.switch_to(1, "docs"), /not in this window/, what);
    assert_invariant(fake, 1);
    assert_invariant(fake, 2);
  }
});

async function two_moves_keep_workspaces(window_of_tab_turns: number) {
  for (const gap of [0, 1, 2, 5, 10, 40]) {
    const { fake, workspaces, id_of } = await started([{}, { window_id: 2, active: true }, { window_id: 3, active: true }], { windows: [1, 2, 3].map((id) => ({ id, incognito: false })) });
    fake.window_of_tab_turns = window_of_tab_turns;
    await workspaces.create(3, "third");
    await workspaces.create(1, "own");
    await workspaces.create(2, "mail");
    for (let at = 0; at < 4; at += 1) fake.open({ window_id: 2 });
    await workspaces.create(2, "docs");
    for (let round = 0; round < 3; round += 1) for (const id of [1, 2, 3]) await workspaces.reconcile(id);
    fake.recent = [1, 3, 2];
    await workspaces.move_out(2);
    fake.recent = [3, 2, 1];
    await pass_turns(gap);
    await workspaces.move_out(1);
    await pass_turns(800);
    const mail = fake.state.filter((tab) => tab.value === id_of("mail"));
    assert.deepEqual(mail.map((tab) => [tab.window_id, tab.hidden]), Array.from({ length: 5 }, () => [3, true]), `gap ${gap}`);
    assert.deepEqual(moving_entries(fake), [], `gap ${gap}`);
  }
}

test("two moves of the same tabs in a row keep every tab's workspace, whatever the gap", () => two_moves_keep_workspaces(0));

// The moving-entry drop runs in the window's turn. Outside it, a slow window check lets the second move's entry appear before the drop.
test("two moves keep every tab's workspace when window_of_tab answers late", async () => {
  // Which delay lets the second move's entry in before the drop depends on the turn count, so a spread of delays is tried.
  for (const turns of [10, 15, 20, 30, 40]) await two_moves_keep_workspaces(turns);
});

test("a move's attaches share one reconcile, so the tab reads do not grow with the tabs moved", async () => {
  const reads_for = async (extra_tabs: number) => {
    const { fake, workspaces } = await two_windows();
    await workspaces.switch_to(2, "mail");
    for (let at = 0; at < extra_tabs; at += 1) fake.open({ window_id: 2 });
    await settle_all(workspaces);
    await workspaces.switch_to(2, "docs");
    await settle_all(workspaces);
    const before = fake.reads;
    await workspaces.bring(1, "mail");
    for (let turn = 0; turn < 2000; turn += 1) await new Promise<void>((resolve) => setImmediate(resolve));
    assert.deepEqual(moving_entries(fake), []);
    return fake.reads - before;
  };
  const few = await reads_for(1);
  const many = await reads_for(21);
  assert.ok(many <= few + 2, `${few} reads for 5 tabs, ${many} for 25`);
});

test("an attach that runs before the start's reconcile keeps a moved tab's workspace, although the target never held it", async () => {
  const { fake, deps, workspaces, id_of, mail_tabs } = await two_windows();
  await workspaces.create(1, "own");
  await settle_all(workspaces);
  const mail = id_of("mail")!;
  // A move cut short after one tab: the entry is stored, the tab is in window 1 and the rest in window 2.
  fake.session.set("desertfox_workspace_moving", { [mail_tabs[2]!]: mail });
  Object.assign(fake.state.find((tab) => tab.id === mail_tabs[2])!, { window_id: 1, hidden: false });
  const restarted = create_workspaces(deps);
  await restarted.attached(mail_tabs[2]!, 1);
  assert.equal(fake.value_of(mail_tabs[2]!), mail);
  assert.equal(fake.window_values.get(1), id_of("own"));
  assert.deepEqual(moving_entries(fake), []);
  await restarted.reconcile(1);
  assert.equal(fake.value_of(mail_tabs[2]!), mail, "the next reconcile knows the workspace");
});

test("with storage.session cleared, the start takes no shown tab of another window's workspace for a stray", async () => {
  const { fake, deps, workspaces, id_of, mail_tabs } = await two_windows();
  await workspaces.create(1, "own");
  await settle_all(workspaces);
  Object.assign(fake.state.find((tab) => tab.id === mail_tabs[2])!, { window_id: 1, hidden: false });
  fake.session.clear();
  const restarted = create_workspaces(deps);
  for (const window_id of [1, 2]) await restarted.reconcile(window_id);
  assert.equal(fake.value_of(mail_tabs[2]!), id_of("mail"));
  assert_invariant(fake, 1);
});

test("a dormant window that holds a reopened tab is no workspace's home: a move there takes the real one, and the listing reads no tab of it", async () => {
  const { fake, workspaces, id_of, mail_tabs } = await two_windows();
  const reopened = fake.open({ window_id: 1, value: id_of("mail")! });
  await settle_all(workspaces);
  const before = fake.reads;
  assert.deepEqual((await workspaces.listing(2)).map((row) => row.name), ["1", "mail", "docs"]);
  assert.equal(fake.reads - before, 1, "only window 2 was read");
  await workspaces.bring(1, "mail");
  await settle_all(workspaces);
  assert.equal(fake.value_of(reopened), id_of("4"), "the reopened tab joined the old tabs");
  assert.ok(mail_tabs.every((id) => fake.state.find((tab) => tab.id === id)!.window_id === 1 && fake.value_of(id) === id_of("mail")));
  assert_invariant(fake, 1);
});

test("move_out follows a tab selected meanwhile and moves the workspaces still hidden", async () => {
  const { fake, workspaces, id_of, mail_tabs } = await two_windows();
  // Firefox shows the selected tab before its onActivated arrives, so no reconcile has run when the close asks.
  for (const tab of fake.state.filter((other) => other.window_id === 2)) tab.active = tab.id === mail_tabs[0];
  fake.state.find((tab) => tab.id === mail_tabs[0])!.hidden = false;
  await workspaces.move_out(2);
  await settle_all(workspaces);
  assert.equal(fake.window_values.get(2), id_of("mail"));
  assert.ok(mail_tabs.every((id) => fake.state.find((tab) => tab.id === id)!.window_id === 2), "the shown workspace stays");
  assert.deepEqual(fake.state.filter((tab) => tab.value === id_of("docs")).map((tab) => [tab.window_id, tab.hidden]), [[1, true]]);
});

test("a move of a workspace whose hidden tab was selected meanwhile is refused as shown elsewhere, with no focus call and no move", async () => {
  const { fake, workspaces, id_of, mail_tabs } = await two_windows();
  // Firefox shows the selected tab before its onActivated arrives, so no reconcile has run when the move asks.
  for (const tab of fake.state.filter((other) => other.window_id === 2)) tab.active = tab.id === mail_tabs[0];
  fake.state.find((tab) => tab.id === mail_tabs[0])!.hidden = false;
  await assert.rejects(workspaces.bring(1, "mail"), /Workspace mail is shown in another window/);
  await settle_all(workspaces);
  assert.deepEqual(fake.log.filter((line) => line.startsWith("focus") || line.startsWith("move")), []);
  assert.equal(fake.window_values.get(2), id_of("mail"));
  assert_invariant(fake, 2);
});

test("move_out from a window with no hidden workspace does not wait for another window's turn", async () => {
  const { fake, deps, workspaces } = await two_windows();
  await workspaces.create(1, "own");
  await workspaces.close(1, "4");
  await settle_all(workspaces);
  const tabs_of = deps.tabs_of;
  deps.tabs_of = (window_id) => (window_id === 2 ? new Promise(() => {}) : tabs_of(window_id));
  void workspaces.reconcile(2);
  await within_2s(workspaces.move_out(1), "move_out waits behind window 2");
  assert.ok(!fake.log.some((line) => line.startsWith("move")));
});

test("a closed tab of another window's workspace reopened here joins the workspace shown here, so no workspace shows in two windows", async () => {
  const { fake, workspaces, id_of } = await two_windows();
  await workspaces.create(1, "own");
  await settle_all(workspaces);
  const docs = id_of("docs")!;
  const reopened = fake.open({ window_id: 1, value: docs });
  fake.activate(reopened);
  await settle_all(workspaces);
  assert.equal(fake.value_of(reopened), id_of("own"));
  assert.equal(fake.window_values.get(1), id_of("own"));
  assert.equal(fake.window_values.get(2), docs);
  // A reopened tab of a workspace this window holds still switches the window to it.
  const reopened_here = fake.open({ window_id: 1, value: id_of("4") });
  fake.activate(reopened_here);
  await settle_all(workspaces);
  assert.equal(fake.window_values.get(1), id_of("4"));
  assert_invariant(fake, 1);
  assert_invariant(fake, 2);
});

test("the browser calls of a move name the target window, so Firefox never picks the focused one", async () => {
  const calls: unknown[] = [];
  const saved = (globalThis as { browser?: unknown }).browser;
  (globalThis as { browser?: unknown }).browser = {
    tabGroups: { move: async (...args: unknown[]) => void calls.push(["group", ...args]) },
    tabs: { move: async (...args: unknown[]) => void calls.push(["tab", ...args]) },
  };
  try {
    await browser_workspace_deps.move_group(9, 4);
    await browser_workspace_deps.move_tab(5, 4);
  } finally {
    (globalThis as { browser?: unknown }).browser = saved;
  }
  assert.deepEqual(calls, [
    ["group", 9, { windowId: 4, index: -1 }],
    ["tab", 5, { windowId: 4, index: -1 }],
  ]);
});
const place = (over: { group_id?: number; collapsed?: boolean; split_id?: number }) => ({ group_id: -1, collapsed: false, split_id: -1, ...over });
const no_places: ReturnType<typeof places_map> = new Map();
function places_map(entries: [number, ReturnType<typeof place>][]) {
  return new Map(entries);
}
const sends = (tabs: WorkspaceTab[], ids: number[], options: Parameters<typeof plan_send>[5] = {}, places = no_places) => plan_send(new Set(ids), "b", "a", tabs, places, options);

test("plan_send stays on the nearest tab outside, the one after on a tie, and skips pinned tabs and tabs already there", () => {
  const tabs = [plain(1, { pinned: true, workspace: undefined }), plain(2), plain(3, { active: true }), plain(4), plain(5, { workspace: "b", hidden: true })];
  assert.deepEqual(sends(tabs, [1, 3, 5]), { send: [3], parts_split: false, tag_left: [], activate: 4, stays: true });
  assert.equal(sends(tabs, [3], { refused: new Set([4]) }).activate, 2, "a tab that did not activate is passed over");
  assert.equal(sends(tabs, [2]).activate, undefined, "the active tab stays");
  const collapsed = places_map([[4, place({ group_id: 9, collapsed: true })]]);
  assert.equal(sends(tabs, [3], {}, collapsed).activate, 2, "a tab of a collapsed group comes last");
  assert.equal(sends(tabs.filter((tab) => tab.id !== 2 && tab.id !== 1), [3], {}, collapsed).activate, 4);
});

test("plan_send follows with --follow and when only pinned, hidden foreign or other workspaces' tabs stay", () => {
  const tabs = [plain(1, { pinned: true, workspace: undefined }), plain(2, { active: true }), plain(3), plain(4, { workspace: undefined, hidden: true }), plain(5, { workspace: "c", hidden: true })];
  assert.deepEqual(sends(tabs, [2], { follow: true }), { send: [2], parts_split: false, tag_left: [], activate: undefined, stays: false });
  assert.deepEqual(sends(tabs, [3], { follow: true }).activate, 3, "the sent tab used last shows when the active one is not sent");
  assert.equal(sends(tabs, [2, 3]).stays, false);
  assert.equal(sends(tabs, [2]).activate, 3);
});

test("a sent tab leaves its group unless two or more are the whole group, also when it is alone in it", () => {
  const leaving = (ids: number[], members: number[]) => leaving_groups(new Set(ids), new Set(ids), [1, 2, 3, 4].map((id) => plain(id)), places_map(members.map((id) => [id, place({ group_id: 9 })])));
  assert.deepEqual(leaving([1], [1, 2, 3]), [1]);
  assert.deepEqual(leaving([1, 2], [1, 2, 3]), [1, 2]);
  assert.deepEqual(leaving([1, 2, 3], [1, 2, 3]), []);
  assert.deepEqual(leaving([1], [1]), [1], "alone in its group");
  assert.deepEqual(leaving([1, 4], [1]), [1], "alone in its group, beside another sent tab");
});

test("plan_send sees a split view that a send would part, and one that goes whole or joins its partner does not count", () => {
  const places = places_map([1, 2].map((id) => [id, place({ split_id: 5 })]));
  const tabs = [plain(1, { active: true }), plain(2), plain(3)];
  assert.equal(sends(tabs, [1], {}, places).parts_split, true);
  assert.equal(sends(tabs, [1, 3], {}, places).parts_split, true);
  assert.equal(sends(tabs, [1, 2], {}, places).parts_split, false);
  assert.equal(sends(tabs, [3], {}, places).parts_split, false);
  assert.equal(sends([plain(1), plain(2, { workspace: "b" }), plain(3)], [1], {}, places).parts_split, false);
});

test("plan_send can stay on a pinned tab, but a pinned tab with an old id keeps no workspace alive", () => {
  const tabs = [plain(1), plain(2, { pinned: true, workspace: undefined }), plain(3, { active: true })];
  assert.equal(sends(tabs, [3]).activate, 2);
  assert.equal(sends([plain(1, { pinned: true, workspace: "a" }), plain(2, { active: true })], [2]).stays, false);
});

// Window 1 shows "1" with tabs 1, 2 and 3, and "mail" holds one hidden tab.
async function two_workspaces() {
  const harness = await started([{}, {}, {}]);
  await harness.workspaces.create(1, "mail");
  await harness.settled();
  const mail_tab = harness.fake.state.find((tab) => tab.active)!.id;
  await harness.workspaces.switch_to(1, "1");
  harness.fake.activate(2);
  await harness.settled();
  return { ...harness, mail_tab, shown_tab: () => harness.fake.state.find((tab) => tab.window_id === 1 && tab.active)!.id };
}

test("a send hides the tabs in the target and stays, and --follow shows them", async () => {
  const stay = await two_workspaces();
  assert.deepEqual(await stay.workspaces.send(1, [2], "MAIL"), { name: "mail", started: false, sent: 1, pinned: 0, already_there: 0, first: undefined, stayed: true });
  await stay.settled();
  assert.deepEqual([stay.fake.visible(), stay.shown_tab(), stay.fake.value_of(2)], [[1, 3], 3, stay.id_of("mail")]);
  assert_invariant(stay.fake);
  const follow = await two_workspaces();
  // No event tags an unloaded tab, so only the send itself can keep it.
  const opened = follow.fake.open({ discarded: true });
  await follow.workspaces.send(1, [2], "mail", { follow: true });
  await follow.settled();
  assert.deepEqual([follow.fake.visible(), follow.shown_tab()], [[2, follow.mail_tab], 2]);
  assert.equal(follow.fake.value_of(opened), follow.id_of("1"), "an untagged tab stays in the workspace the window leaves");
  assert_invariant(follow.fake);
});

test("a send counts the tabs that are already in the target", async () => {
  const { workspaces, mail_tab } = await two_workspaces();
  const { sent, pinned, already_there } = await workspaces.send(1, [2, mail_tab], "mail");
  assert.deepEqual([sent, pinned, already_there], [1, 0, 1]);
});

test("a send of every tab follows and ends the workspace they left", async () => {
  const { workspaces, fake, settled, names, shown_tab } = await two_workspaces();
  assert.equal((await workspaces.send(1, [1, 2, 3], "mail")).stayed, false);
  await settled();
  assert.deepEqual([names(), shown_tab()], [["mail"], 2]);
  assert_invariant(fake);
});

test("a send to a new name starts that workspace with the tabs alone", async () => {
  const { workspaces, fake, settled, names, id_of } = await two_workspaces();
  assert.equal((await workspaces.send(1, [1], "read later")).started, true);
  await settled();
  assert.deepEqual(names(), ["1", "mail", "read later"]);
  assert.deepEqual(fake.state.filter((tab) => tab.value === id_of("read later")).map((tab) => tab.id), [1]);
  assert_invariant(fake);
});

test("a send skips pinned tabs with a count and refuses pinned tabs alone, its own workspace, a private window and a workspace another window shows", async () => {
  const { fake, workspaces, settled, names } = await started([{}, {}, { pinned: true }, { window_id: 2, active: true }, { window_id: 2 }], { windows: [{ id: 1, incognito: false }, { id: 2, incognito: false }, { id: 3, incognito: true }] });
  await workspaces.create(2, "far");
  await workspaces.create(1, "mail");
  await settled();
  assert.deepEqual(await workspaces.send(1, [3, fake.state.find((tab) => tab.window_id === 1 && tab.active)!.id], "3"), { name: "3", started: false, sent: 1, pinned: 1, already_there: 0, first: undefined, stayed: false });
  await settled();
  const before = structuredClone(fake.state);
  const names_before = names();
  await assert.rejects(workspaces.send(1, [3], "fresh"), /Pinned tabs show in every workspace/);
  await assert.rejects(workspaces.send(1, [1, 2], "3"), /The tabs are already in workspace "3"/);
  await assert.rejects(workspaces.send(1, [1], "3"), /The tab is already in workspace "3"/);
  await assert.rejects(workspaces.send(1, [1], "FAR"), /Workspace far is shown in another window/);
  await assert.rejects(workspaces.send(3, [1], "3"), /not available in private windows/);
  await assert.rejects(workspaces.send(1, [4, 999], "fresh"), /not in this window any more/);
  await settled();
  assert.deepEqual([fake.state, names()], [before, names_before], "a refusal changes nothing");
});

test("a send whose pinned active tab stays takes the hidden tabs out of the selection", async () => {
  const { fake, workspaces, settled } = await started([{ pinned: true, highlighted: true }, { highlighted: true }, {}]);
  await workspaces.create(1, "mail");
  await workspaces.switch_to(1, "1");
  fake.activate(1);
  await settled();
  for (const tab of fake.state) tab.highlighted = tab.id === 1 || tab.id === 2;
  await workspaces.send(1, [1, 2], "mail");
  await settled();
  assert.deepEqual(fake.state.filter((tab) => tab.highlighted).map((tab) => tab.id), [1]);
  assert.deepEqual(fake.visible(), [1, 3]);
  assert_invariant(fake);
});

const grouped = (fake: ReturnType<typeof fake_firefox>["fake"], ids: number[]) => {
  for (const tab of fake.state) if (ids.includes(tab.id)) tab.group_id = 7;
};
const group_members = (fake: ReturnType<typeof fake_firefox>["fake"]) => fake.state.filter((tab) => tab.group_id === 7).map((tab) => tab.id);

test("a single tab leaves its group, also the last one in it, and a whole group keeps together", async () => {
  const { fake, workspaces, settled } = await two_workspaces();
  grouped(fake, [1, 2]);
  await workspaces.send(1, [1], "mail");
  assert.deepEqual(group_members(fake), [2]);
  grouped(fake, [2, 3]);
  await workspaces.send(1, [2, 3], "mail");
  await settled();
  assert.deepEqual(group_members(fake), [2, 3]);
  assert_invariant(fake);
  const alone = await two_workspaces();
  grouped(alone.fake, [1]);
  await alone.workspaces.send(1, [1], "mail");
  assert.deepEqual(group_members(alone.fake), []);
});

test("a send of the group itself keeps a group of one, here and in another window, and a group with a tab that stays loses the sent ones", async () => {
  const here = await two_workspaces();
  grouped(here.fake, [1]);
  await here.workspaces.send(1, [1], "mail", { whole_group: true });
  await here.settled();
  assert.deepEqual([group_members(here.fake), here.fake.value_of(1)], [[1], here.id_of("mail")]);
  assert_invariant(here.fake);
  const part = await two_workspaces();
  grouped(part.fake, [1, 2]);
  await part.workspaces.send(1, [1], "mail", { whole_group: true });
  assert.deepEqual(group_members(part.fake), [2]);
  const away = await started([{}, {}, { window_id: 2, active: true }], { windows: [{ id: 1, incognito: false }, { id: 2, incognito: false }] });
  await away.workspaces.create(2, "far");
  await away.workspaces.create(2, "near");
  await away.settled();
  grouped(away.fake, [1]);
  await away.workspaces.send(1, [1], "far", { whole_group: true });
  const sent = away.fake.state.find((tab) => tab.id === 1)!;
  assert.deepEqual([sent.window_id, sent.group_id, sent.hidden, sent.value], [2, 7, true, away.id_of("far")]);
});

test("a send that starts a workspace takes the next number with no name, and refuses a name that a workspace here or elsewhere holds", async () => {
  const { fake, workspaces, settled, names, id_of } = await started([{}, {}, {}, { window_id: 2, active: true }], { windows: [{ id: 1, incognito: false }, { id: 2, incognito: false }] });
  await workspaces.create(1, "mail");
  await workspaces.switch_to(1, "1");
  await workspaces.create(2, "far");
  await settled();
  const unnamed = await workspaces.send(1, [1], "", { starts: true });
  assert.deepEqual([unnamed.started, unnamed.sent, /^\d+$/.test(unnamed.name)], [true, 1, true]);
  const named = await workspaces.send(1, [2], "read later", { starts: true });
  assert.equal(named.name, "read later");
  await settled();
  assert.deepEqual([fake.value_of(1), fake.value_of(2)], [id_of(unnamed.name), id_of("read later")]);
  assert_invariant(fake);
  const before = [structuredClone(fake.state), names()];
  for (const name of ["MAIL", "far", "1"]) await assert.rejects(workspaces.send(1, [3], name, { starts: true }), /A workspace named ".*" exists/, name);
  await settled();
  assert.deepEqual([fake.state, names()], before, "a refusal changes nothing");
});

test("a send that starts a workspace in a window with none keeps the other tabs in a workspace of their own", async () => {
  const { fake, workspaces, settled, names, id_of } = await started([{}, {}]);
  const { name, first } = await workspaces.send(1, [1], "", { starts: true });
  await settled();
  assert.deepEqual([first, name, names()], ["1", "2", ["1", "2"]]);
  assert.deepEqual([fake.value_of(1), fake.value_of(2)], [id_of("2"), id_of("1")]);
  assert_invariant(fake);
});

test("a send whose target or whose tabs end while the line is open loses no tab: a new workspace takes the name, and the tabs that closed are left out", async () => {
  const { fake, workspaces, settled, id_of, mail_tab } = await two_workspaces();
  const old_id = id_of("mail");
  fake.remove(mail_tab);
  await settled();
  fake.remove(2);
  const { started: fresh, sent } = await workspaces.send(1, [1, 2], "mail");
  await settled();
  assert.deepEqual([fresh, sent, fake.value_of(1) === id_of("mail"), id_of("mail") === old_id], [true, 1, true, false]);
  assert.equal(fake.state.filter((tab) => tab.id === 1).length, 1);
  assert_invariant(fake);
});

test("tabs that leave the middle of a group keep their order", async () => {
  const { fake, workspaces, settled } = await started([{}, {}, {}, {}, {}]);
  await workspaces.create(1, "mail");
  await workspaces.switch_to(1, "1");
  grouped(fake, [1, 2, 3, 4]);
  await workspaces.send(1, [2, 3], "mail");
  await settled();
  assert.deepEqual(fake.state.map((tab) => tab.id).filter((id) => id <= 5), [1, 4, 2, 3, 5]);
  assert_invariant(fake);
});

test("a grouped tab that closes as it leaves its group does not keep the others in it", async () => {
  const { fake, workspaces, settled } = await started([{}, {}, {}, {}]);
  await workspaces.create(1, "mail");
  await workspaces.switch_to(1, "1");
  grouped(fake, [1, 2, 3]);
  fake.before_ungroup = () => fake.remove(2);
  await workspaces.send(1, [2, 3], "mail");
  await settled();
  assert.deepEqual(group_members(fake), [1]);
  assert_invariant(fake);
});

test("a tab that joins a sent group mid-send ends with that group in one workspace", async () => {
  const { fake, workspaces, settled, id_of } = await two_workspaces();
  grouped(fake, [1, 2]);
  fake.before_tag = () => grouped(fake, [3]);
  await workspaces.send(1, [1, 2], "mail");
  await settled();
  assert.deepEqual([1, 2].map((id) => fake.value_of(id)), [id_of("mail"), id_of("mail")]);
  assert.deepEqual(group_members(fake), [3]);
  assert_invariant(fake);
});

test("a retry plans with the groups and split views of that moment", async () => {
  const { fake, workspaces, settled } = await two_workspaces();
  fake.before_activate = (id) => {
    if (id !== 3) return;
    fake.remove(3);
    for (const tab of fake.state) if (tab.id === 1 || tab.id === 2) tab.split_id = 5;
  };
  await assert.rejects(workspaces.send(1, [2], "mail"), /split view/);
  await settled();
  assert_invariant(fake);
});

test("one tab of a split view is refused and nothing changes, and the pair goes together", async () => {
  const { fake, workspaces, settled, names, id_of } = await two_workspaces();
  for (const tab of fake.state) if (tab.id === 1 || tab.id === 2) tab.split_id = 5;
  const before = structuredClone(fake.state);
  await assert.rejects(workspaces.send(1, [1], "mail"), /A tab of a split view cannot be sent without the other one/);
  await assert.rejects(workspaces.send(1, [2, 3], "fresh"), /split view/);
  await settled();
  assert.deepEqual([fake.state, names()], [before, ["1", "mail"]]);
  await workspaces.send(1, [1, 2], "mail");
  assert.deepEqual([1, 2].map((id) => fake.value_of(id)), [id_of("mail"), id_of("mail")]);
  const dormant = await started([{ split_id: 5 }, { split_id: 5 }, {}]);
  await assert.rejects(dormant.workspaces.send(1, [1], "mail"), /split view/);
  assert.equal(dormant.fake.window_values.get(1), undefined, "the refused send left the window dormant");
});

test("a tab dragged out just before its tag does not count as sent, and its old window stays right", async () => {
  const { fake, workspaces, settled } = await started([{}, {}, { window_id: 2, active: true }], { windows: [{ id: 1, incognito: false }, { id: 2, incognito: false }] });
  await workspaces.create(1, "mail");
  await workspaces.switch_to(1, "1");
  await settled();
  fake.before_tag = async () => {
    fake.before_tag = undefined;
    fake.state.find((tab) => tab.id === 2)!.window_id = 2;
    await workspaces.attached(2, 2);
  };
  await assert.rejects(workspaces.send(1, [2], "mail"), /closed or left the window/);
  await settled();
  assert_invariant(fake);
});

test("an unloaded tab that arrives mid-send joins the shown workspace", async () => {
  const { fake, workspaces, settled, id_of } = await two_workspaces();
  let arrived = 0;
  fake.before_tag = () => {
    fake.before_tag = undefined;
    arrived = fake.open({ discarded: true });
  };
  await workspaces.send(1, [2], "mail");
  await settled();
  assert.equal(fake.value_of(arrived), id_of("1"));
});

test("a dormant start puts unloaded tabs in the first workspace before it activates another tab", async () => {
  const { fake, workspaces, id_of } = await started([{}, {}, { discarded: true }]);
  await workspaces.send(1, [1], "mail");
  const tagged_at = fake.log.indexOf(`tag 3 ${id_of("1")}`);
  assert.ok(tagged_at >= 0 && tagged_at < fake.log.findIndex((line) => line.startsWith("activate")), fake.log.join(", "));
});

test("a dormant window's visible tab with an old id stays in view, in the first workspace", async () => {
  const { fake, workspaces, settled, id_of } = await started([{}, { window_id: 2, active: true }], { windows: [{ id: 1, incognito: false }, { id: 2, incognito: false }] });
  await workspaces.create(2, "far");
  const reopened = fake.open({ value: id_of("far")! });
  const result = await workspaces.send(1, [1], "mail");
  await settled();
  assert.deepEqual([result.stayed, result.first !== undefined], [true, true]);
  assert.deepEqual([fake.visible(), fake.value_of(reopened)], [[reopened], id_of(result.first!)]);
  assert_invariant(fake);
});

test("a dormant start that takes the last tabs of an old workspace ends it and keeps its tabs in the first one", async () => {
  const { fake, workspaces, settled, id_of } = await started([{}, {}, {}]);
  fake.state[1]!.value = fake.state[2]!.value = "old";
  fake.local.set(WORKSPACES_STORAGE_KEY, { v: 1, workspaces: [{ id: "old", name: "docs" }] });
  await workspaces.send(1, [1], "mail");
  await settled();
  assert.deepEqual(fake.state.map((tab) => tab.id), [1, 2, 3], "no tab is lost");
  assert.deepEqual([fake.value_of(2), fake.value_of(3), fake.visible()], [id_of("1"), id_of("1"), [2, 3]]);
  assert.deepEqual((await workspaces.rows(1)).filter((row) => row.here).map((row) => row.name), ["1", "mail"], "docs ended");
  assert_invariant(fake);
  await workspaces.create(1, "docs");
  assert.notEqual(id_of("docs"), "old", "its name is free");
});

test("a dormant window starts workspaces for a new name only, and the tabs that stay take the first one", async () => {
  const { fake, workspaces, settled, names, id_of } = await started([{}, {}, { pinned: true }, { discarded: true }, { window_id: 2, active: true }], { windows: [{ id: 1, incognito: false }, { id: 2, incognito: false }] });
  await workspaces.create(2, "far");
  await assert.rejects(workspaces.send(1, [1], "far"), /in another window/);
  assert.equal(fake.window_values.get(1), undefined, "the refused send left the window dormant");
  assert.deepEqual(await workspaces.send(1, [1], "mail"), { name: "mail", started: true, sent: 1, pinned: 0, already_there: 0, first: "3", stayed: true });
  await settled();
  assert.deepEqual(names(), ["1", "far", "3", "mail"]);
  assert.deepEqual([1, 2, 3, 4].map((id) => fake.value_of(id)), [id_of("mail"), id_of("3"), undefined, id_of("3")]);
  assert.equal(fake.window_values.get(1), id_of("3"));
  assert.deepEqual(fake.visible(), [2, 3, 4]);
  assert_invariant(fake);
});

test("a dormant window that holds a tagged tab refuses that workspace's name", async () => {
  const { fake, workspaces } = await started([{}, {}]);
  fake.state[1]!.value = "old";
  fake.local.set(WORKSPACES_STORAGE_KEY, { v: 1, workspaces: [{ id: "old", name: "mail" }] });
  await assert.rejects(workspaces.send(1, [1], "mail"), new RegExp(NO_WORKSPACES.slice(0, 30)));
  assert.equal(fake.window_values.get(1), undefined);
});

test("a dormant window that sends every tab starts only the new workspace", async () => {
  const { fake, workspaces, settled, names } = await started([{}, {}, { pinned: true }]);
  assert.deepEqual(await workspaces.send(1, [1, 2], "mail"), { name: "mail", started: true, sent: 2, pinned: 0, already_there: 0, first: undefined, stayed: false });
  await settled();
  assert.deepEqual([names(), fake.visible()], [["mail"], [1, 2, 3]]);
  assert_invariant(fake);
  const pinned = await started([{ pinned: true }, {}, {}]);
  assert.equal((await pinned.workspaces.send(1, [2, 3], "mail")).stayed, false);
  await pinned.settled();
  assert.deepEqual([pinned.names(), pinned.fake.window_values.get(1), pinned.fake.state.find((tab) => tab.active)!.id], [["mail"], pinned.id_of("mail"), 3], "the window follows to a sent tab");
});

test("two windows that start one new name by a send at once get one workspace of that name", async () => {
  const { fake, workspaces, settled, names } = await started([{}, {}, { window_id: 2, active: true }, { window_id: 2 }], { windows: [{ id: 1, incognito: false }, { id: 2, incognito: false }] });
  const results = await Promise.allSettled([workspaces.send(1, [1], "mail"), workspaces.send(2, [3], "mail")]);
  await settled();
  assert.deepEqual(results.map((result) => result.status).toSorted(), ["fulfilled", "rejected"]);
  assert.equal(names().filter((name) => name === "mail").length, 1);
  assert_invariant(fake, results[0].status === "fulfilled" ? 1 : 2);
});

test("a send queued behind a switch acts on the tabs it was asked for and leaves the window on the switch's workspace", async () => {
  const { fake, workspaces, settled, id_of, mail_tab, shown_tab } = await two_workspaces();
  fake.log.length = 0;
  await Promise.all([workspaces.switch_to(1, "mail"), workspaces.send(1, [2], "done")]);
  await settled();
  assert.deepEqual([fake.value_of(2), shown_tab(), fake.visible()], [id_of("done"), mail_tab, [mail_tab]]);
  assert.ok(fake.log.indexOf(`window ${id_of("mail")}`) < fake.log.indexOf(`tag 2 ${id_of("done")}`), "the send ran after the switch");
  assert_invariant(fake);
});

test("a switch queued behind a send wins, and a burst of both keeps one turn at a time", async () => {
  const { fake, workspaces, settled, id_of, mail_tab, shown_tab } = await two_workspaces();
  fake.log.length = 0;
  await Promise.all([workspaces.send(1, [2], "mail", { follow: true }), workspaces.switch_to(1, "1"), workspaces.send(1, [3], "mail"), workspaces.switch_to(1, "mail")]);
  await settled();
  assert.equal(fake.window_values.get(1), id_of("mail"));
  assert.deepEqual([1, 2, 3].map((id) => fake.value_of(id)), [id_of("1"), id_of("mail"), id_of("mail")]);
  assert.deepEqual(fake.visible(), [2, 3, mail_tab]);
  assert.ok([2, 3, mail_tab].includes(shown_tab()));
  const at = (line: string) => fake.log.indexOf(line);
  assert.ok(at(`tag 2 ${id_of("mail")}`) < at(`window ${id_of("1")}`) && at(`window ${id_of("1")}`) < at(`tag 3 ${id_of("mail")}`), `turns interleaved: ${fake.log.join(", ")}`);
  assert_invariant(fake);
});

// A move holds the turns of both windows, so a send that arrives during it waits. The hook holds the move while a timer tick passes,
// which a send that took no turn would use to write its tag.
const timer_tick = () => new Promise<void>((resolve) => setTimeout(resolve, 20));

test("a send that arrives during a move into its window waits for the move, and the moved tabs keep their workspace", async () => {
  const { fake, workspaces, id_of, mail_tabs } = await two_windows();
  await workspaces.create(1, "own");
  const sent_tab = fake.open({ window_id: 1 });
  await settle_all(workspaces);
  let sending: ReturnType<typeof workspaces.send> | undefined;
  let during_move: string | undefined;
  fake.before_move = async () => {
    fake.before_move = undefined;
    sending = workspaces.send(1, [sent_tab], "keep");
    await timer_tick();
    during_move = fake.value_of(sent_tab);
  };
  await workspaces.bring(1, "mail");
  const result = await sending!;
  await settle_all(workspaces);
  assert.equal(during_move, id_of("own"), "the send wrote its tag before the move ended");
  assert.equal(result.sent, 1);
  assert.equal(fake.value_of(sent_tab), id_of("keep"));
  assert.ok(mail_tabs.every((id) => fake.state.find((tab) => tab.id === id)!.window_id === 1 && fake.value_of(id) === id_of("mail")));
  assert.equal(fake.window_values.get(1), id_of("mail"));
  assert.deepEqual(moving_entries(fake), [], "every attach took its entry");
  assert_invariant(fake, 1);
  assert_invariant(fake, 2);
});

test("a send that arrives during a move out of its window waits, drops the tab that moved and sends the rest", async () => {
  const { fake, workspaces, id_of, mail_tabs } = await two_windows();
  const docs_tab = fake.open({ window_id: 2 });
  await settle_all(workspaces);
  let sending: ReturnType<typeof workspaces.send> | undefined;
  let during_move: string | undefined;
  fake.before_move = async () => {
    fake.before_move = undefined;
    sending = workspaces.send(2, [docs_tab, mail_tabs[2]!], "extra");
    await timer_tick();
    during_move = fake.value_of(docs_tab);
  };
  await workspaces.bring(1, "mail");
  const result = await sending!;
  await settle_all(workspaces);
  assert.equal(during_move, id_of("docs"), "the send wrote its tag before the move ended");
  assert.equal(result.sent, 1);
  assert.equal(fake.value_of(docs_tab), id_of("extra"));
  assert.deepEqual([fake.state.find((tab) => tab.id === mail_tabs[2])!.window_id, fake.value_of(mail_tabs[2]!)], [1, id_of("mail")]);
  assert.deepEqual(moving_entries(fake), []);
  assert_invariant(fake, 1);
  assert_invariant(fake, 2);
});

// The target window shows its own workspace, so an attach that lost its in-flight entry would tag the moved tabs with that one.
test("a send queued ahead of the attaches of a move_out leaves their in-flight entries, and the moved tabs keep their workspace", async () => {
  const { fake, workspaces, id_of, mail_tabs } = await two_windows();
  await workspaces.create(1, "own");
  const sent_tab = fake.open({ window_id: 1 });
  await settle_all(workspaces);
  fake.recent = [1, 2];
  let sending: ReturnType<typeof workspaces.send> | undefined;
  let during_move: string | undefined;
  fake.before_move = async () => {
    fake.before_move = undefined;
    sending = workspaces.send(1, [sent_tab], "keep");
    await timer_tick();
    during_move = fake.value_of(sent_tab);
  };
  await workspaces.move_out(2);
  await sending;
  await settle_all(workspaces);
  assert.equal(during_move, id_of("own"), "the send wrote its tag before the move ended");
  assert.equal(fake.value_of(sent_tab), id_of("keep"));
  assert.ok(mail_tabs.every((id) => fake.state.find((tab) => tab.id === id)!.window_id === 1 && fake.value_of(id) === id_of("mail")), "an attach lost its entry");
  assert.deepEqual(moving_entries(fake), []);
  assert_invariant(fake, 1);
});

test("a tab that closes mid-send drops out and the rest arrive", async () => {
  const { fake, workspaces, settled, id_of } = await two_workspaces();
  fake.before_tag = (id) => {
    if (id === 2 && fake.state.some((tab) => tab.id === 2)) fake.remove(2);
  };
  assert.equal((await workspaces.send(1, [1, 2], "mail")).sent, 1);
  await settled();
  assert.equal(fake.value_of(1), id_of("mail"));
  assert_invariant(fake);
});

test("a send whose only tab closes mid-send refuses and leaves the window consistent", async () => {
  const { fake, workspaces, settled } = await two_workspaces();
  fake.before_tag = (id) => {
    if (id === 1) fake.remove(1);
  };
  await assert.rejects(workspaces.send(1, [1], "fresh"), /closed or left the window before/);
  await settled();
  assert.deepEqual((await workspaces.rows(1)).filter((row) => row.here).map((row) => row.name), ["1", "mail"]);
  assert_invariant(fake);
});

test("the tab to stay on closes mid-send: the next one shows, and with none left the window follows", async () => {
  const next = await two_workspaces();
  next.fake.before_activate = (id) => {
    if (id === 3) next.fake.remove(3);
  };
  assert.equal((await next.workspaces.send(1, [2], "mail")).stayed, true);
  await next.settled();
  assert.deepEqual(next.fake.visible(), [1]);
  assert_invariant(next.fake);
  const none = await two_workspaces();
  none.fake.before_activate = (id) => {
    if (id === 1 || id === 3) none.fake.remove(id);
  };
  assert.equal((await none.workspaces.send(1, [2], "mail")).stayed, false);
  await none.settled();
  assert.deepEqual([none.shown_tab(), none.names()], [2, ["mail"]]);
  assert_invariant(none.fake);
});

test("the target's last tab closes mid-send: it keeps its name, which another window cannot take meanwhile", async () => {
  const { fake, workspaces, settled, names, id_of } = await started([{}, {}, { window_id: 2, active: true }], { windows: [{ id: 1, incognito: false }, { id: 2, incognito: false }] });
  await workspaces.create(1, "mail");
  const mail_tab = fake.state.find((tab) => tab.window_id === 1 && tab.active)!.id;
  await workspaces.switch_to(1, "1");
  await settled();
  const mail = id_of("mail");
  fake.before_tag = async () => {
    fake.before_tag = undefined;
    fake.remove(mail_tab);
    await assert.rejects(workspaces.create(2, "mail"), /A workspace named "mail" exists/);
  };
  await workspaces.send(1, [2], "mail");
  await settled();
  assert.equal(fake.value_of(2), mail);
  assert.equal(id_of("mail"), mail);
  assert.deepEqual(names(), ["1", "mail"]);
  assert_invariant(fake);
});

test("a tab the user activates mid-send takes the window to its workspace", async () => {
  const { fake, workspaces, settled, id_of, shown_tab } = await two_workspaces();
  fake.before_hide = () => fake.activate(2);
  await workspaces.send(1, [2], "mail");
  await settled();
  assert.deepEqual([shown_tab(), fake.window_values.get(1)], [2, id_of("mail")]);
  assert_invariant(fake);
});

test("the send list leaves out the shown workspace and keeps each number", async () => {
  const { workspaces } = await two_workspaces();
  const rows = async (window_id = 1) => (await workspaces.send_listing(window_id)).map((row) => `${row.tag} ${row.name}`);
  assert.deepEqual(await rows(), ["#2 mail"]);
  await workspaces.switch_to(1, "mail");
  assert.deepEqual(await rows(), ["#1 1"]);
  assert.deepEqual(await (await started([{}])).workspaces.send_listing(1), []);
});

// Numbers: the registry's `num`, the rows, the number keys, the reorder and the previous workspace.

const registry_of = (fake: ReturnType<typeof fake_firefox>["fake"]) => read_registry(fake.local.get(WORKSPACES_STORAGE_KEY));
const numbers_of = (fake: ReturnType<typeof fake_firefox>["fake"]) => registry_of(fake).map((entry) => [entry.name, entry.num]);
const assert_unique_numbers = (fake: ReturnType<typeof fake_firefox>["fake"]) => {
  for (const written of fake.registry_log) {
    const nums = written.flatMap((entry) => (entry.num === undefined ? [] : [entry.num]));
    assert.equal(new Set(nums).size, nums.length, `a write holds a number twice: ${JSON.stringify(written)}`);
  }
};
// For steps that renumber nothing: a workspace keeps its name and number from its first write on.
const assert_kept = (fake: ReturnType<typeof fake_firefox>["fake"]) => {
  assert_unique_numbers(fake);
  const first_written = new Map<string, WorkspaceEntry>();
  for (const entry of fake.registry_log.flat()) {
    if (!first_written.has(entry.id)) first_written.set(entry.id, entry);
    assert.deepEqual(entry, first_written.get(entry.id), "a later write changed the name or the number");
  }
  assert.deepEqual(
    registry_of(fake).map((entry) => entry.id).toSorted(),
    [...first_written.keys()].toSorted(),
    "a later write lost a workspace",
  );
};
const two_windows_option = { windows: [{ id: 1, incognito: false }, { id: 2, incognito: false }] };

test("a registry with no numbers gets them in creation order in one write, and a dead entry first shifts none", async () => {
  const registry = [{ id: "old", name: "old" }, { id: "mail", name: "mail" }, { id: "news", name: "news" }];
  const { fake } = await started([{ value: "mail" }, { value: "news", hidden: true }], { windows: [{ id: 1, incognito: false, value: "mail" }], registry });
  assert.deepEqual(numbers_of(fake), [["old", undefined], ["mail", 1], ["news", 2]]);
  assert.equal(fake.registry_writes, 1);
});

test("a registry that is all numbered reads no other window and writes nothing on a reconcile", async () => {
  const { fake, deps, workspaces } = await two_windows();
  const writes = fake.registry_writes;
  const read_windows: number[] = [];
  const tabs_of = deps.tabs_of;
  deps.tabs_of = (window_id) => (read_windows.push(window_id), tabs_of(window_id));
  await workspaces.reconcile(2);
  assert.deepEqual([...new Set(read_windows)], [2]);
  assert.equal(fake.registry_writes, writes);
});

test("a number stays with its workspace through a rename and a move to another window", async () => {
  const { fake, workspaces } = await two_windows();
  assert.deepEqual(numbers_of(fake), [["1", 1], ["mail", 2], ["docs", 3]]);
  await workspaces.rename(2, "papers");
  await workspaces.bring(1, "mail");
  await settle_all(workspaces);
  assert.deepEqual(numbers_of(fake).filter(([name]) => name !== "4"), [["1", 1], ["mail", 2], ["papers", 3]]);
  assert.deepEqual((await workspaces.rows(1)).filter((row) => row.here).map((row) => [row.num, row.name]), [[2, "mail"], [4, "4"]]);
});

test("a new workspace takes the lowest number no workspace with an open tab holds, and the dead entry loses its number", async () => {
  const registry = [{ id: "x", name: "x", num: 1 }, { id: "y", name: "y", num: 2 }, { id: "z", name: "z", num: 3 }];
  const { fake, workspaces } = await started([{}], { registry });
  await workspaces.create(1, "");
  assert.deepEqual(numbers_of(fake), [["x", undefined], ["y", undefined], ["z", 3], ["1", 1], ["2", 2]]);
});

test("when all nine numbers are held by open workspaces the next one is 10", async () => {
  const letters = ["a", "b", "c", "d", "e", "f", "g", "h", "i"];
  const registry = letters.map((id, at) => ({ id, name: id, num: at + 1 }));
  const { fake, workspaces } = await started(letters.map((id, at) => ({ value: id, hidden: at > 0 })), { windows: [{ id: 1, incognito: false, value: "a" }], registry });
  await workspaces.create(1, "");
  assert.deepEqual(registry_of(fake).at(-1), { id: "w1", name: "10", num: 10 });
});

test("a dead entry keeps its number when its tabs return and nobody took it, else it gets the lowest free number", async () => {
  const kept = await started([{ value: "mail" }], { windows: [{ id: 1, incognito: false, value: "mail" }], registry: [{ id: "old", name: "old", num: 1 }, { id: "mail", name: "mail", num: 2 }] });
  kept.fake.open({ value: "old" });
  await kept.settled();
  assert.deepEqual(numbers_of(kept.fake), [["old", 1], ["mail", 2]]);
  const taken = await started([{ value: "mail" }], { windows: [{ id: 1, incognito: false, value: "mail" }], registry: [{ id: "old", name: "old", num: 1 }, { id: "mail", name: "mail", num: 2 }] });
  await taken.workspaces.create(1, "fresh");
  assert.deepEqual(numbers_of(taken.fake), [["old", undefined], ["mail", 2], ["fresh", 1]]);
  taken.fake.open({ value: "old" });
  await taken.settled();
  assert.deepEqual(numbers_of(taken.fake), [["old", 3], ["mail", 2], ["fresh", 1]]);
});

test("with_numbers repairs a doubled number for the live holder, else the earlier one, and numbers an entry from a build without numbers", () => {
  const entry = (id: string, num?: number) => ({ id, name: id, ...(num && { num }) });
  assert.deepEqual(with_numbers([entry("a", 1), entry("b", 1), entry("c", 1)], new Set(["b", "c"])), [entry("a"), entry("b", 1), entry("c", 2)]);
  assert.deepEqual(with_numbers([entry("a", 1), entry("b", 1)], new Set()), [entry("a", 1), entry("b")]);
  assert.deepEqual(with_numbers([entry("a", 2), entry("b")], new Set(["a", "b"])), [entry("a", 2), entry("b", 1)]);
  const settled = [entry("a", 2), entry("b", 1)];
  assert.deepEqual(
    with_numbers(settled, new Set(["a", "b"])).map((each, at) => each === settled[at]),
    [true, true],
    "entries that do not change keep their identity",
  );
  assert.deepEqual(read_registry({ v: 1, workspaces: [{ id: "a", name: "a", num: 0 }, { id: "b", name: "b", num: 1.5 }, { id: "c", name: "c", num: 2 }] }), [entry("a"), entry("b"), entry("c", 2)]);
});

test("two windows that create at once get distinct numbers, whatever the gap, and each workspace keeps the one it was given", async () => {
  await at_every_point(40, async (gap) => {
    const { fake, workspaces } = await started([{}, { window_id: 2, active: true }], two_windows_option);
    await Promise.all([workspaces.create(1, "a"), after_turns(gap, () => workspaces.create(2, "b"))]);
    assert_kept(fake);
    const nums = registry_of(fake).map((entry) => entry.num);
    assert.deepEqual(nums.toSorted(), [1, 2, 3, 4], `gap ${gap}`);
    assert.deepEqual(registry_of(fake).map((entry) => entry.name).toSorted(), ["1", "3", "a", "b"], `gap ${gap}`);
  });
});

test("a create in one window races a reconcile in another that numbers an old entry, whatever the gap", async () => {
  await at_every_point(40, async (gap) => {
    const { fake, workspaces } = await started([{ value: "old" }, { window_id: 2, active: true }], { windows: [{ id: 1, incognito: false, value: "old" }, { id: 2, incognito: false }], registry: [{ id: "old", name: "old", num: 1 }] });
    fake.local.set(WORKSPACES_STORAGE_KEY, { v: 1, workspaces: [{ id: "old", name: "old" }] });
    fake.registry_log.length = 0;
    await Promise.all([workspaces.create(2, "fresh"), after_turns(gap, () => workspaces.reconcile(1))]);
    assert_kept(fake);
    assert.deepEqual(numbers_of(fake), [["old", 1], ["2", 2], ["fresh", 3]], `gap ${gap}: the old live entry is numbered first, in creation order`);
  });
});

test("a reconcile repairs a number two live workspaces hold, in one write", async () => {
  const { fake, workspaces } = await two_windows();
  fake.local.set(WORKSPACES_STORAGE_KEY, { v: 1, workspaces: registry_of(fake).map((entry) => (entry.name === "docs" ? { ...entry, num: 1 } : entry)) });
  fake.registry_log.length = 0;
  await workspaces.reconcile(2);
  assert.deepEqual(numbers_of(fake), [["1", 1], ["mail", 2], ["docs", 3]]);
  assert.equal(fake.registry_log.length, 1);
});

test("the rows and the number keys read missing and doubled numbers as the next reconcile will write them", async () => {
  for (const stored_num of [undefined, 2]) {
    const { fake, workspaces, id_of } = await two_windows();
    fake.local.set(WORKSPACES_STORAGE_KEY, { v: 1, workspaces: registry_of(fake).map(({ num: _num, ...entry }) => (stored_num === undefined ? entry : { ...entry, num: stored_num })) });
    fake.registry_log.length = 0;
    const rows = (await workspaces.rows(2)).map((row) => [row.name, row.num]);
    await workspaces.go_to_number(2, rows.find(([name]) => name === "mail")![1] as number);
    assert.equal(fake.window_values.get(2), id_of("mail"), "the key showed the workspace of the row");
    assert.deepEqual(rows.toSorted(), numbers_of(fake).toSorted());
  }
});

test("a workspace that ends takes its number with it, and an undone close brings a new name and the lowest free number", async () => {
  const { fake, workspaces, settled, id_of } = await started([{}]);
  await workspaces.create(1, "mail");
  await settled();
  const mail = id_of("mail")!;
  const mail_tab = fake.state.find((tab) => tab.value === mail)!.id;
  await workspaces.switch_to(1, "1");
  await settled();
  fake.remove(mail_tab);
  await settled();
  assert.deepEqual(numbers_of(fake), [["1", 1]]);
  fake.activate(fake.open({ value: mail }));
  await settled();
  assert.deepEqual(registry_of(fake).find((entry) => entry.id === mail), { id: mail, name: "2", num: 2 });
});

test("rows start every window's read before any read ends", async () => {
  const { deps, workspaces } = await two_windows();
  await workspaces.create(1, "own");
  let running = 0;
  let most_at_once = 0;
  const tab_facts = deps.tab_facts;
  deps.tab_facts = async (window_id) => {
    running += 1;
    most_at_once = Math.max(most_at_once, running);
    await pass_turns(20);
    running -= 1;
    return tab_facts(window_id);
  };
  assert.equal((await workspaces.rows(1)).length, 5);
  assert.equal(most_at_once, 2);
});

test("rows give the count without pinned tabs and a sound mark, and say which row another window shows", async () => {
  const { fake, workspaces } = await two_windows();
  fake.state.find((tab) => tab.window_id === 2 && tab.value !== undefined && tab.hidden)!.audible = true;
  const rows = await workspaces.rows(1);
  assert.deepEqual(rows.map((row) => [row.num, row.name, row.count, row.sound, row.here, row.muted]), [[1, "1", 1, true, false, false], [2, "mail", 4, false, false, false], [3, "docs", 1, false, false, true]]);
  assert.equal((await workspaces.rows(2)).find((row) => row.name === "docs")?.muted, false, "the window that shows it does not see it muted");
});

test("a number key for a workspace another window shows is refused with no focus call and nothing moves", async () => {
  const { fake, workspaces } = await two_windows();
  await assert.rejects(workspaces.go_to_number(1, 3), /Workspace docs is shown in another window/);
  await assert.rejects(workspaces.go_to_number(1, 9), /No workspace with number 9/);
  assert.deepEqual(fake.log.filter((line) => line.startsWith("focus") || line.startsWith("move")), []);
});

test("a number key for a workspace another window hides moves it here and starts a dormant window's first workspace", async () => {
  const { fake, workspaces, id_of } = await two_windows();
  const created = await workspaces.go_to_number(1, 2);
  await settle_all(workspaces);
  assert.equal(created?.first, "4");
  assert.equal(fake.window_values.get(1), id_of("mail"));
});

test("a workspace with tabs in two windows (a move cut short) switches here by its number and is not muted", async () => {
  const { fake, workspaces, id_of } = await two_windows();
  await workspaces.create(1, "own");
  await settle_all(workspaces);
  const docs = id_of("docs")!;
  fake.open({ window_id: 1, value: docs, hidden: true });
  const row = (await workspaces.rows(1)).find((each) => each.name === "docs")!;
  assert.deepEqual([row.here, row.muted], [true, false]);
  await workspaces.go_to_number(1, row.num);
  assert.equal(fake.window_values.get(1), docs);
});

test("a number key waits behind a turn while the other window swaps numbers, and shows the workspace that held the number when the key ran", async () => {
  const { fake, workspaces, id_of } = await two_windows();
  let open_gate = () => {};
  const gate = new Promise<void>((resolve) => (open_gate = resolve));
  let held = false;
  fake.before_tag = async () => {
    if (held) return;
    held = true;
    await gate;
  };
  const slow = workspaces.create(1, "slow");
  await pass_turns(60);
  const key = workspaces.go_to_number(1, 2);
  await pass_turns(60);
  const swap = await workspaces.reorder(2, { kind: "set", number: 2 });
  assert.match(swap, /docs is now number 2, mail is number 3/);
  open_gate();
  await Promise.all([slow, key]);
  await settle_all(workspaces);
  assert.equal(fake.window_values.get(1), id_of("mail"), "the key showed mail, which held number 2 when it ran");
  assert.equal(registry_of(fake).find((entry) => entry.name === "mail")!.num, 3);
});

for (const read of [1, 2, 3]) {
  test(`a swap of two default-named workspaces after registry read ${read} of a number key, which exchanges their names too, does not change the key's target`, async () => {
    const { fake, workspaces, id_of } = await started([{}, { window_id: 2, active: true }], two_windows_option);
    await workspaces.create(2, "");
    await settle_all(workspaces);
    assert.deepEqual(numbers_of(fake), [["1", 1], ["2", 2]]);
    await workspaces.switch_to(2, "1");
    await settle_all(workspaces);
    const held_two = id_of("2")!;
    let reads = 0;
    fake.after_registry_read = () => {
      reads += 1;
      if (reads !== read) return;
      const [one, two] = registry_of(fake);
      fake.local.set(WORKSPACES_STORAGE_KEY, { v: 1, workspaces: [{ ...one, name: "2", num: 2 }, { ...two, name: "1", num: 1 }] });
    };
    await workspaces.go_to_number(1, 2);
    fake.after_registry_read = undefined;
    assert.equal(fake.window_values.get(1), held_two, "the workspace that held number 2 when the key ran moved here");
  });
}

test("a number key that waits behind a turn while the other window swaps 1 and 2 shows the one that held 2, though the names swapped too", async () => {
  const { fake, workspaces, id_of } = await started([{}, { window_id: 2, active: true }], two_windows_option);
  await workspaces.create(2, "");
  await workspaces.create(1, "own");
  await workspaces.switch_to(2, "1");
  await settle_all(workspaces);
  const held_two = id_of("2")!;
  let open_gate = () => {};
  const gate = new Promise<void>((resolve) => (open_gate = resolve));
  fake.before_tag = () => gate;
  const slow = workspaces.create(1, "slow");
  await pass_turns(80);
  const key = workspaces.go_to_number(1, 2);
  await pass_turns(80);
  assert.match(await workspaces.reorder(2, { kind: "set", number: 2 }), /2 is now number 2, 1 is number 1/);
  assert.equal(id_of("1"), held_two, "the swap exchanged the names");
  fake.before_tag = undefined;
  open_gate();
  await Promise.all([slow, key]);
  await settle_all(workspaces);
  assert.equal(fake.window_values.get(1), held_two);
});

test("a number key whose workspace moves to another window while it waits for its turn refuses", async () => {
  const { fake, workspaces, id_of } = await two_windows();
  await workspaces.create(1, "own");
  await settle_all(workspaces);
  const first_tab = fake.state.find((tab) => tab.value === id_of("4"))!.id;
  let open_gate = () => {};
  const gate = new Promise<void>((resolve) => (open_gate = resolve));
  let held = false;
  fake.before_tag = async () => {
    if (held) return;
    held = true;
    await gate;
  };
  const slow = workspaces.create(1, "slow");
  await pass_turns(60);
  const moved = workspaces.bring(2, "4");
  await pass_turns(60);
  const key = workspaces.go_to_number(1, 4);
  const refused = assert.rejects(key, /Workspace "4" is not in this window/);
  await pass_turns(60);
  open_gate();
  await Promise.all([slow, moved, refused]);
  await settle_all(workspaces);
  assert.equal(fake.state.find((tab) => tab.id === first_tab)!.window_id, 2);
  assert.equal(fake.window_values.get(2), id_of("4"));
});

// reorder_numbers, as the pure function.
const live_entry = (num: number, name: string, id = name) => ({ id, name, num });
const reordered = (entries: WorkspaceEntry[], live: string[], current: string, plan: Parameters<typeof reorder_numbers>[3]) => reorder_numbers(entries, { live: new Set(live), named: new Set(live) }, current, plan);
const summary = (result: ReturnType<typeof reorder_numbers>) => result.entries?.map((entry) => [entry.name, entry.num]);

test("reorder_numbers swaps with the nearest live workspace and leaves gaps and dead entries alone", () => {
  const entries = [live_entry(1, "a"), live_entry(4, "b"), live_entry(7, "c"), live_entry(5, "dead")];
  const live = ["a", "b", "c"];
  const swap = reordered(entries, live, "a", { kind: "shift", direction: "later", steps: 1 });
  assert.deepEqual(summary(swap), [["a", 4], ["b", 1], ["c", 7], ["dead", 5]]);
  assert.equal(swap.text, "Workspace a is now number 4, b is number 1");
});

test("reorder_numbers stops at the end with a refusal, and a count past the end moves as far as it can", () => {
  const entries = [live_entry(1, "a"), live_entry(2, "b"), live_entry(3, "c")];
  const end = reordered(entries, ["a", "b", "c"], "c", { kind: "shift", direction: "later", steps: 1 });
  assert.deepEqual([end.refused, end.entries, end.text], [true, undefined, "c is already the last"]);
  assert.equal(reordered(entries, ["a", "b", "c"], "a", { kind: "shift", direction: "earlier", steps: 1 }).text, "a is already the first");
  assert.deepEqual(summary(reordered(entries, ["a", "b", "c"], "a", { kind: "shift", direction: "later", steps: 9 })), [["a", 3], ["b", 1], ["c", 2]]);
});

test("reorder_numbers carries a count: the mover takes the Nth number and each workspace passed takes the one before it", () => {
  const entries = [live_entry(1, "a"), live_entry(2, "b"), live_entry(3, "c"), live_entry(4, "d")];
  assert.deepEqual(summary(reordered(entries, ["a", "b", "c", "d"], "a", { kind: "shift", direction: "later", steps: 3 })), [["a", 4], ["b", 1], ["c", 2], ["d", 3]]);
  assert.deepEqual(summary(reordered(entries, ["a", "b", "c", "d"], "d", { kind: "shift", direction: "earlier", steps: 2 })), [["a", 1], ["b", 3], ["c", 4], ["d", 2]]);
});

test("reorder_numbers skips a workspace with no open tab as a partner, and a number only a dead entry held counts as free", () => {
  const entries = [live_entry(1, "a"), live_entry(2, "dead"), live_entry(3, "c")];
  assert.deepEqual(summary(reordered(entries, ["a", "c"], "a", { kind: "shift", direction: "later", steps: 1 })), [["a", 3], ["dead", 2], ["c", 1]]);
  const taken = reordered(entries, ["a", "c"], "a", { kind: "set", number: 2 });
  assert.deepEqual(summary(taken), [["a", 2], ["dead", undefined], ["c", 3]]);
  assert.equal(taken.text, "Workspace a is now number 2");
});

test("reorder_numbers sets a free number, swaps with a live holder and gives a notice for the same number", () => {
  const entries = [live_entry(1, "a"), live_entry(2, "b")];
  assert.deepEqual(summary(reordered(entries, ["a", "b"], "a", { kind: "set", number: 9 })), [["a", 9], ["b", 2]]);
  assert.deepEqual(summary(reordered(entries, ["a", "b"], "a", { kind: "set", number: 2 })), [["a", 2], ["b", 1]]);
  const same = reordered(entries, ["a", "b"], "a", { kind: "set", number: 1 });
  assert.deepEqual([same.refused, same.entries, same.text], [false, undefined, "a is already number 1"]);
});

test("reorder_numbers renames a workspace named by its number, and keeps a name another entry ends up with", () => {
  const names = (entries: WorkspaceEntry[], current: string, steps: number) => summary(reordered(entries, entries.map((entry) => entry.id), current, { kind: "shift", direction: "later", steps }))?.map(([name]) => name);
  assert.deepEqual(names([live_entry(1, "1"), live_entry(2, "2")], "1", 1), ["2", "1"], "two unnamed workspaces exchange names");
  assert.deepEqual(names([live_entry(1, "1"), live_entry(2, "mail")], "1", 1), ["2", "mail"]);
  assert.deepEqual(names([live_entry(1, "mail"), live_entry(2, "2")], "mail" , 1), ["mail", "1"]);
  const first = names([live_entry(1, "1"), live_entry(2, "3"), live_entry(3, "news")], "1", 2);
  assert.deepEqual(first, ["1", "3", "news"], "the user's name 3 stays, so the first keeps 1");
  const second = names([live_entry(1, "1"), live_entry(2, "mail"), live_entry(3, "3"), live_entry(9, "2")], "1", 2);
  assert.deepEqual(second, ["1", "mail", "3", "2"]);
  for (const result of [first, second]) assert.equal(new Set(result?.map((name) => name?.toLowerCase())).size, result?.length);
});

test("a reorder is one registry write, and the numbers stay unique", async () => {
  const { fake, workspaces } = await two_windows();
  const before = fake.registry_writes;
  await workspaces.reorder(2, { kind: "shift", direction: "earlier", steps: 2 });
  assert.equal(fake.registry_writes - before, 1);
  const nums = registry_of(fake).map((entry) => entry.num);
  assert.equal(new Set(nums).size, nums.length);
  assert.deepEqual(numbers_of(fake), [["2", 2], ["mail", 3], ["docs", 1]], "the unnamed workspace takes its new number as its name");
});

test("a reorder moves no tab and makes no focus call, with a partner another window shows or hides", async () => {
  const { fake, workspaces } = await two_windows();
  await workspaces.create(1, "own");
  await settle_all(workspaces);
  const log = fake.log.length;
  const state = structuredClone(fake.state);
  const own = registry_of(fake).find((entry) => entry.name === "own")!.num!;
  await workspaces.reorder(1, { kind: "set", number: 3 });
  assert.deepEqual(fake.log.slice(log).filter((line) => line.startsWith("focus") || line.startsWith("move") || line.startsWith("tag")), []);
  assert.deepEqual(fake.state, state);
  assert.equal(registry_of(fake).find((entry) => entry.name === "own")!.num, 3, "number 3 was held by docs, which another window shows");
  assert.equal(registry_of(fake).find((entry) => entry.name === "docs")!.num, own);
  await workspaces.reorder(1, { kind: "set", number: 2 });
  assert.equal(registry_of(fake).find((entry) => entry.name === "mail")!.num, 3, "mail is hidden in another window and takes the swap");
});

test("a partner that only a dormant window holds is never listed", async () => {
  const registry = [{ id: "a", name: "a", num: 1 }, { id: "b", name: "b", num: 2 }, { id: "ghost", name: "ghost", num: 3 }];
  const { fake, workspaces } = await started([{ value: "a" }, { value: "b", hidden: true }, { window_id: 2, hidden: true }], { windows: [{ id: 1, incognito: false, value: "a" }, { id: 2, incognito: false }], registry });
  fake.state[2]!.value = "ghost";
  assert.equal((await workspaces.rows(1)).some((row) => row.name === "ghost"), false);
  await workspaces.reorder(1, { kind: "shift", direction: "later", steps: 1 });
  assert.deepEqual(numbers_of(fake), [["a", 2], ["b", 1], ["ghost", 3]]);
  await assert.rejects(workspaces.reorder(1, { kind: "shift", direction: "later", steps: 1 }), /a is already the last/);
});

test("a window that shows a workspace with no unpinned tab finds it for w>, ws and the panel", async () => {
  const registry = [{ id: "a", name: "a", num: 1 }, { id: "b", name: "b", num: 2 }];
  const { fake, workspaces } = await started([{ pinned: true }, { window_id: 2, value: "a" }], { windows: [{ id: 1, incognito: false, value: "b" }, { id: 2, incognito: false, value: "a" }], registry });
  assert.deepEqual((await workspaces.rows(1)).map((row) => [row.name, row.count, row.here]), [["a", 1, false], ["b", 0, true]]);
  await assert.rejects(workspaces.reorder(1, { kind: "shift", direction: "later", steps: 1 }), /b is already the last/);
  await workspaces.reorder(1, { kind: "shift", direction: "earlier", steps: 1 });
  assert.deepEqual(numbers_of(fake), [["a", 2], ["b", 1]]);
  await workspaces.reorder(1, { kind: "set", number: 7 });
  assert.equal(registry_of(fake).find((entry) => entry.name === "b")!.num, 7);
});

// Window 1 shows "mail" (number 1) with only a pinned tab in view, and window 2 shows "a".
const pinned_only = () =>
  started([{ pinned: true }, { window_id: 2, value: "a", active: true }], {
    windows: [{ id: 1, incognito: false, value: "mail" }, { id: 2, incognito: false, value: "a" }],
    registry: [{ id: "mail", name: "mail", num: 1 }, { id: "a", name: "a", num: 2 }],
  });

test("a shown workspace with only pinned tabs is open in its window: its number key and ww stay on it and start no second one", async () => {
  const { fake, workspaces } = await pinned_only();
  assert.equal(await workspaces.go_to_number(1, 1), undefined);
  assert.equal(await workspaces.open(1, "Mail"), undefined);
  await settle_all(workspaces);
  assert.deepEqual([fake.window_values.get(1), numbers_of(fake)], ["mail", [["mail", 1], ["a", 2]]]);
  assert.equal(fake.state.length, 2, "no tab opened");
});

test("a shown workspace with only pinned tabs is shown elsewhere to other windows, which cannot take its name, its number or its tabs", async () => {
  const { fake, workspaces } = await pinned_only();
  await assert.rejects(workspaces.go_to_number(2, 1), /Workspace mail is shown in another window/);
  await assert.rejects(workspaces.open(2, "mail"), /Workspace mail is shown in another window/);
  await assert.rejects(workspaces.create(2, "mail"), /A workspace named "mail" exists/);
  await assert.rejects(workspaces.rename(2, "mail"), /A workspace named "mail" exists/);
  await assert.rejects(workspaces.send(2, [2], "mail"), /Workspace mail is shown in another window/);
  // The closed last tab of mail, reopened in window 2, joins the workspace shown there: followed, both windows would show mail.
  const reopened = fake.open({ window_id: 2, value: "mail" });
  fake.activate(reopened);
  await settle_all(workspaces);
  assert.deepEqual([fake.window_values.get(2), fake.value_of(reopened)], ["a", "a"]);
  assert.deepEqual([fake.window_values.get(1), numbers_of(fake)], ["mail", [["mail", 1], ["a", 2]]]);
});

for (const hidden_name of ["1", "mail"]) {
  test(`a wake counts the workspace whose hidden tab woke the window, so ${hidden_name} keeps its number and the first workspace takes the next`, async () => {
    const { fake, workspaces } = await started([{ value: "shown" }, { value: "hid", hidden: true }, { window_id: 2, active: true }], {
      windows: [{ id: 1, incognito: false, value: "shown" }, { id: 2, incognito: false }],
      registry: [{ id: "hid", name: hidden_name, num: 1 }, { id: "shown", name: "2", num: 2 }],
    });
    await fake.close_window(1, { move_hidden_to: 2 });
    await pass_turns(60);
    await settle_all(workspaces);
    assert.deepEqual(numbers_of(fake), [[hidden_name, 1], ["2", 2]]);
    assert.equal(fake.window_values.get(2), "w1", "the number 2 is the first workspace's, and the closed window's entry dropped");
  });

  test(`a create in a dormant window that received a hidden tab of ${hidden_name} leaves that workspace its number`, async () => {
    const { fake, workspaces, settled } = await started([{}, { hidden: true }], { registry: [{ id: "hid", name: hidden_name, num: 1 }] });
    fake.state[1]!.value = "hid";
    const { first, name } = await workspaces.create(1, "");
    await settled();
    assert.deepEqual([first, name], ["2", "3"]);
    assert.deepEqual(numbers_of(fake), [[hidden_name, 1], ["2", 2], ["3", 3]]);
  });
}

test("an id with no entry is numbered after the entries that lack a number, by a reconcile, a rename and a reorder", async () => {
  const windows = [{ id: 1, incognito: false, value: "lost" }];
  const reconciled = await started([{ value: "lost" }, { value: "mail", hidden: true }], { windows, registry: [{ id: "mail", name: "mail" }] });
  assert.deepEqual(registry_of(reconciled.fake), [{ id: "mail", name: "mail", num: 1 }, { id: "lost", name: "2", num: 2 }]);
  for (const step of ["rename", "reorder"] as const) {
    const { fake, workspaces } = await started([{ value: "lost" }, { value: "mail", hidden: true }], { windows, registry: [] });
    fake.local.set(WORKSPACES_STORAGE_KEY, { v: 1, workspaces: [{ id: "mail", name: "mail" }] });
    fake.registry_log.length = 0;
    await (step === "rename" ? workspaces.rename(1, "docs") : workspaces.reorder(1, { kind: "set", number: 5 }));
    assert.deepEqual(
      fake.registry_log[0]!.map((entry) => [entry.id, entry.num]),
      [["mail", 1], ["lost", step === "rename" ? 2 : 5]],
      step,
    );
  }
});

test("a default name follows its number past a workspace with no open tab, whose entry drops, but not past a tab in a dormant window", async () => {
  const entries = [live_entry(1, "1"), { id: "dead", name: "2" }, live_entry(2, "news")];
  assert.deepEqual(summary(reordered(entries, ["1", "news"], "1", { kind: "shift", direction: "later", steps: 1 })), [["2", 2], ["news", 1]]);
  const registry = [{ id: "a", name: "1", num: 1 }, { id: "closed", name: "2", num: 2 }];
  const windows = [{ id: 1, incognito: false, value: "a" }, { id: 2, incognito: false }];
  const dead = await started([{ value: "a" }, { window_id: 2 }], { windows, registry });
  await dead.workspaces.reorder(1, { kind: "set", number: 2 });
  assert.deepEqual(numbers_of(dead.fake), [["2", 2]]);
  await dead.workspaces.create(1, "");
  assert.deepEqual(numbers_of(dead.fake), [["2", 2], ["1", 1]], "the next workspace has the number its name says");
  const dormant = await started([{ value: "a" }, { window_id: 2, active: true }], { windows, registry });
  dormant.fake.state[1]!.value = "closed";
  await dormant.workspaces.reorder(1, { kind: "set", number: 2 });
  assert.deepEqual(numbers_of(dormant.fake), [["1", 2], ["2", undefined]], "the tab in the dormant window keeps the name of its workspace");
});

// The second step starts at every point of the first, so no interleaving is missed. Every registry write is checked, because the reconcile
// after a step gives a lost or numberless workspace a number again.
const at_every_point = async (points: number, race: (gap: number) => Promise<void>) => {
  for (let gap = 0; gap < points; gap += 1) await race(gap);
};
const after_turns = async <T>(gap: number, step: () => Promise<T>): Promise<T> => (await pass_turns(gap), step());

test("a reorder races a create in the other window and a rename, and no write is lost or doubles a number", async () => {
  await at_every_point(40, async (gap) => {
    const { fake, workspaces } = await two_windows();
    const [docs] = registry_of(fake).filter((entry) => entry.name === "docs");
    await Promise.all([workspaces.create(1, "late"), after_turns(gap, () => workspaces.reorder(2, { kind: "set", number: 42 }))]);
    assert_unique_numbers(fake);
    assert.equal(registry_of(fake).find((entry) => entry.id === docs!.id)?.num, 42, `gap ${gap}: the reorder was lost`);
    assert.ok(registry_of(fake).some((entry) => entry.name === "late"), `gap ${gap}: the create was lost`);
    await Promise.all([workspaces.rename(1, "later"), after_turns(gap, () => workspaces.reorder(2, { kind: "set", number: 43 }))]);
    assert_unique_numbers(fake);
    assert.deepEqual([registry_of(fake).find((entry) => entry.id === docs!.id)?.num, registry_of(fake).some((entry) => entry.name === "later")], [43, true], `gap ${gap}: a rename or a reorder was lost`);
  });
});

test("a reorder races a reconcile in the other window that numbers an old entry, and neither write is lost", async () => {
  await at_every_point(40, async (gap) => {
    const { fake, workspaces, id_of } = await two_windows();
    await workspaces.create(1, "own");
    await settle_all(workspaces);
    const docs = id_of("docs")!;
    fake.local.set(WORKSPACES_STORAGE_KEY, { v: 1, workspaces: registry_of(fake).map(({ num, ...entry }) => (entry.name === "own" ? entry : { ...entry, num: num! })) });
    fake.registry_log.length = 0;
    await Promise.all([workspaces.reconcile(1), after_turns(gap, () => workspaces.reorder(2, { kind: "set", number: 42 }))]);
    assert_unique_numbers(fake);
    assert.equal(registry_of(fake).find((entry) => entry.id === docs)?.num, 42, `gap ${gap}: the reorder was lost`);
    assert.equal(registry_of(fake).every((entry) => entry.num !== undefined), true, `gap ${gap}: an entry has no number`);
  });
});

test("a reorder in a window with no workspaces or a private window refuses and starts no workspace", async () => {
  const { fake, workspaces } = await started([{}, { window_id: 3 }], { windows: [{ id: 1, incognito: false }, { id: 3, incognito: true }] });
  await assert.rejects(workspaces.reorder(1, { kind: "set", number: 2 }), new RegExp(NO_WORKSPACES.replace(/[.:]/g, ".")));
  await assert.rejects(workspaces.reorder(3, { kind: "set", number: 2 }), /not available in private windows/);
  await assert.rejects(workspaces.last(1), new RegExp(NO_WORKSPACES.replace(/[.:]/g, ".")));
  await assert.rejects(workspaces.last(3), /not available in private windows/);
  assert.equal(fake.window_values.get(1), undefined);
  assert.equal(fake.registry_writes, 0);
});

// The previous workspace.

const with_three = async () => {
  const harness = await started([{}]);
  await harness.workspaces.create(1, "b");
  await harness.workspaces.create(1, "c");
  await harness.settled();
  return harness;
};
const shown_name = (harness: Awaited<ReturnType<typeof started>>) => harness.names()[harness.fake.window_values.get(1) === harness.id_of("1") ? 0 : harness.names().findIndex((name) => harness.id_of(name) === harness.fake.window_values.get(1))];

test("wl goes back to the previous workspace and a second wl returns, per window", async () => {
  const harness = await with_three();
  const { workspaces } = harness;
  assert.equal(shown_name(harness), "c");
  await workspaces.last(1);
  assert.equal(shown_name(harness), "b");
  await workspaces.last(1);
  assert.equal(shown_name(harness), "c");
  await workspaces.switch_to(1, "1");
  await workspaces.last(1);
  assert.equal(shown_name(harness), "c");
});

test("each window keeps its own previous workspace", async () => {
  const { fake, workspaces, id_of } = await two_windows();
  await workspaces.create(1, "own");
  await workspaces.create(1, "more");
  await settle_all(workspaces);
  const previous_in_2 = fake.previous_values.get(2);
  await workspaces.last(1);
  assert.equal(fake.window_values.get(1), id_of("own"));
  assert.equal(fake.previous_values.get(2), previous_in_2, "a switch in window 1 leaves window 2's previous alone");
  await workspaces.last(2);
  assert.equal(fake.window_values.get(2), previous_in_2);
  assert.equal(fake.window_values.get(1), id_of("own"));
});

test("every switch path writes the previous workspace: ww, the number key, wn, wx, a reconcile that follows a tab", async () => {
  const harness = await with_three();
  const { fake, workspaces, id_of, settled } = harness;
  await workspaces.open(1, "b");
  assert.equal(fake.previous_values.get(1), id_of("c"), "ww");
  await workspaces.go_to_number(1, 1);
  assert.equal(fake.previous_values.get(1), id_of("b"), "a number key");
  await workspaces.create(1, "d");
  assert.equal(fake.previous_values.get(1), id_of("1"), "wn");
  const d = id_of("d");
  await workspaces.close(1, "");
  assert.equal(fake.previous_values.get(1), d, "wx leaves the closed workspace, which ended");
  await settled();
  const shown_before = fake.window_values.get(1);
  const other = ["1", "b", "c"].map(id_of).find((id) => id !== shown_before)!;
  fake.activate(fake.state.find((tab) => tab.value === other)!.id);
  await settled();
  assert.equal(fake.window_values.get(1), other);
  assert.equal(fake.previous_values.get(1), shown_before, "the reconcile that follows a tab wrote the workspace it left");
});

test("wl falls back to the workspace used last when the previous one ended, and refuses with one workspace", async () => {
  const { fake, workspaces, id_of, settled } = await with_three();
  await workspaces.close(1, "");
  await settled();
  assert.equal(fake.window_values.get(1), id_of("b"));
  await workspaces.last(1);
  assert.equal(fake.window_values.get(1), id_of("1"), "the previous workspace c ended, so the one used last is shown");
  await workspaces.close(1, "");
  await settled();
  await assert.rejects(workspaces.last(1), /This window has no other workspace/);
});

test("wl falls back when the previous workspace moved to another window", async () => {
  const { fake, workspaces, id_of } = await two_windows();
  await workspaces.create(1, "own");
  await workspaces.create(1, "more");
  await settle_all(workspaces);
  assert.equal(fake.previous_values.get(1), id_of("own"));
  await workspaces.bring(2, "own");
  await settle_all(workspaces);
  await workspaces.last(1);
  assert.equal(fake.window_values.get(1), id_of("4"), "own left, so the other workspace of this window is shown");
});

test("wl after a bring goes back to the workspace the bring left", async () => {
  const { fake, workspaces, id_of } = await two_windows();
  await workspaces.create(1, "own");
  await workspaces.bring(1, "mail");
  assert.deepEqual([fake.window_values.get(1), fake.previous_values.get(1)], [id_of("mail"), id_of("own")]);
  await workspaces.last(1);
  assert.equal(fake.window_values.get(1), id_of("own"));
  await workspaces.last(1);
  assert.equal(fake.window_values.get(1), id_of("mail"));
});

test("wl after a send that starts a dormant window: back to the first workspace when the window followed, and to the target when it stayed", async () => {
  const followed = await started([{}, {}]);
  await followed.workspaces.send(1, [1], "mail", { follow: true });
  assert.deepEqual([followed.fake.window_values.get(1), followed.fake.previous_values.get(1)], [followed.id_of("mail"), followed.id_of("1")]);
  await followed.workspaces.last(1);
  assert.equal(followed.fake.window_values.get(1), followed.id_of("1"));
  const stayed = await started([{}, {}]);
  await stayed.workspaces.send(1, [2], "mail");
  assert.deepEqual([stayed.fake.window_values.get(1), stayed.fake.previous_values.get(1)], [stayed.id_of("1"), undefined]);
  await stayed.workspaces.last(1);
  assert.equal(stayed.fake.window_values.get(1), stayed.id_of("mail"), "with no previous workspace the one used last is shown");
  const whole = await started([{}]);
  await whole.workspaces.send(1, [1], "mail");
  assert.equal(whole.fake.previous_values.get(1), undefined);
  await assert.rejects(whole.workspaces.last(1), /no other workspace/);
});

test("wl right after a send into a hidden workspace goes to the previous workspace, not the one that got the tab", async () => {
  const harness = await with_three();
  const { fake, workspaces, id_of } = harness;
  await workspaces.switch_to(1, "b");
  await workspaces.switch_to(1, "c");
  fake.open();
  const extra = fake.state.at(-1)!.id;
  await workspaces.send(1, [extra], "1");
  await workspaces.last(1);
  assert.equal(fake.window_values.get(1), id_of("b"));
});

test("the previous workspace is written before the active one, and none for a window's first workspace", async () => {
  const { fake, workspaces, id_of } = await started([{}]);
  await workspaces.create(1, "b");
  const lines = fake.log.filter((line) => line.startsWith("previous") || line.startsWith("window"));
  assert.deepEqual(lines, [`window ${id_of("1")}`, `previous ${id_of("1")}`, `window ${id_of("b")}`]);
});

// The background dies at one browser call of a switch from c to 1, and a new one starts on what the dead one had stored.
async function crash_in_switch(call: "write_active" | "activate") {
  const { fake, deps, workspaces, id_of } = await with_three();
  assert.equal(fake.previous_values.get(1), id_of("b"));
  const works = deps[call];
  let died = () => {};
  const dead = new Promise<void>((resolve) => (died = resolve));
  deps[call] = () => (died(), new Promise<never>(() => {}));
  void workspaces.switch_to(1, "1");
  await dead;
  (deps[call] as unknown) = works;
  const restarted = create_workspaces(deps);
  return { fake, id_of, restarted };
}

test("a crash after the previous workspace is written and before the shown one leaves both equal, which counts as none", async () => {
  const { fake, id_of, restarted } = await crash_in_switch("write_active");
  assert.deepEqual([fake.previous_values.get(1), fake.window_values.get(1)], [id_of("c"), id_of("c")]);
  await restarted.reconcile(1);
  await restarted.last(1);
  assert.equal(fake.window_values.get(1), id_of("b"), "the workspace used last");
  assert_invariant(fake);
});

test("a crash between the shown workspace and the tab activation: the reconcile undoes the switch, and its target, never shown, is a harmless previous", async () => {
  const { fake, id_of, restarted } = await crash_in_switch("activate");
  assert.deepEqual([fake.previous_values.get(1), fake.window_values.get(1)], [id_of("c"), id_of("1")]);
  await restarted.reconcile(1);
  assert.deepEqual([fake.previous_values.get(1), fake.window_values.get(1)], [id_of("1"), id_of("c")]);
  assert_invariant(fake);
  await restarted.last(1);
  assert.equal(fake.window_values.get(1), id_of("1"));
  await restarted.last(1);
  assert.deepEqual([fake.previous_values.get(1), fake.window_values.get(1)], [id_of("1"), id_of("c")], "the next switches write the right one");
  assert_invariant(fake);
});

// Window 1 holds "1" (hidden) and "a" (shown). Window 2 holds "2" (hidden) and "b" (shown).
async function picker_windows() {
  const harness = await started([{}, { window_id: 2, active: true }], { windows: [{ id: 1, incognito: false }, { id: 2, incognito: false }] });
  await harness.workspaces.create(1, "a");
  await harness.workspaces.create(2, "b");
  await settle_all(harness.workspaces);
  return harness;
}

test("a picker row says what the workspace holds: count, sound, group names with a rest, the last used tab and its age", async () => {
  const { fake, workspaces } = await picker_windows();
  const a_tabs = fake.state.filter((tab) => tab.window_id === 1 && tab.value === fake.state.find((each) => each.window_id === 1 && each.active)!.value);
  const group_ids = [11, 12, 13];
  group_ids.forEach((group_id, at) => {
    fake.group_titles.set(group_id, ["Work", "Mail", "News"][at]!);
    fake.open({ window_id: 1, group_id, title: `tab ${at}`, last_accessed: Date.now() - (at + 5) * 60_000, audible: at === 1, value: a_tabs[0]!.value });
  });
  const row = (await workspaces.listing(2)).find((item) => item.name === "a")!;
  assert.match(row.description, /^shown in another window, 4 tabs, sound, groups Work, Mail \+1, last "tab 0", 5m ago$/);
  assert.equal(row.muted, true);
});

test("a long last title is cut without splitting a surrogate pair, and a row of one tab says tab", () => {
  const item = (last_title: string) => picker_item({ id: "x", num: 1, name: "x", count: 1, sound: false, here: true, current: false, muted: false, detail: { groups: [], last_title, last_used: undefined } }, 0);
  assert.equal(item("t".repeat(80)).description, `1 tab, last "${"t".repeat(39)}…"`);
  assert.doesNotMatch(item(`${"t".repeat(38)}\u{1F600}${"t".repeat(5)}`).description, /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/);
});

test("a picker row leads with the number, the sound flag and the last tab's favicon", () => {
  const row = { id: "x", num: 3, name: "x", count: 1, here: true, current: false, muted: false, detail: { groups: [], last_title: "t", last_used: undefined, last_favicon: "data:image/png;base64,AA" } };
  assert.deepEqual(picker_item({ ...row, sound: true }, 0).lead, { num: 3, sound: true, favicon: "data:image/png;base64,AA" });
  assert.deepEqual(picker_item({ ...row, sound: false, detail: { groups: [], last_title: "t", last_used: undefined } }, 0).lead, { num: 3 });
  assert.deepEqual(picker_item({ ...row, sound: false, current: true }, 0).lead, { num: 3, current: true, favicon: "data:image/png;base64,AA" });
});

test("the row of the workspace this window shows is current, and one another window shows is not", async () => {
  const { workspaces } = await picker_windows();
  const names = async (asker: number) => (await workspaces.listing(asker)).filter((item) => item.lead?.current).map((item) => item.name);
  assert.deepEqual(await names(1), ["a"]);
  assert.deepEqual(await names(2), ["b"]);
});

test("a picker row takes the favicon of the most recently used tab, and a favicon that is no data: image is dropped", async () => {
  const { fake, workspaces } = await picker_windows();
  const value = fake.state.find((tab) => tab.window_id === 1 && tab.active)!.value;
  const older = fake.open({ window_id: 1, value, last_accessed: Date.now(), favicon: "data:image/png;base64,OLD" });
  const newest = fake.open({ window_id: 1, value, last_accessed: Date.now() + 1, favicon: "https://example.test/icon.png" });
  const lead = async () => (await workspaces.listing(2)).find((item) => item.name === "a")!.lead;
  assert.equal((await lead())?.favicon, undefined);
  fake.state.find((tab) => tab.id === newest)!.favicon = "data:image/png;base64,NEW";
  assert.equal((await lead())?.favicon, "data:image/png;base64,NEW");
  assert.notEqual(older, newest);
});

test("a private window's tab title never reaches a list, and a private asker gets nothing", async () => {
  const { fake, workspaces } = await started([{}, {}], { windows: [{ id: 1, incognito: false }, { id: 3, incognito: true }] });
  await workspaces.create(1, "a");
  fake.open({ window_id: 3, title: "secret private page", value: fake.state.find((tab) => tab.value)!.value });
  const everything = JSON.stringify([await workspaces.listing(1), await workspaces.here_listing(1), await workspaces.send_listing(1)]);
  assert.doesNotMatch(everything, /secret/);
  assert.deepEqual(await workspaces.listing(undefined), []);
});

test("the browser's tab facts leave out a private tab even when a normal window's query returns one", async () => {
  const query = async () => [{ id: 1, incognito: true, title: "secret private page", audible: true }, { id: 2, incognito: false, title: "open page", audible: false }];
  const real = (globalThis as { browser?: unknown }).browser;
  (globalThis as { browser?: unknown }).browser = { tabs: { query } };
  try {
    const facts = await browser_workspace_deps.tab_facts(1);
    assert.deepEqual([...facts], [[2, { audible: false, title: "open page" }]]);
  } finally {
    (globalThis as { browser?: unknown }).browser = real;
  }
});

test("a window that closes during the row read leaves the list without it, and a refused facts read keeps the rows without titles", async () => {
  const { deps, workspaces } = await picker_windows();
  const gone = create_workspaces({
    ...deps,
    tabs_of: (window_id) => (window_id === 2 ? Promise.reject(new Error("Invalid window ID")) : deps.tabs_of(window_id)),
  });
  const warn = console.warn;
  console.warn = () => {};
  try {
    assert.deepEqual((await gone.listing(1)).map((row) => row.name), ["1", "a"]);
  } finally {
    console.warn = warn;
  }
  const refused = create_workspaces({ ...deps, tab_facts: () => Promise.reject(new Error("Invalid window ID")), group_titles: () => Promise.reject(new Error("Invalid window ID")) });
  assert.deepEqual((await refused.listing(1)).map((row) => row.name), (await workspaces.listing(1)).map((row) => row.name));
});

test("a tab with no facts (it closed after the tab read) stays counted and shows no title", async () => {
  const { fake, deps, workspaces } = await picker_windows();
  for (const tab of fake.state) tab.title = "page";
  const without_facts = create_workspaces({ ...deps, tab_facts: async () => new Map() });
  const row = (await without_facts.listing(1)).find((item) => item.name === "b")!;
  assert.equal(row.description, (await workspaces.listing(1)).find((item) => item.name === "b")!.description.replace(/, last "[^"]*"/, ""));
  assert.match((await workspaces.listing(1)).find((item) => item.name === "b")!.description, /last "page"/);
});

test("the close list holds only this window's rows, and the send list puts what another window hides after this window's and what it shows last and muted", async () => {
  const { workspaces } = await picker_windows();
  assert.deepEqual((await workspaces.here_listing(1)).map((row) => row.name), ["1", "a"]);
  const sends = await workspaces.send_listing(1);
  assert.deepEqual(sends.map((row) => [row.name, row.muted === true, row.description.split(",")[0]]), [
    ["1", false, "1 tab"],
    ["3", false, "in another window"],
    ["b", true, "shown in another window"],
  ]);
  assert.deepEqual((await workspaces.send_listing(2)).map((row) => row.name), ["3", "1", "a"], "this window's come first, whatever their number");
  assert.deepEqual((await workspaces.listing(1)).filter((row) => row.muted).map((row) => row.name), ["b"]);
});

// Sends to a workspace another window hides.

// Window 1 shows "here" (tabs 1, 2 and 3, tab 1 active). Window 2 shows "docs" and hides "mail". Tabs 10 to 12 are theirs, in that order.
// `with_other` adds a hidden tab 4 of "other" to window 1.
// With `listening` false its background hears no event, as one that died.
async function far_windows({ with_other = false, dormant = false, listening = true, extra = [] as Partial<FakeTab>[], windows = [] as { id: number; incognito: boolean; value?: string }[], registry_extra = [] as WorkspaceEntry[] } = {}) {
  const here = dormant ? {} : { value: "here" };
  const tabs: Partial<FakeTab>[] = [
    { id: 1, active: true, ...here },
    { id: 2, active: false, ...here },
    { id: 3, active: false, ...here },
    ...(with_other ? [{ id: 4, active: false, hidden: true, value: "other" }] : []),
    { id: 10, window_id: 2, active: true, value: "docs" },
    { id: 11, window_id: 2, active: false, value: "docs" },
    { id: 12, window_id: 2, active: false, hidden: true, value: "mail" },
    ...extra,
  ];
  const registry = [...["here", "docs", "mail", ...(with_other ? ["other"] : [])].map((id, at) => ({ id, name: id, num: at + 1 })), ...registry_extra];
  const harness = await started(tabs, { windows: [{ id: 1, incognito: false, ...(dormant ? {} : { value: "here" }) }, { id: 2, incognito: false, value: "docs" }, ...windows], registry }, { listening });
  await settle_all(harness.workspaces);
  const of = (id: number) => harness.fake.state.find((tab) => tab.id === id);
  const at = (id: number) => [of(id)!.window_id, of(id)!.value, of(id)!.hidden];
  const split = (...ids: number[]) => ids.forEach((id) => (of(id)!.split_id = 5));
  // The event turns that follow a command, then the invariant of both windows.
  const ended = async () => {
    await pass_turns(400);
    await settle_all(harness.workspaces);
    assert.deepEqual(moving_entries(harness.fake), [], "an in-flight entry stayed");
    if (!dormant) assert_invariant(harness.fake, 1);
    assert_invariant(harness.fake, 2);
  };
  return { ...harness, of, at, split, ended };
}
const IN_MAIL = [2, "mail", true];
const moves_of = (fake: ReturnType<typeof fake_firefox>["fake"]) => fake.log.filter((line) => line.startsWith("move"));
const held_gate = () => {
  let open = () => {};
  const closed = new Promise<void>((resolve) => (open = resolve));
  return { closed, open };
};

test("a send to a workspace another window hides moves the tabs there, hidden, and both windows stay", async () => {
  const { fake, workspaces, at, ended } = await far_windows();
  assert.deepEqual(await workspaces.send(1, [1, 2], "MAIL"), { name: "mail", started: false, sent: 2, pinned: 0, already_there: 0, first: undefined, stayed: true, other_window: { tried: 2 } });
  await ended();
  assert.deepEqual([at(1), at(2)], [IN_MAIL, IN_MAIL]);
  assert.deepEqual([fake.visible(1), fake.visible(2), fake.window_values.get(1), fake.window_values.get(2)], [[3], [10, 11], "here", "docs"]);
  assert.equal(fake.state.find((tab) => tab.window_id === 1 && tab.active)!.id, 3);
});

test("a send to another window writes no tag before a tab arrived", async () => {
  const { fake, workspaces, of, ended } = await far_windows();
  const value_in: [number, string | undefined][] = [];
  fake.before_tag = (id) => void value_in.push([of(id)!.window_id, of(id)!.value]);
  await workspaces.send(1, [2], "mail");
  await ended();
  assert.ok(value_in.length > 0 && value_in.every(([window_id]) => window_id === 2), JSON.stringify(value_in));
});

test("a send to another window refuses follow, a shown target and a private window, and changes nothing", async () => {
  const { fake, workspaces } = await far_windows({ windows: [{ id: 3, incognito: true }] });
  const before = structuredClone(fake.state);
  await assert.rejects(workspaces.send(1, [2], "mail", { follow: true }), /"mail" is in another window, and follow shows a workspace of this window only/);
  await assert.rejects(workspaces.send(1, [2], "docs"), /Workspace docs is shown in another window/);
  await assert.rejects(workspaces.send(3, [2], "mail"), /not available in private windows/);
  await assert.rejects(workspaces.send(1, [10, 999], "mail"), /not in this window any more/);
  await settle_all(workspaces);
  assert.deepEqual([fake.state, moves_of(fake)], [before, []]);
});

test("a send to another window skips pinned tabs with a count, refuses them alone, and refuses when only they would stay", async () => {
  const { fake, workspaces, of, at, ended } = await far_windows();
  of(1)!.pinned = true;
  of(1)!.value = undefined;
  await assert.rejects(workspaces.send(1, [1], "mail"), /Pinned tabs show in every workspace/);
  await assert.rejects(workspaces.send(1, [1, 2, 3], "mail"), /Only pinned tabs would stay\. Close or move them first/);
  assert.deepEqual(moves_of(fake), []);
  const { sent, pinned } = await workspaces.send(1, [1, 2], "mail");
  await ended();
  assert.deepEqual([sent, pinned, of(1)!.window_id, at(2)], [1, 1, 1, IN_MAIL]);
});

test("a send of every shown tab shows the workspace used last and ends the one they left, with no tab hidden on the way", async () => {
  const { fake, workspaces, at, names, of, ended } = await far_windows({ with_other: true });
  let hidden_at_move: boolean | undefined;
  fake.before_move = () => {
    hidden_at_move ??= of(1)!.hidden || of(2)!.hidden || of(3)!.hidden;
  };
  const { stayed, sent } = await within_2s(workspaces.send(1, [1, 2, 3], "mail"), "the send waits on its own turn");
  await ended();
  assert.deepEqual([stayed, sent, hidden_at_move], [false, 3, false]);
  assert.deepEqual([1, 2, 3].map(at), [IN_MAIL, IN_MAIL, IN_MAIL]);
  assert.deepEqual([fake.visible(1), fake.window_values.get(1), names()], [[4], "other", ["docs", "mail", "other"]]);
});

test("the workspace shown after a send of every tab shows a tab that stays, not one that goes too", async () => {
  // A switch can hide a tab between the key and the send, so a hidden tab can be asked for.
  const { fake, workspaces, at, ended } = await far_windows({ with_other: true, extra: [{ id: 5, active: false, hidden: true, value: "other", last_accessed: 90 }] });
  const activated: number[] = [];
  fake.before_activate = (id) => void activated.push(id);
  await workspaces.send(1, [1, 2, 3, 5], "mail");
  await ended();
  assert.deepEqual([activated, at(5), fake.visible(1)], [[4], IN_MAIL, [4]]);
});

test("a send of every unpinned shown tab shows the workspace used last although a pinned tab stays", async () => {
  const { fake, workspaces, of, ended } = await far_windows({ with_other: true });
  of(1)!.pinned = true;
  of(1)!.value = undefined;
  assert.equal((await workspaces.send(1, [2, 3], "mail")).stayed, false);
  await ended();
  assert.deepEqual([fake.visible(1), fake.window_values.get(1)], [[1, 4], "other"]);
});

test("a send of every shown tab and of the only other workspace's tab refuses, as the window would close", async () => {
  const { fake, workspaces } = await far_windows({ with_other: true });
  await assert.rejects(workspaces.send(1, [1, 2, 3, 4], "mail"), /The window would close/);
  assert.deepEqual([fake.visible(1), moves_of(fake)], [[1, 2, 3], []]);
});

test("a send of every shown tab shows the whole workspace used last, also when the background hears no event", async () => {
  const { fake, workspaces } = await far_windows({ with_other: true, listening: false, extra: [{ id: 5, active: false, hidden: true, value: "other" }] });
  await workspaces.send(1, [1, 2, 3], "mail");
  assert.deepEqual(fake.visible(1), [4, 5]);
  assert_invariant(fake, 1);
});

test("a tab selected in the sending window meanwhile makes it show that tab's workspace before the send plans", async () => {
  const { fake, workspaces, of } = await far_windows({ with_other: true, listening: false });
  // The state Firefox is in before the tab's onActivated reaches the background.
  Object.assign(of(4)!, { hidden: false, active: true });
  of(1)!.active = false;
  const { stayed } = await workspaces.send(1, [1, 2, 3], "mail");
  assert.deepEqual([stayed, fake.window_values.get(1), fake.visible(1)], [true, "other", [4]]);
  assert_invariant(fake, 1);
});

test("a send of every tab of a window with one workspace refuses, as the window would close", async () => {
  const { fake, workspaces, ended } = await far_windows();
  await assert.rejects(workspaces.send(1, [1, 2, 3], "mail"), /The window would close with no tab left\. Use tab\.act attach to move the tabs to another window, or window\.close/);
  await ended();
  assert.deepEqual([fake.visible(1), moves_of(fake)], [[1, 2, 3], []]);
});

test("a dormant window sends some of its tabs and stays dormant, and refuses to send them all", async () => {
  const { fake, workspaces, at, of, names, ended } = await far_windows({ dormant: true });
  const names_before = names();
  await assert.rejects(workspaces.send(1, [1, 2, 3], "mail"), /The window would close/);
  await workspaces.send(1, [1, 2], "mail");
  await ended();
  assert.deepEqual([at(1), at(2), of(3)!.value], [IN_MAIL, IN_MAIL, undefined]);
  assert.deepEqual([fake.window_values.get(1), names()], [undefined, names_before]);
});

test("a dormant window's tab that kept the target's id goes to the target as any other", async () => {
  const { workspaces, of, at, ended } = await far_windows({ dormant: true });
  of(2)!.value = "mail";
  assert.equal((await workspaces.send(1, [2], "mail")).sent, 1);
  await ended();
  assert.deepEqual(at(2), IN_MAIL);
});

test("a workspace that only a window with no value held is listed once the window wakes, and its name is taken", async () => {
  const { fake, workspaces } = await far_windows({ extra: [{ id: 20, window_id: 3, active: true, value: "old" }], windows: [{ id: 3, incognito: false }], registry_extra: [{ id: "old", name: "attic" }] });
  assert.equal(fake.window_values.get(3), "old");
  assert.deepEqual((await workspaces.send_listing(1)).map((row) => row.name), ["mail", "docs", "attic"]);
  await assert.rejects(workspaces.send(1, [2], "attic"), /in another window/);
  await assert.rejects(workspaces.create(1, "attic"), /A workspace named "attic" exists/);
  assert.deepEqual(moves_of(fake), []);
});

test("plan_move keeps a group of one, as a workspace that moves takes its groups along", () => {
  assert.deepEqual(plan_move(new Set(["a"]), [plain(1, { group_id: 7 }), plain(2, { workspace: "b" })]), [{ group: 7, tabs: [1], smallest: 1 }]);
});

test("plan_send_move moves a group whole only when two or more tabs are the whole group, and a pair as one step", () => {
  const tabs = [plain(1, { group_id: 7 }), plain(2, { group_id: 7 }), plain(3, { group_id: 8 }), plain(4), plain(5), plain(6, { group_id: 9 }), plain(7, { group_id: 9, hidden: true })];
  const places = places_map([4, 5].map((id) => [id, place({ split_id: 5 })]));
  const steps = (...ids: number[]) => plan_send_move(new Set(ids), tabs, places);
  assert.deepEqual(steps(1, 2, 3, 4, 5, 6), [{ group: 7, tabs: [1, 2], smallest: 2 }, { tab: 3 }, { pair: [4, 5] }, { tab: 6 }]);
  assert.deepEqual(steps(2), [{ tab: 2 }]);
  assert.deepEqual(steps(4), [{ tab: 4 }]);
});

test("a whole group goes to another window as a group, a lone tab of a group goes loose", async () => {
  const { fake, workspaces, of, ended } = await far_windows();
  grouped(fake, [1, 2]);
  await workspaces.send(1, [1, 2], "mail");
  await ended();
  assert.deepEqual([moves_of(fake), group_members(fake)], [["move group 7 to 2"], [1, 2]]);
  const alone = await far_windows();
  grouped(alone.fake, [2]);
  await alone.workspaces.send(1, [2], "mail");
  await alone.ended();
  assert.deepEqual([moves_of(alone.fake), alone.of(2)!.group_id, of(1)!.window_id], [["move tab 2 to 2"], -1, 2]);
});

test("a split view goes to another window as one unit in one call, also the active pair and beside a pair of the target", async () => {
  const { fake, workspaces, at, of, split, ended } = await far_windows();
  split(1, 2);
  of(10)!.split_id = of(11)!.split_id = 9;
  await assert.rejects(workspaces.send(1, [1], "mail"), /cannot be sent without the other one/);
  assert.equal((await workspaces.send(1, [1, 2], "mail")).sent, 2);
  await ended();
  assert.deepEqual([at(1), at(2), moves_of(fake)], [IN_MAIL, IN_MAIL, ["move tab 1 to 2"]]);
  assert.deepEqual([fake.state.slice(-2).map((tab) => tab.id), of(1)!.split_id, of(2)!.split_id], [[1, 2], 5, 5]);
});

test("a split view that ends mid-send still sends both tabs", async () => {
  const { fake, workspaces, at, of, split, ended } = await far_windows();
  split(1, 2);
  fake.before_move = () => {
    of(1)!.split_id = of(2)!.split_id = -1;
  };
  assert.equal((await workspaces.send(1, [1, 2], "mail")).sent, 2);
  await ended();
  assert.deepEqual([at(1), at(2)], [IN_MAIL, IN_MAIL]);
});

test("each split view case that was not measured is refused with its reason and nothing moves", async () => {
  type Windows = Awaited<ReturnType<typeof far_windows>>;
  const cases: [string, RegExp, (windows: Windows) => void, number[]?][] = [
    ["pinned member", /with a pinned tab/, ({ of }) => (of(1)!.pinned = true)],
    ["member another add-on hid", /with a hidden tab/, ({ of }) => Object.assign(of(2)!, { hidden: true, value: undefined })],
    ["unloaded member", /with an unloaded tab/, ({ of }) => (of(2)!.discarded = true)],
    ["in a group", /in a tab group or next to one/, ({ fake }) => grouped(fake, [1, 2])],
    ["next to a group", /in a tab group or next to one/, ({ fake }) => grouped(fake, [3])],
    ["after a group", /in a tab group or next to one/, ({ fake }) => fake.state.splice(0, 0, { ...fake.state.find((tab) => tab.id === 3)!, id: 40, group_id: 7 })],
    ["the target's strip ends in a group", /in a tab group or next to one/, ({ fake }) => grouped(fake, [12])],
  ];
  for (const [name, reason, prepare] of cases) {
    const windows = await far_windows();
    windows.split(1, 2);
    prepare(windows);
    await assert.rejects(windows.workspaces.send(1, [1, 2], "mail"), reason, name);
    assert.deepEqual(moves_of(windows.fake), [], name);
    assert.equal(windows.of(1)!.window_id, 1, name);
  }
});

test("pair_refusal refuses a pair that would arrive next to a group of the same send, and allows one beside loose tabs", () => {
  const pair = [1, 2].map((id) => plain(id));
  const places = places_map([1, 2].map((id) => [id, place({ split_id: 5 })]));
  const group = [4, 5].map((id) => plain(id, { group_id: 7 }));
  const asked = new Set([1, 2, 4, 5]);
  assert.match(pair_refusal(asked, [...pair, plain(3), ...group], places, []) ?? "", /next to one/);
  assert.match(pair_refusal(asked, [...group, plain(3), ...pair], places, []) ?? "", /next to one/);
  assert.equal(pair_refusal(new Set([1, 2, 3]), [...pair, plain(3)], places, [plain(9)]), undefined);
  assert.equal(pair_refusal(new Set([3]), [...pair, plain(3)], places, [plain(9, { group_id: 7 })]), undefined, "a pair that stays is no reason");
});

// Holds the turn of the window until the gate opens.
async function hold_turn({ deps, workspaces }: Pick<Awaited<ReturnType<typeof far_windows>>, "deps" | "workspaces">, window_id: number) {
  const gate = held_gate();
  const window_of = deps.window_of;
  let is_held = false;
  deps.window_of = async (id) => {
    if (id === window_id && !is_held) {
      is_held = true;
      await gate.closed;
    }
    return window_of(id);
  };
  const held = workspaces.reconcile(window_id);
  await pass_turns(20);
  assert.ok(is_held);
  return { open: () => (gate.open(), held) };
}

test("two opposite sends at once both finish, whatever the gap and whichever is first", async () => {
  for (const gap of [0, 1, 2, 3, 5, 8, 13, 21, 34]) {
    for (const order of [1, 2]) {
      const { workspaces, at, ended } = await far_windows({ with_other: true });
      const up = () => workspaces.send(1, [2], "mail");
      const down = () => workspaces.send(2, [11], "other");
      const first = (order === 1 ? up : down)();
      await pass_turns(gap);
      const second = (order === 1 ? down : up)();
      await within_2s(Promise.all([first, second]), `the sends wait on each other (gap ${gap}, window ${order} first)`);
      await ended();
      assert.deepEqual([at(11), at(2)], [[1, "other", true], IN_MAIL], `gap ${gap}, window ${order} first`);
    }
  }
});

// The send up waits for window 1's turn when the send down asks for both: a send down that took window 2 first would hold it while it waits
// behind the send up, which needs it.
test("a send to a lower window that had to leave its turn takes both in id order", async () => {
  const windows = await far_windows({ with_other: true });
  const { workspaces, at, ended } = windows;
  const busy = await hold_turn(windows, 1);
  const up = workspaces.send(1, [2], "mail");
  await pass_turns(50);
  const down = workspaces.send(2, [11], "other");
  await pass_turns(100);
  void busy.open();
  await within_2s(Promise.all([up, down]), "the sends wait on each other");
  await ended();
  assert.deepEqual([at(11), at(2)], [[1, "other", true], IN_MAIL]);
});

// To a higher id, to a lower id that is idle and to a lower id that is busy: the three ways a send takes its turns.
const DIRECTIONS = [
  { name: "a higher window", from: 1, to: 2, tab: 2, target: "mail", shown: "here", elsewhere: "other", is_busy: false },
  { name: "a lower idle window", from: 2, to: 1, tab: 11, target: "other", shown: "docs", elsewhere: "mail", is_busy: false },
  { name: "a lower busy window", from: 2, to: 1, tab: 11, target: "other", shown: "docs", elsewhere: "mail", is_busy: true },
];

for (const { name, from, to, tab, target, shown, elsewhere, is_busy } of DIRECTIONS) {
  test(`a switch of the sending window and of the target window asked mid-move wait for the send (to ${name})`, async () => {
    const windows = await far_windows({ with_other: true });
    const { fake, workspaces, at, ended } = windows;
    const busy = is_busy ? await hold_turn(windows, to) : undefined;
    let switches: Promise<void>[] = [];
    let shown_during: unknown;
    fake.before_move = async () => {
      fake.before_move = undefined;
      switches = [workspaces.switch_to(from, elsewhere), workspaces.switch_to(to, target)];
      await timer_tick();
      shown_during = [fake.window_values.get(from), fake.window_values.get(to)];
    };
    const sending = workspaces.send(from, [tab], target);
    await pass_turns(50);
    void busy?.open();
    await within_2s(sending, "the send never ends");
    await within_2s(Promise.all(switches), "a switch never ends");
    await ended();
    assert.deepEqual(shown_during, [shown, to === 2 ? "docs" : "here"], "a switch ran inside the send");
    assert.deepEqual([at(tab), fake.window_values.get(from), fake.window_values.get(to)], [[to, target, false], elsewhere, target]);
  });
}

for (const { name, from, to, tab, target, shown } of DIRECTIONS.filter(({ is_busy }) => !is_busy)) {
  test(`a close of the workspace queued at once behind a send never closes the sent tab (to ${name})`, async () => {
    for (const gap of [0, 1, 2, 3, 5, 10]) {
      const { fake, workspaces, of, at, ended } = await far_windows({ with_other: true });
      const sending = workspaces.send(from, [tab], target);
      await pass_turns(gap);
      const closing = workspaces.close(from, shown);
      assert.equal((await within_2s(sending, "the send never ends")).sent, 1, `gap ${gap}`);
      await within_2s(closing, "the close never ends");
      await ended();
      assert.deepEqual([at(tab), fake.state.some((each) => each.value === shown)], [[to, target, true], false], `gap ${gap}`);
      assert.ok(of(tab));
    }
  });
}

test("a close queued behind a send to a higher busy window waits with it", async () => {
  const windows = await far_windows({ with_other: true });
  const busy = await hold_turn(windows, 2);
  const sending = windows.workspaces.send(1, [2], "mail");
  const closing = windows.workspaces.close(1, "here");
  await pass_turns(100);
  void busy.open();
  await within_2s(Promise.all([sending, closing]), "they wait on each other");
  await windows.ended();
  assert.deepEqual(windows.at(2), IN_MAIL);
});

test("a send to another window queued behind a send of the same window waits for it and does not deadlock", async () => {
  const { fake, workspaces, at, id_of, ended } = await far_windows();
  let second: ReturnType<typeof workspaces.send> | undefined;
  let moved_during = 0;
  fake.before_tag = async (id) => {
    if (id !== 1) return;
    fake.before_tag = undefined;
    second = workspaces.send(1, [2], "mail");
    await timer_tick();
    moved_during = moves_of(fake).length;
  };
  await within_2s(workspaces.send(1, [1], "fresh"), "the first send never ends");
  await within_2s(second!, "the second send never ends");
  await ended();
  assert.deepEqual([moved_during, at(1), at(2)], [0, [1, id_of("fresh"), true], IN_MAIL]);
});

test("two sends to one target from two windows both arrive, and their tabs stay apart from the other workspaces", async () => {
  const { workspaces, at, ended } = await far_windows({ extra: [{ id: 20, window_id: 3, active: true, value: "third" }, { id: 21, window_id: 3, active: false, value: "third" }], windows: [{ id: 3, incognito: false, value: "third" }] });
  const results = await within_2s(Promise.all([workspaces.send(1, [2], "mail"), workspaces.send(3, [21], "mail"), workspaces.send(1, [3], "mail")]), "the sends wait on each other");
  await ended();
  assert.deepEqual(results.map(({ sent }) => sent), [1, 1, 1]);
  assert.deepEqual([2, 21, 3].map(at), [IN_MAIL, IN_MAIL, IN_MAIL]);
});

test("a send that waits while its target moves into its own window puts the tab in the target there", async () => {
  for (const gap of [0, 1, 5, 20, 60]) {
    const { fake, workspaces, of, ended } = await far_windows();
    const move_gate = held_gate();
    fake.before_move = () => move_gate.closed;
    const bring = workspaces.bring(1, "mail");
    await pass_turns(100 + gap);
    const send = workspaces.send(1, [2], "mail");
    await pass_turns(100);
    move_gate.open();
    await within_2s(bring, "the move never ends");
    await within_2s(send, "the send never ends");
    await ended();
    assert.deepEqual([of(2)!.window_id, of(2)!.value, fake.window_values.get(1), moves_of(fake).length], [1, "mail", "mail", 1], `gap ${gap}`);
  }
});

// The send finds its target in window 2, then waits behind a busy window 2 while a move asked for earlier takes the target away.
test("a send whose target moves away between the first look and its turns refuses, and its tab stays", async () => {
  const { fake, workspaces, at, ended } = await far_windows({ extra: [{ id: 20, window_id: 3, active: true, value: "third" }], windows: [{ id: 3, incognito: false, value: "third" }] });
  const gate = held_gate();
  fake.before_move = () => gate.closed;
  const bring = workspaces.bring(3, "mail");
  for (let turn = 0; turn < 400 && moving_entries(fake).length === 0; turn += 1) await pass_turns(1);
  const send = workspaces.send(1, [2], "mail").then(
    () => "sent",
    (error: Error) => error.message,
  );
  await pass_turns(100);
  gate.open();
  await within_2s(bring, "the move never ends");
  assert.equal(await within_2s(send, "the send never ends"), 'Workspace "mail" moved meanwhile');
  await ended();
  assert.deepEqual([at(2), at(12), moves_of(fake)], [[1, "here", false], [3, "mail", false], ["move tab 12 to 3"]]);
});

test("a move of the target queued behind a send brings the sent tab along", async () => {
  const { fake, workspaces, at, ended } = await far_windows();
  let bring: Promise<unknown> | undefined;
  fake.before_move = () => {
    fake.before_move = undefined;
    bring = workspaces.bring(1, "mail");
  };
  await workspaces.send(1, [2], "mail");
  await within_2s(bring!, "the move never ends");
  await ended();
  assert.deepEqual([at(2), at(12), fake.window_values.get(1)], [[1, "mail", false], [1, "mail", false], "mail"]);
});

test("a target that its window comes to show while the send waits is refused", async () => {
  const { fake, workspaces, at, ended } = await far_windows();
  const [switched, sent] = await Promise.allSettled([workspaces.switch_to(2, "mail"), workspaces.send(1, [2], "mail")]);
  await ended();
  assert.equal(switched.status, "fulfilled");
  assert.match(sent.status === "rejected" ? (sent.reason as Error).message : "", /shown in another window/);
  assert.deepEqual([at(2), moves_of(fake)], [[1, "here", false], []]);
});

test("a tab selected in the target window meanwhile makes it show the target before the send reads it", async () => {
  const { fake, workspaces, of } = await far_windows();
  // The state Firefox is in before the tab's onActivated reaches the background.
  Object.assign(of(12)!, { hidden: false, active: true });
  of(10)!.active = false;
  await assert.rejects(workspaces.send(1, [2], "mail"), /shown in another window/);
  assert.deepEqual([fake.window_values.get(2), of(2)!.window_id], ["mail", 1]);
});

test("a send whose target window closes at the first move moves nothing and keeps the tabs in their workspace", async () => {
  const { fake, workspaces, of } = await far_windows();
  fake.before_move = async () => {
    fake.before_move = undefined;
    await fake.close_window(2);
  };
  await assert.rejects(within_2s(workspaces.send(1, [2, 3], "mail"), "the send never ends"), /Firefox moved no tab to "mail"/);
  await pass_turns(400);
  await workspaces.reconcile(1);
  assert.deepEqual([fake.visible(1), of(2)!.value, of(3)!.value, moving_entries(fake)], [[1, 2, 3], "here", "here", []]);
  assert_invariant(fake, 1);
});

test("a send whose target window closes after the first move refuses, and the tab that had not moved keeps its workspace", async () => {
  const { fake, workspaces, of } = await far_windows();
  let moves = 0;
  fake.before_move = async () => {
    moves += 1;
    // The closing window's hidden tabs and the one that arrived go with it.
    if (moves === 2) await fake.close_window(2);
  };
  await assert.rejects(within_2s(workspaces.send(1, [2, 3], "mail"), "the send never ends"), /Firefox moved no tab/);
  await pass_turns(400);
  await workspaces.reconcile(1);
  assert.deepEqual([fake.visible(1), of(3)!.value, moving_entries(fake)], [[1, 3], "here", []]);
  assert_invariant(fake, 1);
});

test("a send whose own window closes mid-send reports the tabs that arrived", async () => {
  const { fake, workspaces, at } = await far_windows();
  let moves = 0;
  fake.before_move = async () => {
    moves += 1;
    if (moves === 2) await fake.close_window(1);
  };
  const { sent, other_window } = await within_2s(workspaces.send(1, [2, 3], "mail"), "the send never ends");
  await pass_turns(400);
  await workspaces.reconcile(2);
  assert.deepEqual([sent, other_window, at(2), moving_entries(fake)], [1, { tried: 2 }, IN_MAIL, []]);
  assert_invariant(fake, 2);
});

test("a tab that closes mid-send drops out, alone or in a whole group, and the rest arrive", async () => {
  for (const in_group of [false, true]) {
    const { fake, workspaces, at, ended } = await far_windows();
    if (in_group) grouped(fake, [2, 3]);
    fake.before_move = () => {
      fake.before_move = undefined;
      fake.remove(2);
    };
    const { sent, other_window } = await workspaces.send(1, [2, 3], "mail");
    await ended();
    assert.deepEqual([sent, other_window, at(3)], [1, { tried: 2 }, IN_MAIL]);
  }
});

test("a send whose only tab closes mid-send refuses and leaves both windows whole", async () => {
  const { fake, workspaces, ended } = await far_windows();
  fake.before_move = () => {
    fake.before_move = undefined;
    fake.remove(2);
  };
  await assert.rejects(workspaces.send(1, [2], "mail"), /Firefox moved no tab/);
  await ended();
});

test("a tab Firefox refuses to move keeps its own workspace and stays in view, and the rest arrive", async () => {
  const { deps, workspaces, at, ended } = await far_windows();
  const move_tab = deps.move_tab;
  deps.move_tab = async (id, window_id) => {
    if (id === 2) throw new Error("refused");
    return move_tab(id, window_id);
  };
  const { sent, other_window } = await workspaces.send(1, [2, 3], "mail");
  await ended();
  assert.deepEqual([sent, other_window, at(2), at(3)], [1, { tried: 2 }, [1, "here", false], IN_MAIL]);
});

test("an unloaded tab whose value is lost on the way takes the target's id", async () => {
  const { deps, workspaces, of, at, ended } = await far_windows();
  of(2)!.discarded = true;
  const move_tab = deps.move_tab;
  deps.move_tab = async (id, window_id) => {
    await move_tab(id, window_id);
    of(id)!.value = undefined;
  };
  await workspaces.send(1, [2], "mail");
  await ended();
  assert.deepEqual(at(2), IN_MAIL);
});

test("the tab to stay on closes as it activates: the next one shows and the send goes on", async () => {
  const { fake, workspaces, at, ended } = await far_windows();
  fake.before_activate = (id) => {
    if (id !== 2) return;
    fake.before_activate = undefined;
    fake.remove(2);
  };
  await workspaces.send(1, [1], "mail");
  await ended();
  assert.deepEqual([fake.visible(1), at(1)], [[3], IN_MAIL]);
});

test("a tab that stays and refuses to activate is passed over for the next one", async () => {
  const { fake, deps, workspaces, at, ended } = await far_windows();
  const activate = deps.activate;
  deps.activate = async (id) => {
    if (id === 2) throw new Error("refused");
    return activate(id);
  };
  await within_2s(workspaces.send(1, [1], "mail"), "the send tries one tab for ever");
  await ended();
  assert.deepEqual([fake.state.find((tab) => tab.window_id === 1 && tab.active)!.id, at(1)], [3, IN_MAIL]);
});

test("after a send the target ends with its last tab and its name is free", async () => {
  const { fake, workspaces, names, ended } = await far_windows();
  await workspaces.send(1, [2], "mail");
  await ended();
  for (const id of [2, 12]) fake.remove(id);
  await ended();
  assert.ok(!names().includes("mail"));
  fake.local.set(WORKSPACES_STORAGE_KEY, { v: 1, workspaces: [...read_registry(fake.local.get(WORKSPACES_STORAGE_KEY)), { id: "mail", name: "mail" }] });
  assert.equal((await workspaces.create(1, "mail")).name, "mail");
});

test("the target's last tab closes mid-send: it keeps its name, which another window cannot take meanwhile, and its number", async () => {
  const { fake, workspaces, at, names, ended } = await far_windows({ extra: [{ id: 20, window_id: 3, active: true, value: "third" }], windows: [{ id: 3, incognito: false, value: "third" }] });
  let taken: PromiseSettledResult<unknown>[] = [];
  fake.before_move = async () => {
    fake.before_move = undefined;
    fake.remove(12);
    taken = await Promise.allSettled([workspaces.create(3, "mail")]);
  };
  await workspaces.send(1, [2], "mail");
  await ended();
  assert.equal(taken[0]?.status, "rejected");
  assert.deepEqual([at(2), names().filter((name) => name === "mail"), numbers_of(fake).find(([name]) => name === "mail")], [IN_MAIL, ["mail"], ["mail", 3]]);
});

// The background stops after that many moves: its next call never ends, as after a reload of the add-on.
async function restarted_mid_send({ after_moves }: { after_moves: number }) {
  const windows = await far_windows({ listening: false });
  const { fake, workspaces } = windows;
  let moves = 0;
  fake.before_move = () => (moves++ < after_moves ? undefined : new Promise<void>(() => {}));
  void workspaces.send(1, [2, 3], "mail");
  for (let turn = 0; turn < 400 && moves <= after_moves; turn += 1) await pass_turns(1);
  assert.equal(moves, after_moves + 1, "the send reached its move");
  fake.before_move = undefined;
  assert.deepEqual(moving_entries(fake), ["2", "3"]);
  return windows;
}

test("a background restart before the move call drops the entries, and the tabs keep their workspace in view", async () => {
  const { fake, deps, at } = await restarted_mid_send({ after_moves: 0 });
  await wire_workspace_events(fake.events, create_workspaces(deps));
  assert.deepEqual([at(2), at(3), moving_entries(fake)], [[1, "here", false], [1, "here", false], []]);
  assert_invariant(fake, 1);
  assert_invariant(fake, 2);
});

// The new background can miss the attach event or hear it at any point of its start.
for (const attach_after of [undefined, 0, 1, 3, 5, 10]) {
  test(`a background restart after the first move puts that tab in the target and leaves the other (attach ${attach_after === undefined ? "missed" : `heard ${attach_after} turns into the start`})`, async () => {
    const { fake, deps, at } = await restarted_mid_send({ after_moves: 1 });
    const fresh = create_workspaces(deps);
    const start = wire_workspace_events(fake.events, fresh);
    if (attach_after !== undefined) {
      await pass_turns(attach_after);
      await fresh.attached(2, 2);
    }
    await start;
    await settle_all(fresh);
    assert.deepEqual([at(2), at(3), moving_entries(fake)], [IN_MAIL, [1, "here", false], []]);
    assert_invariant(fake, 1);
    assert_invariant(fake, 2);
  });
}

test("an attach event that arrives long after the send keeps the target's id, in every shape of the entry", async () => {
  for (const entry of [{ workspace: "mail", to: 2, move: "m" }, { workspace: "mail", to: 2 }, "mail"]) {
    const { fake, deps, at } = await far_windows({ extra: [{ id: 30, window_id: 2, active: false, value: "here" }] });
    const fresh = create_workspaces(deps);
    fake.session.set("desertfox_workspace_moving", { 30: entry });
    await fresh.attached(30, 2);
    assert.deepEqual([at(30), moving_entries(fake)], [IN_MAIL, []]);
  }
});

test("the attach events of a send that the background hears only after it, one by one, change nothing", async () => {
  const { fake, workspaces, at } = await far_windows({ listening: false });
  await workspaces.send(1, [2, 3], "mail");
  assert.deepEqual([at(2), at(3), moving_entries(fake)], [IN_MAIL, IN_MAIL, ["2", "3"]]);
  for (const tab_id of [2, 3]) await workspaces.attached(tab_id, 2);
  assert.deepEqual([at(2), at(3), moving_entries(fake)], [IN_MAIL, IN_MAIL, []]);
});

test("a late attach of the window a sent tab came from does not give it that window's workspace", async () => {
  const { fake, deps, at } = await far_windows();
  fake.session.set("desertfox_workspace_moving", { 12: { workspace: "mail", to: 2 } });
  await create_workspaces(deps).attached(12, 1);
  assert.deepEqual([at(12), moving_entries(fake)], [IN_MAIL, ["12"]]);
});

test("a sent tab the user drags on to a third window joins the workspace that window shows, and no entry stays", async () => {
  const { fake, deps, at } = await far_windows({ extra: [{ id: 20, window_id: 3, active: true, value: "third" }, { id: 30, window_id: 3, active: false, value: "mail" }], windows: [{ id: 3, incognito: false, value: "third" }] });
  const fresh = create_workspaces(deps);
  fake.session.set("desertfox_workspace_moving", { 30: { workspace: "mail", to: 2 } });
  await fresh.attached(30, 3);
  await fresh.attached(30, 2);
  assert.deepEqual([at(30), moving_entries(fake)], [[3, "third", false], []]);
});

test("the attach of a first move leaves the entry of a second move that took the tab on before it ended", async () => {
  const { fake, deps, of } = await far_windows({ listening: false, extra: [{ id: 20, window_id: 3, active: true, value: "third" }, { id: 30, window_id: 2, active: false, value: "mail" }], windows: [{ id: 3, incognito: false, value: "third" }] });
  const fresh = create_workspaces(deps);
  fake.session.set("desertfox_workspace_moving", { 30: { workspace: "mail", to: 2 } });
  const window_of_tab = deps.window_of_tab;
  let is_moved_on = false;
  deps.window_of_tab = async (tab_id) => {
    const answer = await window_of_tab(tab_id);
    if (!is_moved_on) {
      is_moved_on = true;
      of(30)!.window_id = 3;
      fake.session.set("desertfox_workspace_moving", { 30: { workspace: "third", to: 3 } });
    }
    return answer;
  };
  await fresh.attached(30, 2);
  assert.deepEqual(fake.session.get("desertfox_workspace_moving"), { 30: { workspace: "third", to: 3 } });
});

test("a sent tab the user drags on between the two halves of its attach leaves no entry that would hide it later", async () => {
  const { fake, deps, of, at } = await far_windows({ listening: false, extra: [{ id: 20, window_id: 3, active: true, value: "third" }, { id: 30, window_id: 2, active: false, value: "mail" }], windows: [{ id: 3, incognito: false, value: "third" }] });
  const fresh = create_workspaces(deps);
  fake.session.set("desertfox_workspace_moving", { 30: { workspace: "mail", to: 2 } });
  const window_of_tab = deps.window_of_tab;
  let dragged: Promise<void> | undefined;
  deps.window_of_tab = async (tab_id) => {
    const answer = await window_of_tab(tab_id);
    if (!dragged) {
      fake.attach(30, 3);
      dragged = fresh.attached(30, 3);
    }
    return answer;
  };
  await fresh.attached(30, 2);
  await dragged;
  assert.deepEqual([of(30)!.window_id, moving_entries(fake)], [3, []]);
  fake.attach(30, 2);
  await fresh.attached(30, 2);
  assert.deepEqual(at(30), [2, "docs", false], "dragged back it joins the workspace shown there");
});

// Moves and reopened tabs that the user drags on while the code still acts on what it read.

const third_window = ({ dormant = false } = {}) => ({
  extra: [{ id: 20, window_id: 3, active: true, ...(dormant ? {} : { value: "third" }) }],
  windows: [{ id: 3, incognito: false, ...(dormant ? {} : { value: "third" }) }],
});

const settle_three = async (workspaces: ReturnType<typeof create_workspaces>) => {
  await pass_turns(400);
  for (let round = 0; round < 3; round += 1) for (const id of [1, 2, 3]) await workspaces.reconcile(id);
};

// Runs `step` once, in the first scan of the windows, where the stray check looks for the workspace in the other windows.
function during_the_scan({ deps }: Pick<Awaited<ReturnType<typeof far_windows>>, "deps">, step: () => void) {
  const normal_window_ids = deps.normal_window_ids;
  let is_first = true;
  deps.normal_window_ids = async () => {
    const ids = await normal_window_ids();
    if (is_first) {
      is_first = false;
      step();
      await pass_turns(200);
    }
    return ids;
  };
}

test("a reopened tab dragged to a dormant window during the stray check gets no workspace there", async () => {
  const harness = await far_windows(third_window({ dormant: true }));
  const { fake, workspaces, at } = harness;
  let reopened = 0;
  during_the_scan(harness, () => fake.attach(reopened, 3));
  reopened = fake.open({ value: "docs" });
  await settle_three(workspaces);
  assert.deepEqual(at(reopened), [3, undefined, false]);
});

test("a selected reopened tab dragged on during the stray check makes its old window show no workspace of another window", async () => {
  const harness = await far_windows(third_window());
  const { fake, workspaces, at } = harness;
  let reopened = 0;
  during_the_scan(harness, () => fake.attach(reopened, 3));
  reopened = fake.open({ value: "docs" });
  fake.activate(reopened);
  await settle_three(workspaces);
  assert.deepEqual(at(reopened), [3, "third", false]);
  assert.deepEqual([fake.window_values.get(1), fake.window_values.get(2), fake.previous_values.get(1)], ["here", "docs", undefined]);
  assert.ok(!fake.log.includes(`tag ${reopened} here`), "window 1 tagged a tab of window 3");
  assert.ok(!fake.log.includes("window docs"), "window 1 showed the workspace of window 2 for a moment");
});

test("a reopened tab dragged to the window that shows its workspace during the stray check keeps that workspace", async () => {
  const harness = await far_windows(third_window());
  const { fake, workspaces, at } = harness;
  let reopened = 0;
  during_the_scan(harness, () => fake.attach(reopened, 2));
  reopened = fake.open({ value: "docs" });
  await settle_three(workspaces);
  assert.deepEqual(at(reopened), [2, "docs", false]);
  assert.ok(!fake.log.includes(`tag ${reopened} here`), "window 1 tagged a tab of window 2");
});

test("a reopened tab whose value changes during the stray check keeps the new value", async () => {
  const harness = await far_windows({ ...third_window(), with_other: true });
  const { fake, workspaces, of, at } = harness;
  let reopened = 0;
  during_the_scan(harness, () => (of(reopened)!.value = "other"));
  reopened = fake.open({ value: "docs" });
  await settle_three(workspaces);
  assert.deepEqual(at(reopened), [1, "other", true]);
});

// Holds the second move call of a command, so its first tab has arrived, and runs `meanwhile` then.
async function between_two_moves({ fake }: Pick<Awaited<ReturnType<typeof far_windows>>, "fake">, command: () => Promise<unknown>, meanwhile: () => Promise<void>) {
  const gate = held_gate();
  let moves = 0;
  fake.before_move = async () => {
    moves += 1;
    if (moves === 2) await gate.closed;
  };
  const running = command();
  for (let turn = 0; turn < 400 && moves < 2; turn += 1) await pass_turns(1);
  assert.equal(moves, 2, "the command reached its second move");
  await meanwhile();
  gate.open();
  await within_2s(running, "the command never ends");
}

test("a moved tab dragged on to a third window and selected there does not make that window show the moved workspace", async () => {
  for (const command of ["bring", "send"]) {
    const harness = await far_windows({ ...third_window(), extra: [...third_window().extra, { id: 13, window_id: 2, active: false, hidden: true, value: "mail" }] });
    const { fake, workspaces, at, of } = harness;
    const [tab_id, run] = command === "bring" ? [12, () => workspaces.bring(1, "mail")] : [2, () => workspaces.send(1, [2, 3], "mail")];
    await between_two_moves(harness, run, async () => {
      of(tab_id)!.value = "mail";
      // This reconcile of window 3 is queued ahead of the attach that the drag sends.
      const queued = workspaces.reconcile(3);
      fake.attach(tab_id, 3);
      fake.activate(tab_id);
      await queued;
      assert.equal(fake.window_values.get(3), "third", command);
    });
    await settle_three(workspaces);
    assert.deepEqual([at(tab_id), fake.window_values.get(3), fake.previous_values.get(3), moving_entries(fake)], [[3, "third", false], "third", undefined, []], command);
    for (const window_id of [1, 2, 3]) assert_invariant(fake, window_id);
  }
});

test("a moved tab dragged on while the rest still moves gets nothing from the window it left, also after its entry went", async () => {
  for (const dormant of [true, false]) {
    for (const command of ["bring", "send"]) {
      const third = third_window({ dormant });
      const harness = await far_windows({ ...third, extra: [...third.extra, { id: 13, window_id: 2, active: false, hidden: true, value: "mail" }] });
      const { fake, workspaces, at } = harness;
      const [tab_id, run] = command === "bring" ? [12, () => workspaces.bring(1, "mail")] : [2, () => workspaces.send(1, [2, 3], "mail")];
      await between_two_moves(harness, run, async () => {
        fake.attach(tab_id, 3);
        await pass_turns(200);
      });
      // Before any reconcile of window 3, which repairs the tag when that window is awake.
      await pass_turns(400);
      const shape = `${command}, dormant ${dormant}`;
      assert.deepEqual(fake.log.filter((line) => line.startsWith(`tag ${tab_id} `)), dormant ? [] : [`tag ${tab_id} third`], shape);
      assert.deepEqual([at(tab_id), moving_entries(fake)], [[3, dormant ? undefined : "third", false], []], shape);
    }
  }
});

test("a sent tab dragged on while the send still tags the others keeps the workspace of the window it is in, or none in a dormant one", async () => {
  for (const dormant of [false, true]) {
    const { fake, workspaces, at, of } = await far_windows(third_window({ dormant }));
    fake.before_tag = async (tab_id) => {
      if (tab_id !== 2 || of(3)!.window_id !== 2) return;
      fake.before_tag = undefined;
      fake.attach(3, 3);
      await pass_turns(300);
    };
    await workspaces.send(1, [2, 3], "mail");
    assert.equal(fake.before_tag, undefined, "the drag ran");
    assert.ok(!fake.log.includes("tag 3 mail"), "the send tagged a tab of another window");
    await settle_three(workspaces);
    assert.deepEqual([at(2), at(3), moving_entries(fake)], [IN_MAIL, [3, dormant ? undefined : "third", false], []]);
    for (const window_id of [1, 2]) assert_invariant(fake, window_id);
  }
});

// Two moves of one tab, where the first one's clean-up must leave the second one's entry.

async function three_with_mail({ listening = true } = {}) {
  const harness = await started([{}, { window_id: 2, active: true }, { window_id: 3, active: true }], { windows: [1, 2, 3].map((id) => ({ id, incognito: false })) }, { listening });
  const { fake, workspaces, id_of } = harness;
  await workspaces.create(3, "third");
  await workspaces.create(1, "own");
  await workspaces.create(2, "mail");
  for (let at = 0; at < 3; at += 1) fake.open({ window_id: 2 });
  await workspaces.create(2, "docs");
  await settle_three(workspaces);
  const mail = id_of("mail")!;
  const mail_tabs = fake.state.filter((tab) => tab.value === mail).map((tab) => tab.id);
  assert.equal(mail_tabs.length, 4);
  return { ...harness, mail, mail_tabs };
}

// Holds the start of a background at window 3, so a command can run while the start still reconciles.
function hold_window_3({ deps }: { deps: WorkspaceDeps }) {
  const gate = held_gate();
  const window_of = deps.window_of;
  deps.window_of = async (window_id) => {
    if (window_id === 3) await gate.closed;
    return window_of(window_id);
  };
  return gate;
}

test("a move of a tab that the start found from an unfinished move keeps its workspace, also when its old window closes, whatever the gap", async () => {
  for (let gap = 0; gap <= 200; gap += 10) {
    const { fake, deps, mail, mail_tabs } = await three_with_mail({ listening: false });
    fake.session.set("desertfox_workspace_moving", { [mail_tabs[0]!]: { workspace: mail, to: 2, move: "unfinished" } });
    const start_gate = hold_window_3({ deps });
    const move_gate = held_gate();
    fake.before_move = () => move_gate.closed;
    const fresh = create_workspaces(deps);
    const start = wire_workspace_events(fake.events, fresh);
    await pass_turns(200);
    fake.recent = [1];
    const move = fresh.move_out(2);
    await pass_turns(gap);
    start_gate.open();
    await start;
    move_gate.open();
    await move;
    await fake.close_window(2);
    await settle_three(fresh);
    assert.deepEqual(mail_tabs.map((id) => fake.state.find((tab) => tab.id === id)).map((tab) => [tab?.window_id, tab?.value, tab?.hidden]), mail_tabs.map(() => [1, mail, true]), `gap ${gap}`);
    assert.deepEqual(moving_entries(fake), [], `gap ${gap}`);
    for (const window_id of [1, 3]) assert_invariant(fake, window_id);
  }
});

// Each move is a window and the one focused last, which takes its hidden workspaces.
for (const { route, gaps_after } of [{ route: [[2, 1], [1, 3], [3, 1]], gaps_after: [0] }, { route: [[2, 1], [1, 2], [2, 1]], gaps_after: [0, 1] }]) {
  test(`three moves in a row, ${route.map(([from, to]) => `${from} to ${to}`).join(", ")}, keep every tab's workspace, whatever the gap`, async () => {
    for (let gap = 0; gap <= 120; gap += 1) {
      const { fake, workspaces, mail, mail_tabs } = await three_with_mail();
      for (const [at, [from, to]] of route.entries()) {
        fake.recent = [to!];
        await workspaces.move_out(from!);
        if (gaps_after.includes(at)) await pass_turns(gap);
      }
      await settle_three(workspaces);
      assert.equal(fake.state.filter((tab) => tab.value === mail).length, mail_tabs.length, `gap ${gap}`);
      assert.deepEqual(moving_entries(fake), [], `gap ${gap}`);
    }
  });
}

test("the attach of a first move leaves the entry of a later move of the same tab to the same window", async () => {
  const { fake, deps, of } = await far_windows({ listening: false, extra: [{ id: 30, window_id: 2, active: false, value: "mail" }] });
  const fresh = create_workspaces(deps);
  const entry = { workspace: "mail", to: 2, move: "first" };
  of(30)!.hidden = false;
  fake.session.set("desertfox_workspace_moving", { 30: entry });
  let is_replaced = false;
  fake.before_hide = () => {
    is_replaced = true;
    of(30)!.window_id = 1;
    fake.session.set("desertfox_workspace_moving", { 30: { ...entry, move: "later" } });
  };
  await fresh.attached(30, 2);
  assert.ok(is_replaced);
  assert.deepEqual(fake.session.get("desertfox_workspace_moving"), { 30: { ...entry, move: "later" } });
  fake.attach(30, 2);
  await fresh.attached(30, 2);
  assert.deepEqual([of(30)!.value, moving_entries(fake)], ["mail", []]);
});

test("a late attach whose tab a second move took on from a third window leaves the second move's entry", async () => {
  const { fake, deps, at } = await far_windows({ ...third_window(), listening: false, extra: [...third_window().extra, { id: 30, window_id: 3, active: false, value: "mail" }] });
  const fresh = create_workspaces(deps);
  const second = { 30: { workspace: "mail", to: 1, move: "second" } };
  fake.session.set("desertfox_workspace_moving", { 30: { workspace: "mail", to: 2, move: "first" } });
  const window_of_tab = deps.window_of_tab;
  deps.window_of_tab = async (tab_id) => {
    const answer = await window_of_tab(tab_id);
    fake.session.set("desertfox_workspace_moving", second);
    return answer;
  };
  await fresh.attached(30, 2);
  deps.window_of_tab = window_of_tab;
  assert.deepEqual(fake.session.get("desertfox_workspace_moving"), second);
  fake.attach(30, 1);
  await fresh.attached(30, 1);
  assert.deepEqual([at(30), moving_entries(fake)], [[1, "mail", true], []]);
});

test("the end of a first move leaves the entry of a second move that took on a tab dragged to a third window", async () => {
  const harness = await far_windows(third_window());
  const { fake, workspaces, at } = harness;
  const second = { workspace: "mail", to: 1, move: "second" };
  await between_two_moves(harness, () => workspaces.send(1, [2, 3], "mail"), async () => {
    fake.attach(2, 3);
    await pass_turns(200);
    fake.session.set("desertfox_workspace_moving", { ...(fake.session.get("desertfox_workspace_moving") as object), 2: second });
  });
  assert.deepEqual((fake.session.get("desertfox_workspace_moving") as Record<string, unknown>)[2], second);
  await settle_three(workspaces);
  assert.deepEqual([at(2), at(3)], [[3, "third", false], IN_MAIL]);
});

// The start reads entries of every build: the workspace id alone, then with the window, then with the move.
test("the start gives arrived tabs their workspace and drops the entries, in every shape of the entry", async () => {
  for (const entry of ["mail", { workspace: "mail", to: 2 }, { workspace: "mail", to: 2, move: "m" }]) {
    const { fake, deps, at } = await far_windows({ listening: false, extra: [{ id: 30, window_id: 2, active: false, value: "here" }, { id: 31, window_id: 1, active: false, value: "here" }] });
    fake.session.set("desertfox_workspace_moving", { 30: entry, ...(typeof entry === "object" && { 31: entry }) });
    const fresh = create_workspaces(deps);
    await wire_workspace_events(fake.events, fresh);
    await settle_all(fresh);
    assert.deepEqual([at(30), at(31), moving_entries(fake)], [IN_MAIL, [1, "here", false], []]);
    assert_invariant(fake, 1);
    assert_invariant(fake, 2);
  }
});

test("a move writes one id on the entries of all its tabs, and the next move another", async () => {
  const { fake, workspaces } = await far_windows({ listening: false });
  const ids = () => Object.values(fake.session.get("desertfox_workspace_moving") as Record<string, { move: string }>).map((entry) => entry.move);
  await workspaces.send(1, [2, 3], "mail");
  const [first, same] = ids();
  assert.ok(first !== undefined && first === same);
  await workspaces.bring(1, "mail");
  const [second, ...rest] = ids();
  assert.ok(second !== undefined && second !== first && rest.length > 0 && rest.every((id) => id === second), JSON.stringify(ids()));
});

// A tab joins a group that a move takes whole, after the move planned it. The entries of the move are stored right after the plan.
function after_the_plan({ deps }: { deps: WorkspaceDeps }, step: () => void) {
  const { set } = deps.session;
  let is_first = true;
  deps.session.set = async (key, value) => {
    await set(key, value);
    if (key !== "desertfox_workspace_moving" || !is_first) return;
    is_first = false;
    step();
  };
}

test("a tab that joins a hidden group as it moves keeps its window and workspace with the group, and the moved tabs go loose", async () => {
  for (const command of ["bring", "move_out"] as const) {
    const harness = await two_windows();
    const { fake, deps, workspaces, id_of, mail_tabs } = harness;
    const mail = id_of("mail")!;
    await workspaces.create(1, "own");
    const joiner = fake.open({ window_id: 2 });
    await settle_all(workspaces);
    after_the_plan({ deps }, () => (fake.state.find((tab) => tab.id === joiner)!.group_id = 9));
    fake.recent = [1];
    await (command === "bring" ? workspaces.bring(1, "mail") : workspaces.move_out(2));
    await pass_turns(400);
    await settle_all(workspaces);
    const joined = fake.state.find((tab) => tab.id === joiner)!;
    assert.deepEqual([joined.window_id, joined.value, joined.hidden, joined.group_id], [2, id_of("docs"), false, 9], command);
    const moved = fake.state.filter((tab) => tab.value === mail);
    assert.deepEqual(moved.map((tab) => [tab.window_id, tab.group_id]), [1, 1, 1, 1].map((window_id) => [window_id, -1]), command);
    assert.deepEqual(moved.map((tab) => tab.id).filter((id) => mail_tabs.includes(id)), mail_tabs, "the tabs keep their order");
    assert.ok(!fake.log.some((line) => line.startsWith("move group")), command);
    assert.deepEqual(moving_entries(fake), [], command);
    assert_invariant(fake, 1);
    assert_invariant(fake, 2);
  }
});

test("a tab that joins a sent group as it moves stays in the window with the group", async () => {
  const harness = await far_windows();
  const { fake, workspaces, of, at, ended } = harness;
  grouped(fake, [2, 3]);
  after_the_plan(harness, () => (of(1)!.group_id = 7));
  const { sent } = await workspaces.send(1, [2, 3], "mail");
  await ended();
  assert.deepEqual([sent, at(1), at(2), at(3)], [2, [1, "here", false], IN_MAIL, IN_MAIL]);
  assert.deepEqual([of(1)!.group_id, of(2)!.group_id, of(3)!.group_id], [7, -1, -1]);
});

test("a tab of the move that joins another of its groups goes along, and the group stays whole", async () => {
  const harness = await far_windows();
  const { fake, workspaces, of, at, ended } = harness;
  grouped(fake, [1, 2]);
  fake.open({ value: "here" });
  await settle_all(workspaces);
  after_the_plan(harness, () => (of(3)!.group_id = 7));
  await workspaces.send(1, [1, 2, 3], "mail");
  await ended();
  assert.deepEqual([1, 2, 3].map(at), [IN_MAIL, IN_MAIL, IN_MAIL]);
  assert.deepEqual([1, 2, 3].map((id) => of(id)!.group_id), [7, 7, 7]);
  assert.deepEqual(moves_of(fake), ["move group 7 to 2"]);
});

test("a tab that joined a moved group and was dragged on to a third window is not pulled back by its own step", async () => {
  const harness = await far_windows(third_window());
  const { fake, deps, workspaces, of, at } = harness;
  grouped(fake, [1, 2]);
  fake.open({ value: "here" });
  await settle_all(workspaces);
  after_the_plan(harness, () => (of(3)!.group_id = 7));
  const { move_group } = deps;
  deps.move_group = async (group_id, window_id) => {
    await move_group(group_id, window_id);
    fake.attach(3, 3);
    await pass_turns(200);
  };
  await workspaces.send(1, [1, 2, 3], "mail");
  await settle_three(workspaces);
  assert.deepEqual([1, 2, 3].map(at), [IN_MAIL, IN_MAIL, [3, "third", false]]);
});

test("a tab that joined a group whose move Firefox refuses still goes by its own step", async () => {
  const harness = await far_windows();
  const { fake, deps, workspaces, of, at, ended } = harness;
  grouped(fake, [1, 2]);
  fake.open({ value: "here" });
  await settle_all(workspaces);
  after_the_plan(harness, () => (of(3)!.group_id = 7));
  deps.move_group = async () => {
    throw new Error("refused");
  };
  await workspaces.send(1, [1, 2, 3], "mail");
  await ended();
  assert.deepEqual([1, 2, 3].map(at), [[1, "here", false], [1, "here", false], IN_MAIL]);
});

test("a sent tab that left its group goes loose, with and without another tab that joined, and a tab pinned meanwhile stays", async () => {
  for (const joins of [true, false]) {
    for (const pins of [true, false]) {
      const harness = await far_windows();
      const { fake, workspaces, of, at, ended } = harness;
      grouped(fake, [2, 3]);
      after_the_plan(harness, () => {
        Object.assign(of(3)!, { group_id: -1, pinned: pins });
        if (joins) of(1)!.group_id = 7;
      });
      const { sent } = await workspaces.send(1, [2, 3], "mail");
      await ended();
      assert.equal(sent, pins ? 1 : 2);
      assert.deepEqual([at(1), at(2), of(3)!.window_id, of(3)!.group_id], [[1, "here", false], IN_MAIL, pins ? 1 : 2, -1], `joins ${joins}, pins ${pins}`);
      assert.deepEqual([of(1)!.group_id, of(2)!.group_id], [joins ? 7 : -1, -1], "a single tab left in its group goes loose too");
    }
  }
});

test("the last tab of a group the others left stays grouped when the group itself is sent or its whole workspace moves", async () => {
  const sending = await far_windows();
  grouped(sending.fake, [2, 3]);
  after_the_plan(sending, () => (sending.of(3)!.group_id = -1));
  await sending.workspaces.send(1, [2, 3], "mail", { whole_group: true });
  await sending.ended();
  assert.deepEqual([sending.at(2), sending.of(2)!.group_id, sending.at(3), sending.of(3)!.group_id], [IN_MAIL, 7, IN_MAIL, -1]);
  const { fake, deps, workspaces, mail_tabs } = await two_windows();
  const of = (id: number) => fake.state.find((tab) => tab.id === id)!;
  after_the_plan({ deps }, () => (of(mail_tabs[1]!).group_id = -1));
  await workspaces.bring(1, "mail");
  assert.deepEqual(mail_tabs.map((id) => [of(id).window_id, of(id).group_id]), [[1, 9], [1, -1], [1, -1]]);
});

test("a planned group the user dragged to a third window is still taken from there", async () => {
  const harness = await far_windows(third_window());
  const { fake, workspaces, of, at, ended } = harness;
  grouped(fake, [2, 3]);
  after_the_plan(harness, () => [2, 3].forEach((id) => fake.attach(id, 3)));
  await workspaces.send(1, [2, 3], "mail");
  await ended();
  assert.deepEqual([at(2), at(3), of(2)!.group_id], [IN_MAIL, IN_MAIL, 7]);
});

test("a bring whose only tab closes right after it arrived refuses and opens no tab", async () => {
  const { fake, deps, workspaces, of, ended } = await far_windows();
  const { read_tag } = deps;
  deps.read_tag = async (tab_id) => {
    if (tab_id === 12 && of(12)?.window_id === 1) fake.remove(12);
    return read_tag(tab_id);
  };
  const before = fake.state.filter((tab) => tab.id !== 12).map((tab) => tab.id);
  await assert.rejects(workspaces.bring(1, "mail"), /Firefox moved no tab of "mail"/);
  await ended();
  assert.deepEqual([fake.state.map((tab) => tab.id), fake.window_values.get(1)], [before, "here"]);
});

test("a send counts only the tabs still there after it, not one that closed or was dragged on", async () => {
  for (const leaves of ["closed", "dragged on"]) {
    const { fake, deps, workspaces, of } = await far_windows(third_window());
    const { read_tag } = deps;
    deps.read_tag = async (tab_id) => {
      if (tab_id === 2 && of(2)?.window_id === 2) {
        if (leaves === "closed") fake.remove(2);
        else fake.attach(2, 3);
      }
      return read_tag(tab_id);
    };
    const { sent, other_window } = await workspaces.send(1, [2, 3], "mail");
    assert.deepEqual([sent, other_window], [1, { tried: 2 }], leaves);
    await settle_three(workspaces);
    assert.deepEqual(moving_entries(fake), [], leaves);
  }
});

test("a group whose step runs first leaves the tabs of the next group to that group", async () => {
  const harness = await far_windows({ extra: [5, 6].map((id) => ({ id, active: false, value: "here", group_id: 8 })) });
  const { fake, workspaces, of, ended } = harness;
  grouped(fake, [2, 3]);
  await workspaces.send(1, [2, 3, 5, 6], "mail");
  await ended();
  assert.deepEqual([2, 3, 5, 6].map((id) => [of(id)!.window_id, of(id)!.group_id]), [[2, 7], [2, 7], [2, 8], [2, 8]]);
  assert.deepEqual(moves_of(fake), ["move group 7 to 2", "move group 8 to 2"]);
});

test("a hidden tab that left its group moves with its workspace", async () => {
  const { fake, deps, workspaces, id_of, mail_tabs } = await two_windows();
  await workspaces.create(1, "own");
  const joiner = fake.open({ window_id: 2 });
  await settle_all(workspaces);
  const of = (id: number) => fake.state.find((tab) => tab.id === id)!;
  after_the_plan({ deps }, () => {
    of(mail_tabs[0]!).group_id = -1;
    of(joiner).group_id = 9;
  });
  await workspaces.bring(1, "mail");
  await pass_turns(400);
  await settle_all(workspaces);
  assert.ok(mail_tabs.every((id) => of(id).window_id === 1 && of(id).value === id_of("mail")));
  assert.deepEqual([of(joiner).window_id, of(joiner).group_id, of(joiner).value], [2, 9, id_of("docs")]);
  for (const window_id of [1, 2]) assert_invariant(fake, window_id);
});

test("a background that dies while it moves the tabs of a joined group loose leaves each tab in one whole workspace", async () => {
  const harness = await far_windows({ listening: false });
  const { fake, deps, workspaces, of, at } = harness;
  grouped(fake, [2, 3]);
  after_the_plan(harness, () => (of(1)!.group_id = 7));
  let moves = 0;
  fake.before_move = () => (moves++ === 0 ? undefined : new Promise<void>(() => {}));
  void workspaces.send(1, [2, 3], "mail");
  for (let turn = 0; turn < 400 && moves < 2; turn += 1) await pass_turns(1);
  assert.equal(moves, 2, "the tabs move one by one");
  fake.before_move = undefined;
  const fresh = create_workspaces(deps);
  await wire_workspace_events(fake.events, fresh);
  await settle_all(fresh);
  assert.deepEqual([at(1), at(2), at(3), moving_entries(fake)], [[1, "here", false], IN_MAIL, [1, "here", false], []]);
  for (const window_id of [1, 2]) assert_invariant(fake, window_id);
});

test("bring and send take a workspace its window has left, before the event of the tab the user selected there arrives", async () => {
  const select_unheard = (fake: Awaited<ReturnType<typeof far_windows>>["fake"], id: number) => {
    for (const tab of fake.state) if (tab.window_id === 2) tab.active = tab.id === id;
    fake.state.find((tab) => tab.id === id)!.hidden = false;
  };
  const bringing = await far_windows();
  select_unheard(bringing.fake, 12);
  await bringing.workspaces.bring(1, "docs");
  await bringing.ended();
  assert.deepEqual([bringing.at(10), bringing.at(11), bringing.at(12)], [[1, "docs", false], [1, "docs", false], [2, "mail", false]]);
  const sending = await far_windows();
  select_unheard(sending.fake, 12);
  await sending.workspaces.send(1, [2], "docs");
  await sending.ended();
  assert.deepEqual([sending.at(2), sending.at(12)], [[2, "docs", true], [2, "mail", false]]);
});

for (const { what, command, refusal } of [
  { what: "a bring", command: (workspaces: ReturnType<typeof create_workspaces>) => workspaces.bring(1, "docs"), refusal: /Workspace docs is shown in another window/ },
  { what: "a send up", command: (workspaces: ReturnType<typeof create_workspaces>) => workspaces.send(1, [2], "docs"), refusal: /Workspace docs is shown in another window/ },
  { what: "a send down", command: (workspaces: ReturnType<typeof create_workspaces>) => workspaces.send(2, [10], "here"), refusal: /Workspace here is shown in another window/ },
]) {
  test(`${what} to a workspace the other window shows waits for a busy turn there, then refuses and changes nothing`, async () => {
    const harness = await far_windows();
    const { fake, workspaces } = harness;
    const before = structuredClone(fake.state);
    const { open } = await hold_turn(harness, 2);
    let is_settled = false;
    const refused = assert.rejects(command(workspaces), refusal).finally(() => (is_settled = true));
    await pass_turns(60);
    assert.equal(is_settled, false, "it did not wait");
    await open();
    await within_2s(refused, "the refusal never comes");
    await settle_all(workspaces);
    assert.deepEqual([fake.state, moves_of(fake)], [before, []]);
  });
}

// A dormant window 1 with only tabs that cannot join a workspace, and a window 2 that shows docs and hides mail.
async function no_tab_can_join(shape: "pinned" | "pinned and unloaded") {
  const harness = await started([{ pinned: true }, ...(shape === "pinned" ? [] : [{ discarded: true, active: false }]), { id: 50, window_id: 2, active: true }], { windows: [1, 2].map((id) => ({ id, incognito: false })) });
  await harness.workspaces.create(2, "mail");
  await harness.workspaces.create(2, "docs");
  await settle_all(harness.workspaces);
  harness.fake.recent = [1, 2];
  return harness;
}

for (const shape of ["pinned", "pinned and unloaded"] as const) {
  for (const how of ["Wc", "the module's close move"] as const) {
    test(`${how} into a dormant window with only ${shape} tabs opens one unselected tab there and hides the moved workspace`, async () => {
      const { fake, workspaces, id_of } = await no_tab_can_join(shape);
      const before = fake.state.filter((tab) => tab.window_id === 1).map((tab) => tab.id);
      if (how === "Wc") await workspaces.move_out(2);
      else await fake.close_window(2, { move_hidden_to: 1 });
      await pass_turns(600);
      await settle_all(workspaces);
      const here = fake.state.filter((tab) => tab.window_id === 1);
      const first = fake.window_values.get(1);
      assert.ok(first !== undefined && first !== id_of("mail"));
      assert.equal(here.find((tab) => tab.active)!.id, 1, "the pinned tab keeps the focus");
      assert.ok(here.some((tab) => tab.value === id_of("mail")) && here.filter((tab) => tab.value === id_of("mail")).every((tab) => tab.hidden));
      const opened = here.filter((tab) => !before.includes(tab.id) && tab.value === first);
      assert.deepEqual(opened.map((tab) => [tab.active, tab.hidden]), [[false, false]]);
      assert_invariant(fake, 1);
      await workspaces.switch_to(1, "mail");
      await settle_all(workspaces);
      assert.equal(fake.window_values.get(1), id_of("mail"), "the moved workspace can be switched to");
    });
  }
}

test("a wake or a Wc opens no tab in a dormant window whose own tab joins the first workspace, and ww opens none in a pinned-only one", async () => {
  const plain_target = await two_windows();
  plain_target.fake.recent = [1];
  let created: number[] = [];
  const count_creates = ({ deps }: { deps: WorkspaceDeps }) => {
    const { create_tab } = deps;
    created = [];
    deps.create_tab = (window_id, options) => (created.push(window_id), create_tab(window_id, options));
  };
  count_creates(plain_target);
  await plain_target.workspaces.move_out(2);
  assert.deepEqual(created, []);
  const pinned_target = await no_tab_can_join("pinned");
  count_creates(pinned_target);
  await pinned_target.workspaces.bring(1, "mail");
  assert.deepEqual(created, []);
  assert.equal(pinned_target.fake.window_values.get(1), pinned_target.id_of("mail"));
});

for (const { what, tab, moves_in, opens } of [
  { what: "a selected tab of an ended workspace", tab: { value: "ended" }, moves_in: false, opens: 0 },
  { what: "a selected tab of the workspace that moves in", tab: { value: "ended" }, moves_in: true, opens: 0 },
  { what: "a pinned tab selected beside a tab of an ended workspace", tab: { value: "ended", active: false }, moves_in: false, opens: 1 },
]) {
  for (const how of ["Wc", "the module's close move"] as const) {
    test(`${how} into a dormant window with ${what} opens ${opens === 0 ? "no tab" : "one tab"}`, async () => {
      const { fake, deps, workspaces, id_of } = await started([{ ...tab, value: undefined }, ...(opens === 0 ? [] : [{ pinned: true, active: true }]), { id: 50, window_id: 2, active: true }], { windows: [1, 2].map((id) => ({ id, incognito: false })) });
      // The tag arrives after the start, so no start wake sees it.
      fake.state[0]!.value = tab.value;
      await workspaces.create(2, "mail");
      await workspaces.create(2, "docs");
      await settle_all(workspaces);
      if (moves_in) fake.state.find((each) => each.window_id === 1)!.value = id_of("mail")!;
      fake.recent = [1, 2];
      let created = 0;
      const { create_tab } = deps;
      deps.create_tab = (window_id, options) => ((created += 1), create_tab(window_id, options));
      if (how === "Wc") await workspaces.move_out(2);
      else await fake.close_window(2, { move_hidden_to: 1 });
      await pass_turns(600);
      await settle_all(workspaces);
      assert.equal(created, opens);
      const mail = fake.state.filter((each) => each.window_id === 1 && each.value === id_of("mail"));
      assert.ok(mail.length > 0);
      assert_invariant(fake, 1);
      if (opens === 1) assert.ok(fake.state.find((each) => each.window_id === 1 && each.pinned)!.active, "the pinned tab keeps the focus");
    });
  }
}

test("a wake whose new tab Firefox refused happens at a later reconcile of the window, once", async () => {
  const { fake, deps, workspaces, id_of } = await no_tab_can_join("pinned");
  const { create_tab } = deps;
  let calls = 0;
  deps.create_tab = async (window_id, options) => {
    calls += 1;
    if (calls === 1) throw new Error("refused");
    return create_tab(window_id, options);
  };
  await fake.close_window(2, { move_hidden_to: 1 });
  await pass_turns(400);
  assert.deepEqual([calls, fake.window_values.get(1)], [1, undefined]);
  for (let round = 0; round < 3; round += 1) await workspaces.reconcile(1);
  await pass_turns(400);
  assert.equal(calls, 2);
  assert.ok((await workspaces.rows(1)).some((row) => row.here && row.id === id_of("mail")));
  assert_invariant(fake, 1);
});

test("a wake whose shown workspace Firefox refused to store opens one tab, not one per reconcile", async () => {
  for (const refusals of [1, 2, Infinity]) {
    const { fake, deps, workspaces } = await no_tab_can_join("pinned");
    const { create_tab, write_active } = deps;
    let created = 0;
    let refused = 0;
    deps.create_tab = (window_id, options) => ((created += 1), create_tab(window_id, options));
    // An end for the endless case, so a failure does not run on after the test.
    deps.write_active = (window_id, workspace) => (refused < refusals && created < 20 ? ((refused += 1), Promise.reject(new Error("refused"))) : write_active(window_id, workspace));
    await fake.close_window(2, { move_hidden_to: 1 });
    await pass_turns(600);
    for (let round = 0; round < 5; round += 1) await workspaces.reconcile(1);
    assert.equal(created, 1, `${refusals} refusals`);
    assert.ok(refused > 0, "the write was refused");
  }
});

test("a Wc whose new tab Firefox refused leaves the target dormant, and the next one opens it and hides the workspace", async () => {
  const { fake, deps, workspaces, id_of } = await no_tab_can_join("pinned");
  const { create_tab } = deps;
  deps.create_tab = async () => {
    deps.create_tab = create_tab;
    throw new Error("refused");
  };
  await assert.rejects(workspaces.move_out(2), /refused/);
  assert.deepEqual([fake.window_values.get(1), moves_of(fake)], [undefined, []]);
  await workspaces.move_out(2);
  await pass_turns(400);
  await settle_all(workspaces);
  const here = fake.state.filter((tab) => tab.window_id === 1);
  assert.ok(here.find((tab) => tab.pinned)!.active);
  assert.equal(here.filter((tab) => !tab.pinned && !tab.hidden && tab.value === fake.window_values.get(1)).length, 1);
  assert.ok(here.some((tab) => tab.value === id_of("mail")) && here.every((tab) => tab.value !== id_of("mail") || tab.hidden));
  assert_invariant(fake, 1);
});

test("a Wc whose pinned-only target closes as its new tab opens rejects, and its workspaces stay in the window", async () => {
  const { fake, deps, workspaces, id_of } = await no_tab_can_join("pinned");
  deps.create_tab = async () => {
    await fake.close_window(1);
    throw new Error("Invalid window ID");
  };
  await assert.rejects(within_2s(workspaces.move_out(2), "the close never ends"), /Invalid window ID/);
  await pass_turns(200);
  await workspaces.reconcile(2);
  const mail = fake.state.filter((tab) => tab.value === id_of("mail"));
  assert.ok(mail.length > 0 && mail.every((tab) => tab.window_id === 2 && tab.hidden));
  assert.deepEqual(moving_entries(fake), []);
  assert_invariant(fake, 2);
});

test("two windows that close into one pinned-only window at once open one new tab there and lose no workspace", async () => {
  const harness = await started([{ pinned: true }, { id: 50, window_id: 2, active: true }, { id: 60, window_id: 3, active: true }], { windows: [1, 2, 3].map((id) => ({ id, incognito: false })) });
  const { fake, workspaces, id_of } = harness;
  for (const [window_id, name] of [[2, "mail"], [3, "news"]] as const) {
    await workspaces.create(window_id, name);
    await workspaces.create(window_id, `${name} shown`);
  }
  await settle_three(workspaces);
  fake.recent = [1, 2, 3];
  await within_2s(Promise.all([workspaces.move_out(2), workspaces.move_out(3)]), "the closes wait on each other");
  await settle_three(workspaces);
  for (const name of ["mail", "news"]) assert.deepEqual(fake.state.filter((tab) => tab.value === id_of(name)).map((tab) => [tab.window_id, tab.hidden]), [[1, true]], name);
  assert.equal(fake.state.filter((tab) => tab.window_id === 1 && !tab.hidden && !tab.pinned).length, 1);
  assert_invariant(fake, 1);
});

const MINUTE = 60_000;
const START = 1_000_000_000;
const HOUR_AGO = START - 60 * MINUTE;

test("the unload times that cannot be read are dropped", () => {
  assert.deepEqual(read_left_times({ a: 5, b: 0, c: -1, d: Number.NaN, e: "5", f: Number.POSITIVE_INFINITY }), { a: 5, b: 0 });
  for (const value of [undefined, null, "a", 5, [5]]) assert.deepEqual(read_left_times(value), {});
});

test("the unload plan takes the hidden loaded tabs of the workspaces left long enough ago, and no time of the shown or of a gone one", () => {
  const tabs = [plain(1, { workspace: "shown", active: true }), plain(2, { workspace: "shown", hidden: true }), plain(3, { hidden: true }), plain(4, { hidden: true, discarded: true }), plain(5), plain(6, { hidden: true, pinned: true }), plain(7, { workspace: "fresh", hidden: true }), plain(8, { workspace: "new", hidden: true }), plain(9, { workspace: "done", hidden: true }), plain(10, { workspace: "ahead", hidden: true }), plain(11, { workspace: undefined, hidden: true })];
  const left = { shown: 1, a: HOUR_AGO, fresh: HOUR_AGO + 1, done: 0, ahead: START + MINUTE, gone: 1 };
  assert.deepEqual(plan_unload("shown", tabs, left, START, 60), {
    left: { a: HOUR_AGO, fresh: HOUR_AGO + 1, new: START, done: 0, ahead: START },
    due: [{ workspace: "a", left_at: HOUR_AGO, tab_ids: [3] }],
  });
  assert.deepEqual(plan_unload("shown", tabs, left, START, 0).due, []);
  assert.deepEqual(plan_unload("a", [plain(1, { active: true }), plain(2, { workspace: "b", hidden: true, discarded: true })], { b: 1 }, START, 60), { left: { b: 1 }, due: [] });
});

// Window 1 shows "b" (tab 1) and hides "a" (tabs 2 to 4), which it left an hour ago.
async function an_hour_left(hidden_tabs: Partial<FakeTab>[] = [{}, {}, {}], { extra = [] as Partial<FakeTab>[], left = { a: HOUR_AGO } as LeftTimes, listening = true, windows = [{ id: 1, incognito: false, value: "b" }] as { id: number; incognito: boolean; value?: string }[] } = {}) {
  const tabs = [{ value: "b", active: true }, ...hidden_tabs.map((tab) => ({ value: "a", hidden: true, ...tab })), ...extra];
  const registry = ["b", "a", "c", "d"].map((id, at) => ({ id, name: id, num: at + 1 }));
  const harness = await started(tabs, { windows, registry }, { listening });
  harness.fake.now = START;
  if (Object.keys(left).length > 0) harness.fake.left_values.set(1, left);
  const setting = { minutes: 60 };
  const tick = () => harness.workspaces.unload_left(async () => setting.minutes);
  const loaded = () => harness.fake.state.filter((tab) => tab.value === "a" && !tab.discarded).map((tab) => tab.id);
  // Holds the discard of a tab, as a hung page does.
  const hang = (id: number) => {
    let answer = () => {};
    let reached = () => {};
    const hung = new Promise<void>((resolve) => (reached = resolve));
    harness.fake.before_discard = (asked) => (asked === id ? new Promise<void>((resolve) => ((answer = resolve), reached())) : undefined);
    return { hung, answer: () => answer() };
  };
  return { ...harness, setting, tick, loaded, hang };
}

test("a check unloads the hidden tabs of a workspace left an hour ago once, and nothing of one left a moment later", async () => {
  const { fake, tick } = await an_hour_left([{}, {}, {}], { extra: [{ value: "c", hidden: true }], left: { a: HOUR_AGO, c: HOUR_AGO + 1 } });
  await tick();
  assert.deepEqual([fake.discards, fake.left_values.get(1)], [[2, 3, 4], { a: 0, c: HOUR_AGO + 1 }]);
  assert.deepEqual(fake.state.map((tab) => [tab.hidden, tab.value]), [[false, "b"], [true, "a"], [true, "a"], [true, "a"], [true, "c"]]);
  assert_invariant(fake);
});

test("a computer that slept for hours unloads at the first check after it", async () => {
  const { fake, tick } = await an_hour_left([{}], { left: { a: START - MINUTE } });
  await tick();
  assert.deepEqual(fake.discards, []);
  fake.now += 3 * 60 * MINUTE;
  await tick();
  assert.deepEqual(fake.discards, [2]);
});

test("a restart keeps the times, and a pass it cut short is finished by the new background", async () => {
  const { fake, deps, tick, hang } = await an_hour_left();
  hang(3);
  void tick();
  await pass_turns(60);
  assert.deepEqual([fake.discards, fake.left_values.get(1)], [[2, 3], { a: HOUR_AGO }]);
  fake.before_discard = undefined;
  const restarted = create_workspaces(deps);
  await restarted.unload_left(async () => 60);
  assert.deepEqual([fake.discards, fake.left_values.get(1)], [[2, 3, 3, 4], { a: 0 }]);
});

test("a hidden workspace with no time gets that of the next check and unloads an hour after it", async () => {
  const { fake, tick } = await an_hour_left([{}], { left: {} });
  await tick();
  assert.deepEqual([fake.discards, fake.left_values.get(1)], [[], { a: START }]);
  fake.now += 60 * MINUTE;
  await tick();
  assert.deepEqual(fake.discards, [2]);
});

test("every way to leave a workspace stores the time and drops that of the shown one", async () => {
  const ways: [string, (harness: Awaited<ReturnType<typeof an_hour_left>>) => Promise<unknown>, string][] = [
    ["switch", ({ workspaces }) => workspaces.switch_to(1, "a"), "a"],
    ["number", ({ workspaces }) => workspaces.go_to_number(1, 2), "a"],
    ["last", ({ workspaces }) => workspaces.last(1), "a"],
    ["open", ({ workspaces }) => workspaces.open(1, "a"), "a"],
    ["followed tab", async ({ fake, settled }) => (fake.activate(2), settled()), "a"],
    ["new", ({ workspaces }) => workspaces.create(1, "news"), "w1"],
    ["last shown tab", ({ workspaces }) => workspaces.show_another(1, [1, 3]), "a"],
    ["send that follows", ({ workspaces }) => workspaces.send(1, [3], "a", { follow: true }), "a"],
  ];
  for (const [way, leave, shown] of ways) {
    const harness = await an_hour_left([{}], { extra: [{ value: "b" }] });
    await leave(harness);
    await harness.settled();
    assert.equal(harness.fake.window_values.get(1), shown, way);
    assert.deepEqual(harness.fake.left_values.get(1), shown === "a" ? { b: START } : { a: HOUR_AGO, b: START }, way);
  }
});

test("a send of every shown tab to another window stores the time of the workspace the window leaves", async () => {
  const { fake, workspaces } = await an_hour_left([{}], { extra: [{ id: 50, window_id: 2, active: true, value: "d" }, { id: 51, window_id: 2, hidden: true, value: "c" }], windows: [{ id: 1, incognito: false, value: "b" }, { id: 2, incognito: false, value: "d" }] });
  await workspaces.send(1, [1], "c");
  assert.deepEqual([fake.window_values.get(1), fake.left_values.get(1)], ["a", { b: START }]);
});

test("a crash before the time of a leave is written leaves none, and a refused write does not stop the switch", async () => {
  const { fake, workspaces, tick } = await an_hour_left([{}]);
  fake.before_left_write = () => {
    throw new Error("refused");
  };
  await workspaces.switch_to(1, "a");
  assert_invariant(fake);
  fake.before_left_write = undefined;
  await tick();
  assert.deepEqual([fake.discards, fake.left_values.get(1)], [[], { b: START }]);
});

test("a tab that loads and plays sound is tried again once it has loaded and is silent", async () => {
  const { fake, tick, loaded } = await an_hour_left([{ loading: true, audible: true }]);
  await tick();
  assert.deepEqual([fake.discards, fake.left_values.get(1)], [[], { a: HOUR_AGO }]);
  Object.assign(fake.state[1]!, { loading: false, audible: false });
  await tick();
  assert.deepEqual([loaded(), fake.left_values.get(1)], [[], { a: 0 }]);
});

test("the leave times are read and written under one window value, and the unload asks Firefox about a hidden tab of the window only", async () => {
  const values = new Map<string, unknown>();
  const firefox_tab = { id: 5, windowId: 1, index: 0, active: false, pinned: false, hidden: true, discarded: false, status: "complete" };
  const sessions = { getWindowValue: async (window_id: number, key: string) => values.get(`${window_id} ${key}`), setWindowValue: async (window_id: number, key: string, value: unknown) => void values.set(`${window_id} ${key}`, value) };
  const tabs = { get: async () => firefox_tab, discard: async () => void (firefox_tab.discarded = true) };
  Object.assign(globalThis, { browser: { sessions, tabs } });
  try {
    await browser_workspace_deps.write_left(1, { a: 5 });
    assert.deepEqual([...values], [["1 workspace_left_at", { a: 5 }]]);
    assert.deepEqual([await browser_workspace_deps.read_left(1), await browser_workspace_deps.read_left(2)], [{ a: 5 }, {}]);
    values.set("1 workspace_left_at", "broken");
    assert.deepEqual(await browser_workspace_deps.read_left(1), {});
    firefox_tab.status = "loading";
    assert.equal(await browser_workspace_deps.unload(5, 1), "loading");
    firefox_tab.status = "complete";
    await browser_workspace_deps.unload(5, 2);
    assert.equal(firefox_tab.discarded, false);
    assert.equal(await browser_workspace_deps.unload(5, 1), undefined);
    assert.equal(firefox_tab.discarded, true);
  } finally {
    Reflect.deleteProperty(globalThis, "browser");
  }
});

test("a tab that loads is taken by the next check, and the workspace is done only then", async () => {
  const { fake, tick, loaded } = await an_hour_left([{}, { loading: true }, {}]);
  await tick();
  assert.deepEqual([loaded(), fake.left_values.get(1)], [[3], { a: HOUR_AGO }]);
  fake.state.find((tab) => tab.id === 3)!.loading = false;
  await tick();
  assert.deepEqual([fake.discards, fake.left_values.get(1)], [[2, 4, 3], { a: 0 }]);
});

test("tabs that share, play sound or sit in a split view stay loaded, and a page Firefox keeps is tried once for each leave", async () => {
  const { fake, workspaces, tick, loaded } = await an_hour_left([{ sharing: true }, { audible: true }, { split_id: 7 }, { split_id: 7 }, {}, {}]);
  fake.refused_discards.add(6);
  await tick();
  await tick();
  assert.deepEqual([fake.discards, loaded(), fake.left_values.get(1)], [[6, 7], [2, 3, 4, 5, 6], { a: 0 }]);
  await workspaces.switch_to(1, "a");
  await workspaces.switch_to(1, "b");
  assert.deepEqual(fake.left_values.get(1), { a: START });
  fake.now += 60 * MINUTE;
  fake.state.find((tab) => tab.id === 7)!.discarded = false;
  await tick();
  assert.ok(fake.discards.slice(2).includes(6) && fake.discards.slice(2).includes(7));
});

test("a tab that changes between the plan and its turn stays loaded", async () => {
  const changes: [string, (fake: ReturnType<typeof fake_firefox>["fake"], tab: FakeTab) => void][] = [
    ["pinned", (_fake, tab) => (tab.pinned = true)],
    ["plays sound", (_fake, tab) => (tab.audible = true)],
    ["shares", (_fake, tab) => (tab.sharing = true)],
    ["joins a split view", (_fake, tab) => (tab.split_id = 7)],
    ["loads", (_fake, tab) => (tab.loading = true)],
    ["is shown", (_fake, tab) => (tab.hidden = false)],
    ["is in another window and hidden there", (_fake, tab) => (tab.window_id = 2)],
    ["closes", (fake, tab) => fake.remove(tab.id)],
  ];
  for (const [change, act] of changes) {
    const { fake, tick } = await an_hour_left([{}, {}, {}], { listening: false, extra: [{ id: 50, window_id: 2, active: true }], windows: [{ id: 1, incognito: false, value: "b" }, { id: 2, incognito: false }] });
    // After the pass checked the workspace and just before it reads the tab, so only that read can tell.
    fake.before_unload = (id) => {
      if (id === 3) act(fake, fake.state.find((tab) => tab.id === 3)!);
    };
    await tick();
    assert.deepEqual(fake.discards, [2, 4], change);
    assert.deepEqual(fake.left_values.get(1), { a: change === "loads" ? HOUR_AGO : 0 }, change);
  }
});

test("a tab sent to another hidden workspace of the window during the pass stays loaded", async () => {
  const { fake, workspaces, tick, hang } = await an_hour_left([{}, {}, {}], { extra: [{ value: "c", hidden: true }], left: { a: HOUR_AGO, c: START } });
  const { hung, answer } = hang(2);
  const pass = tick();
  await hung;
  await workspaces.send(1, [3], "c");
  answer();
  await pass;
  assert.deepEqual([fake.discards, fake.value_of(3)], [[2, 4], "c"]);
});

test("a hidden workspace shown during the pass keeps the tabs not yet unloaded, and the switch does not wait for a hung page", async () => {
  const { fake, workspaces, settled, tick, loaded, hang } = await an_hour_left();
  const { hung, answer } = hang(2);
  const pass = tick();
  await hung;
  await within_2s(workspaces.switch_to(1, "a"), "the switch waits for the discard");
  // Left again at once, so the tabs are hidden again and only the time tells.
  await within_2s(workspaces.switch_to(1, "b"), "the switch waits for the discard");
  fake.now += 1;
  answer();
  await pass;
  await settled();
  assert.deepEqual([fake.discards, fake.left_values.get(1)], [[2], { a: START }]);
  assert.ok(loaded().includes(3));
  assert_invariant(fake);
});

test("a pass that ends after the window left the workspace again does not mark the new leave as done", async () => {
  const { fake, workspaces, tick, hang } = await an_hour_left([{}]);
  const { hung, answer } = hang(2);
  const pass = tick();
  await hung;
  await workspaces.switch_to(1, "a");
  await workspaces.switch_to(1, "b");
  answer();
  await pass;
  assert.deepEqual(fake.left_values.get(1), { a: START });
});

test("a hung page holds no key and no pass of another window, and no second pass starts in its own window", async () => {
  const { fake, workspaces, tick, hang } = await an_hour_left([{}, {}], { extra: [{ id: 50, window_id: 2, active: true, value: "d" }, { id: 51, window_id: 2, hidden: true, value: "c" }], windows: [{ id: 1, incognito: false, value: "b" }, { id: 2, incognito: false, value: "d" }] });
  fake.left_values.set(2, { c: HOUR_AGO });
  const { hung, answer } = hang(2);
  const pass = tick();
  await hung;
  await pass_turns(100);
  assert.deepEqual([fake.discards.toSorted(), fake.left_values.get(2)], [[2, 51], { c: 0 }], "the pass of window 2 waits in the same check");
  await within_2s(workspaces.switch_to(2, "c"), "the key of window 2 waits");
  await within_2s(workspaces.switch_to(2, "d"), "the key of window 2 waits");
  fake.left_values.set(2, { c: HOUR_AGO });
  fake.state.find((tab) => tab.id === 51)!.discarded = false;
  fake.discards.length = 0;
  await within_2s(tick(), "the pass of window 2 waits");
  assert.deepEqual(fake.discards, [51]);
  answer();
  await pass;
  assert.deepEqual([fake.discards, fake.left_values.get(1), fake.left_values.get(2)], [[51, 3], { a: 0 }, { c: 0 }]);
  await tick();
  assert.deepEqual(fake.discards, [51, 3]);
});

test("two checks at once unload each tab once, and a pass that fails does not stop the next one", async () => {
  const { fake, deps, tick } = await an_hour_left();
  await Promise.all([tick(), tick()]);
  assert.deepEqual(fake.discards, [2, 3, 4]);
  fake.left_values.set(1, { a: HOUR_AGO });
  for (const tab of fake.state) tab.discarded = false;
  const { unload } = deps;
  const { warn } = console;
  console.warn = () => {};
  deps.unload = () => Promise.reject(new Error("failed"));
  await tick();
  console.warn = warn;
  deps.unload = unload;
  await tick();
  assert.deepEqual([fake.discards, fake.left_values.get(1)], [[2, 3, 4, 2, 3, 4], { a: 0 }]);
});

test("each window unloads its own part of a workspace by its own time, and a dormant and a private window are not read or written", async () => {
  const windows = [{ id: 1, incognito: false, value: "b" }, { id: 2, incognito: false, value: "d" }, { id: 3, incognito: false }, { id: 4, incognito: true, value: "x" }];
  const { fake, tick } = await an_hour_left([{}], { listening: false, windows, extra: [{ id: 50, window_id: 2, active: true, value: "d" }, { id: 51, window_id: 2, hidden: true, value: "a" }, { id: 60, window_id: 3, hidden: true, value: "a" }, { id: 70, window_id: 4, hidden: true, value: "a" }] });
  fake.left_values.set(2, { a: START - MINUTE });
  for (const window_id of [3, 4]) fake.left_values.set(window_id, { a: HOUR_AGO });
  await tick();
  assert.deepEqual(fake.discards, [2]);
  assert.deepEqual([1, 2, 3, 4].map((id) => fake.left_values.get(id)), [{ a: 0 }, { a: START - MINUTE }, { a: HOUR_AGO }, { a: HOUR_AGO }]);
  fake.now += 59 * MINUTE;
  await tick();
  assert.deepEqual(fake.discards, [2, 51]);
});

test("a check of windows with no hidden loaded tab or no workspaces reads no tab value and writes nothing", async () => {
  const { fake, tick } = await an_hour_left([{ discarded: true }], { listening: false, windows: [{ id: 1, incognito: false, value: "b" }, { id: 3, incognito: false }], extra: [{ id: 60, window_id: 3, hidden: true, value: "a" }] });
  await tick();
  assert.deepEqual([fake.tag_reads, fake.left_writes, fake.discards], [0, 0, []]);
});

test("a send into a hidden workspace starts its time anew, also after a finished pass and during one", async () => {
  for (const left of [HOUR_AGO, 0]) {
    const { fake, workspaces, tick } = await an_hour_left([{}], { left: { a: left }, extra: [{ value: "b" }] });
    await workspaces.send(1, [3], "a");
    await tick();
    assert.deepEqual([fake.discards, fake.left_values.get(1)], [[], { a: START }], String(left));
    fake.now += 60 * MINUTE;
    await tick();
    assert.deepEqual(fake.discards, [2, 3], String(left));
  }
  const { fake, workspaces, tick, hang } = await an_hour_left([{}, {}], { extra: [{ value: "b" }] });
  const { hung, answer } = hang(2);
  const pass = tick();
  await hung;
  await workspaces.send(1, [4], "a");
  answer();
  await pass;
  assert.deepEqual(fake.discards, [2]);
});

test("a send into a workspace that another window hides starts its time anew there", async () => {
  const { fake, workspaces, tick } = await an_hour_left([{}], { extra: [{ id: 50, window_id: 2, active: true, value: "d" }, { id: 51, window_id: 2, value: "d" }], windows: [{ id: 1, incognito: false, value: "b" }, { id: 2, incognito: false, value: "d" }] });
  await workspaces.send(2, [51], "a");
  await tick();
  assert.deepEqual([fake.discards, fake.left_values.get(1)], [[], { a: START }]);
});

test("a workspace that moves to another window and back has no old time in either window", async () => {
  const { fake, workspaces, tick } = await an_hour_left([{}], { extra: [{ id: 50, window_id: 2, active: true, value: "d" }], windows: [{ id: 1, incognito: false, value: "b" }, { id: 2, incognito: false, value: "d" }] });
  // Window 2 hid it once, and the time of that stayed there.
  fake.left_values.set(2, { a: HOUR_AGO });
  await workspaces.move_out(1);
  assert.deepEqual([fake.left_values.get(1), fake.left_values.get(2)], [{}, {}]);
  assert.equal(fake.state.find((tab) => tab.id === 2)!.window_id, 2);
  await tick();
  assert.deepEqual([fake.discards, fake.left_values.get(2)], [[], { a: START }]);
});

test("a workspace that moves to another window during the pass keeps the tabs not yet unloaded", async () => {
  const { fake, workspaces, tick, hang } = await an_hour_left([{}, {}], { extra: [{ id: 50, window_id: 2, active: true, value: "d" }], windows: [{ id: 1, incognito: false, value: "b" }, { id: 2, incognito: false, value: "d" }] });
  const { hung, answer } = hang(2);
  const pass = tick();
  await hung;
  await within_2s(workspaces.bring(2, "a"), "the move waits for the discard");
  answer();
  await pass;
  assert.deepEqual(fake.discards, [2]);
  assert_invariant(fake, 2);
});

test("with the setting 0 nothing unloads, and a lower setting takes what is then due", async () => {
  const { fake, setting, tick } = await an_hour_left([{}], { left: { a: START - 10 * MINUTE }, extra: [{ value: "c", hidden: true }] });
  setting.minutes = 0;
  await tick();
  assert.deepEqual([fake.discards, fake.left_writes], [[], 0]);
  setting.minutes = 60;
  await tick();
  assert.deepEqual(fake.discards, []);
  setting.minutes = 5;
  await tick();
  assert.deepEqual(fake.discards, [2]);
});

test("a setting changed to 0 or raised during the pass stops it, and a lowered one does not", async () => {
  for (const [minutes, discards] of [[0, [2]], [120, [2]], [5, [2, 3]]] as const) {
    const { fake, setting, tick, hang } = await an_hour_left([{}, {}]);
    const { hung, answer } = hang(2);
    const pass = tick();
    await hung;
    setting.minutes = minutes;
    answer();
    await pass;
    assert.deepEqual([fake.discards, fake.left_values.get(1)], [[...discards], { a: minutes === 5 ? 0 : HOUR_AGO }]);
  }
});

test("a window that closes during the pass ends it without an error", async () => {
  const { fake, tick, hang } = await an_hour_left([{}, {}], { extra: [{ id: 50, window_id: 2, active: true }], windows: [{ id: 1, incognito: false, value: "b" }, { id: 2, incognito: false }] });
  const { hung, answer } = hang(2);
  const pass = tick();
  await hung;
  await fake.close_window(1);
  fake.left_values.delete(1);
  answer();
  await within_2s(pass, "the pass never ends");
  assert.deepEqual(fake.discards, [2]);
});

test("an unload changes no count, number or name of a workspace and leaves the reconcile nothing to do", async () => {
  const { fake, workspaces, tick, names } = await an_hour_left();
  const before = [await workspaces.rows(1), names()];
  await tick();
  assert.deepEqual([await workspaces.rows(1), names()], before);
  const { tag, untag, show, hide } = plan_reconcile("b", fake.state.map((tab) => ({ ...tab, workspace: tab.value, closing: false })));
  assert.deepEqual([tag, untag, show, hide], [[], [], [], []]);
});

// Lost window values (a swapped or edited session file): the check wakes a window that holds tags and shows no workspace.
const GHOST_REGISTRY = ["civil", "uphill", "desertfox"].map((name, at) => ({ id: name, name, num: at + 1 }));
const ghost_windows = async ({ second_active = false } = {}) => {
  const tabs: Partial<FakeTab>[] = [
    { id: 1, pinned: true, active: false },
    { id: 2, active: true, value: "desertfox" },
    { id: 3, active: false, value: "civil" },
    ...[4, 5, 6, 7, 8, 9].map((id) => ({ id, active: false, value: "uphill" })),
    { id: 20, window_id: 2, pinned: true, active: false },
    ...[21, 22, 23, 24].map((id) => ({ id, window_id: 2, active: false, value: "uphill" })),
    { id: 25, window_id: 2, active: true },
  ];
  const harness = await started(tabs, { windows: [1, 2].map((id) => ({ id, incognito: false })), registry: GHOST_REGISTRY });
  if (second_active) harness.fake.activate(21);
  await settle_all(harness.workspaces);
  const windows_of = () => harness.fake.state.map((tab) => [tab.id, tab.window_id]);
  return { ...harness, windows_of };
};

test("a start wakes the windows that hold tags and show nothing: the active tab's workspace, then the one with most tabs", async () => {
  const { fake, windows_of, names, id_of } = await ghost_windows();
  assert.equal(fake.window_values.get(1), "desertfox");
  assert.equal(fake.window_values.get(2), id_of("uphill 2"), "the second window's tabs are a split of uphill");
  assert.deepEqual(names(), ["civil", "uphill", "desertfox", "uphill 2"]);
  assert.deepEqual(fake.state.filter((tab) => tab.window_id === 1 && tab.value === "uphill").length, 6, "the window with more uphill tabs keeps the name");
  assert.deepEqual(fake.state.filter((tab) => tab.window_id === 2 && tab.value === id_of("uphill 2")).map((tab) => tab.id), [21, 22, 23, 24, 25]);
  assert.deepEqual(windows_of().filter(([id]) => id! < 20).every(([, window]) => window === 1), true, "no tab changed window");
  assert_invariant(fake, 1);
  assert_invariant(fake, 2);
});

test("a second wake changes nothing", async () => {
  const { fake, workspaces } = await ghost_windows();
  const before = { log: fake.log.length, registry: JSON.stringify(fake.local.get(WORKSPACES_STORAGE_KEY)), windows: [...fake.window_values] };
  await workspaces.reconcile_all();
  await workspaces.reconcile_after_close();
  await settle_all(workspaces);
  assert.deepEqual({ log: fake.log.length, registry: JSON.stringify(fake.local.get(WORKSPACES_STORAGE_KEY)), windows: [...fake.window_values] }, before);
});

test("the workspaces a wake lists include the one whose name was a ghost, and its name check agrees", async () => {
  const { workspaces, fake } = await ghost_windows();
  assert.deepEqual((await workspaces.rows(2)).map((row) => [row.name, row.here]), [["civil", false], ["uphill", false], ["desertfox", false], ["uphill 2", true]]);
  assert.deepEqual((await workspaces.rows(1)).map((row) => [row.name, row.here, row.current]), [["civil", true, false], ["uphill", true, false], ["desertfox", true, true], ["uphill 2", false, false]]);
  await assert.rejects(workspaces.create(2, "desertfox"), /A workspace named "desertfox" exists/);
  assert.equal(fake.window_values.get(1), "desertfox");
});

test("two woken windows with the same count: the lower window id keeps the name, and a third split takes the next number", async () => {
  const tabs: Partial<FakeTab>[] = [
    { id: 1, active: true, value: "x" },
    { id: 2, active: false, value: "x" },
    { id: 3, window_id: 2, active: true, value: "x" },
    { id: 4, window_id: 2, active: false, value: "x" },
    { id: 5, window_id: 3, active: true, value: "x" },
    { id: 6, window_id: 3, active: false, value: "x" },
  ];
  const { fake, names, id_of } = await started(tabs, { windows: [1, 2, 3].map((id) => ({ id, incognito: false })), registry: [{ id: "x", name: "x", num: 1 }] });
  assert.deepEqual(names(), ["x", "x 2", "x 3"]);
  assert.deepEqual([1, 2, 3].map((id) => fake.window_values.get(id)), ["x", id_of("x 2"), id_of("x 3")]);
});

test("a window whose tags have not been restored yet stays dormant, and the next check wakes it", async () => {
  const { fake, workspaces } = await started([{ value: "a", reads_before_restore: 1 }, { value: "a", reads_before_restore: 1 }], { registry: [{ id: "a", name: "a", num: 1 }] });
  assert.equal(fake.window_values.get(1), undefined);
  assert.deepEqual(fake.log.filter((line) => line.startsWith("tag") || line.startsWith("window")), []);
  await workspaces.reconcile_all();
  assert.equal(fake.window_values.get(1), "a");
});

test("a window with no tagged tab stays dormant at a start and after a close", async () => {
  const { fake, workspaces, names } = await started([{}, { pinned: true }, { hidden: true }]);
  await workspaces.reconcile_all();
  await workspaces.reconcile_after_close();
  assert.deepEqual([fake.window_values.get(1), fake.log, names()], [undefined, [], []]);
});

test("hidden tagged tabs that arrived while the background was down wake the window at the next start, as a close would", async () => {
  const harness = await started([{ value: "here" }, { id: 2, window_id: 2, active: true }, { id: 3, window_id: 2, hidden: true, value: "mail" }], {
    windows: [{ id: 1, incognito: false, value: "here" }, { id: 2, incognito: false }],
    registry: ["here", "mail"].map((id, at) => ({ id, name: id, num: at + 1 })),
  }, { listening: false });
  assert.equal(harness.fake.window_values.get(2), undefined);
  await wire_workspace_events(harness.fake.events, harness.workspaces);
  const { fake } = harness;
  assert.notEqual(fake.window_values.get(2), undefined);
  assert.equal(fake.value_of(2), fake.window_values.get(2), "its own tab took a workspace");
  assert.equal(fake.state.find((tab) => tab.id === 3)!.hidden, true);
  assert.equal(fake.value_of(3), "mail");
  assert_invariant(fake, 2);
});

test("a marker that names a workspace none of the window's tabs carry points at the active tab's workspace", async () => {
  const { fake, workspaces } = await started([{ value: "a", active: true }, { value: "b", hidden: true }], { windows: [{ id: 1, incognito: false, value: "gone" }], registry: ["a", "b"].map((id, at) => ({ id, name: id, num: at + 1 })) });
  await settle_all(workspaces);
  assert.equal(fake.window_values.get(1), "a");
  assert_invariant(fake, 1);
});

test("a tagged tab of a workspace that a window with a value holds with more tabs does not wake a dormant window", async () => {
  const { fake } = await started([{ value: "here" }, { value: "here" }, { window_id: 2, active: true, value: "here" }], { windows: [{ id: 1, incognito: false, value: "here" }, { id: 2, incognito: false }], registry: [{ id: "here", name: "here", num: 1 }] });
  assert.equal(fake.window_values.get(2), undefined);
});

test("a dormant window with as many tabs of a workspace as a window with a value is no stray: it splits", async () => {
  const { fake, names } = await started([{ value: "here" }, { window_id: 2, active: true, value: "here" }], { windows: [{ id: 1, incognito: false, value: "here" }, { id: 2, incognito: false }], registry: [{ id: "here", name: "here", num: 1 }] });
  assert.deepEqual([fake.window_values.get(1), names(), fake.value_of(2) === fake.window_values.get(2)], ["here", ["here", "here 2"], true]);
});

// A dormant window's tags per workspace name, with whether they are hidden, so a run can be compared with the same state in the other window order.
const shape_of = (fake: ReturnType<typeof fake_firefox>["fake"], window_ids: number[]) => {
  // A default number name depends on which window started first, so it counts as "first".
  const name = (id: string | undefined) => registry_of(fake).find((entry) => entry.id === id)?.name.replace(/^\d+$/, "first");
  return window_ids.map((window_id) => [name(fake.window_values.get(window_id)), fake.state.filter((tab) => tab.window_id === window_id).map((tab) => `${name(tab.value) ?? "-"}${tab.hidden ? " hidden" : ""}`).toSorted()]);
};

test("windows read in either order give the same result", async () => {
  const results: unknown[] = [];
  for (const big of [1, 2]) {
    const small = 3 - big;
    const tabs: Partial<FakeTab>[] = [
      { id: 1, window_id: big, pinned: true, active: true },
      ...[2, 3, 4].map((id) => ({ id, window_id: big, active: false, hidden: true, value: "x" })),
      { id: 5, window_id: big, active: false, hidden: true, value: "y" },
      { id: 6, window_id: small, active: true, value: "x" },
      { id: 7, window_id: small, active: false, value: "x" },
    ];
    const { fake } = await started(tabs, { windows: [1, 2].map((id) => ({ id, incognito: false })), registry: ["x", "y"].map((id, at) => ({ id, name: id, num: at + 1 })) });
    assert.deepEqual(numbers_of(fake).slice(0, 2), [["x", 1], ["y", 2]], "recovery keeps the numbers");
    results.push(shape_of(fake, [big, small]));
    assert.equal(fake.state.filter((tab) => tab.window_id === small && tab.value === "x").length, 0, "x is in one window");
  }
  assert.deepEqual(results[0], results[1]);
});

test("a window with a pinned active tab and hidden tags takes part in the split: the window with more tabs keeps the workspace", async () => {
  const tabs: Partial<FakeTab>[] = [
    { id: 1, pinned: true, active: true },
    ...[2, 3, 4].map((id) => ({ id, active: false, hidden: true, value: "x" })),
    { id: 5, window_id: 2, active: true, value: "x" },
    { id: 6, window_id: 2, active: false, value: "x" },
  ];
  const { fake, id_of } = await started(tabs, { windows: [1, 2].map((id) => ({ id, incognito: false })), registry: [{ id: "x", name: "x", num: 1 }] });
  assert.deepEqual([2, 3, 4].map((id) => fake.value_of(id)), ["x", "x", "x"]);
  assert.deepEqual([5, 6].map((id) => fake.value_of(id)), [id_of("x 2"), id_of("x 2")]);
  assert.equal(fake.window_values.get(2), id_of("x 2"));
  assert.notEqual(fake.window_values.get(1), undefined);
  assert_invariant(fake, 2);
});

test("a window that loses a workspace while its own tabs take a first workspace retags the lost tabs first", async () => {
  const tabs: Partial<FakeTab>[] = [
    { id: 1, active: true },
    { id: 2, active: false, hidden: true, value: "x" },
    { id: 3, window_id: 2, active: true, value: "x" },
    { id: 4, window_id: 2, active: false, value: "x" },
    { id: 5, window_id: 2, active: false, value: "x" },
  ];
  const { fake, id_of } = await started(tabs, { windows: [1, 2].map((id) => ({ id, incognito: false })), registry: [{ id: "x", name: "x", num: 1 }] });
  assert.equal(fake.value_of(2), id_of("x 2"));
  assert.deepEqual([3, 4, 5].map((id) => fake.value_of(id)), ["x", "x", "x"]);
  assert.equal(fake.state.find((tab) => tab.id === 2)!.hidden, true);
  assert.equal(fake.window_values.get(1) === id_of("x 2"), false, "its own tab took a workspace of its own");
});

test("an active stray tab of a dormant window that wakes for another workspace joins that workspace", async () => {
  const tabs: Partial<FakeTab>[] = [
    { id: 1, value: "x" },
    { id: 2, value: "x" },
    { id: 3, value: "x" },
    { id: 4, window_id: 2, active: true, value: "x" },
    { id: 5, window_id: 2, active: false, value: "y" },
    { id: 6, window_id: 2, active: false, value: "y" },
  ];
  const { fake, workspaces } = await started(tabs, { windows: [{ id: 1, incognito: false, value: "x" }, { id: 2, incognito: false }], registry: ["x", "y"].map((id, at) => ({ id, name: id, num: at + 1 })) });
  await settle_all(workspaces);
  assert.equal(fake.window_values.get(2), "y");
  assert.equal(fake.value_of(4), "y");
  assert.deepEqual(fake.state.filter((tab) => tab.value === "x").map((tab) => tab.window_id), [1, 1, 1]);
  assert_invariant(fake, 2);
});

test("a split tab that the user dragged to another window meanwhile keeps its tag", async () => {
  const tabs: Partial<FakeTab>[] = [
    { id: 1, active: true, value: "x" },
    { id: 2, value: "x" },
    { id: 3, value: "x" },
    { id: 4, window_id: 2, active: true, value: "x" },
    { id: 5, window_id: 2, active: false, value: "x" },
  ];
  const { fake, deps, workspaces } = await started(tabs, { windows: [1, 2].map((id) => ({ id, incognito: false })), registry: [{ id: "x", name: "x", num: 1 }] }, { listening: false });
  const { read_active } = deps;
  let reads_of_2 = 0;
  // The drag happens in the gap between the scan and the retag, so the fixture and `tabs_of` agree where tab 4 is.
  deps.read_active = async (window_id) => {
    if (window_id === 2 && (reads_of_2 += 1) === 2) {
      const moved = fake.state.find((tab) => tab.id === 4)!;
      Object.assign(moved, { window_id: 1, active: false });
      fake.state.find((tab) => tab.id === 5)!.active = true;
    }
    return read_active(window_id);
  };
  await workspaces.reconcile_all();
  const x = fake.window_values.get(1);
  assert.equal(fake.value_of(4), "x", "the dragged tab keeps its tag");
  assert.deepEqual([fake.window_values.get(1), fake.value_of(5) === fake.window_values.get(2), fake.window_values.get(2) !== "x"], ["x", true, true], `each workspace is shown in one window (${x})`);
});

test("three windows that lost their value and hold one workspace get the same split names in any window order", async () => {
  const results: unknown[] = [];
  for (const order of [[1, 2, 3], [3, 2, 1]]) {
    const tabs: Partial<FakeTab>[] = [1, 2, 3].map((window_id) => ({ id: window_id, window_id, active: true, value: "x" }));
    const { fake, id_of } = await started(tabs, { windows: order.map((id) => ({ id, incognito: false })), registry: [{ id: "x", name: "x", num: 1 }] });
    results.push([1, 2, 3].map((id) => fake.window_values.get(id) === id_of("x") ? "x" : fake.window_values.get(id) === id_of("x 2") ? "x 2" : fake.window_values.get(id) === id_of("x 3") ? "x 3" : "other"));
  }
  assert.deepEqual(results, [["x", "x 2", "x 3"], ["x", "x 2", "x 3"]]);
});

test("a split takes a new number and leaves the numbers of the workspaces a recovery shows, whichever window is processed first", async () => {
  const tabs: Partial<FakeTab>[] = [
    { id: 1, active: true, value: "y" },
    { id: 2, active: false, hidden: true, value: "x" },
    ...[3, 4, 5].map((id) => ({ id, window_id: 2, active: id === 3, value: "x" })),
  ];
  const { fake } = await started(tabs, { windows: [1, 2].map((id) => ({ id, incognito: false })), registry: ["x", "y"].map((id, at) => ({ id, name: id, num: at + 1 })) });
  assert.deepEqual(numbers_of(fake), [["x", 1], ["y", 2], ["x 2", 3]]);
});

test("a dormant window with more tabs of a workspace than a window with a value splits, and the window with a value keeps the name", async () => {
  const tabs: Partial<FakeTab>[] = [{ value: "x" }, ...[2, 3, 4].map((id) => ({ id, window_id: 2, active: id === 2, value: "x" }))];
  const { fake, id_of, names } = await started(tabs, { windows: [{ id: 1, incognito: false, value: "x" }, { id: 2, incognito: false }], registry: [{ id: "x", name: "x", num: 1 }] });
  assert.deepEqual(names(), ["x", "x 2"]);
  assert.equal(fake.window_values.get(1), "x");
  assert.equal(fake.window_values.get(2), id_of("x 2"));
  assert.deepEqual([1, 2, 3, 4].map((id) => fake.value_of(id)), ["x", ...[2, 3, 4].map(() => id_of("x 2"))]);
});

const two_plain_windows = { windows: [1, 2].map((id) => ({ id, incognito: false })) };

test("after a close, two dormant windows that hold the same hidden workspace split it: the window with more tabs keeps the name", async () => {
  const tabs: Partial<FakeTab>[] = [
    { id: 1, active: true },
    ...[2, 3, 4].map((id) => ({ id, hidden: true, value: "x" })),
    { id: 5, window_id: 2, active: true },
    { id: 6, window_id: 2, hidden: true, value: "x" },
  ];
  const { fake, workspaces, id_of, names } = await started(tabs, { ...two_plain_windows, registry: [{ id: "x", name: "x", num: 1 }] }, { listening: false });
  await workspaces.reconcile_after_close();
  await pass_turns(100);
  assert.ok(names().includes("x 2") && names()[0] === "x");
  assert.deepEqual([2, 3, 4].map((id) => fake.value_of(id)), ["x", "x", "x"]);
  assert.equal(fake.value_of(6), id_of("x 2"));
  assert.equal(fake.state.find((tab) => tab.id === 6)!.hidden, true);
  assert.deepEqual([1, 2].map((id) => fake.window_values.get(id) !== undefined), [true, true]);
});

for (const flip of [false, true]) {
  test(`a first-workspace wake keeps the workspaces the plan gave its window, whichever window is processed first (flip ${flip})`, async () => {
    const [a, b] = flip ? [2, 1] : [1, 2];
    const tabs: Partial<FakeTab>[] = [
      { id: 1, window_id: a, active: true },
      { id: 2, window_id: a, hidden: true, value: "x" },
      { id: 3, window_id: a, value: "y" },
      { id: 4, window_id: a, value: "y" },
      { id: 5, window_id: b, active: true, value: "y" },
    ];
    const { fake, id_of } = await started(tabs, { ...two_plain_windows, registry: ["x", "y"].map((id, at) => ({ id, name: id, num: at + 1 })) });
    assert.deepEqual([3, 4].map((id) => fake.value_of(id)), ["y", "y"], "y stays in the window with more of its tabs");
    assert.equal(fake.value_of(5), id_of("y 2"));
    assert.deepEqual(numbers_of(fake).slice(0, 2), [["x", 1], ["y", 2]]);
  });
}

test("a hidden tab of a workspace that a window with a value holds with more tabs is recovered, not left unreachable", async () => {
  const tabs: Partial<FakeTab>[] = [{ value: "x" }, { value: "x" }, { id: 3, window_id: 2, active: true }, { id: 4, window_id: 2, hidden: true, value: "x" }];
  const { fake, id_of } = await started(tabs, { windows: [{ id: 1, incognito: false, value: "x" }, { id: 2, incognito: false }], registry: [{ id: "x", name: "x", num: 1 }] });
  assert.notEqual(fake.window_values.get(2), undefined);
  assert.equal(fake.value_of(4), id_of("x 2"));
  assert.equal(fake.state.find((tab) => tab.id === 4)!.hidden, true);
});

test("a first-workspace wake leaves the number of a workspace another dormant window shows", async () => {
  const tabs: Partial<FakeTab>[] = [{ id: 1, active: true }, { id: 2, hidden: true, value: "x" }, { id: 3, window_id: 2, active: true, value: "y" }];
  const { fake } = await started(tabs, { ...two_plain_windows, registry: ["x", "y"].map((id, at) => ({ id, name: id, num: at + 1 })) });
  assert.deepEqual(numbers_of(fake).slice(0, 2), [["x", 1], ["y", 2]]);
  assert.equal(fake.window_values.get(2), "y");
});

test("a window that closes during the wake read leaves the plans of the other windows alone", async () => {
  const tabs: Partial<FakeTab>[] = [{ id: 1, active: true, value: "x" }, { id: 2, window_id: 2, active: true, value: "y" }];
  const { fake, deps, workspaces } = await started(tabs, { ...two_plain_windows, registry: ["x", "y"].map((id, at) => ({ id, name: id, num: at + 1 })) }, { listening: false });
  const { tabs_of } = deps;
  deps.tabs_of = async (window_id) => (window_id === 2 ? Promise.reject(new Error("The window is gone")) : tabs_of(window_id));
  await workspaces.reconcile_all();
  assert.deepEqual([fake.window_values.get(1), fake.window_values.get(2)], ["x", undefined]);
});

test("a stray whose other holder closed after the scan keeps its workspace", async () => {
  const tabs: Partial<FakeTab>[] = [
    { id: 1, active: true, value: "x" },
    { id: 2, value: "x" },
    { id: 3, window_id: 2, active: true, value: "x" },
    { id: 4, window_id: 2, value: "y" },
  ];
  const { fake, deps, workspaces } = await started(tabs, { windows: [{ id: 1, incognito: false, value: "x" }, { id: 2, incognito: false }], registry: ["x", "y"].map((id, at) => ({ id, name: id, num: at + 1 })) }, { listening: false });
  // The window that held x closes between the scan and the retag: the second read of window 2's value is the plan's own, in its turn.
  const { read_active } = deps;
  let reads_of_2 = 0;
  deps.read_active = async (window_id) => {
    if (window_id === 2 && (reads_of_2 += 1) === 2) {
      for (const gone of fake.state.filter((tab) => tab.window_id === 1)) fake.state.splice(fake.state.indexOf(gone), 1);
      fake.windows.splice(0, 1);
    }
    return read_active(window_id);
  };
  await workspaces.reconcile_all();
  assert.equal(fake.value_of(3), "x");
});
