import assert from "node:assert/strict";
import { test } from "node:test";
import "../../src/background/command_modules.ts";
import { create_browser_module, LATE_KEY_NOTICE_GAP_MS, LATE_KEY_NOTICE_ID, LATE_KEY_NOTICE_TEXT } from "../../src/background/browser_module.ts";
import type { BrowserModuleDeps } from "../../src/background/browser_module.ts";
import type { TabModeRecord } from "../../src/background/tab_modes.ts";
import { BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, BROWSER_MODULE_FROM_MODULE_STORAGE_KEY, BROWSER_MODULE_HELLO_STORAGE_KEY, BROWSER_MODULE_STATE_STORAGE_KEY, DEFAULT_MAX_AGE_MS, HELLO_MIN_INTERVAL_MS, MODULE_TO_EXTENSION_KINDS } from "../../src/shared/browser_module_protocol.ts";
import type { KindTable } from "../../src/shared/browser_module_protocol.ts";
import { TAB_MODE_STORAGE_PREFIX } from "../../src/shared/config/storage_keys.ts";
import { hello_with } from "../support/module_hello.ts";

const KINDS: { from_module: KindTable; from_extension: KindTable } = {
  from_module: { run: MODULE_TO_EXTENSION_KINDS["run"]!, ask: { args: {}, reply: true } },
  from_extension: { note: { args: {}, reply: true } },
};
const BAR = { left: ["mode", "pending"] as ("mode" | "pending")[], right: ["tabs"] as "tabs"[], border: "auto" as const };
const LOADING: TabModeRecord = { awaiting_commit: true };
const LIVE: TabModeRecord = { top_mode: "normal", live: true };
const INSERT: TabModeRecord = { top_mode: "insert", live: true };
type Tabs = Record<string, { mode: string; live: boolean; pending?: string[]; toast?: { text: string } }>;

// A background whose storage yields on each call, so work that does not wait its turn interleaves. `hold_write` keeps the next state write open until it is released, and `fail_writes` makes that many state writes fail.
// `data` is the session storage and `records` the stored tab mode records, so a second world over both is the background after a restart.
function burst_world({ data = new Map<string, unknown>(), records = {} as Record<string, TabModeRecord>, write_ms = 0, more = {} as Partial<BrowserModuleDeps> } = {}) {
  const control = { on: true, clock: 1_000_000, state_writes: 0, fail_writes: 0, fail_reads: 0, hold: undefined as Promise<void> | undefined };
  const runs: string[] = [];
  const timers: (() => void)[] = [];
  const turn = () => new Promise<void>((resolve) => setImmediate(resolve));
  const module = create_browser_module({
    session: {
      get: async (key: string | string[]) => {
        await turn();
        if (key === BROWSER_MODULE_STATE_STORAGE_KEY && control.fail_reads > 0) {
          control.fail_reads--;
          throw new Error("storage refused");
        }
        return Object.fromEntries([key].flat().filter((name) => data.has(name)).map((name) => [name, structuredClone(data.get(name))]));
      },
      set: async (items: Record<string, unknown>) => {
        await turn();
        if (BROWSER_MODULE_STATE_STORAGE_KEY in items) {
          control.state_writes++;
          control.clock += write_ms;
          const held = control.hold;
          control.hold = undefined;
          await held;
          if (control.fail_writes > 0) {
            control.fail_writes--;
            throw new Error("storage refused");
          }
        }
        for (const [key, value] of Object.entries(items)) data.set(key, structuredClone(value));
      },
      remove: async (keys: string | string[]) => (await turn(), void [keys].flat().forEach((key) => data.delete(key))),
    } as never,
    is_on: async () => control.on,
    read_disabled: async () => false,
    read_keymap: async () => undefined,
    read_tab_records: async () => Object.fromEntries(Object.entries(records).map(([id, record]) => [TAB_MODE_STORAGE_PREFIX + id, record])),
    read_bar_config: async () => BAR,
    check_args: () => undefined,
    kinds: KINDS,
    handlers: { run: async (args) => void runs.push(String(args.keys)) },
    now: () => control.clock,
    later: (run) => void timers.push(run),
    ...more,
  });
  const settle = async () => {
    for (let index = 0; index < 200; index++) await turn();
  };
  const fire_timers = async () => {
    timers.splice(0).forEach((run) => run());
    await settle();
  };
  const tabs = () => (data.get(BROWSER_MODULE_STATE_STORAGE_KEY) as { tabs: Tabs } | undefined)?.tabs;
  // Stores the record and passes the change on, as Firefox does: the record is in storage before its event.
  const record_changed = (id: string, record: TabModeRecord | undefined) => {
    if (record === undefined) delete records[id];
    else records[id] = record;
    return module.tab_changed(id, record);
  };
  const hold_write = () => {
    let release!: () => void;
    control.hold = new Promise<void>((resolve) => (release = resolve));
    return release;
  };
  const deliver = (list: unknown[]) => {
    data.set(BROWSER_MODULE_FROM_MODULE_STORAGE_KEY, list);
    module.storage_changed({ [BROWSER_MODULE_FROM_MODULE_STORAGE_KEY]: {} }, "session");
  };
  // A synced module with nothing left in the queue and the limiters free.
  const start = async () => {
    await module.sync();
    await settle();
    control.clock += HELLO_MIN_INTERVAL_MS + 1;
    control.state_writes = 0;
  };
  const raise_bar = async () => {
    data.set(BROWSER_MODULE_HELLO_STORAGE_KEY, hello_with("statusbar"));
    module.read_hello();
    await settle();
    control.clock += HELLO_MIN_INTERVAL_MS + 1;
    control.state_writes = 0;
  };
  return { data, records, control, runs, timers, module, settle, fire_timers, tabs, record_changed, hold_write, deliver, start, raise_bar };
}
const run_of = (id: string, sent_at: number, more: Record<string, unknown> = {}) => ({ v: 1, id, kind: "run", args: { keys: "J", count: 4 }, sent_at, ...more });

