import assert from "node:assert/strict";
import { test } from "node:test";
import { default_name, plan_close, plan_reconcile, slots_of, read_registry, with_ids } from "../../src/background/workspaces.ts";
import type { WorkspaceTab } from "../../src/background/workspaces.ts";
import { create_workspaces, NO_WORKSPACES, wire_workspace_events } from "../../src/background/workspace_browser.ts";
import type { WorkspaceDeps } from "../../src/background/workspace_browser.ts";
import { WORKSPACES_STORAGE_KEY } from "../../src/shared/config/storage_keys.ts";

type FakeTab = { id: number; window_id: number; active: boolean; pinned: boolean; hidden: boolean; discarded: boolean; last_accessed: number; value?: string | undefined; reads_before_restore?: number };
type Listener = (...args: never[]) => void;

// A small Firefox with the measured behavior of 161 (docs/firefox-behavior.md, "Workspaces"): `tabs.hide` skips the active and pinned
// tabs without an error, activating a hidden tab shows it and sends `onUpdated hidden:false` before `onActivated`, and a restored tab's
// value reads undefined until session restore fills it (`reads_before_restore`). Every call yields first, as an IPC call does.
function fake_firefox(tabs: Partial<FakeTab>[], { windows = [{ id: 1, incognito: false }] as { id: number; incognito: boolean; value?: string }[] } = {}) {
  const yield_now = () => new Promise<void>((resolve) => setImmediate(resolve));
  let clock = 100;
  const state: FakeTab[] = tabs.map((tab, at) => ({ id: at + 1, window_id: 1, active: at === 0, pinned: false, hidden: false, discarded: false, last_accessed: at, ...tab }));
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
      for (const other of state) if (other.window_id === target.window_id) other.active = other.id === id;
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
      state.push({ id, window_id: 1, active: false, pinned: false, hidden: false, discarded: false, last_accessed: (clock += 1), ...extra });
      emit("tabs.onCreated", { id, windowId: extra.window_id ?? 1 });
      return id;
    },
    visible: (window_id = 1) => state.filter((other) => other.window_id === window_id && !other.hidden).map((other) => other.id),
    value_of: (id: number) => tab(id)?.value,
  };
  const deps: WorkspaceDeps = {
    window_of: async (window_id) => (await yield_now(), windows.find((window) => window.id === window_id)),
    normal_window_ids: async () => (await yield_now(), windows.filter((window) => !window.incognito).map((window) => window.id)),
    tabs_of: async (window_id) => (await yield_now(), (fake.reads += 1), state.filter((other) => other.window_id === window_id).map(({ id, active, pinned, hidden, discarded, last_accessed }) => ({ id, active, pinned, hidden, discarded, last_accessed }))),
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
  return { fake, workspaces, settled, names, id_of };
}

// The invariant every turn ends on: the active tab's workspace is the window's, and only its tabs and the pinned ones show.
function assert_invariant(fake: ReturnType<typeof fake_firefox>["fake"], window_id = 1) {
  const active = fake.window_values.get(window_id);
  const current = fake.state.find((tab) => tab.window_id === window_id && tab.active)!;
  if (!current.pinned) assert.equal(current.value, active, "the active tab is in the window's workspace");
  for (const tab of fake.state.filter((other) => other.window_id === window_id && other.value !== undefined && !other.pinned)) assert.equal(tab.hidden, tab.value !== active, `tab ${tab.id} hidden state`);
}

const plain = (id: number, extra: Partial<WorkspaceTab> = {}): WorkspaceTab => ({ id, active: false, pinned: false, hidden: false, discarded: false, last_accessed: id, workspace: "a", ...extra });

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
  const tab = (id: number, workspace: string, last_accessed: number): WorkspaceTab => ({ id, active: false, pinned: false, hidden: false, discarded: false, last_accessed, workspace });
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
