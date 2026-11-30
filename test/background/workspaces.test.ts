import assert from "node:assert/strict";
import { test } from "node:test";
import { default_name, leaving_groups, plan_close, plan_move, plan_reconcile, plan_send, slots_of, read_registry, with_ids } from "../../src/background/workspaces.ts";
import type { WorkspaceTab } from "../../src/background/workspaces.ts";
import { browser_workspace_deps, create_workspaces, NO_WORKSPACES, wire_workspace_events } from "../../src/background/workspace_browser.ts";
import type { WorkspaceDeps } from "../../src/background/workspace_browser.ts";
import { WORKSPACES_STORAGE_KEY } from "../../src/shared/config/storage_keys.ts";

type FakeTab = { id: number; window_id: number; active: boolean; pinned: boolean; hidden: boolean; discarded: boolean; last_accessed: number; group_id: number; split_id?: number | undefined; highlighted?: boolean; value?: string | undefined; reads_before_restore?: number };
type Listener = (...args: never[]) => void;

// A small Firefox with the measured behavior of 161 (docs/firefox-behavior.md, "Workspaces"): `tabs.hide` skips the active and pinned
// tabs without an error, activating a hidden tab shows it and sends `onUpdated hidden:false` before `onActivated`, and a restored tab's
// value reads undefined until session restore fills it (`reads_before_restore`). Every call yields first, as an IPC call does.
function fake_firefox(tabs: Partial<FakeTab>[], { windows = [{ id: 1, incognito: false }] as { id: number; incognito: boolean; value?: string }[] } = {}) {
  const yield_now = () => new Promise<void>((resolve) => setImmediate(resolve));
  let clock = 100;
  const state: FakeTab[] = tabs.map((tab, at) => ({ id: at + 1, window_id: 1, active: at === 0, pinned: false, hidden: false, discarded: false, last_accessed: at, group_id: -1, ...tab }));
  const window_values = new Map<number, string>(windows.flatMap((window) => (window.value ? [[window.id, window.value] as [number, string]] : [])));
  const local = new Map<string, unknown>();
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
    local,
    session,
    reads: 0,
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
    refused_removes: new Set<number>(),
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
  const deps: WorkspaceDeps = {
    window_of: async (window_id) => (await yield_now(), windows.find((window) => window.id === window_id)),
    normal_window_ids: async () => (await yield_now(), windows.filter((window) => !window.incognito).map((window) => window.id)),
    tabs_of: async (window_id) =>
      (await yield_now(), (fake.reads += 1), state.filter((other) => other.window_id === window_id).map(({ id, active, pinned, hidden, discarded, last_accessed, group_id }) => ({ id, active, pinned, hidden, discarded, last_accessed, group_id }))),
    read_tag: async (id) => {
      await yield_now();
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
    create_tab: async (window_id) => {
      await yield_now();
      const id = fake.open({ window_id });
      fake.activate(id);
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
      tab(id)!.group_id = -1;
      fake.attach(id, window_id);
    },
    window_of_tab: async (id) => {
      await yield_now();
      for (let turn = 0; turn < fake.window_of_tab_turns; turn += 1) await yield_now();
      return tab(id)?.window_id;
    },
    focus_window: async (window_id) => void (await yield_now(), log.push(`focus ${window_id}`)),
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
    local: { get: async (key) => structuredClone(local.get(key)), set: async (key, value) => void local.set(key, structuredClone(value)) },
    session: { get: async (key) => structuredClone(session.get(key)), set: async (key, value) => void session.set(key, structuredClone(value)) },
  };
  return { fake, deps };
}

async function started(tabs: Partial<FakeTab>[], options?: Parameters<typeof fake_firefox>[1]) {
  const { fake, deps } = fake_firefox(tabs, options);
  const workspaces = create_workspaces(deps);
  await wire_workspace_events(fake.events, workspaces);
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

const plain = (id: number, extra: Partial<WorkspaceTab> = {}): WorkspaceTab => ({ id, active: false, pinned: false, hidden: false, discarded: false, last_accessed: id, group_id: -1, workspace: "a", ...extra });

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
  assert.deepEqual(with_ids([{ id: "x", name: "1" }], ["x", "z"]), [{ id: "x", name: "1" }, { id: "z", name: "2" }]);
  assert.deepEqual(read_registry(undefined), []);
  assert.throws(() => read_registry({ v: 2, workspaces: [] }), /format this version cannot read/);
  assert.deepEqual(read_registry({ v: 1, workspaces: [{ id: "x", name: "1" }, { id: 3 }] }), [{ id: "x", name: "1" }]);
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

test("slots count the workspaces in creation order, and a close moves the later ones down", async () => {
  const { workspaces, settled } = await started([{}]);
  await workspaces.create(1, "b");
  await workspaces.create(1, "a");
  await settled();
  assert.deepEqual(await workspaces.slots(1), [{ slot: 1, name: "1" }, { slot: 2, name: "b" }, { slot: 3, name: "a" }]);
  await workspaces.close(1, "1");
  await settled();
  assert.deepEqual(await workspaces.slots(1), [{ slot: 1, name: "b" }, { slot: 2, name: "a" }]);
});

test("a window with no workspaces has no slots", async () => {
  const { workspaces } = await started([{}]);
  assert.deepEqual(await workspaces.slots(1), []);
  assert.deepEqual(await workspaces.slots(undefined), []);
});

test("slots_of skips workspaces another window holds", () => {
  const entries = [{ id: "a", name: "one" }, { id: "b", name: "two" }, { id: "c", name: "three" }];
  assert.deepEqual(slots_of(entries, new Set(["a", "c"])), [{ slot: 1, name: "one" }, { slot: 2, name: "three" }]);
});

test("close ends the shown workspace: the window shows the one used last first, and its tabs close", async () => {
  const { fake, workspaces, settled, id_of } = await started([{}, {}]);
  await workspaces.create(1, "two");
  await settled();
  const two_tab = fake.state.find((tab) => tab.active)!.id;
  assert.equal(await workspaces.close(1, ""), "two");
  await settled();
  assert.equal(fake.state.some((tab) => tab.id === two_tab), false);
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

test("plan_close shows another workspace first only for the shown one", () => {
  const tab = (id: number, workspace: string, last_accessed: number): WorkspaceTab => ({ id, active: false, pinned: false, hidden: false, discarded: false, last_accessed, group_id: -1, workspace });
  const tabs = [tab(1, "a", 5), tab(2, "b", 9), tab(3, "c", 7)];
  assert.deepEqual(plan_close("a", "a", tabs), { close: [1], show_first: "b" });
  assert.deepEqual(plan_close("c", "a", tabs), { close: [3], show_first: undefined });
  assert.equal(plan_close("a", "a", [tab(1, "a", 1)]), undefined);
});

test("open switches to an exact name, ignoring case, and creates for a partial match or a new name", async () => {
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
  assert.deepEqual(names(), ["1", "Work Day", "wor"]);
  assert.equal(fake.window_values.get(1), id_of("wor"));
  await workspaces.open(1, "fresh");
  await settled();
  assert.deepEqual(names(), ["1", "Work Day", "wor", "fresh"]);
  assert_invariant(fake);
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
  assert.deepEqual(names(), ["1", "two", "2", "b"]);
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
  const { fake, workspaces, names } = await started([{}, { hidden: true, value: "moved" }]);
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

test("a dormant window stays dormant when every moved tab arrived shown, and the tabs keep their workspace", async () => {
  const { fake, workspaces, settled, id_of } = await started([{}, { window_id: 2, active: true }], { windows: [{ id: 1, incognito: false }, { id: 2, incognito: false }] });
  await workspaces.create(1, "two");
  await settled();
  const one = id_of("1")!;
  const hidden_one = fake.state.filter((tab) => tab.window_id === 1 && tab.hidden).map((tab) => tab.id);
  await fake.close_window(1, { move_hidden_to: 2, arrive_shown: hidden_one });
  for (let turn = 0; turn < 400; turn += 1) await new Promise<void>((resolve) => setImmediate(resolve));
  const moved = fake.state.filter((tab) => tab.window_id === 2 && tab.value === one);
  assert.equal(moved.length, 1);
  assert.equal(moved[0]!.hidden, false);
  assert.equal(fake.window_values.get(2), undefined);
  assert.equal(id_of("2"), undefined);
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
  assert.deepEqual(plan_move(new Set(["m"]), tabs), [{ group: 4 }, { tab: 3 }, { tab: 4 }]);
});

test("move brings a workspace another window hides: the group moves whole, the tabs keep their workspace, and this window shows it", async () => {
  const { fake, workspaces, names, id_of, mail_tabs } = await two_windows();
  const mail = id_of("mail")!;
  const created = await workspaces.bring(1, "mail");
  await settle_all(workspaces);
  assert.equal(created?.first, "2", "the dormant window's own tabs took a workspace of their own first");
  assert.deepEqual(await workspaces.slots(1), [{ slot: 1, name: "mail" }, { slot: 2, name: "2" }], "the toast names slot 2 for the old tabs");
  assert.ok(fake.log.includes("move group 9 to 1") && fake.log.includes(`move tab ${mail_tabs[2]} to 1`));
  for (const id of mail_tabs) assert.deepEqual([fake.state.find((tab) => tab.id === id)!.window_id, fake.value_of(id)], [1, mail]);
  assert.equal(fake.window_values.get(1), mail);
  assert.equal(fake.value_of(1), id_of("2"));
  assert.equal(fake.state.find((tab) => tab.id === 1)!.hidden, true);
  assert.equal(fake.window_values.get(2), id_of("docs"));
  assert.deepEqual(names().sort(), ["1", "2", "docs", "mail"]);
  assert.deepEqual(moving_entries(fake), [], "every attach took its entry");
  assert_invariant(fake, 1);
  assert_invariant(fake, 2);
});

test("move and switch of a workspace another window shows focus that window and move nothing, and the picker moves a hidden one", async () => {
  const { fake, workspaces, id_of, mail_tabs } = await two_windows();
  assert.equal(await workspaces.bring(1, "docs"), undefined);
  await workspaces.open(1, "DOCS");
  assert.deepEqual(fake.log.filter((line) => line.startsWith("focus") || line.startsWith("move")), ["focus 2", "focus 2"]);
  await workspaces.open(1, "mail");
  await settle_all(workspaces);
  assert.equal(fake.state.find((tab) => tab.id === mail_tabs[0])!.window_id, 1);
  assert.equal(fake.window_values.get(1), id_of("mail"));
  await assert.rejects(workspaces.bring(1, "nope"), /No workspace named "nope"/);
});

test("the listing puts this window's slots first, then the workspaces of other windows, saying which one is shown there", async () => {
  const { workspaces } = await two_windows();
  const rows = async () => (await workspaces.listing(1)).map((row) => `${row.name}: ${row.description}`);
  assert.deepEqual(await rows(), ["1: in another window", "mail: in another window", "docs: shown in another window"]);
  await workspaces.bring(1, "mail");
  // Slots follow creation order, so the older mail takes slot 1.
  assert.deepEqual(await rows(), ["mail: slot 1", "2: slot 2", "1: in another window", "docs: shown in another window"]);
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

test("move_out into a dormant window wakes it once, and the module's close move after it finds nothing left", async () => {
  const { fake, workspaces, names, id_of, mail_tabs } = await two_windows();
  await workspaces.move_out(2);
  assert.equal(fake.window_values.get(1), id_of("2"), "the dormant window's own tabs became workspace 2");
  for (const id of mail_tabs) assert.deepEqual([fake.state.find((tab) => tab.id === id)!.window_id, fake.state.find((tab) => tab.id === id)!.hidden], [1, true]);
  const before = fake.state.length;
  await fake.close_window(2, { move_hidden_to: 1 });
  for (let turn = 0; turn < 400; turn += 1) await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(fake.state.length, before - 1, "the module moved nothing more: only the docs tab closed");
  assert.deepEqual(names().sort(), ["1", "2", "docs", "mail"]);
  assert.equal(fake.window_values.get(1), id_of("2"), "no second wake");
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
    assert.ok(!(await workspaces.slots(1)).some((slot) => slot.name === "docs"), what);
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
  assert.equal(fake.value_of(reopened), id_of("2"), "the reopened tab joined the old tabs");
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

test("a move of a workspace whose hidden tab was selected meanwhile focuses its window and moves nothing", async () => {
  const { fake, workspaces, id_of, mail_tabs } = await two_windows();
  // Firefox shows the selected tab before its onActivated arrives, so no reconcile has run when the move asks.
  for (const tab of fake.state.filter((other) => other.window_id === 2)) tab.active = tab.id === mail_tabs[0];
  fake.state.find((tab) => tab.id === mail_tabs[0])!.hidden = false;
  assert.equal(await workspaces.bring(1, "mail"), undefined);
  await settle_all(workspaces);
  assert.deepEqual(fake.log.filter((line) => line.startsWith("focus") || line.startsWith("move")), ["focus 2"]);
  assert.equal(fake.window_values.get(2), id_of("mail"));
  assert_invariant(fake, 2);
});

test("move_out from a window with no hidden workspace does not wait for another window's turn", async () => {
  const { fake, deps, workspaces } = await two_windows();
  await workspaces.create(1, "own");
  await workspaces.close(1, "2");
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
  const reopened_here = fake.open({ window_id: 1, value: id_of("2") });
  fake.activate(reopened_here);
  await settle_all(workspaces);
  assert.equal(fake.window_values.get(1), id_of("2"));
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

test("a send skips pinned tabs with a count and refuses pinned tabs alone, its own workspace, a private window and another window's workspace", async () => {
  const { fake, workspaces, settled, names } = await started([{}, {}, { pinned: true }, { window_id: 2, active: true }, { window_id: 2 }], { windows: [{ id: 1, incognito: false }, { id: 2, incognito: false }, { id: 3, incognito: true }] });
  await workspaces.create(2, "far");
  await workspaces.create(1, "mail");
  await settled();
  assert.deepEqual(await workspaces.send(1, [3, fake.state.find((tab) => tab.window_id === 1 && tab.active)!.id], "2"), { name: "2", started: false, sent: 1, pinned: 1, already_there: 0, first: undefined, stayed: false });
  await settled();
  const before = structuredClone(fake.state);
  const names_before = names();
  await assert.rejects(workspaces.send(1, [3], "fresh"), /Pinned tabs show in every workspace/);
  await assert.rejects(workspaces.send(1, [1, 2], "2"), /The tabs are already in workspace "2"/);
  await assert.rejects(workspaces.send(1, [1], "2"), /The tab is already in workspace "2"/);
  await assert.rejects(workspaces.send(1, [1], "FAR"), /"far" is in another window, and a send stays in this one\. The wm key, where bound, moves/);
  await assert.rejects(workspaces.send(3, [1], "2"), /not available in private windows/);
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
  const { fake, workspaces, settled, id_of } = await started([{}, { value: "old" }, { value: "old" }]);
  fake.local.set(WORKSPACES_STORAGE_KEY, { v: 1, workspaces: [{ id: "old", name: "docs" }] });
  await workspaces.send(1, [1], "mail");
  await settled();
  assert.deepEqual(fake.state.map((tab) => tab.id), [1, 2, 3], "no tab is lost");
  assert.deepEqual([fake.value_of(2), fake.value_of(3), fake.visible()], [id_of("1"), id_of("1"), [2, 3]]);
  assert.deepEqual((await workspaces.slots(1)).map((slot) => slot.name), ["1", "mail"], "docs ended");
  assert_invariant(fake);
  await workspaces.create(1, "docs");
  assert.notEqual(id_of("docs"), "old", "its name is free");
});

test("a dormant window starts workspaces for a new name only, and the tabs that stay take the first one", async () => {
  const { fake, workspaces, settled, names, id_of } = await started([{}, {}, { pinned: true }, { discarded: true }, { window_id: 2, active: true }], { windows: [{ id: 1, incognito: false }, { id: 2, incognito: false }] });
  await workspaces.create(2, "far");
  await assert.rejects(workspaces.send(1, [1], "far"), /in another window/);
  assert.equal(fake.window_values.get(1), undefined, "the refused send left the window dormant");
  assert.deepEqual(await workspaces.send(1, [1], "mail"), { name: "mail", started: true, sent: 1, pinned: 0, already_there: 0, first: "2", stayed: true });
  await settled();
  assert.deepEqual(names(), ["1", "far", "2", "mail"]);
  assert.deepEqual([1, 2, 3, 4].map((id) => fake.value_of(id)), [id_of("mail"), id_of("2"), undefined, id_of("2")]);
  assert.equal(fake.window_values.get(1), id_of("2"));
  assert.deepEqual(fake.visible(), [2, 3, 4]);
  assert_invariant(fake);
});

test("a dormant window that holds a tagged tab refuses that workspace's name", async () => {
  const { fake, workspaces } = await started([{}, { value: "old" }]);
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
  assert.deepEqual((await workspaces.slots(1)).map((slot) => slot.name), ["1", "mail"]);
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

test("the send targets leave out the shown workspace and keep each slot number", async () => {
  const { workspaces } = await two_workspaces();
  assert.deepEqual(await workspaces.send_targets(1), [{ slot: 2, name: "mail" }]);
  await workspaces.switch_to(1, "mail");
  assert.deepEqual(await workspaces.send_targets(1), [{ slot: 1, name: "1" }]);
  assert.deepEqual(await (await started([{}])).workspaces.send_targets(1), []);
});