test("a key the module forwards behind 50 tab changes still runs in time, because the waiting changes take one write", async () => {
  const world = burst_world({ write_ms: 60 });
  await world.start();
  const changes = Array.from({ length: 50 }, (_, index) => world.record_changed(String(index + 1), LOADING));
  world.deliver([run_of("key", world.control.clock)]);
  await Promise.all(changes);
  await world.settle();
  assert.deepEqual(world.runs, ["J"], "the key was dropped as too old");
  assert.equal(world.control.state_writes, 1);
  assert.equal(Object.keys(world.tabs()!).length, 50);
});

test("a tab change that arrives while a rewrite runs lands in the next one", async () => {
  const world = burst_world();
  await world.start();
  const release = world.hold_write();
  const first = world.record_changed("1", INSERT);
  await world.settle();
  assert.equal(world.control.state_writes, 1, "the first write is running");
  const second = world.record_changed("2", INSERT);
  const again = world.record_changed("1", LIVE);
  release();
  await Promise.all([first, second, again]);
  assert.deepEqual(world.tabs(), { "1": { mode: "normal", live: true }, "2": { mode: "insert", live: true } });
  assert.equal(world.control.state_writes, 2);
});

test("tab_changed resolves only once the write that holds its change landed, for each caller of a merge", async () => {
  const world = burst_world();
  await world.start();
  const release = world.hold_write();
  const resolved: string[] = [];
  const changes = ["1", "2", "3"].map((id) => world.record_changed(id, LIVE).then(() => void resolved.push(`${id} ${id in world.tabs()!}`)));
  await world.settle();
  assert.equal(world.control.state_writes, 1);
  assert.deepEqual(resolved, [], "the write still runs");
  release();
  await Promise.all(changes);
  assert.deepEqual(resolved, ["1 true", "2 true", "3 true"]);
});

test("a tab that changes several times, opens and closes, or is replaced within one merge ends in its last state", async () => {
  const world = burst_world();
  await world.start();
  await world.raise_bar();
  await world.record_changed("3", LIVE);
  await world.module.bar_report(3, 0, false, { pending: ["g"] });
  assert.deepEqual(world.tabs()!["3"]!.pending, ["g"]);
  world.control.state_writes = 0;
  await Promise.all([
    world.record_changed("1", LOADING),
    world.record_changed("2", LOADING),
    world.record_changed("3", undefined),
    world.record_changed("1", LIVE),
    world.record_changed("2", undefined),
    world.record_changed("1", INSERT),
    world.record_changed("3", LIVE),
  ]);
  assert.deepEqual(world.tabs(), { "1": { mode: "insert", live: true }, "3": { mode: "normal", live: true } }, "the old page of tab 3 took its half-typed key with it");
  assert.equal(world.control.state_writes, 1);
});

test("a close that comes after a queued bar report or toast of its tab still clears them, whatever waits before", async () => {
  const world = burst_world();
  await world.start();
  await world.raise_bar();
  const work = [
    world.record_changed("1", LIVE),
    world.module.bar_report(5, 0, false, { pending: ["g"] }),
    world.module.show_toast(6, false, false, "Refused", "error"),
    world.module.tab_changed("5", undefined),
    world.module.tab_changed("6", undefined),
  ];
  await Promise.all(work);
  assert.deepEqual(world.tabs(), { "1": { mode: "normal", live: true } });
  await world.module.sync();
  assert.deepEqual(world.tabs(), { "1": { mode: "normal", live: true } }, "nothing in memory brings them back");
});

test("a failed rewrite rejects its callers, the queue goes on, and the next tab change writes the lost ones too", async () => {
  const world = burst_world({ records: { "8": LIVE } });
  await world.start();
  world.control.fail_writes = 1;
  const lost = await Promise.allSettled([world.record_changed("1", INSERT), world.record_changed("8", undefined)]);
  assert.deepEqual(lost.map(({ status }) => status), ["rejected", "rejected"], "no caller hears of a write that did not land");
  assert.deepEqual(Object.keys(world.tabs()!), ["8"]);
  await world.record_changed("2", LIVE);
  assert.deepEqual(world.tabs(), { "1": { mode: "insert", live: true }, "2": { mode: "normal", live: true } });
});

test("a failed rewrite with no later change is made good by a timer, which tries again until a write lands", async () => {
  const world = burst_world();
  await world.start();
  world.control.fail_writes = 2;
  await assert.rejects(world.record_changed("1", INSERT));
  assert.equal(world.timers.length, 1);
  await world.fire_timers();
  assert.deepEqual(world.tabs(), {}, "the second write failed too");
  assert.equal(world.timers.length, 1, "one timer waits, not one per failure");
  await world.fire_timers();
  assert.deepEqual(world.tabs(), { "1": { mode: "insert", live: true } });
  const { state_writes } = world.control;
  await world.fire_timers();
  assert.equal(world.control.state_writes, state_writes, "a write that landed ends the retries");
});

test("a close whose step fails on its read still forgets the tab, so the repair does not bring its toast back", async () => {
  const world = burst_world();
  await world.start();
  await world.raise_bar();
  assert.equal(await world.module.show_toast(6, false, false, "Refused", "error"), true);
  world.control.fail_reads = 1;
  await assert.rejects(world.module.tab_changed("6", undefined));
  await world.fire_timers();
  assert.deepEqual(world.tabs(), {});
});

test("a toast that comes between a failed rewrite and its repair stays", async () => {
  const world = burst_world();
  await world.start();
  await world.raise_bar();
  world.control.fail_writes = 1;
  await world.record_changed("5", LIVE).catch(() => {});
  // Tab 6 has no record, so only the repair's own read of the toasts keeps it.
  assert.equal(await world.module.show_toast(6, false, false, "Refused", "error"), true);
  await world.fire_timers();
  assert.equal(world.tabs()!["6"]!.toast!.text, "Refused");
  assert.deepEqual(world.tabs()!["5"], { mode: "normal", live: true });
});

test("changes that wait while the module turns off write nothing after it, and neither does the repair of a failed write", async () => {
  const world = burst_world();
  await world.start();
  world.control.fail_writes = 1;
  await assert.rejects(world.record_changed("1", LIVE));
  const release = world.hold_write();
  const running = world.record_changed("2", LIVE);
  await world.settle();
  const waiting = world.record_changed("3", LIVE);
  world.control.on = false;
  const off = world.module.sync();
  const after = world.record_changed("4", LIVE);
  release();
  await Promise.all([running, waiting, off, after]);
  await world.fire_timers();
  assert.equal(world.data.has(BROWSER_MODULE_STATE_STORAGE_KEY), false);
  world.control.on = true;
  await world.module.sync();
  assert.deepEqual(Object.keys(world.tabs()!), ["1", "2", "3", "4"], "turning on reads the stored records");
});

test("changes around a sync, a hello and a scrub end in the stored records' state, with each change in its own place in the queue", async () => {
  const world = burst_world({ records: { "9": LIVE } });
  await world.start();
  world.data.set(BROWSER_MODULE_HELLO_STORAGE_KEY, hello_with("statusbar"));
  const work = [
    world.record_changed("1", LOADING),
    world.module.sync(),
    world.record_changed("9", undefined),
    world.module.read_hello(),
    world.record_changed("1", LIVE),
    world.module.scrub_answers(),
    world.record_changed("2", INSERT),
    world.record_changed("1", undefined),
  ];
  await Promise.all(work);
  await world.settle();
  assert.deepEqual(world.tabs(), { "2": { mode: "insert", live: true } });
  await world.module.sync();
  assert.deepEqual(world.tabs(), { "2": { mode: "insert", live: true } });
});

test("a background that ends with changes waiting loses nothing: the next start reads the stored records", async () => {
  const first = burst_world();
  await first.start();
  // Held for good, as the write of a background that went away.
  first.hold_write();
  void first.record_changed("1", INSERT);
  await first.settle();
  void first.record_changed("2", LIVE);
  assert.deepEqual(first.tabs(), {});
  const next = burst_world({ data: first.data, records: first.records });
  await next.module.sync();
  assert.deepEqual(next.tabs(), { "1": { mode: "insert", live: true }, "2": { mode: "normal", live: true } });
});

// A world whose notices land in `shown`, with tab 7 active.
function notice_world(options: { data?: Map<string, unknown>; active?: () => Promise<number | undefined> } = {}) {
  const shown: unknown[][] = [];
  const world = burst_world({ ...(options.data && { data: options.data }), more: { active_tab: options.active ?? (async () => 7), show_notice: async (...args) => void shown.push(args) } });
  const read = async (list: unknown[]) => {
    world.control.clock += HELLO_MIN_INTERVAL_MS;
    world.deliver(list);
    await world.settle();
  };
  // Past the start by more than the age limit, so a late key was still sent while this background ran.
  const start = async () => {
    await world.start();
    world.control.clock += DEFAULT_MAX_AGE_MS;
  };
  return { ...world, shown, read, start };
}
const NOTICE = [7, LATE_KEY_NOTICE_ID, LATE_KEY_NOTICE_TEXT, "warning"];

test("a forwarded key refused as too old shows one notice on the active tab, and a burst of them still one", async () => {
  const world = notice_world();
  await world.start();
  const pressed = world.control.clock - DEFAULT_MAX_AGE_MS;
  const keys = [1, 2, 3].map((index) => run_of(`k${index}`, pressed));
  await world.read(keys);
  assert.deepEqual(world.shown, [NOTICE]);
  assert.deepEqual(world.runs, []);
  await world.read([...keys, run_of("k4", pressed)]);
  assert.equal(world.shown.length, 1, "a later read of the same burst");
  world.control.clock += LATE_KEY_NOTICE_GAP_MS;
  await world.read(keys);
  assert.equal(world.shown.length, 1, "a key read again is no new key");
  await world.read([run_of("k5", world.control.clock - DEFAULT_MAX_AGE_MS)]);
  assert.equal(world.shown.length, 2);
});

test("a key that runs, a key refused for another reason and a late request that is no forwarded key show no notice", async () => {
  const world = notice_world();
  await world.start();
  const old = world.control.clock - DEFAULT_MAX_AGE_MS;
  await world.read([
    run_of("fresh", world.control.clock + HELLO_MIN_INTERVAL_MS),
    run_of("bad", old, { args: { keys: 5, count: 1 } }),
    { v: 1, id: "late_ask", kind: "ask", args: {}, sent_at: old },
    { v: 1, id: "unknown", kind: "nope", args: {}, sent_at: old },
  ]);
  assert.deepEqual(world.runs, ["J"]);
  const replies = world.data.get(BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY) as { reply_to: string; error?: string }[];
  assert.equal(replies.find(({ reply_to }) => reply_to === "late_ask")!.error, "the request is too old");
  assert.deepEqual(world.shown, []);
});

test("a restarted background shows no notice for a key sent before it started, which the one before may have run", async () => {
  const world = notice_world({ data: new Map([[BROWSER_MODULE_FROM_MODULE_STORAGE_KEY, [run_of("ran_before", 1_000)]]]) });
  await world.start();
  assert.deepEqual(world.shown, []);
});

test("with no active tab, or a lookup that fails, the late key is refused with no notice and the queue goes on", async () => {
  for (const active of [async () => undefined, async () => Promise.reject(new Error("no window"))]) {
    const world = notice_world({ active });
    await world.start();
    await world.read([run_of("late", world.control.clock - DEFAULT_MAX_AGE_MS)]);
    assert.deepEqual(world.shown, []);
    await world.read([run_of("next", world.control.clock + HELLO_MIN_INTERVAL_MS)]);
    assert.deepEqual(world.runs, ["J"]);
  }
});
